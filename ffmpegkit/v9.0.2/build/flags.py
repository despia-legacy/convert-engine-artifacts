#!/usr/bin/env python3
"""Prints the DESPIA_COMPONENT_FLAGS configure line for one platform and variant, from allowlist.json.
usage: flags.py <android|ios> <variant> [libs]
  without "libs": the DESPIA_COMPONENT_FLAGS line; with "libs": the upstream external-library options of the variant
  (--enable-lib-<name>), each checked against permitted_libs of allowlist.json."""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
def flags(platform, variant):
    a = json.load(open(os.path.join(HERE, "allowlist.json")))
    v = a["variants"][variant][platform]
    out = ["--disable-network", "--disable-everything"]
    for kind, opt in (("protocols", "protocol"), ("demuxers", "demuxer"), ("muxers", "muxer"), ("decoders", "decoder"),
                      ("encoders", "encoder"), ("parsers", "parser"), ("bsfs", "bsf"), ("filters", "filter")):
        out.append("--enable-%s=%s" % (opt, ",".join(v[kind])))
    return " ".join(out)
def libs(platform, variant):
    a = json.load(open(os.path.join(HERE, "allowlist.json")))
    out = []
    for lib in a["variants"][variant][platform].get("libs", []):
        if lib not in a.get("permitted_libs", {}):
            raise SystemExit("flags: library %s is not in permitted_libs" % lib)
        out.append("--enable-lib-" + lib)
    return " ".join(out)
if __name__ == "__main__":
    print(libs(sys.argv[1], sys.argv[2]) if len(sys.argv) > 3 and sys.argv[3] == "libs" else flags(sys.argv[1], sys.argv[2]))
