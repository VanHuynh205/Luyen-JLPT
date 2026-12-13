import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { expect, it } from "vitest";
import {
  SAKURA_TREE_ENTRIES,
  SHRINE_FENCE_TRANSFORMS,
  mergeHaidenWithRocks,
  walkwayToCourt,
} from "./ToriiCorridorScene";
import {
  CorridorWalker,
  computeRestingPose,
  createViewportProfile,
  planCameraTransition,
} from "./cameraRig";
import { resolveCorridorTarget } from "./corridorMap";
import {
  configureHaidenBatch,
  haidenUvOffset,
  measureShrine,
  shrineWoodland,
} from "./shrineHaiden";

async function load(name: string) {
  const loader = new GLTFLoader();
  loader.register(() => ({
    name: "geometryOnly",
    loadMaterial: async () => new THREE.MeshStandardMaterial(),
  }));
  const data = readFileSync(
    resolve(__dirname, "../../public/assets/3d/models", name),
  );
  return (await loader.parseAsync(Uint8Array.from(data).buffer, "")).scene;
}

it("pins the B projection to the Gate 10 camera without a query or debug objects", () => {
  const size = { width: 1917, height: 971 };
  const pose = computeRestingPose(
    resolveCorridorTarget("/tai-khoan")!,
    createViewportProfile(size.width, size.height),
  );
  const camera = new THREE.PerspectiveCamera(
    pose.fov,
    size.width / size.height,
    0.1,
    300,
  );
  camera.position.set(...pose.position);
  camera.lookAt(...pose.lookAt);
  const audit = measureShrine(camera, size, {
    top: 220,
    height: 165,
  } as DOMRect);
  expect(audit).toMatchObject({
    variant: "B",
    setbackM: 30,
    frontColumnZ: -120,
    visibleAboveSettingsCard: false,
  });
  expect(audit.roofProjectedWidthPx).toBeCloseTo(358.15, 2);
  expect(audit.roofToGateGapRatioPct).toBeCloseTo(72.63, 2);
  expect(audit.ridgeY_px).toBeGreaterThan(audit.nukiUndersideY_px);
  expect(audit.ridgeY_px).toBeLessThan(audit.eaveY_px);
  expect(audit.gate10.eye.widthPx).toBeGreaterThan(audit.gate10.at3m.widthPx);
  expect(audit.gate10.at3m.widthPx).toBeGreaterThan(
    audit.gate10InnerGapAtRoofYPx,
  );
});

