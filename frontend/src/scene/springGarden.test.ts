import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { expect, it } from "vitest";
import {
  GARDEN_LAYOUT,
  ambientFrameDelay,
  buildSpringGarden,
  shouldKeepRendering,
  slowIdleFrames,
} from "./ToriiCorridorScene";
import {
  WALKWAY_WIDTH,
  gardenChunks,
  gardenMask,
  gardenMaskBounds,
  gardenRoots,
  scatterGarden,
  walkwayEnd,
} from "./springGarden";

import { computeRestingPose, createViewportProfile } from "./cameraRig";
import { TORII_GATES, resolveCorridorTarget } from "./corridorMap";
import { gardenLod, gardenVertexStride } from "./springGardenBatch";
import { advanceWind, springDefaults } from "./springWind";
import { VIEW_STEP_M } from "./viewStep";

it("rests only after sustained slow software frames and wakes on travel", () => {
  let slow = 0;
  for (let i = 0; i < 3; i++) slow = slowIdleFrames(slow, 0.4, 0.54, false);
  expect(slow).toBe(3);
  expect(slowIdleFrames(slow, 0.4, 10, false)).toBe(0);
  expect(slowIdleFrames(slow, 0.4, 0.54, true)).toBe(0);
  expect(slowIdleFrames(slow, 1, 0.54, false)).toBe(0);
  expect(slowIdleFrames(slow, 0.4, 1 / 60, false)).toBe(0);
});

it("sleeps on study pages and draws the home scene at about 30 fps", () => {
  expect(ambientFrameDelay(false, 0)).toBeGreaterThan(0);
  expect(ambientFrameDelay(false, 1.9)).toBeGreaterThan(0);
  expect(ambientFrameDelay(false, 2)).toBeNull();
  // A forced frame long after the scene went to sleep must not wake it.
  expect(ambientFrameDelay(false, 600)).toBeNull();
  const home = ambientFrameDelay(true, 600)!;
  // The timer has to land inside the second 60 Hz refresh interval.
  expect(home).toBeGreaterThan(1000 / 60);
  expect(home).toBeLessThan(2000 / 60);
});

it("freezes a shared wind clock and caps the first step after a long gap", () => {
  const time = new THREE.Uniform(2);
  expect(advanceWind(time, springDefaults, 180, false)).toBe(true);
  expect(time.value).toBeCloseTo(2.05);
  expect(advanceWind(time, springDefaults, 0.01, true)).toBe(false);
  expect(
    advanceWind(time, { ...springDefaults, windPaused: true }, 0.02, false),
  ).toBe(false);
  expect(time.value).toBeCloseTo(2.05);
  expect(
    advanceWind(time, { ...springDefaults, windTimeOverride: 0 }, 0.02, false),
  ).toBe(false);
  expect(time.value).toBe(0);
  const idle = {
    petalsActive: false,
    atmosphereBlending: false,
    cameraMoving: false,
    documentHidden: false,
    examLocked: false,
  };
  expect(shouldKeepRendering({ ...idle, windActive: true })).toBe(true);
  expect(
    shouldKeepRendering({ ...idle, windActive: true, documentHidden: true }),
  ).toBe(false);
  expect(
    shouldKeepRendering({ ...idle, windActive: true, examLocked: true }),
  ).toBe(false);
});

