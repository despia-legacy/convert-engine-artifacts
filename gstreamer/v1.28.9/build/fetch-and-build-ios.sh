#!/bin/bash
# Fetches the vendor's iOS GStreamer SDK and links the dynamic GStreamer.framework of the gstreamer package on a Mac (an M4 lane).
#
#   usage: fetch-and-build-ios.sh [--check-only] <work-dir>
#   <work-dir>    an absolute path OUTSIDE the checkout; this script writes only there (gst-ios.tar.xz, sdk/, out/)
#   --check-only  validates the arguments and the tools, tests that the one download can start, then stops (nothing is downloaded)
#
# It needs no GitHub and no network but ONE download: https://gstreamer.freedesktop.org/data/pkg/ios/1.28.9/gstreamer-1.28.9-xcframework.tar.xz
# (1154390296 bytes, sha256 935142321b865ab4abbf6a1c1a437ac234061111edbbc35d922783d17bbbf29c; the script fails unless it matches).
# If <work-dir>/gst-ios.tar.xz is already there (copied in by hand) and its sha256 matches, nothing is downloaded. Run it from
# the checkout: bash HANDOFF/engine-build/gstreamer/fetch-and-build-ios.sh <work-dir>. It does not publish and does not touch git.
#
# Exit codes: 0 done; 2 bad arguments; 3 the vendor host cannot be reached (nothing was downloaded); 4 a tool is missing;
# 5 the download failed or its sha256/size is wrong; 6 the build failed or a check failed.
set -euo pipefail

URL=https://gstreamer.freedesktop.org/data/pkg/ios/1.28.9/gstreamer-1.28.9-xcframework.tar.xz
SHA=935142321b865ab4abbf6a1c1a437ac234061111edbbc35d922783d17bbbf29c
SIZE=1154390296

die() { code=$1; shift; echo "fetch-and-build-ios: $*" >&2; exit "$code"; }

