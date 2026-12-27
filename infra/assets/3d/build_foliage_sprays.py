"""Stylised sprays and shrubs that replace the shoot templates of the corridor woodland.

The *_Lite levels are for phones, which expand every spray of every tree into one
buffer. There the vertex count sets the memory and the start-up time.

Run: blender -b --factory-startup -P infra/assets/3d/build_foliage_sprays.py

Each spray keeps the envelope of the shoot it replaces, so gate clearance, culling
boxes and the instance transforms in the tree GLBs stay valid. Shading data:
  COLOR_0  final linear colour, including a baked darkening towards the twig
  UV.x = 1 marks painted foliage (the atlases end below 0.995)
  UV.y     vein coordinate; its iso-lines are the leaf veins or the petal lines.
           Greens below 0.1 are matte: needles, fronds and shrubs
"""

import json
import math
import os
import random
import struct

from mathutils import Matrix, Vector

OUT = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "../../../frontend/public/assets/3d/models/foliage-sprays.glb",
)
UP = Vector((0, 0, 1))
MATTE = 0.5 / 7  # halfway between two of the seven veins, so no line is drawn


def rgb(hexa):
    v = [int(hexa[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return Vector([c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in v])


class Spray:
    def __init__(self):
        self.v, self.f, self.n, self.c, self.u = [], [], [], [], []

    def add(self, points, normals, colors, veins, faces):
        o = len(self.v)
        self.v += points
        self.n += [n.normalized() for n in normals]
        self.c += colors
        self.u += veins
        self.f += [tuple(o + i for i in f) for f in faces]

    def tube(self, pts, radii, color, sides=4):
        """Open tapered twig that ends in a point."""
        rings = []
        for i, p in enumerate(pts):
            d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
            a = d.cross(UP if abs(d.z) < 0.9 else Vector((1, 0, 0))).normalized()
            b = d.cross(a)
            rings.append([(math.cos(t) * a + math.sin(t) * b, p, radii[i])
                          for t in (2 * math.pi * k / sides for k in range(sides))])
        P = [p + n * r for ring in rings[:-1] for n, p, r in ring] + [pts[-1]]
        N = [n for ring in rings[:-1] for n, _, _ in ring] + [pts[-1] - pts[-2]]
        F, last = [], len(P) - 1
        for i in range(len(rings) - 1):
            for k in range(sides):
                a, b = i * sides + k, i * sides + (k + 1) % sides
                if i == len(rings) - 2:
                    F.append((a, b, last))
                else:
                    F += [(a, b, b + sides), (a, b + sides, a + sides)]
        self.add(P, N, [color] * len(P), [0.5] * len(P), F)

    def buffers(self):
        """Packed glTF attributes, Y up: 24 bytes a vertex."""
        unit = lambda x, top: round(min(1, max(0, x)) * top)
        return (
            (b"".join(struct.pack("<3f", p.x, p.z, -p.y) for p in self.v), 5126, "VEC3", None),
            (b"".join(struct.pack("<4b", *(round(c * 127) for c in (n.x, n.z, -n.y)), 0) for n in self.n), 5120, "VEC3", 4),
            (b"".join(struct.pack("<2H", 65535, unit(u, 65535)) for u in self.u), 5123, "VEC2", None),
            (b"".join(struct.pack("<4B", *(unit(x, 255) for x in c), 255) for c in self.c), 5121, "VEC4", None),
        )


def frame(direction, roll):
    z = direction.normalized()
    x = z.cross(UP if abs(z.z) < 0.95 else Vector((0, 1, 0))).normalized()
    m = Matrix((x, z.cross(x), z)).transposed()
    return m @ Matrix.Rotation(roll, 3, "Z")


# ---------------------------------------------------------------- cherry
BLUSH = [rgb(h) for h in ("#FFE6E9", "#FFD6DC", "#FFC8D0", "#FFF0EF")]
ROSE = rgb("#F5859C")
HEART = rgb("#CB3C5C")
POLLEN = rgb("#FFD25E")
STALK = rgb("#7F9A3E")
BARK = rgb("#5A3A33")
YOUNG = [rgb("#A8B84A"), rgb("#B98A4C")]


def flower(s, rnd, at, facing, radius, shade, soft, detail, wide=0.46):
    m = frame(facing, rnd.uniform(0, 6.28))
    tip = rnd.choice(BLUSH).lerp(ROSE, rnd.uniform(0, 0.16)) * shade
    root = tip.lerp(ROSE * shade, 0.75)
    cup = rnd.uniform(0.18, 0.42)
    P, N, C, U, F = [at], [facing], [root.lerp(HEART * shade, 0.45)], [0.5], []
    for k in range(5):
        turn = Matrix.Rotation(2 * math.pi * k / 5, 3, "Z")
        r = radius * rnd.uniform(0.92, 1.06)
        lift = cup + rnd.uniform(-0.08, 0.08)
        # Broad petals with the notch that separates a cherry from a plum blossom.
        shape = ([(0.52, -0.36, 0.5, 0), (0.52, 0.36, 0.5, 1),
                  (1.0, -0.25, 0.85, 0.15), (0.86, 0.0, 0.8, 0.5), (1.0, 0.25, 0.85, 0.85)]
                 if detail else [(0.95, -wide, 0.85, 0.5), (0.95, wide, 0.85, 0.5)])
        o = len(P)
        for x, y, h, vein in shape:
            local = turn @ Vector((x * r, y * r, lift * r * h * h * 1.25))
            P.append(at + m @ local)
            flat = m @ (turn @ Vector((-lift * h, -y * 0.5, 1)))
            N.append(flat.lerp(soft, 0.55))
            C.append(root.lerp(tip, min(1, max(0, (x - 0.35) / 0.5))))
            U.append(vein)
        F += ([(0, o, o + 1), (o, o + 2, o + 3), (o, o + 3, o + 1), (o + 1, o + 3, o + 4)]
              if detail else [(0, o, o + 1)])
    s.add(P, N, C, U, F)
    if detail:
        # Five stamens as one star: dark filaments, golden anthers.
        P, C = [], []
        for k in range(10):
            a = 2 * math.pi * (k + 0.5) / 10
            far = k % 2 == 0
            d = Vector((math.cos(a), math.sin(a), 0)) * radius * (0.44 if far else 0.1)
            P.append(at + m @ (d + Vector((0, 0, radius * (0.34 if far else 0.12)))))
            C.append((POLLEN if far else HEART.lerp(POLLEN, 0.25)) * shade)
        s.add(P, [facing] * 10, C, [0.5] * 10, [((k - 1) % 10, k, k + 1) for k in range(0, 10, 2)])


def tuft(s, rnd, at, facing, radius, soft):
    """Ragged pentagon of petals for distant phone crowns: six vertices."""
    m = frame(facing, rnd.uniform(0, 6.28))
    tip = rnd.choice(BLUSH)
    P, C = [at], [tip.lerp(ROSE, 0.7)]
    for k in range(5):
        a, r = 2 * math.pi * k / 5, radius * rnd.uniform(0.78, 1.2)
        P.append(at + m @ Vector((math.cos(a) * r, math.sin(a) * r, rnd.uniform(0, 0.3) * r)))
        C.append(tip.lerp(ROSE, rnd.uniform(0, 0.25)))
    s.add(P, [facing.lerp(soft, 0.55)] * 6, C, [0.5] * 6, [(0, 1 + k, 1 + (k + 1) % 5) for k in range(5)])


def cherry_clusters():
    rnd = random.Random(11)
    out = []
    for i, t in enumerate((0.16, 0.3, 0.44, 0.57, 0.7, 0.83)):
        side = 1 if i % 2 else -1
        c = Vector((side * rnd.uniform(0.11, 0.17) + 0.03, t, rnd.uniform(0.08, 0.17)))
        out.append((c, Vector((side * 0.75, 0.25, 0.75)).normalized()))
    out.append((Vector((0.04, 0.36, 0.2)), Vector((0, 0.1, 1)).normalized()))
    out.append((Vector((0.03, 0.66, 0.17)), Vector((0.1, 0.4, 0.9)).normalized()))
    return out


def cherry(level, lite=False):
    rnd = random.Random(400 + level)
    s = Spray()
    clusters = cherry_clusters()
    twig = [Vector(p) for p in ((0, 0, 0), (0.025, 0.3, 0.05), (0, 0.6, 0.075), (0.03, 0.86, 0.12))]
    if lite and level > 1:
        for i, (c, axis) in enumerate(clusters[::3] if level == 3 else clusters[:7]):
            d = (axis + UP * (-1.3 if i % 2 else 0) + Vector([rnd.uniform(-0.4, 0.4) for _ in range(3)])).normalized()
            tuft(s, rnd, c, d, 0.18 if level == 3 else 0.12, (d + UP * 0.6).normalized())
        return s
    if level < 3:
        s.tube(twig, [0.011, 0.008, 0.005, 0], BARK, 4 if level == 0 else 3)
    if level >= 2:
        # Far clusters: a few bursts of petals, wide enough to hold the crown together.
        chosen = clusters[::3] if level == 3 else clusters[:6]
        for i, (c, axis) in enumerate(chosen):
            down = Vector((axis.x, axis.y, -axis.z))
            for d in ([axis] if level == 3 or i % 2 else [axis, down]):
                d = (d + Vector([rnd.uniform(-0.4, 0.4) for _ in range(3)])).normalized()
                flower(s, rnd, c + d * 0.02, d, 0.18 if level == 3 else 0.105,
                       1 + 0.06 * d.z, (d + UP * 0.6).normalized(), False, 0.57)
        return s
    count = 5 if level == 0 else 3 if lite else 7
    for i, (c, axis) in enumerate(clusters[:7] if lite else clusters):
        if level == 0:
            node = twig[1].lerp(twig[2], min(1, max(0, (c.y - 0.3) / 0.3)))
            s.tube([node, node.lerp(c, 0.5) + UP * 0.015, c], [0.005, 0.004, 0], BARK, 3)
        m = frame(axis, rnd.uniform(0, 6.28))
        for k in range(count):
            # The walk looks up into the crowns, so blossoms wrap the whole cluster.
            h = 1 - 2 * (k + 0.4) / count
            a = 2.39996 * k + rnd.uniform(-0.25, 0.25)
            w = math.sqrt(1 - h * h)
            d = m @ Vector((w * math.cos(a), w * math.sin(a), h))
            shade = 0.93 + 0.07 * d.z + rnd.uniform(-0.05, 0.02)
            flower(s, rnd, c + d * rnd.uniform(0.045, 0.07), d, rnd.uniform(0.048, 0.057) * (1.06 if level == 0 else 1.55 if lite else 1.1),
                   shade, (d + UP * 0.5).normalized(), level == 0)
        if level == 0 and i % 2 == 0:
            bud(s, rnd, c + axis * 0.05, (axis + Vector((rnd.uniform(-0.7, 0.7), 0.6, -0.5))).normalized())
    if level == 0:
        for k in range(4):
            d = Vector((rnd.uniform(-0.6, 0.6), 1, rnd.uniform(0.1, 0.6))).normalized()
            leaf(s, twig[2].lerp(twig[3], 0.4 + 0.18 * k), d, UP, 0.075, 0.03, YOUNG[k % 2], YOUNG[0], 2)
    return s


def bud(s, rnd, at, d):
    end = at + d * 0.055
    s.tube([at, end], [0.0022, 0], STALK, 3)
    m = frame(d, rnd.uniform(0, 6))
    P = [end - d * 0.004] + [end + m @ Vector((math.cos(a) * 0.011, math.sin(a) * 0.011, 0.014))
                             for a in (0, 2.09, 4.19)] + [end + d * 0.036]
    s.add(P, [p - (end + d * 0.014) for p in P], [HEART] + [ROSE] * 3 + [ROSE.lerp(BLUSH[1], 0.5)], [0.5] * 5,
          [f for k in range(3) for f in ((0, 1 + k, 1 + (k + 1) % 3), (4, 1 + k, 1 + (k + 1) % 3))])


# ---------------------------------------------------------------- broadleaf
GREENS = [rgb(h) for h in ("#5E9A2C", "#6FAE33", "#4F8A2B", "#86BE3E")]
FRESH = rgb("#B4D84E")
TWIG = rgb("#6A4A32")


def leaf(s, base, direction, up, length, half, color, rib, detail):
    """Folded, arching leaf. The midrib row is lighter, so the vein reads without a texture."""
    y = direction.normalized()
    x = y.cross(up).normalized()
    z = x.cross(y)
    n = lambda side: z - x * side * 0.45
    vein = lambda along, side: (along - 0.16 * abs(side) + 0.16) / 1.16
    point = lambda along, side: (base + y * length * along + x * half * side
                                 + z * (abs(side) * half * 0.42 - length * 0.3 * along * along))
    dark = color * 0.78
    if detail == 0:
        P = [point(0, 0), point(0.42, -1), point(1, 0), point(0.42, 1)]
        s.add(P, [z, n(-1), z, n(1)], [dark, color, rib.lerp(color, 0.5), color],
              [0.5] * 4, [(0, 2, 1), (0, 3, 2)])
        return
    if detail == 1:
        # A fan around one midrib vertex: rounded outline, fold and vein in six triangles.
        ring = [(0, 0), (0.3, -0.95), (0.68, -0.8), (1, 0), (0.68, 0.8), (0.3, 0.95)]
        P = [point(0.45, 0)] + [point(a, w) for a, w in ring]
        s.add(P, [z] + [n(w) for _, w in ring], [rib, dark, color, color, color.lerp(rib, 0.4), color, color],
              [vein(0.45, 0)] + [vein(a, w) for a, w in ring], [(0, 1 + (k + 1) % 6, 1 + k) for k in range(6)])
        return
    rows = [(0.26, 0.8), (0.6, 0.94)]
    P, N, C, U, F = [point(0, 0)], [z], [rib * 0.85], [vein(0, 0)], []
    for along, wide in rows:
        for side in (-wide, 0, wide):
            P.append(point(along, side))
            N.append(n(side))
            C.append(rib if side == 0 else color.lerp(dark, 0.35 if along < 0.5 else 0.05))
            U.append(vein(along, side))
    P.append(point(1.0, 0))
    N.append(z)
    C.append(color.lerp(rib, 0.45))
    U.append(vein(1, 0))
    F = [(0, 2, 1), (0, 3, 2)]
    F += [(1, 2, 5), (1, 5, 4), (2, 3, 6), (2, 6, 5)]
    e, o = len(P) - 1, len(P) - 4
    F += [(o, o + 1, e), (o + 1, o + 2, e)]
    s.add(P, N, C, U, F)


def sprig(s, rnd, at, d, up, length, tone):
    """Leaves fanned from one shared vertex: three vertices and two triangles each."""
    y = d.normalized()
    x = y.cross(up).normalized()
    z = x.cross(y)
    P, N, C = [at], [z], [tone * 0.7]
    F = []
    for k, turn in enumerate((-1.05, 0.05, 1.0)):
        turn += rnd.uniform(-0.2, 0.2)
        a = (y * math.cos(turn) + x * math.sin(turn) + z * rnd.uniform(-0.35, 0.2)).normalized()
        b = a.cross(z).normalized()
        long = length * rnd.uniform(0.85, 1.12)
        mid = at + a * long * 0.52 + z * long * 0.08
        tint = tone.lerp(FRESH, rnd.uniform(0, 0.35))
        P += [mid - b * long * 0.27, at + a * long - z * long * 0.16, mid + b * long * 0.27]
        N += [z - b * 0.4, z + a * 0.3, z + b * 0.4]
        C += [tint * 0.9, tint.lerp(FRESH, 0.35), tint]
        o = 1 + k * 3
        F += [(0, o, o + 1), (0, o + 1, o + 2)]
    s.add(P, N, C, [0.5] * len(P), F)


def broadleaf(level, lite=False):
    rnd = random.Random(77)
    s = Spray()
    main = [Vector(p) for p in ((0, 0, 0), (0.03, 0.4, 0.06), (-0.02, 0.8, 0.09), (0.02, 1.1, 0.06))]
    if level < 2:
        s.tube(main, [0.014, 0.01, 0.006, 0], TWIG, 4 if level == 0 else 3)
    shoots = [(main[0].lerp(main[3], 0.08), main[3], 1.0)]
    for t, side, reach in ((0.2, -1, 0.42), (0.34, 1, 0.46), (0.52, -1, 0.42), (0.66, 1, 0.36)):
        a = main[1].lerp(main[2], (t * 1.1 - 0.4) / 0.4) if t > 0.36 else main[0].lerp(main[1], t * 1.1 / 0.4)
        b = a + Vector((side * reach, reach * 0.75, rnd.uniform(0.06, 0.13)))
        if level == 0:
            s.tube([a, a.lerp(b, 0.5) + UP * 0.02, b], [0.007, 0.005, 0], TWIG, 3)
        shoots.append((a, b, 0.6))
    total = [48, 38, 0][level]
    if lite:
        total = 26
    size = [0.185, 0.2, 0][level]
    share = [0.34, 0.165, 0.165, 0.165, 0.165]
    for i, ((a, b, _), part) in enumerate(zip(shoots, share)):
        along = (b - a).normalized()
        if level == 2:
            if i < 3:
                tone = rnd.choice(GREENS).lerp(FRESH, 0.12 + 0.12 * i)
                at = a.lerp(b, (0.62, 0.25, 0.4)[i])
                sprig(s, rnd, at, along, (UP + along * -0.3).normalized(), 0.42, tone)
            continue
        across = along.cross(UP).normalized()
        n = round(total * part)
        for k in range(n):
            t = (k + 1) / n
            side = 0 if k == n - 1 else (1 if k % 2 else -1)
            tier = rnd.uniform(-0.03, 0.09)
            root = a.lerp(b, 0.12 + 0.86 * t) + UP * (0.01 + max(0, tier) * 0.6)
            d = along * (0.65 if side else 1) + across * side * rnd.uniform(0.75, 1.05) + UP * rnd.uniform(-0.1, 0.42)
            up = (UP + across * side * rnd.uniform(-0.2, 0.35) + along * rnd.uniform(-0.35, 0.15)).normalized()
            # New growth at the tips is lighter; leaves under the spray sit in its shade.
            tone = rnd.choice(GREENS).lerp(FRESH, max(0, t - 0.45) * rnd.uniform(0.3, 1.0))
            tone = tone * (0.86 + 0.14 * min(1, max(0, tier) / 0.09)) * rnd.uniform(0.93, 1.05)
            long = size * rnd.uniform(0.8, 1.12) * (1.18 if lite else 1)
            leaf(s, root, d, up, long, long * 0.27, tone, tone.lerp(FRESH, 0.6), 2 - level)
    return s


# ---------------------------------------------------------------- cedar and shrubs
def plume(s, base, d, up, length, wide, teeth, sag, root, tip, soft):
    """Arching spine with swept teeth: needles on a cedar bough, pinnae on a fern."""
    y = d.normalized()
    x = y.cross(up).normalized()
    z = x.cross(y)
    spine = lambda t: base + y * length * t - UP * length * sag * t * t
    bare = 0.1 if teeth > 6 else 0
    P = [spine(bare + (1 - bare) * i / teeth) for i in range(teeth + 1)]
    N = [z.lerp(soft, 0.5)] * (teeth + 1)
    C = [root.lerp(tip, (i / teeth) * 0.7) for i in range(teeth + 1)]
    F = []
    for i in range(teeth):
        t = (i + 0.5) / teeth
        reach = wide * min(1, 0.55 + 1.8 * t) * (1 - t) ** 0.7
        for side in (-1, 1):
            F.append((i, i + 1, len(P)) if side > 0 else (i + 1, i, len(P)))
            P.append(spine(min(1.02, bare + (1 - bare) * t + 0.9 * min(1 / teeth, 0.13))) + x * side * reach - UP * reach * 0.3)
            N.append((z + x * side * 0.6).normalized().lerp(soft, 0.5))
            C.append(root.lerp(tip, 0.45 + 0.55 * t))
    s.add(P, N, C, [MATTE] * len(P), F)


NEEDLE = [rgb(h) for h in ("#3B5E28", "#466A2B", "#52762F")]
NEEDLE_TIP = rgb("#93AC46")


def cedar(level, lite=False):
    """Bough that hangs in tiers: long plumes below, short fresh ones on top."""
    rnd = random.Random(31)
    s = Spray()
    # distance along the axis, turn from the axis, rise, length, width, tier (0 below, 1 above)
    plumes = [(0.05, 0.0, 0.12, 1.0, 0.27, 0.6), (-0.05, -0.95, 0.05, 0.78, 0.25, 0.3),
              (-0.05, 0.95, 0.05, 0.8, 0.25, 0.3), (0.25, -0.45, 0.32, 0.66, 0.2, 1.0),
              (0.2, 0.5, 0.34, 0.68, 0.2, 1.0), (0.3, -0.75, -0.15, 0.6, 0.22, 0.0),
              (0.35, 0.7, -0.15, 0.6, 0.22, 0.0)]
    if level:
        plumes = plumes[:3]
    elif lite:
        plumes = plumes[:5]
    for i, (y, turn, rise, length, wide, tier) in enumerate(plumes):
        d = Vector((math.sin(turn), math.cos(turn), rise))
        root = NEEDLE[i % 3] * (0.5 + 0.3 * tier)
        tip = NEEDLE[i % 3].lerp(NEEDLE_TIP, 0.2 + 0.45 * tier)
        grow = 1.25 if level or lite else 1
        plume(s, Vector((0, y, 0)), d, UP, length, wide * grow, (2, 2, 1)[i] if level else 4 if lite else 6,
              0.34 + 0.12 * (1 - tier) + rnd.uniform(-0.03, 0.03), root, tip, (UP + d * 0.5).normalized())
    return s


AZALEA = [rgb(h) for h in ("#3F7A2C", "#4C8A30", "#376D2C")]
BLOOM = [rgb(h) for h in ("#E85C9C", "#F284B4", "#DB4688")]


def azalea(level):
    """Mound: a dark core, a shell of small leaves and blossoms in loose groups."""
    rnd = random.Random(5)
    s = Spray()
    centre, half = Vector((0.05, 0, 0.12)), Vector((0.42, 0.37, 0.44))
    lumps = lambda d: 1 + 0.09 * math.sin(3 * d.x + 5 * d.y + 1) + 0.07 * math.cos(6 * d.x - 4 * d.z)
    at = lambda d, k: centre + Vector((d.x * half.x, d.y * half.y, max(-0.1, d.z * half.z))) * k * lumps(d)
    ball = lambda h, a: Vector((math.sqrt(1 - h * h) * math.cos(a), math.sqrt(1 - h * h) * math.sin(a), h))
    core = [ball(h, math.pi / 4 * (k + o)) for h, o in ((-0.25, 0), (0.5, 0.5)) for k in range(8)] + [UP]
    # Seen from afar the core carries the average leaf tone, so changing level keeps the colour.
    skin = lambda k, d: AZALEA[k % 3].lerp(FRESH, 0.12 + 0.3 * max(0, d.z)) * ((0.7 if level else 0.5) - 0.12 * (k % 2))
    s.add([at(d, 0.86) for d in core], core, [skin(k, d) for k, d in enumerate(core)], [0.5] * 17,
          [f for k in range(8) for f in ((k, (k + 1) % 8, 8 + k), ((k + 1) % 8, 8 + (k + 1) % 8, 8 + k),
                                         (8 + k, 8 + (k + 1) % 8, 16))])
    count = 26 if level else 88
    for k in range(count):
        h = 0.97 - 1.12 * (k + 0.5) / count
        d = ball(h, 2.39996 * k)
        around = d.cross(UP).normalized()
        # Whorls sit in the shell and open outwards, so the outline stays leafy.
        lie = (around * rnd.uniform(-1, 1) + d.cross(around) * rnd.uniform(-1, 0.4) + d * 0.35).normalized()
        tone = rnd.choice(AZALEA).lerp(FRESH, max(0, h) * rnd.uniform(0, 0.5))
        size = rnd.uniform(0.145, 0.175) if level else rnd.uniform(0.105, 0.13)
        before = len(s.n)
        sprig(s, rnd, at(d, 0.88 if level else rnd.uniform(0.86, 0.96)), lie, d, size,
              tone * (0.55 + 0.45 * min(1, max(0, h + 0.15) / 0.5)))
        s.n[before:] = [n.lerp(d, 0.65).normalized() for n in s.n[before:]]
    for i, (h, a) in enumerate(((0.86, 0.4), (0.62, 0.2), (0.7, 2.6), (0.36, 2.5), (0.6, 4.4), (0.25, 5.8))):
        for near in range(1 if level else 3):
            d = ball(h - 0.17 * (near == 2), a + 0.32 * near)
            blossom(s, rnd, at(d, 1.02), d.lerp(UP, 0.2), BLOOM[(i + near) % 3], 0.06 if level else rnd.uniform(0.04, 0.052), not level)
    s.u = [MATTE] * len(s.u)
    return s


def blossom(s, rnd, at, facing, tip, radius, detail):
    """Open star of five broad petals with a deep throat."""
    m = frame(facing, rnd.uniform(0, 6.28))
    P, C, F = [at], [tip * 0.4], []
    for k in range(5):
        for turn, reach, lift, tone in (((-0.5, 0.72, 0.25, 0.85), (0, 1.05, 0.45, 1.1), (0.5, 0.72, 0.25, 0.85))
                                        if detail else ((-0.45, 0.95, 0.35, 1), (0.45, 0.95, 0.35, 1))):
            t = 2 * math.pi * k / 5 + turn
            P.append(at + m @ Vector((math.cos(t) * reach, math.sin(t) * reach, lift)) * radius)
            C.append(tip * tone)
        o = len(P)
        F += [(0, o - 3, o - 2), (0, o - 2, o - 1)] if detail else [(0, o - 2, o - 1)]
    s.add(P, [facing] * len(P), C, [0.5] * len(P), F)


def fern(level):
    """Shuttlecock of arching fronds, the inner ones young and upright."""
    rnd = random.Random(9)
    s = Spray()
    for k in range(13):
        inner = k > 7
        a = 2 * math.pi * (k / 8 if not inner else (k - 7.6) / 5) + rnd.uniform(-0.2, 0.2)
        d = Vector((math.cos(a), math.sin(a), 1.7 if inner else 0.95))
        length = rnd.uniform(0.62, 0.7) if inner else rnd.uniform(0.92, 1.05)
        tone = rnd.choice(AZALEA)
        if level and k % 2:
            continue
        plume(s, Vector((-0.06 + 0.04 * math.cos(a), 0.04 * math.sin(a), 0.04)), d, UP, length,
              (0.13 if inner else 0.17) * (1.3 if level else 1), 6 if level else 14,
              0.62, tone * 0.35, tone.lerp(FRESH, 0.5 if inner else 0.25),
              (UP + Vector((d.x, d.y, 0)) * 0.4).normalized())
    return s


LIMITS = {  # glTF axes of the shoots being replaced: x, y, z
    "Cherry": ((-0.31, 0.37), (-0.09, 0.32), (-0.9, 0.0)),
    "Leaf": ((-0.61, 0.63), (-0.01, 0.31), (-1.23, 0.0)),
    "Cedar": ((-0.7, 0.77), (-0.57, 0.35), (-1.06, 0.2)),
    "Azalea": ((-0.55, 0.66), (0.0, 0.75), (-0.52, 0.54)),
    "Fern": ((-0.99, 0.83), (0.03, 0.5), (-0.82, 0.85)),
}
BUILDS = [("Cherry", cherry, 4, (1, 2, 3)), ("Leaf", broadleaf, 3, (1,)), ("Cedar", cedar, 2, (0,)),
          ("Azalea", azalea, 2, ()), ("Fern", fern, 2, ())]


def main():
    data, views, accessors, meshes, nodes = bytearray(), [], [], [], []

    def accessor(raw, component, kind, stride, count, target, **extra):
        view = {"buffer": 0, "byteOffset": len(data), "byteLength": len(raw), "target": target}
        views.append(view | ({"byteStride": stride} if stride else {}))
        data.extend(raw + bytes(-len(raw) % 4))
        unit = {"normalized": True} if target == 34962 and component != 5126 else {}
        accessors.append({"bufferView": len(views) - 1, "componentType": component, "type": kind, "count": count} | unit | extra)
        return len(accessors) - 1

    for kind, build, levels, lite in BUILDS:
        for level, small in [(k, False) for k in range(levels)] + [(k, True) for k in lite]:
            s = build(level, True) if small else build(level)
            (x0, x1), (y0, y1), (z0, z1) = LIMITS[kind]
            # Clamp into the old envelope: gate, lantern and aisle clearances rely on it.
            s.v = [Vector((min(x1, max(x0, p.x)), min(-z0, max(-z1, p.y)), min(y1, max(y0, p.z)))) for p in s.v]
            name = f"{kind}_Spray_{level}" + ("_Lite" if small else "")
            points = [struct.unpack("<3f", struct.pack("<3f", p.x, p.z, -p.y)) for p in s.v]
            bounds = {"min": [min(c) for c in zip(*points)], "max": [max(c) for c in zip(*points)]}
            attributes = {
                key: accessor(*buffer, len(s.v), 34962, **(bounds if key == "POSITION" else {}))
                for key, buffer in zip(("POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0"), s.buffers())
            }
            index = [i for f in s.f for i in f]
            indices = accessor(struct.pack(f"<{len(index)}H", *index), 5123, "SCALAR", None, len(index), 34963)
            nodes.append({"name": name, "mesh": len(meshes)})
            meshes.append({"name": name, "primitives": [{"attributes": attributes, "indices": indices}]})
            print("SPRAY", name, len(s.v), "verts", len(s.f), "tris")
    head = json.dumps({
        "asset": {"version": "2.0"},
        "extensionsUsed": ["KHR_mesh_quantization"], "extensionsRequired": ["KHR_mesh_quantization"],
        "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes,
        "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(data)}],
    }, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    with open(OUT, "wb") as out:
        out.write(struct.pack("<4sII", b"glTF", 2, 28 + len(head) + len(data)))
        out.write(struct.pack("<I4s", len(head), b"JSON") + head)
        out.write(struct.pack("<I4s", len(data), b"BIN\0") + data)
    print("SPRAY", os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
