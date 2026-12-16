#!/usr/bin/env bash
# Portable TokenLens launcher for macOS and Linux.
#
# Starts the detached background daemon (default command), opens the
# dashboard, and exits immediately: closing the terminal or the browser tab
# does not stop TokenLens. Re-run it to reopen the same dashboard
# (single-instance), and use `tokenlens.sh stop` (or the UI Stop Server
# button) to shut it down.
#
# Runtime discovery order:
#   1. standalone executable next to this script / at the repo root
#   2. ~/.local/bin/tokenlens (installed release)
#   3. <repo>/dist/cli.mjs via Node >= 22.13
set -euo pipefail

# Resolve this script's real directory, following symlinks.
SOURCE="${BASH_SOURCE[0]:-}"
while [ -h "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  case "$SOURCE" in
    /*) ;;
    *) SOURCE="$DIR/$SOURCE" ;;
  esac
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
REPO_ROOT="$(cd -P "$SCRIPT_DIR/.." >/dev/null 2>&1 && pwd)"

case "$(uname -s)" in
  Darwin) TOKENLENS_OS="macos" ;;
  Linux) TOKENLENS_OS="linux" ;;
  *) TOKENLENS_OS="" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) TOKENLENS_ARCH="arm64" ;;
  x86_64 | amd64) TOKENLENS_ARCH="x64" ;;
  *) TOKENLENS_ARCH="" ;;
esac

find_binary() {
  local candidates=(
    "$SCRIPT_DIR/tokenlens"
    "$REPO_ROOT/tokenlens"
    "$SCRIPT_DIR/tokenlens-${TOKENLENS_OS}-${TOKENLENS_ARCH}"
    "$REPO_ROOT/tokenlens-${TOKENLENS_OS}-${TOKENLENS_ARCH}"
  )
  local candidate
  for candidate in "${candidates[@]}"; do
    if [ -n "$candidate" ] && [ -f "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

node_is_supported() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)'
}

RUNTIME="$(find_binary || true)"
if [ -z "$RUNTIME" ] && [ -x "$HOME/.local/bin/tokenlens" ]; then
  RUNTIME="$HOME/.local/bin/tokenlens"
fi

if [ -n "$RUNTIME" ]; then
  exec "$RUNTIME" "$@"
fi

if [ -f "$REPO_ROOT/dist/cli.mjs" ] && node_is_supported; then
  exec node "$REPO_ROOT/dist/cli.mjs" "$@"
fi

cat >&2 <<EOF
TokenLens runtime not found.

  - Build it locally:   npm run build   (then re-run this launcher)
  - Or download a release: https://github.com/GiBi-Ryu/TokenLens/releases
  - The repo bundle needs Node >= 22.13 on your PATH.
EOF
exit 127
