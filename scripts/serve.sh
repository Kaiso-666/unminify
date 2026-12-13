#!/data/data/com.termux/files/usr/bin/bash
# Start llama-server tuned for the Galaxy A52Q (Snapdragon 720G, 6 GB):
# 4 threads, 4k context, repacking disabled (Termux recommends it on ARMv8.0).
set -euo pipefail

MODEL="${1:-$HOME/.local/share/unminify/models/qwen2.5-coder-1.5b-instruct-q5_k_m.gguf}"
CTX="${CTX:-4096}"
THREADS="${THREADS:-4}"
PORT="${PORT:-8099}"

exec llama-server \
  -m "$MODEL" \
  -c "$CTX" \
  -t "$THREADS" -tb "$THREADS" \
  -b 128 \
  -nr \
  --host 127.0.0.1 \
  --port "$PORT" \
  "$@"