it("paints the ground with at most three texture reads per pixel", () => {
  const source = readFileSync(
    new URL("./ToriiCorridorScene.tsx", import.meta.url),
    "utf8",
  );
  const terrain = source.slice(
    source.indexOf("function enhanceTerrainMacroMaterial"),
    source.indexOf("export function mergeHaidenWithRocks"),
  );
  // The chunks that sample normal and roughness maps must stay off as well.
  expect(terrain.match(/texture2D\(/g)!.length).toBeLessThanOrEqual(3);
  expect(terrain).toContain("mat.normalMap = null");
  expect(terrain).toContain("mat.roughnessMap = null");
});

it("extends the soft bed beneath the edge while leaving the buried rock core clear", () => {
  const rock = new THREE.PlaneGeometry(2, 2)
    .rotateX(-Math.PI / 2)
    .translate(5, 0, 0);
  const mask = gardenMask(rock, GARDEN_LAYOUT);
  const { data, width } = mask.image;
  const { x, y, z } = gardenMaskBounds;
  const sample = (worldX: number) =>
    data[
      2 *
        (Math.floor((-y * width) / z) * width +
          Math.floor(((worldX - x) * width) / z))
    ];
  expect(sample(3.5)).toBe(0);
  expect(sample(3.85)).toBeGreaterThan(150);
  expect(sample(4.15)).toBe(255);
  expect(sample(4.3)).toBe(0);
  // The route texture is four times taller than it is wide.
  const root = GARDEN_LAYOUT.cherry.find((p) => p.position[2] > -18)!;
  const [rx, , rz] = root.position;
  const column = Math.floor(((rx - x) * width) / z);
  const row = Math.floor(((rz - y) * width) / z);
  expect(data[2 * (row * width + column) + 1]).toBe(255);
  mask.dispose();
  rock.dispose();
});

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

it("retains near blades within the hysteresis band", () => {
  expect(gardenLod(4.1, 4, 0)).toBe(0);
  expect(gardenLod(4.1, 4, 1)).toBe(1);
  expect(gardenLod(4.33, 4, 0)).toBe(1);
  expect(gardenLod(4, 4, 1)).toBe(0);
});

it("preserves the entrance and covers both banks and the rising end of the GLB", async () => {
  const landscape = await load("shrine-landscape-lod0.glb");
  const terrain = landscape.getObjectByName("ShrineTerrain_Hero") as THREE.Mesh;
  const rocks = landscape.getObjectByName("ShrineRocks_Hero") as THREE.Mesh;
  const source = await load("spring-garden.glb");
  for (const child of source.children) {
    const geometry = (child as THREE.Mesh).geometry;
    geometry.computeBoundingBox();
    expect(geometry.boundingBox!.min.y).toBeCloseTo(0, 6);
    const uv = geometry.getAttribute("uv");
    const pos = geometry.getAttribute("position");
    const mobilePart = !["Petal", "Moss"].includes(child.name);
    for (let j = 0; j < pos.count; j++) {
      const weight = mobilePart ? pos.getY(j) / geometry.boundingBox!.max.y : 0;
      expect(uv.getY(j)).toBeCloseTo(weight, 5);
    }
  }
  const scatter = () =>
    scatterGarden(terrain.geometry, rocks.geometry, GARDEN_LAYOUT);
  const plants = scatter();
  const allPairs = plants.filter((p) =>
    ["Anemone", "Buttercup", "Lilac"].includes(p.kind),
  );
  for (const [name, proportion] of [
    ["Anemone", 0.7],
    ["Buttercup", 0.2],
    ["Lilac", 0.1],
  ] as const) {
    const n = allPairs.filter((p) => p.kind === name).length;
    expect(n / allPairs.length).toBeCloseTo(proportion, 1);
  }
  expect(source.children).toHaveLength(11);
  // The GPU fade marks the trailing blades of each unshared ribbon list.
  for (const name of ["Crest", "SpringFar"]) {
    const mesh = source.getObjectByName(name) as THREE.Mesh;
    expect(mesh.geometry.index!.array.every((v, i) => v === i)).toBe(true);
  }
  // Only the added fans behind the home camera are outside the C fingerprint.
  const entrance = plants.filter(
    (p) =>
      p.chunk === 0 && !(p.kind === "Crest" && p.matrix.elements[14] >= 5.34),
  );
  const fingerprint = createHash("sha256");
  for (const p of entrance)
    fingerprint.update(
      JSON.stringify([
        p.kind,
        p.matrix.elements,
        p.tint.toArray(),
        p.compact,
        p.densityRank,
      ]),
    );
  expect(entrance).toHaveLength(32788);
  expect(fingerprint.digest("hex")).toBe(
    "c961d9858e742af52ad3cfb6a6b79052e3126e09483b0dbf2c92ada597d57046",
  );
  const pairs = entrance.filter((p) =>
    ["Anemone", "Buttercup", "Lilac"].includes(p.kind),
  );
  expect(pairs.length).toBeGreaterThan(320);
  for (const side of [-1, 1]) {
    const bank = pairs.filter((p) => p.matrix.elements[12] * side > 0);
    const front = bank.filter((p) => p.matrix.elements[14] > 1.8);
    expect(front.length).toBeGreaterThanOrEqual(12);
    expect(
      bank.filter((p) => p.matrix.elements[12] * side > 8).length,
    ).toBeGreaterThan(20);
    expect(
      bank.filter((p) => p.matrix.elements[14] < -8.5).length,
    ).toBeGreaterThan(60);
  }
  expect(
    pairs.filter((p) => p.kind === "Anemone").length / pairs.length,
  ).toBeCloseTo(0.7, 1);
  expect(
    pairs.filter((p) => p.kind === "Buttercup").length / pairs.length,
  ).toBeCloseTo(0.2, 1);
  expect(
    pairs.filter((p) => p.kind === "Lilac").length / pairs.length,
  ).toBeCloseTo(0.1, 1);
  expect(gardenChunks[0]).toEqual({ start: -18, end: 11, seed: 42651 });
  const roots = gardenRoots(GARDEN_LAYOUT);
  expect(roots).toHaveLength(74);
  expect(new Set(gardenChunks.map((c) => c.seed)).size).toBe(9);
  terrain.geometry.computeBoundingBox();
  const box = terrain.geometry.boundingBox!;
  expect([box.min.x, box.max.x, box.min.z, box.max.z]).toEqual([
    -46, 46, -166, 18,
  ]);
  for (const side of [-1, 1]) {
    expect(plants.some((p) => p.matrix.elements[12] * side > 45)).toBe(true);
    expect(
      plants.some(
        (p) => p.matrix.elements[14] > 17 && p.matrix.elements[12] * side > 4,
      ),
    ).toBe(true);
    expect(
      plants.some(
        (p) =>
          p.kind === "Crest" &&
          p.matrix.elements[14] < -139 &&
          p.matrix.elements[12] * side > 4,
      ),
    ).toBe(true);
  }
  expect(
    plants.some(
      (p) =>
        p.kind === "Anemone" &&
        p.matrix.elements[14] < -139 &&
        Math.abs(p.matrix.elements[12]) < 3.64,
    ),
  ).toBe(true);
  // Beyond the reachable blades only the original shaded terrain is needed.
  expect(
    plants.some((p) => p.kind === "Crest" && p.matrix.elements[14] < -146),
  ).toBe(false);
  const endRay = new THREE.Raycaster(
    new THREE.Vector3(0, 32, -165),
    new THREE.Vector3(0, -1, 0),
  );
  expect(endRay.intersectObject(terrain)[0].point.y).toBeGreaterThan(0);
  const distribution = gardenChunks.map(() => ({
    crestLeft: 0,
    crestRight: 0,
    left: 0,
    right: 0,
    flowers: 0,
    Moss: 0,
    Petal: 0,
  }));
  const repeat = scatter();
  expect(plants.length).toBeGreaterThan(3000);
  expect(repeat.length).toBe(plants.length);
  expect(
    plants.every(
      (p, i) => repeat[i].kind === p.kind && repeat[i].matrix.equals(p.matrix),
    ),
  ).toBe(true);
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const point = new THREE.Vector3();
  const vertex = new THREE.Vector3();
  const counts = new Map<string, number>();
  const bases = [
    ...GARDEN_LAYOUT.lanterns.map((p) => ({ p, width: 0.4, depth: 0.4 })),
    ...GARDEN_LAYOUT.fences.map((p) => ({ p, width: 0.18, depth: 3.5 })),
  ].map(({ p, width, depth }) => ({
    center: new THREE.Vector3(...p.position),
    inverse: new THREE.Matrix4().makeRotationY(-p.rotationY),
    width,
    depth,
  }));
  // Independently check every pivot against the projected rock triangles,
  // including overhangs hidden by backface culling in a downward raycast.
  const byRow = new Map<number, THREE.Triangle[]>();
  const rockPos = rocks.geometry.getAttribute("position");
  const rockPoint = (i: number) =>
    new THREE.Vector3()
      .fromBufferAttribute(rockPos, rocks.geometry.index!.getX(i))
      .setY(0);
  for (let i = 0; i < rocks.geometry.index!.count; i += 3) {
    const tri = new THREE.Triangle(
      rockPoint(i),
      rockPoint(i + 1),
      rockPoint(i + 2),
    );
    for (
      let row = Math.floor(Math.min(tri.a.z, tri.b.z, tri.c.z));
      row <= Math.max(tri.a.z, tri.b.z, tri.c.z);
      row++
    ) {
      const slice = byRow.get(row) ?? [];
      slice.push(tri);
      byRow.set(row, slice);
    }
  }
  const local = new THREE.Vector3();
  for (const [i, p] of plants.entries()) {
    const mesh = source.getObjectByName(p.kind) as THREE.Mesh;
    point.setFromMatrixPosition(p.matrix);
    if (Math.abs(point.x) <= 10.13 && point.z >= -131.13 && point.z <= -114.87)
      throw new Error(`Plant inside Haiden court: ${point.toArray()}`);
    const region = gardenChunks[p.chunk];
    if (point.z < region.start || point.z > region.end)
      throw new Error("Outside chunk");
    const tally = distribution[p.chunk];
    if (p.kind === "Spring" || p.kind === "Crest") {
      tally[point.x < 0 ? "left" : "right"]++;
      if (p.kind === "Crest" && Math.abs(point.x) > 35)
        tally[point.x < 0 ? "crestLeft" : "crestRight"]++;
    } else if (p.kind === "Moss" || p.kind === "Petal") tally[p.kind]++;
    else tally.flowers++;
    local.copy(point).setY(0);
    if (
      Math.abs(point.x) < 8 &&
      byRow.get(Math.floor(point.z))?.some((t) => t.containsPoint(local))
    )
      throw new Error("Rock overlap");
    for (const root of roots) {
      const dz = point.z - root.p[2];
      if (Math.abs(dz) < root.r && Math.hypot(point.x - root.p[0], dz) < root.r)
        throw new Error("Tree overlap");
    }
    for (const base of bases) {
      local.copy(point).sub(base.center).applyMatrix4(base.inverse);
      if (Math.abs(local.x) < base.width && Math.abs(local.z) < base.depth)
        throw new Error(`Base overlap at ${point.toArray()}`);
    }
    // A rotated AABB can overlap the path even when all blades are clear.
    const far = source.getObjectByName(`${p.kind}Far`) as
      | THREE.Mesh
      | undefined;
    const meshes = far ? [mesh, far] : [mesh];
    for (const shape of meshes) {
      const pos = shape.geometry.getAttribute("position");
      const uv = shape.geometry.getAttribute("uv");
      for (let j = 0; j < pos.count; j++) {
        vertex.fromBufferAttribute(pos, j).applyMatrix4(p.matrix);
        const drift =
          springDefaults.windNearBend *
          uv.getY(j) ** 2 *
          (p.kind === "Spring" || p.kind === "Crest" ? 1 : 0.3611);
        if (
          vertex.z + drift >= walkwayEnd &&
          Math.abs(vertex.x) - drift < WALKWAY_WIDTH / 2
        )
          throw new Error(`Walkway overlap: ${p.kind} at ${vertex.toArray()}`);
      }
    }
    const key = (point.x > 0 ? "R" : "L") + p.kind;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (i % 91 !== 0) continue;
    ray.set(new THREE.Vector3(point.x, 32, point.z), down);
    expect(ray.intersectObject(terrain)[0].point.y).toBeCloseTo(point.y, 5);
    expect(ray.intersectObject(rocks)).toHaveLength(0);
  }
  for (const side of ["L", "R"])
    for (const kind of [
      "Moss",
      "Petal",
      "Spring",
      "Crest",
      "Anemone",
      "Buttercup",
      "Lilac",
    ])
      expect(counts.get(side + kind)).toBeGreaterThan(0);
  for (const region of distribution.slice(0, 6)) {
    expect(region.flowers).toBeGreaterThan(180);
    for (const count of Object.values(region)) expect(count).toBeGreaterThan(0);
    expect(region.left).not.toBe(region.right);
    expect(region.flowers).toBeLessThan((region.left + region.right) * 0.03);
  }
  const balance = distribution[0].left / distribution[0].right;
  expect(balance).toBeGreaterThan(0.9);
  expect(balance).toBeLessThan(1.1);
  expect(new Set(distribution.slice(0, 6).map((c) => c.left)).size).toBe(6);
  for (const region of distribution.slice(6)) {
    expect(region.crestLeft).toBeGreaterThan(0);
    expect(region.crestRight).toBeGreaterThan(0);
    expect(region.flowers).toBeGreaterThan(0);
  }
  for (const compact of [false, true]) {
    const pass = buildSpringGarden(
      terrain.geometry,
      rocks.geometry,
      source,
      compact,
      new THREE.Texture(),
    );
    expect(pass.group.children).toHaveLength(1);
    expect(
      pass.group.children.every((m) => m.frustumCulled && !m.castShadow),
    ).toBe(true);
    const viewport = compact
      ? createViewportProfile(360, 800)
      : createViewportProfile(1917, 967);
    const homeTarget = resolveCorridorTarget("/")!;
    const pose = computeRestingPose(homeTarget, viewport);
    const camera = new THREE.PerspectiveCamera(
      pose.fov,
      viewport.width / viewport.height,
      0.1,
      300,
    );
    camera.position.fromArray(pose.position);
    camera.lookAt(...pose.lookAt);
    pass.select(camera);
    const packed = pass.group.getObjectByName(
      "spring-groundcover",
    ) as THREE.Mesh;
    const tris = packed.geometry.drawRange.count / 3;
    const material = packed.material as THREE.MeshStandardMaterial;
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
    Reflect.apply(material.onBeforeCompile, material, [shader]);
    const { gardenPlants, gardenVertices } = shader.uniforms as Record<
      string,
      { value: THREE.DataTexture }
    >;
    const table = gardenPlants.value.image;
    const width = gardenVertices.value.image.width;
    expect(table.width).toBe(1024);
    expect(table.height).toBeLessThanOrEqual(4096);
    expect(width).toBeLessThanOrEqual(gardenVertexStride);
    expect(shader.vertexShader).toContain("gl_VertexID");
    expect(shader.vertexShader).toContain("smoothstep(32.,54.,gardenDistance)");
    expect(shader.fragmentShader).toContain("hillHaze(gl_FragColor.rgb");
    expect(packed.geometry.index!.array).toBeInstanceOf(Uint32Array);
    expect(tris).toBeGreaterThan(0);
    // Estimate the other draws from Neon?s C capture and the C garden at this stop.
    const restOfScene = compact ? 242248 - 1636 : 422858 - 98242;
    expect(tris + restOfScene).toBeLessThanOrEqual(compact ? 275000 : 440000);
    expect(tris).toBeLessThanOrEqual(compact ? 22000 : 112000);
    // Count actual submitted clusters by the plant address in the packed draw.
    const selected = plants.filter((p) => !compact || p.compact);
    expect(table.height).toBe(Math.ceil(selected.length / 256));
    for (const [i, p] of selected.entries()) {
      for (let j = 0; j < 12; j++) {
        if (
          j % 4 !== 3 &&
          table.data[i * 16 + j] !== Math.fround(p.matrix.elements[j])
        )
          throw new Error("Wrong streamed basis");
      }
      if (
        table.data[i * 16 + 12] !== Math.fround(p.tint.r) ||
        table.data[i * 16 + 13] !== Math.fround(p.tint.g) ||
        table.data[i * 16 + 14] !== Math.fround(p.tint.b)
      )
        throw new Error("Wrong streamed tint");
      for (let axis = 0; axis < 3; axis++)
        if (
          table.data[i * 16 + axis * 4 + 3] !==
          Math.fround(p.matrix.elements[12 + axis])
        )
          throw new Error("Wrong transform");
    }
    function countTufts() {
      const { index, drawRange } = packed.geometry;
      const triangles = new Map<number, number>();
      for (let i = 0; i < drawRange.count; i += 3) {
        const v = index!.getX(i);
        const id = Math.floor(v / gardenVertexStride);
        for (let j = 0; j < 3; j++) {
          const key = index!.getX(i + j);
          if (
            id >= selected.length ||
            Math.floor(key / gardenVertexStride) !== id ||
            key % gardenVertexStride >= width
          )
            throw new Error("Invalid garden vertex address");
        }
        triangles.set(id, (triangles.get(id) ?? 0) + 1);
      }
      const nearCost =
        (source.getObjectByName("Spring") as THREE.Mesh).geometry.index!.count /
        3;
      const farCost =
        (source.getObjectByName("SpringFar") as THREE.Mesh).geometry.index!
          .count / 3;
      const ids = [...triangles.keys()];
      for (const id of ids) {
        const plant = selected[id];
        if (plant.kind !== "Crest" && plant.kind !== "Spring") continue;
        point.setFromMatrixPosition(plant.matrix);
        if (point.distanceToSquared(camera.position) > 63 ** 2)
          throw new Error(
            `Isolated grass beyond the mist at ${point.toArray()}`,
          );
      }
      const costs = ids
        .filter((id) => selected[id].kind === "Spring")
        .map((id) => triangles.get(id));
      const crest = ids
        .filter((id) => selected[id].kind === "Crest")
        .map((id) => selected[id].matrix.elements[12]);
      const flowers = ids.filter((id) =>
        ["Anemone", "Buttercup", "Lilac"].includes(selected[id].kind),
      );
      for (const id of flowers) {
        const name = selected[id].kind;
        const n = triangles.get(id)!;
        const geometry = (source.getObjectByName(name) as THREE.Mesh).geometry;
        const far = (source.getObjectByName(`${name}Far`) as THREE.Mesh)
          .geometry;
        if (
          n !== 8 &&
          n * 3 !== geometry.index!.count &&
          n * 3 !== far.index!.count
        )
          throw new Error("Partial flower");
      }
      expect(
        costs.every((n) => n === nearCost || n === farCost || n === 5),
      ).toBe(true);
      const beyond = (id: number) => selected[id].matrix.elements[14] < -108;
      return {
        inCell: (x: number, z: number) =>
          ids.filter((id) => {
            const plant = selected[id];
            const e = plant.matrix.elements;
            return (
              plant.kind === "Crest" &&
              Math.floor(e[12] / 4) === x &&
              Math.floor(e[14] / 4) === z
            );
          }).length,
        endFlowers: flowers.filter(beyond).length,
        endCrest: ids.filter(
          (id) =>
            beyond(id) &&
            selected[id].kind === "Crest" &&
            triangles.get(id) === 2,
        ).length,
        endCenter: ids.filter(
          (id) =>
            selected[id].matrix.elements[14] < walkwayEnd &&
            Math.abs(selected[id].matrix.elements[12]) < 3.6,
        ).length,
        entrance: ids.filter((id) => selected[id].chunk === 0).length,
        firstCrest: ids.filter(
          (id) => selected[id].chunk === 0 && selected[id].kind === "Crest",
        ).length,
        crest,
        pairs: flowers.length,
        near: costs.filter((n) => n === nearCost).length,
        far: costs.filter((n) => n === farCost || n === 5).length,
      };
    }
    const home = countTufts();
    expect(home.far).toBeGreaterThanOrEqual(compact ? 300 : 5191);
    expect(home.pairs).toBeGreaterThan(compact ? 10 : 320);
    if (!compact) {
      // The rays behind the two entrance banks previously retained 16 and 5 fans.
      expect(home.inCell(-8, -9)).toBeGreaterThan(60);
      expect(home.inCell(8, -11)).toBeGreaterThan(20);
      expect(home.near).toBeGreaterThanOrEqual(322);
      expect(home.firstCrest).toBeGreaterThanOrEqual(1682);
      expect(home.crest.filter((x) => x > 18).length).toBeGreaterThan(100);
      expect(home.crest.filter((x) => x < -18).length).toBeGreaterThan(100);
    }
    // Gate 1 has room for both LODs. A busier frame must not permanently
    // truncate the stationary camera's draw range.
    const limit = (used: number) =>
      Reflect.apply(packed.onBeforeRender, packed, [
        { info: { render: { triangles: used } } },
      ]);
    limit(compact ? 273000 : 448000);
    expect(packed.geometry.drawRange.count / 3).toBeLessThanOrEqual(600);
    limit(restOfScene);
    expect(packed.geometry.drawRange.count / 3).toBe(tris);
    const version = packed.geometry.index!.version;
    pass.select(camera);
    expect(packed.geometry.index!.version).toBe(version);
    if (!compact) {
      const small = computeRestingPose(
        homeTarget,
        createViewportProfile(1280, 800),
      );
      camera.aspect = 1280 / 800;
      camera.updateProjectionMatrix();
      camera.lookAt(...small.lookAt);
      pass.select(camera);
      expect(countTufts().near).toBeGreaterThan(150);
      camera.aspect = 1917 / 967;
      // Near-first truncation used to cut this skyline off at |x|=20.5 m.
      camera.fov = 48;
      camera.updateProjectionMatrix();
      camera.position.set(1.35, 1.55, 5.1);
      camera.lookAt(5.4, 0.72, -1.8);
      pass.select(camera);
      const slope = countTufts();
      expect(slope.near).toBeGreaterThan(300);
      expect(slope.crest.some((x) => x > 35)).toBe(true);
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
    camera.position.set(3.86, 0.42, 3.48);
    camera.lookAt(4.7, 0.16, 2.35);
    pass.select(camera);
    expect(countTufts().near).toBeGreaterThan(0);
    // Stress each real stop and each metre of the return trip with the same
    // high non-garden load. These are synthetic budgets, not renderer telemetry.
    const used = compact ? 262674 : 377714;
    const storage = packed.geometry.index!.array;
    for (const gate of [...TORII_GATES, ...TORII_GATES.slice().reverse()]) {
      const stop = computeRestingPose(
        resolveCorridorTarget(gate.path)!,
        viewport,
      );
      camera.position.fromArray(stop.position);
      camera.lookAt(...stop.lookAt);
      pass.select(camera, springDefaults, gate.number === 7 ? 1 : 0);
      expect(packed.visible).toBe(true);
      expect(packed.geometry.index!.array).toBe(storage);
      expect(material.emissive.getHex()).toBe(0);
      expect(material.color.toArray()).toEqual(
        gate.number === 7 ? [0.56, 0.71, 0.79] : [1, 1, 1],
      );
      const initial = countTufts();
      if (!compact && gate.number === 10) {
        expect(initial.inCell(-6, -29)).toBeGreaterThan(20);
        expect(initial.inCell(4, -28)).toBeGreaterThan(30);
        expect(initial.inCell(-1, -36)).toBeGreaterThan(5);
      }
      if (!compact && gate.number === 2) {
        expect(initial.pairs).toBeGreaterThan(130);
        expect(initial.entrance).toBeGreaterThan(4400);
      }
      const before = packed.geometry.drawRange.count / 3;

      limit(used);
      const kept = countTufts();
      if (gate.number === 10) {
        expect(kept.endCrest).toBeGreaterThan(100);
        expect(kept.endFlowers).toBeGreaterThan(10);
        expect(kept.endCenter).toBeGreaterThan(10);
      }
      expect(
        used + packed.geometry.drawRange.count / 3 + 1400,
      ).toBeLessThanOrEqual(compact ? 275000 : 450000);
      expect(pass.group.children.filter((c) => c.visible).length).toBe(1);
      expect(kept.far).toBeGreaterThan(compact ? 280 : 3000);
      expect(kept.pairs).toBeGreaterThan(compact ? 20 : 120);
      if (!compact) expect(kept.near).toBeGreaterThan(200);
      for (const side of [-1, 1])
        if (!compact) expect(kept.crest.some((x) => x * side > 10)).toBe(true);
      limit(0);
      expect(packed.geometry.drawRange.count / 3).toBe(before);
    }
    if (!compact) {
      const medium = createViewportProfile(1280, 800);
      camera.aspect = medium.width / medium.height;
      camera.updateProjectionMatrix();
      for (const gate of TORII_GATES) {
        const stop = computeRestingPose(
          resolveCorridorTarget(gate.path)!,
          medium,
        );
        camera.position.fromArray(stop.position);
        camera.lookAt(...stop.lookAt);
        pass.select(camera);
        limit(used);
        const visible = countTufts();
        expect(visible.near).toBeGreaterThan(100);
        expect(visible.far).toBeGreaterThan(2000);
        expect(visible.pairs).toBeGreaterThan(80);
        expect(
          used + packed.geometry.drawRange.count / 3 + 1400,
        ).toBeLessThanOrEqual(450000);
      }
      camera.aspect = viewport.width / viewport.height;
      camera.updateProjectionMatrix();
    }
    for (const gate of [2, 5, 7, 10]) {
      const z = 8.4 - 10 * (gate - 1);
      camera.position.set(0, pose.position[1], z);
      camera.lookAt(0, pose.lookAt[1], z + pose.position[2] - pose.lookAt[2]);
      pass.select(camera);
      const back = countTufts();
      // With only 12.6 m behind Gate 2, the portrait frustum ends inside
      // the paving before it can reach either bank at the +11 m boundary.
      if (!compact || gate !== 2) expect(back.far).toBeGreaterThan(200);
      if (compact) {
        // Aim at each bank in turn when looking back in portrait.
        for (const side of [-1, 1]) {
          camera.lookAt(10 * side, pose.lookAt[1], z + 11);
          pass.select(camera);
          limit(used);
          const bank = countTufts();
          expect(bank.far).toBeGreaterThan(100);
          expect(bank.crest.some((x) => x * side > 9)).toBe(true);
        }
      }
      if (!compact)
        for (const side of [-1, 1])
          expect(back.crest.some((x) => x * side > 9)).toBe(true);
    }
    for (let i = 0; i <= 180; i++) {
      const z = 8.4 - Math.min(i, 180 - i);
      camera.position.set(0, pose.position[1], z);
      camera.lookAt(0, pose.lookAt[1], z + pose.lookAt[2] - pose.position[2]);
      pass.select(camera);
      limit(used);
      expect(packed.geometry.drawRange.count).toBeGreaterThan(0);
      expect(
        used + packed.geometry.drawRange.count / 3 + 1400,
      ).toBeLessThanOrEqual(compact ? 275000 : 450000);
    }
    camera.position.set(0, 1.6, -168);
    camera.lookAt(0, 2.4, -192);
    pass.select(camera);
    expect(pass.group.children.every((m) => !m.visible)).toBe(true);
    pass.dispose();
  }
}, 30000);

it("reselects the garden per step of travel and keeps every plant that enters", async () => {
  const landscape = await load("shrine-landscape-lod0.glb");
  const mesh = (name: string) => landscape.getObjectByName(name) as THREE.Mesh;
  const source = await load("spring-garden.glb");
  const build = () =>
    buildSpringGarden(
      mesh("ShrineTerrain_Hero").geometry,
      mesh("ShrineRocks_Hero").geometry,
      source,
      false,
      new THREE.Texture(),
    );
  const walked = build();
  const exact = build();
  const camera = new THREE.PerspectiveCamera(52, 1.6, 0.1, 300);
  const look = (z: number) => {
    camera.position.set(0, 1.6, z);
    camera.lookAt(0, 2.4, z - 24);
  };
  const cover = (pass: typeof walked) =>
    (pass.group.getObjectByName("spring-groundcover") as THREE.Mesh).geometry;
  const plants = (pass: typeof walked) => {
    const { index, drawRange } = cover(pass);
    const ids = new Set<number>();
    for (let i = 0; i < drawRange.count; i += 3)
      ids.add(Math.floor(index!.getX(i) / gardenVertexStride));
    return ids;
  };
  // The camera faces the hall in both directions of travel.
  for (const direction of [1, -1]) {
    look(-40);
    walked.select(camera, springDefaults, 0, true);
    const before = cover(walked).index!.version;
    for (let k = 1; k <= 60; k++) {
      look(-40 + (direction * k) / 10);
      walked.select(camera, springDefaults, 0, true);
      if (k % 13) continue;
      exact.select(camera);
      const shown = plants(walked);
      expect([...plants(exact)].filter((id) => !shown.has(id))).toEqual([]);
    }
    expect(cover(walked).index!.version - before).toBeLessThanOrEqual(
      Math.ceil(6 / VIEW_STEP_M),
    );
  }
  walked.dispose();
  exact.dispose();
}, 30_000);
