#!/bin/bash
# Generates the autotools outputs of apple/ (configure, ltmain.sh, Makefile.in, aclocal.m4, ...) for the iOS build on a Linux host
# that has autoconf, automake and libtool, from the pinned upstream tag, then prints the sha256 of every generated file.
# usage: pregen-autotools.sh <kit-checkout-at-the-tag>
set -euo pipefail
KIT=${1:?kit checkout}
. "$(cd "$(dirname "$0")" && pwd)/UPSTREAM"
[ "$(git -C "$KIT" rev-parse HEAD)" = "$commit" ] || { echo "pregen: $KIT is not $commit"; exit 2; }
( cd "$KIT/apple" && autoreconf --force --install -I m4 )
( cd "$KIT/apple" && git status --porcelain --ignored . | awk '{print $2}' | sort | while read -r f; do [ -f "$f" ] && sha256sum "$f"; done )
