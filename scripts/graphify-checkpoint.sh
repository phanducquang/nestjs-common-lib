#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
command -v graphify >/dev/null || { echo 'Install: uv tool install graphifyy' >&2; exit 127; }
# Avoid semantic extraction of proprietary docs and external LLM labeling.
export GRAPHIFY_BACKEND=none
if [ -f graphify-out/graph.json ]; then
  graphify update .
else
  graphify extract . --code-only
fi
