#!/usr/bin/env bash
# Builds an installable Debian package (.deb) for the local engine:
#   dist/shm-livdub-local-runtime_<version>_<arch>.deb
#   dist/shm-livdub-local-runtime_<version>_<arch>.deb.sha256
# The user opens the file in the software center (or double-clicks it) and
# installs it; no terminal is needed. Node.js is inside the package.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$ROOT/runtime/package.json" | head -n 1)"

case "$(uname -m)" in
  x86_64 | amd64)
    ARCH="x64"
    DEB_ARCH="amd64"
    ;;
  aarch64 | arm64)
    ARCH="arm64"
    DEB_ARCH="arm64"
    ;;
  *)
    echo "Unsupported CPU: $(uname -m)" >&2
    exit 1
    ;;
esac

NAME="shm-livdub-local-runtime-$VERSION-linux-$ARCH"
STAGE="$ROOT/build/linux/$NAME"
if [ ! -d "$STAGE" ]; then
  bash "$HERE/build-linux.sh"
fi

PKG="$ROOT/build/deb/shm-livdub-local-runtime_${VERSION}_${DEB_ARCH}"
OUT="$ROOT/dist/shm-livdub-local-runtime_${VERSION}_${DEB_ARCH}.deb"
rm -rf "$PKG"
mkdir -p "$PKG/DEBIAN" \
  "$PKG/opt/shm-livdub" \
  "$PKG/usr/bin" \
  "$PKG/usr/share/applications" \
  "$PKG/usr/share/icons/hicolor/128x128/apps" \
  "$PKG/usr/share/doc/shm-livdub-local-runtime" \
  "$ROOT/dist"

cp -R "$STAGE/runtime" "$STAGE/node" "$STAGE/icons" "$PKG/opt/shm-livdub/"
cp "$STAGE/livdub-runtime" "$STAGE/LICENSE" "$STAGE/README.txt" "$PKG/opt/shm-livdub/"
chmod 755 "$PKG/opt/shm-livdub/livdub-runtime" "$PKG/opt/shm-livdub/node/bin/node"
ln -s /opt/shm-livdub/livdub-runtime "$PKG/usr/bin/livdub-runtime"

for size in 16 24 32 48 64 128 256 512; do
  mkdir -p "$PKG/usr/share/icons/hicolor/${size}x${size}/apps"
  cp "$STAGE/icons/icon${size}.png" "$PKG/usr/share/icons/hicolor/${size}x${size}/apps/shm-livdub.png"
done
cp "$STAGE/LICENSE" "$PKG/usr/share/doc/shm-livdub-local-runtime/copyright"
cp "$STAGE/README.txt" "$PKG/usr/share/doc/shm-livdub-local-runtime/README.txt"

cat > "$PKG/usr/share/applications/shm-livdub.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Sh.M LiveDub - Local Engine
Name[fa]=ش.م لایو داب — موتور محلی
Comment=Offline dubbing engine for Sh.M LiveDub AI
Comment[fa]=موتور دوبله‌ی آفلاین برای افزونه‌ی Sh.M LiveDub AI
Exec=/opt/shm-livdub/livdub-runtime serve --open
Icon=shm-livdub
Terminal=false
Categories=AudioVideo;Audio;
StartupNotify=false
EOF
chmod 644 "$PKG/usr/share/applications/shm-livdub.desktop"

INSTALLED_KB="$(du -sk "$PKG/opt" | cut -f1)"
cat > "$PKG/DEBIAN/control" <<EOF
Package: shm-livdub-local-runtime
Version: $VERSION
Section: sound
Priority: optional
Architecture: $DEB_ARCH
Installed-Size: $INSTALLED_KB
Depends: libc6 (>= 2.28), libstdc++6, libatomic1, libgcc-s1
Recommends: xdg-utils
Maintainer: Shayan Monavari
Homepage: https://shayanmonavari.ir/
Description: Sh.M LiveDub local dubbing engine
 Offline speech recognition, translation and voice engine with its own
 Node.js. Installs the "Sh.M LiveDub - Local Engine" application that
 opens the control panel; models are downloaded on first start.
EOF

cat > "$PKG/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
exit 0
EOF

cat > "$PKG/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
exit 0
EOF
chmod 755 "$PKG/DEBIAN/postinst" "$PKG/DEBIAN/postrm"

chmod 0755 "$PKG" "$PKG/DEBIAN"; chmod g-s "$PKG" "$PKG/DEBIAN"
chmod -R go+rX "$PKG"
dpkg-deb --root-owner-group -Zxz --build "$PKG" "$OUT"
# The unpacked tree is large; the .deb is the deliverable.
rm -rf "$PKG"
(
  cd "$ROOT/dist"
  BASE="$(basename "$OUT")"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$BASE" > "$BASE.sha256"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$BASE" > "$BASE.sha256"
  fi
)
echo "wrote dist/$(basename "$OUT")"
