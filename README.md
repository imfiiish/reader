# Reader

A small, local-first web reader for an EPUB library. Drop books into `books/`,
run one command, and read them in the browser.

```bash
npm start
# Reader is running at http://0.0.0.0:4173
```

Open the URL, pick a book, read.

## What it does

- **Library** — cover grid with search, sorting, per-book progress and a
  “continue reading” card. New files are found by rescanning.
- **Real EPUB rendering** — chapters are served straight from the book archive
  inside a sandboxed iframe, so the publisher's styles, fonts and illustrations
  survive. The reader only layers readable typography on top.
- **Paged or scrolling** — CSS-column pagination with keyboard, wheel, tap zones
  and swipe navigation, or a continuous scroll.
- **Reading controls** — four themes (paper, sepia, gray, night), text size,
  line spacing, typeface and column width. Everything is remembered.
- **Navigation** — nested table of contents with filtering, in-book links,
  footnotes/anchors, previous/next chapter and a position indicator.
- **Progress** — stored in the browser and on the server, so reopening a book
  (or another browser) returns to the same place.
- **Selection translation** — select a word or passage in an English book to
  see a Simplified Chinese translation in a small popup. Selecting a word or
  short phrase uses the surrounding sentence as context to translate just that
  word or phrase. Powered locally by the Hy-MT3 1.8B OpenVINO model by default,
  or a Hy-MT3 GGUF model on the GPU via llama.cpp Vulkan (no network calls).
  Can be turned off in Reading settings.

No accounts, no cloud, no build step, no npm dependencies. Apart from `unzip`,
the optional llama.cpp GPU backend uses the prebuilt `llama-server` binary
described below.

## Requirements

- Node.js 18 or newer
- `unzip` available on `PATH` (preinstalled on most Linux/macOS systems)
- For selection translation with the default OpenVINO backend: Python with
  `openvino_genai` (looked up via `./.venv-openvino`,
  `../llm/.venv-openvino`, `.venv`, or `python3`) and the model directory
  `./models/Hy-MT3-1.8B-ov-int4`.
- For the GPU backend: select the `hy-mt3-gguf` model in `config.json`
  (`./models/Hy-MT3-1.8B-Q4_K_M.gguf`) and install `./models/llama.cpp/llama-server`.
  Run `bash scripts/setup-llama.sh` to download the pinned llama.cpp Vulkan
  build (the model file is not downloaded by the script).

## Books

Put `.epub` files in `books/`. The folder is ignored by Git, so your library
stays on your machine.

```text
books/
  The Old Man and the Sea (Ernest Hemingway).epub
  动物农场 (乔治·奥威尔).epub
  ...
```

The scan only looks at the top level of `books/`. Unknown/corrupt files are
skipped and reported in the server log.

## Configuration

Models are selected in `config.json` (override the path with `READER_CONFIG`).
Pick the model name in `translation.active`:

```json
{
  "translation": {
    "active": "hy-mt3-openvino",
    "models": {
      "hy-mt3-gguf": {
        "path": "models/Hy-MT3-1.8B-Q4_K_M.gguf",
        "device": "GPU",
        "contextSize": 4096,
        "llamaServer": "models/llama.cpp/llama-server"
      },
      "hy-mt3-openvino": {
        "path": "models/Hy-MT3-1.8B-ov-int4",
        "device": "GPU"
      }
    }
  }
}
```

A `.gguf` path uses the llama.cpp backend; a directory uses the OpenVINO
backend. Add as many named models as you like under `translation.models`.

Environment variables still work and take precedence over `config.json`:

