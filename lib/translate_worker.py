#!/usr/bin/env python3
"""Long-lived English -> Simplified Chinese translation worker.

Protocol: one JSON object per line on stdin, one JSON object per line on stdout.

  request:  {"id": 1, "text": "serendipity"}
  context:  {"id": 2, "text": "serendipity", "context": "It was pure serendipity.", "offset": 12}
  response: {"id": 1, "translation": "意外发现"}
  error:    {"id": 1, "error": "..."}

The model is loaded once, lazily when the server needs its first translation.
When context is provided, the whole sentence is translated and the selected
term is wrapped in <strong>...</strong> tags for emphasis.
"""

import json
import os
import re
import sys

MODEL_DIR = os.environ.get("TRANSLATE_MODEL_DIR") or ""
DEVICE = os.environ.get("TRANSLATE_DEVICE") or "GPU"
CACHE_DIR = os.environ.get("TRANSLATE_CACHE_DIR") or ""

MAX_NEW_TOKENS = 512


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


def find_term_match(context, term, offset=None):
    matches = list(re.finditer(re.escape(term), context, flags=re.IGNORECASE))
    if not matches:
        return None
    if offset is not None:
        for match in matches:
            if match.start() == offset:
                return match
        return min(matches, key=lambda match: abs(match.start() - offset))
    return matches[0]


def mark_term(context, term, offset=None):
    match = find_term_match(context, term, offset)
    if not match:
        return None
    start, end = match.span()
    return f"{context[:start]}<strong>{context[start:end]}</strong>{context[end:]}"


def normalize_strong(text):
    text = re.sub(r"<\s*strong\s*>", "<strong>", text, flags=re.IGNORECASE)
    text = re.sub(r"<\s*/\s*strong\s*>", "</strong>", text, flags=re.IGNORECASE)
    # Repair a missing '>' such as "<strong刺破</strong>".
    text = re.sub(
        r"<strong\s*([^<>]*)</strong>",
        lambda match: f"<strong>{match.group(1)}</strong>",
        text,
        flags=re.IGNORECASE,
    )
    return text.strip()


def longest_common_substring(a, b):
    if not a or not b:
        return ""
    best_len = 0
    best_end = 0
    prev = [0] * (len(b) + 1)
    for i in range(1, len(a) + 1):
        curr = [0] * (len(b) + 1)
        for j in range(1, len(b) + 1):
            if a[i - 1] == b[j - 1]:
                value = prev[j - 1] + 1
                curr[j] = value
                if value > best_len:
                    best_len = value
                    best_end = i
        prev = curr
    return a[best_end - best_len : best_end]


def generate_text(pipeline, tokenizer, prompt_text):
    import openvino_genai as ovg

    messages = [{"role": "user", "content": prompt_text}]
    prompt = tokenizer.apply_chat_template(messages, add_generation_prompt=True)
    cfg = ovg.GenerationConfig()
    cfg.max_new_tokens = MAX_NEW_TOKENS
    cfg.do_sample = False
    result = pipeline.generate(prompt, generation_config=cfg)
    if hasattr(result, "texts"):
        return result.texts[0] if result.texts else ""
    return str(result)


def translate(pipeline, tokenizer, text, context, offset):
    if context and context.lower() != text.lower():
        marked = mark_term(context, text, offset)
        if marked:
            prompt_text = (
                "把下面的英文翻译成简体中文，只输出译文，不要任何解释，"
                f"保持 <strong> 和 </strong> 标签原样：\n\n{marked}"
            )
        else:
            prompt_text = f"把下面的英文翻译成简体中文，只输出译文，不要任何解释：\n\n{context}"
        translation = normalize_strong(generate_text(pipeline, tokenizer, prompt_text))

        if marked and "<strong>" not in translation:
            # The model occasionally drops the tag. Fall back to locating a
            # translation of the selected word inside the translated sentence.
            plain = re.sub(r"</?strong[^>]*>", "", translation)
            word = generate_text(
                pipeline,
                tokenizer,
                f"把下面的英文翻译成简体中文，只输出译文，不要任何解释：\n\n{text}",
            ).strip()
            candidate = ""
            if word and word in plain:
                candidate = word
            elif word:
                common = longest_common_substring(word, plain)
                if len(common) >= 2:
                    candidate = common
            if candidate:
                index = plain.find(candidate)
                if index != -1:
                    translation = (
                        f"{plain[:index]}<strong>{candidate}</strong>{plain[index + len(candidate):]}"
                    )
                else:
                    translation = plain
            else:
                translation = plain
        return translation.strip()

    prompt_text = f"把下面的英文翻译成简体中文，只输出译文，不要任何解释：\n\n{text}"
    return generate_text(pipeline, tokenizer, prompt_text).strip()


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
