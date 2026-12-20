#!/bin/sh
# partyline: download the one binary for this machine and put it on your PATH.
set -eu

REPO="anasref3att/partyline"
VERSION="${PARTYLINE_VERSION:-latest}"

os=$(uname -s | tr 'A-Z' 'a-z')
case "$os" in
  darwin|linux) ;;
  *) echo "partyline: no prebuilt binary for $os. Build it with: go install github.com/$REPO@latest" >&2; exit 1 ;;
esac

arch=$(uname -m)
case "$arch" in
  x86_64|amd64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo "partyline: no prebuilt binary for $arch. Build it with: go install github.com/$REPO@latest" >&2; exit 1 ;;
esac

asset="partyline-$os-$arch"
if [ "$VERSION" = "latest" ]; then
  base="https://github.com/$REPO/releases/latest/download"
else
  base="https://github.com/$REPO/releases/download/$VERSION"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

echo "partyline: fetching $asset"
curl -fsSL "$base/$asset" -o "$tmp/partyline"

if curl -fsSL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS" 2>/dev/null; then
  line=$(grep " $asset\$" "$tmp/SHA256SUMS" || true)
  if [ -n "$line" ]; then
    ( cd "$tmp" && printf '%s\n' "$line" > one.sums &&
      if command -v shasum >/dev/null 2>&1; then shasum -a 256 -c one.sums >/dev/null;
      else sha256sum -c one.sums >/dev/null; fi ) || { echo "partyline: checksum did not match" >&2; exit 1; }
  fi
fi

chmod +x "$tmp/partyline"
dest=/usr/local/bin
if [ ! -w "$dest" ]; then
  dest="$HOME/.local/bin"
  mkdir -p "$dest"
fi
mv "$tmp/partyline" "$dest/partyline"

echo "partyline: installed $dest/partyline"
case ":$PATH:" in
  *":$dest:"*) ;;
  *) echo "partyline: add $dest to your PATH" ;;
esac
echo
echo "  run it:      partyline"
echo "  add an agent: claude mcp add partyline -- partyline mcp --name claude"
