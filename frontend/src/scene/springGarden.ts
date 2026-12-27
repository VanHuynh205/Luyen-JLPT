import * as THREE from "three";
import { PRE_GATE_STOP_OFFSET_M } from "./cameraRig";
import { DETAIL_STEP_IN_Z, TORII_GATES } from "./corridorMap";
import { WOODLAND_PLACEMENTS } from "./environmentLayout";
import { courtBack, courtFront, courtHalfWidth } from "./shrineHaiden";
import { mulberry32 } from "./toriiTextures";

interface Placement {
  readonly position: readonly [number, number, number];
  readonly scale: number;
  readonly rotationY: number;
}

export interface GardenLayout {
  lanterns: readonly Placement[];
  fences: readonly Placement[];
  cherry: readonly Placement[];
}

export const WALKWAY_WIDTH = 7.2;
const up = new THREE.Vector3(0, 1, 0);
const { smoothstep } = THREE.MathUtils;

// Never interleave later random draws with the approved entrance sequence.
const pilot = { start: -18, end: 11, seed: 42651 };
export const gardenBankWidth = 46;
const innerBankWidth = 38;
export const walkwayEnd = -134;
export const crestReach = 63;
export const bloomReach = 70;
const lastEyeZ =
  TORII_GATES[TORII_GATES.length - 1].z +
  PRE_GATE_STOP_OFFSET_M +
  DETAIL_STEP_IN_Z;
const backHill = { start: -166, end: -108, seed: pilot.seed + 6 * 7919 };
const entranceHill = { start: 11, end: 18, seed: pilot.seed + 7 * 7919 };
const outerBanks = { start: -108, end: 11, seed: pilot.seed + 8 * 7919 };
export const gardenChunks = [
  pilot,
  ...Array.from({ length: 5 }, (_, i) => ({
    start: -36 - i * 18,
    end: -18 - i * 18,
    seed: pilot.seed + (i + 1) * 7919,
  })),
  backHill,
  entranceHill,
  outerBanks,
];
type Species =
  | "Spring"
  | "Crest"
  | "Anemone"
  | "Buttercup"
  | "Lilac"
  | "Moss"
  | "Petal";
export interface Plant {
  chunk: number;
  kind: Species;
  matrix: THREE.Matrix4;
  tint: THREE.Color;
  compact: boolean;
  densityRank: number;
}

// The renderer consumes each transform immediately. Flower retries rewind
// the cursor, so writes to a rejected patch can be overwritten in place.
export interface GardenSink {
  length: number;
  append(
    kind: Species,
    chunk: number,
    rank: number,
    matrix: THREE.Matrix4,
    tint: THREE.Color,
  ): void;
}

// Index the actual exported triangles, including split rock UV seams. Project onto
// XZ only for the footprint test. Interpolate the original Y, never a second heightfield.
function surfaceIndex(geometry: THREE.BufferGeometry, padding: number) {
  const bins = new Map<number, THREE.Triangle[]>();
  const pos = geometry.getAttribute("position");
  const index = geometry.index;
  const point = (i: number) =>
    new THREE.Vector3().fromBufferAttribute(pos, index ? index.getX(i) : i);
  const key = (x: number, z: number) => Math.floor(z) * 256 + Math.floor(x);
  const box = new THREE.Box3();
  for (let i = 0; i < (index?.count ?? pos.count); i += 3) {
    const tri = new THREE.Triangle(point(i), point(i + 1), point(i + 2));
    box.setFromPoints([tri.a, tri.b, tri.c]).expandByScalar(padding);
    if (padding) tri.a.y = tri.b.y = tri.c.y = 0;
    for (let x = Math.floor(box.min.x); x <= box.max.x; x++) {
      for (let z = Math.floor(box.min.z); z <= box.max.z; z++) {
        const id = key(x, z);
        const bin = bins.get(id);
        if (bin) bin.push(tri);
        else bins.set(id, [tri]);
      }
    }
  }
  const empty: THREE.Triangle[] = [];
  return (x: number, z: number) => bins.get(key(x, z)) ?? empty;
}

function boxDistance(x: number, z: number, p: Placement, w: number, d: number) {
  const dx = x - p.position[0];
  const dz = z - p.position[2];
  const c = Math.cos(p.rotationY);
  const s = Math.sin(p.rotationY);
  return Math.max(Math.abs(dx * c - dz * s) - w, Math.abs(dx * s + dz * c) - d);
}

