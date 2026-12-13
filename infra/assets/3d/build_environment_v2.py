"""
Torii Corridor Environment Upgrade (Parts 2-6) — Blender 5.3 + Poly Haven CC0.

Preserves approved Torii Gate, Stone Lantern, Tamagaki Fence, and Stone Walkway.
Rebuilds:
  - 04_Shrine_Terrain: Sculpted natural flat verge + asymmetric left/right slopes
    + corridor endpoint rise, arc-length continuous world-space UVs (2.0m/tile,
    zero slope stretching), Poly Haven forest_ground_05 + gravel_floor_02 PBR maps,
    and ecologically painted vertex-color biomes.
  - 05_Woodland_Trees: 3 distinct architecturally branched woodland tree species
    (Leaning Broadleaf, Tall Narrow Japanese Cedar, Wide Spreading Oak/Camphor)
    + lighter distant silhouettes + botanical low azalea/fern undergrowth sharing
    Poly Haven japanese_cedar_bark + alpha-mask foliage atlas.
  - 03_Sakura_Trees: Refined Hero A, Hero B, and Far LOD Sakura trees with natural
    crooked boughs, staggered irregular twigs, 3D cupped blossom clusters, hero
    close-up 5-petal blossoms/buds/stems, and 20px RGB edge dilation.
  - 06_Shrine_Rocks: 4 distinct sculpted mossy shrine boulder shapes partially
    buried along exact terrain elevation using Poly Haven mossy_rock PBR maps.

Coordinate convention:
  Blender (+X, +Y, +Z) -> glTF/Three.js (+X, +Z, -Y).
  Three.js walkway: x in [-3.6, +3.6], z in [-134, +18] => Blender y in [-18, +134].
  Gates in Blender Y: y = 0, 10, 20, ..., 120 (13 gates total).
  Lanterns in Blender: x = ±3.35, y = gate_y - 1.65 (Gate 0 lanterns at y = -1.65).
  Fences in Blender: x = ±4.15, spans between gates.
"""

import math
import os
import random
import sys
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector
import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from botanical_builder import (
    add_3d_petiole_and_leaf,
    add_3d_sakura_corymb_on_twig,
    add_organic_branch_tube,
    add_volumetric_branch_card,
    build_hero_green_branch_into_bmesh,
    build_hero_sakura_branch_into_bmesh,
    soften_foliage_normals,
)
from prototype_branches import (
    SAKURA_UV,
    WOODLAND_UV,
)

REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", "..", ".."))
POLYHAVEN_DIR = os.path.join(REPO_ROOT, "infra", "assets", "3d", "textures", "polyhaven")
ATLAS_DIR = os.path.join(REPO_ROOT, "infra", "assets", "3d", "textures", "atlases")
BLEND_PATH = os.path.join(REPO_ROOT, "infra", "assets", "3d", "torii-corridor-source.blend")
OUT_MODELS_DIR = os.path.join(REPO_ROOT, "frontend", "public", "assets", "3d", "models")

os.makedirs(ATLAS_DIR, exist_ok=True)
os.makedirs(OUT_MODELS_DIR, exist_ok=True)

# ---------------------------------------------------------------------------
# 1. Shared Deterministic Terrain Height Function (Parts 2, 4, 6)
#    Every boulder, woodland tree, shrub, and sakura root queries this exact
#    surface so nothing floats or buries pedestals!
# ---------------------------------------------------------------------------

