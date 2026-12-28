#!/usr/bin/env bash
# Builds the Linux package for the local engine:
#   dist/shm-livdub-local-runtime-<version>-linux-<arch>.tar.gz
#   dist/shm-livdub-local-runtime-<version>-linux-<arch>.tar.gz.sha256
# Node.js is downloaded once and packed inside, so the user installs nothing else.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$ROOT/runtime/package.json" | head -n 1)"
NODE_VERSION="${NODE_VERSION:-v26.15.1}"

case "$(uname -m)" in
  x86_64 | amd64) ARCH="x64" ;;
  aarch64 | arm64) ARCH="arm64" ;;
  *)
    echo "Unsupported CPU: $(uname -m)" >&2
    exit 1
    ;;
esac

CACHE="$ROOT/build/cache"
STAGE="$ROOT/build/linux"
NAME="shm-livdub-local-runtime-$VERSION-linux-$ARCH"
DIR="$STAGE/$NAME"
NODE_TAR="$CACHE/node-$NODE_VERSION-linux-$ARCH.tar.gz"

if command -v node >/dev/null 2>&1; then node "$ROOT/tools/restore-icons.mjs"; fi
mkdir -p "$CACHE" "$STAGE" "$ROOT/dist"

if [ ! -f "$NODE_TAR" ]; then
  echo "Downloading Node.js $NODE_VERSION (linux-$ARCH)..."
  curl -fL --retry 3 -o "$NODE_TAR" "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-$ARCH.tar.gz"
fi

rm -rf "$DIR"
mkdir -p "$DIR/node/bin" "$DIR/runtime" "$DIR/icons"

# Only node itself is needed; npm and headers stay out.
tar -xzf "$NODE_TAR" -C "$DIR/node/bin" --strip-components=2 "node-$NODE_VERSION-linux-$ARCH/bin/node"
chmod +x "$DIR/node/bin/node"

if [ ! -d "$ROOT/runtime/node_modules" ]; then
  echo "Runtime dependencies are missing. Run: npm ci --prefix runtime" >&2
  exit 1
fi

cp -R "$ROOT/runtime/bin" "$ROOT/runtime/src" "$ROOT/runtime/ui" "$ROOT/runtime/native" "$ROOT/runtime/node_modules" "$DIR/runtime/"
if [ -d "$ROOT/runtime/native-bin" ]; then
  cp -R "$ROOT/runtime/native-bin" "$DIR/runtime/"
  chmod +x "$DIR/runtime/native-bin/tinyasr-cli" 2>/dev/null || true
fi
cp "$ROOT/runtime/package.json" "$ROOT/runtime/package-lock.json" "$ROOT/runtime/start-linux.sh" "$DIR/runtime/"
chmod +x "$DIR/runtime/start-linux.sh"

cp "$HERE/livdub-runtime" "$HERE/install.sh" "$HERE/uninstall.sh" "$DIR/"
chmod +x "$DIR/livdub-runtime" "$DIR/install.sh" "$DIR/uninstall.sh"
cp "$HERE/README.txt" "$DIR/README.txt"
cp "$ROOT/installer/icons/shm-livdub.png" "$DIR/icons/shm-livdub.png"
cp "$ROOT"/installer/icons/icon*.png "$DIR/icons/"
cp "$ROOT/LICENSE" "$DIR/LICENSE"

tar -C "$STAGE" -czf "$ROOT/dist/$NAME.tar.gz" "$NAME"
(
  cd "$ROOT/dist"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$NAME.tar.gz" > "$NAME.tar.gz.sha256"
  fi
)

echo "wrote dist/$NAME.tar.gz"
