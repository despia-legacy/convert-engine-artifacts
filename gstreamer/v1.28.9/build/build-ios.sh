#!/bin/bash
# Builds the iOS engine of the gstreamer package: ONE dynamic GStreamer.framework (a Mach-O MH_DYLIB, install name
# @rpath/GStreamer.framework/GStreamer) holding GStreamer 1.28.9, the plugins of tests/plugins.json (ios) and the package's own
# engine (ios/fpgst_ios.c), linked from the vendor's static libGStreamer.a (the iOS xcframework of the GStreamer project). The
# framework is embedded and signed in the app and can be replaced; it is never linked statically into the app. Members of the
# vendor archive that nothing references (x264, a52dec, dtsdec, x265 and all the plugins outside the list) are not pulled in.
#
#   usage: build-ios.sh <xcframework-dir> <ios-sdk> <toolchain-bin> <plugins.json> <out-dir> <simulator-sdk>
#   <xcframework-dir>  the GStreamer.xcframework folder of gstreamer-1.28.9-xcframework.tar.xz (sha256 935142...bbf29c, see UPSTREAM)
#   <ios-sdk>          an iPhoneOS.sdk (the .tbd stubs of the system frameworks are what is linked against)
#   <simulator-sdk>    an iPhoneSimulator.sdk: the framework has a device slice and an arm64 simulator slice
#   <toolchain-bin>    a clang bin folder (Xcode's: /Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin)
# Compiles on Linux too, but linking needs a Mac (Apple's ld): run it on an M4. Writes <out-dir>/GStreamer.framework (+ GStreamer.xcframework.zip inputs) and check.txt, SHA256SUMS.
# Run it detached and niced: nice -n 10 ./build-ios.sh ...
set -euo pipefail
XCF=${1:?xcframework-dir} SDK=${2:?ios-sdk} TC=${3:?toolchain-bin} PLUGINS_JSON=${4:?plugins.json} OUT=${5:?out-dir} SIMSDK=${6:?simulator-sdk}
HERE=$(cd "$(dirname "$0")" && pwd)
CHECK_FW=$HERE/../../../android/packages/core/gstreamer/tests/check_ios_framework.py
CHECK_BUILT=$(dirname "$PLUGINS_JSON")/check_built.py
mkdir -p "$OUT" && OUT=$(cd "$OUT" && pwd)
PLUGINS=$(python3 -I -c 'import json,sys; print(" ".join(p["name"] for p in json.load(open(sys.argv[1]))["plugins"]["ios"]))' "$PLUGINS_JSON")
DEVSLICE=$XCF/ios-arm64
SIMSLICE=
for d in "$XCF"/ios-*-simulator; do [ -d "$d" ] && SIMSLICE=$d; done
[ -n "$SIMSLICE" ] || { echo "build-ios.sh: no simulator slice under $XCF" >&2; exit 2; }
[ "$(uname)" = Darwin ] || { echo "build-ios.sh: linking an iOS dylib needs Apple's linker (ld64.lld cannot link for iOS); run it on a Mac" >&2; exit 2; }

# Glue: registers the listed plugins (what GST_PLUGIN_STATIC_REGISTER does) and loads the TLS module of GIO.
{
  echo '#include <glib.h>'
  for p in $PLUGINS; do echo "extern void gst_plugin_${p}_register (void);"; done
  echo 'extern void g_io_openssl_load (gpointer data);'
  echo 'void fpgst_register_plugins (void) {'
  for p in $PLUGINS; do echo "  gst_plugin_${p}_register ();"; done
  echo '}'
} > "$OUT/glue.c"
# Exported: only the engine's four entry points (fpgst_set: FC41). Everything else of GStreamer stays inside the framework.
printf '_fpgst_init\n_fpgst_start\n_fpgst_stop\n_fpgst_set\n' > "$OUT/exports.txt"
U=""; for p in $PLUGINS; do U="$U -Wl,-u,_gst_plugin_${p}_register"; done
: > "$OUT/check.txt"; : > "$OUT/SHA256SUMS"

