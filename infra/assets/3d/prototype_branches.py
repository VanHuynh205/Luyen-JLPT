"""
Section 6 Botanical Prototype Builder, 3-Angle Inspector & Atlas Baker (Blender 5.3).

1. Loads Poly Haven bark maps from torii-corridor-source.blend + builds crisp botanical
   swatches (single green leaf, cedar spray, sakura petal, bud, stamen, young leaf).
2. Builds 1 Hero Green Branch + 1 Hero Sakura Branch near Gate 1 on parent trunk segments.
3. Renders Front, Oblique/Side, and Pass-By inspection PNGs into the artifact blender folder.
4. Bakes transparent orthographic renders of the 3D prototype branches into alpha-masked
   mid/far foliage atlases with 24px RGB edge dilation (zero white/black fringes).
"""

import math
import os
import random
import sys
import bpy
import bmesh
from mathutils import Vector
import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from botanical_builder import (
    add_3d_petiole_and_leaf,
    add_organic_branch_tube,
    build_hero_green_branch_into_bmesh,
    build_hero_sakura_branch_into_bmesh,
    dilate_alpha_rgb,
    paint_cedar_sprig_swatch,
    paint_sakura_bud_swatch,
    paint_sakura_petal_swatch,
    paint_sakura_stamen_swatch,
    paint_single_green_leaf_swatch,
    soften_foliage_normals,
)

REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", "..", ".."))
POLYHAVEN_DIR = os.path.join(REPO_ROOT, "infra", "assets", "3d", "textures", "polyhaven")
ATLAS_DIR = os.path.join(REPO_ROOT, "infra", "assets", "3d", "textures", "atlases")
INSPECT_DIR = os.environ.get(
    "BLENDER_INSPECT_DIR",
    r"C:\Users\admin\.gemini\antigravity\brain\aae6e535-8f4c-4855-b339-f122bebf93b2\blender",
)
os.makedirs(ATLAS_DIR, exist_ok=True)
os.makedirs(INSPECT_DIR, exist_ok=True)

# Shared Atlas UV Layouts (1024x1024)
# Top strip v=[0.72..1.00]: Poly Haven bark
# Mid strip v=[0.48..0.70]: 3D hero element swatches (single leaf / cedar / petal / bud / stamen / young leaf)
# Bottom half v=[0.00..0.46]: 4 baked alpha-masked mid/far branchlet cards
WOODLAND_UV = {
    "bark": (0.02, 0.98, 0.73, 0.99),
    "leaf": (0.02, 0.24, 0.49, 0.69),
    "cedar": (0.27, 0.49, 0.49, 0.69),
    "fern": (0.52, 0.74, 0.49, 0.69),
    "azalea": (0.77, 0.98, 0.49, 0.69),
    "baked_broad": [
        (0.015, 0.240, 0.015, 0.445),
        (0.260, 0.485, 0.015, 0.445),
        (0.515, 0.740, 0.015, 0.445),
    ],
    "baked_cedar": [
        (0.760, 0.985, 0.015, 0.445),
    ],
}

SAKURA_UV = {
    "bark": (0.02, 0.98, 0.73, 0.99),
    "petal": (0.02, 0.23, 0.49, 0.69),
    "bud": (0.26, 0.43, 0.49, 0.69),
    "stamen": (0.46, 0.63, 0.49, 0.69),
    "leaf": (0.67, 0.97, 0.49, 0.69),
    "baked_cards": [
        (0.015, 0.485, 0.015, 0.225),
        (0.515, 0.985, 0.015, 0.225),
        (0.015, 0.485, 0.245, 0.455),
        (0.515, 0.985, 0.245, 0.455),
    ],
}


def load_polyhaven_array(prefix, target_w, target_h):
    img = None
    for im in bpy.data.images:
        if im.name.startswith(prefix) and im.size[0] > 0:
            img = im
            break
    if img is None and os.path.isdir(POLYHAVEN_DIR):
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


def save_array_as_image(arr, name, filepath, file_format="PNG", quality=88, colorspace="sRGB"):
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