| Variable       | Default        | Meaning                                              |
| -------------- | -------------- | ---------------------------------------------------- |
| `PORT`         | `4173`         | HTTP port                                            |
| `HOST`         | `0.0.0.0`      | Bind address (`127.0.0.1` for local only)           |
| `BOOKS_DIR`    | `./books`      | Where EPUB files live                                |
| `READER_CACHE` | `./.cache`     | Book extraction, cover, progress and translation cache |
| `READER_CONFIG` | `./config.json` | Path to the model configuration file               |
| `TRANSLATE_MODEL` | from `config.json` | Hy-MT3 OpenVINO model directory, or a `.gguf` file for llama.cpp GPU |
| `TRANSLATE_DEVICE` | `GPU`     | llama.cpp/OpenVINO device: `GPU` auto-picks, or use `Vulkan0`, `Vulkan1`, `CPU`, ... |
| `TRANSLATE_LLAMA_SERVER` | from `config.json` | Path to the llama.cpp `llama-server` binary |
| `TRANSLATE_CONTEXT_SIZE` | `4096` | llama.cpp context size |
| `TRANSLATE_PYTHON` | auto       | Python interpreter with `openvino_genai` (OpenVINO backend) |

For example, to restrict access to this machine only:

```bash
HOST=127.0.0.1 npm start
```

## How it works

- `server.js` scans the library, parses EPUB metadata (title, author, cover,
  spine, TOC) and serves the frontend plus a small JSON API.
- `lib/xml.js` is a forgiving little XML parser; `lib/epub.js` reads the
  container/package/NCX/nav documents directly out of the ZIP with `unzip`.
- On first open, a book is unpacked into `.cache/books/<id>/`; chapters and
  assets are then served from there. Covers are read on demand from the archive
  and cached separately, so the library appears instantly.
- The frontend (`public/`) renders the library and drives the reading iframe.
  Pagination uses multi-column layout inside the iframe; position is tracked as
  a chapter plus a ratio, and overall progress is weighted by chapter size.
- EPUB JavaScript is blocked by the iframe’s sandbox. Book CSS and images are
  allowed.
- Selection translation is handled by `POST /api/translate`. For the default
  OpenVINO model directory, the server lazily starts `lib/translate_worker.py`
  with `openvino_genai` and reuses it. When `TRANSLATE_MODEL` points to a
  `.gguf` file, it starts `llama-server` as a long-lived child process and
  loads the model once on the Vulkan GPU. Results are cached in
  `.cache/translations.json`.

Progress lives in `.cache/progress.json` (server) and `localStorage` (browser);
the newest of the two wins. Remove `.cache/` to start with a clean slate.

## Keyboard shortcuts

| Key                     | Action                    |
| ----------------------- | ------------------------- |
| `←` `→`, `PageUp/Down`  | Previous/next page        |
| `Space` / `Shift+Space` | Next/previous page        |
| `↑` `↓`                 | Scroll (scroll mode)      |
| `[` `]`                 | Previous/next chapter     |
| `Home` / `End`          | Start/end of chapter      |
| `T`                     | Table of contents         |
| `A`                     | Reading settings          |
| `F`                     | Fullscreen                |
| `?`                     | Shortcut help             |
| `Esc`                   | Close panel / leave book  |

## Project layout

```text
server.js            HTTP server, library scan, EPUB API, static assets
lib/xml.js           tiny XML parser
lib/epub.js          EPUB archive reader (container, OPF, NCX, nav, cover)
lib/config.js        Loads config.json and selects the translation model
lib/translate.js     Node side of the translation cache + backend selection
lib/translate_worker.py  OpenVINO GenAI translation process (default backend)
lib/llama.js         llama.cpp llama-server process (Hy-MT3 on Vulkan GPU)
public/index.html    app shell
public/app.js        library, router, iframe reader, pagination, settings
public/style.css     themes and responsive layout
public/favicon.svg
config.json          Selects the active translation model and its options
books/               your EPUB files
models/              generated (ignored): Hy-MT3 OpenVINO/GGUF models and llama.cpp Vulkan binaries
scripts/setup-llama.sh  download llama.cpp Vulkan binaries into models/llama.cpp
.cache/              generated (ignored): extracted books, covers, progress, translations
```
