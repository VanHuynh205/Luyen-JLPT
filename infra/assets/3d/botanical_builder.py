"""
Botanical 3D Geometry & Atlas Primitives for Torii Corridor Trees (Blender 5.3 + Poly Haven CC0).

Provides:
  - Smoothly curved, cubic-subdivided branch tubes with parent-tangent-swept flared fork collars
    (eliminating cylinder-into-cylinder stabbing and elbow kinks)
  - Real 3D petioles + midrib-folded, gently curved ovate green leaves & cedar sprays
  - Real 3D sakura pedicels, closed buds, half-open buds, 5-petal cupped blossoms + stamens
  - Volumetric 3D-cupped baked-branchlet cards for mid/far LOD canopies (zero flat X-crosses)
  - High-quality botanical swatch painting + 24px RGB edge dilation for fringe-free mipmaps
"""

import math
import random
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector
import numpy as np


# ---------------------------------------------------------------------------
# 1. Image & Botanical Swatch Painting Helpers
# ---------------------------------------------------------------------------

def dilate_alpha_rgb(rgba_slice, iters=24, fallback_rgb=(0.90, 0.78, 0.81), alpha_thresh=0.18):
    """Dilate opaque RGB outward into alpha=0 pixels so mipmaps never get white or black fringes."""
    rgb = rgba_slice[..., :3].copy()
    filled = rgba_slice[..., 3] > alpha_thresh
    for _ in range(iters):
        up = np.roll(rgb, 1, axis=0)
        dn = np.roll(rgb, -1, axis=0)
        lt = np.roll(rgb, 1, axis=1)
        rt = np.roll(rgb, -1, axis=1)
        f_up = np.roll(filled, 1, axis=0)
        f_dn = np.roll(filled, -1, axis=0)
        f_lt = np.roll(filled, 1, axis=1)
        f_rt = np.roll(filled, -1, axis=1)
        f_up[0, :] = False
        f_dn[-1, :] = False
        f_lt[:, 0] = False
        f_rt[:, -1] = False
        cnt = (
            f_up.astype(np.float32)
            + f_dn.astype(np.float32)
            + f_lt.astype(np.float32)
            + f_rt.astype(np.float32)
        )
        grow = (~filled) & (cnt > 0)
        if not np.any(grow):
            break
        avg = (
            up * f_up[..., None]
            + dn * f_dn[..., None]
            + lt * f_lt[..., None]
            + rt * f_rt[..., None]
        ) / np.maximum(cnt[..., None], 1.0)
        rgb = np.where(grow[..., None], avg, rgb)
        filled = filled | grow
    rgb = np.where(filled[..., None], rgb, np.array(fallback_rgb, dtype=np.float32))
    out = rgba_slice.copy()
    out[..., :3] = rgb
    return out


def paint_single_green_leaf_swatch(buf, x0, y0, w, h, base_rgb=(0.25, 0.42, 0.15), vein_rgb=(0.38, 0.55, 0.21)):
    """Paint one organic ovate Japanese zelkova/oak leaf (base bottom, pointed tip top) cleanly inside UV bounds."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xx / max(1.0, w - 1)) * 2.0 - 1.0  # [-1..+1]
    v = yy / max(1.0, h - 1)                # [0=base .. 1=tip]

    # Rounded botanical ovate outline strictly inside u in [-0.78..+0.78] so polygon edges never clip it!
    v_clamped = np.clip((v - 0.05) / 0.90, 0.0, 1.0)
    sin_term = np.maximum(0.0, np.sin(np.pi * np.power(v_clamped, 0.78)))
    half_w = 0.76 * np.power(sin_term, 0.88) * (1.0 - 0.10 * v_clamped)
    # Subtle fine botanical teeth along upper margin
    serrate = 1.0 + 0.036 * np.sin(v_clamped * 32.0) * np.clip(v_clamped * 2.2, 0.0, 1.0) * (1.0 - v_clamped)
    half_w = np.maximum(0.0, half_w * serrate)

    inside = (v >= 0.05) & (v <= 0.95) & (np.abs(u) <= half_w)
    edge_dist = half_w - np.abs(u)
    alpha = np.where(inside, np.clip(edge_dist * 22.0, 0.0, 1.0), 0.0)
    alpha *= np.clip((v - 0.04) * 32.0, 0.0, 1.0) * np.clip((0.96 - v) * 30.0, 0.0, 1.0)

    # Crisp midrib + arched lateral veins
    midrib = np.exp(-((u / (0.044 * (1.0 - 0.50 * v_clamped))) ** 2))
    vein_phase = (v_clamped * 7.0 - np.abs(u) * 2.6)
    lat_vein = np.exp(-(((vein_phase - np.round(vein_phase)) / 0.14) ** 2)) * (1.0 - 0.45 * v_clamped) * 0.48
    vein_mask = np.clip(midrib * 0.85 + lat_vein * 0.52, 0.0, 1.0)

    # Warm translucent sunlit spring lamina gradient (deeper base, fresher sunlit blade, gentle rim depth)
    edge_t = np.clip(np.abs(u) / np.maximum(half_w, 1e-3), 0.0, 1.0)
    shade = 0.88 + 0.18 * v_clamped - 0.10 * (edge_t ** 2)
    r = base_rgb[0] * shade * (1.0 - vein_mask * 0.40) + vein_rgb[0] * vein_mask * 0.40
    g = base_rgb[1] * shade * (1.0 - vein_mask * 0.40) + vein_rgb[1] * vein_mask * 0.40
    b = base_rgb[2] * shade * (1.0 - vein_mask * 0.40) + vein_rgb[2] * vein_mask * 0.40

    sub = buf[y0:y0 + h, x0:x0 + w]
    sub[..., 0] = np.clip(r, 0.0, 1.0)
    sub[..., 1] = np.clip(g, 0.0, 1.0)
    sub[..., 2] = np.clip(b, 0.0, 1.0)
    sub[..., 3] = np.clip(alpha, 0.0, 1.0)


def paint_cedar_sprig_swatch(buf, x0, y0, w, h):
    """Paint a crisp feathery Japanese Hinoki/Sugi cedar needle spray swatch (base at bottom, tip at top)."""
    sub = buf[y0:y0 + h, x0:x0 + w]
    sub[...] = 0.0
    rng = random.Random(9104)
    cx = w * 0.5

    def draw_seg(p0, p1, rad, rgb):
        steps = max(4, int(math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * 1.5))
        for i in range(steps + 1):
            t = i / steps
            x = p0[0] + (p1[0] - p0[0]) * t
            y = p0[1] + (p1[1] - p0[1]) * t
            r = max(1.0, rad * (1.0 - 0.42 * t))
            ix0, ix1 = max(0, int(x - r - 1)), min(w, int(x + r + 2))
            iy0, iy1 = max(0, int(y - r - 1)), min(h, int(y + r + 2))
            if ix1 <= ix0 or iy1 <= iy0:
                continue
            yy, xx = np.mgrid[iy0:iy1, ix0:ix1]
            a = np.clip(r + 0.6 - np.hypot(xx - x, yy - y), 0.0, 1.0)
            patch = sub[iy0:iy1, ix0:ix1]
            for c in range(3):
                patch[..., c] = patch[..., c] * (1.0 - a) + rgb[c] * a
            patch[..., 3] = np.maximum(patch[..., 3], a)

    draw_seg((cx, h * 0.05), (cx, h * 0.93), 3.0, (0.20, 0.15, 0.10))
    for tier in range(11):
        tf = tier / 10.0
        ty = h * (0.10 + tf * 0.78)
        span = w * (0.40 * math.sin(math.pi * (0.15 + 0.80 * tf)))
        for sgn in (-1.0, 1.0):
            ex = cx + sgn * span * rng.uniform(0.85, 1.05)
            ey = ty + h * rng.uniform(0.06, 0.11)
            sun = 0.25 + 0.65 * tf + rng.uniform(-0.1, 0.1)
            col = (0.12 + 0.11 * sun, 0.25 + 0.16 * sun, 0.11 + 0.06 * sun)
            draw_seg((cx, ty), (ex, ey), 2.6, col)
            for k in range(5):
                kt = 0.20 + k * 0.18
                nx = cx + (ex - cx) * kt
                ny = ty + (ey - ty) * kt
                draw_seg((nx, ny), (nx + sgn * 8.0, ny + 12.0), 2.3, (col[0] * 1.08, col[1] * 1.08, col[2] * 1.05))
                draw_seg((nx, ny), (nx + sgn * 11.0, ny + 4.0), 2.1, (col[0] * 0.92, col[1] * 0.94, col[2] * 0.92))


def paint_sakura_petal_swatch(buf, x0, y0, w, h):
    """Paint one botanical Somei-Yoshino petal (base at bottom, apical V-notch at top) with warm blush throat."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xx / max(1.0, w - 1)) * 2.0 - 1.0
    v = yy / max(1.0, h - 1)  # 0=base claw, 1=outer notched rim

    v_n = np.clip((v - 0.05) / 0.89, 0.0, 1.0)
    sin_term = np.maximum(0.0, np.sin(np.pi * np.power(v_n, 0.62)))
    half_w = 0.82 * np.power(sin_term, 0.82) * (0.34 + 0.72 * np.power(v_n, 0.44))
    notch_depth = 0.13 * np.exp(-((u / 0.11) ** 2))
    top_limit = 0.94 - notch_depth

    inside = (v >= 0.05) & (v <= top_limit) & (np.abs(u) <= half_w)
    d_side = half_w - np.abs(u)
    d_top = top_limit - v
    d_bot = v - 0.05
    edge_d = np.minimum(d_side, np.minimum(d_top * 2.2, d_bot * 2.2))
    alpha = np.where(inside, np.clip(edge_d * 22.0, 0.0, 1.0), 0.0)

    # Clean warm sakura pale pink deepening to soft rose at throat (never muddy grey in shadow, never clipped white!)
    radial_vein = np.sin(np.arctan2(u, v_n + 0.15) * 14.0) * 0.012 * (1.0 - 0.4 * v_n)
    base_blush = np.exp(-((v_n / 0.34) ** 1.55))
    r = 0.96 - 0.05 * base_blush + radial_vein
    g = 0.87 - 0.25 * base_blush + radial_vein * 0.8
    b = 0.90 - 0.19 * base_blush + radial_vein * 0.8

    sub = buf[y0:y0 + h, x0:x0 + w]
    sub[..., 0] = np.clip(r, 0.0, 0.97)
    sub[..., 1] = np.clip(g, 0.0, 0.95)
    sub[..., 2] = np.clip(b, 0.0, 0.96)
    sub[..., 3] = np.clip(alpha, 0.0, 1.0)


