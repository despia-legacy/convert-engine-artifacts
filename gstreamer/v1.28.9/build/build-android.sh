#!/bin/bash
# Builds the Android engine AAR of the gstreamer package: ONE shared libgstreamer_android.so (GStreamer 1.28.9 and the plugins of
# tests/plugins.json) linked from the vendor's static libraries with the NDK, a small libfpgstreamer.so (fpgst.c, the package's own
# code, a separate library that links to the first one), the GStreamer Java glue classes, the CA bundle, in one AAR.
#
#   usage: build-android.sh <sdk-root> <ndk-root> <android-jar> <plugins.json> <out-dir>
#   <sdk-root>  the arm64 folder of gstreamer-1.0-android-universal-1.28.9.tar.xz (sha256 04ca3f41...1a53, see UPSTREAM)
#   <ndk-root>  Android NDK r27d (27.3.13750724)
# Writes <out-dir>: android.aar, libgstreamer_android.so, libfpgstreamer.so, link.map, linked-archives.txt, check.txt, SHA256SUMS.
# Run it detached and niced: nice -n 10 ./build-android.sh ...
set -euo pipefail
SDK=${1:?sdk-root} NDK=${2:?ndk-root} ANDROID_JAR=${3:?android.jar} PLUGINS_JSON=${4:?plugins.json} OUT=${5:?out-dir}
HERE=$(cd "$(dirname "$0")" && pwd)
TC=$NDK/toolchains/llvm/prebuilt/linux-x86_64
CC=$TC/bin/aarch64-linux-android24-clang
CXX=$TC/bin/aarch64-linux-android24-clang++
mkdir -p "$OUT" && OUT=$(cd "$OUT" && pwd)
export PKG_CONFIG_PATH=$SDK/lib/pkgconfig PKG_CONFIG_LIBDIR=$SDK/lib/pkgconfig

PLUGINS=$(python3 -I -c 'import json,sys; print(" ".join(p["name"] for p in json.load(open(sys.argv[1]))["plugins"]["android"]))' "$PLUGINS_JSON")
DECL="" REG=""
for p in $PLUGINS; do DECL="$DECL GST_PLUGIN_STATIC_DECLARE($p);"; REG="$REG GST_PLUGIN_STATIC_REGISTER($p);"; done
sed "s/@PLUGINS_DECLARATION@/$DECL/g; s/@PLUGINS_REGISTRATION@/$REG/g; s/@G_IO_MODULES_LOAD@/GST_G_IO_MODULE_LOAD(openssl);/g; s/@G_IO_MODULES_DECLARE@/GST_G_IO_MODULE_DECLARE(openssl);/g" \
  "$SDK/share/gst-android/ndk-build/gstreamer_android-1.0.c.in" > "$OUT/glue.c"
$CC $(pkg-config --cflags gstreamer-1.0 gio-2.0) -Wall -Werror -c "$OUT/glue.c" -o "$OUT/glue.o"

# Modules the plugins use. gio-2.0 and the gio openssl module carry TLS (rtmps, rtsps, srt over TLS-less UDP needs none).
MODULES="gstreamer-app-1.0 gstreamer-video-1.0 gstreamer-audio-1.0 gstreamer-rtsp-1.0 gstreamer-sdp-1.0 gstreamer-rtp-1.0 gstreamer-pbutils-1.0 gstreamer-tag-1.0 gstreamer-codecparsers-1.0 gstreamer-mpegts-1.0 gstreamer-net-1.0 gstreamer-allocators-1.0 gstreamer-base-1.0 gstreamer-gl-1.0 gstreamer-rtsp-server-1.0 gstreamer-photography-1.0 srt vo-aacenc libssl libcrypto gio-2.0"
LIBS=$(pkg-config --static --libs-only-l gstreamer-1.0 $MODULES | tr ' ' '\n' | grep -v -x -e '-lc++_shared' -e '-lc++' | awk '!s[$0]++' | tr '\n' ' ')   # libsrt is C++: libc++ is linked statically by -static-libstdc++ below
PL=""; for p in $PLUGINS; do PL="$PL -lgst$p"; done
$CXX -static-libstdc++ -shared -o "$OUT/libgstreamer_android.unstripped.so" "$OUT/glue.o" -L"$SDK/lib" -L"$SDK/lib/gstreamer-1.0" \
  -Wl,--whole-archive -lgstreamer-1.0 -lglib-2.0 -lgobject-2.0 -Wl,--no-whole-archive $PL $LIBS "$SDK/lib/gio/modules/libgioopenssl.a" \
  -llog -lz -lEGL -lGLESv2 -landroid -lOpenSLES -Wl,-soname,libgstreamer_android.so -Wl,-no-undefined -Wl,-z,max-page-size=16384 \
  -Wl,--gc-sections -Wl,-Map="$OUT/link.map"
