#!/usr/bin/env bash
# Installs Sh.M LiveDub Local Engine on any Linux distribution.
#
# Usage:
#   bash install-from-github.sh <path-to-tarball-or-url>
#   LIVDUB_TARBALL_URL="<url-or-path>" bash install-from-github.sh
#
# Examples:
#   bash install-from-github.sh ./shm-livdub-local-runtime-1.4.0-linux-x64.tar.gz
#   bash install-from-github.sh "https://example.com/shm-livdub-local-runtime-1.4.0-linux-x64.tar.gz"
#
# The tarball is the release asset shm-livdub-local-runtime-1.4.0-linux-x64.tar.gz
# that ships in the complete package (linux/) or in a GitHub Release.
set -eu

SRC="${LIVDUB_TARBALL_URL:-${1:-}}"
if [ -z "$SRC" ]; then
  echo "No tarball given." >&2
  echo "Usage: bash $0 <path-to-tarball-or-url>" >&2
  echo "   or: LIVDUB_TARBALL_URL=\"<path-to-tarball-or-url>\" bash $0" >&2
  echo "File needed: shm-livdub-local-runtime-1.4.0-linux-x64.tar.gz" >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ -f "$SRC" ]; then
  echo "Using local file: $SRC"
  cp "$SRC" "$TMP/runtime.tar.gz"
else
  echo "Downloading Sh.M LiveDub Local Engine..."
  curl -fL --retry 3 -o "$TMP/runtime.tar.gz" "$SRC"
fi

echo "Extracting..."
mkdir -p "$TMP/extract"
tar -xzf "$TMP/runtime.tar.gz" -C "$TMP/extract"

STAGE="$(find "$TMP/extract" -maxdepth 1 -type d -name 'shm-livdub-local-runtime-*' | head -n 1)"
if [ -z "$STAGE" ]; then
  echo "Unexpected archive layout." >&2
  exit 1
fi

echo "Installing..."
cd "$STAGE"
bash ./install.sh

echo ""
echo "Done. Find 'Sh.M LiveDub - Local Engine' in your applications menu."
echo "Run from terminal: livdub-runtime serve --open"