it("joins the paving to five steps, decodes the real atlas mesh and keeps one opaque pass", async () => {
  const source = await load("shrine-haiden.glb");
  expect(source.children.map((o) => o.name)).toEqual(["Haiden"]);
  const hall = source.children[0] as THREE.Mesh;
  const landscape = await load("shrine-landscape-lod0.glb");
  const rocks = (landscape.getObjectByName("ShrineRocks_Hero") as THREE.Mesh)
    .geometry;
  const batch = mergeHaidenWithRocks(rocks, hall);
  expect(batch.groups).toHaveLength(0);
  expect(batch.index!.count).toBe(
    rocks.index!.count + hall.geometry.index!.count,
  );
  const pos = batch.getAttribute("position");
  const uv = batch.getAttribute("uv");
  const offset = rocks.getAttribute("position").count;
  const points: THREE.Vector3[] = [];
  const lamps = new Set<number>();
  for (let i = 0; i < pos.count; i++) {
    if (i < offset) {
      if (uv.getY(i) > haidenUvOffset - 0.5)
        throw new Error("Rock UV overlaps the shrine atlas");
      continue;
    }
    const p = new THREE.Vector3().fromBufferAttribute(pos, i);
    points.push(p);
    const v = uv.getY(i) - haidenUvOffset;
    if (v < 0 || v > 1) throw new Error("Lost atlas coordinates");
    if (uv.getX(i) > 0.99 && v > 0.98) {
      if (Math.abs(Math.abs(p.x) - 2.68) > 0.201 || p.y < 2.579 || p.y > 3.071)
        throw new Error("Emissive mask outside paper lanterns");
      lamps.add(Math.sign(p.x));
    }
  }
  expect(lamps.size).toBe(2);
  const has = (x: number, y: number, z: number) =>
    points.some((p) => p.distanceToSquared(new THREE.Vector3(x, y, z)) < 1e-7);
  const path = walkwayToCourt();
  const paving = path.getAttribute("position");
  for (const sign of [-1, 1]) {
    expect(has(sign * 6.75, 4, -119.05)).toBe(true);
    expect(has(sign * 1.45, 3.05, -121.74)).toBe(true);
    for (let i = 0; i < 5; i++)
      expect(has(sign * 2.4, (i + 1) * 0.16, -118.05 - i * 0.32)).toBe(true);
    const i = sign === -1 ? 0 : 1;
    expect(paving.getX(i)).toBeCloseTo(sign * 2.4);
    expect(-58 - paving.getY(i)).toBeCloseTo(-118.05);
    expect(-58 - paving.getY(i + 2)).toBeCloseTo(-115);
    expect(-58 - paving.getY(i + 4)).toBeCloseTo(18);
  }
  const bounds = new THREE.Box3().setFromPoints(points);
  expect(bounds.max.y).toBeCloseTo(8.2, 4);
  expect(points.every((p) => batch.boundingSphere!.containsPoint(p))).toBe(
    true,
  );
  for (const [w, h] of [
    [360, 800],
    [1280, 800],
    [1917, 971],
  ]) {
    const viewport = createViewportProfile(w, h);
    const camera = new THREE.PerspectiveCamera(52, w / h, 0.1, 300);
    const frustum = new THREE.Frustum();
    for (const [from, to] of [
      ["/", "/tai-khoan"],
      ["/so-tay", "/tien-do"],
      ["/tien-do", "/tai-khoan"],
    ]) {
      const walker = new CorridorWalker();
      const start = resolveCorridorTarget(from)!;
      const finish = resolveCorridorTarget(to)!;
      walker.applyPlan(
        planCameraTransition(null, start, null, viewport, false),
      );
      const plan = planCameraTransition(start, finish, null, viewport, false);
      walker.applyPlan(plan);
      let lastWidth = 0;
      for (
        let frame = 0;
        frame <= Math.ceil(plan.durationSec * 30) + 2;
        frame++
      ) {
        const step = walker.step(1 / 30);
        camera.fov = step.fov;
        camera.updateProjectionMatrix();
        camera.position.set(step.x, step.y, step.z);
        camera.lookAt(step.lookX, step.lookY, step.lookZ);
        const audit = measureShrine(camera, viewport);
        frustum.setFromProjectionMatrix(
          camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse),
        );
        if (
          !frustum.intersectsBox(bounds) ||
          !audit.ridge.inView ||
          audit.roofProjectedWidthPx < lastWidth - 1e-5
        ) {
          throw new Error(`Lost Haiden during ${from} to ${to} at z=${step.z}`);
        }
        lastWidth = audit.roofProjectedWidthPx;
        if (!step.moving) break;
      }
      expect(walker.getPositionZ()).toBeCloseTo(plan.toPose.position[2]);
    }
  }
  const fence = await load("shrine-fence-lod0.glb");
  const curb = new THREE.Box3().setFromObject(
    fence.getObjectByName("StoneCurb")!,
  );
  expect(SHRINE_FENCE_TRANSFORMS).toHaveLength(24);
  for (const {
    position: [x, y, z],
  } of SHRINE_FENCE_TRANSFORMS.slice(-2)) {
    expect(Math.abs(x)).toBeCloseTo(8.55);
    expect(y + curb.min.y).toBeCloseTo(0.105);
    expect(z + curb.min.z).toBeGreaterThan(-124.735);
    expect(z + curb.max.z).toBeLessThan(-117.265);
    expect(has(x + 0.295, y, z + 3.735)).toBe(true);
    expect(has(x - 0.295, y, z - 3.735)).toBe(true);
  }
  const terrain = landscape.getObjectByName("ShrineTerrain_Hero")!;
  for (const [x, y, z] of [
    ...shrineWoodland,
    ...SAKURA_TREE_ENTRIES.slice(22).map((t) => t.position),
  ]) {
    const hit = new THREE.Raycaster(
      new THREE.Vector3(x, 40, z),
      new THREE.Vector3(0, -1, 0),
    ).intersectObject(terrain)[0];
    expect(hit.point.y).toBeCloseTo(y, 3);
  }
  batch.dispose();
  path.dispose();
});

it("drives both lanterns from the live glow uniform without a second draw", () => {
  const material = new THREE.MeshStandardMaterial();
  const glow = new THREE.Uniform(0);
  configureHaidenBatch(material, material, glow);
  const shader = {
    ...THREE.ShaderLib.standard,
    uniforms: {} as Record<string, THREE.IUniform>,
  };
  Reflect.apply(material.onBeforeCompile, material, [shader]);
  expect(shader.uniforms.lanternGlow).toBe(glow);
  glow.value = 1;
  expect(shader.uniforms.lanternGlow.value).toBe(1);
  expect(shader.fragmentShader).toContain("totalEmissiveRadiance +=");
  expect(shader.fragmentShader).toContain("#include <fog_fragment>");
  expect(material.transparent).toBe(false);
  material.dispose();
});