def make_alpha_pbr_mat(name, img_d, img_r, alpha_cutoff=0.42, double_sided=True):
    old = bpy.data.materials.get(name)
    if old is not None:
        bpy.data.materials.remove(old)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Roughness"].default_value = 1.0
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_d = nt.nodes.new("ShaderNodeTexImage")
    tex_d.image = img_d
    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = "Col"
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    nt.links.new(tex_d.outputs["Color"], mix.inputs["A"])
    nt.links.new(vcol.outputs["Color"], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])

    thresh = nt.nodes.new("ShaderNodeMath")
    thresh.operation = "GREATER_THAN"
    thresh.inputs[1].default_value = alpha_cutoff
    nt.links.new(tex_d.outputs["Alpha"], thresh.inputs[0])
    nt.links.new(thresh.outputs["Value"], bsdf.inputs["Alpha"])

    if img_r is not None:
        tex_r = nt.nodes.new("ShaderNodeTexImage")
        tex_r.image = img_r
        nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    mat.use_backface_culling = not double_sided
    return mat


def _paint_fern_and_azalea_swatches(buf, S):
    """Paint crisp botanical fern frond & azalea leaf swatches into woodland mid strip."""
    y0 = int(S * 0.48)
    h = int(S * 0.22)
    w = int(S * 0.24)
    # Fern frond at u=[0.51..0.75]
    fx0 = int(S * 0.51)
    paint_cedar_sprig_swatch(buf, fx0, y0, w, h)
    # Slightly warmer green fern tint
    sub_f = buf[y0:y0 + h, fx0:fx0 + w]
    sub_f[..., 0] = np.clip(sub_f[..., 0] * 1.15, 0.0, 1.0)
    sub_f[..., 1] = np.clip(sub_f[..., 1] * 1.18, 0.0, 1.0)
    # Glossy darker Japanese azalea leaf at u=[0.76..0.99]
    ax0 = int(S * 0.76)
    paint_single_green_leaf_swatch(
        buf, ax0, y0, S - ax0 - 4, h,
        base_rgb=(0.18, 0.33, 0.13),
        vein_rgb=(0.27, 0.44, 0.18),
    )


def build_base_woodland_atlas(baked_tiles=None):
    """
    Build 1024x1024 Woodland Atlas + 512x512 calibrated Roughness map.
    `baked_tiles`: optional list of 4 RGBA arrays (H, W, 4) rendered from the 3D hero green branch & cedar!
    """
    S = 1024
    bark_y0 = int(S * 0.72)
    bark_h = S - bark_y0

    diff = np.zeros((S, S, 4), dtype=np.float32)
    cedar_d = load_polyhaven_array("japanese_cedar_bark_Diffuse", S, bark_h)
    diff[bark_y0:, :, :3] = np.clip(cedar_d[..., :3] * 1.05, 0.0, 1.0)
    diff[bark_y0:, :, 3] = 1.0

    mid_y0 = int(S * 0.48)
    mid_h = int(S * 0.22)
    paint_single_green_leaf_swatch(diff, int(S * 0.01), mid_y0, int(S * 0.24), mid_h)
    paint_cedar_sprig_swatch(diff, int(S * 0.26), mid_y0, int(S * 0.24), mid_h)
    _paint_fern_and_azalea_swatches(diff, S)

    # Dilate mid strip RGB 24px outward into alpha=0
    diff[mid_y0:bark_y0] = dilate_alpha_rgb(diff[mid_y0:bark_y0], iters=24, fallback_rgb=(0.20, 0.34, 0.13))

    # Bottom half: insert orthographic Blender-baked 3D prototype branch tiles (if available)
    bot_h = int(S * 0.46)
    if baked_tiles is not None:
        tw = S // 4
        for idx, tile in enumerate(baked_tiles[:4]):
            th, tw_in = tile.shape[0], tile.shape[1]
            ys = np.linspace(0, th - 1, bot_h - 16).astype(np.int32)
            xs = np.linspace(0, tw_in - 1, tw - 16).astype(np.int32)
            resized = tile[ys[:, None], xs[None, :]]
            x_off = idx * tw + 8
            diff[8:bot_h - 8, x_off:x_off + (tw - 16)] = resized
        diff[:bot_h] = dilate_alpha_rgb(diff[:bot_h], iters=24, fallback_rgb=(0.20, 0.33, 0.13))

    # Calibrated 512x512 Roughness Map (glTF multiplies roughnessFactor=1.0 * roughnessMap.g):
    # Bark = Poly Haven cedar bark [0.82..0.96], Green leaves = satin-matte [0.66..0.72]
    RS = 512
    rb_y0 = int(RS * 0.72)
    rb_h = RS - rb_y0
    cedar_r = load_polyhaven_array("japanese_cedar_bark_Rough", RS, rb_h)
    rough = np.full((RS, RS, 4), 0.69, dtype=np.float32)
    rough[..., 3] = 1.0
    rv = np.clip(0.82 + cedar_r[..., 0] * 0.15, 0.82, 0.96)
    rough[rb_y0:, :, :3] = rv[..., None]

    img_d = save_array_as_image(diff, "WoodlandAtlas_Diff", os.path.join(ATLAS_DIR, "woodland_atlas_diff.png"), "PNG", 90, "sRGB")
    img_r = save_array_as_image(rough, "WoodlandAtlas_Rough", os.path.join(ATLAS_DIR, "woodland_atlas_rough.jpg"), "JPEG", 80, "Non-Color")
    return img_d, img_r


