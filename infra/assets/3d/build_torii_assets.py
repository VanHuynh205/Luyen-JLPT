"""
Blender 5.3 procedural + Poly Haven PBR asset pipeline for Luyen_JLPTN4 3D Torii Corridor.
Builds editable source collections, bakes Poly Haven PBR atlases, saves torii-corridor-source.blend,
and exports runtime GLB models to frontend/public/assets/3d/models/.
"""

import math
import os
import random
import shutil
import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector, Euler

REPO_ROOT = r"C:\Users\admin\code\Luyen_JLPTN4"
SRC_DIR = os.path.join(REPO_ROOT, "infra", "assets", "3d")
POLYHAVEN_DIR = os.path.join(SRC_DIR, "textures", "polyhaven")
ATLAS_DIR = os.path.join(SRC_DIR, "textures", "atlases")
BLEND_PATH = os.path.join(SRC_DIR, "torii-corridor-source.blend")
OUT_MODELS_DIR = os.path.join(REPO_ROOT, "frontend", "public", "assets", "3d", "models")

os.makedirs(POLYHAVEN_DIR, exist_ok=True)
os.makedirs(ATLAS_DIR, exist_ok=True)
os.makedirs(OUT_MODELS_DIR, exist_ok=True)


# ---------------------------------------------------------------------------
# 1. Image / NumPy utilities for Poly Haven PBR Atlas baking
# ---------------------------------------------------------------------------

def archive_polyhaven_images():
    """Copy imported Poly Haven images into repo infra/assets/3d/textures/polyhaven/ and repath."""
    for img in list(bpy.data.images):
        if not img.filepath:
            continue
        src = bpy.path.abspath(img.filepath)
        if not os.path.isfile(src):
            continue
        if os.path.normcase(os.path.dirname(src)) == os.path.normcase(POLYHAVEN_DIR):
            continue
        if "polyhaven" in src.lower() or any(
            k in img.name for k in ("sakura_bark", "dark_wood", "gravel_concrete_04", "forest_leaves_02", "mossy_rock")
        ):
            dst = os.path.join(POLYHAVEN_DIR, os.path.basename(src))
            if not os.path.isfile(dst):
                shutil.copy2(src, dst)
            img.filepath = dst
            img.reload()


def load_image_array(name_prefix, target_w=512, target_h=512):
    """Read a bpy.data.images entry (by name prefix) as float32 (H, W, 4) array resized cleanly."""
    img = bpy.data.images.get(name_prefix)
    if img is None:
        for candidate in bpy.data.images:
            if candidate.name.startswith(name_prefix):
                img = candidate
                break
    if img is None:
        # Fallback: load from archived polyhaven folder
        for fname in os.listdir(POLYHAVEN_DIR):
            if fname.lower().startswith(name_prefix.lower()):
                img = bpy.data.images.load(os.path.join(POLYHAVEN_DIR, fname), check_existing=True)
                break
    if img is None:
        raise RuntimeError(f"Missing Poly Haven image: {name_prefix}")

    w, h = img.size[0], img.size[1]
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    arr = buf.reshape((h, w, 4))

    if w != target_w or h != target_h:
        # Box/bilinear downsample via coordinate sampling
        ys = np.linspace(0, h - 1, target_h)
        xs = np.linspace(0, w - 1, target_w)
        y0 = np.floor(ys).astype(np.int32)
        x0 = np.floor(xs).astype(np.int32)
        y1 = np.minimum(y0 + 1, h - 1)
        x1 = np.minimum(x0 + 1, w - 1)
        wy = (ys - y0)[:, None, None]
        wx = (xs - x0)[None, :, None]
        top = arr[y0][:, x0] * (1.0 - wx) + arr[y0][:, x1] * wx
        bot = arr[y1][:, x0] * (1.0 - wx) + arr[y1][:, x1] * wx
        arr = top * (1.0 - wy) + bot * wy
    return np.clip(arr, 0.0, 1.0)


def save_array_as_image(arr, name, filepath, fmt="JPEG", quality=84, colorspace="sRGB"):
    """Write float32 (H, W, 4) array to disk and return linked bpy.types.Image."""
    h, w, _ = arr.shape
    old = bpy.data.images.get(name)
    if old is not None:
        bpy.data.images.remove(old)

    img = bpy.data.images.new(name, width=w, height=h, alpha=(fmt == "PNG"), float_buffer=False)
    img.colorspace_settings.name = colorspace
    flat = np.clip(arr, 0.0, 1.0).astype(np.float32).ravel()
    img.pixels.foreach_set(flat)

    scene = bpy.context.scene
    prev_fmt = scene.render.image_settings.file_format
    prev_cm = scene.render.image_settings.color_mode
    prev_q = scene.render.image_settings.quality
    prev_comp = scene.render.image_settings.compression
    try:
        scene.render.image_settings.file_format = fmt
        scene.render.image_settings.color_mode = "RGBA" if fmt == "PNG" else "RGB"
        if fmt == "JPEG":
            scene.render.image_settings.quality = quality
        elif fmt == "PNG":
            scene.render.image_settings.compression = 95
        img.filepath_raw = filepath
        img.file_format = fmt
        img.save_render(filepath) if False else img.save()
    finally:
        scene.render.image_settings.file_format = prev_fmt
        scene.render.image_settings.color_mode = prev_cm
        scene.render.image_settings.quality = prev_q
        scene.render.image_settings.compression = prev_comp

    # Reload from saved file so glTF exporter uses exact compressed JPG/PNG bytes
    bpy.data.images.remove(img)
    loaded = bpy.data.images.load(filepath, check_existing=False)
    loaded.name = name
    loaded.colorspace_settings.name = colorspace
    return loaded


def linear_to_srgb(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 1e-7), 1.0 / 2.4) - 0.055)


def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, np.power(np.maximum((c + 0.055) / 1.055, 1e-7), 2.4))


def scale_normal(nor_arr, strength):
    """Attenuate an OpenGL normal map (0..1) around (0.5, 0.5, 1.0)."""
    out = nor_arr.copy()
    nx = (out[..., 0] * 2.0 - 1.0) * strength
    ny = (out[..., 1] * 2.0 - 1.0) * strength
    nz = np.sqrt(np.clip(1.0 - nx * nx - ny * ny, 0.01, 1.0))
    out[..., 0] = nx * 0.5 + 0.5
    out[..., 1] = ny * 0.5 + 0.5
    out[..., 2] = nz * 0.5 + 0.5
    out[..., 3] = 1.0
    return out


# ---------------------------------------------------------------------------
# 2. Build PBR Atlases from Poly Haven + Botanical Sakura Sprigs
# ---------------------------------------------------------------------------

def build_torii_atlas():
    """
    512x512 PBR Atlas for Torii Gate (1 draw call, 4 distinct physical materials):
      - Left half   u=[0.00..0.50], v=[0.00..1.00]: Vermilion lacquered wood (dark_wood grain)
      - Top-Right   u=[0.50..1.00], v=[0.50..1.00]: Satin black cap & nemaki sleeve
      - Bot-Right-L u=[0.50..0.75], v=[0.00..0.50]: Granular granite stone base (gravel_concrete_04)
      - Bot-Right-R u=[0.75..1.00], v=[0.00..0.50]: Dark bronze-urushi + antique gold plaque bezel
    """
    S = 512
    diff = np.ones((S, S, 4), dtype=np.float32)
    nor = np.zeros((S, S, 4), dtype=np.float32)
    nor[..., 0] = 0.5
    nor[..., 1] = 0.5
    nor[..., 2] = 1.0
    nor[..., 3] = 1.0
    rough = np.full((S, S, 4), 0.5, dtype=np.float32)
    rough[..., 3] = 1.0

    # Load Poly Haven dark_wood & gravel_concrete_04
    wood_d = load_image_array("dark_wood_Diffuse", 512, 512)
    wood_n = load_image_array("dark_wood_nor_gl", 512, 512)
    wood_r = load_image_array("dark_wood_Rough", 512, 512)

    stone_d = load_image_array("gravel_concrete_04_Diffuse", 256, 256)
    stone_n = load_image_array("gravel_concrete_04_nor_gl", 256, 256)
    stone_r = load_image_array("gravel_concrete_04_Rough", 256, 256)

    # Rotate wood grain vertically along V (pillars run vertical)
    wood_d_v = np.transpose(wood_d, (1, 0, 2))
    wood_n_v = np.transpose(wood_n, (1, 0, 2))
    wood_r_v = np.transpose(wood_r, (1, 0, 2))

    # --- Region A: Vermilion Lacquered Wood (left half x=0..256, y=0..512) ---
    wd = wood_d_v[:, :256, :]
    lum = 0.299 * wd[..., 0] + 0.587 * wd[..., 1] + 0.114 * wd[..., 2]
    lum_norm = (lum - lum.mean()) / (lum.std() + 1e-5)
    # Subtle natural variation across painted shrine wood (warm vermilion-red like reference photo)
    v_grad = np.linspace(0.92, 1.03, S, dtype=np.float32)[:, None]
    grain_mod = np.clip(1.0 + lum_norm * 0.055, 0.88, 1.10) * v_grad
    # Rich shrine vermilion in sRGB: ~(0.77, 0.21, 0.085)
    diff[:, :256, 0] = np.clip(0.76 * grain_mod, 0.0, 1.0)
    diff[:, :256, 1] = np.clip(0.205 * grain_mod, 0.0, 1.0)
    diff[:, :256, 2] = np.clip(0.082 * grain_mod, 0.0, 1.0)
    nor[:, :256, :] = scale_normal(wood_n_v[:, :256, :], 0.34)
    # Subtle lacquer roughness variation: 0.36..0.52
    wr = wood_r_v[:, :256, 0]
    wr_n = (wr - wr.min()) / (wr.max() - wr.min() + 1e-5)
    r_verm = 0.35 + wr_n * 0.17
    rough[:, :256, 0] = r_verm
    rough[:, :256, 1] = r_verm
    rough[:, :256, 2] = r_verm

    # --- Region B: Satin Black Kasagi & Nemaki Sleeve (top-right x=256..512, y=256..512) ---
    # Smooth satin black lacquer/iron with subtle fine vertical grain (no horizontal streaks!)
    wd_b = wood_d_v[256:, 256:, :]
    lum_b = 0.299 * wd_b[..., 0] + 0.587 * wd_b[..., 1] + 0.114 * wd_b[..., 2]
    lum_bn = (lum_b - lum_b.mean()) / (lum_b.std() + 1e-5)
    mod_b = np.clip(1.0 + lum_bn * 0.04, 0.92, 1.08)
    diff[256:, 256:, 0] = np.clip(0.105 * mod_b, 0.0, 1.0)
    diff[256:, 256:, 1] = np.clip(0.110 * mod_b, 0.0, 1.0)
    diff[256:, 256:, 2] = np.clip(0.122 * mod_b, 0.0, 1.0)
    nor[256:, 256:, :] = scale_normal(wood_n_v[256:, 256:, :], 0.10)
    wr_b = wood_r_v[256:, 256:, 0]
    wr_bn = (wr_b - wr_b.min()) / (wr_b.max() - wr_b.min() + 1e-5)
    r_blk = 0.26 + wr_bn * 0.14
    rough[256:, 256:, 0] = r_blk
    rough[256:, 256:, 1] = r_blk
    rough[256:, 256:, 2] = r_blk

    # --- Region C: Weathered Cool-Grey Granite Base (bot-right-left x=256..384, y=0..256) ---
    sd = stone_d[:, :128, :]
    sd_lum = 0.299 * sd[..., 0] + 0.587 * sd[..., 1] + 0.114 * sd[..., 2]
    # Cool neutral shrine granite (desaturated from warm gravel) + slight moss near bottom
    moss_v = np.linspace(0.84, 1.0, 256, dtype=np.float32)[:, None]
    diff[:256, 256:384, 0] = np.clip((sd_lum * 0.72 + sd[..., 0] * 0.28) * 0.90 * moss_v, 0.0, 1.0)
    diff[:256, 256:384, 1] = np.clip((sd_lum * 0.72 + sd[..., 1] * 0.28) * 0.92 * moss_v + (1.0 - moss_v) * 0.04, 0.0, 1.0)
    diff[:256, 256:384, 2] = np.clip((sd_lum * 0.74 + sd[..., 2] * 0.26) * 0.90 * moss_v, 0.0, 1.0)
    nor[:256, 256:384, :] = scale_normal(stone_n[:, :128, :], 0.80)
    sr = np.clip(0.82 + stone_r[:, :128, 0] * 0.16, 0.82, 0.96)
    rough[:256, 256:384, 0] = sr
    rough[:256, 256:384, 1] = sr
    rough[:256, 256:384, 2] = sr

    # --- Region D: Plaque Frame (bot-right-right x=384..512, y=0..256) ---
    # Lower half (y=0..128): dark urushi bronze-black frame; Upper half (y=128..256): antique gold trim
    diff[:128, 384:512, 0] = 0.11
    diff[:128, 384:512, 1] = 0.095
    diff[:128, 384:512, 2] = 0.085
    rough[:128, 384:512, :3] = 0.34

    diff[128:256, 384:512, 0] = 0.78
    diff[128:256, 384:512, 1] = 0.62
    diff[128:256, 384:512, 2] = 0.28
    rough[128:256, 384:512, :3] = 0.30

    img_d = save_array_as_image(diff, "ToriiAtlas_Diff", os.path.join(ATLAS_DIR, "torii_atlas_diff.jpg"), "JPEG", 86, "sRGB")
    img_n = save_array_as_image(nor, "ToriiAtlas_Nor", os.path.join(ATLAS_DIR, "torii_atlas_nor.jpg"), "JPEG", 84, "Non-Color")
    img_r = save_array_as_image(rough, "ToriiAtlas_Rough", os.path.join(ATLAS_DIR, "torii_atlas_rough.jpg"), "JPEG", 84, "Non-Color")
    return img_d, img_n, img_r


