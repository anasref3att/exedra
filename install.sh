#!/bin/sh
# hubbub: download the one binary for this machine and put it on your PATH.
set -eu

REPO="anasref3att/hubbub"
VERSION="${HUBBUB_VERSION:-latest}"

os=$(uname -s | tr 'A-Z' 'a-z')
case "$os" in
  darwin|linux) ;;
  *) echo "hubbub: no prebuilt binary for $os. Build it with: go install github.com/$REPO@latest" >&2; exit 1 ;;
esac

arch=$(uname -m)
case "$arch" in
  x86_64|amd64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo "hubbub: no prebuilt binary for $arch. Build it with: go install github.com/$REPO@latest" >&2; exit 1 ;;
esac

asset="hubbub-$os-$arch"
if [ "$VERSION" = "latest" ]; then
  base="https://github.com/$REPO/releases/latest/download"
else
  base="https://github.com/$REPO/releases/download/$VERSION"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

echo "hubbub: fetching $asset"
curl -fsSL "$base/$asset" -o "$tmp/$asset"

if curl -fsSL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS" 2>/dev/null; then
  line=$(grep " $asset\$" "$tmp/SHA256SUMS" || true)
  if [ -n "$line" ]; then
    ( cd "$tmp" && printf '%s\n' "$line" > one.sums &&
      if command -v shasum >/dev/null 2>&1; then shasum -a 256 -c one.sums >/dev/null;
      else sha256sum -c one.sums >/dev/null; fi ) || { echo "hubbub: checksum did not match" >&2; exit 1; }
  fi
fi

chmod +x "$tmp/$asset"
dest=/usr/local/bin
if [ ! -w "$dest" ]; then
  dest="$HOME/.local/bin"
  mkdir -p "$dest"
fi
mv "$tmp/$asset" "$dest/hubbub"

echo "hubbub: installed $dest/hubbub"
case ":$PATH:" in
  *":$dest:"*) ;;
  *) echo "hubbub: add $dest to your PATH" ;;
esac
echo
echo "  run it:      hubbub"
echo "  add an agent: claude mcp add hubbub -- hubbub mcp --name claude"
