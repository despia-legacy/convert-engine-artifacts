#!/usr/bin/env python3
"""Checks that GStreamer on iOS is a replaceable DYNAMIC framework, never statically linked.

    python3 -I check_ios_framework.py <GStreamer.framework> [<App.app>]

For the framework: its binary is a Mach-O dylib (MH_DYLIB) in every slice, not a static archive, with an install name under
@rpath/GStreamer.framework/. For an app as well: the framework sits in the app's Frameworks/ folder, is code signed
(LC_CODE_SIGNATURE in each slice), and the app's own executable holds no GStreamer plugin registration, so GStreamer is not
linked into it. Exit 0 when all hold, 1 otherwise. Standard library only."""
import os
import re
import struct
import sys

MH_MAGIC_64 = 0xFEEDFACF
FAT_MAGIC = 0xCAFEBABE
MH_DYLIB = 6
LC_ID_DYLIB = 0xD
LC_CODE_SIGNATURE = 0x1D


def slices(data):
    """[(offset, size)] of the Mach-O slices of a thin or fat file; None for anything else."""
    if data[:4] == struct.pack("<I", MH_MAGIC_64):
        return [(0, len(data))]
    if data[:4] == struct.pack(">I", FAT_MAGIC):
        count = struct.unpack(">I", data[4:8])[0]
        out = []
        for i in range(count):
            _cpu, _sub, offset, size, _align = struct.unpack(">IIIII", data[8 + 20 * i:28 + 20 * i])
            out.append((offset, size))
        return out
    return None


def describe(data, offset):
    magic, cputype, _sub, filetype, ncmds, _size, _flags, _res = struct.unpack("<IIIIIIII", data[offset:offset + 32])
    if magic != MH_MAGIC_64:
        return {"error": "slice at %d is not a 64 bit Mach-O" % offset}
    install, signed = None, False
    pos = offset + 32
    for _ in range(ncmds):
        cmd, size = struct.unpack("<II", data[pos:pos + 8])
        if cmd == LC_ID_DYLIB:
            name_off = struct.unpack("<I", data[pos + 8:pos + 12])[0]
            install = data[pos + name_off:pos + size].split(b"\0")[0].decode()
        elif cmd == LC_CODE_SIGNATURE:
            signed = True
        pos += size
    return {"filetype": filetype, "install_name": install, "signed": signed, "cputype": cputype}


def check_binary(path, name, need_signed):
    problems = []
    if not os.path.isfile(path):
        return ["%s does not exist" % path]
    with open(path, "rb") as fh:
        data = fh.read()
    if data[:8] == b"!<arch>\n":
        return ["%s is a static archive, not a dynamic library" % path]
    found = slices(data)
    if not found:
        return ["%s is not a Mach-O file" % path]
    for offset, _size in found:
        info = describe(data, offset)
        if "error" in info:
            problems.append(info["error"])
            continue
        if info["filetype"] != MH_DYLIB:
            problems.append("%s: slice type %d is not MH_DYLIB (%d)" % (path, info["filetype"], MH_DYLIB))
        if not (info["install_name"] or "").startswith("@rpath/%s.framework/" % name):
            problems.append("%s: install name %r is not under @rpath/%s.framework/" % (path, info["install_name"], name))
        if need_signed and not info["signed"]:
            problems.append("%s: slice has no code signature" % path)
    return problems


def check(framework, app=None):
    name = os.path.basename(framework.rstrip("/"))[:-len(".framework")]
    problems = check_binary(os.path.join(framework, name), name, need_signed=False)
    if app:
        embedded = os.path.join(app, "Frameworks", name + ".framework")
        if not os.path.isfile(os.path.join(embedded, name)):
            problems.append("%s is not in %s" % (name + ".framework", os.path.join(app, "Frameworks")))
        else:
            problems += check_binary(os.path.join(embedded, name), name, need_signed=True)
            if not os.path.isfile(os.path.join(embedded, "Info.plist")):
                problems.append("%s has no Info.plist" % embedded)
        with open(os.path.join(app, os.path.basename(app)[:-len(".app")]), "rb") as fh:
            main = fh.read()
        if re.search(rb"gst_plugin_[a-z0-9_]+_register\0", main) or re.search(rb"\0_?gst_element_factory_make\0", main):
            problems.append("the app's own executable holds GStreamer code: it is linked statically")
    return problems


def main(argv):
    if len(argv) < 2 or not argv[1].rstrip("/").endswith(".framework"):
        print(__doc__)
        return 2
    problems = check(argv[1], argv[2] if len(argv) > 2 else None)
    for p in problems:
        print("FAIL " + p)
    if not problems:
        print("OK   %s is a dynamic framework%s" % (os.path.basename(argv[1].rstrip("/")), ", embedded and signed in the app" if len(argv) > 2 else ""))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