def build_lantern_stone_textures():
    """384x384 weathered granular shrine granite from Poly Haven gravel_concrete_04 + subtle lichen/moss."""
    S = 384
    st_d = load_image_array("gravel_concrete_04_Diffuse", S, S)
    st_n = load_image_array("gravel_concrete_04_nor_gl", S, S)
    st_r = load_image_array("gravel_concrete_04_Rough", S, S)
    ms_d = load_image_array("mossy_rock_Diffuse", S, S)

    # Neutral granular carved shrine granite + 16% weathered mossy stone variation
    lum = 0.299 * st_d[..., 0] + 0.587 * st_d[..., 1] + 0.114 * st_d[..., 2]
    diff = np.ones((S, S, 4), dtype=np.float32)
    diff[..., 0] = np.clip((lum * 0.45 + st_d[..., 0] * 0.40) + ms_d[..., 0] * 0.15, 0.0, 1.0)
    diff[..., 1] = np.clip((lum * 0.44 + st_d[..., 1] * 0.40) + ms_d[..., 1] * 0.17, 0.0, 1.0)
    diff[..., 2] = np.clip((lum * 0.45 + st_d[..., 2] * 0.40) + ms_d[..., 2] * 0.13, 0.0, 1.0)

    nor = scale_normal(st_n, 0.92)
    r_val = np.clip(0.78 + st_r[..., 0] * 0.20, 0.80, 0.97)
    rough = np.ones((S, S, 4), dtype=np.float32)
    rough[..., 0] = r_val
    rough[..., 1] = r_val
    rough[..., 2] = r_val

    img_d = save_array_as_image(diff, "LanternStone_Diff", os.path.join(ATLAS_DIR, "lantern_stone_diff.jpg"), "JPEG", 82, "sRGB")
    img_n = save_array_as_image(nor, "LanternStone_Nor", os.path.join(ATLAS_DIR, "lantern_stone_nor.jpg"), "JPEG", 80, "Non-Color")
    img_r = save_array_as_image(rough, "LanternStone_Rough", os.path.join(ATLAS_DIR, "lantern_stone_rough.jpg"), "JPEG", 80, "Non-Color")
    return img_d, img_n, img_r


def _draw_segment(canvas, x0, y0, x1, y1, r0, r1, color):
    """Draw a tapered dark twig segment on RGBA float canvas (H, W, 4)."""
    H, W, _ = canvas.shape
    minx = max(0, int(min(x0, x1) - max(r0, r1) - 2))
    maxx = min(W - 1, int(max(x0, x1) + max(r0, r1) + 2))
    miny = max(0, int(min(y0, y1) - max(r0, r1) - 2))
    maxy = min(H - 1, int(max(y0, y1) + max(r0, r1) + 2))
    if minx >= maxx or miny >= maxy:
        return
    yy, xx = np.mgrid[miny:maxy + 1, minx:maxx + 1]
    dx = x1 - x0
    dy = y1 - y0
    l2 = dx * dx + dy * dy + 1e-6
    t = np.clip(((xx - x0) * dx + (yy - y0) * dy) / l2, 0.0, 1.0)
    px = x0 + t * dx
    py = y0 + t * dy
    dist = np.hypot(xx - px, yy - py)
    rad = r0 * (1.0 - t) + r1 * t
    alpha = np.clip((rad - dist + 0.9) / 1.4, 0.0, 1.0)
    patch = canvas[miny:maxy + 1, minx:maxx + 1]
    a_out = alpha + patch[..., 3] * (1.0 - alpha)
    for c in range(3):
        patch[..., c] = np.where(
            a_out > 1e-5,
            (color[c] * alpha + patch[..., c] * patch[..., 3] * (1.0 - alpha)) / np.maximum(a_out, 1e-5),
            patch[..., c],
        )
    patch[..., 3] = a_out


def _draw_sakura_flower(canvas, cx, cy, radius, angle0, tint_shift, rng):
    """Draw a realistic 5-petal notched Japanese sakura blossom with soft pink gradient & stamen center."""
    H, W, _ = canvas.shape
    pad = int(radius * 1.45) + 3
    minx = max(0, int(cx - pad))
    maxx = min(W - 1, int(cx + pad))
    miny = max(0, int(cy - pad))
    maxy = min(H - 1, int(cy + pad))
    if minx >= maxx or miny >= maxy:
        return

    yy, xx = np.mgrid[miny:maxy + 1, minx:maxx + 1]
    dx = (xx - cx) / radius
    dy = (yy - cy) / radius
    r = np.hypot(dx, dy)
    ang = np.arctan2(dy, dx) - angle0

    # 5-petal rose curve with characteristic sakura notch at petal tip
    petal_phase = ((ang * 5.0 / (2.0 * math.pi)) % 1.0) * 2.0 - 1.0  # -1..1 per petal
    abs_p = np.abs(petal_phase)
    # Rounded lobe tapering at base + gentle V-notch at tip (abs_p near 0)
    lobe = np.cos(abs_p * math.pi * 0.48) ** 0.72
    notch = 1.0 - 0.22 * np.exp(-((abs_p / 0.14) ** 2))
    petal_edge = np.clip(lobe * notch, 0.0, 1.0) * 1.05
    # Slight gap between petals near center
    alpha = np.clip((petal_edge - r) * (radius * 0.55) + 0.5, 0.0, 1.0)
    # Ensure solid core
    core_mask = np.clip((0.28 - r) * (radius * 0.65) + 0.5, 0.0, 1.0)
    alpha = np.maximum(alpha, core_mask)

    # Color: pale sakura white-pink outer petals, warmer rosy-pink heart, golden-rose stamens
    center_blush = np.exp(-((r / 0.42) ** 2))
    base_r = np.clip(0.995 - tint_shift * 0.025, 0.90, 1.0)
    base_g = np.clip(0.935 - tint_shift * 0.105 - center_blush * 0.26, 0.58, 0.98)
    base_b = np.clip(0.955 - tint_shift * 0.075 - center_blush * 0.18, 0.68, 0.99)

    # Subtle radial petal shading (highlights on top-left petals)
    light_mod = 0.94 + 0.08 * np.clip((dx * -0.5 + dy * 0.7), -1.0, 1.0)
    col_r = np.clip(base_r * light_mod, 0.0, 1.0)
    col_g = np.clip(base_g * light_mod, 0.0, 1.0)
    col_b = np.clip(base_b * light_mod, 0.0, 1.0)

    # Tiny warm pink-gold stamen dots around center
    stamen_r = np.exp(-(((r - 0.15) / 0.08) ** 2)) * (0.5 + 0.5 * np.cos(ang * 10.0))
    col_r = col_r * (1.0 - stamen_r * 0.35) + 0.95 * (stamen_r * 0.35)
    col_g = col_g * (1.0 - stamen_r * 0.45) + 0.62 * (stamen_r * 0.45)
    col_b = col_b * (1.0 - stamen_r * 0.55) + 0.38 * (stamen_r * 0.55)

    patch = canvas[miny:maxy + 1, minx:maxx + 1]
    a_out = alpha + patch[..., 3] * (1.0 - alpha)
    denom = np.maximum(a_out, 1e-5)
    patch[..., 0] = (col_r * alpha + patch[..., 0] * patch[..., 3] * (1.0 - alpha)) / denom
    patch[..., 1] = (col_g * alpha + patch[..., 1] * patch[..., 3] * (1.0 - alpha)) / denom
    patch[..., 2] = (col_b * alpha + patch[..., 2] * patch[..., 3] * (1.0 - alpha)) / denom
    patch[..., 3] = a_out


def _draw_young_leaf(canvas, cx, cy, length, width, angle, tone=0.0):
    """Draw a pointed spring young green sakura leaf with subtle midrib."""
    H, W, _ = canvas.shape
    pad = int(max(length, width) * 1.2) + 3
    minx = max(0, int(cx - pad))
    maxx = min(W - 1, int(cx + pad))
    miny = max(0, int(cy - pad))
    maxy = min(H - 1, int(cy + pad))
    if minx >= maxx or miny >= maxy:
        return

    yy, xx = np.mgrid[miny:maxy + 1, minx:maxx + 1]
    ca, sa = math.cos(-angle), math.sin(-angle)
    rx = (xx - cx) * ca - (yy - cy) * sa
    ry = (xx - cx) * sa + (yy - cy) * ca

    u = rx / length  # -1..1 along leaf
    half_w = np.clip(np.sin(np.clip((u + 1.0) * 0.5, 0.0, 1.0) * math.pi) ** 0.85, 0.0, 1.0) * width
    dist = np.abs(ry) - half_w
    in_len = (u >= -1.0) & (u <= 1.0)
    alpha = np.where(in_len, np.clip(-dist * 0.7 + 0.5, 0.0, 1.0), 0.0)

    midrib = np.exp(-((ry / (width * 0.14 + 0.5)) ** 2)) * 0.12
    # Fresh spring sakura green-olive-bronze leaf
    lr = np.clip(0.42 + tone * 0.12 + midrib, 0.25, 0.65)
    lg = np.clip(0.59 + tone * 0.10 + midrib * 0.8, 0.42, 0.78)
    lb = np.clip(0.24 + tone * 0.05, 0.16, 0.36)

    patch = canvas[miny:maxy + 1, minx:maxx + 1]
    a_out = alpha + patch[..., 3] * (1.0 - alpha)
    denom = np.maximum(a_out, 1e-5)
    patch[..., 0] = (lr * alpha + patch[..., 0] * patch[..., 3] * (1.0 - alpha)) / denom
    patch[..., 1] = (lg * alpha + patch[..., 1] * patch[..., 3] * (1.0 - alpha)) / denom
    patch[..., 2] = (lb * alpha + patch[..., 2] * patch[..., 3] * (1.0 - alpha)) / denom
    patch[..., 3] = a_out