# link_one <name> <slice-dir> <sdk> <arch> <target>: one thin dylib at $OUT/thin/<name>-<arch>
link_one() {
  local name=$1 slice=$2 sdk=$3 arch=$4 target=$5 o lib
  o=$OUT/obj/$name-$arch
  mkdir -p "$o" "$OUT/thin"
  lib=$(ls "$slice"/libGStreamer*.a | head -n 1)
  local -a inc=(-I"$slice/Headers"); [ -d "$slice/Headers/$arch" ] && inc+=(-I"$slice/Headers/$arch")
  "$TC/clang" -target "$target" -isysroot "$sdk" "${inc[@]}" -Wall -O2 -fPIC -c "$OUT/glue.c" -o "$o/glue.o"
  "$TC/clang" -target "$target" -isysroot "$sdk" "${inc[@]}" -Wall -O2 -fPIC -c "$HERE/ios/fpgst_ios.c" -o "$o/fpgst_ios.o"
  "$TC/clang" -target "$target" -isysroot "$sdk" -dynamiclib -o "$OUT/thin/$name-$arch" \
    -install_name @rpath/GStreamer.framework/GStreamer -compatibility_version 1.0.0 -current_version 1.28.9 \
    "$o/glue.o" "$o/fpgst_ios.o" "$lib" $U -Wl,-u,_g_io_openssl_load \
    -Wl,-exported_symbols_list,"$OUT/exports.txt" -Wl,-dead_strip -Wl,-map,"$OUT/link-$name-$arch.map" \
    -framework Foundation -framework CoreFoundation -framework AVFoundation -framework CoreMedia -framework CoreVideo \
    -framework VideoToolbox -framework AudioToolbox -framework CoreAudio -framework Security -framework CFNetwork \
    -framework SystemConfiguration \
    -framework UIKit -framework QuartzCore -framework CoreGraphics -framework IOSurface -framework Metal -framework OpenGLES \
    -framework AssetsLibrary -lc++ -lz -liconv -lresolv
  grep -oE '[^/ ]+\.a\([^)]*\)' "$OUT/link-$name-$arch.map" | sort -u > "$OUT/linked-members-$name-$arch.txt" || true
  # Each thin binary registers exactly the listed plugins and holds no GPL library.
  python3 -I "$CHECK_BUILT" "$PLUGINS_JSON" ios "$OUT/thin/$name-$arch" | sed "s#$OUT/thin/##" | tee -a "$OUT/check.txt"
}

# assemble <name> <platform> <arch>...: $OUT/<name>/GStreamer.framework, ad-hoc signed (the app build signs it again when it embeds it)
assemble() {
  local name=$1 platform=$2 a fw; shift 2
  fw=$OUT/$name/GStreamer.framework
  mkdir -p "$fw/Headers" "$fw/Modules"
  local -a thin=(); for a in "$@"; do thin+=("$OUT/thin/$name-$a"); done
  xcrun lipo -create "${thin[@]}" -output "$fw/GStreamer"
  cp "$HERE/ios/FPGstEngine.h" "$fw/Headers/FPGstEngine.h"
  cp "$HERE/ca/ca-certificates.crt" "$fw/ca-certificates.crt"   # Mozilla CA bundle (MPL-2.0), for rtmps and rtsps
  printf 'framework module GStreamer {\n  header "FPGstEngine.h"\n  export *\n}\n' > "$fw/Modules/module.modulemap"
  python3 -I - "$fw/Info.plist" "$platform" <<'P'
import plistlib, sys
plistlib.dump({"CFBundleIdentifier": "org.freedesktop.gstreamer.GStreamer", "CFBundleName": "GStreamer", "CFBundleExecutable": "GStreamer",
               "CFBundlePackageType": "FMWK", "CFBundleShortVersionString": "1.28.9", "CFBundleVersion": "1.28.9",
               "MinimumOSVersion": "16.0", "CFBundleSupportedPlatforms": [sys.argv[2]]}, open(sys.argv[1], "wb"))
P
  codesign --force --sign - "$fw"
  python3 -I "$CHECK_FW" "$fw" | sed "s#^#$name: #" | tee -a "$OUT/check.txt"
  ( cd "$OUT" && shasum -a 256 "$name/GStreamer.framework/GStreamer" "$name/GStreamer.framework/Info.plist" >> SHA256SUMS )
}

link_one ios-arm64 "$DEVSLICE" "$SDK" arm64 arm64-apple-ios16.0
# arm64 only: the published file must stay under jsDelivr's 20 MB per-file limit (with x86_64 the zip is 22 MB), and Simulator builds of
# this tree are arm64 (tools/ops/compile-ios-pkg.sh, PK77).
SIMARCHS=arm64
for a in $SIMARCHS; do link_one ios-simulator "$SIMSLICE" "$SIMSDK" "$a" "$a-apple-ios16.0-simulator"; done
cat "$OUT"/linked-members-*.txt | sort -u > "$OUT/linked-members.txt"
assemble ios-arm64 iPhoneOS arm64
assemble ios-simulator iPhoneSimulator $SIMARCHS
rm -rf -- "${OUT:?}/GStreamer.xcframework" "${OUT:?}/GStreamer.xcframework.zip"
xcodebuild -create-xcframework -framework "$OUT/ios-arm64/GStreamer.framework" -framework "$OUT/ios-simulator/GStreamer.framework" -output "$OUT/GStreamer.xcframework"
ditto -c -k --keepParent --norsrc "$OUT/GStreamer.xcframework" "$OUT/GStreamer.xcframework.zip"
( cd "$OUT" && shasum -a 256 GStreamer.xcframework.zip | tee -a SHA256SUMS ); ls -l "$OUT/GStreamer.xcframework.zip"
rm -rf -- "${OUT:?}/obj" "${OUT:?}/thin"
