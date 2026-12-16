#!/usr/bin/env bash
# TokenLens installer for macOS and Linux.
#
# Downloads the matching standalone executable from GitHub Releases,
# verifies its SHA-256 checksum, and installs it to ~/.local/bin/tokenlens.
# No sudo is ever required.
#
# Environment variables:
#   TOKENLENS_REPO         GitHub repo slug (default: GiBi-Ryu/TokenLens)
#   TOKENLENS_VERSION      Release tag, e.g. v0.1.0 (default: latest)
#   TOKENLENS_INSTALL_DIR  Install directory (default: ~/.local/bin)
#
# Usage: ./install.sh [--dry-run]
set -euo pipefail

REPO="${TOKENLENS_REPO:-GiBi-Ryu/TokenLens}"
VERSION="${TOKENLENS_VERSION:-latest}"
INSTALL_DIR="${TOKENLENS_INSTALL_DIR:-$HOME/.local/bin}"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: install.sh [--dry-run]

Installs the TokenLens standalone executable to ~/.local/bin/tokenlens.

Environment:
  TOKENLENS_REPO         GitHub repo slug (default: GiBi-Ryu/TokenLens)
  TOKENLENS_VERSION      Release tag (default: latest)
  TOKENLENS_INSTALL_DIR  Install directory (default: ~/.local/bin)

  --dry-run              Print the plan without downloading anything
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h | --help) usage; exit 0 ;;
    *)
      echo "install.sh: unknown option: $arg" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$(uname -s)" in
  Darwin) OS="macos" ;;
  Linux) OS="linux" ;;
  *)
    echo "install.sh: unsupported OS '$(uname -s)' (macOS and Linux only; Windows users: download tokenlens-win-x64.exe)." >&2
    exit 1
    ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) ARCH="arm64" ;;
  x86_64 | amd64) ARCH="x64" ;;
  *)
    echo "install.sh: unsupported architecture '$(uname -m)'." >&2
    exit 1
    ;;
esac

ASSET="tokenlens-${OS}-${ARCH}"
if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
fi
ASSET_URL="${BASE_URL}/${ASSET}"
SUMS_URL="${BASE_URL}/SHA256SUMS.txt"
DEST="${INSTALL_DIR}/tokenlens"

if [ "$DRY_RUN" -eq 1 ]; then
  cat <<EOF
Dry run: no network requests or filesystem changes.
  OS/arch:    ${OS}/${ARCH}
  Asset:      ${ASSET_URL}
  Checksums:  ${SUMS_URL}
  Install to: ${DEST}
EOF
  exit 0
fi

download() {
  local url="$1" dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    echo "install.sh: need curl or wget to download ${url}." >&2
    exit 1
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    echo "install.sh: need sha256sum or shasum to verify the download." >&2
    exit 1
  fi
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading ${ASSET_URL}"
download "$ASSET_URL" "$TMP_DIR/$ASSET"
download "$SUMS_URL" "$TMP_DIR/SHA256SUMS.txt"

EXPECTED="$(awk -v name="$ASSET" '$2 == name || $2 == "*" name { print $1; exit }' "$TMP_DIR/SHA256SUMS.txt")"
if [ -z "$EXPECTED" ]; then
  echo "install.sh: ${ASSET} is not listed in SHA256SUMS.txt; refusing to install." >&2
  exit 1
fi
ACTUAL="$(sha256_of "$TMP_DIR/$ASSET")"
if [ "$EXPECTED" != "$ACTUAL" ]; then
  echo "install.sh: checksum mismatch for ${ASSET}" >&2
  echo "  expected: $EXPECTED" >&2
  echo "  actual:   $ACTUAL" >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
install -m 0755 "$TMP_DIR/$ASSET" "$DEST"
echo "Installed TokenLens to ${DEST}"

case ":${PATH:-}:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    echo
    echo "${INSTALL_DIR} is not on your PATH. Add it with:"
    echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
    echo "(add that line to ~/.bashrc or ~/.zshrc to make it permanent)"
    ;;
esac
