#!/bin/sh
# Removes Sh.M LiveDub Local Engine for the current user.
# Models and settings in ~/.shm-livdub are kept; delete that folder to remove them too.
set -eu

DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
PREFIX="$DATA/shm-livdub"

rm -f "$HOME/.local/bin/livdub-runtime"
rm -f "$DATA/applications/shm-livdub.desktop"
rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/shm-livdub.desktop"
rm -rf "$PREFIX"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$DATA/applications" >/dev/null 2>&1 || true
fi

echo "Sh.M LiveDub was removed."
echo "Models and settings in ~/.shm-livdub were kept."
