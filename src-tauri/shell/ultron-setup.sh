#!/bin/sh
# Installs what the Ultron panel of Ami Terminal needs: uv, Ollama, OpenUltron and a model.
# Everything of OpenUltron goes to ~/.ami/openultron. Safe to run again.
set -eu
export UV_HTTP_TIMEOUT=300 # slow connections

COMMIT=56ff703b5d535917b244045566f8f727edfe9e25
MODEL=${1:-qwen3.5:4b}
DIR="$HOME/.ami/openultron"
PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"

if ! command -v ollama >/dev/null; then
  if command -v brew >/dev/null; then
    brew install ollama
  else
    echo "Install Ollama from https://ollama.com/download first, then run this again."
    exit 1
  fi
fi
command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | sh

echo "Installing OpenUltron in $DIR"
mkdir -p "$DIR"
curl -fL "https://github.com/codeWithNitish01/OpenUltron/archive/$COMMIT.tar.gz" | tar xz -C "$DIR" --strip-components 1
(cd "$DIR" && uv sync --frozen --no-dev --extra server --extra speech)

echo "Installing speech recognition"
(cd "$DIR" && HF_HOME="$HOME/.ami/speech" .venv/bin/python -c "from faster_whisper import WhisperModel; WhisperModel('base.en', device='cpu', compute_type='int8')")
(cd "$DIR" && OPENJARVIS_HOME="$HOME/.ami/ultron-data" .venv/bin/python -c "import sys; from ultron.voice_id import ensure_model; sys.exit(not any(ensure_model() for _ in range(5)))")

echo "Installing the voice"
(cd "$DIR" && uv pip install --python .venv/bin/python kokoro-onnx==0.6.1)
VOICE="$HOME/.ami/speech/kokoro"
mkdir -p "$VOICE"
fetch() { # name, checksum
  echo "$2  $VOICE/$1" | shasum -a 256 -c - >/dev/null 2>&1 && return
  for try in 1 2 3 4 5; do
    curl -fL -C - -o "$VOICE/$1.part" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$1" && break
    [ "$try" -lt 5 ] || exit 1
    sleep 3
  done
  if ! echo "$2  $VOICE/$1.part" | shasum -a 256 -c -; then rm "$VOICE/$1.part"; exit 1; fi
  mv "$VOICE/$1.part" "$VOICE/$1"
}
fetch voices-v1.0.bin bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d
fetch kokoro-v1.0.onnx 7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5

if ! curl -s http://127.0.0.1:11434 >/dev/null; then
  ollama serve >/dev/null 2>&1 &
  server=$!
  trap 'kill $server' EXIT
  sleep 3
fi
# A stalled download goes on from where it stopped.
for try in 1 2 3 4 5; do
  ollama pull "$MODEL" && break
  [ "$try" -lt 5 ] || exit 1
  sleep 3
done
echo "Done. Click the Ami window and ask Ultron something."
