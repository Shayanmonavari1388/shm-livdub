#!/bin/sh
# Installs Sh.M LiveDub Local Engine for the current user.
#   ./install.sh              copy the app and add a menu entry
#   ./install.sh --autostart  also start the engine when you log in
# The command line launcher becomes ~/.local/bin/livdub-runtime.
set -eu

SRC="$(cd "$(dirname "$0")" && pwd)"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
PREFIX="$DATA/shm-livdub"
BIN="$HOME/.local/bin"
APPS="$DATA/applications"
AUTOSTART_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"

mkdir -p "$PREFIX" "$BIN" "$APPS"

if [ "$SRC" != "$PREFIX" ]; then
  rm -rf "$PREFIX/runtime" "$PREFIX/node" "$PREFIX/icons"
  cp -R "$SRC/runtime" "$SRC/node" "$SRC/icons" "$PREFIX/"
  cp "$SRC/livdub-runtime" "$SRC/install.sh" "$SRC/uninstall.sh" "$SRC/LICENSE" "$PREFIX/"
  chmod +x "$PREFIX/livdub-runtime" "$PREFIX/install.sh" "$PREFIX/uninstall.sh"
fi

ln -sf "$PREFIX/livdub-runtime" "$BIN/livdub-runtime"

write_entry() {
  cat > "$1" <<EOF
[Desktop Entry]
Type=Application
Name=Sh.M LiveDub - Local Engine
Name[fa]=ش.م لایو داب — موتور محلی
Comment=Offline dubbing engine for Sh.M LiveDub AI
Comment[fa]=موتور دوبله‌ی آفلاین برای افزونه‌ی Sh.M LiveDub AI
Exec="$PREFIX/livdub-runtime" serve --open
Icon=$PREFIX/icons/shm-livdub.png
Terminal=false
Categories=AudioVideo;Audio;
StartupNotify=false
EOF
}

write_entry "$APPS/shm-livdub.desktop"
chmod +x "$APPS/shm-livdub.desktop"

# Real desktop shortcut with the app icon, like Windows and macOS.
DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
if [ -n "$DESKTOP_DIR" ]; then
  mkdir -p "$DESKTOP_DIR"
  write_entry "$DESKTOP_DIR/Sh.M LiveDub.desktop"
  chmod +x "$DESKTOP_DIR/Sh.M LiveDub.desktop"
  echo "Desktop shortcut: $DESKTOP_DIR/Sh.M LiveDub.desktop"
fi

if [ "${1:-}" = "--autostart" ]; then
  mkdir -p "$AUTOSTART_DIR"
  write_entry "$AUTOSTART_DIR/shm-livdub.desktop"
  echo "Autostart is on: the engine starts when you log in."
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS" >/dev/null 2>&1 || true
fi

echo "Installed to $PREFIX"
echo "Menu entry: Sh.M LiveDub - Local Engine"
echo "Command: $BIN/livdub-runtime serve --open"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "Note: $BIN is not in PATH. Start from the menu or use the full path." ;;
esac
