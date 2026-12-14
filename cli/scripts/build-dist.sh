#!/usr/bin/env bash
# Cross-compiles the plainwire CLI into cli/dist and writes SHA256SUMS.
# Usage: scripts/build-dist.sh [version]   (default 0.1.0). Builds only, never uploads.
set -euo pipefail

VERSION="${1:-0.1.0}"
CLI_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST="$CLI_DIR/dist"
LDFLAGS="-s -w -X github.com/Shuraim66/plainwire/cli/internal/app.Version=$VERSION"
TARGETS="linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64"

rm -rf "$DIST"
mkdir -p "$DIST"
cd "$CLI_DIR"

for target in $TARGETS; do
  os="${target%/*}"
  arch="${target#*/}"
  ext=""
  [ "$os" = "windows" ] && ext=".exe"
  out="$DIST/plainwire_${VERSION}_${os}_${arch}${ext}"
  echo "building $os/$arch"
  # Sequential, low priority and limited parallelism so other work is not starved.
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" GOMAXPROCS=2 \
    nice -n 10 go build -p 2 -trimpath -ldflags "$LDFLAGS" -o "$out" ./cmd/plainwire
done

cd "$DIST"
sha256sum plainwire_* > SHA256SUMS
echo
ls -l plainwire_* | awk '{printf "%-45s %10d bytes\n", $NF, $5}'
echo
cat SHA256SUMS
