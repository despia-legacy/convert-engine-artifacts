#!/bin/bash
# Applies patches/0001 (one argument of gstamcvideoenc.c) to the vendor's static libgstandroidmedia.a, so build-android.sh links a corrected
# androidmedia plugin. The archive is not rebuilt from the whole source: only the one object is compiled again, with the NDK, and swapped in.
#
#   usage: patch-androidmedia.sh <sdk-root> <ndk-root> <androidmedia-source-dir> <out-sdk-root>
#   <sdk-root>   the arm64 folder of gstreamer-1.0-android-universal-1.28.9.tar.xz (sha256 04ca3f41...1a53)
#   <androidmedia-source-dir>  subprojects/gst-plugins-bad/sys/androidmedia of the gstreamer-1.28.9 sources (source/SOURCES.txt of the artifact repository)
#   <out-sdk-root>  a new folder (must not exist): a copy of <sdk-root> made of hard links, with libgstandroidmedia.a replaced
# Then: build-android.sh <out-sdk-root> <ndk-root> <android.jar> tests/plugins.json <out-dir>. check_built.py must still pass (14 plugins, no GPL symbol).
set -euo pipefail
SDK=${1:?sdk-root} NDK=${2:?ndk-root} SRC=${3:?androidmedia-source-dir} OUTSDK=${4:?out-sdk-root}
HERE=$(cd "$(dirname "$0")" && pwd)
[ ! -e "$OUTSDK" ] || { echo "patch-androidmedia: $OUTSDK exists" >&2; exit 2; }
TC=$NDK/toolchains/llvm/prebuilt/linux-x86_64; CC=$TC/bin/aarch64-linux-android24-clang; AR=$TC/bin/llvm-ar
export PKG_CONFIG_PATH=$SDK/lib/pkgconfig PKG_CONFIG_LIBDIR=$SDK/lib/pkgconfig
T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT
A=$SDK/lib/gstreamer-1.0/libgstandroidmedia.a
M=$($AR t "$A" | grep -x 'gstamcvideoenc.c.o')
cp -R "$SRC" "$T/src"
# the patch file starts with a prose header; patch ignores everything before the first ---
( cd "$T/src" && patch -p5 < "$HERE/patches/0001-androidmedia-avc-output-level-uses-the-level.patch" )
grep -q 'gst_amc_avc_level_to_string (amc_level)' "$T/src/gstamcvideoenc.c"
printf '#define PACKAGE "gst-plugins-bad"\n#define VERSION "1.28.9"\n#define GST_PACKAGE_NAME "GStreamer Bad Plug-ins"\n#define GST_PACKAGE_ORIGIN "https://gstreamer.freedesktop.org"\n#define GST_LICENSE "LGPL"\n' > "$T/src/config.h"
$CC -O2 -fPIC -DHAVE_CONFIG_H -DHAVE_JNI_H -DHAVE_NDKMEDIA -DPLUGIN_NAME=androidmedia -DGST_USE_UNSTABLE_API -DGST_PLUGINS_BAD_API -I"$T/src" \
  $(pkg-config --cflags gstreamer-1.0 gstreamer-video-1.0 gstreamer-audio-1.0 gstreamer-pbutils-1.0 gstreamer-gl-1.0 gmodule-no-export-2.0) \
  -c "$T/src/gstamcvideoenc.c" -o "$T/$M"
# The exported symbols must be the same as the vendor object's (only compiler-local ones may differ).
mkdir -p "$T/old" && ( cd "$T/old" && $AR x "$A" "$M" )
$TC/bin/llvm-nm -g --defined-only "$T/old/$M" | awk '{print $2, $3}' | sort > "$T/old.syms"
$TC/bin/llvm-nm -g --defined-only "$T/$M" | awk '{print $2, $3}' | sort > "$T/new.syms"
diff "$T/old.syms" "$T/new.syms" || { echo "patch-androidmedia: exported symbols differ" >&2; exit 3; }
mkdir -p "$OUTSDK" && cp -al "$SDK/." "$OUTSDK/"
rm -f -- "${OUTSDK:?}/lib/gstreamer-1.0/libgstandroidmedia.a"
cp "$A" "$OUTSDK/lib/gstreamer-1.0/libgstandroidmedia.a"
( cd "$T" && $AR r "$OUTSDK/lib/gstreamer-1.0/libgstandroidmedia.a" "$M" )
echo "patched $OUTSDK/lib/gstreamer-1.0/libgstandroidmedia.a (sha256 $(sha256sum "$OUTSDK/lib/gstreamer-1.0/libgstandroidmedia.a" | cut -d' ' -f1))"
