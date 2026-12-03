#!/bin/bash
# Builds the FFmpegKitNext artefact for one platform and variant from the upstream tag in UPSTREAM, with the Despia
# component allow-list (allowlist.json) and writes the proof files beside it. Runs on a build host, never the Pro:
#   android: an OVH slot (ovh-take.sh), x86_64 Linux, Android NDK r27d, JDK 17, the Android SDK
#   ios:     an M4 lane (ios-lane.sh), Xcode, autoconf/automake/libtool/pkg-config/nasm (brew) on the lane
# usage: build.sh <android|ios> <variant> <work-dir> <out-dir>
# Writes <out-dir>: <platform>-<variant>.zip, components.json, strings.txt, SHA256SUMS, build.log, source/ (the
# source offer bundle: the upstream trees and every fetched dependency source as built).
set -euo pipefail
PLATFORM=${1:?platform} VARIANT=${2:?variant} WORK=${3:?work dir} OUT=${4:?out dir}
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/UPSTREAM"
mkdir -p "$WORK" "$OUT"
KIT="$WORK/kit"
if [ ! -d "$KIT/.git" ]; then git clone -q "$repo" "$KIT"; fi
git -C "$KIT" rev-parse -q --verify "refs/tags/$tag" >/dev/null || git -C "$KIT" fetch -q --tags
git -C "$KIT" checkout -q -f "$tag"
[ "$(git -C "$KIT" rev-parse HEAD)" = "$commit" ] || { echo "build: tag $tag is not commit $commit"; exit 2; }
if [ "$PLATFORM" != ios ]; then git -C "$KIT" clean -fdxq -e src -e prebuilt; fi   # ios: keeps the pre-generated autotools files (below)
for p in "$HERE"/patches/*-"$PLATFORM".patch; do git -C "$KIT" apply --check "$p" && git -C "$KIT" apply "$p"; done
export DESPIA_COMPONENT_FLAGS; DESPIA_COMPONENT_FLAGS=$(python3 "$HERE/flags.py" "$PLATFORM" "$VARIANT")
case "$DESPIA_COMPONENT_FLAGS" in *enable-gpl*|*enable-nonfree*|*libx264*|*libx265*) echo "build: refused flag in the allow-list"; exit 2;; esac
export DESPIA_LIBS; DESPIA_LIBS=$(python3 "$HERE/flags.py" "$PLATFORM" "$VARIANT" libs)   # external libraries of the variant, empty for min
cd "$KIT"
case "$PLATFORM" in
  android)
    : "${ANDROID_SDK_ROOT:?}" "${ANDROID_NDK_ROOT:?}"
    export HOST_CC=${HOST_CC:-gcc}   # the upstream script needs a build-machine C compiler
    ./android.sh --api-level=24 --enable-lib-android-media-codec --enable-lib-android-zlib --no-ffmpeg-kit-protocols $DESPIA_LIBS \
      --disable-arch-arm-v7a --disable-arch-x86 --jobs="$(nproc)" -f ;;
  ios)
    # The lane Macs ship no autoconf, automake, libtool, pkg-config, GNU sed, meson or ninja. The captions variant builds
    # external libraries from git sources (autoreconf/autogen and meson), so those tools must be on PATH (the build host
    # installs them from release tarballs and pip, see the HANDOFF). For the min variant, which has no external library, the
    # older shim path remains: the autotools outputs of apple/ are generated on Linux (pregen-autotools.sh), autoreconf is a
    # no-op and pkg-config only answers the zlib flag queries.
    if ! command -v autoreconf >/dev/null 2>&1 || ! command -v pkg-config >/dev/null 2>&1; then
      [ -n "$DESPIA_LIBS" ] && { echo "build: variant $VARIANT needs real autoconf and pkg-config on PATH"; exit 2; }
      [ -f "$KIT/apple/configure" ] || { echo "build: apple/configure missing; run pregen-autotools.sh on Linux first"; exit 2; }
      SHIM="$WORK/shim"; mkdir -p "$SHIM"
      printf '#!/bin/sh\nexit 0\n' > "$SHIM/autoreconf"
      printf '#!/bin/sh\ncase "$*" in *--exists*|*--modversion*|*--atleast*) exit 1;; esac\nexit 0\n' > "$SHIM/pkg-config"
      chmod +x "$SHIM/autoreconf" "$SHIM/pkg-config"; export PATH="$SHIM:$PATH"
    fi
    # GNU sed 4.9 (gnu.org, sha256 6e226b73...5181) built from source on the lane: the stock BSD sed is refused by the upstream script.
    export SED=${SED:-$WORK/../tools/gnu/bin/sed}
    ./ios.sh --xcframework --enable-lib-ios-videotoolbox --enable-lib-ios-audiotoolbox --enable-lib-ios-zlib \
      --no-ffmpeg-kit-protocols $DESPIA_LIBS --disable-arch-arm64-mac-catalyst --disable-arch-arm64e --disable-arch-x86-64 \
      --disable-arch-x86-64-mac-catalyst --jobs="$(sysctl -n hw.ncpu)" -f ;;
  *) echo "build: unknown platform"; exit 2;;
esac
cp build.log "$OUT/build.log"
echo "build: upstream script finished; collect the proof files with collect.sh"