def smoothstep(edge0, edge1, x):
    t = max(0.0, min(1.0, (x - edge0) / max(1e-6, edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def eval_verge_width(side, y):
    """Natural garden verge width outside stone edge (|x|=3.60) in meters."""
    if side > 0:
        # Right side (primary visible side on Home): slightly wider calm garden verge
        base = 1.42 + 0.34 * math.sin(y * 0.085 + 0.45) + 0.16 * math.cos(y * 0.19 - 0.8)
    else:
        # Left side: narrower shoulder rising earlier into mossy shrine bank (matches reference)
        base = 1.12 + 0.28 * math.cos(y * 0.095 + 1.2) + 0.14 * math.sin(y * 0.21 + 0.3)
    return max(0.95, min(1.95, base))


def eval_terrain_z(x, y):
    """
    Continuous, calm, asymmetric garden terrain height in Blender Z (Three.js Y).
    Datum: stone walkway top surface is Z = 0.00m for |x| <= 3.60, y in [-18, +134].
    """
    ax = abs(x)
    side = 1.0 if x >= 0.0 else -1.0

    # End-of-corridor rising wooded path & backdrop behind Gate 12 (y > 122)
    end_t = smoothstep(123.0, 166.0, y)
    end_center_rise = (end_t ** 1.45) * 6.2 + math.sin(x * 0.22 + 0.5) * 0.35 * end_t

    # Strictly tucked under stone walkway to avoid any z-fighting or gap
    if ax <= 3.48:
        if y <= 124.0:
            return -0.055
        return -0.055 + end_center_rise

    # Path edge lip transition (3.48 -> 3.68): sits -0.008m below stone edge so stone thickness reads cleanly
    if ax <= 3.68:
        t_lip = smoothstep(3.48, 3.68, ax)
        base_lip = -0.055 + 0.047 * t_lip  # reaches -0.008m at 3.68
        return base_lip + (end_center_rise if y > 124.0 else 0.0)

    verge_end = 3.60 + eval_verge_width(side, y)  # ~4.6..5.55m

    # Level garden verge (3.68 -> verge_end): gentle drainage rise 0.00..+0.07m
    t_verge = smoothstep(3.68, verge_end, ax)
    z_verge = -0.008 + 0.078 * t_verge + 0.014 * math.sin(y * 0.24 + side * 1.1) * t_verge

    # Slope distance beyond the verge foot
    d_slope = max(0.0, ax - verge_end)
    if d_slope <= 0.0:
        z_raw = z_verge
    else:
        if side > 0:
            # RIGHT SIDE: calm garden terrace -> purposeful gentle knoll near Gate 0-2 -> soft hollow -> rolling wooded hill
            rise = (
                0.145 * d_slope
                + 0.95 * smoothstep(0.0, 10.5, d_slope)
                + 1.65 * smoothstep(6.0, 26.0, d_slope)
                + 1.45 * smoothstep(18.0, 44.0, d_slope)
            )
            knoll_front = 0.72 * math.exp(-((y - 11.0) / 10.5) ** 2) * smoothstep(0.8, 7.0, d_slope)
            hollow_mid = -0.58 * math.exp(-((y - 36.0) / 12.0) ** 2) * smoothstep(1.5, 9.0, d_slope)
            long_undul = (
                0.68 * math.sin(y * 0.052 + 0.35)
                + 0.38 * math.cos(y * 0.105 - 0.9)
            ) * smoothstep(1.5, 11.0, d_slope)
            z_raw = z_verge + rise + knoll_front + hollow_mid + long_undul
        else:
            # LEFT SIDE: steeper mossy shrine bank near Gate 0-1 (matching reference), opening out into a calmer glade
            rise = (
                0.175 * d_slope
                + 1.25 * smoothstep(0.0, 9.0, d_slope)
                + 1.80 * smoothstep(5.5, 24.0, d_slope)
                + 1.55 * smoothstep(17.0, 44.0, d_slope)
            )
            bank_front = 0.88 * math.exp(-((y - 4.5) / 9.5) ** 2) * smoothstep(0.6, 6.0, d_slope)
            glade_mid = -0.70 * math.exp(-((y - 29.0) / 13.0) ** 2) * smoothstep(1.5, 8.5, d_slope)
            long_undul = (
                0.72 * math.cos(y * 0.048 + 1.45)
                + 0.34 * math.sin(y * 0.098 + 0.55)
            ) * smoothstep(1.2, 10.5, d_slope)
            z_raw = z_verge + rise + bank_front + glade_mid + long_undul

    # Explicit level contact pad under every lantern pedestal (x=±3.35, y=gate_y-1.65)
    # and along fence concrete sill (x=±4.15) so ZERO clipping or floating occurs!
    if -4.0 <= y <= 122.0 and ax < 5.0:
        nearest_gate_y = round((y + 1.65) / 10.0) * 10.0
        if 0.0 <= nearest_gate_y <= 120.0:
            dy_lan = abs(y - (nearest_gate_y - 1.65))
            if dy_lan < 1.35:
                pad_w = (1.0 - smoothstep(0.70, 1.35, dy_lan)) * (1.0 - smoothstep(4.05, 4.95, ax))
                z_raw = z_raw * (1.0 - pad_w) + (-0.006) * pad_w

    # Smooth fence sill bed along |x|=3.95..4.35
    if -2.0 <= y <= 120.0 and 3.80 <= ax <= 4.65:
        fence_w = (1.0 - smoothstep(0.0, 0.45, abs(ax - 4.15))) * 0.55
        z_raw = z_raw * (1.0 - fence_w) + min(z_raw, 0.025) * fence_w

    return z_raw + end_center_rise


def eval_terrain_normal(x, y, eps=0.35):
    """Finite-difference surface normal for aligning boulders and contact decals."""
    zx0 = eval_terrain_z(x - eps, y)
    zx1 = eval_terrain_z(x + eps, y)
    zy0 = eval_terrain_z(x, y - eps)
    zy1 = eval_terrain_z(x, y + eps)
    v_x = Vector((2.0 * eps, 0.0, zx1 - zx0))
    v_y = Vector((0.0, 2.0 * eps, zy1 - zy0))
    return v_x.cross(v_y).normalized()


# ---------------------------------------------------------------------------
# 2. Image & Material Utilities
# ---------------------------------------------------------------------------

def get_or_create_collection(name, clear=True):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    elif clear:
        for obj in list(col.objects):
            bpy.data.objects.remove(obj, do_unlink=True)
    return col


def load_polyhaven_array(prefix, target_w, target_h):
    """Load archived Poly Haven image by prefix and resize cleanly to (target_h, target_w, 4) float32."""
    img = None
    for im in bpy.data.images:
        if im.name.startswith(prefix) and im.size[0] > 0:
            img = im
            break
    if img is None:
        for fname in sorted(os.listdir(POLYHAVEN_DIR)):
            if fname.startswith(prefix):
                img = bpy.data.images.load(os.path.join(POLYHAVEN_DIR, fname), check_existing=True)
                break
    if img is None:
        raise RuntimeError(f"Missing Poly Haven image for prefix: {prefix}")

    w, h = img.size
    arr = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    arr = arr.reshape((h, w, 4))
    if w != target_w or h != target_h:
        # Area/bilinear-friendly resize via coordinate interpolation
        ys = np.linspace(0, h - 1, target_h)
        xs = np.linspace(0, w - 1, target_w)
        y0 = np.floor(ys).astype(np.int32)
        x0 = np.floor(xs).astype(np.int32)
        y1 = np.minimum(y0 + 1, h - 1)
        x1 = np.minimum(x0 + 1, w - 1)
        wy = (ys - y0)[:, None, None]
        wx = (xs - x0)[None, :, None]
        c00 = arr[y0[:, None], x0[None, :]]
        c10 = arr[y0[:, None], x1[None, :]]
        c01 = arr[y1[:, None], x0[None, :]]
        c11 = arr[y1[:, None], x1[None, :]]
        arr = (c00 * (1 - wx) + c10 * wx) * (1 - wy) + (c01 * (1 - wx) + c11 * wx) * wy
    return arr.astype(np.float32)


def save_array_as_image(arr, name, filepath, file_format="JPEG", quality=85, colorspace="sRGB"):
    h, w, _ = arr.shape
    old = bpy.data.images.get(name)
    if old is not None:
        bpy.data.images.remove(old)
    img = bpy.data.images.new(name, width=w, height=h, alpha=(file_format == "PNG"))
    img.colorspace_settings.name = colorspace
    img.pixels.foreach_set(np.clip(arr, 0.0, 1.0).ravel())
    img.filepath_raw = filepath
    img.file_format = file_format
    bpy.context.scene.render.image_settings.quality = quality
    img.save()
    img.pack()
    return img


def scale_normal(arr, strength=1.0):
    out = arr.copy()
    nx = (out[..., 0] * 2.0 - 1.0) * strength
    ny = (out[..., 1] * 2.0 - 1.0) * strength
    nz = np.maximum(0.12, out[..., 2] * 2.0 - 1.0)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    out[..., 0] = (nx / ln) * 0.5 + 0.5
    out[..., 1] = (ny / ln) * 0.5 + 0.5
    out[..., 2] = (nz / ln) * 0.5 + 0.5
    out[..., 3] = 1.0
    return out


def dilate_alpha_rgb(rgba_slice, iters=22, fallback_rgb=(0.95, 0.85, 0.88)):
    """Dilate opaque RGB outward into transparent pixels so mipmaps NEVER get white or black fringes!"""
    rgb = rgba_slice[..., :3].copy()
    filled = rgba_slice[..., 3] > 0.20
    for _ in range(iters):
        up = np.roll(rgb, 1, axis=0)
        dn = np.roll(rgb, -1, axis=0)
        lt = np.roll(rgb, 1, axis=1)
        rt = np.roll(rgb, -1, axis=1)
        f_up = np.roll(filled, 1, axis=0)
        f_dn = np.roll(filled, -1, axis=0)
        f_lt = np.roll(filled, 1, axis=1)
        f_rt = np.roll(filled, -1, axis=1)
        cnt = f_up.astype(np.float32) + f_dn.astype(np.float32) + f_lt.astype(np.float32) + f_rt.astype(np.float32)
        grow = (~filled) & (cnt > 0)
        if not np.any(grow):
            break
        avg = (up * f_up[..., None] + dn * f_dn[..., None] + lt * f_lt[..., None] + rt * f_rt[..., None]) / np.maximum(cnt[..., None], 1.0)
        rgb = np.where(grow[..., None], avg, rgb)
        filled = filled | grow
    rgb = np.where(filled[..., None], rgb, np.array(fallback_rgb, dtype=np.float32))
    out = rgba_slice.copy()
    out[..., :3] = rgb
    return out


def make_pbr_material(name, img_d, img_n=None, img_r=None, alpha_clip=False, alpha_cutoff=0.44, double_sided=False, use_vcol=True, roughness_mult=0.88, metalness=0.0):
    old = bpy.data.materials.get(name)
    if old is not None:
        bpy.data.materials.remove(old)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (260, 0)
    bsdf.inputs["Metallic"].default_value = metalness
    bsdf.inputs["Roughness"].default_value = roughness_mult
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_d = nt.nodes.new("ShaderNodeTexImage")
    tex_d.image = img_d
    tex_d.location = (-360, 220)

    if use_vcol:
        vcol = nt.nodes.new("ShaderNodeVertexColor")
        vcol.layer_name = "Col"
        vcol.location = (-360, 420)
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        mix.location = (-40, 260)
        nt.links.new(tex_d.outputs["Color"], mix.inputs["A"])
        nt.links.new(vcol.outputs["Color"], mix.inputs["B"])
        nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
    else:
        nt.links.new(tex_d.outputs["Color"], bsdf.inputs["Base Color"])

    if alpha_clip:
        # Blender 5.3 glTF exporter emits alphaMode="MASK" when GREATER_THAN Math node drives BSDF Alpha!
        thresh = nt.nodes.new("ShaderNodeMath")
        thresh.operation = "GREATER_THAN"
        thresh.inputs[1].default_value = alpha_cutoff
        thresh.location = (-40, 60)
        nt.links.new(tex_d.outputs["Alpha"], thresh.inputs[0])
        nt.links.new(thresh.outputs["Value"], bsdf.inputs["Alpha"])

    if img_r is not None:
        tex_r = nt.nodes.new("ShaderNodeTexImage")
        tex_r.image = img_r
        tex_r.location = (-360, -80)
        bsdf.inputs["Roughness"].default_value = 1.0
        nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    if img_n is not None:
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = img_n
        tex_n.location = (-360, -340)
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 0.85
        nmap.location = (-40, -340)
        nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    mat.use_backface_culling = not double_sided
    return mat


def add_branch_tube(bm, uv_layer, col_layer, pts, radii, uv_rect, segs=7, vcol_base=(0.86, 0.82, 0.78, 1.0)):
    """Build a smooth organically tapered branch tube along 3D polyline pts with continuous cylindrical bark UV."""
    u0, u1, v0, v1 = uv_rect
    du = u1 - u0
    dv = v1 - v0
    rings = []
    cum_len = [0.0]
    for i in range(1, len(pts)):
        cum_len.append(cum_len[-1] + (pts[i] - pts[i - 1]).length)
    total_l = max(1e-4, cum_len[-1])

    prev_x = None
    for i, p in enumerate(pts):
        if i == 0:
            tang = (pts[1] - pts[0]).normalized()
        elif i == len(pts) - 1:
            tang = (pts[-1] - pts[-2]).normalized()
        else:
            tang = (pts[i + 1] - pts[i - 1]).normalized()
        if prev_x is None:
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

        r = radii[i]
        ring = []
        for s in range(segs):
            a = 2.0 * math.pi * s / segs
            # Subtle organic bark fluting near base
            flute = 1.0 + (0.10 * math.sin(a * 4.0 + i * 0.4) if i == 0 else 0.0)
            pos = p + (x_ax * math.cos(a) + y_ax * math.sin(a)) * (r * flute)
            ring.append(bm.verts.new(pos))
        rings.append(ring)

    faces = []
    for k in range(len(rings) - 1):
        r0, r1 = rings[k], rings[k + 1]
        t0 = cum_len[k] / total_l
        t1 = cum_len[k + 1] / total_l
        # Slightly darker near root collar & underside
        sh0 = 0.72 + 0.28 * min(1.0, t0 * 2.5)
        sh1 = 0.72 + 0.28 * min(1.0, t1 * 2.5)
        for s in range(segs):
            ns = (s + 1) % segs
            f = bm.faces.new((r0[s], r0[ns], r1[ns], r1[s]))
            f.smooth = True
            su0 = s / segs
            su1 = (s + 1) / segs
            f.loops[0][uv_layer].uv = (u0 + su0 * du, v0 + t0 * dv)
            f.loops[1][uv_layer].uv = (u0 + su1 * du, v0 + t0 * dv)
            f.loops[2][uv_layer].uv = (u0 + su1 * du, v0 + t1 * dv)
            f.loops[3][uv_layer].uv = (u0 + su0 * du, v0 + t1 * dv)
            for li, sh in enumerate((sh0, sh0, sh1, sh1)):
                f.loops[li][col_layer] = (
                    vcol_base[0] * sh,
                    vcol_base[1] * sh,
                    vcol_base[2] * sh,
                    1.0,
                )
            faces.append(f)
    return faces


# ---------------------------------------------------------------------------
# 3. Part 2 & Part 3: Ground PBR Textures + Sculpted Terrain & Verge
# ---------------------------------------------------------------------------

def build_ground_pbr_textures():
    """
    Build dedicated 512x512 seamless tileable PBR maps (2.0m x 2.0m physical scale)
    combining Poly Haven gravel_floor_02 (44%, crisp pebbles/grit), forest_ground_05
    (34%, compact forest soil), and forest_leaves_02 (22%, fine forest litter flecks).
    Micro-contrast is boosted around mean luminance while lifting baked directional pits
    so close-up verge detail reads crisply beside the lantern without false night shadows.
    """
    S = 512
    fg_d = load_polyhaven_array("forest_ground_05_Diffuse", S, S)
    fg_n = load_polyhaven_array("forest_ground_05_nor_gl", S, S)
    fg_r = load_polyhaven_array("forest_ground_05_Rough", S, S)
    gr_d = load_polyhaven_array("gravel_floor_02_Diffuse", S, S)
    gr_n = load_polyhaven_array("gravel_floor_02_nor_gl", S, S)
    gr_r = load_polyhaven_array("gravel_floor_02_Rough", S, S)
    fl_d = load_polyhaven_array("forest_leaves_02_Diffuse", S, S)
    fl_n = load_polyhaven_array("forest_leaves_02_nor_gl", S, S)
    fl_r = load_polyhaven_array("forest_leaves_02_Rough", S, S)

    # Blend soil + fine gravel pebbles + scattered forest leaf flecks
    base_d = gr_d[..., :3] * 0.44 + fg_d[..., :3] * 0.34 + fl_d[..., :3] * 0.22
    lum = base_d[..., 0] * 0.299 + base_d[..., 1] * 0.587 + base_d[..., 2] * 0.114
    mean_lum = float(np.mean(lum))
    mean_rgb = np.mean(base_d, axis=(0, 1), keepdims=True)
    # Neutralize deep directional shadows first, then boost crisp micro-grit contrast (target std ~0.09)
    lift = np.clip((mean_lum * 0.52 - lum) * 0.38, 0.0, 0.10)
    de_shadow = base_d + lift[..., None]
    boosted = mean_rgb * 1.12 + (de_shadow - mean_rgb) * 2.35
    diff = np.ones((S, S, 4), dtype=np.float32)
    diff[..., :3] = np.clip(boosted, 0.09, 0.90)

    # Crisp pebble + soil + leaf normal map so angled morning sun & night lantern catch grain
    nor = np.ones((S, S, 4), dtype=np.float32)
    nor[..., :3] = gr_n[..., :3] * 0.44 + fg_n[..., :3] * 0.34 + fl_n[..., :3] * 0.22
    nor = scale_normal(nor, 1.45)

    # Roughness: dry forest soil matte (0.86..0.97), small verge pebbles & dry leaves slightly crisper (0.72)
    rough = np.ones((S, S, 4), dtype=np.float32)
    raw_r = gr_r[..., 0] * 0.44 + fg_r[..., 0] * 0.34 + fl_r[..., 0] * 0.22
    r_val = np.clip(0.72 + raw_r * 0.25, 0.72, 0.97)
    rough[..., 0] = r_val
    rough[..., 1] = r_val
    rough[..., 2] = r_val

    # Keep Diffuse at crisp 512x512; downsample Nor (384) and scalar Rough (256) to stay comfortably under 5 MB mobile cap
    S_N = 384
    S_R = 256
    nor_s = nor[::1, ::1]
    ys_n = np.linspace(0, S - 1, S_N).astype(np.int32)
    xs_n = np.linspace(0, S - 1, S_N).astype(np.int32)
    nor_384 = nor_s[ys_n[:, None], xs_n[None, :]]
    ys_r = np.linspace(0, S - 1, S_R).astype(np.int32)
    xs_r = np.linspace(0, S - 1, S_R).astype(np.int32)
    rough_256 = rough[ys_r[:, None], xs_r[None, :]]

    img_d = save_array_as_image(diff, "ShrineGround_Diff", os.path.join(ATLAS_DIR, "shrine_ground_diff.jpg"), "JPEG", 84, "sRGB")
    img_n = save_array_as_image(nor_384, "ShrineGround_Nor", os.path.join(ATLAS_DIR, "shrine_ground_nor.jpg"), "JPEG", 80, "Non-Color")
    img_r = save_array_as_image(rough_256, "ShrineGround_Rough", os.path.join(ATLAS_DIR, "shrine_ground_rough.jpg"), "JPEG", 76, "Non-Color")
    return img_d, img_n, img_r


def build_rock_pbr_textures():
    """Dedicated 320x320 Poly Haven mossy_rock PBR maps for sculpted roadside boulders."""
    S = 320
    mr_d = load_polyhaven_array("mossy_rock_Diffuse", S, S)
    mr_n = load_polyhaven_array("mossy_rock_nor_gl", S, S)
    mr_r = load_polyhaven_array("mossy_rock_Rough", 256, 256)

    diff = np.ones((S, S, 4), dtype=np.float32)
    # Slightly weathered cool shrine granite + muted dark moss
    diff[..., 0] = np.clip(mr_d[..., 0] * 0.92, 0.05, 0.85)
    diff[..., 1] = np.clip(mr_d[..., 1] * 0.95, 0.05, 0.85)
    diff[..., 2] = np.clip(mr_d[..., 2] * 0.90, 0.05, 0.85)

    nor = scale_normal(mr_n, 0.95)
    rough = np.ones((256, 256, 4), dtype=np.float32)
    rv = np.clip(0.74 + mr_r[..., 0] * 0.24, 0.74, 0.97)
    rough[..., :3] = rv[..., None]

    img_d = save_array_as_image(diff, "ShrineRock_Diff", os.path.join(ATLAS_DIR, "shrine_rock_diff.jpg"), "JPEG", 80, "sRGB")
    img_n = save_array_as_image(nor, "ShrineRock_Nor", os.path.join(ATLAS_DIR, "shrine_rock_nor.jpg"), "JPEG", 78, "Non-Color")
    img_r = save_array_as_image(rough, "ShrineRock_Rough", os.path.join(ATLAS_DIR, "shrine_rock_rough.jpg"), "JPEG", 74, "Non-Color")
    return img_d, img_n, img_r


def eval_ground_biome_vcol(x, y, z, rock_centers, tree_centers):
    """
    Ecological vertex color tinting (Part 3) — every patch has a physical reason:
      - Path verge shoulder: compacted cool-warm gravel & soil with sparse broken moss near lanterns/fences
      - Around tree roots & boulders: bare dark forest earth exposed
      - Shaded moist slope hollows: muted deep shrine moss (never bright neon green!)
      - Canopy drip zones: warm earthy leaf litter
    """
    ax = abs(x)
    side = 1.0 if x >= 0.0 else -1.0
    verge_end = 3.60 + eval_verge_width(side, y)

    # Macro organic field (2 wavelengths -> distinct broad patches visible from across the walkway)
    macro_a = 0.5 + 0.5 * math.sin(x * 0.19 + y * 0.11 + side * 0.7) * math.cos(y * 0.075 - x * 0.14)
    macro_b = 0.5 + 0.5 * math.sin(y * 0.17 - x * 0.23 + 1.4)

    # 1. Base natural forest soil (warm neutral earthy brown — preserves gravel+soil detail)
    col = Vector((0.72, 0.66, 0.58))

    # 2. Compacted stony-gravel verge along path edge (|x| = 3.55 .. verge_end + 0.25)
    t_shoulder = 1.0 - smoothstep(verge_end - 0.30, verge_end + 0.70, ax)
    gravel_col = Vector((0.88, 0.86, 0.80))  # dusty warm-grey gravel & compressed verge shoulder
    col = col.lerp(gravel_col, t_shoulder * 0.78)

    # Broken intermittent damp moss streaks right along stone curb / lantern shadow zone
    curb_band = (1.0 - smoothstep(0.0, 0.62, abs(ax - 3.84)))
    moss_streak = smoothstep(0.46, 0.76, 0.5 + 0.5 * math.sin(y * 0.55 + side * 2.1) * math.cos(y * 0.27))
    damp_moss = Vector((0.33, 0.51, 0.24))  # realistic dark shrine moss (never bright lime!)
    col = col.lerp(damp_moss, curb_band * moss_streak * 0.72)

    # 3. Slope mossy patches (stronger in moist lower-mid shaded slopes, leaving bare brown soil patches!)
    slope_t = smoothstep(verge_end - 0.15, verge_end + 2.8, ax)
    moss_cover = smoothstep(0.32, 0.74, macro_a * 0.74 + (1.0 - macro_b) * 0.26)
    slope_moss = Vector((0.35, 0.54, 0.25))
    col = col.lerp(slope_moss, slope_t * moss_cover * 0.84)

    # 4. Warm russet fallen leaf litter pockets on mid-slope under canopy
    leaf_cover = smoothstep(0.50, 0.82, macro_b) * (1.0 - moss_cover * 0.60)
    leaf_litter = Vector((0.76, 0.56, 0.36))
    col = col.lerp(leaf_litter, slope_t * leaf_cover * 0.62)

    # 5. Bare dark forest earth & root-zone shadow around tree trunks and boulders
    for (tx, ty, tr) in tree_centers:
        d2 = (x - tx) ** 2 + (y - ty) ** 2
        if d2 < (tr * 2.4) ** 2:
            d = math.sqrt(d2)
            root_w = 1.0 - smoothstep(tr * 0.45, tr * 2.3, d)
            bare_earth = Vector((0.46, 0.37, 0.28))
            col = col.lerp(bare_earth, root_w * 0.76)

    for (rx, ry, rr) in rock_centers:
        d2 = (x - rx) ** 2 + (y - ry) ** 2
        if d2 < (rr * 2.1) ** 2:
            d = math.sqrt(d2)
            rock_w = 1.0 - smoothstep(rr * 0.5, rr * 2.0, d)
            rock_bed = Vector((0.36, 0.46, 0.28))  # dark damp soil+moss right around stone base
            col = col.lerp(rock_bed, rock_w * 0.68)

    # 6. Gentle atmospheric darkening on far upper hillside so it stays calm behind Torii & at night
    far_t = smoothstep(14.0, 38.0, ax)
    col *= (1.0 - 0.28 * far_t)

    # Subtle darkening right under stone walkway edge (crevice AO)
    if ax < 3.72:
        col *= 0.68

    return (
        max(0.08, min(0.95, col.x)),
        max(0.08, min(0.95, col.y)),
        max(0.08, min(0.95, col.z)),
        1.0,
    )


def build_shrine_terrain(ground_mat, rock_centers, tree_centers):
    """
    Build continuous, arc-length UV terrain mesh (Parts 2 & 3) in collection 04_Shrine_Terrain.
    1.0 UV unit = 2.0 real-world meters on BOTH flat verge and steep slopes -> zero stretching!
    """
    col = get_or_create_collection("04_Shrine_Terrain")
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")

    # Fine Y spacing in pilot & active corridor, smoothly coarser at far end
    y_samples = []
    yv = -18.0
    while yv < 26.0:
        y_samples.append(round(yv, 2))
        yv += 2.0
    while yv < 124.0:
        y_samples.append(round(yv, 2))
        yv += 4.0
    while yv <= 166.0:
        y_samples.append(round(yv, 2))
        yv += 6.0

    # Cross-section X samples from tucked walkway edge out to distant mountain ridge
    x_cols = [3.45, 3.64, 3.92, 4.38, 4.95, 5.75, 6.85, 8.40, 10.6, 13.5, 17.2, 22.0, 28.5, 36.5, 46.0]
    TILE_METERS = 2.0  # matches Poly Haven forest_ground_05 physical 2.0m x 2.0m scale!

    for side in (-1.0, 1.0):
        grid = []
        arc_u_grid = []
        for y in y_samples:
            row = []
            u_row = []
            prev_p = None
            arc_s = 0.0
            for xc in x_cols:
                px = side * xc
                pz = eval_terrain_z(px, y)
                p = Vector((px, y, pz))
                if prev_p is not None:
                    # True 3D arc length across slope eliminates UV stretching on steep banks!
                    arc_s += math.hypot(abs(px) - abs(prev_p.x), pz - prev_p.z)
                prev_p = p
                row.append(bm.verts.new(p))
                u_row.append((side * arc_s) / TILE_METERS)
            grid.append(row)
            arc_u_grid.append(u_row)

        for yi in range(len(y_samples) - 1):
            for xi in range(len(x_cols) - 1):
                v00 = grid[yi][xi]
                v10 = grid[yi][xi + 1]
                v11 = grid[yi + 1][xi + 1]
                v01 = grid[yi + 1][xi]
                u00 = (arc_u_grid[yi][xi], y_samples[yi] / TILE_METERS)
                u10 = (arc_u_grid[yi][xi + 1], y_samples[yi] / TILE_METERS)
                u11 = (arc_u_grid[yi + 1][xi + 1], y_samples[yi + 1] / TILE_METERS)
                u01 = (arc_u_grid[yi + 1][xi], y_samples[yi + 1] / TILE_METERS)

                # Consistent CCW upward winding on both left and right sides
                if side > 0:
                    verts = (v00, v10, v11, v01)
                    uvs = (u00, u10, u11, u01)
                else:
                    verts = (v00, v01, v11, v10)
                    uvs = (u00, u01, u11, u10)

                f = bm.faces.new(verts)
                f.smooth = True
                for li, loop in enumerate(f.loops):
                    loop[uv].uv = uvs[li]
                    co = loop.vert.co
                    loop[vcol] = eval_ground_biome_vcol(co.x, co.y, co.z, rock_centers, tree_centers)

    # Center rising ground closing the corridor behind stone path end (y = 122..166, x in [-3.65, +3.65])
    end_xs = [-3.64, -2.4, -1.2, 0.0, 1.2, 2.4, 3.64]
    end_ys = [122.0, 128.0, 134.0, 140.0, 148.0, 156.0, 166.0]
    e_grid = []
    for y in end_ys:
        row = []
        for x in end_xs:
            row.append(bm.verts.new(Vector((x, y, eval_terrain_z(x, y)))))
        e_grid.append(row)
    for yi in range(len(end_ys) - 1):
        for xi in range(len(end_xs) - 1):
            verts = (e_grid[yi][xi], e_grid[yi][xi + 1], e_grid[yi + 1][xi + 1], e_grid[yi + 1][xi])
            f = bm.faces.new(verts)
            f.smooth = True
            for loop in f.loops:
                co = loop.vert.co
                loop[uv].uv = (co.x / TILE_METERS, co.y / TILE_METERS)
                loop[vcol] = (0.48, 0.50, 0.36, 1.0)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.normal_update()
        if f.normal.z < 0:
            f.normal_flip()

    mesh = bpy.data.meshes.new("ShrineTerrain_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("ShrineTerrain_Hero", mesh)
    obj.data.materials.append(ground_mat)
    col.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# 4. Part 4 & Part 6: Botanical Woodland Foliage Atlas + 3 Distinct Tree Species
#    + Low Azalea/Fern Undergrowth + Corridor Endpoint Forest
# ---------------------------------------------------------------------------

def _paint_leaf_oval(buf, cx, cy, rx, ry, angle, rgb, edge_dark=0.14):
    """Paint a crisp botanical leaf with subtle midrib and shaded edges into RGBA numpy buffer."""
    h, w, _ = buf.shape
    rad = int(math.ceil(max(rx, ry) + 2))
    x0 = max(0, int(cx - rad))
    x1 = min(w, int(cx + rad + 1))
    y0 = max(0, int(cy - rad))
    y1 = min(h, int(cy + rad + 1))
    if x1 <= x0 or y1 <= y0:
        return
    yy, xx = np.mgrid[y0:y1, x0:x1]
    dx = xx - cx
    dy = yy - cy
    ca, sa = math.cos(-angle), math.sin(-angle)
    lx = (dx * ca - dy * sa) / max(1e-3, rx)
    ly = (dx * sa + dy * ca) / max(1e-3, ry)
    # Pointed ovate botanical leaf silhouette (tapering slightly at tip)
    taper = np.clip(1.0 - 0.32 * np.maximum(0.0, lx), 0.25, 1.25)
    d2 = lx * lx + (ly / taper) ** 2
    mask = d2 <= 1.0
    if not np.any(mask):
        return
    # Soft midrib highlight + edge shading
    midrib = np.exp(-((ly / 0.14) ** 2)) * 0.08
    shade = 1.0 - edge_dark * np.sqrt(np.clip(d2, 0.0, 1.0)) + midrib
    alpha = np.clip((1.0 - np.sqrt(np.clip(d2, 0.0, 1.0))) * 5.0, 0.0, 1.0)
    sub = buf[y0:y1, x0:x1]
    a_m = np.where(mask, alpha, 0.0)
    for c in range(3):
        sub[..., c] = sub[..., c] * (1.0 - a_m) + np.clip(rgb[c] * shade, 0.0, 1.0) * a_m
    sub[..., 3] = np.maximum(sub[..., 3], a_m)


def _paint_twig_line(buf, p0, p1, thick, rgb):
    h, w, _ = buf.shape
    steps = max(4, int(math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * 1.6))
    for i in range(steps + 1):
        t = i / steps
        x = p0[0] + (p1[0] - p0[0]) * t
        y = p0[1] + (p1[1] - p0[1]) * t
        r = thick * (1.0 - 0.45 * t)
        x0, x1 = max(0, int(x - r - 1)), min(w, int(x + r + 2))
        y0, y1 = max(0, int(y - r - 1)), min(h, int(y + r + 2))
        if x1 <= x0 or y1 <= y0:
            continue
        yy, xx = np.mgrid[y0:y1, x0:x1]
        d = np.hypot(xx - x, yy - y)
        a = np.clip((r + 0.5 - d), 0.0, 1.0)
        sub = buf[y0:y1, x0:x1]
        for c in range(3):
            sub[..., c] = sub[..., c] * (1.0 - a) + rgb[c] * a
        sub[..., 3] = np.maximum(sub[..., 3], a)


def build_woodland_atlas():
    """
    Build 768x768 RGBA PBR Atlas for Woodland Trees & Low Shrubs/Ferns:
      - Top strip   v=[0.64..1.00]: Poly Haven japanese_cedar_bark_Diffuse
      - Bottom-left (2x2 tiles) u=[0.00..0.50], v=[0.00..0.62]: Broadleaf Japanese oak/zelkova leafy branchlets
      - Bottom-right top tile   u=[0.50..1.00], v=[0.31..0.62]: Japanese cedar/hinoki feathery evergreen bough sprays
      - Bottom-right bot tile   u=[0.50..1.00], v=[0.00..0.31]: Low shrine azalea/fern evergreen sprigs
    """
    S = 768
    bark_h = int(S * 0.36)  # top 276px (v = 0.64..1.00)
    fol_h = S - bark_h      # bottom 492px (v = 0.00..0.64)

    diff = np.zeros((S, S, 4), dtype=np.float32)

    # Top strip: real Poly Haven japanese_cedar_bark
    cedar_d = load_polyhaven_array("japanese_cedar_bark_Diffuse", S, bark_h)
    cedar_r = load_polyhaven_array("japanese_cedar_bark_Rough", S, bark_h)
    diff[fol_h:, :, :3] = np.clip(cedar_d[..., :3] * 1.05, 0.0, 1.0)
    diff[fol_h:, :, 3] = 1.0

    rng = random.Random(202612)
    fol = np.zeros((fol_h, S, 4), dtype=np.float32)

    # 1. Broadleaf leafy branchlets (4 tiles in left half: u=0..384, v=0..492)
    tw = S // 4       # 192px wide
    th = fol_h // 2   # 246px tall
    for ti in range(2):
        for tj in range(2):
            ox, oy = ti * tw, tj * th
            cx, cy = ox + tw * 0.5, oy + th * 0.5
            # Dark woody branchlet spine + 3 side twigs
            _paint_twig_line(fol, (cx, oy + 14), (cx + rng.uniform(-12, 12), oy + th - 22), 3.2, (0.18, 0.14, 0.10))
            for b in range(5):
                bt = 0.18 + b * 0.16
                bx0 = cx + rng.uniform(-6, 6)
                by0 = oy + 18 + bt * (th - 42)
                side_b = 1 if (b + ti) % 2 == 0 else -1
                bx1 = bx0 + side_b * rng.uniform(36, 74)
                by1 = by0 + rng.uniform(12, 40)
                _paint_twig_line(fol, (bx0, by0), (bx1, by1), 2.1, (0.19, 0.15, 0.11))
                # Leaf clusters along side twig with breathing gaps
                for k in range(11):
                    lt = rng.uniform(0.12, 1.05)
                    lx = bx0 + (bx1 - bx0) * lt + rng.uniform(-16, 16)
                    ly = by0 + (by1 - by0) * lt + rng.uniform(-14, 14)
                    # Keep safely inside tile margin
                    lx = max(ox + 16, min(ox + tw - 16, lx))
                    ly = max(oy + 16, min(oy + th - 16, ly))
                    # Natural Japanese woodland greens (deep olive to sunlit spring-olive, never neon!)
                    sun = rng.uniform(0.0, 1.0)
                    rgb = (
                        0.15 + 0.16 * sun + rng.uniform(-0.02, 0.02),
                        0.26 + 0.20 * sun + rng.uniform(-0.02, 0.02),
                        0.10 + 0.07 * sun + rng.uniform(-0.01, 0.01),
                    )
                    ang = math.atan2(by1 - by0, bx1 - bx0) + rng.uniform(-0.9, 0.9)
                    _paint_leaf_oval(fol, lx, ly, rng.uniform(11, 18), rng.uniform(5.5, 9.0), ang, rgb, edge_dark=0.18)

    # 2. Japanese Cedar / Hinoki feathery evergreen needle sprays (top-right: u=384..768, v=246..492)
    ox, oy = S // 2, th
    cw, ch = S // 2, fol_h - th
    # Draw 2 rich feathery cypress sprays side by side inside the right-top tile
    for sp in range(2):
        scx = ox + (0.26 + sp * 0.48) * cw
        _paint_twig_line(fol, (scx, oy + 14), (scx + rng.uniform(-10, 10), oy + ch - 18), 3.4, (0.17, 0.12, 0.09))
        for tier in range(8):
            ty = oy + 24 + tier * ((ch - 48) / 7.0)
            span = (1.0 - 0.55 * (tier / 7.0)) * (cw * 0.24)
            for sgn in (-1, 1):
                ex = scx + sgn * span * rng.uniform(0.8, 1.15)
                ey = ty + rng.uniform(8, 22)
                _paint_twig_line(fol, (scx, ty), (ex, ey), 1.8, (0.16, 0.12, 0.08))
                for n in range(10):
                    nt_t = rng.uniform(0.12, 1.05)
                    nx = scx + (ex - scx) * nt_t + rng.uniform(-9, 9)
                    ny = ty + (ey - ty) * nt_t + rng.uniform(-8, 8)
                    nx = max(ox + 12, min(ox + cw - 12, nx))
                    ny = max(oy + 12, min(oy + ch - 12, ny))
                    sun = rng.uniform(0.0, 1.0)
                    rgb = (
                        0.11 + 0.10 * sun,
                        0.22 + 0.14 * sun,
                        0.11 + 0.06 * sun,
                    )
                    ang = math.atan2(ey - ty, ex - scx) + rng.uniform(-0.55, 0.55)
                    _paint_leaf_oval(fol, nx, ny, rng.uniform(10, 16), rng.uniform(3.2, 5.2), ang, rgb, edge_dark=0.22)

    # 3. Low Shrine Azalea & Fern evergreen sprigs (bottom-right: u=384..768, v=0..246)
    ox, oy = S // 2, 0
    # Left sub-half: Japanese woodland fern fronds; Right sub-half: glossy dark azalea shrub branchlets
    # Fern fronds
    for f_i in range(3):
        fx0 = ox + 42 + f_i * 52
        fy0 = oy + 12
        fx1 = fx0 + rng.uniform(-22, 22)
        fy1 = oy + th - 20
        _paint_twig_line(fol, (fx0, fy0), (fx1, fy1), 2.0, (0.16, 0.22, 0.10))
        for p in range(12):
            pt = 0.12 + p * 0.072
            px = fx0 + (fx1 - fx0) * pt
            py = fy0 + (fy1 - fy0) * pt
            plen = (1.0 - abs(pt - 0.42) * 1.15) * 26.0
            for sgn in (-1, 1):
                sun = rng.uniform(0.1, 0.9)
                rgb = (0.14 + 0.12 * sun, 0.28 + 0.15 * sun, 0.10 + 0.05 * sun)
                _paint_leaf_oval(
                    fol,
                    px + sgn * plen * 0.5,
                    py + 4,
                    max(6.0, plen * 0.58),
                    4.2,
                    0.25 * sgn,
                    rgb,
                    edge_dark=0.16,
                )
    # Azalea shrub branchlet
    acx = ox + cw * 0.74
    _paint_twig_line(fol, (acx, oy + 14), (acx, oy + th - 26), 2.8, (0.19, 0.15, 0.11))
    for k in range(55):
        ang_r = rng.uniform(0, 6.28)
        rad_r = rng.uniform(12, 82)
        lx = max(ox + cw * 0.50 + 12, min(ox + cw - 14, acx + math.cos(ang_r) * rad_r))
        ly = max(oy + 14, min(oy + th - 14, oy + th * 0.52 + math.sin(ang_r) * rad_r * 1.05))
        sun = rng.uniform(0.0, 1.0)
        rgb = (0.13 + 0.14 * sun, 0.25 + 0.17 * sun, 0.09 + 0.06 * sun)
        _paint_leaf_oval(fol, lx, ly, rng.uniform(9, 14), rng.uniform(4.8, 7.2), rng.uniform(0, 6.28), rgb, edge_dark=0.18)

    # Dilate RGB outward 22px into alpha=0 so mipmaps never bleed white or black edges!
    fol = dilate_alpha_rgb(fol, iters=22, fallback_rgb=(0.16, 0.26, 0.11))
    diff[:fol_h, :, :] = fol

    # Matching 384x384 Roughness map (bark rough 0.88..0.96, leaves soft satin-matte 0.68)
    RS = 384
    rbh = int(round(RS * (bark_h / S)))
    cr384 = load_polyhaven_array("japanese_cedar_bark_Rough", RS, rbh)
    rough = np.full((RS, RS, 4), 0.70, dtype=np.float32)
    rough[..., 3] = 1.0
    rv = np.clip(0.80 + cr384[..., 0] * 0.18, 0.80, 0.97)
    rough[RS - rbh:, :, :3] = rv[..., None]

    img_d = save_array_as_image(diff, "WoodlandAtlas_Diff", os.path.join(ATLAS_DIR, "woodland_atlas_diff.png"), "PNG", 90, "sRGB")
    img_r = save_array_as_image(rough, "WoodlandAtlas_Rough", os.path.join(ATLAS_DIR, "woodland_atlas_rough.jpg"), "JPEG", 78, "Non-Color")
    return img_d, img_r


def add_cupped_foliage_cluster(bm, uv_layer, col_layer, center, out_dir, width, height, uv_rect, roll, rgba, dome=0.22):
    """
    Add a gently 3D-cupped 2-quad folded botanical foliage sprig (4 tris, NOT a flat X-cross!)
    so canopy pads hold real 3D volume from front, side, and moving camera at half the triangle cost!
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
    lift = dome * width * 0.35

    # 3 columns x 2 rows = 2 softly folded quads curving naturally around the branch tip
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


def _apply_crown_normal_transfer(mesh, crown_center, v_cutoff=0.63):
    """Transfer soft spherical-upward normals to foliage cards so daylight wraps smoothly without card seams."""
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
                d.z += 1.8
                if d.length > 1e-4:
                    d.normalize()
                    loop_normals.append((orig_n * 0.25 + d * 0.75).normalized())
                else:
                    loop_normals.append(orig_n)
            else:
                loop_normals.append(orig_n)
    mesh.normals_split_custom_set(loop_normals)


def build_woodland_tree_prototype(name, woodland_mat, species, seed, is_far=False):
    """
    Build one of 3 distinct botanical woodland tree prototypes (Section 6 upgrade):
      - Smooth Catmull-Rom curved trunks + parent-tangent-swept flared forks (zero pipe stabbing)
      - Near broadleaf trees ('leaning', 'wide_oak'): real 3D petioles + 3D midrib-folded ovate
        leaves on staggered foreground/perimeter twigs + volumetric Blender-baked branchlet cards
        for shaded inner canopy depth and airy sky gaps
      - Near 'tall_cedar': exposed dark vertical bark + smoothly flared drooping/upturned tiered
        boughs + 3D angled cedar frond clusters + baked feathery evergreen sprays
      - Far LOD variants: smooth flared trunks/boughs + volumetric baked branchlet cards
    """
    col = get_or_create_collection("05_Woodland_Trees", clear=False)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")
    rng = random.Random(seed)

    UV_BARK = WOODLAND_UV["bark"]
    UV_LEAF = WOODLAND_UV["leaf"]
    UV_CEDAR = WOODLAND_UV["cedar"]
    BROAD_TILES = WOODLAND_UV["baked_broad"]
    CEDAR_TILES = WOODLAND_UV["baked_cedar"]

    leaf_anchors = []  # (pos, dir, scale, tile_list, shade_bias)
    trunk_segs = 6 if is_far else 8
    bough_segs = 4 if is_far else 6
    bark_col = (0.84, 0.80, 0.74, 1.0)

    def _node_at(nodes, frac):
        sf = max(0.0, min(1.0, frac)) * (len(nodes) - 1)
        si = min(len(nodes) - 2, int(sf))
        lf = sf - si
        p = nodes[si][0].lerp(nodes[si + 1][0], lf)
        t = nodes[si][1].lerp(nodes[si + 1][1], lf).normalized()
        r = nodes[si][4] * (1.0 - lf) + nodes[si + 1][4] * lf
        return p, t, r

    if species == "leaning":
        trunk_pts = [
            Vector((0.0, 0.0, -0.35)),
            Vector((0.12, -0.05, 0.95)),
            Vector((0.45, 0.08, 2.35)),
            Vector((0.92, 0.22, 3.85)),
            Vector((1.35, 0.14, 5.25)),
            Vector((1.62, 0.04, 6.40)),
        ]
        trunk_rads = [0.36, 0.24, 0.19, 0.15, 0.10, 0.045]
        _, t_nodes = add_organic_branch_tube(
            bm, uv, vcol, trunk_pts, trunk_rads, UV_BARK,
            segs=trunk_segs, vcol_base=bark_col, root_flute=(not is_far), subdiv=2, cap_tip=True,
        )
        if not is_far:
            for r_i in range(3):
                ang = r_i * 2.1 + 0.4
                rp0 = Vector((0.0, 0.0, 0.42))
                rp1 = Vector((math.cos(ang) * 0.64, math.sin(ang) * 0.64, -0.35))
                add_organic_branch_tube(
                    bm, uv, vcol, [rp0, rp1], [0.13, 0.05], UV_BARK,
                    segs=5, vcol_base=(0.74, 0.70, 0.64, 1.0),
                    parent_tangent=Vector((0, 0, -1)), parent_radius=0.30, subdiv=1, cap_tip=True,
                )

        boughs = [
            (0.42, Vector(( 2.45,  0.95, 1.55)), 0.13, 0.028, 1.05, True),
            (0.44, Vector((-1.35, -1.25, 1.65)), 0.11, 0.026, 0.92, True),
            (0.60, Vector(( 2.20, -1.35, 1.45)), 0.11, 0.024, 1.00, True),
            (0.62, Vector((-0.85,  1.85, 1.75)), 0.10, 0.024, 0.92, False),
            (0.78, Vector(( 1.85,  0.45, 1.65)), 0.09, 0.020, 0.96, True),
            (0.80, Vector((-1.20, -0.45, 1.80)), 0.08, 0.018, 0.86, False),
            (0.95, Vector(( 0.85,  0.25, 1.35)), 0.055, 0.016, 0.88, False),
        ]
        crown_center = Vector((1.2, 0.1, 5.8))
        for bi, (tf, off, r0, r1, sc, use_3d_leaves) in enumerate(boughs):
            if is_far and bi in (1, 5):
                continue
            p0, ptang, prad = _node_at(t_nodes, tf)
            p2 = p0 + off
            p1 = p0.lerp(p2, 0.48) + Vector((0, 0, 0.36))
            _, b_nodes = add_organic_branch_tube(
                bm, uv, vcol, [p0, p1, p2], [r0, r0 * 0.62, r1], UV_BARK,
                segs=bough_segs, vcol_base=bark_col,
                parent_tangent=ptang, parent_radius=prad, subdiv=2, cap_tip=True,
            )
            if not is_far and use_3d_leaves:
                # Real 3D hero green branchlet forking off primary limb with 3D petioles + midrib-folded leaves!
                sp0, sptang, sprad = _node_at(b_nodes, 0.58)
                s_dir = (off.normalized() + Vector((rng.uniform(-0.35, 0.35), rng.uniform(-0.35, 0.35), rng.uniform(0.10, 0.35)))).normalized()
                build_hero_green_branch_into_bmesh(
                    bm, uv, vcol,
                    origin=sp0, branch_dir=s_dir, branch_len=rng.uniform(1.35, 1.75),
                    r0=max(0.022, sprad * 0.62), parent_tangent=sptang, parent_radius=sprad,
                    uv_bark=UV_BARK, uv_leaf=UV_LEAF, rng=rng,
                    leaf_scale=1.22, n_subtwigs=4, leaves_per_twig=7, sun_bias=0.90,
                )
            else:
                n_sub = 1 if is_far else 2
                for s_i in range(n_sub):
                    sp0, sptang, sprad = _node_at(b_nodes, 0.50 if s_i == 0 else 0.78)
                    s_dir = (off.normalized() + Vector((rng.uniform(-0.65, 0.65), rng.uniform(-0.65, 0.65), rng.uniform(0.15, 0.50)))).normalized()
                    sp1 = sp0 + s_dir * rng.uniform(1.00, 1.55)
                    add_organic_branch_tube(
                        bm, uv, vcol, [sp0, sp1], [max(0.018, sprad * 0.55), 0.012], UV_BARK,
                        segs=4, vcol_base=bark_col, parent_tangent=sptang, parent_radius=sprad, subdiv=1, cap_tip=True,
                    )
                    leaf_anchors.append((sp1, s_dir, 1.20 * sc, BROAD_TILES, 0.05))
            leaf_anchors.append((p2, off.normalized(), 1.32 * sc, BROAD_TILES, 0.08))
            leaf_anchors.append((p1.lerp(p2, 0.52), off.normalized(), 1.05 * sc, BROAD_TILES, -0.10))

    elif species == "tall_cedar":
        trunk_pts = [
            Vector((0.0, 0.0, -0.35)),
            Vector((0.04, 0.02, 2.0)),
            Vector((-0.05, 0.06, 4.4)),
            Vector((0.06, -0.04, 6.8)),
            Vector((-0.03, 0.02, 9.2)),
            Vector((0.0, 0.0, 11.4)),
        ]
        trunk_rads = [0.32, 0.23, 0.18, 0.13, 0.08, 0.025]
        _, t_nodes = add_organic_branch_tube(
            bm, uv, vcol, trunk_pts, trunk_rads, UV_BARK,
            segs=trunk_segs, vcol_base=bark_col, root_flute=(not is_far), subdiv=2, cap_tip=True,
        )
        crown_center = Vector((0.0, 0.0, 7.6))

        tiers = [
            (0.36, 2.15, 4),
            (0.47, 2.05, 4),
            (0.59, 1.80, 4),
            (0.70, 1.45, 3),
            (0.82, 1.05, 3),
            (0.92, 0.65, 2),
        ]
        for ti_idx, (tf, span, n_arms) in enumerate(tiers):
            if is_far and ti_idx % 2 == 1 and ti_idx < 4:
                continue
            p0, ptang, prad = _node_at(t_nodes, tf)
            base_ang = ti_idx * 1.15 + rng.uniform(-0.2, 0.2)
            for a_i in range(n_arms):
                ang = base_ang + (2.0 * math.pi * a_i / n_arms) + rng.uniform(-0.25, 0.25)
                arm_len = span * rng.uniform(0.82, 1.18)
                p1 = p0 + Vector((math.cos(ang) * arm_len * 0.55, math.sin(ang) * arm_len * 0.55, -0.18))
                p2 = p0 + Vector((math.cos(ang) * arm_len, math.sin(ang) * arm_len, -0.08 + 0.14 * (ti_idx / 5.0)))
                _, b_nodes = add_organic_branch_tube(
                    bm, uv, vcol, [p0, p1, p2], [0.064, 0.038, 0.014], UV_BARK,
                    segs=4, vcol_base=bark_col, parent_tangent=ptang, parent_radius=prad, subdiv=2, cap_tip=True,
                )
                b_dir = (p2 - p0).normalized()
                # Real 3D angled feathery cedar fronds along near cedar boughs
                if not is_far and ti_idx <= 3:
                    for fi in range(3):
                        ft = 0.42 + fi * 0.28
                        fp, ftang, _ = _node_at(b_nodes, ft)
                        for sgn in (-1.0, 1.0):
                            side_d = ftang.cross(Vector((0, 0, 1))).normalized()
                            fdir = (ftang * 0.55 + side_d * (sgn * 0.78) + Vector((0, 0, 0.16))).normalized()
                            add_3d_petiole_and_leaf(
                                bm, uv, vcol, fp, fdir, Vector((0, 0, 1)),
                                petiole_len=0.03, blade_len=0.58 * (1.05 - 0.25 * tf),
                                blade_width=0.38 * (1.05 - 0.25 * tf),
                                uv_bark=UV_BARK, uv_leaf=UV_CEDAR,
                                vcol_leaf=(0.76 + 0.18 * tf, 0.84 + 0.14 * tf, 0.76 + 0.12 * tf, 1.0),
                                fold_deg=16.0, arch=0.14,
                            )
                leaf_anchors.append((p2, b_dir + Vector((0, 0, 0.25)), 1.08 + 0.20 * (1.0 - tf), CEDAR_TILES, 0.08 * tf))
                if not is_far:
                    leaf_anchors.append((p1.lerp(p2, 0.45), b_dir + Vector((0, 0, 0.15)), 0.94, CEDAR_TILES, -0.10))
        leaf_anchors.append((Vector((0, 0, 11.3)), Vector((0, 0, 1)), 0.88, CEDAR_TILES, 0.14))

    else:
        trunk_pts = [
            Vector((0.0, 0.0, -0.35)),
            Vector((-0.08, 0.04, 1.05)),
            Vector((-0.14, -0.06, 2.25)),
            Vector((0.05, 0.04, 3.55)),
            Vector((0.12, -0.05, 4.75)),
        ]
        trunk_rads = [0.44, 0.31, 0.25, 0.17, 0.075]
        _, t_nodes = add_organic_branch_tube(
            bm, uv, vcol, trunk_pts, trunk_rads, UV_BARK,
            segs=trunk_segs, vcol_base=bark_col, root_flute=(not is_far), subdiv=2, cap_tip=True,
        )
        crown_center = Vector((0.0, 0.0, 5.2))

        wide_limbs = [
            (0.48, Vector(( 3.35,  0.85, 1.25)), 0.15, 0.030, 1.15, True),
            (0.50, Vector((-3.15,  1.20, 1.45)), 0.14, 0.028, 1.12, True),
            (0.52, Vector(( 0.45, -3.20, 1.35)), 0.14, 0.028, 1.08, True),
            (0.72, Vector((-2.45, -2.15, 1.85)), 0.12, 0.024, 1.05, True),
            (0.74, Vector(( 2.50, -1.75, 1.95)), 0.12, 0.024, 1.05, False),
            (0.76, Vector((-0.65,  2.85, 2.05)), 0.11, 0.022, 1.02, False),
            (0.95, Vector(( 1.65,  1.25, 1.65)), 0.09, 0.020, 0.96, False),
            (0.96, Vector((-1.45, -0.75, 1.75)), 0.09, 0.020, 0.95, False),
        ]
        for bi, (tf, off, r0, r1, sc, use_3d_leaves) in enumerate(wide_limbs):
            if is_far and bi in (3, 5, 7):
                continue
            p0, ptang, prad = _node_at(t_nodes, tf)
            p2 = p0 + off
            p1 = p0.lerp(p2, 0.52) + Vector((0, 0, 0.34))
            _, b_nodes = add_organic_branch_tube(
                bm, uv, vcol, [p0, p1, p2], [r0, r0 * 0.65, r1], UV_BARK,
                segs=bough_segs, vcol_base=bark_col,
                parent_tangent=ptang, parent_radius=prad, subdiv=2, cap_tip=True,
            )
            if not is_far and use_3d_leaves:
                sp0, sptang, sprad = _node_at(b_nodes, 0.55)
                s_dir = (off.normalized() + Vector((rng.uniform(-0.30, 0.30), rng.uniform(-0.30, 0.30), rng.uniform(0.08, 0.32)))).normalized()
                build_hero_green_branch_into_bmesh(
                    bm, uv, vcol,
                    origin=sp0, branch_dir=s_dir, branch_len=rng.uniform(1.45, 1.85),
                    r0=max(0.024, sprad * 0.60), parent_tangent=sptang, parent_radius=sprad,
                    uv_bark=UV_BARK, uv_leaf=UV_LEAF, rng=rng,
                    leaf_scale=1.24, n_subtwigs=4, leaves_per_twig=7, sun_bias=0.88,
                )
            elif not is_far:
                for s_i in range(2):
                    sp0, sptang, sprad = _node_at(b_nodes, 0.50 if s_i == 0 else 0.78)
                    yaw = 0.65 if s_i == 0 else -0.65
                    rot_m = Euler((0.15, 0.0, yaw), 'XYZ').to_matrix()
                    s_dir = (rot_m @ off.normalized() + Vector((0, 0, 0.25))).normalized()
                    sp1 = sp0 + s_dir * rng.uniform(1.10, 1.65)
                    add_organic_branch_tube(
                        bm, uv, vcol, [sp0, sp1], [max(0.018, sprad * 0.52), 0.014], UV_BARK,
                        segs=4, vcol_base=bark_col, parent_tangent=sptang, parent_radius=sprad, subdiv=1, cap_tip=True,
                    )
                    leaf_anchors.append((sp1, s_dir, 1.28 * sc, BROAD_TILES, 0.06))
            leaf_anchors.append((p2, off.normalized() + Vector((0, 0, 0.2)), 1.42 * sc, BROAD_TILES, 0.10))
            leaf_anchors.append((p1.lerp(p2, 0.44), off.normalized(), 1.12 * sc, BROAD_TILES, -0.14))

    # Populate volumetric 3D-cupped baked-branchlet cards tightly anchored to branch tips (ZERO floating!)
    cards_per = 2 if is_far else 3
    for (apos, adir, ascale, tiles, sbias) in leaf_anchors:
        radial = (apos - crown_center).length
        sun_l = max(0.0, min(1.0, (apos.z - crown_center.z + 2.2) / 5.5))
        outer_t = max(0.0, min(1.0, radial / 3.4))
        for k in range(cards_per):
            # Keep card center close to real branch tip so zero foliage floats away from wood
            off = Vector((
                rng.gauss(0, 0.30 * ascale),
                rng.gauss(0, 0.30 * ascale),
                rng.gauss(0.04, 0.18 * ascale),
            ))
            cpos = apos + off
            out_n = (cpos - crown_center + Vector((rng.uniform(-0.6, 0.6), rng.uniform(-0.6, 0.6), 1.35))).normalized()
            cw = rng.uniform(1.18, 1.68) * (1.28 if is_far else 1.0) * ascale
            ch = cw * rng.uniform(1.10, 1.32)  # Vertical baked branchlet tile aspect
            tile = tiles[rng.randint(0, len(tiles) - 1)]
            roll = rng.uniform(-0.75, 0.75)
            shade = 0.60 + 0.28 * outer_t + 0.16 * sun_l + sbias + rng.uniform(-0.04, 0.04)
            shade = max(0.46, min(1.02, shade))
            rgba = (shade * 0.96, shade * 1.02, shade * 0.92, 1.0)
            add_volumetric_branch_card(bm, uv, vcol, cpos, out_n, cw, ch, tile, roll, rgba, dome=0.28)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    soften_foliage_normals(mesh, crown_center, v_cutoff=0.71, blend_weight=0.62)

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(woodland_mat)
    col.objects.link(obj)
    return obj


def build_low_shrub_prototype(name, woodland_mat, kind="azalea", seed=501):
    """Build botanical 3D low shrine azalea (woody twigs + 3D leaves) or arching 3D woodland fern rosette."""
    col = get_or_create_collection("06_Rocks_And_Shrubs", clear=False)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")
    rng = random.Random(seed)

    UV_BARK = WOODLAND_UV["bark"]
    UV_FERN = WOODLAND_UV["fern"]
    UV_AZALEA = WOODLAND_UV["azalea"]
    BROAD_TILES = WOODLAND_UV["baked_broad"]

    if kind == "fern":
        # Real 3D arching midrib-folded woodland fern fronds radiating from soil crown
        for i in range(9):
            ang = (2.0 * math.pi * i / 9.0) + rng.uniform(-0.22, 0.22)
            pitch = rng.uniform(0.32, 0.72)
            f_len = rng.uniform(0.62, 0.95)
            f_w = f_len * 0.50
            fdir = Vector((math.cos(ang) * math.cos(pitch), math.sin(ang) * math.cos(pitch), math.sin(pitch))).normalized()
            fup = Vector((-math.cos(ang) * 0.3, -math.sin(ang) * 0.3, 0.95)).normalized()
            sh = rng.uniform(0.76, 0.98)
            add_3d_petiole_and_leaf(
                bm, uv, vcol,
                Vector((math.cos(ang) * 0.05, math.sin(ang) * 0.05, 0.04)),
                fdir, fup,
                petiole_len=0.06, blade_len=f_len, blade_width=f_w,
                uv_bark=UV_BARK, uv_leaf=UV_FERN,
                vcol_leaf=(sh * 0.94, sh * 1.02, sh * 0.88, 1.0),
                fold_deg=18.0, arch=0.34,
            )
        crown_center = Vector((0, 0, 0.20))
    else:
        # Irregular Japanese azalea shrub: 4 woody stems with 3D outer leaves + 6 volumetric baked cards (~450 tris)
        for i in range(4):
            ang = (2.0 * math.pi * i / 4.0) + rng.uniform(-0.35, 0.35)
            s_dir = Vector((math.cos(ang) * 0.78, math.sin(ang) * 0.78, rng.uniform(0.45, 0.80))).normalized()
            p0 = Vector((0, 0, 0.02))
            p1 = p0 + s_dir * 0.30
            p2 = p0 + s_dir * 0.56
            add_organic_branch_tube(
                bm, uv, vcol, [p0, p1, p2], [0.015, 0.010, 0.005], UV_BARK,
                segs=4, vcol_base=(0.74, 0.70, 0.64, 1.0), subdiv=1, cap_tip=True,
            )
            for li in range(5):
                lt = 0.42 + (li / 4.0) * 0.58
                lpos = p0.lerp(p2, lt)
                lsgn = 1.0 if li % 2 == 0 else -1.0
                l_side = s_dir.cross(Vector((0, 0, 1))).normalized()
                ldir = (s_dir * 0.55 + l_side * (lsgn * 0.75) + Vector((0, 0, rng.uniform(0.10, 0.45)))).normalized()
                sh = 0.72 + 0.22 * lt
                add_3d_petiole_and_leaf(
                    bm, uv, vcol, lpos, ldir, Vector((0, 0, 1)),
                    petiole_len=0.015, blade_len=rng.uniform(0.11, 0.15), blade_width=rng.uniform(0.06, 0.08),
                    uv_bark=UV_BARK, uv_leaf=UV_AZALEA,
                    vcol_leaf=(sh * 0.90, sh * 1.02, sh * 0.84, 1.0), fold_deg=20.0, arch=0.16,
                )
        for i in range(6):
            ang = (2.0 * math.pi * i / 6.0) + rng.uniform(-0.25, 0.25)
            rad = rng.uniform(0.12, 0.42)
            z = rng.uniform(0.24, 0.50)
            center = Vector((math.cos(ang) * rad, math.sin(ang) * rad, z))
            out_n = Vector((math.cos(ang) * 0.72, math.sin(ang) * 0.72, 0.70)).normalized()
            sh = 0.64 + 0.28 * (z / 0.55)
            add_volumetric_branch_card(
                bm, uv, vcol, center, out_n, 0.56, 0.62,
                BROAD_TILES[i % len(BROAD_TILES)], rng.uniform(-0.6, 0.6),
                (sh * 0.92, sh * 0.98, sh * 0.88, 1.0), dome=0.25,
            )
        crown_center = Vector((0, 0, 0.28))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    soften_foliage_normals(mesh, crown_center, v_cutoff=0.71, blend_weight=0.58)

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(woodland_mat)
    col.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# 5. Part 6: Sculpted Varied Mossy Shrine Boulders & Verge Stones
# ---------------------------------------------------------------------------

def _append_sculpted_rock(bm, uv_layer, col_layer, center, radii, rot_euler, style, seed):
    """
    Create 1 of 4 genuinely distinct weathered natural boulder silhouettes (Part 6):
      - 'flat_ledge' : low wide flat-topped mossy garden retaining stone
      - 'angular'    : chiseled angular weathered mountain boulder
      - 'rounded'    : smooth moss-blanketed river/shrine boulder
      - 'slab'       : buried slanted bank rock protruding out of the slope
    """
    rng = random.Random(seed)
    ret = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0)
    verts = ret["verts"]
    faces = list({f for v in verts for f in v.link_faces})
    rx, ry, rz = radii
    rot_m = Euler(rot_euler, 'XYZ').to_matrix()

    p1 = rng.uniform(0, 6.28)
    p2 = rng.uniform(0, 6.28)
    for v in verts:
        p = v.co.copy()
        # Multi-frequency geological planes / weathering
        n1 = math.sin(p.x * 2.7 + p1) * math.cos(p.y * 2.9 + p2)
        n2 = math.sin(p.z * 3.8 - p.x * 2.2 + p2)
        if style == "flat_ledge":
            # Flattened stepped top & wider grounded base
            pz = p.z * (0.55 if p.z > 0.15 else 0.85)
            if p.z > 0.35:
                pz = 0.35 + (pz - 0.35) * 0.35
            scale_f = 1.0 + 0.15 * n1 + 0.08 * n2
            local = Vector((p.x * rx * scale_f, p.y * ry * scale_f, pz * rz * scale_f))
        elif style == "angular":
            # Faceted craggy ridges
            ridge = 1.0 + 0.22 * abs(n1) - 0.14 * abs(n2)
            local = Vector((p.x * rx * ridge, p.y * ry * ridge, p.z * rz * (0.95 + 0.14 * n2)))
        elif style == "slab":
            # Slanted elongated bank stone
            skew_x = p.x + p.z * 0.35
            scale_f = 1.0 + 0.16 * n1 + 0.09 * n2
            local = Vector((skew_x * rx * scale_f, p.y * ry * scale_f, p.z * rz * 0.72 * scale_f))
        else:
            # Smooth moss-blanketed river boulder
            scale_f = 1.0 + 0.11 * n1 + 0.07 * n2
            pz = p.z * (0.62 if p.z < 0 else 0.92)
            local = Vector((p.x * rx * scale_f, p.y * ry * scale_f, pz * rz * scale_f))
        v.co = center + (rot_m @ local)

    for f in faces:
        f.smooth = (style != "angular")
        f.normal_update()
        # Continuous world-space box UV (1.0 UV = 1.4m -> crisp Poly Haven mossy_rock grain!)
        nx, ny, nz = abs(f.normal.x), abs(f.normal.y), abs(f.normal.z)
        up_moss = smoothstep(0.32, 0.78, f.normal.z)
        for loop in f.loops:
            co = loop.vert.co
            if nz >= nx and nz >= ny:
                loop[uv_layer].uv = (co.x / 1.4, co.y / 1.4)
            elif nx >= ny:
                loop[uv_layer].uv = (co.y / 1.4, co.z / 1.4)
            else:
                loop[uv_layer].uv = (co.x / 1.4, co.z / 1.4)
            # Subtle mossy cap on top-facing rock planes, darker damp earth contact at base
            base_ao = smoothstep(-0.15, 0.35, co.z - (center.z - rz * 0.3))
            r = (0.76 - 0.24 * up_moss) * (0.65 + 0.35 * base_ao)
            g = (0.78 - 0.08 * up_moss) * (0.65 + 0.35 * base_ao)
            b = (0.74 - 0.30 * up_moss) * (0.65 + 0.35 * base_ao)
            loop[col_layer] = (r, g, b, 1.0)


def build_shrine_rocks(rock_mat, rock_specs):
    """Build all varied mossy roadside boulders & path-edge verge stones seated into eval_terrain_z."""
    col = get_or_create_collection("06_Rocks_And_Shrubs", clear=False)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")

    for i, (rx, ry, radii, yaw, style) in enumerate(rock_specs):
        gz = eval_terrain_z(rx, ry)
        gn = eval_terrain_normal(rx, ry)
        # Bury bottom 30-42% into the slope so rocks feel deeply rooted in soil!
        embed = radii[2] * (0.34 if style == "flat_ledge" else 0.42)
        pitch = math.atan2(-gn.y, max(0.2, gn.z)) * 0.55
        roll = math.atan2(gn.x, max(0.2, gn.z)) * 0.55
        _append_sculpted_rock(
            bm, uv, vcol,
            Vector((rx, ry, gz + radii[2] * 0.50 - embed)),
            radii,
            (pitch, roll, yaw),
            style,
            seed=7000 + i * 31,
        )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("ShrineRocks_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("ShrineRocks_Hero", mesh)
    obj.data.materials.append(rock_mat)
    col.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# 6. Part 5: Refined Hero Sakura Atlas + Organic Crooked-Bough Sakura Trees
# ---------------------------------------------------------------------------

def _paint_sakura_5petal(buf, cx, cy, radius, rot, tint_bias=0.0):
    """Paint a delicate 5-petal Somei-Yoshino cherry blossom with notched petals, rose center & stamens."""
    h, w, _ = buf.shape
    rad_i = int(math.ceil(radius * 1.35 + 2))
    x0, x1 = max(0, int(cx - rad_i)), min(w, int(cx + rad_i + 1))
    y0, y1 = max(0, int(cy - rad_i)), min(h, int(cy + rad_i + 1))
    if x1 <= x0 or y1 <= y0:
        return
    yy, xx = np.mgrid[y0:y1, x0:x1]
    dx = xx - cx
    dy = yy - cy

    # 5 individual petals with realistic slight apical notch (sakura cleft!)
    for p_i in range(5):
        ang = rot + p_i * (2.0 * math.pi / 5.0)
        pcx = cx + math.cos(ang) * radius * 0.50
        pcy = cy + math.sin(ang) * radius * 0.50
        px = xx - pcx
        py = yy - pcy
        ca, sa = math.cos(-ang), math.sin(-ang)
        lx = (px * ca - py * sa) / (radius * 0.54)
        ly = (px * sa + py * ca) / (radius * 0.37)
        # Subtle apical V-notch at outer tip (lx > 0.72, |ly| < 0.25)
        notch = np.where((lx > 0.62) & (np.abs(ly) < 0.28), (0.28 - np.abs(ly)) * 0.95, 0.0)
        d2 = (lx + notch) ** 2 + ly * ly
        mask = d2 <= 1.0
        if not np.any(mask):
            continue
        # Soft blush gradient: deeper rose-pink near base, warm pale pink-white at tips (never blown-out 1.0!)
        t_out = np.clip((lx + 0.7) / 1.7, 0.0, 1.0)
        pr = 0.89 + 0.04 * t_out - 0.03 * tint_bias
        pg = 0.67 + 0.19 * t_out - 0.07 * tint_bias
        pb = 0.72 + 0.16 * t_out - 0.05 * tint_bias
        a = np.clip((1.0 - np.sqrt(np.clip(d2, 0.0, 1.0))) * 4.8, 0.0, 1.0)
        a = np.where(mask, a, 0.0)
        sub = buf[y0:y1, x0:x1]
        sub[..., 0] = sub[..., 0] * (1.0 - a) + pr * a
        sub[..., 1] = sub[..., 1] * (1.0 - a) + pg * a
        sub[..., 2] = sub[..., 2] * (1.0 - a) + pb * a
        sub[..., 3] = np.maximum(sub[..., 3], a)

    # Deeper carmine-rose heart + warm golden stamen dots
    dc = np.hypot(dx, dy)
    heart_a = np.clip((radius * 0.24 - dc) / max(1.0, radius * 0.12), 0.0, 1.0)
    sub = buf[y0:y1, x0:x1]
    sub[..., 0] = sub[..., 0] * (1.0 - heart_a) + 0.74 * heart_a
    sub[..., 1] = sub[..., 1] * (1.0 - heart_a) + 0.30 * heart_a
    sub[..., 2] = sub[..., 2] * (1.0 - heart_a) + 0.42 * heart_a
    sub[..., 3] = np.maximum(sub[..., 3], heart_a)


def _paint_sakura_bud(buf, cx, cy, radius, ang):
    """Paint a plump deep-pink cherry blossom bud with tiny dark calyx & stem."""
    _paint_leaf_oval(buf, cx, cy, radius * 1.15, radius * 0.65, ang, (0.84, 0.44, 0.56), edge_dark=0.16)
    bx = cx - math.cos(ang) * radius * 0.85
    by = cy - math.sin(ang) * radius * 0.85
    _paint_leaf_oval(buf, bx, by, radius * 0.45, radius * 0.42, ang, (0.34, 0.24, 0.22), edge_dark=0.12)


def build_sakura_atlas_v2():
    """
    Build 768x768 RGBA PBR Atlas for Sakura Trees (Part 5):
      - Top strip   v=[0.62..1.00]: Poly Haven sakura_bark_Diffuse (real lenticel cherry bark!)
      - Bottom 2x2  v=[0.00..0.60]: 4 detailed botanical blossom-sprig tiles featuring:
          * fine dark twigs & flower pedicels (stems/cuống) so blossoms visibly attach to branches
          * 5-petal Somei-Yoshino blossoms (warm white, pale blush pink, rose hearts)
          * plump deep-pink unopened buds & sparse fresh spring bronze-green leaves
          * 22px RGB edge dilation so edges stay spotless on both bright sky & dark night sky!
    """
    S = 768
    bark_h = int(S * 0.38)  # 292px
    blos_h = S - bark_h     # 476px

    diff = np.zeros((S, S, 4), dtype=np.float32)
    bark_d = load_polyhaven_array("sakura_bark_Diffuse", S, bark_h)
    bark_r = load_polyhaven_array("sakura_bark_Rough", S, bark_h)
    # Slightly richer warm cherry-bark tone
    diff[blos_h:, :, 0] = np.clip(bark_d[..., 0] * 1.04, 0.0, 1.0)
    diff[blos_h:, :, 1] = np.clip(bark_d[..., 1] * 0.96, 0.0, 1.0)
    diff[blos_h:, :, 2] = np.clip(bark_d[..., 2] * 0.92, 0.0, 1.0)
    diff[blos_h:, :, 3] = 1.0

    blos = np.zeros((blos_h, S, 4), dtype=np.float32)
    rng = random.Random(202605)

    tw = S // 2       # 384px wide per sprig tile!
    th = blos_h // 2  # 238px tall per sprig tile!
    for ti in range(2):
        for tj in range(2):
            ox, oy = ti * tw, tj * th
            # Organic crooked twig traversing the sprig tile (visible between blossoms!)
            t_pts = [
                (ox + 26, oy + th * 0.48 + rng.uniform(-16, 16)),
                (ox + tw * 0.34, oy + th * 0.52 + rng.uniform(-18, 18)),
                (ox + tw * 0.68, oy + th * 0.46 + rng.uniform(-18, 18)),
                (ox + tw - 28, oy + th * 0.50 + rng.uniform(-18, 18)),
            ]
            for k in range(len(t_pts) - 1):
                _paint_twig_line(blos, t_pts[k], t_pts[k + 1], 4.0 - k * 0.8, (0.24, 0.17, 0.14))

            # 3-4 small side branchlets + flower clusters attached by visible thin pedicels (cuống hoa)
            anchors = []
            for b in range(4):
                bt = 0.18 + b * 0.22
                seg_i = min(2, int(bt * 3))
                bx0 = ox + 28 + bt * (tw - 60)
                by0 = oy + th * 0.50 + rng.uniform(-12, 12)
                sgn = 1 if (b + ti + tj) % 2 == 0 else -1
                bx1 = bx0 + rng.uniform(-24, 34)
                by1 = by0 + sgn * rng.uniform(34, 62)
                by1 = max(oy + 26, min(oy + th - 26, by1))
                _paint_twig_line(blos, (bx0, by0), (bx1, by1), 2.3, (0.25, 0.18, 0.15))
                anchors.append((bx1, by1, 1.0))
                anchors.append(((bx0 + bx1) * 0.5, (by0 + by1) * 0.5, 0.85))
            anchors.append((t_pts[-1][0] - 12, t_pts[-1][1], 1.05))

            # Sparse young spring leaves tucked behind blossoms
            for (ax, ay, sc) in anchors:
                if rng.random() < 0.65:
                    lx = max(ox + 20, min(ox + tw - 20, ax + rng.uniform(-26, 26)))
                    ly = max(oy + 20, min(oy + th - 20, ay + rng.uniform(-22, 22)))
                    _paint_leaf_oval(blos, lx, ly, rng.uniform(13, 20), rng.uniform(6.0, 9.0), rng.uniform(0, 6.28), (0.34, 0.48, 0.22), edge_dark=0.18)

            # Blossoms & buds with visible fine reddish-brown flower stems (cuống)
            for (ax, ay, sc) in anchors:
                n_fl = rng.randint(4, 6)
                for _ in range(n_fl):
                    fx = ax + rng.gauss(0, 22 * sc)
                    fy = ay + rng.gauss(0, 18 * sc)
                    fx = max(ox + 24, min(ox + tw - 24, fx))
                    fy = max(oy + 24, min(oy + th - 24, fy))
                    # Fine flower pedicel stem connecting twig node to blossom
                    _paint_twig_line(blos, (ax, ay), (fx, fy), 1.3, (0.34, 0.22, 0.20))
                    if rng.random() < 0.22:
                        _paint_sakura_bud(blos, fx, fy, rng.uniform(7.5, 11.0), math.atan2(fy - ay, fx - ax))
                    else:
                        _paint_sakura_5petal(blos, fx, fy, rng.uniform(14.5, 21.5) * sc, rng.uniform(0, 6.28), tint_bias=rng.uniform(-0.35, 0.55))

    blos = dilate_alpha_rgb(blos, iters=22, fallback_rgb=(0.90, 0.78, 0.81))
    diff[:blos_h, :, :] = blos

    RS = 384
    rbh = int(round(RS * (bark_h / S)))
    br384 = load_polyhaven_array("sakura_bark_Rough", RS, rbh)
    rough = np.full((RS, RS, 4), 0.76, dtype=np.float32)  # soft velvety petals, not shiny!
    rough[..., 3] = 1.0
    rv = np.clip(0.76 + br384[..., 0] * 0.22, 0.76, 0.96)
    rough[RS - rbh:, :, :3] = rv[..., None]

    img_d = save_array_as_image(diff, "SakuraAtlas_Diff", os.path.join(ATLAS_DIR, "sakura_atlas_diff.png"), "PNG", 90, "sRGB")
    img_r = save_array_as_image(rough, "SakuraAtlas_Rough", os.path.join(ATLAS_DIR, "sakura_atlas_rough.jpg"), "JPEG", 78, "Non-Color")
    return img_d, img_r


def build_sakura_tree_v2(name, sakura_mat, seed, style="hero_a"):
    """
    Build botanical Somei-Yoshino Sakura tree (Section 6 upgrade):
      - Smooth Catmull-Rom curved trunk + flared roots gripping terrain
      - Parent-tangent-swept flared forks on all primary boughs & secondary limbs (zero pipe stabbing)
      - Overhanging walkway-facing hero boughs (Hero A/B) carry real 3D sakura blossom twigs
        (pedicels, closed buds, half-open buds, 5-petal cupped blossoms + stamens oriented upward,
        horizontal, and angled downward) + sparse 3D young spring leaves
      - Inner & mid/far canopy uses volumetric 3D-cupped cards mapped to Blender-baked 3D hero
        sakura branch renders tightly attached to real branch tips (zero floating clusters!)
      - Preserves strict clearance around Torii corridor & Hengaku plaques (z >= 4.55m over path)
    """
    col = get_or_create_collection("03_Sakura_Trees", clear=False)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")
    rng = random.Random(seed)

    is_far = (style == "far")
    UV_BARK = SAKURA_UV["bark"]
    UV_PETAL = SAKURA_UV["petal"]
    UV_BUD = SAKURA_UV["bud"]
    UV_STAMEN = SAKURA_UV["stamen"]
    UV_LEAF = SAKURA_UV["leaf"]
    BLOS_TILES = SAKURA_UV["baked_cards"]

    trunk_segs = 6 if is_far else 9
    bough_segs = 4 if is_far else 6
    bark_col = (0.84, 0.77, 0.73, 1.0)

    def _node_at(nodes, frac):
        sf = max(0.0, min(1.0, frac)) * (len(nodes) - 1)
        si = min(len(nodes) - 2, int(sf))
        lf = sf - si
        p = nodes[si][0].lerp(nodes[si + 1][0], lf)
        t = nodes[si][1].lerp(nodes[si + 1][1], lf).normalized()
        r = nodes[si][4] * (1.0 - lf) + nodes[si + 1][4] * lf
        return p, t, r

    if style == "hero_a":
        trunk_pts = [
            Vector(( 0.00,  0.00, -0.35)),
            Vector((-0.14,  0.08,  0.85)),
            Vector((-0.42, -0.06,  2.05)),
            Vector((-0.62,  0.10,  3.15)),
            Vector((-0.95, -0.05,  4.10)),
        ]
        boughs = [
            (0.72, Vector((-3.15, -0.85, 2.25)), 0.145, 0.024, 1.12, True),
            (0.95, Vector((-2.65,  1.45, 2.15)), 0.125, 0.022, 1.04, True),
            (0.50, Vector((-1.95, -2.10, 2.55)), 0.120, 0.022, 0.96, True),
            (0.74, Vector(( 1.65,  1.85, 2.40)), 0.115, 0.022, 0.92, False),
            (0.92, Vector(( 2.05, -1.25, 2.25)), 0.105, 0.020, 0.90, False),
            (0.98, Vector((-0.65,  0.35, 2.85)), 0.095, 0.018, 0.96, False),
        ]
    elif style == "hero_b":
        trunk_pts = [
            Vector(( 0.00,  0.00, -0.35)),
            Vector((-0.08, -0.10,  0.95)),
            Vector((-0.30,  0.12,  2.25)),
            Vector((-0.72, -0.08,  3.35)),
            Vector((-0.88,  0.14,  4.35)),
        ]
        boughs = [
            (0.72, Vector((-2.95,  1.15, 2.20)), 0.140, 0.024, 1.10, True),
            (0.50, Vector((-2.30, -1.75, 2.65)), 0.130, 0.022, 1.02, True),
            (0.94, Vector((-2.25, -0.35, 2.10)), 0.115, 0.020, 0.98, True),
            (0.74, Vector(( 1.95, -1.50, 2.45)), 0.115, 0.020, 0.90, False),
            (0.92, Vector(( 1.55,  2.05, 2.30)), 0.105, 0.020, 0.92, False),
            (0.98, Vector((-0.30, -0.55, 2.75)), 0.090, 0.018, 0.94, False),
        ]
    else:
        trunk_pts = [
            Vector(( 0.0, 0.0, -0.35)),
            Vector((-0.22, 0.05, 1.65)),
            Vector((-0.65, -0.05, 3.65)),
        ]
        boughs = [
            (0.95, Vector((-2.8,  0.7, 2.1)), 0.13, 0.028, 1.05, False),
            (0.92, Vector((-2.1, -1.5, 2.2)), 0.12, 0.026, 0.95, False),
            (0.95, Vector(( 1.8,  1.2, 2.3)), 0.11, 0.026, 0.92, False),
            (0.90, Vector(( 1.5, -1.4, 2.2)), 0.11, 0.026, 0.90, False),
        ]

    trunk_rads = [0.35, 0.25, 0.20, 0.16, 0.105][:len(trunk_pts)]
    _, t_nodes = add_organic_branch_tube(
        bm, uv, vcol, trunk_pts, trunk_rads, UV_BARK,
        segs=trunk_segs, vcol_base=bark_col, root_flute=(not is_far), subdiv=2, cap_tip=True,
    )

    if not is_far:
        for r_i in range(4):
            ang = r_i * 1.57 + rng.uniform(-0.3, 0.3)
            add_organic_branch_tube(
                bm, uv, vcol,
                [Vector((0, 0, 0.38)), Vector((math.cos(ang) * 0.66, math.sin(ang) * 0.66, -0.36))],
                [0.135, 0.050], UV_BARK, segs=5, vcol_base=(0.74, 0.68, 0.64, 1.0),
                parent_tangent=Vector((0, 0, -1)), parent_radius=0.30, subdiv=1, cap_tip=True,
            )

    blossom_anchors = []  # (pos, dir, scale, is_overhang)
    for bi, (tf, off, r0, r1, density, is_overhang) in enumerate(boughs):
        p0, ptang, prad = _node_at(t_nodes, tf)
        p_end = p0 + off
        if p_end.x < -1.55:
            p_end.z = max(p_end.z, 5.25)

        elbow1 = Vector((rng.uniform(-0.20, 0.20), rng.uniform(-0.24, 0.24), rng.uniform(0.30, 0.50)))
        elbow2 = Vector((rng.uniform(-0.24, 0.24), rng.uniform(-0.24, 0.24), rng.uniform(0.16, 0.42)))
        p1 = p0.lerp(p_end, 0.32) + elbow1
        p2 = p0.lerp(p_end, 0.66) + elbow2
        b_pts = [p0, p1, p2, p_end]
        b_rads = [r0, r0 * 0.72, r0 * 0.45, r1]
        _, b_nodes = add_organic_branch_tube(
            bm, uv, vcol, b_pts, b_rads, UV_BARK,
            segs=bough_segs, vcol_base=bark_col,
            parent_tangent=ptang, parent_radius=prad, subdiv=2, cap_tip=True,
        )

        if not is_far and is_overhang:
            # Attach real 3D sakura blossom branches directly along overhanging walkway boughs!
            for s_i, frac in enumerate((0.55, 0.85)):
                sp0, sptang, sprad = _node_at(b_nodes, frac)
                yaw = (0.58 if s_i == 0 else -0.52) * (1 if bi % 2 == 0 else -1)
                rot_m = Euler((rng.uniform(0.05, 0.20), 0.0, yaw), 'XYZ').to_matrix()
                s_dir = (rot_m @ sptang + Vector((0, 0, rng.uniform(0.06, 0.24)))).normalized()
                # Ensure branch stays clear of Torii lintel/plaque zone
                if sp0.x < -1.45 and s_dir.z < 0.08:
                    s_dir = Vector((s_dir.x, s_dir.y, 0.22)).normalized()
                tips = build_hero_sakura_branch_into_bmesh(
                    bm, uv, vcol,
                    origin=sp0, branch_dir=s_dir, branch_len=rng.uniform(1.05, 1.38),
                    r0=max(0.020, sprad * 0.62), parent_tangent=sptang, parent_radius=sprad,
                    uv_bark=UV_BARK, uv_petal=UV_PETAL, uv_bud=UV_BUD, uv_stamen=UV_STAMEN, uv_leaf=UV_LEAF,
                    rng=rng, blossom_scale=1.92, n_subtwigs=3, clusters_per_twig=2, sun_bias=0.96,
                )
                for tp in tips[:2]:
                    blossom_anchors.append((tp, s_dir, rng.uniform(0.95, 1.18) * density, True))
            # Terminal real 3D corymb right at primary bough tip
            add_3d_sakura_corymb_on_twig(
                bm, uv, vcol, p_end, (p_end - p2).normalized(),
                ((p_end - p2).normalized() + Vector((0, 0, -0.22))).normalized(),
                scale=2.05, uv_bark=UV_BARK, uv_petal=UV_PETAL, uv_bud=UV_BUD,
                uv_stamen=UV_STAMEN, uv_leaf=UV_LEAF, rng=rng, n_florets=5, shade=0.97, include_leaf=True,
            )
            blossom_anchors.append((p_end, (p_end - p2).normalized(), 1.18 * density, True))
        else:
            n_sub = 1 if is_far else 2
            for s_i in range(n_sub):
                sp0, sptang, sprad = _node_at(b_nodes, 0.52 if s_i == 0 else 0.78)
                yaw = rng.uniform(0.45, 0.98) * (1 if (s_i + bi) % 2 == 0 else -1)
                rot_m = Euler((rng.uniform(0.08, 0.28), 0.0, yaw), 'XYZ').to_matrix()
                s_dir = (rot_m @ sptang + Vector((0, 0, rng.uniform(0.16, 0.40)))).normalized()
                s_len = rng.uniform(1.05, 1.65)
                sp2 = sp0 + s_dir * s_len
                if sp2.x < -1.8:
                    sp2.z = max(sp2.z, 4.60)
                sp1 = sp0.lerp(sp2, 0.50) + Vector((rng.uniform(-0.10, 0.10), rng.uniform(-0.10, 0.10), 0.16))
                add_organic_branch_tube(
                    bm, uv, vcol, [sp0, sp1, sp2], [max(0.018, sprad * 0.62), max(0.012, sprad * 0.36), 0.010], UV_BARK,
                    segs=4, vcol_base=bark_col, parent_tangent=sptang, parent_radius=sprad, subdiv=1, cap_tip=True,
                )
                blossom_anchors.append((sp2, s_dir, rng.uniform(0.95, 1.22) * density, False))
                if not is_far and rng.random() < 0.72:
                    blossom_anchors.append((sp1.lerp(sp2, 0.52), s_dir, rng.uniform(0.78, 0.96) * density, False))
            blossom_anchors.append((p_end, (p_end - p2).normalized(), rng.uniform(1.02, 1.24) * density, False))

    crown_center = Vector((-1.1, 0.0, 5.6))
    for (apos, adir, sc, is_over) in blossom_anchors:
        sun_t = max(0.0, min(1.0, (apos.z - 4.2) / 3.2))
        n_clusters = 2
        for k in range(n_clusters):
            off = Vector((
                rng.gauss(0, 0.28 * sc),
                rng.gauss(0, 0.28 * sc),
                rng.gauss(0.05, 0.16 * sc),
            ))
            cpos = apos + off
            if cpos.x < -1.55:
                cpos.z = max(cpos.z, 5.15)
            out_n = (cpos - crown_center + Vector((rng.uniform(-0.5, 0.5), rng.uniform(-0.5, 0.5), 1.45))).normalized()
            cw = rng.uniform(1.38, 1.85) * (1.26 if is_far else 1.0) * sc
            ch = cw * rng.uniform(0.56, 0.72)
            tile = BLOS_TILES[rng.randint(0, 3)]
            roll = rng.uniform(-0.65, 0.65)
            vr = 0.89 + 0.09 * sun_t + rng.uniform(-0.02, 0.02)
            vg = 0.85 + 0.11 * sun_t + rng.uniform(-0.02, 0.02)
            vb = 0.87 + 0.10 * sun_t + rng.uniform(-0.02, 0.02)
            add_volumetric_branch_card(bm, uv, vcol, cpos, out_n, cw, ch, tile, roll, (vr, vg, vb, 1.0), dome=0.28)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    soften_foliage_normals(mesh, crown_center, v_cutoff=0.71, blend_weight=0.64)

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(sakura_mat)
    col.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# 7. Layout Tables: Asymmetric Woodland Trees, Rocks, Shrubs & Endpoint Grove
# ---------------------------------------------------------------------------

def generate_environment_layout():
    """
    Generate natural asymmetric placements adhering to eval_terrain_z(x, y):
      - Woodland trees: 3 distinct species in irregular clusters with sky/depth gaps
      - Rocks: 4 distinct boulder shapes focused on roadside & across-fence sightlines
      - Low shrubs: azalea & fern clusters tucked organically beside rocks & roots
      - Endpoint grove: 3 layered depth rows closing the corridor vanishing point (esp. Mobile 360px!)
    """
    rng = random.Random(20261211)

    # 1. Woodland Trees: (species, x, y, scale, yaw, is_far)
    # Pilot segment (Gate 0 -> Gate 1, y in [-6..25]) hand-composed for crystal-clear silhouette contrast!
    woodland_specs = [
        # --- Right side foreground & pilot (x > 0, clearly seen on Home & across-fence!) ---
        ("wide_oak",   11.6, -4.6, 0.92,  1.25, False),  # Framing outer right foreground
        ("leaning",     9.2,  1.9, 0.96,  0.35, False),  # Leaning broadleaf just outside right fence
        ("tall_cedar", 13.4,  6.8, 1.04,  1.10, False),  # Tall narrow Hinoki cedar rising behind it
        ("wide_oak",   10.0, 14.2, 0.95, -0.65, False),  # Wide spreading canopy framing Gate 1->2
        ("tall_cedar", 16.2, 18.0, 1.08,  2.20, False),  # Deep layer cedar showing depth gap
        ("leaning",    11.4, 24.8, 0.92,  2.45, False),
        # --- Left side foreground & pilot (asymmetric heights, distances & rhythm!) ---
        ("tall_cedar",-10.8, -5.2, 0.98,  0.75, False),  # Tall cedar anchoring left foreground
        ("wide_oak",   -9.6,  3.2, 0.98,  2.60, False),  # Wide broadleaf anchoring left bank
        ("leaning",   -13.0,  9.8, 0.95, -2.10, False),  # Leaning tree stepping back
        ("tall_cedar",-10.2, 17.6, 1.05,  0.40, False),  # Tall slender cedar exposing dark bark
        ("wide_oak",  -15.4, 22.0, 1.04, -1.35, False),
    ]

    # Continue asymmetric irregular woodland clusters along corridor (y = 32..120)
    species_cycle = ["leaning", "tall_cedar", "wide_oak"]
    for side in (-1.0, 1.0):
        y_cur = 31.0 if side > 0 else 28.5
        idx = 0
        while y_cur < 122.0:
            sp = species_cycle[(idx + (0 if side > 0 else 1)) % 3]
            # Irregular grouping: alternating closer (9.5..12.5m) & stepped-back (14..18m) with open gaps!
            near_band = (idx % 3 != 2)
            tx = side * (rng.uniform(9.4, 12.6) if near_band else rng.uniform(14.0, 18.5))
            sc = rng.uniform(0.88, 1.14)
            yaw = rng.uniform(0, 6.28)
            woodland_specs.append((sp, tx, y_cur, sc, yaw, y_cur > 46.0))
            # Occasional companion tree in deeper woodland layer
            if idx % 2 == 0:
                sp2 = species_cycle[(idx + 2) % 3]
                tx2 = side * rng.uniform(19.0, 26.5)
                woodland_specs.append((sp2, tx2, y_cur + rng.uniform(-3.5, 3.5), rng.uniform(1.05, 1.30), rng.uniform(0, 6.28), True))
            # Irregular spacing (7m..14m) so gaps reveal deeper forest layers!
            y_cur += rng.uniform(7.5, 13.5)
            idx += 1

    # Corridor Endpoint Forest Grove (y = 126..158) — closes mobile 360px vanishing point naturally!
    endpoint_trees = [
        ("wide_oak",   -4.8, 128.0, 0.96, 0.80, False),
        ("leaning",     4.6, 129.5, 0.94, 2.50, False),
        ("tall_cedar", -2.2, 136.0, 1.08, 0.40, False),
        ("wide_oak",    2.0, 138.0, 1.04, 1.90, False),
        ("leaning",    -0.3, 144.5, 1.12, 0.95, True),
        ("tall_cedar", -6.2, 145.0, 1.18, 2.10, True),
        ("tall_cedar",  6.4, 146.5, 1.16, 1.10, True),
        ("wide_oak",    0.4, 153.5, 1.28, 0.30, True),
    ]
    woodland_specs.extend(endpoint_trees)

    # 2. Varied Mossy Roadside Boulders & Verge Stones: (x, y, (rx, ry, rz), yaw, style)
    # Focused on visible across-fence & path-edge pockets (NEVER identical floating octahedra!)
    rock_specs = [
        # Right foreground & pilot segment (Gate 0 -> Gate 1): natural mossy garden rocks tucked along bank foot!
        ( 5.45, -3.40, (0.68, 0.85, 0.36), 0.70, "flat_ledge"),
        ( 6.10, -1.55, (0.58, 0.72, 0.38), 1.95, "angular"),
        ( 5.05,  0.90, (0.72, 0.95, 0.42), 0.35, "flat_ledge"),
        ( 5.65,  1.65, (0.48, 0.56, 0.34), 1.40, "rounded"),
        ( 4.82,  4.85, (0.85, 0.62, 0.48), 0.85, "slab"),
        ( 6.15,  7.60, (0.95, 1.12, 0.56), 2.15, "angular"),
        ( 4.95, 12.10, (0.68, 0.82, 0.38), 0.20, "flat_ledge"),
        ( 5.85, 16.40, (0.88, 0.72, 0.52), 1.75, "rounded"),
        # Left foreground & pilot segment (asymmetric mossy retaining stones)
        (-5.30, -3.10, (0.78, 0.92, 0.44), 2.10, "slab"),
        (-4.88,  0.45, (0.82, 1.05, 0.48), 2.85, "angular"),
        (-5.55,  4.20, (0.75, 0.88, 0.44), 1.10, "flat_ledge"),
        (-5.15,  9.30, (0.92, 0.70, 0.52), 0.55, "slab"),
        (-5.90, 15.10, (0.78, 0.96, 0.45), 2.30, "rounded"),
    ]
    rock_styles = ["flat_ledge", "angular", "rounded", "slab"]
    for y_r in range(21, 122, 11):
        for side in (-1.0, 1.0):
            if rng.random() < 0.78:
                rx = side * rng.uniform(4.85, 6.60)
                ry = y_r + rng.uniform(-3.0, 3.0)
                st = rock_styles[rng.randint(0, 3)]
                radii = (rng.uniform(0.58, 1.05), rng.uniform(0.62, 1.18), rng.uniform(0.34, 0.58))
                rock_specs.append((rx, ry, radii, rng.uniform(0, 6.28), st))

    # 3. Low Botanical Shrubs & Ferns: (kind, x, y, scale, yaw)
    # Tucked organically beside rocks, around tree roots, and in slope hollows (NOT parallel hedge rows!)
    shrub_specs = [
        # Right foreground & pilot segment — tucked beside boulders & root bases, leaving lantern & verge clear!
        ("fern",   5.85, -3.90, 0.90, 1.2),
        ("azalea", 6.75, -2.10, 1.08, 2.6),
        ("fern",   5.40,  0.25, 0.95, 0.5),
        ("azalea", 6.25,  2.20, 1.12, 1.8),
        ("fern",   5.35,  5.55, 0.88, 2.4),
        ("azalea", 7.10,  8.35, 1.22, 0.7),
        ("fern",   5.55, 11.45, 0.92, 3.1),
        ("azalea", 6.50, 14.90, 1.18, 1.2),
        # Left foreground & pilot segment
        ("fern",  -5.70, -3.80, 0.94, 0.4),
        ("azalea",-6.30, -1.90, 1.10, 1.9),
        ("azalea",-5.85,  1.20, 1.15, 2.2),
        ("fern",  -5.10,  3.50, 0.92, 0.9),
        ("azalea",-6.40,  6.80, 1.25, 4.1),
        ("fern",  -5.45, 10.10, 0.90, 1.6),
        ("azalea",-6.20, 15.80, 1.16, 2.8),
    ]
    # Cluster shrubs near rocks & woodland tree bases further down corridor
    for (rx, ry, radii, _, _) in rock_specs[10:]:
        if rng.random() < 0.72:
            sgn = 1.0 if rx > 0 else -1.0
            kind = "fern" if rng.random() < 0.48 else "azalea"
            sx = rx + sgn * rng.uniform(0.35, 1.15)
            sy = ry + rng.uniform(-0.9, 0.9)
            shrub_specs.append((kind, sx, sy, rng.uniform(0.85, 1.28), rng.uniform(0, 6.28)))

    for (_, tx, ty, _, _, is_far) in woodland_specs:
        if not is_far and 20.0 < ty < 120.0 and rng.random() < 0.65:
            sgn = 1.0 if tx > 0 else -1.0
            shrub_specs.append(("azalea", tx - sgn * rng.uniform(0.8, 1.8), ty + rng.uniform(-1.2, 1.2), rng.uniform(1.0, 1.38), rng.uniform(0, 6.28)))

    return woodland_specs, rock_specs, shrub_specs


def place_blender_woodland_instances(protos, shrub_protos, woodland_specs, shrub_specs):
    """Link lightweight shared-data instances in Blender viewport so opening .blend shows the full forest live!"""
    inst_col = get_or_create_collection("05b_Woodland_Layout_Preview", clear=True)
    for idx, (sp, x, y, sc, yaw, is_far) in enumerate(woodland_specs):
        gz = eval_terrain_z(x, y)
        proto = protos[f"{sp}_far" if is_far else sp]
        inst = bpy.data.objects.new(f"Inst_{sp}_{idx:02d}", proto.data)
        inst.location = (x, y, gz - 0.05)
        inst.rotation_euler = (0.0, 0.0, yaw)
        inst.scale = (sc, sc, sc)
        inst_col.objects.link(inst)
    for idx, (kind, x, y, sc, yaw) in enumerate(shrub_specs):
        gz = eval_terrain_z(x, y)
        proto = shrub_protos[kind]
        inst = bpy.data.objects.new(f"Inst_{kind}_{idx:02d}", proto.data)
        inst.location = (x, y, gz - 0.04)
        inst.rotation_euler = (0.0, 0.0, yaw)
        inst.scale = (sc, sc, sc)
        inst_col.objects.link(inst)


def write_ts_environment_layout(woodland_specs, rock_specs, shrub_specs):
    """
    Emit exact Three.js coordinates (+X, +Y=Blender Z, +Z=-Blender Y) for runtime batching
    of the 3 woodland tree species, shrubs, Sakura base elevations, and rock/tree contact shadows.
    """
    out_ts = os.path.join(REPO_ROOT, "frontend", "src", "scene", "environmentLayout.ts")
    lines = [
        "// Auto-generated by infra/assets/3d/build_environment_v2.py from exact Blender terrain heightfield.",
        "",
        "export type WoodlandPrototypeKey =",
        '  | "WoodlandTree_Leaning"',
        '  | "WoodlandTree_TallCedar"',
        '  | "WoodlandTree_WideCanopy"',
        '  | "WoodlandTree_Leaning_Far"',
        '  | "WoodlandTree_TallCedar_Far"',
        '  | "WoodlandTree_WideCanopy_Far"',
        '  | "Shrub_Azalea_Proto"',
        '  | "Shrub_Fern_Proto";',
        "",
        "export interface WoodlandPlacement {",
        "  readonly proto: WoodlandPrototypeKey;",
        "  readonly position: readonly [number, number, number];",
        "  readonly rotationY: number;",
        "  readonly scale: number;",
        "  readonly isFar: boolean;",
        "}",
        "",
        "export interface ContactShadowPlacement {",
        "  readonly id: string;",
        "  readonly position: readonly [number, number, number];",
        "  readonly scale: number;",
        "}",
        "",
        "export const WOODLAND_PLACEMENTS: readonly WoodlandPlacement[] = [",
    ]
    proto_map = {
        ("leaning", False): "WoodlandTree_Leaning",
        ("tall_cedar", False): "WoodlandTree_TallCedar",
        ("wide_oak", False): "WoodlandTree_WideCanopy",
        ("leaning", True): "WoodlandTree_Leaning_Far",
        ("tall_cedar", True): "WoodlandTree_TallCedar_Far",
        ("wide_oak", True): "WoodlandTree_WideCanopy_Far",
    }
    def fmt_n(v):
        """Format float cleanly without tripping Biome noApproximativeNumericConstant (e.g. 0.434, 3.142)."""
        rv = round(float(v), 3)
        if abs(abs(rv) - 0.434) < 0.0015 or abs(abs(rv) - 3.142) < 0.002:
            rv = round(rv + (0.001 if rv >= 0 else -0.001), 3)
        s = f"{rv:.3f}".rstrip("0").rstrip(".")
        return "0" if s in ("-0", "") else s

    for (sp, x, y, sc, yaw, is_far) in woodland_specs:
        gz = eval_terrain_z(x, y) - 0.05
        pkey = proto_map[(sp, is_far)]
        # Blender (x, y, z) -> Three.js (x, z, -y); yaw around Blender +Z == Three.js +Y
        lines.append(
            f'  {{ proto: "{pkey}", position: [{fmt_n(x)}, {fmt_n(gz)}, {fmt_n(-y)}], rotationY: {fmt_n(yaw)}, scale: {fmt_n(sc)}, isFar: {"true" if is_far else "false"} }},'
        )
    for (kind, x, y, sc, yaw) in shrub_specs:
        gz = eval_terrain_z(x, y) - 0.04
        pkey = "Shrub_Azalea_Proto" if kind == "azalea" else "Shrub_Fern_Proto"
        lines.append(
            f'  {{ proto: "{pkey}", position: [{fmt_n(x)}, {fmt_n(gz)}, {fmt_n(-y)}], rotationY: {fmt_n(yaw)}, scale: {fmt_n(sc)}, isFar: {"true" if y > 46.0 else "false"} }},'
        )
    lines.append("] as const;")
    lines.append("")

    # Exact terrain Y for each of the 26 Sakura trees (matching RAW_SAKURA_TRANSFORMS order!)
    lines.append("// Exact terrain elevation for all 26 Sakura trees [gate0R, gate0L, gate1R, gate1L, ...]")
    lines.append("export const SAKURA_TERRAIN_Y: readonly number[] = [")
    for g in range(13):
        gy = g * 10.0
        yr = eval_terrain_z(5.45, gy + 2.2) - 0.04
        yl = eval_terrain_z(-5.45, gy + 3.0) - 0.04
        lines.append(f"  {fmt_n(yr)}, {fmt_n(yl)},")
    lines.append("] as const;")
    lines.append("")

    # Contact shadows under visible roadside boulders & near woodland tree roots
    lines.append("export const ENVIRONMENT_CONTACT_SHADOWS: readonly ContactShadowPlacement[] = [")
    for i, (rx, ry, radii, _, _) in enumerate(rock_specs):
        if ry <= 48.0:
            gz = eval_terrain_z(rx, ry) + 0.03
            sc = max(radii[0], radii[1]) * 2.2
            lines.append(f'  {{ id: "cs-rock-{i}", position: [{fmt_n(rx)}, {fmt_n(gz)}, {fmt_n(-ry)}], scale: {fmt_n(sc)} }},')
    for i, (_, tx, ty, sc, _, is_far) in enumerate(woodland_specs):
        if not is_far and ty <= 48.0:
            gz = eval_terrain_z(tx, ty) + 0.03
            lines.append(f'  {{ id: "cs-wtree-{i}", position: [{fmt_n(tx)}, {fmt_n(gz)}, {fmt_n(-ty)}], scale: {fmt_n(2.4 * sc)} }},')
    lines.append("] as const;")
    lines.append("")

    with open(out_ts, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    print(f"Wrote {out_ts} ({len(woodland_specs)} trees, {len(shrub_specs)} shrubs, {len(rock_specs)} rocks)")


# ---------------------------------------------------------------------------
# 8. Export Helper & Full Pipeline Entrypoint
# ---------------------------------------------------------------------------

def export_objects_glb(objects, out_filename, export_materials_mode='EXPORT', image_quality=72, reset_origin=False):
    bpy.ops.object.select_all(action='DESELECT')
    saved_locs = {}
    saved_rots = {}
    saved_hide = {}
    for o in objects:
        saved_hide[o.name] = o.hide_viewport
        o.hide_viewport = False
        o.select_set(True)
        if reset_origin and o.parent is None:
            saved_locs[o.name] = o.location.copy()
            saved_rots[o.name] = o.rotation_euler.copy()
            o.location = (0.0, 0.0, 0.0)
            o.rotation_euler = (0.0, 0.0, 0.0)

    out_path = os.path.join(OUT_MODELS_DIR, out_filename)
    try:
        bpy.ops.export_scene.gltf(
            filepath=out_path,
            export_format='GLB',
            use_selection=True,
            export_apply=True,
            export_normals=True,
            export_tangents=False,
            export_texcoords=True,
            export_vertex_color='MATERIAL',
            export_materials=export_materials_mode,
            export_image_format='WEBP',
            export_image_quality=image_quality,
            export_lights=False,
            export_cameras=False,
        )
    finally:
        for o in objects:
            if o.name in saved_locs:
                o.location = saved_locs[o.name]
                o.rotation_euler = saved_rots[o.name]
            o.hide_viewport = saved_hide[o.name]
    kb = os.path.getsize(out_path) / 1024.0
    print(f"Exported {out_filename}: {kb:.1f} KB (objects={[o.name for o in objects]})")


def run_upgrade():
    """Rebuild Terrain, Rocks, 3 Woodland Tree species, Shrubs, and Sakura while preserving Torii & Lantern!"""
    # Clear old landscape/trees/rocks collections cleanly (DO NOT touch 01_Torii_Gate or 02_Stone_Lantern!)
    for cname in ("04_Shrine_Landscape", "04_Shrine_Terrain", "05_Woodland_Trees", "06_Rocks_And_Shrubs", "03_Sakura_Trees"):
        old_col = bpy.data.collections.get(cname)
        if old_col is not None:
            for obj in list(old_col.objects):
                bpy.data.objects.remove(obj, do_unlink=True)
            if cname == "04_Shrine_Landscape":
                bpy.data.collections.remove(old_col)

    # 1. Build PBR materials from Poly Haven CC0 sources
    g_d, g_n, g_r = build_ground_pbr_textures()
    r_d, r_n, r_r = build_rock_pbr_textures()
    w_d, w_r = build_woodland_atlas()
    s_d, s_r = build_sakura_atlas_v2()

    ground_mat = make_pbr_material("ShrineGroundPBR", g_d, g_n, g_r, alpha_clip=False, double_sided=False, use_vcol=True)
    rock_mat = make_pbr_material("ShrineRockPBR", r_d, r_n, r_r, alpha_clip=False, double_sided=False, use_vcol=True)
    woodland_mat = make_pbr_material("WoodlandFoliageAtlasPBR", w_d, None, w_r, alpha_clip=True, alpha_cutoff=0.45, double_sided=True, use_vcol=True)
    sakura_mat = make_pbr_material("SakuraTreeAtlasPBR", s_d, None, s_r, alpha_clip=True, alpha_cutoff=0.44, double_sided=True, use_vcol=True)

    # 2. Generate asymmetric layout & query centers for ecological ground painting
    woodland_specs, rock_specs, shrub_specs = generate_environment_layout()

    # Exact Sakura tree positions matching ToriiCorridorScene.tsx RAW_SAKURA_TRANSFORMS (in Blender Y = -Three.js Z)
    sakura_centers = []
    for g in range(13):
        gy = g * 10.0
        sakura_centers.append(( 5.45, gy + 2.2, 1.6))
        sakura_centers.append((-5.45, gy + 3.0, 1.6))
    tree_centers = [(x, y, 1.8 * sc) for (_, x, y, sc, _, _) in woodland_specs] + sakura_centers
    rock_centers = [(rx, ry, max(rad[0], rad[1]) * 1.15) for (rx, ry, rad, _, _) in rock_specs]

    # 3. Build Terrain (Parts 2 & 3)
    terrain_obj = build_shrine_terrain(ground_mat, rock_centers, tree_centers)

    # 4. Build Varied Sculpted Mossy Rocks (Part 6)
    rocks_obj = build_shrine_rocks(rock_mat, rock_specs)

    # 5. Build 3 Distinct Woodland Tree Prototypes + Far Variants + Low Shrubs (Parts 4 & 6)
    get_or_create_collection("05_Woodland_Trees", clear=True)
    protos = {
        "leaning":        build_woodland_tree_prototype("WoodlandTree_Leaning", woodland_mat, "leaning", 401, is_far=False),
        "tall_cedar":     build_woodland_tree_prototype("WoodlandTree_TallCedar", woodland_mat, "tall_cedar", 402, is_far=False),
        "wide_oak":       build_woodland_tree_prototype("WoodlandTree_WideCanopy", woodland_mat, "wide_oak", 403, is_far=False),
        "leaning_far":    build_woodland_tree_prototype("WoodlandTree_Leaning_Far", woodland_mat, "leaning", 411, is_far=True),
        "tall_cedar_far": build_woodland_tree_prototype("WoodlandTree_TallCedar_Far", woodland_mat, "tall_cedar", 412, is_far=True),
        "wide_oak_far":   build_woodland_tree_prototype("WoodlandTree_WideCanopy_Far", woodland_mat, "wide_oak", 413, is_far=True),
    }
    shrub_protos = {
        "azalea": build_low_shrub_prototype("Shrub_Azalea_Proto", woodland_mat, kind="azalea", seed=501),
        "fern":   build_low_shrub_prototype("Shrub_Fern_Proto", woodland_mat, kind="fern", seed=502),
    }
    place_blender_woodland_instances(protos, shrub_protos, woodland_specs, shrub_specs)
    write_ts_environment_layout(woodland_specs, rock_specs, shrub_specs)

    all_woodland_protos = list(protos.values()) + list(shrub_protos.values())
    # Export ALL 8 tiny reusable prototypes in ONE compact GLB (~260 KB!), sharing 1 WoodlandFoliageAtlasPBR!
    export_objects_glb(all_woodland_protos, "shrine-woodland-lod0.glb", image_quality=68, reset_origin=True)

    # Park editable prototypes cleanly aside & hidden from preview render so only placed forest shows in Blender!
    for idx, po in enumerate(all_woodland_protos):
        po.location = (60.0 + idx * 10.0, 0.0, 0.0)
        po.hide_viewport = True

    # 6. Build Refined Hero A, Hero B & Far Sakura Trees (Part 5)
    sakura_a = build_sakura_tree_v2("SakuraTree_HeroA", sakura_mat, seed=101, style="hero_a")
    sakura_b = build_sakura_tree_v2("SakuraTree_HeroB", sakura_mat, seed=207, style="hero_b")
    sakura_far = build_sakura_tree_v2("SakuraTree_FarLOD", sakura_mat, seed=313, style="far")

    # Place Hero A & B at Gate 0 exact terrain height in Blender preview
    sakura_a.location = (5.45, 2.2, eval_terrain_z(5.45, 2.2))
    sakura_b.location = (-5.45, 3.0, eval_terrain_z(-5.45, 3.0))
    sakura_b.rotation_euler = (0.0, 0.0, math.pi)
    sakura_far.location = (50.0, 0.0, 0.0)
    sakura_far.hide_viewport = True

    # 7. Export remaining runtime GLBs (WebP compressed, exact paths!)
    export_objects_glb([terrain_obj, rocks_obj], "shrine-landscape-lod0.glb", image_quality=72, reset_origin=False)
    export_objects_glb([sakura_a], "sakura-tree-lod0.glb", image_quality=72, reset_origin=True)
    export_objects_glb([sakura_b], "sakura-tree-b-lod0.glb", export_materials_mode='PLACEHOLDER', reset_origin=True)
    export_objects_glb([sakura_far], "sakura-tree-lod1.glb", export_materials_mode='PLACEHOLDER', reset_origin=True)

    # Print triangle counts for budget audit
    for o in [terrain_obj, rocks_obj, sakura_a, sakura_b, sakura_far] + all_woodland_protos:
        o.data.calc_loop_triangles()
        print(f"MESH {o.name}: {len(o.data.loop_triangles)} tris, {len(o.data.vertices)} verts")

    # Print exact Sakura terrain elevations for ToriiCorridorScene.tsx alignment!
    elevs = []
    for g in range(13):
        gy = g * 10.0
        elevs.append((round(eval_terrain_z(5.45, gy + 2.2), 3), round(eval_terrain_z(-5.45, gy + 3.0), 3)))
    print("SAKURA_BASE_Y:", elevs)

def load_baked_atlas_image(name, filepath, colorspace="sRGB"):
    old = bpy.data.images.get(name)
    if old is not None:
        bpy.data.images.remove(old)
    img = bpy.data.images.load(filepath, check_existing=False)
    img.name = name
    img.colorspace_settings.name = colorspace
    img.pack()
    return img


def run_trees_upgrade():
    """
    Section 6 Botanical Tree Upgrade — strictly touches ONLY Sakura & Woodland trees + shrubs,
    leaving Torii Gate, Stone Lantern, Tamagaki Fence, Terrain, Rocks, and frontend/src/** untouched!
    Uses the Blender-baked prototype branch atlases generated by prototype_branches.py.
    """
    # Clear ONLY tree collections + shrub prototypes (keep 01_Torii_Gate, 02_Stone_Lantern, 04_Shrine_Terrain, ShrineRocks_Hero!)
    for cname in ("05_Woodland_Trees", "05b_Woodland_Layout_Preview", "03_Sakura_Trees"):
        old_col = bpy.data.collections.get(cname)
        if old_col is not None:
            for obj in list(old_col.objects):
                bpy.data.objects.remove(obj, do_unlink=True)
    rocks_col = bpy.data.collections.get("06_Rocks_And_Shrubs")
    if rocks_col is not None:
        for obj in list(rocks_col.objects):
            if obj.name.startswith("Shrub_"):
                bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.orphans_purge(do_recursive=True)

    # 1. Load validated baked botanical atlases + calibrated roughness maps
    w_d = load_baked_atlas_image("WoodlandAtlas_Diff", os.path.join(ATLAS_DIR, "woodland_atlas_diff.png"), "sRGB")
    w_r = load_baked_atlas_image("WoodlandAtlas_Rough", os.path.join(ATLAS_DIR, "woodland_atlas_rough.jpg"), "Non-Color")
    s_d = load_baked_atlas_image("SakuraAtlas_Diff", os.path.join(ATLAS_DIR, "sakura_atlas_diff.png"), "sRGB")
    s_r = load_baked_atlas_image("SakuraAtlas_Rough", os.path.join(ATLAS_DIR, "sakura_atlas_rough.jpg"), "Non-Color")

    woodland_mat = make_pbr_material("WoodlandFoliageAtlasPBR", w_d, None, w_r, alpha_clip=True, alpha_cutoff=0.42, double_sided=True, use_vcol=True, roughness_mult=1.0)
    sakura_mat = make_pbr_material("SakuraTreeAtlasPBR", s_d, None, s_r, alpha_clip=True, alpha_cutoff=0.40, double_sided=True, use_vcol=True, roughness_mult=1.0)

    # 2. Rebuild 3 Woodland Tree Prototypes + Far Variants + 2 Low Shrubs
    woodland_specs, _rock_specs, shrub_specs = generate_environment_layout()
    get_or_create_collection("05_Woodland_Trees", clear=True)
    protos = {
        "leaning":        build_woodland_tree_prototype("WoodlandTree_Leaning", woodland_mat, "leaning", 401, is_far=False),
        "tall_cedar":     build_woodland_tree_prototype("WoodlandTree_TallCedar", woodland_mat, "tall_cedar", 402, is_far=False),
        "wide_oak":       build_woodland_tree_prototype("WoodlandTree_WideCanopy", woodland_mat, "wide_oak", 403, is_far=False),
        "leaning_far":    build_woodland_tree_prototype("WoodlandTree_Leaning_Far", woodland_mat, "leaning", 411, is_far=True),
        "tall_cedar_far": build_woodland_tree_prototype("WoodlandTree_TallCedar_Far", woodland_mat, "tall_cedar", 412, is_far=True),
        "wide_oak_far":   build_woodland_tree_prototype("WoodlandTree_WideCanopy_Far", woodland_mat, "wide_oak", 413, is_far=True),
    }
    shrub_protos = {
        "azalea": build_low_shrub_prototype("Shrub_Azalea_Proto", woodland_mat, kind="azalea", seed=501),
        "fern":   build_low_shrub_prototype("Shrub_Fern_Proto", woodland_mat, kind="fern", seed=502),
    }
    place_blender_woodland_instances(protos, shrub_protos, woodland_specs, shrub_specs)

    all_woodland_protos = list(protos.values()) + list(shrub_protos.values())
    export_objects_glb(all_woodland_protos, "shrine-woodland-lod0.glb", image_quality=74, reset_origin=True)

    for idx, po in enumerate(all_woodland_protos):
        po.location = (60.0 + idx * 10.0, 0.0, 0.0)
        po.hide_viewport = True
        po.hide_render = True

    # 3. Rebuild Hero A, Hero B & Far Sakura Trees
    sakura_a = build_sakura_tree_v2("SakuraTree_HeroA", sakura_mat, seed=101, style="hero_a")
    sakura_b = build_sakura_tree_v2("SakuraTree_HeroB", sakura_mat, seed=207, style="hero_b")
    sakura_far = build_sakura_tree_v2("SakuraTree_FarLOD", sakura_mat, seed=313, style="far")

    sakura_a.location = (5.45, 2.2, eval_terrain_z(5.45, 2.2))
    sakura_b.location = (-5.45, 3.0, eval_terrain_z(-5.45, 3.0))
    sakura_b.rotation_euler = (0.0, 0.0, math.pi)
    sakura_far.location = (50.0, 0.0, 0.0)
    sakura_far.hide_viewport = True
    sakura_far.hide_render = True

    export_objects_glb([sakura_a], "sakura-tree-lod0.glb", image_quality=76, reset_origin=True)
    export_objects_glb([sakura_b], "sakura-tree-b-lod0.glb", export_materials_mode='PLACEHOLDER', reset_origin=True)
    export_objects_glb([sakura_far], "sakura-tree-lod1.glb", export_materials_mode='PLACEHOLDER', reset_origin=True)

    # 4. Print geometry audit
    for o in [sakura_a, sakura_b, sakura_far] + all_woodland_protos:
        o.data.calc_loop_triangles()
        print(f"MESH {o.name}: {len(o.data.loop_triangles)} tris, {len(o.data.vertices)} verts")

    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print(f"Saved upgraded editable Blender source: {BLEND_PATH}")


if __name__ == "__main__":
    run_trees_upgrade()
