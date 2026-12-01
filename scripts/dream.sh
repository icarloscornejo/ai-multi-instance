#!/bin/bash
# Nightly dream entry point; paths resolve from this script so launchd's cwd does not matter.
set -euo pipefail
cd "$(dirname "$0")/.."
TSX=server/node_modules/.bin/tsx
[ -x "$TSX" ] || TSX=node_modules/.bin/tsx
exec "$TSX" server/src/dream.ts "$@"
