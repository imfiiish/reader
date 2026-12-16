#!/usr/bin/env python3
"""Long-lived English -> Simplified Chinese translation worker.

Protocol: one JSON object per line on stdin, one JSON object per line on stdout.

  request:  {"id": 1, "text": "serendipity"}
  response: {"id": 1, "translation": "意外发现"}
  error:    {"id": 1, "error": "..."}

The model is loaded once, lazily when the server needs its first translation.
"""

import json
import os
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


def main():
    if not MODEL_DIR or not os.path.isdir(MODEL_DIR):
        log(f"model directory not found: {MODEL_DIR}")
        sys.exit(2)

    try:
        import openvino_genai as ovg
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

            prompt_text = f"把下面的英文翻译成简体中文，只输出翻译结果，不要任何解释：\n\n{text}"
            messages = [{"role": "user", "content": prompt_text}]
            prompt = tokenizer.apply_chat_template(messages, add_generation_prompt=True)

            cfg = ovg.GenerationConfig()
            cfg.max_new_tokens = MAX_NEW_TOKENS
            cfg.do_sample = False

            result = pipeline.generate(prompt, generation_config=cfg)
            if hasattr(result, "texts"):
                translation = result.texts[0] if result.texts else ""
            else:
                translation = str(result)
            translation = translation.strip()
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
