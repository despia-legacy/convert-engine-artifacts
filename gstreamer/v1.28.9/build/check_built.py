#!/usr/bin/env python3
"""Reads a built GStreamer engine binary (an ELF .so or a Mach-O dylib, stripped or not) and says which plugins it registers.

    python3 -I check_built.py <plugins.json> <android|ios> <binary>...

Fails (exit 1) when the registered plugin set is not exactly the platform's list in plugins.json, or when it holds a symbol of a GPL codec
library (x264, x265, a52dec, libdca, libmpeg2, xvid, faad, twolame, lame, mad). Plain byte scans of the
symbol and string tables: the same rules read both file formats. Standard library only."""
import json
import re
import sys

REGISTER = re.compile(rb"gst_plugin_([a-z0-9_]+?)_register\x00")
GPL_SYMBOLS = re.compile(rb"\x00_?(x264_[a-z0-9_]+|x265_[a-z0-9_]+|a52_[a-z0-9_]+|dca_[a-z0-9_]+|mpeg2_(?:init|parse|close|info)|xvid_[a-z0-9_]+|NeAACDecOpen|twolame_[a-z0-9_]+|lame_(?:init|encode)[a-z0-9_]*|mad_(?:decoder|frame|synth|stream)_[a-z0-9_]+)\x00")


def scan(path):
    with open(path, "rb") as fh:
        data = fh.read()
    plugins = sorted({m.group(1).decode() for m in REGISTER.finditer(data)})
    return {"plugins": plugins, "gpl_symbols": sorted({m.group(1).decode() for m in GPL_SYMBOLS.finditer(data)})}


def problems(found, expected):
    out = []
    if found["plugins"] != sorted(expected):
        out.append("registered plugins %s differ from the list %s" % (found["plugins"], sorted(expected)))
    if found["gpl_symbols"]:
        out.append("symbols of GPL libraries: %s" % found["gpl_symbols"])
    return out


def main(argv):
    if len(argv) < 4:
        print(__doc__)
        return 2
    with open(argv[1], encoding="utf-8") as fh:
        expected = [p["name"] for p in json.load(fh)["plugins"][argv[2]]]
    bad = 0
    for path in argv[3:]:
        found = scan(path)
        for line in problems(found, expected):
            print("FAIL %s: %s" % (path, line))
            bad += 1
        if not bad:
            print("OK   %s: %d plugins, no GPL library symbols" % (path, len(found["plugins"])))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
