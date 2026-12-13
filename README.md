# Reader

A small, local-first web reader for an EPUB library. Drop books into `books/`,
run one command, and read them in the browser.

```bash
npm start
# Reader is running at http://127.0.0.1:4173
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

No accounts, no cloud, no build step, no npm dependencies. The only external
program it needs is `unzip`.

## Requirements

- Node.js 18 or newer
- `unzip` available on `PATH` (preinstalled on most Linux/macOS systems)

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

| Variable       | Default        | Meaning                                              |
| -------------- | -------------- | ---------------------------------------------------- |
| `PORT`         | `4173`         | HTTP port                                            |
| `HOST`         | `127.0.0.1`    | Bind address (`0.0.0.0` to read from other devices)  |
| `BOOKS_DIR`    | `./books`      | Where EPUB files live                                |
| `READER_CACHE` | `./.cache`     | Book extraction, cover and progress cache            |

For example, to read from a tablet on the same network:

```bash
HOST=0.0.0.0 npm start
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
public/index.html    app shell
public/app.js        library, router, iframe reader, pagination, settings
public/style.css     themes and responsive layout
public/favicon.svg
books/               your EPUB files
.cache/              generated (ignored): extracted books, covers, progress
```
