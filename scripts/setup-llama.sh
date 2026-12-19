#!/usr/bin/env bash
# Download the pinned llama.cpp Vulkan build used by the Hy-MT3 translation worker.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="${LLAMA_CPP_BUILD:-b13494}"
DEST="${LLAMA_CPP_DIR:-$ROOT/models/llama.cpp}"
ARCHIVE="llama-${BUILD}-bin-ubuntu-vulkan-x64.tar.gz"
URL="https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}/${ARCHIVE}"
MODEL="${TRANSLATE_MODEL:-$ROOT/models/Hy-MT3-1.8B-Q4_K_M.gguf}"

if [ -x "$DEST/llama-server" ]; then
  echo "llama-server already present at $DEST/llama-server"
else
  echo "Downloading llama.cpp ${BUILD} (Vulkan) to $DEST ..."
  mkdir -p "$DEST"
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "$tmpdir"' EXIT
  curl -fL "$URL" -o "$tmpdir/$ARCHIVE"
  tar -xzf "$tmpdir/$ARCHIVE" -C "$DEST" --strip-components=1
  echo "Installed llama.cpp to $DEST"
fi

if [ ! -f "$MODEL" ]; then
  echo "Warning: Hy-MT3 model not found at $MODEL" >&2
  echo "Place Hy-MT3-1.8B-Q4_K_M.gguf in $ROOT/models/ or set TRANSLATE_MODEL." >&2
fi

"$DEST/llama-cli" --list-devices || true