CHECK_ONLY=0
if [ "${1:-}" = "--check-only" ]; then CHECK_ONLY=1; shift; fi
[ "$#" -eq 1 ] || die 2 "usage: fetch-and-build-ios.sh [--check-only] <work-dir>"
W=$1
case "$W" in /*) ;; *) die 2 "the work dir must be an absolute path: $W" ;; esac
case "$W" in */|*/./*|*/../*|*/..|*/.) die 2 "the work dir must be a plain absolute path without a trailing slash, . or ..: $W" ;; esac
[ "$W" != "/" ] || die 2 "the work dir cannot be /"

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
case "$W" in "$REPO"|"$REPO"/*) die 2 "the work dir must be outside the checkout ($REPO): $W" ;; esac
[ -f "$HERE/build-ios.sh" ] || die 2 "build-ios.sh is not next to this script"

for tool in curl tar python3 nice xcrun xcodebuild codesign ditto otool shasum; do
  command -v "$tool" >/dev/null 2>&1 || die 4 "the tool '$tool' is missing (this script runs on a Mac with Xcode)"
done
SDKROOT_IOS=$(xcrun --sdk iphoneos --show-sdk-path) || die 4 "xcrun cannot find the iphoneos SDK"
CLANG=$(xcrun --find clang) || die 4 "xcrun cannot find clang"
TCBIN=$(dirname "$CLANG")
SDKROOT_SIM=$(xcrun --sdk iphonesimulator --show-sdk-path) || die 4 "xcrun cannot find the iphonesimulator SDK"
[ -d "$SDKROOT_IOS" ] || die 4 "the iphoneos SDK path is not a folder: $SDKROOT_IOS"

have_tarball() {
  [ -f "$W/gst-ios.tar.xz" ] || return 1
  [ "$(shasum -a 256 "$W/gst-ios.tar.xz" | cut -d' ' -f1)" = "$SHA" ]
}

if ! have_tarball; then
  # Reachability first: a HEAD request, short timeouts. The M4 lanes may not reach the vendor host.
  if ! curl -sSI --connect-timeout 10 --max-time 20 -o /dev/null "$URL"; then
    die 3 "cannot reach the vendor host (gstreamer.freedesktop.org); nothing was downloaded. Copy gst-ios.tar.xz (sha256 $SHA) into $W and run again."
  fi
fi
if [ "$CHECK_ONLY" -eq 1 ]; then
  echo "fetch-and-build-ios: check-only OK: arguments, tools (sdk $SDKROOT_IOS, clang $CLANG) and the download are fine; stopped before the download"
  exit 0
fi

mkdir -p "$W"
if ! have_tarball; then
  curl -fL --retry 2 --connect-timeout 20 --max-time 3000 -o "$W/gst-ios.tar.xz.part" "$URL" || die 5 "the download failed"
  mv "$W/gst-ios.tar.xz.part" "$W/gst-ios.tar.xz"
  GOT=$(shasum -a 256 "$W/gst-ios.tar.xz" | cut -d' ' -f1)
  [ "$GOT" = "$SHA" ] || die 5 "sha256 mismatch: got $GOT, expected $SHA"
fi
GOTSIZE=$(wc -c < "$W/gst-ios.tar.xz" | tr -d ' ')
[ "$GOTSIZE" = "$SIZE" ] || die 5 "size mismatch: got $GOTSIZE, expected $SIZE"

# The device and the simulator slices are needed; start from empty folders (guarded: only inside the work dir).
SDKDIR=$W/sdk
OUT=$W/out
[ -n "$W" ] && rm -rf -- "${SDKDIR:?}" "${OUT:?}"
mkdir -p "$SDKDIR" "$OUT"
tar -xJf "$W/gst-ios.tar.xz" -C "$SDKDIR"
ls "$SDKDIR/GStreamer.xcframework"
[ -f "$SDKDIR/GStreamer.xcframework/ios-arm64/libGStreamer.a" ] || die 5 "libGStreamer.a is not in the vendor archive"

BUILD_RC=0
nice -n 10 bash "$HERE/build-ios.sh" "$SDKDIR/GStreamer.xcframework" "$SDKROOT_IOS" "$TCBIN" \
  "$REPO/ios/packages/core/gstreamer/tests/plugins.json" "$OUT" "$SDKROOT_SIM" > "$OUT/build.log" 2>&1 || BUILD_RC=$?
if [ "$BUILD_RC" -ne 0 ]; then
  tail -n 30 "$OUT/build.log" >&2 || true
  die 6 "build-ios.sh failed with status $BUILD_RC; the whole log is $OUT/build.log"
fi

FWBIN=$OUT/ios-arm64/GStreamer.framework/GStreamer
{ echo "== otool -hv"; otool -hv "$FWBIN"; } > "$OUT/otool-hv.txt" 2>&1
{ echo "== otool -L"; otool -L "$FWBIN"; } > "$OUT/otool-L.txt" 2>&1
{ echo "== otool -D"; otool -D "$FWBIN"; } > "$OUT/otool-D.txt" 2>&1
grep -q 'DYLIB' "$OUT/otool-hv.txt" || die 6 "the framework binary is not a DYLIB (see $OUT/otool-hv.txt)"
grep -q '@rpath/GStreamer.framework/GStreamer' "$OUT/otool-D.txt" || die 6 "unexpected install name (see $OUT/otool-D.txt)"
if grep -E 'x264|x265|a52dec|dtsdec' "$OUT/linked-members.txt" >/dev/null 2>&1; then die 6 "a GPL archive member was linked (see $OUT/linked-members.txt)"; fi

ZIPSHA=$(shasum -a 256 "$OUT/GStreamer.xcframework.zip" | cut -d' ' -f1)
ZIPSIZE=$(wc -c < "$OUT/GStreamer.xcframework.zip" | tr -d ' ')
echo "fetch-and-build-ios: DONE zip sha256 $ZIPSHA size $ZIPSIZE; framework sha256 $(shasum -a 256 "$FWBIN" | cut -d' ' -f1); results in $OUT (build.log check.txt SHA256SUMS otool-hv.txt otool-L.txt otool-D.txt linked-members.txt); nothing was published"