def build_sakura_atlas():
    """
    768x768 Unified Sakura PBR Atlas (1 draw call per tree variant!):
      - Top 40%    (y=460..768, v=0.60..1.00, alpha=1.0): Poly Haven sakura_bark (real Japanese cherry bark!)
      - Bottom 58% (y=0..448,   v=0.00..0.583, RGBA cutout): 2x2 grid of 4 airy botanical sakura sprig clusters
        with dark twigs, 5-petal pale-pink & white cherry blossoms, blush buds, and fresh spring leaves!
    """
    S = 768
    bark_h = 308  # top rows y=460..768
    diff = np.zeros((S, S, 4), dtype=np.float32)

    # Load Poly Haven sakura_bark for top strip
    bark_d = load_image_array("sakura_bark_Diffuse", S, bark_h)
    bark_n = load_image_array("sakura_bark_nor_gl", S, bark_h)
    bark_r = load_image_array("sakura_bark_Rough", S, bark_h)

    # Rich natural dark-brown cherry bark with visible horizontal lenticel bands
    diff[S - bark_h:, :, :3] = np.clip(bark_d[..., :3] * 0.92, 0.0, 1.0)
    diff[S - bark_h:, :, 3] = 1.0

    # Paint 4 distinct airy botanical cherry-blossom & leaf sprig tiles in y=0..448 (2x2 grid: 384x224 each)
    rng = random.Random(20261210)
    tile_w, tile_h = 384, 224

    for tile_idx in range(4):
        tx = (tile_idx % 2) * tile_w
        ty = (tile_idx // 2) * tile_h
        sub = np.zeros((tile_h, tile_w, 4), dtype=np.float32)

        # Anchor twig at bottom-center-left branching organically upward & outward (slender warm cherry twigs)
        root_x = tile_w * (0.48 + rng.uniform(-0.08, 0.08))
        root_y = 14.0
        twig_col = (0.31, 0.21, 0.17)

        tips = []
        n_main = 4 if tile_idx < 3 else 3
        for b in range(n_main):
            ang = math.radians(32 + b * (116.0 / max(1, n_main - 1)) + rng.uniform(-12, 12))
            length = rng.uniform(95, 148)
            mx = root_x + math.cos(ang) * length * 0.52 + rng.uniform(-14, 14)
            my = root_y + math.sin(ang) * length * 0.52 + rng.uniform(-8, 10)
            ex = np.clip(root_x + math.cos(ang) * length, 36, tile_w - 36)
            ey = np.clip(root_y + math.sin(ang) * length, 44, tile_h - 32)
            _draw_segment(sub, root_x, root_y, mx, my, 2.9, 1.9, twig_col)
            _draw_segment(sub, mx, my, ex, ey, 1.9, 0.9, twig_col)
            tips.append((mx, my, ang, 0.72))
            tips.append((ex, ey, ang, 1.0))

            # Sub-twigs leaving intentional open sky gaps
            for s in range(2):
                s_ang = ang + rng.choice([-1, 1]) * math.radians(rng.uniform(22, 46))
                s_len = rng.uniform(36, 68)
                sx = np.clip(mx + math.cos(s_ang) * s_len, 28, tile_w - 28)
                sy = np.clip(my + math.sin(s_ang) * s_len, 34, tile_h - 26)
                _draw_segment(sub, mx, my, sx, sy, 1.5, 0.8, twig_col)
                tips.append((sx, sy, s_ang, 0.92))

        # Young spring leaves (fresh green buds/leaves tucked near twigs, ~16% proportion like reference photo)
        for (px, py, pang, _) in tips:
            if rng.random() < 0.74:
                la = pang + rng.uniform(-0.9, 0.9)
                lx = px + math.cos(la) * rng.uniform(10, 24)
                ly = py + math.sin(la) * rng.uniform(10, 24)
                _draw_young_leaf(sub, lx, ly, rng.uniform(14, 22), rng.uniform(5.5, 8.2), la, rng.uniform(-0.4, 0.55))

        # Back-layer slightly blush pink blossoms clustered along twigs (leaving gaps between main limbs!)
        for (px, py, pang, weight) in tips:
            n_fl = int(round(rng.uniform(4, 7) * weight))
            for _ in range(n_fl):
                ox = rng.gauss(0, 22)
                oy = rng.gauss(0, 17)
                fx = np.clip(px + ox, 20, tile_w - 20)
                fy = np.clip(py + oy, 20, tile_h - 20)
                rad = rng.uniform(11.5, 19.5)
                _draw_sakura_flower(sub, fx, fy, rad, rng.uniform(0, 6.28), rng.uniform(0.35, 0.95), rng)

        # Front-layer sunlit pale white-pink blossoms & crisp buds
        for (px, py, pang, weight) in tips:
            n_fl = int(round(rng.uniform(3, 5) * weight))
            for _ in range(n_fl):
                ox = rng.gauss(0, 18)
                oy = rng.gauss(0, 14)
                fx = np.clip(px + ox, 20, tile_w - 20)
                fy = np.clip(py + oy, 20, tile_h - 20)
                rad = rng.uniform(10.0, 17.5)
                _draw_sakura_flower(sub, fx, fy, rad, rng.uniform(0, 6.28), rng.uniform(0.0, 0.42), rng)

        diff[ty:ty + tile_h, tx:tx + tile_w, :] = sub

    # Dilate RGB color into transparent margin to prevent dark halo bleeding during mipmapping!
    rgb = diff[:448, :, :3].copy()
    alpha = diff[:448, :, 3].copy()
    filled = alpha > 0.15
    for _ in range(6):
        if np.all(filled):
            break
        # Simple 4-neighbor bleed
        up = np.roll(rgb, 1, axis=0)
        dn = np.roll(rgb, -1, axis=0)
        lt = np.roll(rgb, 1, axis=1)
        rt = np.roll(rgb, -1, axis=1)
        f_up = np.roll(filled, 1, axis=0)
        f_dn = np.roll(filled, -1, axis=0)
        f_lt = np.roll(filled, 1, axis=1)
        f_rt = np.roll(filled, -1, axis=1)
        cnt = f_up.astype(np.float32) + f_dn + f_lt + f_rt
        grow = (~filled) & (cnt > 0)
        if not np.any(grow):
            break
        avg = (up * f_up[..., None] + dn * f_dn[..., None] + lt * f_lt[..., None] + rt * f_rt[..., None]) / np.maximum(cnt[..., None], 1.0)
        rgb = np.where(grow[..., None], avg, rgb)
        filled = filled | grow
    # Fill any remaining empty pixels with soft sakura blush so far mipmaps stay airy pink
    rgb = np.where(filled[..., None], rgb, np.array([0.96, 0.85, 0.88], dtype=np.float32))
    diff[:448, :, :3] = rgb

    # Build matching 512x512 Normal & Roughness maps (bark strip gets real Poly Haven sakura_bark maps!)
    NS = 512
    bark_nh = int(round(NS * (bark_h / S)))
    bark_n512 = load_image_array("sakura_bark_nor_gl", NS, bark_nh)
    bark_r512 = load_image_array("sakura_bark_Rough", NS, bark_nh)

    nor = np.zeros((NS, NS, 4), dtype=np.float32)
    nor[..., 0] = 0.5
    nor[..., 1] = 0.5
    nor[..., 2] = 1.0
    nor[..., 3] = 1.0
    nor[NS - bark_nh:, :, :] = scale_normal(bark_n512, 0.90)

    rough = np.full((NS, NS, 4), 0.72, dtype=np.float32)  # soft velvety matte petals
    rough[..., 3] = 1.0
    br = np.clip(0.75 + bark_r512[..., 0] * 0.22, 0.76, 0.96)
    rough[NS - bark_nh:, :, 0] = br
    rough[NS - bark_nh:, :, 1] = br
    rough[NS - bark_nh:, :, 2] = br

    img_d = save_array_as_image(diff, "SakuraAtlas_Diff", os.path.join(ATLAS_DIR, "sakura_atlas_diff.png"), "PNG", 90, "sRGB")
    img_n = save_array_as_image(nor, "SakuraAtlas_Nor", os.path.join(ATLAS_DIR, "sakura_atlas_nor.jpg"), "JPEG", 80, "Non-Color")
    img_r = save_array_as_image(rough, "SakuraAtlas_Rough", os.path.join(ATLAS_DIR, "sakura_atlas_rough.jpg"), "JPEG", 80, "Non-Color")
    return img_d, img_n, img_r


def build_landscape_atlas():
    """
    384x384 PBR Atlas for Roadside Embankments, Mossy Boulders, Low Shrubs & Distant Forest:
      - Left half   u=[0.00..0.50]: Poly Haven forest_leaves_02 (mossy forest floor & embankments)
      - Top-Right   u=[0.50..1.00], v=[0.50..1.00]: Poly Haven mossy_rock (boulders & stone retaining wall)
      - Bot-Right   u=[0.50..1.00], v=[0.00..0.50]: Soft layered Japanese shrine evergreen foliage texture
    """
    S = 384
    H = S // 2
    diff = np.ones((S, S, 4), dtype=np.float32)
    nor = np.zeros((S, S, 4), dtype=np.float32)
    nor[..., 0] = 0.5
    nor[..., 1] = 0.5
    nor[..., 2] = 1.0
    nor[..., 3] = 1.0
    rough = np.full((S, S, 4), 0.88, dtype=np.float32)
    rough[..., 3] = 1.0

    fg_d = load_image_array("forest_leaves_02_Diffuse", S, S)
    fg_n = load_image_array("forest_leaves_02_nor_gl", S, S)
    fg_r = load_image_array("forest_leaves_02_Rough", S, S)

    mr_d = load_image_array("mossy_rock_Diffuse", H, H)
    mr_n = load_image_array("mossy_rock_nor_gl", H, H)
    mr_r = load_image_array("mossy_rock_Rough", H, H)

    # Left half: mossy forest ground (richer shrine moss green)
    diff[:, :H, 0] = np.clip(fg_d[:, :H, 0] * 0.84, 0.0, 1.0)
    diff[:, :H, 1] = np.clip(fg_d[:, :H, 1] * 0.96, 0.0, 1.0)
    diff[:, :H, 2] = np.clip(fg_d[:, :H, 2] * 0.78, 0.0, 1.0)
    nor[:, :H, :] = scale_normal(fg_n[:, :H, :], 0.80)
    fgr = np.clip(0.84 + fg_r[:, :H, 0] * 0.14, 0.84, 0.98)
    rough[:, :H, :3] = fgr[..., None]

    # Top-Right: mossy boulders
    diff[H:, H:, :3] = mr_d[..., :3]
    nor[H:, H:, :] = scale_normal(mr_n, 0.85)
    mrr = np.clip(0.80 + mr_r[..., 0] * 0.18, 0.80, 0.97)
    rough[H:, H:, :3] = mrr[..., None]

    # Bot-Right: fine mottled Japanese shrine evergreen foliage (soft natural micro-leaf grain, zero big stripes!)
    fol = np.zeros((H, H, 4), dtype=np.float32)
    fol[..., 0] = 0.17
    fol[..., 1] = 0.27
    fol[..., 2] = 0.11
    fol[..., 3] = 1.0
    rng = random.Random(88421)
    # Fine natural foliage speckling & tiny leaves
    for _ in range(950):
        cx = rng.uniform(0, H)
        cy = rng.uniform(0, H)
        ang = rng.uniform(0, 6.28)
        _draw_young_leaf(fol, cx, cy, rng.uniform(3.0, 6.2), rng.uniform(1.8, 3.4), ang, rng.uniform(-0.38, 0.35))
    # Soften contrast slightly so hillside greenery blends harmoniously behind hero cherry blossoms
    diff[:H, H:, :3] = np.clip(fol[..., :3] * 0.88 + fg_d[:H, :H, :3] * 0.14, 0.0, 1.0)
    nor[:H, H:, :] = scale_normal(fg_n[:H, :H, :], 0.35)
    rough[:H, H:, :3] = 0.88

    img_d = save_array_as_image(diff, "LandscapeAtlas_Diff", os.path.join(ATLAS_DIR, "landscape_atlas_diff.jpg"), "JPEG", 80, "sRGB")
    img_n = save_array_as_image(nor, "LandscapeAtlas_Nor", os.path.join(ATLAS_DIR, "landscape_atlas_nor.jpg"), "JPEG", 78, "Non-Color")
    img_r = save_array_as_image(rough, "LandscapeAtlas_Rough", os.path.join(ATLAS_DIR, "landscape_atlas_rough.jpg"), "JPEG", 78, "Non-Color")
    return img_d, img_n, img_r


def make_pbr_material(name, img_d, img_n=None, img_r=None, alpha_clip=False, double_sided=False, use_vcol=True, roughness_mult=1.0, metalness=0.0):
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
        # Blender 5.x glTF exporter emits alphaMode="MASK" when a Math GREATER_THAN node drives Alpha
        math_cut = nt.nodes.new("ShaderNodeMath")
        math_cut.operation = "GREATER_THAN"
        math_cut.inputs[1].default_value = 0.42
        math_cut.location = (0, 60)
        nt.links.new(tex_d.outputs["Alpha"], math_cut.inputs[0])
        nt.links.new(math_cut.outputs["Value"], bsdf.inputs["Alpha"])
        if hasattr(mat, "surface_render_method"):
            mat.surface_render_method = "DITHERED"

    mat.use_backface_culling = not double_sided

    if img_r is not None:
        tex_r = nt.nodes.new("ShaderNodeTexImage")
        tex_r.image = img_r
        tex_r.location = (-360, -40)
        nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    if img_n is not None:
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = img_n
        tex_n.location = (-360, -300)
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.location = (-40, -300)
        nmap.inputs["Strength"].default_value = 1.0
        nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def make_lantern_shoji_material():
    name = "LanternShojiGlow"
    old = bpy.data.materials.get(name)
    if old is not None:
        bpy.data.materials.remove(old)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    # Recessed shaded parchment in daytime (appears dark/hollow inside stone cavity)
    bsdf.inputs["Base Color"].default_value = (0.14, 0.11, 0.085, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.85
    bsdf.inputs["Metallic"].default_value = 0.0
    # Preserves exact emissiveFactor contract checked by ToriiCorridorScene.test.tsx (~0.15, 0.108, 0.042)
    bsdf.inputs["Emission Color"].default_value = (1.0, 0.72, 0.28, 1.0)
    bsdf.inputs["Emission Strength"].default_value = 0.15
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


# ---------------------------------------------------------------------------
# 3. Geometry Helpers (bmesh UV region mapping, smooth normals, vertex color)
# ---------------------------------------------------------------------------

def get_or_create_collection(name):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    else:
        for obj in list(col.objects):
            bpy.data.objects.remove(obj, do_unlink=True)
    return col


def map_faces_uv_box(bm, faces, uv_layer, u0, u1, v0, v1, scale=1.0):
    """Triplanar box UV projection clamped strictly inside atlas cell [u0..u1, v0..v1]."""
    du = u1 - u0
    dv = v1 - v0
    for f in faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                s, t = co.x * scale, co.y * scale
            elif ax >= ay:
                s, t = co.y * scale, co.z * scale
            else:
                s, t = co.x * scale, co.z * scale
            # Ping-pong wrap inside [0,1] to avoid hard seam jumps while staying strictly in cell
            su = abs(((s % 2.0) + 2.0) % 2.0 - 1.0)
            tv = abs(((t % 2.0) + 2.0) % 2.0 - 1.0)
            loop[uv_layer].uv = (u0 + su * du, v0 + tv * dv)


def map_faces_uv_cyl(bm, faces, uv_layer, center_xy, z0, z1, u0, u1, v0, v1):
    """Cylindrical UV mapping inside atlas cell [u0..u1, v0..v1] for smooth pillar wood grain."""
    du = u1 - u0
    dv = v1 - v0
    cx, cy = center_xy
    dz = max(1e-4, z1 - z0)
    for f in faces:
        for loop in f.loops:
            co = loop.vert.co
            ang = math.atan2(co.y - cy, co.x - cx)
            su = abs(ang / math.pi)  # symmetric 0..1 without seam discontinuity
            tv = max(0.0, min(1.0, (co.z - z0) / dz))
            loop[uv_layer].uv = (u0 + su * du, v0 + tv * dv)


def set_faces_vcol(faces, col_layer, rgba):
    for f in faces:
        for loop in f.loops:
            loop[col_layer] = rgba


def add_tapered_cylinder(bm, p0, p1, r0, r1, segs=32, rings=6, smooth=True):
    """Create a smooth tapered cylinder from p0 to p1 with optional intermediate rings."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-6:
        return []
    z_dir = axis.normalized()
    up_ref = Vector((0, 1, 0)) if abs(z_dir.z) > 0.95 else Vector((0, 0, 1))
    x_dir = up_ref.cross(z_dir).normalized()
    y_dir = z_dir.cross(x_dir).normalized()

    ring_verts = []
    for k in range(rings + 1):
        t = k / rings
        c = p0.lerp(p1, t)
        rad = r0 * (1.0 - t) + r1 * t
        rv = []
        for i in range(segs):
            a = 2.0 * math.pi * i / segs
            pos = c + (x_dir * math.cos(a) + y_dir * math.sin(a)) * rad
            rv.append(bm.verts.new(pos))
        ring_verts.append(rv)

    created = []
    for k in range(rings):
        r_lo = ring_verts[k]
        r_hi = ring_verts[k + 1]
        for i in range(segs):
            ni = (i + 1) % segs
            f = bm.faces.new((r_lo[i], r_lo[ni], r_hi[ni], r_hi[i]))
            f.smooth = smooth
            created.append(f)

    # Bottom and top caps
    f_bot = bm.faces.new(list(reversed(ring_verts[0])))
    f_top = bm.faces.new(ring_verts[-1])
    f_bot.smooth = False
    f_top.smooth = False
    created.extend([f_bot, f_top])
    return created


def add_beveled_box(bm, center, size, bevel_w=0.02, bevel_segs=2, rot_euler=None):
    """Add a cleanly beveled box to bmesh and return its faces."""
    sx, sy, sz = size
    mat = Matrix.Translation(center)
    if rot_euler is not None:
        mat = mat @ Euler(rot_euler, 'XYZ').to_matrix().to_4x4()
    mat = mat @ Matrix.Diagonal((sx, sy, sz, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = ret["verts"]
    edges = list({e for v in verts for e in v.link_edges})
    faces_set = {f for v in verts for f in v.link_faces}
    if bevel_w > 0:
        bev = bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=bevel_w,
            offset_type='OFFSET',
            segments=bevel_segs,
            profile=0.5,
            affect='EDGES',
            clamp_overlap=True,
        )
        for g in bev["faces"]:
            faces_set.add(g)
    faces = [f for f in faces_set if f.is_valid]
    for f in faces:
        f.smooth = True
    return faces


# ---------------------------------------------------------------------------
# 4. Model 1: Hero Myojin Torii Gate (Matching Reference Proportions)
# ---------------------------------------------------------------------------

def build_torii_gate(torii_mat):
    col = get_or_create_collection("01_Torii_Gate")
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")

    # Atlas UV bounds (with 1.5% inset padding to eliminate bleed)
    UV_VERM = (0.015, 0.485, 0.015, 0.985)
    UV_BLK = (0.515, 0.985, 0.515, 0.985)
    UV_STONE = (0.515, 0.735, 0.015, 0.485)
    UV_FRAME = (0.765, 0.985, 0.015, 0.235)
    UV_GOLD = (0.765, 0.985, 0.265, 0.485)

    # Pillars: authentic Myojin inward lean (korobi) matching reference photo
    for side in (-1.0, 1.0):
        px_bot = side * 2.48
        px_top = side * 2.34

        # 1. Carved Granite Pedestal (kamebara) z=0.00..0.26 (20-seg smooth cylindrical granite UV)
        f_ped_lo = add_tapered_cylinder(bm, Vector((px_bot, 0, 0.0)), Vector((px_bot, 0, 0.16)), 0.45, 0.42, segs=20, rings=1)
        f_ped_hi = add_tapered_cylinder(bm, Vector((px_bot, 0, 0.15)), Vector((px_bot, 0, 0.26)), 0.42, 0.365, segs=20, rings=1)
        for flist in (f_ped_lo, f_ped_hi):
            map_faces_uv_cyl(bm, flist, uv, (px_bot, 0), 0.0, 0.26, *UV_STONE)
            set_faces_vcol(flist, vcol, (0.92, 0.93, 0.91, 1.0))

        # 2. Satin Black Nemaki Boot Sleeve z=0.24..1.24 (20-seg smooth!)
        p_nb0 = Vector((px_bot, 0, 0.24))
        p_nb1 = Vector((px_bot + (px_top - px_bot) * 0.20, 0, 1.24))
        f_nem = add_tapered_cylinder(bm, p_nb0, p_nb1, 0.355, 0.328, segs=20, rings=1)
        p_nc0 = Vector((px_bot + (px_top - px_bot) * 0.195, 0, 1.21))
        p_nc1 = Vector((px_bot + (px_top - px_bot) * 0.208, 0, 1.27))
        f_nem_cap = add_tapered_cylinder(bm, p_nc0, p_nc1, 0.342, 0.312, segs=20, rings=1)
        for flist in (f_nem, f_nem_cap):
            map_faces_uv_cyl(bm, flist, uv, (px_bot, 0), 0.24, 1.27, *UV_BLK)
            set_faces_vcol(flist, vcol, (1.0, 1.0, 1.0, 1.0))

        # 3. Tapered Vermilion Lacquered Pillar (hashira) z=1.22..5.16 (20-seg smooth!)
        p_h0 = Vector((px_bot + (px_top - px_bot) * 0.19, 0, 1.22))
        p_h1 = Vector((px_top, 0, 5.16))
        f_hash = add_tapered_cylinder(bm, p_h0, p_h1, 0.315, 0.248, segs=20, rings=2)
        map_faces_uv_cyl(bm, f_hash, uv, (px_bot, 0), 1.22, 5.16, *UV_VERM)
        for f in f_hash:
            for loop in f.loops:
                z = loop.vert.co.z
                shade = 0.88 + 0.12 * min(1.0, max(0.0, (z - 1.22) / 1.2))
                if z > 4.75:
                    shade *= 0.90
                loop[vcol] = (shade, shade, shade, 1.0)

        # 4. Pillar Top Ring Collar (daiwa) at pillar-shimaki joint
        f_daiwa = add_tapered_cylinder(bm, Vector((px_top, 0, 4.98)), Vector((px_top, 0, 5.16)), 0.285, 0.295, segs=20, rings=1)
        map_faces_uv_cyl(bm, f_daiwa, uv, (px_top, 0), 4.98, 5.16, *UV_VERM)
        set_faces_vcol(f_daiwa, vcol, (0.86, 0.86, 0.86, 1.0))

        # 5. Distinct Nuki-Pillar Joint Collar & Kusabi Wedges (clear architectural joinery!)
        px_nuki = px_bot + (px_top - px_bot) * ((4.24 - 0.0) / 5.16)
        f_wedge = add_beveled_box(bm, Vector((px_nuki, 0.0, 4.24)), (0.72, 0.44, 0.46), bevel_w=0.025, bevel_segs=1)
        map_faces_uv_box(bm, f_wedge, uv, *UV_VERM, scale=0.6)
        set_faces_vcol(f_wedge, vcol, (0.84, 0.84, 0.84, 1.0))
        f_pin = add_beveled_box(bm, Vector((px_nuki, 0.0, 4.24)), (0.80, 0.30, 0.12), bevel_w=0.015, bevel_segs=1)
        map_faces_uv_box(bm, f_pin, uv, *UV_BLK, scale=0.8)
        set_faces_vcol(f_pin, vcol, (1.0, 1.0, 1.0, 1.0))

    # 6. Lower Crossbeam (nuki) z=4.24, spanning x=-3.62..+3.62
    f_nuki = add_beveled_box(bm, Vector((0, 0, 4.24)), (7.24, 0.28, 0.38), bevel_w=0.028, bevel_segs=1)
    map_faces_uv_box(bm, f_nuki, uv, *UV_VERM, scale=0.35)
    set_faces_vcol(f_nuki, vcol, (0.96, 0.96, 0.96, 1.0))

    # 7. Gently Curved Upper Beam (shimaki - vermilion) & Overhanging Curved Roof Cap (kasagi - satin black)
    def build_curved_beam(half_span, z_base, height, depth_bot, depth_top, tip_lift, tip_flare, uv_rect, vcol_rgba, segs_x=18):
        rings = []
        for i in range(segs_x + 1):
            u_param = (i / segs_x) * 2.0 - 1.0  # -1..1
            au = abs(u_param)
            x = u_param * half_span
            # Smooth upward curve accelerating near outer wings (authentic Myojin sori!)
            curve_z = tip_lift * (au ** 2.45)
            # Slight outward wing bevel taper
            h_loc = height * (1.0 + 0.18 * (au ** 2.2))
            x_top = x + math.copysign(tip_flare * (au ** 2.2), u_param)
            zb = z_base + curve_z
            zt = zb + h_loc
            db = depth_bot * 0.5
            dt = depth_top * 0.5
            # 4 corners of cross-section with chamfered top shoulders (6-pt profile)
            pts = [
                Vector((x, -db, zb)),
                Vector((x, db, zb)),
                Vector((x_top, dt, zt - 0.04)),
                Vector((x_top, dt * 0.72, zt)),
                Vector((x_top, -dt * 0.72, zt)),
                Vector((x_top, -dt, zt - 0.04)),
            ]
            rings.append([bm.verts.new(p) for p in pts])

        faces = []
        n_pts = 6
        for i in range(segs_x):
            r0, r1 = rings[i], rings[i + 1]
            for j in range(n_pts):
                nj = (j + 1) % n_pts
                f = bm.faces.new((r0[j], r1[j], r1[nj], r0[nj]))
                f.smooth = True
                faces.append(f)
        f_l = bm.faces.new(list(reversed(rings[0])))
        f_r = bm.faces.new(rings[-1])
        f_l.smooth = False
        f_r.smooth = False
        faces.extend([f_l, f_r])
        map_faces_uv_box(bm, faces, uv, *uv_rect, scale=0.35)
        set_faces_vcol(faces, vcol, vcol_rgba)
        return faces

    # Shimaki (vermilion under-beam)
    build_curved_beam(
        half_span=3.78, z_base=5.12, height=0.30, depth_bot=0.46, depth_top=0.56,
        tip_lift=0.22, tip_flare=0.14, uv_rect=UV_VERM, vcol_rgba=(0.98, 0.98, 0.98, 1.0),
    )
    # Kasagi (overhanging satin-black curved top cap)
    build_curved_beam(
        half_span=4.18, z_base=5.40, height=0.32, depth_bot=0.62, depth_top=0.80,
        tip_lift=0.30, tip_flare=0.24, uv_rect=UV_BLK, vcol_rgba=(1.0, 1.0, 1.0, 1.0),
    )

    # 8. Center Strut (gakuzuka) thinner in Y (0.17) so 3D urushi plaque core (0.24) sits cleanly proud!
    f_strut = add_beveled_box(bm, Vector((0, 0, 4.74)), (0.30, 0.17, 0.86), bevel_w=0.02, bevel_segs=2)
    map_faces_uv_box(bm, f_strut, uv, *UV_VERM, scale=0.8)
    set_faces_vcol(f_strut, vcol, (0.90, 0.90, 0.90, 1.0))

    # 3D Plaque Core Body (thick beveled deep urushi tablet with antique gold outer rim)
    f_plaque_core = add_beveled_box(bm, Vector((0, 0, 4.74)), (0.68, 0.24, 0.80), bevel_w=0.022, bevel_segs=2)
    map_faces_uv_box(bm, f_plaque_core, uv, *UV_FRAME, scale=1.0)
    set_faces_vcol(f_plaque_core, vcol, (0.14, 0.12, 0.11, 1.0))

    # Raised 3D Gold-Bronze Border Strips around front & back of plaque (frame thickness!)
    for sy_dir in (-1.0, 1.0):
        fy = sy_dir * 0.125
        for bx, bz, bw, bh in [
            (0.0, 5.12, 0.72, 0.055),
            (0.0, 4.36, 0.72, 0.055),
            (-0.335, 4.74, 0.055, 0.80),
            (0.335, 4.74, 0.055, 0.80),
        ]:
            f_rim = add_beveled_box(bm, Vector((bx, fy, bz)), (bw, 0.04, bh), bevel_w=0.008, bevel_segs=1)
            map_faces_uv_box(bm, f_rim, uv, *UV_GOLD, scale=1.0)
            set_faces_vcol(f_rim, vcol, (1.0, 1.0, 1.0, 1.0))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("ToriiGate_Hero_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("ToriiGate_Hero", mesh)
    obj.data.materials.append(torii_mat)
    col.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# 5. Model 2: Hero Japanese Stone Lantern (Hollowed Firebox + Granular Granite)
# ---------------------------------------------------------------------------

def build_stone_lantern(stone_mat, shoji_mat):
    col = get_or_create_collection("02_Stone_Lantern")

    # Part A: Sculpted Granular Granite Body with genuinely HOLLOWED firebox (hibukuro)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")

    def tag(faces, scale=1.35, rgba=(0.94, 0.94, 0.92, 1.0)):
        map_faces_uv_box(bm, faces, uv, 0.02, 0.98, 0.02, 0.98, scale=scale)
        set_faces_vcol(faces, vcol, rgba)

    # 1. Stepped Base (kiso) z=0.0..0.34
    tag(add_beveled_box(bm, Vector((0, 0, 0.09)), (0.80, 0.80, 0.18), bevel_w=0.028, bevel_segs=1), 1.2, (0.82, 0.85, 0.78, 1.0))
    tag(add_beveled_box(bm, Vector((0, 0, 0.25)), (0.62, 0.62, 0.16), bevel_w=0.026, bevel_segs=1), 1.3, (0.88, 0.89, 0.84, 1.0))
    tag(add_tapered_cylinder(bm, Vector((0, 0, 0.32)), Vector((0, 0, 0.40)), 0.27, 0.20, segs=12, rings=1), 1.4, (0.90, 0.90, 0.87, 1.0))

    # 2. Carved Column Shaft (sao) z=0.38..1.04 with traditional mid-ring (fushi)
    f_sao = add_tapered_cylinder(bm, Vector((0, 0, 0.38)), Vector((0, 0, 1.04)), 0.175, 0.155, segs=14, rings=2)
    map_faces_uv_cyl(bm, f_sao, uv, (0.0, 0.0), 0.38, 1.04, 0.02, 0.98, 0.02, 0.98)
    set_faces_vcol(f_sao, vcol, (0.93, 0.93, 0.90, 1.0))
    f_fushi = add_tapered_cylinder(bm, Vector((0, 0, 0.68)), Vector((0, 0, 0.75)), 0.195, 0.195, segs=14, rings=1)
    map_faces_uv_cyl(bm, f_fushi, uv, (0.0, 0.0), 0.68, 0.75, 0.02, 0.98, 0.42, 0.58)
    set_faces_vcol(f_fushi, vcol, (0.89, 0.90, 0.86, 1.0))

    # 3. Flared Lotus Platform (chudai) z=1.02..1.28
    tag(add_tapered_cylinder(bm, Vector((0, 0, 1.02)), Vector((0, 0, 1.18)), 0.18, 0.33, segs=8, rings=1), 1.4, (0.86, 0.88, 0.83, 1.0))
    tag(add_beveled_box(bm, Vector((0, 0, 1.22)), (0.58, 0.58, 0.11), bevel_w=0.024, bevel_segs=1), 1.4, (0.91, 0.92, 0.88, 1.0))

    # 4. TRULY HOLLOWED Firebox (hibukuro) z=1.27..1.66
    for sx in (-0.18, 0.18):
        for sy in (-0.18, 0.18):
            tag(add_beveled_box(bm, Vector((sx, sy, 1.465)), (0.085, 0.085, 0.39), bevel_w=0.012, bevel_segs=1), 1.8, (0.92, 0.92, 0.89, 1.0))

    for z_bar in (1.30, 1.635):
        for side in (-0.18, 0.18):
            tag(add_beveled_box(bm, Vector((0.0, side, z_bar)), (0.44, 0.08, 0.055), bevel_w=0.0, bevel_segs=1), 1.8, (0.88, 0.89, 0.85, 1.0))
            tag(add_beveled_box(bm, Vector((side, 0.0, z_bar)), (0.08, 0.44, 0.055), bevel_w=0.0, bevel_segs=1), 1.8, (0.88, 0.89, 0.85, 1.0))

    for side in (-0.195, 0.195):
        tag(add_beveled_box(bm, Vector((0.0, side, 1.465)), (0.026, 0.024, 0.30), bevel_w=0.0, bevel_segs=1), 2.0, (0.72, 0.72, 0.70, 1.0))
        tag(add_beveled_box(bm, Vector((0.0, side, 1.465)), (0.28, 0.024, 0.026), bevel_w=0.0, bevel_segs=1), 2.0, (0.72, 0.72, 0.70, 1.0))
        tag(add_beveled_box(bm, Vector((side, 0.0, 1.465)), (0.024, 0.026, 0.30), bevel_w=0.0, bevel_segs=1), 2.0, (0.72, 0.72, 0.70, 1.0))
        tag(add_beveled_box(bm, Vector((side, 0.0, 1.465)), (0.024, 0.28, 0.026), bevel_w=0.0, bevel_segs=1), 2.0, (0.72, 0.72, 0.70, 1.0))

    # 5. Overhanging Stone Roof (kasa) z=1.65..2.02 with curved pagoda slope & mossy upper slope
    # Multi-tier tapered 4-sided pagoda roof (rotated 45 deg so flats align with cardinal faces)
    kasa_tiers = [
        (1.65, 0.46),
        (1.70, 0.62),  # flared eaves overhang
        (1.77, 0.56),
        (1.89, 0.35),
        (2.01, 0.16),
    ]
    rings = []
    for zk, rk in kasa_tiers:
        rv = []
        for i in range(8):
            a = math.radians(22.5 + i * 45.0)
            # Slightly push corner ridges outward for sculpted upturned stone roof ribs
            rad = rk * (1.06 if i % 2 == 0 else 0.96)
            z_off = 0.025 if (zk == 1.70 and i % 2 == 0) else 0.0
            rv.append(bm.verts.new(Vector((math.cos(a) * rad, math.sin(a) * rad, zk + z_off))))
        rings.append(rv)
    kasa_faces = []
    for k in range(len(rings) - 1):
        r0, r1 = rings[k], rings[k + 1]
        for i in range(8):
            ni = (i + 1) % 8
            f = bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
            f.smooth = True
            kasa_faces.append(f)
    kasa_faces.append(bm.faces.new(list(reversed(rings[0]))))
    kasa_faces.append(bm.faces.new(rings[-1]))
    # Mossy tint on top faces, darker shaded stone under eaves
    # Planar top-down UV on kasa pagoda roof so granular stone never stretches on slopes
    for f in kasa_faces:
        for loop in f.loops:
            co = loop.vert.co
            su = max(0.02, min(0.98, 0.5 + co.x * 0.72))
            tv = max(0.02, min(0.98, 0.5 + co.y * 0.72))
            loop[uv].uv = (su, tv)
    for f in kasa_faces:
        if f.normal.z > 0.35:
            col_k = (0.82, 0.87, 0.76, 1.0)  # subtle mossy weathered stone top
        elif f.normal.z < -0.35:
            col_k = (0.64, 0.64, 0.62, 1.0)  # deep under-eave shadow
        else:
            col_k = (0.90, 0.90, 0.87, 1.0)
        for loop in f.loops:
            loop[vcol] = col_k

    # 6. Lotus Bud Finial (hoju) z=2.00..2.22
    tag(add_tapered_cylinder(bm, Vector((0, 0, 2.00)), Vector((0, 0, 2.07)), 0.14, 0.11, segs=12, rings=2), 1.8, (0.85, 0.88, 0.80, 1.0))
    tag(add_tapered_cylinder(bm, Vector((0, 0, 2.06)), Vector((0, 0, 2.16)), 0.095, 0.05, segs=12, rings=3), 1.8, (0.88, 0.89, 0.84, 1.0))
    tag(add_tapered_cylinder(bm, Vector((0, 0, 2.15)), Vector((0, 0, 2.24)), 0.05, 0.008, segs=12, rings=2), 1.8, (0.90, 0.90, 0.86, 1.0))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh_stone = bpy.data.meshes.new("StoneLantern_Body_Mesh")
    bm.to_mesh(mesh_stone)
    bm.free()

    obj_stone = bpy.data.objects.new("StoneLantern_Body", mesh_stone)
    obj_stone.data.materials.append(stone_mat)
    col.objects.link(obj_stone)

    # Part B: Recessed Inner Shoji/Flame Core INSIDE the hollow chamber (emissive bucket!)
    bm_e = bmesh.new()
    uv_e = bm_e.loops.layers.uv.new("UVMap")
    vcol_e = bm_e.loops.layers.color.new("Col")
    # Recessed well inside the 0.36x0.36 stone chamber so daylight shows deep hollow shadow + stone depth!
    f_core = add_beveled_box(bm_e, Vector((0, 0, 1.465)), (0.24, 0.24, 0.28), bevel_w=0.015, bevel_segs=1)
    map_faces_uv_box(bm_e, f_core, uv_e, 0.05, 0.95, 0.05, 0.95, scale=1.0)
    set_faces_vcol(f_core, vcol_e, (1.0, 1.0, 1.0, 1.0))
    bmesh.ops.recalc_face_normals(bm_e, faces=bm_e.faces)
    mesh_e = bpy.data.meshes.new("StoneLantern_Shoji_Mesh")
    bm_e.to_mesh(mesh_e)
    bm_e.free()

    obj_shoji = bpy.data.objects.new("StoneLantern_Shoji", mesh_e)
    obj_shoji.data.materials.append(shoji_mat)
    col.objects.link(obj_shoji)
    obj_shoji.parent = obj_stone
    return obj_stone


# ---------------------------------------------------------------------------
# 6. Model 3: Hero Japanese Cherry Blossom Tree (Organic Branches + Airy Sprig Cards)
# ---------------------------------------------------------------------------

def _add_branch_tube(bm, uv_layer, col_layer, points, radii, segs, bark_v0=0.61, bark_v1=0.99, vcol_base=(0.95, 0.93, 0.90, 1.0)):
    """Extrude a smooth organic curving branch tube along polyline `points` with `radii`, UV-mapped to bark strip."""
    if len(points) < 2:
        return []
    rings = []
    cum_len = 0.0
    prev_n = None
    for idx, (pt, rad) in enumerate(zip(points, radii)):
        if idx == 0:
            tangent = (points[1] - points[0]).normalized()
        elif idx == len(points) - 1:
            tangent = (points[-1] - points[-2]).normalized()
        else:
            tangent = (points[idx + 1] - points[idx - 1]).normalized()
        if idx > 0:
            cum_len += (pt - points[idx - 1]).length

        if prev_n is None:
            ref = Vector((0, 1, 0)) if abs(tangent.z) > 0.9 else Vector((0, 0, 1))
            n_vec = ref.cross(tangent).normalized()
        else:
            # Parallel transport frame to prevent twisting
            n_vec = (prev_n - tangent * prev_n.dot(tangent))
            if n_vec.length < 1e-4:
                ref = Vector((1, 0, 0)) if abs(tangent.x) < 0.9 else Vector((0, 1, 0))
                n_vec = ref.cross(tangent).normalized()
            else:
                n_vec.normalize()
        b_vec = tangent.cross(n_vec).normalized()
        prev_n = n_vec

        rv = []
        for s in range(segs):
            a = 2.0 * math.pi * s / segs
            # Subtle organic trunk irregularity near base
            flute = 1.0 + (0.08 * math.sin(a * 5.0) if idx <= 1 and rad > 0.16 else 0.0)
            pos = pt + (n_vec * math.cos(a) + b_vec * math.sin(a)) * (rad * flute)
            rv.append(bm.verts.new(pos))
        rings.append((rv, cum_len))

    faces = []
    total_len = max(0.5, cum_len)
    for k in range(len(rings) - 1):
        r0, l0 = rings[k]
        r1, l1 = rings[k + 1]
        # Crisp real-world bark UV scale (1.4m repeat) so horizontal cherry lenticels read clearly up close
        tv0 = bark_v0 + (bark_v1 - bark_v0) * abs(((l0 * 0.72) % 2.0) - 1.0)
        tv1 = bark_v0 + (bark_v1 - bark_v0) * abs(((l1 * 0.72) % 2.0) - 1.0)
        shade0 = 0.76 + 0.24 * min(1.0, l0 / 2.2)
        shade1 = 0.76 + 0.24 * min(1.0, l1 / 2.2)
        for s in range(segs):
            ns = (s + 1) % segs
            f = bm.faces.new((r0[s], r0[ns], r1[ns], r1[s]))
            f.smooth = True
            su0 = abs((2.0 * s / segs) - 1.0) * 0.96 + 0.02
            su1 = abs((2.0 * (s + 1) / segs) - 1.0) * 0.96 + 0.02
            uvs = [(su0, tv0), (su1, tv0), (su1, tv1), (su0, tv1)]
            shades = [shade0, shade0, shade1, shade1]
            for loop, uv_p, sh in zip(f.loops, uvs, shades):
                loop[uv_layer].uv = uv_p
                loop[col_layer] = (vcol_base[0] * sh, vcol_base[1] * sh, vcol_base[2] * sh, 1.0)
            faces.append(f)

    # Cap tip
    f_tip = bm.faces.new(rings[-1][0])
    f_tip.smooth = True
    for loop in f_tip.loops:
        loop[uv_layer].uv = (0.5, (bark_v0 + bark_v1) * 0.5)
        loop[col_layer] = vcol_base
    faces.append(f_tip)
    return faces


def _add_blossom_sprig_card(bm, uv_layer, col_layer, center, normal_dir, size_w, size_h, tile_idx, roll_rad, vcol_rgba):
    """Add a gently domed 2x2-subdivided sakura blossom sprig card (4 quads = 8 tris) oriented cleanly."""
    # Atlas bottom 2x2 grid: y=0..448 out of 768 -> v in [0.005..0.578]
    col_i = tile_idx % 2
    row_i = tile_idx // 2
    u0 = col_i * 0.5 + 0.008
    u1 = (col_i + 1) * 0.5 - 0.008
    v_span = 224.0 / 768.0
    v0 = row_i * v_span + 0.006
    v1 = (row_i + 1) * v_span - 0.006

    n = normal_dir.normalized()
    ref = Vector((0, 0, 1)) if abs(n.z) < 0.92 else Vector((1, 0, 0))
    u_vec = ref.cross(n).normalized()
    v_vec = n.cross(u_vec).normalized()
    # Apply roll around normal
    cr, sr = math.cos(roll_rad), math.sin(roll_rad)
    ru = u_vec * cr + v_vec * sr
    rv = -u_vec * sr + v_vec * cr

    # Gently bowed 3x2 vertex grid (2 quads = 4 tris per sprig card: half geometry, identical soft 3D volume!)
    grid = []
    for iy in range(2):
        ty = float(iy)  # 0 or 1
        row = []
        for ix in range(3):
            tx = ix / 2.0  # 0, 0.5, 1
            lx = (tx - 0.5) * size_w
            ly = (ty - 0.5) * size_h
            bow = (1.0 - ((tx - 0.5) * 2.0) ** 2) * (size_w * 0.15)
            pos = center + ru * lx + rv * ly + n * bow
            row.append((bm.verts.new(pos), (u0 + tx * (u1 - u0), v0 + ty * (v1 - v0))))
        grid.append(row)

    faces = []
    for ix in range(2):
        v00, uv00 = grid[0][ix]
        v10, uv10 = grid[0][ix + 1]
        v11, uv11 = grid[1][ix + 1]
        v01, uv01 = grid[1][ix]
        f = bm.faces.new((v00, v10, v11, v01))
        f.smooth = True
        for loop, uvp in zip(f.loops, (uv00, uv10, uv11, uv01)):
            loop[uv_layer].uv = uvp
            loop[col_layer] = vcol_rgba
        faces.append(f)
    return faces


def build_sakura_tree_variant(name, sakura_mat, seed, variant_style="hero_a", col_name="03_Sakura_Trees"):
    """
    Build a realistic Japanese Sakura tree with:
      - Flared root buttresses gripping ground (z=0)
      - Tapered curved trunk & primary/secondary/tertiary branches with Poly Haven sakura_bark
      - Airy clusters of botanical blossom+leaf sprig cards along twigs (open gaps showing bark & sky!)
      - Strict corridor clearance: any branch overhanging toward -X (corridor center when placed on +X right side)
        stays above z >= 4.4m once x < -1.8m so the camera NEVER clips through branches!
    Note: Tree is authored in local space as a RIGHT-SIDE tree whose main overhanging boughs arch toward -X
    (corridor center). Left-side trees are rotated 180 deg around Y in Three.js, so their boughs mirror gracefully!
    """
    col = bpy.data.collections.get(col_name)
    if col is None:
        col = bpy.data.collections.new(col_name)
        bpy.context.scene.collection.children.link(col)
    old_obj = bpy.data.objects.get(name)
    if old_obj is not None:
        bpy.data.objects.remove(old_obj, do_unlink=True)

    rng = random.Random(seed)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")

    is_far = (variant_style == "far")
    trunk_segs = 6 if is_far else 10
    bough_segs = 5 if is_far else 6
    sub_segs = 4 if is_far else 5

    # 1. Flared Root Buttresses gripping the earth at z=-0.06..0.75
    n_roots = 3 if is_far else 5
    for r_i in range(n_roots):
        a = (2.0 * math.pi * r_i / n_roots) + rng.uniform(-0.28, 0.28)
        r_pts = [
            Vector((math.cos(a) * 0.58, math.sin(a) * 0.58, -0.06)),
            Vector((math.cos(a) * 0.34, math.sin(a) * 0.34, 0.18)),
            Vector((math.cos(a) * 0.14, math.sin(a) * 0.14, 0.62)),
        ]
        _add_branch_tube(bm, uv, vcol, r_pts, [0.11, 0.14, 0.12], segs=6 if is_far else 8, vcol_base=(0.82, 0.80, 0.78, 1.0))

    # 2. Organic Tapered Trunk curving gracefully toward the corridor (-X)
    lean_x = -0.68 if variant_style == "hero_a" else (-0.42 if variant_style == "hero_b" else -0.55)
    lean_y = 0.25 if variant_style == "hero_a" else (-0.38 if variant_style == "hero_b" else 0.10)
    trunk_top_z = 2.65 if variant_style == "hero_a" else (2.95 if variant_style == "hero_b" else 2.75)

    trunk_pts = [
        Vector((0.0, 0.0, -0.04)),
        Vector((lean_x * 0.15, lean_y * 0.2, 0.65)),
        Vector((lean_x * 0.48, lean_y * 0.55, 1.35)),
        Vector((lean_x * 0.80, lean_y * 0.82, 2.02)),
        Vector((lean_x, lean_y, trunk_top_z)),
    ]
    trunk_rads = [0.33, 0.27, 0.24, 0.215, 0.185]
    _add_branch_tube(bm, uv, vcol, trunk_pts, trunk_rads, segs=trunk_segs)

    # 3. Primary Boughs (staggered fork heights along trunk, rich natural asymmetry, zero spokes!)
    if variant_style == "hero_a":
        # Sweeping lush arch over corridor + staggered forks + airy sky-gap upper crown
        bough_specs = [
            # (start_idx, target_offset, r_start, r_end, blossom_density)
            (3, Vector((-3.85, -0.55, 3.05)), 0.165, 0.042, 1.25),  # Iconic overhanging corridor bough (z ~ 5.0-5.6m)
            (4, Vector((-2.75,  1.65, 3.15)), 0.140, 0.038, 1.15),  # Forward-reaching bright bough framing Home top-right
            (4, Vector((-0.75, -2.05, 3.55)), 0.132, 0.036, 1.00),  # High upper-rear bough
            (2, Vector(( 1.75,  1.45, 2.85)), 0.130, 0.036, 0.95),  # Lower staggered outer-side limb
            (3, Vector(( 1.55, -1.75, 2.65)), 0.125, 0.034, 0.90),  # Outer-rear fullness
            (4, Vector((-1.35,  0.35, 4.15)), 0.115, 0.032, 1.10),  # Tall airy apex crown
        ]
    elif variant_style == "hero_b":
        # Taller vase-like cherry tree with staggered diagonal forks & dramatic forward canopy spray
        bough_specs = [
            (3, Vector((-3.45,  1.15, 2.85)), 0.158, 0.040, 1.20),  # Arching forward-corridor bough
            (4, Vector((-3.05, -1.55, 3.15)), 0.142, 0.038, 1.15),  # Sweeping mid-rear bough
            (4, Vector(( 0.15,  0.45, 4.10)), 0.128, 0.034, 1.00),  # High central canopy with sky gaps
            (2, Vector(( 1.95, -0.95, 2.75)), 0.128, 0.035, 0.92),  # Lower outer-side depth bough
            (3, Vector((-1.15,  2.35, 2.60)), 0.120, 0.034, 1.05),  # Forward side spray
            (4, Vector(( 1.45,  1.75, 3.35)), 0.115, 0.032, 0.90),  # High outer crown
        ]
    else:
        # Lighter far-distance variant (4 clean sweeping limbs, fewer sprig cards)
        bough_specs = [
            (3, Vector((-3.25, -0.35, 3.05)), 0.152, 0.042, 0.65),
            (4, Vector((-1.75,  1.50, 3.35)), 0.132, 0.038, 0.60),
            (2, Vector(( 1.50, -1.25, 2.75)), 0.125, 0.036, 0.55),
            (4, Vector((-0.35, -0.45, 3.95)), 0.118, 0.034, 0.60),
        ]

    blossom_anchors = []  # (pos, tangent, cluster_scale, sun_exposure)

    for b_idx, (s_idx, offset, r0, r1, density) in enumerate(bough_specs):
        p_start = trunk_pts[s_idx]
        p_end = p_start + offset
        # Enforce strict corridor clearance when overhanging toward -X
        if p_end.x < -1.8:
            p_end.z = max(p_end.z, 4.75)

        # Curved 5-point primary bough with natural upward lift then gentle tip droop
        p1 = p_start.lerp(p_end, 0.28) + Vector((0, 0, 0.45 + rng.uniform(-0.1, 0.18)))
        p2 = p_start.lerp(p_end, 0.60) + Vector((rng.uniform(-0.22, 0.22), rng.uniform(-0.22, 0.22), 0.55 + rng.uniform(-0.1, 0.2)))
        p3 = p_start.lerp(p_end, 0.85) + Vector((0, 0, 0.28))
        b_pts = [p_start, p1, p2, p3, p_end]
        b_rads = [r0, r0 * 0.76, r0 * 0.56, r0 * 0.38, r1]
        _add_branch_tube(bm, uv, vcol, b_pts, b_rads, segs=bough_segs)

        # Fork 2 secondary branches off each primary bough (leaving bare bark visible on lower 40%!)
        n_sub = 2
        for s_i in range(n_sub):
            t_fork = 0.44 + s_i * 0.40
            base_idx = min(3, max(1, int(round(t_fork * 4))))
            sp0 = b_pts[base_idx]
            dir_main = (b_pts[min(4, base_idx + 1)] - b_pts[base_idx - 1]).normalized()
            yaw = rng.uniform(0.45, 1.15) * (1 if (s_i + b_idx) % 2 == 0 else -1)
            pitch = rng.uniform(0.18, 0.62)
            rot_m = Euler((pitch * 0.5, 0.0, yaw), 'XYZ').to_matrix()
            sub_dir = (rot_m @ dir_main + Vector((0, 0, 0.28))).normalized()
            sub_len = rng.uniform(1.15, 1.95)
            sp2 = sp0 + sub_dir * sub_len
            if sp2.x < -1.8:
                sp2.z = max(sp2.z, 4.55)
            sp1 = sp0.lerp(sp2, 0.52) + Vector((0, 0, 0.22))
            sub_r0 = b_rads[base_idx] * 0.72
            _add_branch_tube(bm, uv, vcol, [sp0, sp1, sp2], [sub_r0, sub_r0 * 0.58, 0.020], segs=sub_segs)

            # Tertiary fine twigs visible through the canopy silhouette!
            if not is_far:
                tp0 = sp1.lerp(sp2, 0.35)
                t_dir = (sub_dir + Vector((rng.uniform(-0.7, 0.7), rng.uniform(-0.7, 0.7), rng.uniform(0.05, 0.55)))).normalized()
                tp1 = tp0 + t_dir * rng.uniform(0.60, 1.00)
                if tp1.x < -1.8:
                    tp1.z = max(tp1.z, 4.45)
                _add_branch_tube(bm, uv, vcol, [tp0, tp1], [0.026, 0.012], segs=4)
                blossom_anchors.append((tp1, t_dir, rng.uniform(0.86, 1.14) * density, tp1.z))

            blossom_anchors.append((sp2, sub_dir, rng.uniform(0.95, 1.26) * density, sp2.z))
            blossom_anchors.append((sp1.lerp(sp2, 0.50), sub_dir, rng.uniform(0.78, 1.04) * density, sp1.z))

        # Tip cluster at end of primary bough
        tip_dir = (p_end - p3).normalized()
        blossom_anchors.append((p_end, tip_dir, rng.uniform(1.00, 1.28) * density, p_end.z))

    # 4. Populate Airy Layered Blossom Sprig Cards around Twig Anchors
    # Lean 2-3 crossed curved sprig cards per anchor: 40% less overdraw, airier sky gaps showing dark branches!
    cards_per_anchor = 2 if is_far else 2
    blossom_faces = []
    for (anchor_pos, twig_dir, c_scale, z_val) in blossom_anchors:
        sun_t = min(1.0, max(0.0, (z_val - 4.0) / 3.2))
        for k in range(cards_per_anchor):
            off = Vector((
                rng.gauss(0, 0.42 * c_scale),
                rng.gauss(0, 0.42 * c_scale),
                rng.gauss(0.08, 0.24 * c_scale),
            ))
            c_pos = anchor_pos + off
            if c_pos.x < -1.8:
                c_pos.z = max(c_pos.z, 4.40)

            n_dir = Vector((
                rng.uniform(-0.85, 0.85),
                rng.uniform(-0.85, 0.85),
                rng.uniform(0.25, 1.0),
            )).normalized()
            sw = rng.uniform(1.05, 1.56) * (1.35 if is_far else 1.0) * min(1.18, max(0.84, c_scale))
            sh = sw * rng.uniform(0.68, 0.88)
            tile_idx = rng.randint(0, 3)
            roll = rng.uniform(0, 2.0 * math.pi)

            # Soft AO/sunlight vertex color variation across crown
            vr = 0.88 + 0.14 * sun_t + rng.uniform(-0.03, 0.03)
            vg = 0.84 + 0.16 * sun_t + rng.uniform(-0.03, 0.03)
            vb = 0.86 + 0.14 * sun_t + rng.uniform(-0.02, 0.02)
            blossom_faces.extend(
                _add_blossom_sprig_card(
                    bm, uv, vcol, c_pos, n_dir, sw, sh, tile_idx, roll,
                    (min(1.0, vr), min(1.0, vg), min(1.0, vb), 1.0),
                )
            )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    # Foliage Normal Transfer: blend blossom card normals gently upward/outward from local crown center
    # so morning sunlight wraps organically across cherry blossom clusters without flat card seams!
    mesh.update()
    crown_center = Vector((lean_x - 0.5, lean_y, trunk_top_z + 1.4))
    blossom_vert_indices = set()
    uv_data = mesh.uv_layers.active.data
    for poly in mesh.polygons:
        # Identify blossom faces by V < 0.59
        v_avg = sum(uv_data[li].uv.y for li in poly.loop_indices) / len(poly.loop_indices)
        if v_avg < 0.59:
            for li in poly.loop_indices:
                blossom_vert_indices.add(mesh.loops[li].vertex_index)

    loop_normals = []
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            vi = mesh.loops[li].vertex_index
            orig_n = mesh.vertices[vi].normal
            if vi in blossom_vert_indices:
                out_dir = (mesh.vertices[vi].co - crown_center)
                out_dir.z += 1.6  # upward morning sky bias
                if out_dir.length > 1e-4:
                    out_dir.normalize()
                    blended = (orig_n * 0.28 + out_dir * 0.72).normalized()
                    loop_normals.append(blended)
                else:
                    loop_normals.append(orig_n)
            else:
                loop_normals.append(orig_n)
    mesh.normals_split_custom_set(loop_normals)

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(sakura_mat)
    col.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# 7. Model 4: Shrine Roadside Landscape & Natural Corridor Endpoint
#    (Replaces flat grey void behind fences with sculpted mossy terrain,
#     stone retaining walls, boulders, evergreen azalea/fern shrubs, and
#     distant forest backdrop + natural curving end-of-corridor grove!)
# ---------------------------------------------------------------------------

def build_shrine_landscape(landscape_mat):
    col = get_or_create_collection("04_Shrine_Landscape")
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")

    # Atlas regions
    UV_GROUND = (0.015, 0.485, 0.015, 0.985)
    UV_ROCK = (0.515, 0.985, 0.515, 0.985)
    UV_FOLIAGE = (0.515, 0.985, 0.015, 0.485)

    rng = random.Random(202604)

    # Coordinate convention in Blender:
    # Blender +X = Three.js +X, Blender +Z = Three.js +Y, Blender -Y = Three.js +Z!
    # Wait: glTF exporter converts Blender (X, Y, Z) -> glTF/Three.js (X, Z, -Y)!
    # So Three.js Z in [-132, +18] corresponds to Blender Y in [-18, +132]!
    # Stone walkway in Three.js is x in [-3.6, +3.6], z in [-134, +18] -> Blender y in [-18, +134]!

    # 1. Sculpted Sloping Mossy Roadside Embankments (Left & Right, outside x = ±3.55m!)
    # Plus subtle flat under-walkway earth skirt at z = -0.04m so zero cracks show under stone path.
    y_samples = [-24, -12, 0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 120, 132, 146, 164]
    # Cross-section X offsets from center for each side (positive side; mirrored for negative)
    x_profile = [
        (3.52, -0.04),   # tucked right under stone path edge
        (4.15,  0.14),   # mossy verge along fence base
        (5.60,  0.58),   # tree root terrace
        (8.80,  1.65),   # wooded shrine slope rising naturally
        (15.5,  3.80),   # mid hillside blocking horizon grey void!
        (28.0,  7.40),   # upper forested hillside ridge
        (46.0, 11.50),   # distant mountain silhouette
    ]

    for side in (-1.0, 1.0):
        grid = []
        for yi, yv in enumerate(y_samples):
            row = []
            for xi, (xr, zr) in enumerate(x_profile):
                # Organic terrain undulation (zero undulation right under walkway edge)
                undul = 0.0 if xi <= 1 else (
                    math.sin(yv * 0.085 + side * 1.4 + xi * 0.7) * 0.35
                    + math.cos(yv * 0.17 - xi * 1.1) * 0.22
                ) * (xi / 3.0)
                # Gently raise terrain behind end of corridor (y > 128) to wrap the grove
                end_lift = max(0.0, (yv - 126.0) * 0.14) if xi >= 2 else 0.0
                pos = Vector((side * xr, yv, zr + undul + end_lift))
                row.append(bm.verts.new(pos))
            grid.append(row)

        emb_faces = []
        for yi in range(len(y_samples) - 1):
            for xi in range(len(x_profile) - 1):
                v00 = grid[yi][xi]
                v10 = grid[yi][xi + 1]
                v11 = grid[yi + 1][xi + 1]
                v01 = grid[yi + 1][xi]
                f = bm.faces.new((v00, v10, v11, v01))
                f.normal_update()
                if f.normal.z < 0:
                    f.normal_flip()
                f.smooth = True
                emb_faces.append(f)
        map_faces_uv_box(bm, emb_faces, uv, *UV_GROUND, scale=0.58)
        for f in emb_faces:
            for loop in f.loops:
                x_abs = abs(loop.vert.co.x)
                # Darker rich mossy greens further up the wooded hillside
                t_far = min(1.0, max(0.0, (x_abs - 4.0) / 22.0))
                r = 0.82 - t_far * 0.34
                g = 0.90 - t_far * 0.24
                b = 0.78 - t_far * 0.34
                loop[vcol] = (r, g, b, 1.0)

    # End-of-corridor rising mossy wooded hill behind last gate (y=124..168)
    end_grid = []
    end_xs = [-14.0, -6.5, -3.5, 0.0, 3.5, 6.5, 14.0]
    end_ys = [124.0, 132.0, 140.0, 150.0, 166.0]
    for yv in end_ys:
        row = []
        for xv in end_xs:
            t = max(0.0, (yv - 124.0) / 42.0)
            z_h = -0.04 + (t ** 1.45) * 6.8 + abs(xv) * 0.14 * t + math.sin(xv * 0.45) * 0.25 * t
            row.append(bm.verts.new(Vector((xv, yv, z_h))))
        end_grid.append(row)
    end_faces = []
    for yi in range(len(end_ys) - 1):
        for xi in range(len(end_xs) - 1):
            f = bm.faces.new((end_grid[yi][xi], end_grid[yi][xi + 1], end_grid[yi + 1][xi + 1], end_grid[yi + 1][xi]))
            f.normal_update()
            if f.normal.z < 0:
                f.normal_flip()
            f.smooth = True
            end_faces.append(f)
    map_faces_uv_box(bm, end_faces, uv, *UV_GROUND, scale=0.45)
    set_faces_vcol(end_faces, vcol, (0.56, 0.68, 0.50, 1.0))

    # 2. Mossy Shrine Stone Retaining Boulders along roadside verge (just outside fence x = ±4.5..6.0m)
    def add_organic_boulder(center, radii, rot_z, uv_rect, vcol_rgba, subdiv=0):
        ret = bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
        verts = ret["verts"]
        faces = list({f for v in verts for f in v.link_faces})
        rx, ry, rz = radii
        rot_m = Euler((rng.uniform(-0.2, 0.2), rng.uniform(-0.2, 0.2), rot_z), 'XYZ').to_matrix()
        for v in verts:
            p = v.co
            n_val = 1.0 + 0.14 * math.sin(p.x * 3.7 + center.y) + 0.12 * math.cos(p.y * 4.1 - p.z * 3.3)
            z_mod = p.z * (0.50 if p.z < 0 else 1.0)
            local = Vector((p.x * rx * n_val, p.y * ry * n_val, z_mod * rz * n_val))
            v.co = center + (rot_m @ local)
        for f in faces:
            f.smooth = True
        map_faces_uv_box(bm, faces, uv, *uv_rect, scale=0.85)
        for f in faces:
            top_moss = 0.12 if f.normal.z > 0.35 else 0.0
            for loop in f.loops:
                loop[vcol] = (
                    max(0.0, vcol_rgba[0] - top_moss * 0.8),
                    min(1.0, vcol_rgba[1] + top_moss * 0.5),
                    max(0.0, vcol_rgba[2] - top_moss),
                    1.0,
                )

    for y_gate in range(-6, 128, 9):
        for side in (-1.0, 1.0):
            bx = side * rng.uniform(4.50, 5.90)
            by = y_gate + rng.uniform(-2.5, 2.5)
            bz = 0.08 + (abs(bx) - 4.2) * 0.24
            add_organic_boulder(
                Vector((bx, by, bz)),
                (rng.uniform(0.55, 1.05), rng.uniform(0.60, 1.25), rng.uniform(0.32, 0.65)),
                rng.uniform(0, 6.28),
                UV_ROCK,
                (0.74, 0.78, 0.71, 1.0),
                subdiv=0,
            )

    # 3. Soft Rounded Roadside Evergreen Azalea/Camellia Shrubs behind fences (visible through slats!)
    def add_shrub_cluster(center, sx, sy, sz, shade_rgb, subdiv=1):
        ret = bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
        verts = ret["verts"]
        faces = list({f for v in verts for f in v.link_faces})
        for v in verts:
            p = v.co
            lumpy = 1.0 + 0.12 * math.sin(p.x * 3.8 + center.y) + 0.10 * math.cos(p.y * 4.2 + p.z * 3.2)
            v.co = center + Vector((p.x * sx * lumpy, p.y * sy * lumpy, max(-0.22, p.z) * sz * lumpy))
        for f in faces:
            f.smooth = True
        map_faces_uv_box(bm, faces, uv, *UV_FOLIAGE, scale=0.80)
        for f in faces:
            up_lit = 0.68 + 0.36 * max(0.0, f.normal.z)
            for loop in f.loops:
                loop[vcol] = (
                    min(1.0, shade_rgb[0] * up_lit),
                    min(1.0, shade_rgb[1] * up_lit),
                    min(1.0, shade_rgb[2] * up_lit),
                    1.0,
                )

    for y_pos in range(-8, 130, 7):
        for side in (-1.0, 1.0):
            sx_pos = side * rng.uniform(4.95, 7.80)
            sy_pos = y_pos + rng.uniform(-1.8, 1.8)
            sz_base = 0.22 + max(0.0, abs(sx_pos) - 4.2) * 0.28
            tone = rng.uniform(0.78, 1.06)
            add_shrub_cluster(
                Vector((sx_pos, sy_pos, sz_base)),
                rng.uniform(1.15, 1.95),
                rng.uniform(1.40, 2.40),
                rng.uniform(0.75, 1.35),
                (0.74 * tone, 0.90 * tone, 0.62 * tone),
                subdiv=0,
            )

    # 4. Smooth Layered Woodland Trees along hillside (x=±15..27m) & Natural Corridor Endpoint Grove
    def add_distant_tree_mass(base_pos, height, crown_r, rgb_tint, subdiv=2):
        # Soft broad Japanese broadleaf/cedar woodland canopy (smooth rounded multi-lobe crown)
        t_faces = add_tapered_cylinder(bm, base_pos, base_pos + Vector((0, 0, height * 0.42)), crown_r * 0.09, crown_r * 0.05, segs=6, rings=1)
        map_faces_uv_box(bm, t_faces, uv, *UV_GROUND, scale=0.6)
        set_faces_vcol(t_faces, vcol, (0.32, 0.27, 0.23, 1.0))

        for tier, (ox, oy, zf, rf, hf) in enumerate([
            (-crown_r * 0.22, -crown_r * 0.12, 0.50, 0.88, 0.30),
            ( crown_r * 0.24,  crown_r * 0.14, 0.56, 0.84, 0.30),
            (rng.uniform(-0.3, 0.3), rng.uniform(-0.3, 0.3), 0.76, 0.76, 0.28),
        ]):
            c_pos = base_pos + Vector((ox, oy, height * zf))
            ret = bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
            verts = ret["verts"]
            faces = list({f for v in verts for f in v.link_faces})
            for v in verts:
                p = v.co
                j = 1.0 + 0.09 * math.sin(p.x * 3.1 + tier * 1.9 + base_pos.y) + 0.08 * math.cos(p.z * 3.4)
                v.co = c_pos + Vector((p.x * crown_r * rf * j, p.y * crown_r * rf * j, p.z * height * hf * j))
            for f in faces:
                f.smooth = True
            map_faces_uv_box(bm, faces, uv, *UV_FOLIAGE, scale=1.05)
            for f in faces:
                lit = 0.62 + 0.40 * max(0.0, f.normal.z)
                for loop in f.loops:
                    loop[vcol] = (
                        min(1.0, rgb_tint[0] * lit),
                        min(1.0, rgb_tint[1] * lit),
                        min(1.0, rgb_tint[2] * lit),
                        1.0,
                    )

    # Roadside woodland backdrop (x = ±15.2..27.5m — smooth rounded forest depth behind hero Sakura!)
    for y_pos in range(-4, 140, 14):
        for side in (-1.0, 1.0):
            tx = side * rng.uniform(15.2, 19.5)
            ty = y_pos + rng.uniform(-3.0, 3.0)
            tz = 2.4 + (abs(tx) - 8.5) * 0.26
            h = rng.uniform(7.8, 11.2)
            tint = (rng.uniform(0.54, 0.72), rng.uniform(0.72, 0.88), rng.uniform(0.46, 0.60))
            add_distant_tree_mass(Vector((tx, ty, tz)), h, rng.uniform(3.2, 4.4), tint, subdiv=2 if y_pos < 44 else 1)

            if y_pos % 28 == 0:
                tx2 = side * rng.uniform(22.0, 29.0)
                tz2 = 4.6 + (abs(tx2) - 14.0) * 0.26
                add_distant_tree_mass(
                    Vector((tx2, ty + rng.uniform(-3, 3), tz2)),
                    rng.uniform(10.5, 14.0),
                    rng.uniform(4.4, 6.0),
                    (0.42, 0.58, 0.42),
                    subdiv=1,
                )

    # Natural Corridor Endpoint Grove (y = 126..152, lush hillside greenery closing the sightline!)
    endpoint_trees = [
        (Vector((-4.6, 129.0, 0.4)), 9.5, 3.6, (0.60, 0.78, 0.52)),
        (Vector(( 4.2, 130.5, 0.5)), 9.8, 3.7, (0.58, 0.76, 0.50)),
        (Vector((-1.8, 136.5, 1.1)), 10.8, 4.2, (0.64, 0.80, 0.54)),
        (Vector(( 2.2, 138.0, 1.3)), 10.5, 4.0, (0.56, 0.74, 0.48)),
        (Vector(( 0.0, 146.5, 2.8)), 13.0, 5.6, (0.46, 0.64, 0.44)),
        (Vector((-7.0, 144.0, 2.3)), 12.0, 5.0, (0.44, 0.62, 0.42)),
        (Vector(( 7.2, 145.0, 2.4)), 12.2, 5.0, (0.46, 0.64, 0.44)),
    ]
    for pos, h, cr, tint in endpoint_trees:
        add_distant_tree_mass(pos, h, cr, tint, subdiv=2)

    mesh = bpy.data.meshes.new("ShrineLandscape_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("ShrineLandscape_Hero", mesh)
    obj.data.materials.append(landscape_mat)
    col.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# 8. Export & Pilot Staging Utilities
# ---------------------------------------------------------------------------

def export_collection_glb(col_name, out_filename, object_names=None, export_materials_mode='EXPORT'):
    bpy.ops.object.select_all(action='DESELECT')
    col = bpy.data.collections.get(col_name)
    if col is None:
        raise RuntimeError(f"Collection not found: {col_name}")
    exported = []
    for obj in col.objects:
        if object_names is not None and obj.name not in object_names:
            continue
        obj.hide_viewport = False
        obj.select_set(True)
        exported.append(obj.name)
    if not exported:
        raise RuntimeError(f"No objects selected for export in {col_name}")

    # Temporarily place selected root objects at origin (preserve scene layout after export)
    saved_locs = {o.name: o.location.copy() for o in bpy.context.selected_objects if o.parent is None}
    saved_rots = {o.name: o.rotation_euler.copy() for o in bpy.context.selected_objects if o.parent is None}
    for o in bpy.context.selected_objects:
        if o.parent is None:
            o.location = (0.0, 0.0, 0.0)
            o.rotation_euler = (0.0, 0.0, 0.0)

    out_path = os.path.join(OUT_MODELS_DIR, out_filename)
    try:
        bpy.ops.export_scene.gltf(
            filepath=out_path,
            export_format='GLB',
            use_selection=True,
            export_apply=True,
            export_yup=True,
            export_normals=True,
            export_tangents=False,
            export_texcoords=True,
            export_vertex_color='MATERIAL',
            export_materials=export_materials_mode,
            export_image_format='WEBP',
            export_image_quality=72,
        )
    finally:
        for o_name, loc in saved_locs.items():
            o = bpy.data.objects.get(o_name)
            if o is not None:
                o.location = loc
                o.rotation_euler = saved_rots[o_name]

    size_kb = os.path.getsize(out_path) / 1024.0
    print(f"Exported {out_filename}: {size_kb:.1f} KB (objects={exported})")
    return out_path


def setup_pilot_preview_stage(torii, lantern, sakura_a, sakura_b, sakura_far, landscape):
    """Arrange objects cleanly in Blender for visual verification & editable .blend inspection."""
    torii.location = (0.0, 0.0, 0.0)
    lantern.location = (-3.35, -1.65, 0.0)  # Blender Y=-1.65 == Three.js Z=+1.65 (front-left of Gate 0)
    sakura_a.location = (5.45, 2.2, 0.0)    # Right side arching gracefully over Torii
    if sakura_b is not None:
        sakura_b.location = (-5.45, 3.0, 0.0)
        sakura_b.rotation_euler = (0.0, 0.0, math.pi)
    if sakura_far is not None:
        sakura_far.location = (18.0, 0.0, 0.0)  # Parked neatly aside in .blend
        sakura_far.hide_viewport = True
    if landscape is not None:
        landscape.location = (0.0, 0.0, 0.0)

    # Add a clean morning sun + camera for Blender look() verification
    cam_col = get_or_create_collection("00_Preview_Rig")
    sun_data = bpy.data.lights.new("PreviewMorningSun", type='SUN')
    sun_data.energy = 3.2
    sun_data.color = (1.0, 0.94, 0.84)
    sun_obj = bpy.data.objects.new("PreviewMorningSun", sun_data)
    sun_obj.rotation_euler = (math.radians(52), math.radians(-18), math.radians(-38))
    cam_col.objects.link(sun_obj)

    cam_data = bpy.data.cameras.new("PreviewHomeCamera")
    cam_data.sensor_fit = 'VERTICAL'
    cam_data.angle = math.radians(48.0)
    cam_obj = bpy.data.objects.new("PreviewHomeCamera", cam_data)
    cam_obj.location = (0.0, -7.8, 1.65)
    cam_obj.rotation_euler = (math.radians(95.5), 0.0, 0.0)
    cam_col.objects.link(cam_obj)
    bpy.context.scene.camera = cam_obj

    # World sky lighting
    world = bpy.context.scene.world
    if world is None:
        world = bpy.data.worlds.new("PreviewWorld")
        bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.58, 0.74, 0.92, 1.0)
    bg.inputs["Strength"].default_value = 0.95
    wout = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs["Background"], wout.inputs["Surface"])


def run_pilot():
    """Step 2 Pilot Slice: build atlases + 1 Torii + 1 Stone Lantern + 1 Hero Sakura A, save .blend & export pilot GLBs."""
    archive_polyhaven_images()
    torii_d, torii_n, torii_r = build_torii_atlas()
    lan_d, lan_n, lan_r = build_lantern_stone_textures()
    sak_d, sak_n, sak_r = build_sakura_atlas()

    torii_mat = make_pbr_material("ToriiAtlasPBR", torii_d, torii_n, torii_r, alpha_clip=False, double_sided=False, use_vcol=True)
    lantern_mat = make_pbr_material("LanternStonePBR", lan_d, lan_n, lan_r, alpha_clip=False, double_sided=False, use_vcol=True)
    shoji_mat = make_lantern_shoji_material()
    sakura_mat = make_pbr_material("SakuraTreeAtlasPBR", sak_d, sak_n, sak_r, alpha_clip=True, double_sided=True, use_vcol=True)

    torii = build_torii_gate(torii_mat)
    lantern = build_stone_lantern(lantern_mat, shoji_mat)
    sakura_a = build_sakura_tree_variant("SakuraTree_HeroA", sakura_mat, seed=101, variant_style="hero_a")

    setup_pilot_preview_stage(torii, lantern, sakura_a, None, None, None)

    export_collection_glb("01_Torii_Gate", "torii-gate-lod0.glb")
    export_collection_glb("02_Stone_Lantern", "stone-lantern-lod0.glb")
    export_collection_glb("03_Sakura_Trees", "sakura-tree-lod0.glb", object_names=["SakuraTree_HeroA"])

    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print(f"Saved editable Blender source: {BLEND_PATH}")


def run_full():
    """Step 3 Full Corridor: add Sakura Variant B, Sakura Far LOD1, and full Roadside Landscape + Endpoint Grove."""
    archive_polyhaven_images()
    torii_d, torii_n, torii_r = build_torii_atlas()
    lan_d, lan_n, lan_r = build_lantern_stone_textures()
    sak_d, sak_n, sak_r = build_sakura_atlas()
    land_d, land_n, land_r = build_landscape_atlas()

    torii_mat = make_pbr_material("ToriiAtlasPBR", torii_d, torii_n, torii_r, alpha_clip=False, double_sided=False, use_vcol=True)
    lantern_mat = make_pbr_material("LanternStonePBR", lan_d, lan_n, lan_r, alpha_clip=False, double_sided=False, use_vcol=True)
    shoji_mat = make_lantern_shoji_material()
    # Omit normalMap on alpha-tested Sakura canopy so GPUs skip expensive dFdx/dFdy tangent math on overlapping petals!
    sakura_mat = make_pbr_material("SakuraTreeAtlasPBR", sak_d, None, sak_r, alpha_clip=True, double_sided=True, use_vcol=True)
    # Omit normalMap & roughnessMap on matte hillside backdrop to cut fragment shading cost across 50% of screen!
    landscape_mat = make_pbr_material("ShrineLandscapePBR", land_d, None, None, alpha_clip=False, double_sided=False, use_vcol=True, roughness_mult=0.90)

    torii = build_torii_gate(torii_mat)
    lantern = build_stone_lantern(lantern_mat, shoji_mat)
    sakura_a = build_sakura_tree_variant("SakuraTree_HeroA", sakura_mat, seed=101, variant_style="hero_a")
    sakura_b = build_sakura_tree_variant("SakuraTree_HeroB", sakura_mat, seed=207, variant_style="hero_b")
    sakura_far = build_sakura_tree_variant("SakuraTree_FarLOD", sakura_mat, seed=313, variant_style="far")
    landscape = build_shrine_landscape(landscape_mat)

    setup_pilot_preview_stage(torii, lantern, sakura_a, sakura_b, sakura_far, landscape)

    export_collection_glb("01_Torii_Gate", "torii-gate-lod0.glb")
    export_collection_glb("02_Stone_Lantern", "stone-lantern-lod0.glb")
    export_collection_glb("03_Sakura_Trees", "sakura-tree-lod0.glb", object_names=["SakuraTree_HeroA"])
    # Variant B and Far LOD reuse SakuraTreeAtlasPBR from sakura-tree-lod0.glb at runtime (0 duplicate WebP!)
    export_collection_glb("03_Sakura_Trees", "sakura-tree-b-lod0.glb", object_names=["SakuraTree_HeroB"], export_materials_mode='PLACEHOLDER')
    export_collection_glb("03_Sakura_Trees", "sakura-tree-lod1.glb", object_names=["SakuraTree_FarLOD"], export_materials_mode='PLACEHOLDER')
    export_collection_glb("04_Shrine_Landscape", "shrine-landscape-lod0.glb")

    # Keep preview clean
    sakura_far.hide_viewport = True
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print(f"Saved full editable Blender source: {BLEND_PATH}")