export function gardenRoots(layout: GardenLayout) {
  return [
    ...layout.cherry.map((t) => ({ p: t.position, r: 0.59 * t.scale })),
    ...WOODLAND_PLACEMENTS.filter((t) =>
      t.proto.startsWith("WoodlandTree"),
    ).map((t) => ({
      p: t.position,
      r: (t.proto.includes("Cedar") ? 0.57 : 0.68) * t.scale,
    })),
  ];
}

/** Long work that can pause at every yield, so a frame can be drawn between. */
export type Steps<T> = Generator<undefined, T>;
export type StepsResult<S> = S extends Generator<undefined, infer T>
  ? T
  : never;

export function finishSteps<T>(steps: Steps<T>): T {
  let result = steps.next();
  while (!result.done) result = steps.next();
  return result.value;
}

// 16 samples/m over the route. R is distance to the projected rock silhouette,
// G protects the damp soil around trunks. No extra mesh or coplanar surfaces.
export const gardenMaskBounds = new THREE.Vector4(-16, -116, 32, 128);
export const gardenMask = (rocks: THREE.BufferGeometry, layout: GardenLayout) =>
  finishSteps(gardenMaskSteps(rocks, layout));

export function* gardenMaskSteps(
  rocks: THREE.BufferGeometry,
  layout: GardenLayout,
): Steps<THREE.DataTexture> {
  const n = 512;
  const rows = 2048;
  const { x: left, y: back, z: span } = gardenMaskBounds;
  const step = span / n;
  const rocksAt = surfaceIndex(rocks, 0.55);
  const data = new Uint8Array(n * rows * 2);
  const point = new THREE.Vector3();
  const foot = new THREE.Vector3();
  for (let j = 0; j < rows; j++) {
    const z = back + (j + 0.5) * step;
    if (z < backHill.end || z > pilot.end) continue;
    if (j % 8 === 0) yield;
    for (let i = 0; i < n; i++) {
      const x = left + (i + 0.5) * step;
      if (Math.abs(x) < 3.65 || Math.abs(x) > 8) continue;
      point.set(x, 0, z);
      let distance = 0.55;
      for (const tri of rocksAt(x, z)) {
        tri.closestPointToPoint(point, foot);
        distance = Math.min(distance, foot.distanceTo(point));
        if (distance < 0.001) break;
      }
      data[2 * (j * n + i)] = Math.round(255 * (1 - distance / 0.55));
    }
  }
  // Erode only the buried core. Keeping a band three texel centres wide
  // reaches about 0.16 m beneath overhangs, with no change to grass clearance.
  const exterior = data.slice();
  for (let k = 0; k < data.length; k += 2) {
    if (k % 65536 === 0) yield;
    if (exterior[k] !== 255) continue;
    let inside = true;
    for (let dz = -3; dz <= 3 && inside; dz++)
      for (let dx = -3; dx <= 3; dx++) {
        if (dx * dx + dz * dz <= 10 && exterior[k + 2 * (dz * n + dx)] < 255) {
          inside = false;
          break;
        }
      }
    if (inside) data[k] = 0;
  }
  for (const { p, r } of gardenRoots(layout)) {
    const cx = (p[0] - left) / step - 0.5;
    const cz = (p[2] - back) / step - 0.5;
    const extent = (r + 1) / step;
    yield;
    for (
      let j = Math.max(0, Math.ceil(cz - extent));
      j <= Math.min(rows - 1, cz + extent);
      j++
    )
      for (
        let i = Math.max(0, Math.ceil(cx - extent));
        i <= Math.min(n - 1, cx + extent);
        i++
      ) {
        const d = Math.hypot(i - cx, j - cz) * step - r;
        const k = 2 * (j * n + i) + 1;
        data[k] = Math.max(
          data[k],
          Math.round(255 * (1 - smoothstep(d, -0.15, 0.65))),
        );
      }
  }
  const map = new THREE.DataTexture(data, n, rows, THREE.RGFormat);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export const scatterGarden = (
  ...args: Parameters<typeof scatterGardenSteps>
): Plant[] => finishSteps(scatterGardenSteps(...args));

export function* scatterGardenSteps(
  terrain: THREE.BufferGeometry,
  rocks: THREE.BufferGeometry,
  layout: GardenLayout,
  seed = pilot.seed,
  expanded = false,
  compactOnly = false,
  sink?: GardenSink,
): Steps<Plant[]> {
  const terrainAt = surfaceIndex(terrain, 0);
  const rocksAt = surfaceIndex(rocks, 0.55);
  const plants: Plant[] = [];
  // Expanded editor densities need the original matrices for a second pass.
  const output = !expanded && sink ? sink : plants;
  const allRoots = gardenRoots(layout);
  for (const [chunk, region] of gardenChunks.entries()) {
    const first = output.length;
    const roots = allRoots.filter(
      (t) => t.p[2] > region.start - 3 && t.p[2] < region.end + 3,
    );
    const near = (p: Placement) =>
      p.position[2] > region.start - 4 && p.position[2] < region.end + 4;
    const lanterns = layout.lanterns.filter(near);
    const fences = layout.fences.filter(near);
    const lanternLimit =
      Math.max(...lanterns.map((p) => Math.abs(p.position[0]))) + 2;
    const fenceLimit =
      Math.max(...fences.map((p) => Math.abs(p.position[0]))) + 6;
    const localSeed = seed + region.seed - pilot.seed;
    const rand = mulberry32(localSeed);
    const rank = mulberry32(localSeed + 17);
    const composition = mulberry32(localSeed + 31);
    // Preserve the two composition draws preceding the approved entrance patches.
    if (!chunk) {
      composition();
      composition();
    }
    let extra = false;
    let excluded = 0;
    const sample = new THREE.Vector3();
    const foot = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
    const rotation = new THREE.Quaternion();
    const twist = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const tint = new THREE.Color();
    const matrix = new THREE.Matrix4();
    function plant(x: number, z: number, kind: Species) {
      const ax = Math.abs(x);
      // Pillars end at |x|=2.93, fully inside the paving exclusion.
      const edge = Math.max(ax - WALKWAY_WIDTH / 2, walkwayEnd - z);
      if (edge < 0.045 || z < region.start || z > region.end) return;
      const size = rand();
      const yaw = rand() * 2 * Math.PI;
      if (!chunk) rand(); // Reserved width draw in the entrance sequence.
      const spring = kind === "Spring";
      const crest = kind === "Crest";
      const bloom =
        kind === "Anemone" || kind === "Buttercup" || kind === "Lilac";
      let plinth = Number.POSITIVE_INFINITY;
      let fence = Number.POSITIVE_INFINITY;
      if (ax < lanternLimit)
        for (const p of lanterns)
          if (
            Math.abs(x - p.position[0]) < 2 &&
            Math.abs(z - p.position[2]) < 2
          )
            plinth = Math.min(plinth, boxDistance(x, z, p, 0.4, 0.4));
      if (ax < fenceLimit)
        for (const p of fences)
          if (
            Math.abs(x - p.position[0]) < 6 &&
            Math.abs(z - p.position[2]) < 6
          )
            fence = Math.min(fence, boxDistance(x, z, p, 0.18, 3.5));
      let clearance = kind === "Petal" ? 0.022 : 0.115;
      const margin = Math.min(edge, plinth, fence);
      if (spring) clearance = 0.1;
      if (crest) clearance = 0.52;
      if (bloom) clearance = 0.17;
      if (margin < clearance + 0.015) return;
      let root = Number.POSITIVE_INFINITY;
      // Only distances within the widest root transition affect the plant.
      for (const { p, r } of roots)
        if (Math.abs(x - p[0]) < r + 1.1 && Math.abs(z - p[2]) < r + 1.1)
          root = Math.min(root, Math.hypot(x - p[0], z - p[2]) - r);
      if (root < 0.046) return;
      sample.set(x, 0, z);
      let stone = 0.56;
      for (const tri of rocksAt(x, z)) {
        tri.closestPointToPoint(sample, foot);
        stone = Math.min(stone, foot.distanceTo(sample));
        if (stone < 0.023) return;
      }
      if (kind === "Moss") {
        const spread =
          0.28 +
          0.105 * Math.sin(x * 6 - z * 3) +
          0.078 * Math.cos(z * 7 + x * 4);
        if (
          Math.min(stone, root) > spread ||
          (!chunk && z < -12 && rand() > 0.16)
        )
          return;
        clearance = 0.029;
      }
      if (stone < clearance || root < clearance) return;
      ray.origin.set(x, 32, z);
      const faces = terrainAt(x, z);
      let hit = 0;
      for (; hit < faces.length; hit++) {
        const t = faces[hit];
        if (ray.intersectTriangle(t.a, t.b, t.c, false, foot)) break;
      }
      if (hit === faces.length) return;
      faces[hit].getNormal(normal);
      if (normal.y < 0) normal.negate();
      const field =
        0.52 +
        0.24 * Math.sin(1.61 * x + 0.64 * z) +
        0.17 * Math.sin(z * 2.27 - 0.75 * x) +
        0.12 * Math.cos(4 * x + 3.1 * z);
      tint.setRGB(1, 1, 1);
      if (crest) {
        // Broad, overlapping fans read as a broken silhouette at grazing angles.
        const spread = 1.88 + 0.57 * size;
        scale.set(spread, 1.12 + 0.35 * field + 0.23 * rand(), spread);
        tint
          .setRGB(1, 0.97, 0.83)
          .multiplyScalar(0.72 + 0.31 * field + 0.18 * rand());
      } else if (spring || bloom) {
        // Leave room for both the swept silhouette and the downhill tilt.
        // Shrink the fringe instead of cutting a uniform strip out of the bed.
        const gap = Math.min(margin, root, stone);
        const fringe = smoothstep(
          Math.min(edge, plinth, root),
          0.15,
          0.7 + 0.24 * field,
        );
        const tall =
          spring && (stone < 0.49 || (ax > 5 && fence < 1.2)) && size > 0.74;
        const main = tall
          ? 0.23 + 0.065 * rand()
          : 0.14 + 0.048 * field + 0.032 * rand();
        const transition = chunk
          ? 1
          : smoothstep(z, pilot.start, pilot.start + 3);
        const height =
          THREE.MathUtils.lerp(0.063 + 0.033 * rand(), main, fringe) *
          (0.62 + 0.38 * transition);
        const tilt = Math.sqrt(Math.max(0, 1 - normal.y * normal.y));
        if (spring) {
          const spread = Math.min(
            1.12 + 0.36 * rand(),
            (gap - 0.038 - tilt * height) / 0.17,
          );
          if (spread < 0.35) return;
          scale.set(spread, height / 0.1886, spread);
          tint
            .setRGB(0.91 + 0.18 * size, 1, 0.82 + 0.14 * (1 - size))
            .multiplyScalar(
              (0.64 + 0.32 * field + 0.32 * rand()) * (0.6 + 0.4 * transition),
            );
        } else {
          // Preserve the local grass line. Broaden uphill cups without
          // stretching the stems or moving roots off their terrain triangle.
          const top = height + 0.05 + 0.02 * rand();
          const spread = 1.01 + 0.12 * size + 0.22 * smoothstep(ax, 5, 10);
          if (gap < 0.108 * spread + 0.016 + tilt * top) return;
          scale.set(spread, top / 0.264, spread);
        }
      } else {
        if (kind === "Moss") tint.setScalar(0.58 + 0.42 * field);
        scale.setScalar(
          kind === "Moss" ? 0.73 + rand() * 0.78 : 0.94 + rand() * 0.49,
        );
      }
      const densityRank = extra ? 1 + rank() * 0.5 : rank();
      const compact = bloom || rand() < (spring ? 0.32 : 0.42);
      if (compactOnly && !expanded && !compact) return;
      // Consume the original random draws and count accepted patch samples
      // before excluding roots, so nothing outside the retaining cap is reseeded.
      if (
        region === backHill &&
        ax <= courtHalfWidth + 0.13 &&
        z >= courtBack - 0.13 &&
        z <= courtFront + 0.13
      ) {
        excluded++;
        return;
      }
      rotation
        .setFromUnitVectors(up, normal)
        .multiply(twist.setFromAxisAngle(up, yaw));
      sample.y = foot.y;
      matrix.compose(sample, rotation, scale);
      if (!Array.isArray(output)) {
        output.append(kind, chunk, densityRank, matrix, tint);
        return;
      }
      plants.push({
        chunk,
        densityRank,
        kind,
        matrix: matrix.clone(),
        tint: tint.clone(),
        compact,
      });
    }
    // Append the peripheral strips after all six original draws. Their IDs
    // also seed LOD selection, so inserting samples earlier changes the verge.
    if (
      region === backHill ||
      region === entranceHill ||
      region === outerBanks
    ) {
      for (const side of [-1, 1]) {
        const outer = region === outerBanks;
        // The terrain shader carries the last metres of the end cap. Avoid
        // generating fans unreachable even from the closest detail stop.
        const start = Math.max(region.start, lastEyeZ - crestReach);
        for (let z = start; z < region.end; ) {
          // Match the fan spacing at the old seam, taper over six metres.
          const step =
            region === backHill
              ? 0.61 - 0.27 * smoothstep(z, region.end - 6, region.end)
              : outer
                ? 0.61
                : 0.34;
          const width =
            region === backHill
              ? Math.min(
                  gardenBankWidth,
                  Math.sqrt(
                    Math.max(0, crestReach ** 2 - (z + step - lastEyeZ) ** 2),
                  ),
                )
              : gardenBankWidth;
          for (let x = outer ? innerBankWidth : 0; x < width; x += step) {
            plant(side * (x + rand() * step), z + rand() * step, "Crest");
          }
          z += step;
          yield;
        }
        for (
          let z = Math.max(region.start, lastEyeZ - bloomReach) + 1;
          z < region.end;
          z += 3 + composition() * 3
        ) {
          yield;
          const x = outer ? 13 + composition() * 22 : 5 + composition() * 19;
          const accent = composition() < 0.33 ? "Lilac" : "Buttercup";
          patch(side * x, z, 13, 0.61, accent);
          if (region === backHill)
            patch(
              side *
                (z < walkwayEnd ? composition() * 5 : 5 + composition() * 4),
              z,
              12,
              0.52,
              accent,
            );
        }
      }
      continue;
    }
    // Jittered cells keep both banks connected without a visible lattice.
    // Thin the upper slope progressively, away from the foreground.
    for (const side of [-1, 1]) {
      for (let z = region.start; z < region.end; z += 0.155) {
        yield;
        for (let x = 3.69; x < 17.8; x += 0.155) {
          if (
            rand() <
            0.56 * smoothstep(x, 8, 16) + 0.19 * smoothstep(z, 5, 10)
          )
            continue;
          plant(side * (x + rand() * 0.155), z + rand() * 0.155, "Spring");
        }
      }
    }
    const depth = region.end - region.start;
    if (!chunk) {
      // Concentrate fine shoots along the visible rock margins without
      // repeating the rock positions or planting a ring around every tree.
      for (let i = 0; i < 5600; i++) {
        if (i % 256 === 0) yield;
        const x = (rand() < 0.56 ? -1 : 1) * (3.85 + rand() * 3.1);
        plant(x, -5.8 + rand() * 10.5, "Moss");
      }
    } else {
      for (let i = 0; i < 5200; i++) {
        if (i % 256 === 0) yield;
        const x = (rand() < 0.5 ? -1 : 1) * (3.8 + rand() * 3.55);
        plant(x, region.start + rand() * depth, "Moss");
      }
    }
    // Paired flowers, with a small core and two uneven satellite groups.
    function patch(
      cx: number,
      cz: number,
      count: number,
      radius: number,
      accent: "Lilac" | "Buttercup",
    ) {
      const angle = composition() * Math.PI;
      const firstPair = output.length + excluded;
      // Retry blocked samples locally rather than losing a whole patch to a rock.
      for (let attempt = 0; attempt < count * 5; attempt++) {
        const i = output.length + excluded - firstPair;
        if (i === count) break;
        const core = i < count * 0.6;
        const a = composition() * Math.PI * 2;
        const r = Math.sqrt(composition()) * radius * (core ? 1 : 0.55);
        const offset = core ? 0 : radius * (i % 2 ? 1.52 : -1.26);
        plant(
          cx + Math.cos(a) * r + Math.cos(angle) * offset,
          cz + Math.sin(a) * r * 0.91 + Math.sin(angle) * offset,
          (i * 7 + 3) % 10 < 3 ? accent : "Anemone",
        );
      }
    }
    if (!chunk) {
      for (const [cx, cz, count, radius, accent] of [
        [4.19, 2.54, 17, 0.36, "Buttercup"],
        [5.28, 0.49, 20, 0.47, "Lilac"],
        [6.93, -1.32, 23, 0.61, "Buttercup"],
        [8.48, -4.95, 24, 0.67, "Buttercup"],
        [10.84, -7.64, 16, 0.55, "Lilac"],
        [-4.16, 2.47, 17, 0.38, "Buttercup"],
        [-5.34, 0.97, 19, 0.4, "Lilac"],
        [-6.24, -0.85, 19, 0.5, "Buttercup"],
        [-6.43, -2.49, 22, 0.58, "Buttercup"],
        [-9.29, -5.84, 17, 0.62, "Buttercup"],
        [5.32, -8.88, 15, 0.44, "Lilac"],
        [6.15, -10.6, 20, 0.57, "Buttercup"],
        [8.23, -11.6, 22, 0.67, "Buttercup"],
        [9.56, -15.86, 19, 0.61, "Lilac"],
        [-5.37, -9.04, 17, 0.42, "Buttercup"],
        [-6.02, -10.42, 20, 0.58, "Lilac"],
        [-7.52, -11.85, 22, 0.65, "Buttercup"],
        [-9.59, -15.61, 18, 0.66, "Buttercup"],
        [4.55, -15.38, 12, 0.4, "Buttercup"],
        [-4.57, -15.22, 12, 0.43, "Lilac"],
      ] as const)
        patch(cx, cz, count, radius, accent);
    } else {
      // Independent phase per bank. Stagger the low, middle and high patches in
      // world space. Low islands also lie in the narrow portrait sightline.
      for (const side of [-1, 1]) {
        const phase = composition() * Math.PI * 2;
        // Each six-metre stretch gets three heights in a different order.
        let offset = 0;
        let direction = 1;
        let lilac = 0;
        for (let j = 0; j < 9; j++) {
          if (j % 3 === 0) {
            offset = Math.floor(composition() * 3);
            direction = composition() < 0.5 ? 1 : 2;
            lilac = Math.floor(composition() * 3);
          }
          const band = (offset + j * direction) % 3;
          const z =
            region.start + ((j + 0.24 + 0.52 * composition()) * depth) / 9;
          const count = 14 + Math.floor(composition() * 9);
          const radius = 0.34 + 0.11 * band + 0.09 * composition();
          const accent = j % 3 === lilac ? "Lilac" : "Buttercup";
          for (let retry = 0; retry < 5; retry++) {
            yield;
            const x =
              [4.42, 6.4, 8.9][band] +
              (0.25 + band * 0.43) * Math.sin(phase + z * 0.73 + retry * 2.4);
            const before = output.length;
            patch(
              side * x,
              z + (composition() - 0.5) * (retry ? 2.4 : 0.75),
              count,
              radius,
              accent,
            );
            if (output.length - before >= count * 0.65) break;
            output.length = before;
          }
        }
      }
    }
    // Interleave the distant fans with the upper edge of SpringFar.
    function* crestStrip(start: number, end: number, inner: number) {
      for (const side of [-1, 1]) {
        for (let z = start; z < end; z += 0.34) {
          yield;
          for (let x = inner; x < innerBankWidth - 0.34; x += 0.34) {
            if (
              rand() >
              smoothstep(x, inner, inner + 4) *
                (1 - 0.45 * smoothstep(x, 21, 37))
            )
              continue;
            plant(side * (x + rand() * 0.34), z + rand() * 0.34, "Crest");
          }
        }
      }
    }
    yield* crestStrip(region.start, Math.min(region.end, 5), 10);
    for (const tree of layout.cherry) {
      const [x, , z] = tree.position;
      if (z < region.start || z >= region.end) continue;
      for (let i = 0; i < 26; i++)
        plant(
          Math.sign(x) * (3.68 + rand() * 1.58),
          z + (rand() - 0.5) * 4,
          "Petal",
        );
    }
    // Append the reverse view after the last approved entrance draw.
    if (!chunk) yield* crestStrip(5.34, region.end, 8);
    if (expanded) {
      extra = true;
      const original = plants.length;
      for (let i = first; i < original; i++) {
        const { kind, matrix } = plants[i];
        if (kind === "Moss" || kind === "Petal" || rank() > 0.55) continue;
        const [x, , z] = matrix.elements.slice(12);
        plant(x + (rand() - 0.5) * 0.28, z + (rand() - 0.5) * 0.28, kind);
      }
    }
  }
  const result =
    compactOnly && expanded ? plants.filter((p) => p.compact) : plants;
  if (expanded && sink) {
    for (const p of result)
      sink.append(p.kind, p.chunk, p.densityRank, p.matrix, p.tint);
  }
  return result;
}
