"""Renders the out-of-focus cherry bough that frames the home page on desktop.

It uses the sprays of the corridor trees, so the flat picture matches the scene behind it.

Run: blender -b --factory-startup -P infra/assets/3d/render_home_branch.py
Blender stores the alpha channel losslessly, which more than doubles the file. Afterwards run, with Pillow:
  python -c "from PIL import Image; p = 'frontend/public/assets/backgrounds/home-sakura-bough.webp'; Image.open(p).save(p, quality=65, alpha_quality=25, method=6)"
"""

import math
import os
import random
import sys

import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True
from build_foliage_sprays import BARK, Spray, cherry, frame  # noqa: E402

OUT = os.path.join(HERE, "../../../frontend/public/assets/backgrounds/home-sakura-bough.webp")
WIDTH, HEIGHT = 840, 638
rnd = random.Random(7)


def curve(points, steps):
    """Catmull-Rom through the points."""
    p = [Vector(q) for q in points]
    p = [2 * p[0] - p[1], *p, 2 * p[-1] - p[-2]]
    out = []
    for i in range(1, len(p) - 2):
        for k in range(steps):
            t = k / steps
            out.append(0.5 * (2 * p[i] + (p[i + 1] - p[i - 1]) * t
                              + (2 * p[i - 1] - 5 * p[i] + 4 * p[i + 1] - p[i + 2]) * t * t
                              + (3 * p[i] - p[i - 1] - 3 * p[i + 1] + p[i + 2]) * t ** 3))
    return out + [p[-2]]


def material():
    mat = bpy.data.materials.new("Painted")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    color = nodes.new("ShaderNodeVertexColor")
    color.layer_name = "Col"
    front, back, mix = (nodes.new(n) for n in ("ShaderNodeBsdfDiffuse", "ShaderNodeBsdfTranslucent", "ShaderNodeMixShader"))
    mix.inputs[0].default_value = 0.4
    out = nodes.new("ShaderNodeOutputMaterial")
    for shader in (front, back):
        links.new(color.outputs["Color"], shader.inputs["Color"])
    links.new(front.outputs[0], mix.inputs[1])
    links.new(back.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], out.inputs["Surface"])
    return mat


def mesh(name, spray, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata(spray.v, [], spray.f)
    me.normals_split_custom_set_from_vertices(spray.n)
    layer = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    for i, c in enumerate(spray.c):
        layer.data[i].color = (*c, 1)
    me.materials.append(mat)
    return me


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
mat = material()

# The bough enters at the upper right and droops to the left.
wood = Spray()
limbs = [
    (curve([(2.6, 0, 1.15), (1.6, 0.1, 1.0), (0.7, -0.05, 0.62), (-0.2, 0.05, 0.42), (-1.15, 0, 0.02)], 8), 0.062),
    (curve([(1.6, 0.1, 1.0), (1.05, 0.3, 0.35), (0.76, 0.25, -0.05), (0.66, 0.3, -0.32)], 6), 0.034),
    (curve([(0.7, -0.05, 0.62), (0.1, -0.25, 0.92), (-0.55, -0.3, 1.0)], 6), 0.026),
    (curve([(2.1, 0.05, 1.08), (1.85, -0.3, 0.45), (1.75, -0.35, 0.0)], 6), 0.03),
]
sprays = [mesh(f"Spray{i}", cherry(i), mat) for i in (0, 1)]
for path, radius in limbs:
    n = len(path)
    wood.tube(path, [radius * (1 - 0.8 * i / n) for i in range(n)], BARK, 8)
    for i in range(2, n):
        if rnd.random() > (0.62 if i < n * 0.35 else 0.95):
            continue
        along = (path[i] - path[i - 1]).normalized()
        out = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-0.7, 1)))
        facing = (along * 0.9 + out * 0.8).normalized()
        obj = bpy.data.objects.new("Spray", sprays[rnd.random() < 0.3])
        # Sprays grow along +Y and `frame` aims +Z.
        turn = frame(facing, rnd.uniform(0, 6.28)) @ Matrix.Rotation(math.pi / 2, 3, "X")
        obj.matrix_world = Matrix.Translation(path[i]) @ turn.to_4x4() @ Matrix.Scale(rnd.uniform(0.6, 0.86), 4)
        scene.collection.objects.link(obj)
scene.collection.objects.link(bpy.data.objects.new("Wood", mesh("Wood", wood, mat)))

sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
sun.data.energy, sun.data.angle, sun.data.color = 4.2, 0.3, (1, 0.95, 0.86)
sun.rotation_euler = (math.radians(38), math.radians(-28), 0)
scene.collection.objects.link(sun)
scene.world = bpy.data.worlds.new("Sky")
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.74, 0.85, 1, 1)
scene.world.node_tree.nodes["Background"].inputs[1].default_value = 1.25

cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
cam.location, cam.rotation_euler = (0.55, -6, 0.3), (math.pi / 2, 0, 0)
# The page shows the left edge, so the frame, measured at y = 0, reaches past the last petal and its blur.
bpy.context.view_layer.update()
right = 2.29
left = min(0.55 + (p.x - 0.55) * 6 / (p.y + 6)
           for o in scene.objects if o.type == "MESH" for p in (o.matrix_world @ v.co for v in o.data.vertices)) - 0.05
cam.data.sensor_width = 36
cam.data.lens = 36 * 6 / (right - left)
cam.data.shift_x = ((left + right) / 2 - 0.55) / (right - left)
print("bough frame", round(left, 3), "to", right, "lens", round(cam.data.lens, 1))
cam.data.dof.use_dof, cam.data.dof.focus_distance, cam.data.dof.aperture_fstop = True, 7.4, 0.45
scene.collection.objects.link(cam)
scene.camera = cam

scene.render.engine = "CYCLES"
scene.cycles.samples, scene.cycles.use_denoising = 96, True
scene.render.film_transparent = True
scene.render.resolution_x, scene.render.resolution_y = WIDTH, HEIGHT
scene.view_settings.view_transform = "Standard"
scene.render.image_settings.file_format = "WEBP"
scene.render.image_settings.color_mode = "RGBA"
scene.render.image_settings.quality = 70
scene.render.filepath = OUT
bpy.ops.render.render(write_still=True)
print("bough", os.path.getsize(OUT), "bytes")
