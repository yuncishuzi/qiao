"""Minimal TrueType outline reader: text -> SVG path data in font units (SVG y-down).

Usage: python3 scripts/glyph-outline.py FONT.ttf TEXT

Used to turn the Exo 2 Q and the "Qiao" wordmark into the outlines in
build/appicon.svg and internal/app/brand.go; the font itself is not kept here.
Prints JSON: {"upem", "advance", "d", "bbox"} with the path already flipped to
SVG's y-down space (baseline at y=0, ascenders negative).
"""
import json
import struct
import sys


def tables(data):
    n = struct.unpack(">H", data[4:6])[0]
    out = {}
    for i in range(n):
        tag, _, off, ln = struct.unpack(">4sIII", data[12 + 16 * i:28 + 16 * i])
        out[tag.decode()] = data[off:off + ln]
    return out


def cmap_lookup(cmap):
    n = struct.unpack(">H", cmap[2:4])[0]
    best = None
    for i in range(n):
        pid, eid, off = struct.unpack(">HHI", cmap[4 + 8 * i:12 + 8 * i])
        fmt = struct.unpack(">H", cmap[off:off + 2])[0]
        if fmt == 4 and (pid, eid) in ((3, 1), (0, 3), (0, 4)):
            best = off
    sub = cmap[best:]
    segx2 = struct.unpack(">H", sub[6:8])[0]
    seg = segx2 // 2
    ends = struct.unpack(">%dH" % seg, sub[14:14 + segx2])
    starts = struct.unpack(">%dH" % seg, sub[16 + segx2:16 + 2 * segx2])
    deltas = struct.unpack(">%dh" % seg, sub[16 + 2 * segx2:16 + 3 * segx2])
    ro_off = 16 + 3 * segx2
    ranges = struct.unpack(">%dH" % seg, sub[ro_off:ro_off + segx2])

    def gid(ch):
        c = ord(ch)
        for i in range(seg):
            if starts[i] <= c <= ends[i]:
                if ranges[i] == 0:
                    return (c + deltas[i]) & 0xFFFF
                p = ro_off + 2 * i + ranges[i] + 2 * (c - starts[i])
                g = struct.unpack(">H", sub[p:p + 2])[0]
                return (g + deltas[i]) & 0xFFFF if g else 0
        return 0
    return gid


class Font:
    def __init__(self, path):
        data = open(path, "rb").read()
        t = tables(data)
        self.upem = struct.unpack(">H", t["head"][18:20])[0]
        long_loca = struct.unpack(">h", t["head"][50:52])[0] == 1
        nglyphs = struct.unpack(">H", t["maxp"][4:6])[0]
        loca = t["loca"]
        if long_loca:
            self.loca = struct.unpack(">%dI" % (nglyphs + 1), loca[:4 * (nglyphs + 1)])
        else:
            self.loca = [x * 2 for x in struct.unpack(">%dH" % (nglyphs + 1), loca[:2 * (nglyphs + 1)])]
        self.glyf = t["glyf"]
        nh = struct.unpack(">H", t["hhea"][34:36])[0]
        hm = t["hmtx"]
        self.adv = [struct.unpack(">H", hm[4 * i:4 * i + 2])[0] for i in range(nh)]
        self.gid = cmap_lookup(t["cmap"])

    def advance(self, g):
        return self.adv[min(g, len(self.adv) - 1)]

    def contours(self, g):
        """List of contours, each a list of (x, y, on_curve)."""
        start, end = self.loca[g], self.loca[g + 1]
        if start == end:
            return []
        b = self.glyf[start:end]
        nc = struct.unpack(">h", b[0:2])[0]
        if nc < 0:
            return self.composite(b)
        ends = struct.unpack(">%dH" % nc, b[10:10 + 2 * nc])
        ilen = struct.unpack(">H", b[10 + 2 * nc:12 + 2 * nc])[0]
        p = 12 + 2 * nc + ilen
        npts = ends[-1] + 1
        flags = []
        while len(flags) < npts:
            f = b[p]
            p += 1
            flags.append(f)
            if f & 8:
                r = b[p]
                p += 1
                flags.extend([f] * r)
        xs, ys = [], []
        for coords, short_bit, same_bit in ((xs, 2, 16), (ys, 4, 32)):
            v = 0
            for f in flags:
                if f & short_bit:
                    d = b[p]
                    p += 1
                    v += d if f & same_bit else -d
                elif not f & same_bit:
                    v += struct.unpack(">h", b[p:p + 2])[0]
                    p += 2
                coords.append(v)
        out, s = [], 0
        for e in ends:
            out.append([(xs[i], ys[i], bool(flags[i] & 1)) for i in range(s, e + 1)])
            s = e + 1
        return out

    def composite(self, b):
        out, p = [], 10
        while True:
            flags, gi = struct.unpack(">HH", b[p:p + 4])
            p += 4
            if flags & 1:
                dx, dy = struct.unpack(">hh", b[p:p + 4])
                p += 4
            else:
                dx, dy = struct.unpack(">bb", b[p:p + 2])
                p += 2
            if not flags & 2:
                raise SystemExit("point-matched composites unsupported")
            a, bb, c, d = 1.0, 0.0, 0.0, 1.0
            if flags & 8:
                a = d = struct.unpack(">h", b[p:p + 2])[0] / 16384
                p += 2
            elif flags & 0x40:
                a, d = (x / 16384 for x in struct.unpack(">hh", b[p:p + 4]))
                p += 4
            elif flags & 0x80:
                a, bb, c, d = (x / 16384 for x in struct.unpack(">hhhh", b[p:p + 8]))
                p += 8
            for cont in self.contours(gi):
                out.append([(a * x + c * y + dx, bb * x + d * y + dy, on) for x, y, on in cont])
            if not flags & 0x20:
                return out


def contour_path(pts, ox):
    """Quadratic TrueType contour -> SVG path (y flipped)."""
    n = len(pts)
    def P(pt):
        return (pt[0] + ox, -pt[1])
    def mid(a, b):
        return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, True)
    # start on an on-curve point
    k = next((i for i, pt in enumerate(pts) if pt[2]), None)
    if k is None:
        pts = [mid(pts[-1], pts[0])] + pts
        k, n = 0, n + 1
    pts = pts[k:] + pts[:k]
    fmt = lambda v: ("%.1f" % v).rstrip("0").rstrip(".")
    x, y = P(pts[0])
    d = ["M%s %s" % (fmt(x), fmt(y))]
    i = 1
    while i <= n:
        cur = pts[i % n]
        if cur[2]:
            x, y = P(cur)
            d.append("L%s %s" % (fmt(x), fmt(y)))
            i += 1
        else:
            nxt = pts[(i + 1) % n]
            end = nxt if nxt[2] else mid(cur, nxt)
            cx, cy = P(cur)
            ex, ey = P(end)
            d.append("Q%s %s %s %s" % (fmt(cx), fmt(cy), fmt(ex), fmt(ey)))
            i += 2 if nxt[2] else 1
    return "".join(d) + "Z"


def main():
    font = Font(sys.argv[1])
    text = sys.argv[2]
    x, parts, xs, ys = 0, [], [], []
    for ch in text:
        g = font.gid(ch)
        for cont in font.contours(g):
            parts.append(contour_path(cont, x))
            xs += [pt[0] + x for pt in cont]
            ys += [-pt[1] for pt in cont]
        x += font.advance(g)
    print(json.dumps({
        "upem": font.upem,
        "advance": x,
        "bbox": [min(xs), min(ys), max(xs), max(ys)],
        "d": "".join(parts),
    }))


main()
