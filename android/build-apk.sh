#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

ANDROID_SDK="${ANDROID_HOME:-/home/gl1d3r/Android/Sdk}"
BUILD_TOOLS="$ANDROID_SDK/build-tools/36.1.0"
PLATFORM_JAR="$ANDROID_SDK/platforms/android-36.1/android.jar"

AAPT2="$BUILD_TOOLS/aapt2"
D8="$BUILD_TOOLS/d8"
ZIPALIGN="$BUILD_TOOLS/zipalign"
APKSIGNER="$BUILD_TOOLS/apksigner"

BUILD_DIR="$SCRIPT_DIR/build"
ASSETS_DIR="$BUILD_DIR/assets/public"
GEN_DIR="$BUILD_DIR/gen"
CLASSES_DIR="$BUILD_DIR/classes"
DEX_DIR="$BUILD_DIR/dex"
DIST_DIR="$PROJECT_DIR/dist"
OUT_APK="$DIST_DIR/NET-Flex-v1.3.3-android.apk"
KEYSTORE="$SCRIPT_DIR/debug.keystore"

for bin in "$AAPT2" "$D8" "$ZIPALIGN" "$APKSIGNER" "$PLATFORM_JAR"; do
  if [[ ! -e "$bin" ]]; then
    echo "Missing Android SDK tool/file: $bin" >&2
    exit 1
  fi
done

rm -rf "$BUILD_DIR"
mkdir -p "$ASSETS_DIR" "$GEN_DIR" "$CLASSES_DIR" "$DEX_DIR" "$DIST_DIR"

echo "[1/7] Syncing web assets from public/ ..."
cp -r "$PROJECT_DIR/public/." "$ASSETS_DIR/"

echo "[2/7] Compiling Android resources with aapt2..."
"$AAPT2" compile --dir "$SCRIPT_DIR/res" -o "$BUILD_DIR/compiled-res.zip"

echo "[3/7] Linking APK & generating R.java..."
"$AAPT2" link \
  -I "$PLATFORM_JAR" \
  --manifest "$SCRIPT_DIR/AndroidManifest.xml" \
  -A "$BUILD_DIR/assets" \
  --java "$GEN_DIR" \
  -o "$BUILD_DIR/unaligned.apk" \
  --auto-add-overlay \
  "$BUILD_DIR/compiled-res.zip"

echo "[4/7] Compiling Java sources..."
mapfile -t JAVA_FILES < <(find "$SCRIPT_DIR/src" "$GEN_DIR" -name '*.java')
javac --release 11 -encoding UTF-8 -cp "$PLATFORM_JAR" -d "$CLASSES_DIR" "${JAVA_FILES[@]}"

echo "[5/7] Converting bytecode to DEX with d8..."
mapfile -t CLASS_FILES < <(find "$CLASSES_DIR" -name '*.class')
"$D8" --min-api 24 --lib "$PLATFORM_JAR" --output "$DEX_DIR" "${CLASS_FILES[@]}"

python3 - "$BUILD_DIR/unaligned.apk" "$DEX_DIR/classes.dex" <<'PY'
import sys, zipfile
apk_path, dex_path = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(apk_path, 'a', compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(dex_path, 'classes.dex')
PY

echo "[6/7] Aligning & signing APK..."
"$ZIPALIGN" -f -p 4 "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/aligned.apk"

if [[ ! -f "$KEYSTORE" ]]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias netflex \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -storepass netflex123 \
    -keypass netflex123 \
    -dname "CN=NET-Flex, O=NET-Flex, C=IT" >/dev/null 2>&1
fi

"$APKSIGNER" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias netflex \
  --ks-pass pass:netflex123 \
  --key-pass pass:netflex123 \
  --out "$OUT_APK" \
  "$BUILD_DIR/aligned.apk"

echo "[7/7] Verifying APK signature..."
"$APKSIGNER" verify --verbose "$OUT_APK"
echo "APK built successfully: $OUT_APK"
ls -lh "$OUT_APK"
