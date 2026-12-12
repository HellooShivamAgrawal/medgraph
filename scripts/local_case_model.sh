#!/usr/bin/env bash
# Install a pinned Apple Silicon runtime and run the optional local question router.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s):$(uname -m)" != "Darwin:arm64" ]]; then
  printf '%s\n' 'This setup script requires an Apple Silicon Mac. Use a local llama-server build on other systems.' >&2
  exit 1
fi

model_dir=.tools/case-model
release=b13132
model_revision=9217f5d
model_name=qwen2.5-0.5b-instruct-q4_0.gguf
runner_sha=32af61fb235f2cced4a291977c425926884e6f2dc59bdd72017fa8285cabe7db
model_sha=7671c0c304e6ce5a7fc577bcb12aba01e2c155cc2efd29b2213c95b18edaf6ed
mkdir -p "$model_dir"

checked_download() {
  local url="$1" destination="$2" checksum="$3"
  if [[ ! -f "$destination" ]]; then
    curl -fsSL --retry 2 "$url" -o "$destination.part"
    printf '%s  %s\n' "$checksum" "$destination.part" | shasum -a 256 -c
    mv "$destination.part" "$destination"
  else
    printf '%s  %s\n' "$checksum" "$destination" | shasum -a 256 -c
  fi
}

checked_download "https://github.com/ggml-org/llama.cpp/releases/download/$release/llama-$release-bin-macos-arm64.tar.gz" \
  "$model_dir/llama.tar.gz" "$runner_sha"
checked_download "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/$model_revision/$model_name" \
  "$model_dir/qwen.gguf" "$model_sha"
if [[ ! -x "$model_dir/llama-$release/llama-server" ]]; then
  tar -xzf "$model_dir/llama.tar.gz" -C "$model_dir"
fi
exec "$model_dir/llama-$release/llama-server" -m "$model_dir/qwen.gguf" \
  --host 127.0.0.1 --port "${MEDGRAPH_LOCAL_MODEL_PORT:-4181}" -ngl 0 -c 768 -t 4 -np 1 --no-webui --log-disable
