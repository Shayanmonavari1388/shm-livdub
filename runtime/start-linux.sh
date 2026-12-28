#!/bin/sh
# Sh.M LiveDub Local Runtime - Linux/macOS starter.
# Starts the engine and opens the control panel. The panel installs what this
# computer needs, so there is nothing to type here.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install it from https://nodejs.org and run this file again."
  exit 1
fi
exec node bin/livdub-runtime.js serve --open