def build_base_sakura_atlas(baked_tiles=None):
    """
    Build 1024x1024 Sakura Atlas + 512x512 calibrated Roughness map.
    `baked_tiles`: optional list of 4 RGBA arrays rendered from the 3D hero sakura branch!
    """
    S = 1024
    bark_y0 = int(S * 0.72)
    bark_h = S - bark_y0

    diff = np.zeros((S, S, 4), dtype=np.float32)
    bark_d = load_polyhaven_array("sakura_bark_Diffuse", S, bark_h)
    diff[bark_y0:, :, 0] = np.clip(bark_d[..., 0] * 1.05, 0.0, 1.0)
    diff[bark_y0:, :, 1] = np.clip(bark_d[..., 1] * 0.96, 0.0, 1.0)
    diff[bark_y0:, :, 2] = np.clip(bark_d[..., 2] * 0.92, 0.0, 1.0)
    diff[bark_y0:, :, 3] = 1.0

    mid_y0 = int(S * 0.48)
    mid_h = int(S * 0.22)
    # 1. Single 3D sakura petal swatch u=[0.01..0.24]
    paint_sakura_petal_swatch(diff, int(S * 0.01), mid_y0, int(S * 0.23), mid_h)
    # 2. Plump rose bud + bronze calyx u=[0.25..0.44]
    paint_sakura_bud_swatch(diff, int(S * 0.25), mid_y0, int(S * 0.19), mid_h)
    # 3. Carmine heart + golden stamens u=[0.45..0.64]
    paint_sakura_stamen_swatch(diff, int(S * 0.45), mid_y0, int(S * 0.19), mid_h)
    # 4. Young bronze-green spring sakura leaf u=[0.66..0.98]
    paint_single_green_leaf_swatch(
        diff, int(S * 0.66), mid_y0, int(S * 0.32), mid_h,
        base_rgb=(0.33, 0.44, 0.19),
        vein_rgb=(0.45, 0.54, 0.24),
    )

    # Dilate each swatch individually so pink petals don't bleed into green leaves!
    s_petal = dilate_alpha_rgb(diff[mid_y0:bark_y0, 0:int(S * 0.25)], iters=24, fallback_rgb=(0.92, 0.78, 0.82))
    s_stamen = dilate_alpha_rgb(diff[mid_y0:bark_y0, int(S * 0.44):int(S * 0.65)], iters=24, fallback_rgb=(0.84, 0.55, 0.52))
    s_leaf = dilate_alpha_rgb(diff[mid_y0:bark_y0, int(S * 0.65):S], iters=24, fallback_rgb=(0.33, 0.44, 0.19))
    diff[mid_y0:bark_y0, 0:int(S * 0.25)] = s_petal
    diff[mid_y0:bark_y0, int(S * 0.44):int(S * 0.65)] = s_stamen
    diff[mid_y0:bark_y0, int(S * 0.65):S] = s_leaf

    # Bottom half (2x2 grid): insert orthographic Blender-baked 3D hero sakura branch tiles
    bot_h = int(S * 0.47)
    if baked_tiles is not None:
        tw = S // 2
        th = bot_h // 2
        for idx, tile in enumerate(baked_tiles[:4]):
            ti = idx % 2
            tj = idx // 2
            h_in, w_in = tile.shape[0], tile.shape[1]
            ys = np.linspace(0, h_in - 1, th - 16).astype(np.int32)
            xs = np.linspace(0, w_in - 1, tw - 16).astype(np.int32)
            resized = tile[ys[:, None], xs[None, :]]
            x_off = ti * tw + 8
            y_off = tj * th + 8
            diff[y_off:y_off + (th - 16), x_off:x_off + (tw - 16)] = resized
        diff[:bot_h] = dilate_alpha_rgb(diff[:bot_h], iters=24, fallback_rgb=(0.91, 0.78, 0.82))

    # Calibrated 512x512 Roughness Map:
    # Bark [0.80..0.96], Petals velvety matte [0.80], Buds [0.82], Young leaves [0.68]
    RS = 512
    rb_y0 = int(RS * 0.72)
    rb_h = RS - rb_y0
    bark_r = load_polyhaven_array("sakura_bark_Rough", RS, rb_h)
    rough = np.full((RS, RS, 4), 0.80, dtype=np.float32)
    rough[..., 3] = 1.0
    # Slightly smoother young spring leaf swatch
    rough[int(RS * 0.48):rb_y0, int(RS * 0.65):RS, :3] = 0.68
    rv = np.clip(0.80 + bark_r[..., 0] * 0.16, 0.80, 0.96)
    rough[rb_y0:, :, :3] = rv[..., None]

    img_d = save_array_as_image(diff, "SakuraAtlas_Diff", os.path.join(ATLAS_DIR, "sakura_atlas_diff.png"), "PNG", 90, "sRGB")
    img_r = save_array_as_image(rough, "SakuraAtlas_Rough", os.path.join(ATLAS_DIR, "sakura_atlas_rough.jpg"), "JPEG", 80, "Non-Color")
    return img_d, img_r


