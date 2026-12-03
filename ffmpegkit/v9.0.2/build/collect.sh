#!/bin/bash
# Collects the proof files of one built artefact. Runs on the build host, after build.sh.
# usage: collect.sh <android|ios> <variant> <kit-dir> <out-dir>
# Writes <out-dir>: <platform>-<variant>.<aar|xcframeworks.zip>, strings.txt (configuration string, license strings),
# sizes.txt (per architecture, raw and compressed), checks.txt (T-LINK/T-16K/T-POLICY facts), SHA256SUMS.
set -euo pipefail
PLATFORM=${1:?} VARIANT=${2:?} KIT=${3:?} OUT=${4:?}
mkdir -p "$OUT"; X="$OUT/x"; mkdir -p "$X"
conf() { strings -a "$1" | grep -E -- '--enable-version3' | head -1; }
case "$PLATFORM" in
  android)
    AAR=$(ls "$KIT"/prebuilt/bundle-android-aar-*/com/arthenica/ffmpeg-kit-next/*/ffmpeg-kit-next-*.aar)
    cp "$AAR" "$OUT/android-$VARIANT.aar"; (cd "$X" && unzip -oq "$OUT/android-$VARIANT.aar")
    : > "$OUT/strings.txt"; : > "$OUT/sizes.txt"; : > "$OUT/checks.txt"
    for abi in arm64-v8a armeabi-v7a x86_64; do
      u=$(ls "$X"/jni/$abi/libavutil*.so); c=$(ls "$X"/jni/$abi/libavcodec*.so)
      { echo "[$abi] $(strings -a "$c" | grep -m1 'libavcodec license')"; echo "[$abi] config: $(conf "$u")"; } >> "$OUT/strings.txt"
      python3 - "$X/jni/$abi" "$abi" >> "$OUT/sizes.txt" <<'P'
import sys,os,zipfile,io
d,abi=sys.argv[1:3]; raw=0; b=io.BytesIO()
with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED,compresslevel=9) as z:
    for f in sorted(os.listdir(d)):
        raw+=os.path.getsize(os.path.join(d,f)); z.write(os.path.join(d,f),f)
print(f"{abi} raw={raw} deflate={len(b.getvalue())}")
P
      for so in "$X"/jni/$abi/*.so; do
        echo "$abi $(basename "$so") loadalign=$(readelf -lW "$so" | awk '/LOAD/{print $NF}' | sort -u | tr '\n' ',') needed=$(readelf -d "$so" | awk '/NEEDED/{gsub(/[\[\]]/,"",$NF);printf "%s,",$NF}')" >> "$OUT/checks.txt"
      done
    done ;;
  ios)
    : > "$OUT/strings.txt"; : > "$OUT/sizes.txt"; : > "$OUT/checks.txt"
    for xc in "$KIT"/prebuilt/bundle-apple-xcframework-ios*/*.xcframework; do
      n=$(basename "$xc" .xcframework)
      for slice in "$xc"/*/; do
        s=$(basename "$slice"); bin=$(ls "$slice"/*.framework/"$n" 2>/dev/null | head -1); [ -n "$bin" ] || continue
        echo "[$n/$s] $(lipo -archs "$bin") size=$(stat -f %z "$bin")" >> "$OUT/sizes.txt"
        strings -a "$bin" | grep -E "license: |--enable-version3" | cut -c1-4000 | sed "s|^|[$n/$s] |" >> "$OUT/strings.txt" || true
        echo "[$n/$s] $(otool -L "$bin" | tail -n +2 | awk '{printf "%s,",$1}')" >> "$OUT/checks.txt"
      done
    done
    (cd "$(ls -d "$KIT"/prebuilt/bundle-apple-xcframework-ios*)" && ditto -c -k --keepParent . "$OUT/ios-$VARIANT.xcframeworks.zip") ;;
esac
if grep -Eq -- 'enable-gpl|enable-nonfree|libx264|libx265|GPL version 2|(^|[^L])GPL version 3' "$OUT/strings.txt"; then echo "collect: GPL or nonfree marker in the build"; exit 3; fi
( cd "$OUT" && f=$(ls *.aar *.zip 2>/dev/null) && { shasum -a 256 $f 2>/dev/null || sha256sum $f; } > SHA256SUMS )
echo "collect: ok"; cat "$OUT/sizes.txt"