grep -oE '[^ ]+\.a\(' "$OUT/link.map" | sed 's#.*/##; s/($//' | sort -u > "$OUT/linked-archives.txt"
$TC/bin/llvm-strip --strip-unneeded -o "$OUT/libgstreamer_android.so" "$OUT/libgstreamer_android.unstripped.so"
$CC -Wall -Werror -O2 -fPIC -shared $(pkg-config --cflags gstreamer-1.0) "$HERE/fpgst.c" -o "$OUT/libfpgstreamer.unstripped.so" \
  -L"$OUT" -l:libgstreamer_android.unstripped.so -llog -Wl,-soname,libfpgstreamer.so -Wl,-z,max-page-size=16384
$TC/bin/llvm-strip --strip-unneeded -o "$OUT/libfpgstreamer.so" "$OUT/libfpgstreamer.unstripped.so"
rm -f -- "${OUT:?}/glue.o" "${OUT:?}"/*.unstripped.so

# The built libraries must hold exactly the listed plugins and no GPL library.
SO_SHA=$(sha256sum "$OUT/libgstreamer_android.so" | cut -d' ' -f1)
python3 -I "$(dirname "$PLUGINS_JSON")/check_built.py" "$PLUGINS_JSON" android "$OUT/libgstreamer_android.so" | sed "s#$OUT/libgstreamer_android.so#libgstreamer_android.so (sha256 $SO_SHA)#" | tee "$OUT/check.txt"

# Java glue of the vendor SDK, unmodified, and the AAR.
WORK=$(mktemp -d "$OUT/aar.XXXXXX")
mkdir -p "$WORK/classes" "$WORK/aar/jni/arm64-v8a" "$WORK/aar/assets/ssl/certs"
JSRC=$SDK/share/gst-android/ndk-build
javac -nowarn -source 8 -target 8 -cp "$ANDROID_JAR" -d "$WORK/classes" "$JSRC/GStreamer.java" "$JSRC"/androidmedia/*.java 2> "$OUT/javac.txt" || { cat "$OUT/javac.txt"; exit 1; }
(cd "$WORK/classes" && jar --create --file "$WORK/aar/classes.jar" --date 2026-01-01T00:00:00Z .)
cp "$OUT/libgstreamer_android.so" "$OUT/libfpgstreamer.so" "$WORK/aar/jni/arm64-v8a/"
cp "$SDK/etc/ssl/certs/ca-certificates.crt" "$WORK/aar/assets/ssl/certs/"
cp "$HERE/aar/AndroidManifest.xml" "$HERE/aar/proguard.txt" "$WORK/aar/"
: > "$WORK/aar/R.txt"
python3 -I - "$WORK/aar" "$OUT/android.aar" <<'PY'
import os, sys, zipfile
root, out = sys.argv[1], sys.argv[2]
names = sorted(os.path.relpath(os.path.join(d, f), root) for d, _s, fs in os.walk(root) for f in fs)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for n in names:
        info = zipfile.ZipInfo(n, (2026, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        with open(os.path.join(root, n), "rb") as fh:
            z.writestr(info, fh.read())
PY
rm -rf -- "${WORK:?}"
(cd "$OUT" && sha256sum android.aar libgstreamer_android.so libfpgstreamer.so > SHA256SUMS && cat SHA256SUMS)