def setup_clean_lighting_scene(scene_name="ProtoInspect"):
    """Create a clean studio daylight scene with warm oblique spring sun + cool sky fill."""
    sc = bpy.data.scenes.new(scene_name)
    bpy.context.window.scene = sc

    # Use Cycles CPU with fast denoising (100% reliable in headless Windows CLI without GPU/OpenGL issues!)
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = 24
    sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 4
    sc.cycles.diffuse_bounces = 2
    sc.cycles.glossy_bounces = 1
    sc.cycles.transparent_max_bounces = 8

    # Natural spring sky world (soft clear blue, NO pink wash)
    world = bpy.data.worlds.new(f"{scene_name}_World")
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.48, 0.68, 0.92, 1.0)
        bg.inputs["Strength"].default_value = 0.72

    # Warm oblique spring sunlight
    sun_data = bpy.data.lights.new("SpringSun", type='SUN')
    sun_data.energy = 3.2
    sun_data.color = (1.0, 0.95, 0.86)
    sun_data.angle = math.radians(1.8)
    sun_obj = bpy.data.objects.new("SpringSun", sun_data)
    sun_obj.rotation_euler = (math.radians(52), math.radians(18), math.radians(-38))
    sc.collection.objects.link(sun_obj)

    # Gentle cool sky bounce from opposite side
    fill_data = bpy.data.lights.new("SkyFill", type='SUN')
    fill_data.energy = 0.65
    fill_data.color = (0.76, 0.87, 1.0)
    fill_obj = bpy.data.objects.new("SkyFill", fill_data)
    fill_obj.rotation_euler = (math.radians(65), math.radians(-12), math.radians(135))
    sc.collection.objects.link(fill_obj)

    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = 'None'
    sc.view_settings.exposure = -0.15
    return sc


