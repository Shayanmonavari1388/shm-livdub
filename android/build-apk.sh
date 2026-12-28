#!/usr/bin/env bash
# Build the Sh.M LiveDub Android APK without Gradle.
#
# Needs:
#   JAVA_HOME      JDK 17 (javac, keytool)
#   ANDROID_HOME   Android SDK with "platforms;android-34" and "build-tools;34.0.0"
#
# On this project's build machine they live in /tmp/android-build, so the
# script falls back to those paths. On a normal computer set the two variables.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -z "${JAVA_HOME:-}" ] && ls -d /tmp/android-build/jdk-17* >/dev/null 2>&1; then
  JAVA_HOME="$(ls -d /tmp/android-build/jdk-17* | head -n 1)"
fi
if [ -z "${ANDROID_HOME:-}" ] && [ -d /tmp/android-build/sdk ]; then
  ANDROID_HOME="/tmp/android-build/sdk"
fi
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/javac" ]; then
  echo "JAVA_HOME is not set to a JDK 17" >&2
  exit 1
fi
if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "$ANDROID_HOME/platforms" ]; then
  echo "ANDROID_HOME is not set to an Android SDK" >&2
  exit 1
fi
BUILD_TOOLS="$ANDROID_HOME/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -n 1)"
PLATFORM_DIR="$ANDROID_HOME/platforms/$(ls "$ANDROID_HOME/platforms" | sort -V | tail -n 1)"
PLATFORM="$PLATFORM_DIR/android.jar"
export PATH="$JAVA_HOME/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "node is required so the current LiveDub icon is restored before building the APK" >&2
  exit 1
fi
node "$ROOT/tools/restore-icons.mjs"
VERSION="1.0.0"
APP="$ROOT/android/app/src/main"
OUT="$ROOT/build/android"
DIST="$ROOT/dist"
KEYSTORE="$ROOT/android/keystore/shm-livdub.jks"

rm -rf "$OUT"
mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/gen" "$DIST"

echo "1/6 resources"
"$BUILD_TOOLS/aapt2" compile --dir "$APP/res" -o "$OUT/res.zip"
"$BUILD_TOOLS/aapt2" link -o "$OUT/base.apk" \
  -I "$PLATFORM" \
  --manifest "$APP/AndroidManifest.xml" \
  -R "$OUT/res.zip" \
  --java "$OUT/gen" \
  --auto-add-overlay

echo "2/6 java"
find "$APP/java" "$OUT/gen" -name '*.java' > "$OUT/sources.txt"
"$JAVA_HOME/bin/javac" --release 8 -encoding UTF-8 -classpath "$PLATFORM" -d "$OUT/classes" @"$OUT/sources.txt"

echo "3/6 dex"
"$BUILD_TOOLS/d8" --release --min-api 29 --lib "$PLATFORM" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')

echo "4/6 package"
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && zip -q "$OUT/unsigned.apk" classes.dex)
"$BUILD_TOOLS/zipalign" -f 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

echo "5/6 sign"
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEYSTORE" -alias shmlivdub \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass shmlivdub -keypass shmlivdub \
    -dname "CN=Sh.M LiveDub, O=Shayan Monavari, C=IR" >/dev/null 2>&1
fi
APK="$DIST/shm-livdub-android-$VERSION.apk"
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-key-alias shmlivdub \
  --ks-pass pass:shmlivdub --key-pass pass:shmlivdub --out "$APK" "$OUT/aligned.apk"

echo "6/6 verify"
"$BUILD_TOOLS/apksigner" verify --verbose --print-certs "$APK" > "$OUT/verify.txt"
sed -n '1,8p' "$OUT/verify.txt"
"$BUILD_TOOLS/aapt2" dump badging "$APK" > "$OUT/badging.txt"
sed -n '1,14p' "$OUT/badging.txt"
echo "wrote $APK"
