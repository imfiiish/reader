#!/usr/bin/env python3
"""Long-lived English -> Simplified Chinese translation worker.

Protocol: one JSON object per line on stdin, one JSON object per line on stdout.

  request:  {"id": 1, "text": "serendipity"}
  context:  {"id": 2, "text": "serendipity", "context": "It was pure serendipity.", "offset": 12}
  response: {"id": 1, "translation": "意外发现"}
  error:    {"id": 1, "error": "..."}

The model is loaded once, lazily when the server needs its first translation.
When context is provided, the sentence is used as context but only the
selected word or short phrase is translated, keeping responses fast.
"""

import json
import os
import re
import sys

MODEL_DIR = os.environ.get("TRANSLATE_MODEL_DIR") or ""
DEVICE = os.environ.get("TRANSLATE_DEVICE") or "GPU"
CACHE_DIR = os.environ.get("TRANSLATE_CACHE_DIR") or ""

MAX_NEW_TOKENS = 512
IS_HY3 = "Hy-MT3" in MODEL_DIR or "hy-mt3" in MODEL_DIR.lower()


def log(message):
    print(f"[translate] {message}", file=sys.stderr, flush=True)


def load_pipeline():
    import openvino_genai as ovg

    kwargs = {}
    if CACHE_DIR:
        os.makedirs(CACHE_DIR, exist_ok=True)
        kwargs["CACHE_DIR"] = CACHE_DIR

    devices = [DEVICE]
    if DEVICE.upper() != "CPU":
        devices.append("CPU")

    last_error = None
    for device in devices:
        try:
            log(f"loading {MODEL_DIR} on {device}")
            return ovg.LLMPipeline(MODEL_DIR, device, **kwargs)
        except Exception as error:  # try the next device (e.g. GPU -> CPU)
            last_error = error
            log(f"could not load on {device}: {error}")
    raise last_error or RuntimeError("No OpenVINO device available")


FUNCTION_WORDS = {
    # articles / determiners
    "a": "一个",
    "an": "一个",
    "the": "这个",
    "this": "这个",
    "that": "那个",
    "these": "这些",
    "those": "那些",
    "some": "一些",
    "any": "任何",
    "all": "全部",
    "each": "每个",
    "both": "两者都",
    "no": "不",
    # pronouns
    "i": "我",
    "me": "我",
    "my": "我的",
    "mine": "我的",
    "you": "你",
    "your": "你的",
    "yours": "你的",
    "he": "他",
    "him": "他",
    "his": "他的",
    "she": "她",
    "her": "她的",
    "hers": "她的",
    "it": "它",
    "its": "它的",
    "we": "我们",
    "us": "我们",
    "our": "我们的",
    "they": "他们",
    "them": "他们",
    "their": "他们的",
    "who": "谁",
    "whom": "谁",
    "whose": "谁的",
    "what": "什么",
    "which": "哪个",
    "when": "当……时",
    "where": "哪里",
    "why": "为什么",
    "how": "怎么",
    "there": "那里",
    "here": "这里",
    # prepositions / conjunctions / particles
    "of": "的",
    "to": "去；到",
    "in": "在",
    "on": "在",
    "at": "在",
    "for": "为了",
    "with": "和",
    "from": "从",
    "by": "通过",
    "about": "关于",
    "as": "作为",
    "than": "比",
    "and": "和",
    "or": "或",
    "but": "但是",
    "if": "如果",
    "then": "然后",
    "because": "因为",
    "while": "当……时",
    "so": "所以",
    "also": "也",
    "too": "太",
    "very": "非常",
    "not": "不",
    "never": "从不",
    "more": "更多",
    "most": "最",
    "less": "更少",
    # auxiliaries / modals
    "am": "是",
    "is": "是",
    "are": "是",
    "was": "是",
    "were": "是",
    "be": "是",
    "been": "是",
    "being": "存在",
    "have": "有",
    "has": "有",
    "had": "有",
    "do": "做",
    "does": "做",
    "did": "做",
    "can": "能",
    "could": "能",
    "will": "将",
    "would": "会",
    "shall": "将",
    "should": "应该",
    "may": "可能",
    "might": "可能",
    "must": "必须",
    "cannot": "不能",
    "can't": "不能",
    "couldn't": "不能",
    "won't": "不会",
    "wouldn't": "不会",
    "shouldn't": "不应该",
    "mustn't": "不应该",
    "don't": "不",
    "doesn't": "不",
    "didn't": "不",
    "isn't": "不是",
    "aren't": "不是",
    "wasn't": "不是",
    "weren't": "不是",
    "haven't": "没有",
    "hasn't": "没有",
    "hadn't": "没有",
    "it's": "它是",
    "that's": "那是",
    "there's": "有",
    "he's": "他是",
    "she's": "她是",
    "they're": "他们是",
    "we're": "我们是",
    "you're": "你是",
    "i'm": "我是",
}