def paint_sakura_bud_swatch(buf, x0, y0, w, h):
    """Paint a plump cherry blossom bud (reddish-bronze calyx bottom -> deep rose-pink petals top)."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xx / max(1.0, w - 1)) * 2.0 - 1.0
    v = yy / max(1.0, h - 1)

    calyx_t = 1.0 / (1.0 + np.exp((v - 0.34) * 20.0))
    fold_stripe = 0.03 * np.sin(u * 9.0)
    br = 0.91 - 0.06 * (1.0 - v) + fold_stripe
    bg = 0.48 + 0.24 * v + fold_stripe * 0.5
    bb = 0.60 + 0.18 * v + fold_stripe * 0.5
    cr, cg, cb = 0.36, 0.20, 0.17

    sub = buf[y0:y0 + h, x0:x0 + w]
    sub[..., 0] = np.clip(br * (1.0 - calyx_t) + cr * calyx_t, 0.0, 1.0)
    sub[..., 1] = np.clip(bg * (1.0 - calyx_t) + cg * calyx_t, 0.0, 1.0)
    sub[..., 2] = np.clip(bb * (1.0 - calyx_t) + cb * calyx_t, 0.0, 1.0)
    sub[..., 3] = 1.0


def paint_sakura_stamen_swatch(buf, x0, y0, w, h):
    """Paint sakura carmine-rose heart + delicate golden-cream stamen filaments & anthers (fringe-free RGB)."""
    sub = buf[y0:y0 + h, x0:x0 + w]
    # Pre-fill RGB with warm rose-cream (alpha=0) so anti-aliased edges never darken to grey/black!
    sub[..., 0] = 0.90
    sub[..., 1] = 0.72
    sub[..., 2] = 0.75
    sub[..., 3] = 0.0
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xx / max(1.0, w - 1)) * 2.0 - 1.0
    v = yy / max(1.0, h - 1)

    base_mask = np.clip((0.28 - v) * 14.0, 0.0, 1.0) * np.clip((0.55 - np.abs(u)) * 10.0, 0.0, 1.0)
    sub[..., 0] = sub[..., 0] * (1.0 - base_mask) + 0.78 * base_mask
    sub[..., 1] = sub[..., 1] * (1.0 - base_mask) + 0.30 * base_mask
    sub[..., 2] = sub[..., 2] * (1.0 - base_mask) + 0.44 * base_mask
    sub[..., 3] = base_mask

    for i in range(7):
        ang = -0.68 + i * (1.36 / 6.0)
        tip_u = math.sin(ang) * 0.76
        tip_v = 0.14 + math.cos(ang) * 0.72
        dx, dy = tip_u, tip_v - 0.12
        l2 = dx * dx + dy * dy + 1e-6
        t = np.clip((u * dx + (v - 0.12) * dy) / l2, 0.0, 1.0)
        dist = np.hypot(u - t * dx, (v - 0.12) - t * dy)
        fil_a = np.clip((0.036 - dist) * 45.0, 0.0, 1.0)
        sub[..., 0] = sub[..., 0] * (1.0 - fil_a) + 0.94 * fil_a
        sub[..., 1] = sub[..., 1] * (1.0 - fil_a) + 0.80 * fil_a
        sub[..., 2] = sub[..., 2] * (1.0 - fil_a) + 0.82 * fil_a
        sub[..., 3] = np.maximum(sub[..., 3], fil_a)
        ad = np.hypot(u - tip_u, v - tip_v)
        ant_a = np.clip((0.088 - ad) * 32.0, 0.0, 1.0)
        sub[..., 0] = sub[..., 0] * (1.0 - ant_a) + 0.96 * ant_a
        sub[..., 1] = sub[..., 1] * (1.0 - ant_a) + 0.78 * ant_a
        sub[..., 2] = sub[..., 2] * (1.0 - ant_a) + 0.32 * ant_a
        sub[..., 3] = np.maximum(sub[..., 3], ant_a)


# ---------------------------------------------------------------------------
# 2. Smooth Curved Branch Tubes with Parent-Tangent-Swept Fork Collars
# ---------------------------------------------------------------------------

def _eval_catmull_rom(pts, radii, samples_per_seg=2):
    """Smoothly subdivide a 3D polyline and radii via centripetal Catmull-Rom so boughs never kink."""
    if len(pts) < 3 or samples_per_seg <= 1:
        return [p.copy() for p in pts], list(radii)
    n = len(pts)
    out_p = []
    out_r = []
    for i in range(n - 1):
        p0 = pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[i + 1]
        p3 = pts[min(n - 1, i + 2)]
        r1 = radii[i]
        r2 = radii[i + 1]
        steps = samples_per_seg
        for s in range(steps):
            t = s / steps
            t2 = t * t
            t3 = t2 * t
            # Standard Catmull-Rom spline with slight tension (0.45) to avoid overshoot
            pos = 0.5 * (
                (2.0 * p1)
                + (-p0 + p2) * t
                + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
            )
            out_p.append(pos)
            out_r.append(r1 * (1.0 - t) + r2 * t)
    out_p.append(pts[-1].copy())
    out_r.append(radii[-1])
    return out_p, out_r


def add_organic_branch_tube(
    bm,
    uv_layer,
    col_layer,
    pts,
    radii,
    uv_rect,
    segs=7,
    vcol_base=(0.86, 0.80, 0.76, 1.0),
    parent_tangent=None,
    parent_radius=None,
    flare_scale=1.52,
    cap_tip=True,
    root_flute=False,
    subdiv=2,
    uv_v_span_m=1.6,
):
    """
    Build a smooth, organically curved & tapered branch tube along 3D polyline `pts`:
      - Catmull-Rom spline subdivision eliminates polygonal elbow kinks
      - Parent-tangent-swept flared fork collar (curved emergence + elliptical bark flare)
        eliminates cylinder-into-cylinder stabbing!
      - Parallel-transport frames + continuous arc-length bark UV strictly clamped in `uv_rect`
      - Tapered closed terminal tip
    Returns:
      (faces, nodes) where `nodes` is [(pos, tang, x_ax, y_ax, radius), ...] along the branch.
    """
    u0, u1, v0, v1 = uv_rect
    du = u1 - u0
    dv = v1 - v0

    # 1. Subdivide main polyline smoothly
    s_pts, s_rads = _eval_catmull_rom(pts, radii, samples_per_seg=subdiv)
    ring_is_collar = [False] * len(s_pts)

    # 2. Prepend curved, parent-tangent-swept flared collar when forking off a parent limb!
    collar_count = 0
    if parent_tangent is not None and len(s_pts) >= 2:
        p0 = s_pts[0]
        p1 = s_pts[1]
        pt = parent_tangent.normalized()
        cd = (p1 - p0).normalized()
        pr = parent_radius if parent_radius is not None else s_rads[0] * 1.45

        # Curve the root collar back along the parent tangent (nested inside parent bark!)
        # and add a smooth swept fillet emerging into the child direction.
        back_len = min(pr * 0.72, s_rads[0] * 1.45)
        # Ensure collar sweeps backward against the parent's flow (toward parent root)
        sweep_dir = pt if pt.dot(cd) >= 0 else -pt
        c_root = p0 - sweep_dir * (back_len * 0.85) - cd * (min(pr * 0.32, s_rads[0] * 0.55))
        c_mid = p0 - sweep_dir * (back_len * 0.22) + cd * (s_rads[0] * 0.30)
        # Smooth out first child point slightly for a graceful crotch arch
        seg_l = (p1 - p0).length
        c_out = p0 + (sweep_dir * 0.28 + cd * 0.72).normalized() * min(seg_l * 0.38, s_rads[0] * 1.85)

        r0 = s_rads[0]
        r_out = r0 * 0.94 + s_rads[1] * 0.06
        s_pts = [c_root, c_mid, c_out] + s_pts[1:]
        s_rads = [r0 * flare_scale, r0 * (1.0 + (flare_scale - 1.0) * 0.45), r_out] + s_rads[1:]
        ring_is_collar = [True, True, False] + [False] * (len(s_pts) - 3)
        collar_count = 2

    cum_len = [0.0]
    for i in range(1, len(s_pts)):
        cum_len.append(cum_len[-1] + (s_pts[i] - s_pts[i - 1]).length)

    rings = []
    frames = []
    prev_x = None
    pt_axis = parent_tangent.normalized() if parent_tangent is not None else None

    for i, p in enumerate(s_pts):
        if i == 0:
            tang = (s_pts[1] - s_pts[0]).normalized()
        elif i == len(s_pts) - 1:
            tang = (s_pts[-1] - s_pts[-2]).normalized()
        else:
            tang = (s_pts[i + 1] - s_pts[i - 1]).normalized()
        if tang.length < 1e-5:
            tang = Vector((0, 0, 1))

        if prev_x is None:
            if pt_axis is not None:
                proj = pt_axis - tang * pt_axis.dot(tang)
                if proj.length > 1e-4:
                    x_ax = proj.normalized()
                else:
                    ref = Vector((1, 0, 0)) if abs(tang.x) < 0.85 else Vector((0, 1, 0))
                    x_ax = ref.cross(tang).normalized()
            else:
                ref = Vector((1, 0, 0)) if abs(tang.x) < 0.85 else Vector((0, 1, 0))
                x_ax = ref.cross(tang).normalized()
        else:
            x_ax = prev_x - tang * prev_x.dot(tang)
            if x_ax.length < 1e-4:
                ref = Vector((1, 0, 0)) if abs(tang.x) < 0.85 else Vector((0, 1, 0))
                x_ax = ref.cross(tang).normalized()
            else:
                x_ax.normalize()
        y_ax = tang.cross(x_ax).normalized()
        prev_x = x_ax

        r = s_rads[i]
        # Elliptical flare along parent axis on collar rings for seamless organic crotch web
        if pt_axis is not None and i == 0:
            stretch_x, stretch_y = 1.32, 0.94
        elif pt_axis is not None and i == 1:
            stretch_x, stretch_y = 1.14, 0.98
        else:
            stretch_x, stretch_y = 1.0, 1.0

        ring = []
        for s in range(segs):
            a = 2.0 * math.pi * s / segs
            flute = 1.0 + (0.12 * math.sin(a * 4.0 + 0.5) if (root_flute and i <= 1) else 0.0)
            cx = math.cos(a) * r * stretch_x * flute
            cy = math.sin(a) * r * stretch_y * flute
            pos = p + x_ax * cx + y_ax * cy
            ring.append(bm.verts.new(pos))
        rings.append(ring)
        frames.append((p, tang, x_ax, y_ax, r))

    faces = []

    def arc_to_v(dist):
        cyc = (dist / max(0.35, uv_v_span_m)) % 2.0
        t = cyc if cyc <= 1.0 else (2.0 - cyc)
        return v0 + t * dv

    total_l = max(1e-4, cum_len[-1])
    for k in range(len(rings) - 1):
        r0, r1 = rings[k], rings[k + 1]
        vt0 = arc_to_v(cum_len[k])
        vt1 = arc_to_v(cum_len[k + 1])
        t0 = cum_len[k] / total_l
        t1 = cum_len[k + 1] / total_l
        sh0 = 0.74 if ring_is_collar[k] else (0.80 + 0.20 * min(1.0, t0 * 2.0))
        sh1 = 0.79 if ring_is_collar[k + 1] else (0.80 + 0.20 * min(1.0, t1 * 2.0))

        for s in range(segs):
            ns = (s + 1) % segs
            f = bm.faces.new((r0[s], r0[ns], r1[ns], r1[s]))
            f.smooth = True
            su0 = s / segs
            su1 = (s + 1) / segs
            f.loops[0][uv_layer].uv = (u0 + su0 * du, vt0)
            f.loops[1][uv_layer].uv = (u0 + su1 * du, vt0)
            f.loops[2][uv_layer].uv = (u0 + su1 * du, vt1)
            f.loops[3][uv_layer].uv = (u0 + su0 * du, vt1)
            for li, sh in enumerate((sh0, sh0, sh1, sh1)):
                f.loops[li][col_layer] = (
                    vcol_base[0] * sh,
                    vcol_base[1] * sh,
                    vcol_base[2] * sh,
                    1.0,
                )
            faces.append(f)

    if cap_tip and len(rings) >= 1:
        end_p, end_tang, _, _, end_r = frames[-1]
        tip_v = bm.verts.new(end_p + end_tang * max(0.006, end_r * 1.1))
        last_ring = rings[-1]
        vt_end = arc_to_v(cum_len[-1])
        for s in range(segs):
            ns = (s + 1) % segs
            f = bm.faces.new((last_ring[s], last_ring[ns], tip_v))
            f.smooth = True
            su0 = s / segs
            su1 = (s + 1) / segs
            f.loops[0][uv_layer].uv = (u0 + su0 * du, vt_end)
            f.loops[1][uv_layer].uv = (u0 + su1 * du, vt_end)
            f.loops[2][uv_layer].uv = (u0 + 0.5 * (su0 + su1) * du, vt_end)
            for li in range(3):
                f.loops[li][col_layer] = (vcol_base[0] * 0.92, vcol_base[1] * 0.92, vcol_base[2] * 0.92, 1.0)
            faces.append(f)

    out_nodes = frames[collar_count:] if collar_count > 0 else frames
    return faces, out_nodes


# ---------------------------------------------------------------------------
# 3. Real 3D Geometric Green Leaves (Petiole + Midrib-Folded Curved Blade)
# ---------------------------------------------------------------------------

def add_3d_petiole_and_leaf(
    bm,
    uv_layer,
    col_layer,
    attach_pos,
    leaf_dir,
    leaf_up,
    petiole_len,
    blade_len,
    blade_width,
    uv_bark,
    uv_leaf,
    vcol_leaf,
    fold_deg=22.0,
    arch=0.18,
):
    """
    Build a real 3D petiole emerging directly from a twig node + a 3D midrib-folded,
    gently curved green leaf blade (9 verts, 8 tris).
    Width is slightly overscanned (1.28x) so the alpha-masked ovate/serrated leaf texture
    draws crisp curved natural edges instead of polygonal diamond corners!
    """
    d = leaf_dir.normalized()
    up = leaf_up - d * leaf_up.dot(d)
    if up.length < 1e-4:
        ref = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))
        up = ref - d * ref.dot(d)
    up.normalize()
    side = d.cross(up).normalized()

    # 1. Thin 3D petiole embedded 4mm inside twig -> blade base
    p_start = attach_pos - d * 0.004
    p_end = attach_pos + d * petiole_len + up * (petiole_len * 0.14)
    pw0 = max(0.0028, blade_width * 0.048)
    pw1 = pw0 * 0.68
    bu0, _, bv0, _ = uv_bark
    pet_col = (0.36, 0.32, 0.20, 1.0)

    pv0 = bm.verts.new(p_start - side * pw0)
    pv1 = bm.verts.new(p_start + side * pw0)
    pv2 = bm.verts.new(p_end + side * pw1)
    pv3 = bm.verts.new(p_end - side * pw1)
    fp = bm.faces.new((pv0, pv1, pv2, pv3))
    fp.smooth = True
    for li, uv_pt in enumerate(((bu0, bv0), (bu0 + 0.04, bv0), (bu0 + 0.04, bv0 + 0.05), (bu0, bv0 + 0.05))):
        fp.loops[li][uv_layer].uv = uv_pt
        fp.loops[li][col_layer] = pet_col

    # 2. Real 3D midrib-folded, arched rectangular-grid leaf blade (3 cols x 3 rows = 9 verts, 8 tris)
    # Using a full-UV-envelope 3x3 curved grid lets the painted ovate+serrated silhouette shine with ZERO polygon clipping!
    lu0, lu1, lv0, lv1 = uv_leaf
    lum = 0.5 * (lu0 + lu1)
    lvm = 0.5 * (lv0 + lv1)

    # Because painted ovate leaf occupies [-0.76..+0.76] of u, overscan mesh width by 1/0.76 = 1.32
    hw = blade_width * 0.5 * 1.32
    fold_rad = math.radians(fold_deg)
    fold_h = hw * math.sin(fold_rad)
    fold_w = hw * math.cos(fold_rad)

    # 3 longitudinal stations: base (0.0), mid (0.48, arched upward), tip (1.0, softly drooped)
    # Taper corner widths slightly at base/tip while staying strictly outside the painted silhouette
    rows = []
    stations = [
        (0.00, 0.00, 0.72, lv0),
        (0.48, arch * 0.48, 1.00, lvm),
        (1.00, -arch * 0.55, 0.62, lv1),
    ]
    for (t_len, z_arch, w_fac, v_uv) in stations:
        c = p_end + d * (blade_len * t_len) + up * (blade_len * z_arch)
        vl = bm.verts.new(c - side * (fold_w * w_fac) + up * (fold_h * w_fac))
        vm = bm.verts.new(c)
        vr = bm.verts.new(c + side * (fold_w * w_fac) + up * (fold_h * w_fac))
        rows.append((vl, vm, vr, v_uv))

    c_base = (vcol_leaf[0] * 0.90, vcol_leaf[1] * 0.92, vcol_leaf[2] * 0.90, 1.0)
    c_mid = vcol_leaf
    c_tip = (min(1.0, vcol_leaf[0] * 1.08), min(1.0, vcol_leaf[1] * 1.06), min(1.0, vcol_leaf[2] * 1.03), 1.0)
    row_cols = [c_base, c_mid, c_tip]

    faces = [fp]
    for ri in range(2):
        l0, m0, r0, va = rows[ri]
        l1, m1, r1, vb = rows[ri + 1]
        ca, cb = row_cols[ri], row_cols[ri + 1]
        # Left lamina quad (2 tris via quad) + Right lamina quad
        for verts, uvs in (
            ((l0, m0, m1, l1), ((lu0, va), (lum, va), (lum, vb), (lu0, vb))),
            ((m0, r0, r1, m1), ((lum, va), (lu1, va), (lu1, vb), (lum, vb))),
        ):
            f = bm.faces.new(verts)
            f.smooth = True
            for li, col in enumerate((ca, ca, cb, cb)):
                f.loops[li][uv_layer].uv = uvs[li]
                f.loops[li][col_layer] = col
            faces.append(f)
    return faces


# ---------------------------------------------------------------------------
# 4. Real 3D Sakura Blossom Twigs (Pedicels, Buds, Half-Open & 5-Petal Blossoms)
# ---------------------------------------------------------------------------

def _add_pedicel(bm, uv_layer, col_layer, p0, p1, side_hint, uv_bark, width=0.0026):
    """Add a thin reddish-brown 3D flower pedicel stem connecting twig node to calyx."""
    d = p1 - p0
    if d.length < 1e-4:
        return None
    d.normalize()
    s = d.cross(side_hint)
    if s.length < 1e-4:
        s = d.cross(Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0)))
    s.normalize()
    p0_in = p0 - d * 0.003
    v0 = bm.verts.new(p0_in - s * width)
    v1 = bm.verts.new(p0_in + s * width)
    v2 = bm.verts.new(p1 + s * (width * 0.72))
    v3 = bm.verts.new(p1 - s * (width * 0.72))
    f = bm.faces.new((v0, v1, v2, v3))
    f.smooth = True
    bu0, _, bv0, _ = uv_bark
    col = (0.44, 0.25, 0.22, 1.0)
    for li, uv_pt in enumerate(((bu0, bv0), (bu0 + 0.04, bv0), (bu0 + 0.04, bv0 + 0.05), (bu0, bv0 + 0.05))):
        f.loops[li][uv_layer].uv = uv_pt
        f.loops[li][col_layer] = col
    return f


def add_3d_sakura_closed_bud(bm, uv_layer, col_layer, base_pos, axis_dir, scale, uv_bud, shade=0.94):
    """Build a compact 3D plump closed cherry blossom bud (6 verts, 8 tris) atop its pedicel."""
    ax = axis_dir.normalized()
    ref = Vector((0, 0, 1)) if abs(ax.z) < 0.9 else Vector((1, 0, 0))
    u_ax = ref.cross(ax).normalized()
    v_ax = ax.cross(u_ax).normalized()

    length = 0.025 * scale
    rad = 0.0088 * scale
    vb = bm.verts.new(base_pos)
    vt = bm.verts.new(base_pos + ax * length)
    ring = []
    for k in range(4):
        a = k * (math.pi * 0.5)
        ring.append(bm.verts.new(base_pos + ax * (length * 0.44) + (u_ax * math.cos(a) + v_ax * math.sin(a)) * rad))

    u0, u1, v0, v1 = uv_bud
    vm = v0 + (v1 - v0) * 0.42
    col_b = (0.90 * shade, 0.80 * shade, 0.82 * shade, 1.0)
    col_t = (min(1.0, 1.00 * shade), 0.88 * shade, 0.92 * shade, 1.0)
    faces = []
    for k in range(4):
        nk = (k + 1) % 4
        uk0 = u0 + (u1 - u0) * (k / 4.0)
        uk1 = u0 + (u1 - u0) * ((k + 1) / 4.0)
        f1 = bm.faces.new((vb, ring[nk], ring[k]))
        f2 = bm.faces.new((ring[k], ring[nk], vt))
        for f, uvs, cols in (
            (f1, ((0.5 * (u0 + u1), v0), (uk1, vm), (uk0, vm)), (col_b, col_t, col_t)),
            (f2, ((uk0, vm), (uk1, vm), (0.5 * (u0 + u1), v1)), (col_t, col_t, col_t)),
        ):
            f.smooth = True
            for li in range(3):
                f.loops[li][uv_layer].uv = uvs[li]
                f.loops[li][col_layer] = cols[li]
            faces.append(f)
    return faces


def add_3d_sakura_blossom(
    bm,
    uv_layer,
    col_layer,
    center_pos,
    face_dir,
    scale,
    uv_petal,
    uv_stamen,
    rng,
    half_open=False,
    shade=0.94,
):
    """
    Build a genuine 3D cupped Somei-Yoshino blossom:
      - Open: 5 individual slightly cupped & overlapping notched petals + 3D golden stamen crown
      - Half-open: 4 tightly cupped petals enclosing a warm rose center
    """
    n = face_dir.normalized()
    ref = Vector((0, 0, 1)) if abs(n.z) < 0.9 else Vector((1, 0, 0))
    u_ax = ref.cross(n).normalized()
    v_ax = n.cross(u_ax).normalized()

    pu0, pu1, pv0, pv1 = uv_petal
    pum = 0.5 * (pu0 + pu1)
    pvm = pv0 + (pv1 - pv0) * 0.56

    n_petals = 4 if half_open else 5
    base_rot = rng.uniform(0.0, 2.0 * math.pi)
    p_len = (0.027 if half_open else 0.038) * scale
    p_hw = (0.015 if half_open else 0.022) * scale

    # Warm translucent pale pink deepening gently toward center, preventing slate-grey shadows
    col_inner = (min(1.0, 0.94 * shade), 0.70 * shade, 0.77 * shade, 1.0)
    col_outer = (min(0.98, 0.99 * shade), min(0.94, 0.93 * shade), min(0.96, 0.95 * shade), 1.0)

    faces = []
    for pi in range(n_petals):
        ang = base_rot + pi * (2.0 * math.pi / n_petals) + rng.uniform(-0.10, 0.10)
        rad_d = u_ax * math.cos(ang) + v_ax * math.sin(ang)
        tan_d = -u_ax * math.sin(ang) + v_ax * math.cos(ang)

        cup_deg = rng.uniform(46.0, 58.0) if half_open else rng.uniform(18.0, 32.0)
        cup_r = math.radians(cup_deg)
        twist = rng.uniform(-0.14, 0.14)
        z_off = (pi % 2) * 0.0014 * scale

        p_dir = (rad_d * math.cos(cup_r) + n * math.sin(cup_r)).normalized()
        p_up = (n * math.cos(cup_r) - rad_d * math.sin(cup_r)).normalized()
        p_side = (tan_d * math.cos(twist) + p_up * math.sin(twist)).normalized()

        v_base = bm.verts.new(center_pos + n * z_off + rad_d * (0.002 * scale))
        v_ml = bm.verts.new(center_pos + n * z_off + p_dir * (p_len * 0.54) - p_side * p_hw + p_up * (p_len * 0.12))
        v_mr = bm.verts.new(center_pos + n * z_off + p_dir * (p_len * 0.54) + p_side * p_hw + p_up * (p_len * 0.12))
        v_tl = bm.verts.new(center_pos + n * z_off + p_dir * p_len - p_side * (p_hw * 0.52) + p_up * (p_len * 0.22))
        v_tr = bm.verts.new(center_pos + n * z_off + p_dir * p_len + p_side * (p_hw * 0.52) + p_up * (p_len * 0.22))

        for verts, uvs, cols in (
            ((v_base, v_mr, v_ml), ((pum, pv0), (pu1, pvm), (pu0, pvm)), (col_inner, col_outer, col_outer)),
            ((v_ml, v_mr, v_tr), ((pu0, pvm), (pu1, pvm), (pu1, pv1)), (col_outer, col_outer, col_outer)),
            ((v_ml, v_tr, v_tl), ((pu0, pvm), (pu1, pv1), (pu0, pv1)), (col_outer, col_outer, col_outer)),
        ):
            f = bm.faces.new(verts)
            f.smooth = True
            for li in range(3):
                f.loops[li][uv_layer].uv = uvs[li]
                f.loops[li][col_layer] = cols[li]
            faces.append(f)

    if not half_open:
        su0, su1, sv0, sv1 = uv_stamen
        sh = 0.018 * scale
        sw = 0.014 * scale
        st_col = (shade, shade, shade, 1.0)
        for k in range(2):
            ang = base_rot + k * (math.pi * 0.5) + 0.3
            ax_s = u_ax * math.cos(ang) + v_ax * math.sin(ang)
            b0 = center_pos + n * (0.002 * scale)
            s0 = bm.verts.new(b0 - ax_s * sw)
            s1 = bm.verts.new(b0 + ax_s * sw)
            s2 = bm.verts.new(b0 + ax_s * sw + n * sh)
            s3 = bm.verts.new(b0 - ax_s * sw + n * sh)
            fs = bm.faces.new((s0, s1, s2, s3))
            fs.smooth = True
            for li, uv_pt in enumerate(((su0, sv0), (su1, sv0), (su1, sv1), (su0, sv1))):
                fs.loops[li][uv_layer].uv = uv_pt
                fs.loops[li][col_layer] = st_col
            faces.append(fs)
    return faces


def add_3d_sakura_corymb_on_twig(
    bm,
    uv_layer,
    col_layer,
    attach_pos,
    twig_dir,
    out_bias,
    scale,
    uv_bark,
    uv_petal,
    uv_bud,
    uv_stamen,
    uv_leaf,
    rng,
    n_florets=4,
    shade=0.94,
    include_leaf=False,
):
    """Attach a real 3D cherry blossom corymb directly to a twig attachment node."""
    ref = out_bias.normalized()
    u_ax = twig_dir.cross(ref)
    if u_ax.length < 1e-4:
        u_ax = Vector((1, 0, 0)) if abs(ref.x) < 0.85 else Vector((0, 1, 0))
    u_ax.normalize()
    v_ax = ref.cross(u_ax).normalized()

    faces = []
    for i in range(n_florets):
        az = (2.0 * math.pi * i / max(1, n_florets)) + rng.uniform(-0.35, 0.35)
        spread = rng.uniform(0.32, 0.88)
        f_dir = (ref + (u_ax * math.cos(az) + v_ax * math.sin(az)) * spread).normalized()
        ped_len = rng.uniform(0.036, 0.062) * scale
        tip = attach_pos + f_dir * ped_len
        fp = _add_pedicel(bm, uv_layer, col_layer, attach_pos, tip, twig_dir, uv_bark, width=0.0024 * scale)
        if fp is not None:
            faces.append(fp)

        roll = rng.random()
        f_shade = max(0.78, min(0.99, shade + rng.uniform(-0.05, 0.04)))
        f_sc = scale * rng.uniform(0.86, 1.18)
        if roll < 0.18:
            faces.extend(add_3d_sakura_closed_bud(bm, uv_layer, col_layer, tip, f_dir, f_sc, uv_bud, shade=f_shade))
        elif roll < 0.36:
            faces.extend(add_3d_sakura_blossom(bm, uv_layer, col_layer, tip, f_dir, f_sc, uv_petal, uv_stamen, rng, half_open=True, shade=f_shade))
        else:
            faces.extend(add_3d_sakura_blossom(bm, uv_layer, col_layer, tip, f_dir, f_sc, uv_petal, uv_stamen, rng, half_open=False, shade=f_shade))

    if include_leaf:
        l_dir = (twig_dir * 0.55 - ref * 0.35 + u_ax * rng.uniform(-0.6, 0.6)).normalized()
        l_up = (Vector((0, 0, 1)) + ref * 0.4).normalized()
        faces.extend(
            add_3d_petiole_and_leaf(
                bm, uv_layer, col_layer,
                attach_pos, l_dir, l_up,
                petiole_len=0.018 * scale,
                blade_len=0.082 * scale,
                blade_width=0.040 * scale,
                uv_bark=uv_bark,
                uv_leaf=uv_leaf,
                vcol_leaf=(0.82 * shade, 0.90 * shade, 0.72 * shade, 1.0),
                fold_deg=22.0,
                arch=0.18,
            )
        )
    return faces


# ---------------------------------------------------------------------------
# 5. Volumetric Cupped Mid/Far Foliage Cards (Baked from Hero Branches)
# ---------------------------------------------------------------------------

def add_volumetric_branch_card(bm, uv_layer, col_layer, center, out_dir, width, height, uv_rect, roll, rgba, dome=0.26):
    """
    3D-cupped 2-quad folded botanical sprig card (4 tris) mapped to a baked hero-branch atlas tile.
    """
    n = out_dir.normalized()
    ref = Vector((0, 0, 1)) if abs(n.z) < 0.92 else Vector((1, 0, 0))
    t_ax = ref.cross(n).normalized()
    b_ax = n.cross(t_ax).normalized()
    cr, sr = math.cos(roll), math.sin(roll)
    u_ax = t_ax * cr + b_ax * sr
    v_ax = -t_ax * sr + b_ax * cr

    u0, u1, v0, v1 = uv_rect
    um = 0.5 * (u0 + u1)
    hw, hh = width * 0.5, height * 0.5
    lift = dome * width * 0.34

    v_bl = bm.verts.new(center - u_ax * hw - v_ax * hh - n * lift)
    v_bm = bm.verts.new(center - v_ax * hh + n * lift)
    v_br = bm.verts.new(center + u_ax * hw - v_ax * hh - n * lift)
    v_tl = bm.verts.new(center - u_ax * hw + v_ax * hh - n * lift)
    v_tm = bm.verts.new(center + v_ax * hh + n * lift)
    v_tr = bm.verts.new(center + u_ax * hw + v_ax * hh - n * lift)

    f1 = bm.faces.new((v_bl, v_bm, v_tm, v_tl))
    f2 = bm.faces.new((v_bm, v_br, v_tr, v_tm))
    f1.smooth = True
    f2.smooth = True
    for f, uvs in (
        (f1, [(u0, v0), (um, v0), (um, v1), (u0, v1)]),
        (f2, [(um, v0), (u1, v0), (u1, v1), (um, v1)]),
    ):
        for li, loop in enumerate(f.loops):
            loop[uv_layer].uv = uvs[li]
            loop[col_layer] = rgba
    return [f1, f2]


def soften_foliage_normals(mesh, crown_center, v_cutoff=0.71, blend_weight=0.55):
    """
    Blend foliage/petal normals softly outward+upward from crown center so sunlight wraps
    across 3D blossoms & leaves cleanly (prevents harsh dark-grey shadowed backfaces!).
    Bark vertices (v >= v_cutoff) keep exact smooth cylindrical bark normals.
    """
    mesh.update()
    fol_verts = set()
    uv_data = mesh.uv_layers.active.data
    for poly in mesh.polygons:
        v_avg = sum(uv_data[li].uv.y for li in poly.loop_indices) / len(poly.loop_indices)
        if v_avg < v_cutoff:
            for li in poly.loop_indices:
                fol_verts.add(mesh.loops[li].vertex_index)
    loop_normals = []
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            vi = mesh.loops[li].vertex_index
            orig_n = mesh.vertices[vi].normal
            if vi in fol_verts:
                d = mesh.vertices[vi].co - crown_center
                d.z += 1.4
                if d.length > 1e-4:
                    d.normalize()
                    loop_normals.append((orig_n * (1.0 - blend_weight) + d * blend_weight).normalized())
                else:
                    loop_normals.append(orig_n)
            else:
                loop_normals.append(orig_n)
    mesh.normals_split_custom_set(loop_normals)


# ---------------------------------------------------------------------------
# 6. Hero Branch Builders (Shared by Gate 1 Prototype Inspection & Full Trees)
# ---------------------------------------------------------------------------

def build_hero_green_branch_into_bmesh(
    bm,
    uv_layer,
    col_layer,
    origin,
    branch_dir,
    branch_len,
    r0,
    parent_tangent,
    parent_radius,
    uv_bark,
    uv_leaf,
    rng,
    leaf_scale=1.0,
    n_subtwigs=6,
    leaves_per_twig=10,
    sun_bias=0.90,
):
    """
    Build one complete botanical green branch:
      - Smooth curved primary bough with parent-tangent-swept fork flare
      - Staggered lateral & gently arching sub-twigs with varied lengths and directions
      - Real 3D petioles + 3D midrib-folded curved ovate leaves attached directly to twig nodes
      - Natural airy gaps so inner twigs & forks stay clearly readable
    """
    bdir = branch_dir.normalized()
    ref = Vector((0, 0, 1)) if abs(bdir.z) < 0.9 else Vector((1, 0, 0))
    b_right = bdir.cross(ref).normalized()
    b_up = b_right.cross(bdir).normalized()

    p0 = origin.copy()
    p1 = origin + bdir * (branch_len * 0.34) + b_up * (branch_len * 0.08) + b_right * (rng.uniform(-0.05, 0.05) * branch_len)
    p2 = origin + bdir * (branch_len * 0.68) + b_up * (branch_len * 0.09) + b_right * (rng.uniform(-0.06, 0.06) * branch_len)
    p3 = origin + bdir * branch_len + b_up * (branch_len * 0.02)
    r_tip = max(0.007, r0 * 0.22)
    _, main_nodes = add_organic_branch_tube(
        bm, uv_layer, col_layer,
        [p0, p1, p2, p3],
        [r0, r0 * 0.72, r0 * 0.44, r_tip],
        uv_bark,
        segs=6,
        vcol_base=(0.82, 0.78, 0.72, 1.0),
        parent_tangent=parent_tangent,
        parent_radius=parent_radius,
        cap_tip=True,
        subdiv=2,
    )

    twig_tips = [p3]
    for ti in range(n_subtwigs):
        tf = 0.24 + (ti / max(1, n_subtwigs - 1)) * 0.72
        seg_f = tf * (len(main_nodes) - 1)
        si = min(len(main_nodes) - 2, int(seg_f))
        lf = seg_f - si
        t_pos = main_nodes[si][0].lerp(main_nodes[si + 1][0], lf)
        t_ptang = main_nodes[si][1].lerp(main_nodes[si + 1][1], lf).normalized()
        t_prad = main_nodes[si][4] * (1.0 - lf) + main_nodes[si + 1][4] * lf

        sgn = 1.0 if (ti % 2 == 0) else -1.0
        # Varied natural lateral & arching sub-twig pitches (horizontal, gently lifted, gently cascading!)
        z_pitch = (0.28 if ti % 3 == 0 else (0.04 if ti % 3 == 1 else -0.18)) + rng.uniform(-0.06, 0.06)
        tw_dir = (bdir * 0.56 + b_right * (sgn * rng.uniform(0.55, 0.90)) + b_up * z_pitch).normalized()
        tw_len = branch_len * rng.uniform(0.30, 0.48) * (1.08 - 0.30 * tf)
        tp1 = t_pos + tw_dir * (tw_len * 0.50) + Vector((0, 0, tw_len * 0.06))
        tp2 = t_pos + tw_dir * tw_len - Vector((0, 0, tw_len * 0.04))
        tw_r0 = max(0.007, t_prad * 0.56)
        _, tw_nodes = add_organic_branch_tube(
            bm, uv_layer, col_layer,
            [t_pos, tp1, tp2],
            [tw_r0, tw_r0 * 0.58, 0.005],
            uv_bark,
            segs=4,
            vcol_base=(0.76, 0.72, 0.66, 1.0),
            parent_tangent=t_ptang,
            parent_radius=t_prad,
            cap_tip=True,
            subdiv=2,
        )
        twig_tips.append(tp2)

        cluster_tint = rng.uniform(-0.08, 0.08)
        for li in range(leaves_per_twig):
            lt = 0.20 + (li / max(1, leaves_per_twig - 1)) * 0.80
            n_seg = lt * (len(tw_nodes) - 1)
            ni = min(len(tw_nodes) - 2, int(n_seg))
            nf = n_seg - ni
            npos = tw_nodes[ni][0].lerp(tw_nodes[ni + 1][0], nf)
            ntang = (tw_nodes[ni + 1][0] - tw_nodes[ni][0]).normalized()

            lsgn = 1.0 if (li % 2 == 0) else -1.0
            l_side = ntang.cross(Vector((0, 0, 1)))
            if l_side.length < 1e-4:
                l_side = Vector((1, 0, 0))
            l_side.normalize()
            l_up_base = l_side.cross(ntang).normalized()
            if l_up_base.z < 0:
                l_up_base = -l_up_base

            if li == leaves_per_twig - 1:
                ldir = (ntang + l_up_base * rng.uniform(-0.18, 0.22) + l_side * rng.uniform(-0.2, 0.2)).normalized()
            else:
                ldir = (
                    ntang * rng.uniform(0.32, 0.68)
                    + l_side * (lsgn * rng.uniform(0.58, 0.94))
                    + l_up_base * rng.uniform(-0.30, 0.35)
                ).normalized()
            lup = (l_up_base + l_side * (lsgn * rng.uniform(-0.38, 0.38)) + Vector((0, 0, 0.42))).normalized()

            sz_curve = 0.82 + 0.32 * math.sin(math.pi * lt)
            blen = rng.uniform(0.13, 0.19) * leaf_scale * sz_curve
            bw = blen * rng.uniform(0.48, 0.60)
            plen = blen * rng.uniform(0.14, 0.22)

            sh = max(0.56, min(1.04, sun_bias + cluster_tint + 0.12 * lt + rng.uniform(-0.04, 0.04)))
            vcol_l = (sh * 0.94, sh * 1.03, sh * 0.88, 1.0)
            add_3d_petiole_and_leaf(
                bm, uv_layer, col_layer,
                npos, ldir, lup,
                petiole_len=plen,
                blade_len=blen,
                blade_width=bw,
                uv_bark=uv_bark,
                uv_leaf=uv_leaf,
                vcol_leaf=vcol_l,
                fold_deg=rng.uniform(18.0, 28.0),
                arch=rng.uniform(0.14, 0.25),
            )

    # Terminal leaf rosette directly on primary bough tip (so bough tip visibly carries leaves!)
    end_tang = (p3 - p2).normalized()
    for k in range(4):
        ang = k * (math.pi * 0.5) + 0.4
        ldir = (end_tang * 0.72 + b_right * (math.cos(ang) * 0.65) + b_up * (math.sin(ang) * 0.45)).normalized()
        add_3d_petiole_and_leaf(
            bm, uv_layer, col_layer,
            p3, ldir, (b_up + Vector((0, 0, 0.5))).normalized(),
            petiole_len=0.022 * leaf_scale,
            blade_len=0.145 * leaf_scale,
            blade_width=0.075 * leaf_scale,
            uv_bark=uv_bark,
            uv_leaf=uv_leaf,
            vcol_leaf=(sun_bias * 0.98, sun_bias * 1.04, sun_bias * 0.90, 1.0),
            fold_deg=22.0,
            arch=0.18,
        )
    return twig_tips


def build_hero_sakura_branch_into_bmesh(
    bm,
    uv_layer,
    col_layer,
    origin,
    branch_dir,
    branch_len,
    r0,
    parent_tangent,
    parent_radius,
    uv_bark,
    uv_petal,
    uv_bud,
    uv_stamen,
    uv_leaf,
    rng,
    blossom_scale=1.18,
    n_subtwigs=5,
    clusters_per_twig=3,
    sun_bias=0.94,
):
    """
    Build one complete botanical cherry blossom branch:
      - Smoothly curved organic cherry bough with parent-tangent-swept fork flare
      - Offset crooked dark sub-twigs
      - Direct 3D corymb clusters (pedicels + closed buds + half-open buds + 5-petal cupped blossoms + stamens)
        oriented upward, horizontal, and angled downward for full 3D walkway volume
    """
    bdir = branch_dir.normalized()
    ref = Vector((0, 0, 1)) if abs(bdir.z) < 0.9 else Vector((1, 0, 0))
    b_right = bdir.cross(ref).normalized()
    b_up = b_right.cross(bdir).normalized()

    p0 = origin.copy()
    p1 = origin + bdir * (branch_len * 0.30) + b_up * (branch_len * 0.08) + b_right * (rng.uniform(-0.07, 0.07) * branch_len)
    p2 = origin + bdir * (branch_len * 0.64) + b_up * (branch_len * 0.04) + b_right * (rng.uniform(-0.08, 0.08) * branch_len)
    p3 = origin + bdir * branch_len + b_up * (branch_len * 0.01)
    r_tip = max(0.007, r0 * 0.24)
    _, main_nodes = add_organic_branch_tube(
        bm, uv_layer, col_layer,
        [p0, p1, p2, p3],
        [r0, r0 * 0.72, r0 * 0.45, r_tip],
        uv_bark,
        segs=6,
        vcol_base=(0.82, 0.74, 0.70, 1.0),
        parent_tangent=parent_tangent,
        parent_radius=parent_radius,
        cap_tip=True,
        subdiv=2,
    )

    twig_tips = [p3]
    for ti in range(n_subtwigs):
        tf = 0.24 + (ti / max(1, n_subtwigs - 1)) * 0.72
        seg_f = tf * (len(main_nodes) - 1)
        si = min(len(main_nodes) - 2, int(seg_f))
        lf = seg_f - si
        t_pos = main_nodes[si][0].lerp(main_nodes[si + 1][0], lf)
        t_ptang = main_nodes[si][1].lerp(main_nodes[si + 1][1], lf).normalized()
        t_prad = main_nodes[si][4] * (1.0 - lf) + main_nodes[si + 1][4] * lf

        sgn = 1.0 if (ti % 2 == 0) else -1.0
        z_pitch = (0.36 if ti % 3 == 0 else (0.06 if ti % 3 == 1 else -0.18)) + rng.uniform(-0.07, 0.07)
        tw_dir = (bdir * 0.55 + b_right * (sgn * rng.uniform(0.50, 0.85)) + b_up * z_pitch).normalized()
        tw_len = branch_len * rng.uniform(0.24, 0.42) * (1.05 - 0.22 * tf)
        tp1 = t_pos + tw_dir * (tw_len * 0.50) + Vector((rng.uniform(-0.03, 0.03), rng.uniform(-0.03, 0.03), tw_len * 0.07))
        tp2 = t_pos + tw_dir * tw_len
        tw_r0 = max(0.007, t_prad * 0.54)
        _, tw_nodes = add_organic_branch_tube(
            bm, uv_layer, col_layer,
            [t_pos, tp1, tp2],
            [tw_r0, tw_r0 * 0.58, 0.005],
            uv_bark,
            segs=4,
            vcol_base=(0.78, 0.70, 0.66, 1.0),
            parent_tangent=t_ptang,
            parent_radius=t_prad,
            cap_tip=True,
            subdiv=2,
        )
        twig_tips.append(tp2)

        for ci in range(clusters_per_twig):
            ct = 0.34 + (ci / max(1, clusters_per_twig - 1)) * 0.66 if clusters_per_twig > 1 else 0.88
            n_seg = ct * (len(tw_nodes) - 1)
            ni = min(len(tw_nodes) - 2, int(n_seg))
            nf = n_seg - ni
            npos = tw_nodes[ni][0].lerp(tw_nodes[ni + 1][0], nf)
            ntang = (tw_nodes[ni + 1][0] - tw_nodes[ni][0]).normalized()

            mode = (ti + ci) % 3
            if mode == 0:
                out_bias = (ntang * 0.45 + Vector((0, 0, 0.85)) + b_right * (sgn * 0.3)).normalized()
            elif mode == 1:
                out_bias = (ntang * 0.50 + b_right * (sgn * 0.75) + Vector((0, 0, 0.15))).normalized()
            else:
                out_bias = (ntang * 0.45 + b_right * (sgn * 0.55) + Vector((0, 0, -0.58))).normalized()

            n_fl = rng.randint(3, 5)
            add_3d_sakura_corymb_on_twig(
                bm, uv_layer, col_layer,
                attach_pos=npos,
                twig_dir=ntang,
                out_bias=out_bias,
                scale=blossom_scale * rng.uniform(0.90, 1.16),
                uv_bark=uv_bark,
                uv_petal=uv_petal,
                uv_bud=uv_bud,
                uv_stamen=uv_stamen,
                uv_leaf=uv_leaf,
                rng=rng,
                n_florets=n_fl,
                shade=sun_bias - (0.04 if mode == 2 else 0.0),
                include_leaf=(rng.random() < 0.32),
            )

    add_3d_sakura_corymb_on_twig(
        bm, uv_layer, col_layer,
        attach_pos=p3,
        twig_dir=(p3 - p2).normalized(),
        out_bias=((p3 - p2).normalized() + Vector((0, 0, 0.25))).normalized(),
        scale=blossom_scale * 1.12,
        uv_bark=uv_bark,
        uv_petal=uv_petal,
        uv_bud=uv_bud,
        uv_stamen=uv_stamen,
        uv_leaf=uv_leaf,
        rng=rng,
        n_florets=5,
        shade=sun_bias,
        include_leaf=True,
    )
    return twig_tips