def render_camera(sc, cam_obj, loc, target, out_path, res_x=640, res_y=480, ortho=False, ortho_scale=1.6, transparent=False, lens=50.0):
    sc.camera = cam_obj
    cam_obj.location = Vector(loc)
    direction = Vector(target) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    cam_obj.data.type = 'ORTHO' if ortho else 'PERSP'
    if ortho:
        cam_obj.data.ortho_scale = ortho_scale
    else:
        cam_obj.data.lens = lens
    sc.render.resolution_x = res_x
    sc.render.resolution_y = res_y
    sc.render.resolution_percentage = 100
    sc.render.film_transparent = transparent
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGBA' if transparent else 'RGB'
    sc.render.filepath = out_path
    bpy.ops.render.render(write_still=True)


def build_standalone_hero_green_branch(woodland_mat):
    """Build 1 standalone Gate 1 Hero Green Branch on a parent trunk section for 3-angle inspection & baking."""
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")
    rng = random.Random(6001)

    # Parent trunk stub (vertical-leaning dark bark) so we can inspect the smooth fork collar!
    t_pts = [Vector((0.0, 0.0, -0.55)), Vector((0.05, 0.0, 0.0)), Vector((0.12, 0.02, 0.65))]
    t_rads = [0.16, 0.14, 0.12]
    _, t_nodes = add_organic_branch_tube(
        bm, uv, vcol, t_pts, t_rads, WOODLAND_UV["bark"], segs=10,
        vcol_base=(0.82, 0.78, 0.72, 1.0), cap_tip=True,
    )
    p0 = t_nodes[1][0]
    ptang = t_nodes[1][1]
    prad = t_nodes[1][4]

    build_hero_green_branch_into_bmesh(
        bm, uv, vcol,
        origin=p0,
        branch_dir=Vector((0.92, 0.08, 0.38)).normalized(),
        branch_len=1.55,
        r0=0.058,
        parent_tangent=ptang,
        parent_radius=prad,
        uv_bark=WOODLAND_UV["bark"],
        uv_leaf=WOODLAND_UV["leaf"],
        rng=rng,
        leaf_scale=1.12,
        n_subtwigs=6,
        leaves_per_twig=11,
        sun_bias=0.90,
    )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("ProtoHeroGreenBranch_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    soften_foliage_normals(mesh, Vector((0.85, 0.0, 0.25)), v_cutoff=0.71, blend_weight=0.45)
    obj = bpy.data.objects.new("ProtoHeroGreenBranch", mesh)
    obj.data.materials.append(woodland_mat)
    return obj


def build_standalone_hero_sakura_branch(sakura_mat):
    """Build 1 standalone Gate 1 Hero Sakura Branch on a parent cherry limb for 3-angle inspection & baking."""
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")
    rng = random.Random(6002)

    t_pts = [Vector((0.0, 0.0, -0.55)), Vector((-0.06, 0.02, 0.0)), Vector((-0.14, -0.02, 0.65))]
    t_rads = [0.15, 0.13, 0.11]
    _, t_nodes = add_organic_branch_tube(
        bm, uv, vcol, t_pts, t_rads, SAKURA_UV["bark"], segs=10,
        vcol_base=(0.82, 0.74, 0.70, 1.0), cap_tip=True,
    )
    p0 = t_nodes[1][0]
    ptang = t_nodes[1][1]
    prad = t_nodes[1][4]

    build_hero_sakura_branch_into_bmesh(
        bm, uv, vcol,
        origin=p0,
        branch_dir=Vector((0.92, -0.05, 0.32)).normalized(),
        branch_len=1.45,
        r0=0.052,
        parent_tangent=ptang,
        parent_radius=prad,
        uv_bark=SAKURA_UV["bark"],
        uv_petal=SAKURA_UV["petal"],
        uv_bud=SAKURA_UV["bud"],
        uv_stamen=SAKURA_UV["stamen"],
        uv_leaf=SAKURA_UV["leaf"],
        rng=rng,
        blossom_scale=1.28,
        n_subtwigs=6,
        clusters_per_twig=4,
        sun_bias=0.92,
    )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("ProtoHeroSakuraBranch_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    soften_foliage_normals(mesh, Vector((0.80, 0.0, 0.15)), v_cutoff=0.71, blend_weight=0.58)
    obj = bpy.data.objects.new("ProtoHeroSakuraBranch", mesh)
    obj.data.materials.append(sakura_mat)
    return obj


def build_bake_only_branch(kind, mat, seed):
    """Build a lush, stem-stub-free forked 3D botanical cluster padded cleanly inside ortho frame for mid/far cards."""
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    vcol = bm.loops.layers.color.new("Col")
    rng = random.Random(seed)
    if kind == "green":
        # Full lush broadleaf foliage cluster on fine twigs (no thick bare cut-off stem stub!)
        build_hero_green_branch_into_bmesh(
            bm, uv, vcol,
            origin=Vector((0.0, 0.0, -0.52)),
            branch_dir=Vector((0.02, 0.0, 1.0)).normalized(),
            branch_len=0.98,
            r0=0.011,
            parent_tangent=None,
            parent_radius=None,
            uv_bark=WOODLAND_UV["bark"],
            uv_leaf=WOODLAND_UV["leaf"],
            rng=rng,
            leaf_scale=1.32,
            n_subtwigs=7,
            leaves_per_twig=11,
            sun_bias=0.96,
        )
        for sgn, z0, blen in ((-1.0, -0.44, 0.78), (1.0, -0.36, 0.76)):
            build_hero_green_branch_into_bmesh(
                bm, uv, vcol,
                origin=Vector((0.0, 0.0, z0)),
                branch_dir=Vector((sgn * 0.54, rng.uniform(-0.18, 0.18), 0.84)).normalized(),
                branch_len=blen,
                r0=0.009,
                parent_tangent=Vector((0, 0, 1)),
                parent_radius=0.012,
                uv_bark=WOODLAND_UV["bark"],
                uv_leaf=WOODLAND_UV["leaf"],
                rng=rng,
                leaf_scale=1.22,
                n_subtwigs=5,
                leaves_per_twig=9,
                sun_bias=0.94,
            )
    elif kind == "cedar":
        add_organic_branch_tube(
            bm, uv, vcol,
            [Vector((0, 0, -0.52)), Vector((0.02, 0.0, 0.0)), Vector((0.0, 0.02, 0.54))],
            [0.012, 0.009, 0.004], WOODLAND_UV["bark"], segs=5, cap_tip=True,
        )
        for ti in range(9):
            tf = 0.04 + ti * 0.115
            p = Vector((0.0, 0.0, -0.50 + tf * 0.98))
            span = (1.0 - 0.45 * tf) * 0.48
            for sgn in (-1.0, 1.0):
                d = Vector((sgn * 0.85, rng.uniform(-0.22, 0.22), 0.48)).normalized()
                add_3d_petiole_and_leaf(
                    bm, uv, vcol,
                    p, d, Vector((0, 1, 0.35)).normalized(),
                    petiole_len=0.015,
                    blade_len=span * rng.uniform(0.95, 1.25),
                    blade_width=span * 0.78,
                    uv_bark=WOODLAND_UV["bark"],
                    uv_leaf=WOODLAND_UV["cedar"],
                    vcol_leaf=(0.86, 0.94, 0.86, 1.0),
                    fold_deg=16.0,
                    arch=0.14,
                )
    else:
        # Lush blooming sakura blossom cluster on fine dark twigs (NO thick cut-off base stick!)
        build_hero_sakura_branch_into_bmesh(
            bm, uv, vcol,
            origin=Vector((-0.52, 0.0, -0.04)),
            branch_dir=Vector((1.0, 0.0, 0.06)).normalized(),
            branch_len=1.02,
            r0=0.011,
            parent_tangent=None,
            parent_radius=None,
            uv_bark=SAKURA_UV["bark"],
            uv_petal=SAKURA_UV["petal"],
            uv_bud=SAKURA_UV["bud"],
            uv_stamen=SAKURA_UV["stamen"],
            uv_leaf=SAKURA_UV["leaf"],
            rng=rng,
            blossom_scale=1.58,
            n_subtwigs=7,
            clusters_per_twig=4,
            sun_bias=0.98,
        )
        for (ox, oz, dz, blen) in ((-0.42, -0.02, 0.56, 0.64), (-0.28, 0.0, -0.52, 0.62), (0.04, 0.02, 0.48, 0.52)):
            build_hero_sakura_branch_into_bmesh(
                bm, uv, vcol,
                origin=Vector((ox, 0.0, oz)),
                branch_dir=Vector((0.76, rng.uniform(-0.18, 0.18), dz)).normalized(),
                branch_len=blen,
                r0=0.009,
                parent_tangent=Vector((1, 0, 0.06)),
                parent_radius=0.012,
                uv_bark=SAKURA_UV["bark"],
                uv_petal=SAKURA_UV["petal"],
                uv_bud=SAKURA_UV["bud"],
                uv_stamen=SAKURA_UV["stamen"],
                uv_leaf=SAKURA_UV["leaf"],
                rng=rng,
                blossom_scale=1.50,
                n_subtwigs=4,
                clusters_per_twig=3,
                sun_bias=0.98,
            )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(f"BakeBranch_{kind}_{seed}")
    bm.to_mesh(mesh)
    bm.free()
    soften_foliage_normals(mesh, Vector((0.0, 0.0, 0.0)), v_cutoff=0.71, blend_weight=0.55)
    obj = bpy.data.objects.new(f"BakeBranch_{kind}_{seed}", mesh)
    obj.data.materials.append(mat)
    return obj


def load_png_rgba(path):
    im = bpy.data.images.load(path, check_existing=False)
    w, h = im.size
    arr = np.empty(w * h * 4, dtype=np.float32)
    im.pixels.foreach_get(arr)
    bpy.data.images.remove(im)
    return arr.reshape((h, w, 4))


def run_prototype_and_bake():
    # 1. Build base swatches (top bark + mid 3D element swatches)
    w_d, w_r = build_base_woodland_atlas(baked_tiles=None)
    s_d, s_r = build_base_sakura_atlas(baked_tiles=None)
    woodland_mat = make_alpha_pbr_mat("ProtoWoodlandMat", w_d, w_r, alpha_cutoff=0.40, double_sided=True)
    sakura_mat = make_alpha_pbr_mat("ProtoSakuraMat", s_d, s_r, alpha_cutoff=0.38, double_sided=True)

    sc = setup_clean_lighting_scene("ProtoInspect")
    cam_data = bpy.data.cameras.new("InspectCam")
    cam_obj = bpy.data.objects.new("InspectCam", cam_data)
    sc.collection.objects.link(cam_obj)

    # 2. Build & inspect 1 Hero Green Branch (3 angles: front, oblique/side, pass-by)
    green_obj = build_standalone_hero_green_branch(woodland_mat)
    sc.collection.objects.link(green_obj)
    green_obj.data.calc_loop_triangles()
    print(f"PROTO GREEN BRANCH: {len(green_obj.data.loop_triangles)} tris, {len(green_obj.data.vertices)} verts")

    render_camera(sc, cam_obj, (0.85, -2.55, 0.45), (0.82, 0.0, 0.36), os.path.join(INSPECT_DIR, "proto_green_front.png"), 768, 512)
    render_camera(sc, cam_obj, (2.20, -1.65, 0.92), (0.72, 0.0, 0.34), os.path.join(INSPECT_DIR, "proto_green_oblique.png"), 768, 512)
    render_camera(sc, cam_obj, (0.48, -1.45, -0.20), (0.78, 0.04, 0.36), os.path.join(INSPECT_DIR, "proto_green_passby.png"), 768, 512)
    sc.collection.objects.unlink(green_obj)

    # 3. Build & inspect 1 Hero Sakura Branch (3 angles: front, oblique/side, pass-by underside)
    sakura_obj = build_standalone_hero_sakura_branch(sakura_mat)
    sc.collection.objects.link(sakura_obj)
    sakura_obj.data.calc_loop_triangles()
    print(f"PROTO SAKURA BRANCH: {len(sakura_obj.data.loop_triangles)} tris, {len(sakura_obj.data.vertices)} verts")

    render_camera(sc, cam_obj, (0.82, -2.35, 0.32), (0.78, 0.0, 0.24), os.path.join(INSPECT_DIR, "proto_sakura_front.png"), 768, 512)
    render_camera(sc, cam_obj, (2.10, -1.45, 0.80), (0.72, 0.0, 0.24), os.path.join(INSPECT_DIR, "proto_sakura_oblique.png"), 768, 512)
    render_camera(sc, cam_obj, (0.50, -1.35, -0.25), (0.76, 0.02, 0.26), os.path.join(INSPECT_DIR, "proto_sakura_passby.png"), 768, 512)
    sc.collection.objects.unlink(sakura_obj)

    # 4. Orthographically bake validated 3D prototype branches into alpha-masked mid/far atlas tiles!
    # Even luminous daylight during atlas bake so baked sakura blossoms stay warm pale pink (zero dark shadows!)
    sc.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.98, 0.94, 0.94, 1.0)
    sc.world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.45
    bpy.data.lights["SpringSun"].energy = 1.25
    bpy.data.lights["SkyFill"].energy = 1.15
    sc.view_settings.exposure = 0.05
    sc.cycles.samples = 16

    woodland_baked = []
    for idx, (kind, seed, cam_loc) in enumerate([
        ("green", 7101, (0.0, -2.2, 0.02)),
        ("green", 7102, (0.55, -2.0, 0.22)),
        ("green", 7103, (-0.55, -2.0, -0.18)),
        ("cedar", 7104, (0.0, -2.2, 0.0)),
    ]):
        bo = build_bake_only_branch(kind, woodland_mat, seed)
        sc.collection.objects.link(bo)
        tmp_png = os.path.join(ATLAS_DIR, f"_bake_woodland_{idx}.png")
        render_camera(sc, cam_obj, cam_loc, (0.0, 0.0, 0.06), tmp_png, 256, 460, ortho=True, ortho_scale=1.78, transparent=True)
        woodland_baked.append(load_png_rgba(tmp_png))
        sc.collection.objects.unlink(bo)
        os.remove(tmp_png)

    sakura_baked = []
    for idx, (seed, cam_loc) in enumerate([
        (7201, (0.0, -2.2, 0.0)),
        (7202, (0.30, -2.0, 0.45)),
        (7203, (-0.25, -2.0, -0.40)),
        (7204, (0.0, -2.2, 0.18)),
    ]):
        bo = build_bake_only_branch("sakura", sakura_mat, seed)
        sc.collection.objects.link(bo)
        tmp_png = os.path.join(ATLAS_DIR, f"_bake_sakura_{idx}.png")
        render_camera(sc, cam_obj, cam_loc, (0.05, 0.0, 0.0), tmp_png, 480, 232, ortho=True, ortho_scale=1.72, transparent=True)
        sakura_baked.append(load_png_rgba(tmp_png))
        sc.collection.objects.unlink(bo)
        os.remove(tmp_png)

    # Assemble final complete atlases with 24px RGB dilation + self-check alpha=0 RGB values!
    w_img, _ = build_base_woodland_atlas(baked_tiles=woodland_baked)
    s_img, _ = build_base_sakura_atlas(baked_tiles=sakura_baked)
    for label, im in (("woodland", w_img), ("sakura", s_img)):
        arr = np.empty(im.size[0] * im.size[1] * 4, dtype=np.float32)
        im.pixels.foreach_get(arr)
        arr = arr.reshape((im.size[1], im.size[0], 4))
        trans = arr[..., 3] < 0.05
        if np.any(trans):
            t_rgb = arr[trans, :3]
            print(f"ATLAS CHECK {label}: alpha<0.05 pixels={int(trans.sum())}, rgb mean=({t_rgb[:,0].mean():.3f},{t_rgb[:,1].mean():.3f},{t_rgb[:,2].mean():.3f}) min={t_rgb.min():.3f}")
    print(f"Saved inspection renders to {INSPECT_DIR} and baked atlases to {ATLAS_DIR}")


if __name__ == "__main__":
    run_prototype_and_bake()