def normalize_word_key(text):
    return text.strip().lower().replace("\u2019", "'").replace("\u2018", "'")


def is_bad_word_result(text):
    if not text:
        return True
    if len(text) > 16:
        return True
    if any(mark in text for mark in ("\n", "。", "，", ",", "；", ";", "：", ":", "语境", "词义", "句子", "翻译")):
        return True
    if re.search(r"[A-Za-z]{3,}", text):
        return True
    return False


def generate_messages(pipeline, tokenizer, messages, max_new_tokens, prefill=""):
    import openvino_genai as ovg

    prompt = tokenizer.apply_chat_template(messages, add_generation_prompt=True)
    if prefill:
        prompt += prefill
    cfg = ovg.GenerationConfig()
    cfg.max_new_tokens = max_new_tokens
    cfg.do_sample = False
    result = pipeline.generate(prompt, generation_config=cfg)
    if hasattr(result, "texts"):
        return result.texts[0] if result.texts else ""
    return str(result)


def translate(pipeline, tokenizer, text, context, offset):
    if context and context.lower() != text.lower():
        key = normalize_word_key(text)
        if key in FUNCTION_WORDS:
            return FUNCTION_WORDS[key]

        # Hy-MT3 follows the "术语" (terminology) format more reliably, while
        # Hy-MT2 works better with the dictionary prompt + assistant prefill.
        if IS_HY3:
            messages = [
                {
                    "role": "system",
                    "content": "你是英汉词典。根据语境只输出所给术语的中文词义，不要翻译整句，不要输出句子或解释。",
                },
                {
                    "role": "user",
                    "content": f"语境：{context}\n术语：{text}\n术语的中文词义：",
                },
            ]
            translation = generate_messages(pipeline, tokenizer, messages, 40).strip()
        else:
            messages = [
                {
                    "role": "system",
                    "content": "你是一个英汉词典，根据语境只输出英文词语对应的中文词义，不要翻译整个句子。",
                },
                {"role": "user", "content": f"语境：{context}\n词语：{text}"},
            ]
            translation = generate_messages(pipeline, tokenizer, messages, 40, "中文词义：").strip()
        if not is_bad_word_result(translation):
            return translation

        # Fallback: translate the word alone without context.
        fallback = [
            {
                "role": "user",
                "content": f"把下面的英文翻译成简体中文，只输出译文，不要任何解释：\n\n{text}",
            }
        ]
        translation = generate_messages(pipeline, tokenizer, fallback, 24).strip()
        if not is_bad_word_result(translation):
            return translation
        return translation.splitlines()[0][:20]

    messages = [
        {
            "role": "user",
            "content": f"把下面的英文翻译成简体中文，只输出译文，不要任何解释：\n\n{text}",
        }
    ]
    return generate_messages(pipeline, tokenizer, messages, MAX_NEW_TOKENS).strip()


def main():
    if not MODEL_DIR or not os.path.isdir(MODEL_DIR):
        log(f"model directory not found: {MODEL_DIR}")
        sys.exit(2)

    try:
        import openvino_genai  # noqa: F401
    except Exception as error:
        log(f"openvino_genai is not available: {error}")
        sys.exit(2)

    pipeline = load_pipeline()
    tokenizer = pipeline.get_tokenizer()
    log("ready")

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            request = json.loads(line)
            req_id = request.get("id")
            text = str(request.get("text") or "").strip()
            if not text:
                raise ValueError("empty text")
            context = str(request.get("context") or "").strip()
            offset = request.get("offset")
            if not isinstance(offset, int):
                offset = None
            translation = translate(pipeline, tokenizer, text, context, offset)
            print(
                json.dumps({"id": req_id, "translation": translation}, ensure_ascii=False),
                flush=True,
            )
        except Exception as error:
            print(
                json.dumps({"id": req_id, "error": str(error)}, ensure_ascii=False),
                flush=True,
            )


if __name__ == "__main__":
    main()
