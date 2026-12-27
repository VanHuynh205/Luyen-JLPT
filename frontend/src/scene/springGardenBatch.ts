import * as THREE from "three";
import {
  type GardenSink,
  type Plant,
  bloomReach,
  crestReach,
  walkwayEnd,
} from "./springGarden";
import { springDefaults } from "./springWind";
import { createViewStep } from "./viewStep";

// An indexed WebGL2 draw supplies gl_VertexID directly. The low ten bits
// address the shared prototype table. Higher bits select the transform.
// No per-plant copies of prototype vertices or Uint16 address buffer.
export const gardenVertexStride = 1024;
const springFade = 14;
const crestFade = 23;
const staggerSteps = 23;
const staggerStep = 0.17;
// Blade roots and the ground beneath them share one green.
export const gardenPaletteGLSL = /* glsl */ `
  const vec3 gardenGround = vec3(.054,.124,.017);
  const vec3 gardenTips = vec3(.168,.292,.034);
`;
export const gardenVertexGLSL = /* glsl */ `
  ${gardenPaletteGLSL}
  uniform highp sampler2D gardenPlants;
  uniform highp sampler2D gardenVertices;
`;
export const gardenLookupGLSL = /* glsl */ `
    int plantId = gl_VertexID / ${gardenVertexStride};
    ivec2 cell = ivec2((plantId % 256) * 4, plantId / 256);
    int vertex = gl_VertexID % ${gardenVertexStride};
    vec4 a = texelFetch(gardenPlants,cell,0);
    vec4 b = texelFetch(gardenPlants,cell+ivec2(1,0),0);
    vec4 c = texelFetch(gardenPlants,cell+ivec2(2,0),0);
    vec4 tint = texelFetch(gardenPlants,cell+ivec2(3,0),0);
    vec4 pos = texelFetch(gardenVertices,ivec2(vertex,0),0);
    vec4 n = texelFetch(gardenVertices,ivec2(vertex,1),0);
    vec4 colorLod = texelFetch(gardenVertices,ivec2(vertex,2),0);
    vec4 gardenRoot = vec4(a.w,b.w,c.w,min(2.,colorLod.w));
    mat3 basis = mat3(a.xyz,b.xyz,c.xyz);
    vec3 delta = basis*pos.xyz;
    vec2 bladeUv = vec2(pos.w,n.w);
    vec3 objectNormal = normalize(basis * (n.xyz /
      vec3(dot(a.xyz,a.xyz),dot(b.xyz,b.xyz),dot(c.xyz,c.xyz))));
    vColor = colorLod.rgb*tint.rgb;
    if (gardenRoot.w > .5) {
      // Rooted in the ground colour, then sunlit yellow-green at the tips.
      vColor = mix(gardenGround*.72,vColor*vec3(1.12,1.10,.80),smoothstep(0.,.5,bladeUv.y));
    } else if (bladeUv.x < .55 && bladeUv.y > .6) {
      // Tone mapping bleaches bright petals. Push yellow and lilac, keep white clean.
      float high = max(vColor.r,max(vColor.g,vColor.b));
      float chroma = high - min(vColor.r,min(vColor.g,vColor.b));
      float grey = dot(vColor,vec3(.3333));
      vColor = high > .7 && chroma < .35 ? vec3(1.,.97,.93)*high
        : mix(vec3(grey),vColor,1.+.6*smoothstep(.35,.5,chroma));
    }
    vColor = clamp(vColor,0.,1.);
    float gardenDistance = distance(cameraPosition, gardenRoot.xyz);
    float fadeWidth = tint.w > 40. ? 12. : 3.;
    float growth = tint.w > 0. ? smoothstep(0., fadeWidth, tint.w - gardenDistance) : 1.;
    // The far grass bed replaces the dark roots before the tips disappear.
    if (gardenRoot.w > 1.5) {
      float meadow = smoothstep(32.,54.,gardenDistance);
      vColor = mix(vColor, gardenTips, meadow * (.87 - .31*bladeUv.y));
    }
    // Secondary blades shrink before their indices leave the draw. The
    // shared tips remain anchored on both sides of the hysteresis band.
    if (colorLod.w > 2.) {
      float cutoff = colorLod.w + float(plantId % ${staggerSteps}) * ${staggerStep};
      growth *= smoothstep(0., 3., cutoff - gardenDistance);
    }
    if (gardenRoot.w > 1.5 && abs(gardenRoot.x) > 4.4) {
      delta.xz *= 1. + .36*smoothstep(15.,32.,gardenDistance);
    }
    // Keep the footprint broad as the grass settles into the bank.
    if (gardenRoot.w > 1.5) delta.xz *= 1. + .65*(1.-growth);
    vec3 plantPosition = gardenRoot.xyz + delta * growth;
`;

function table(width: number, height: number) {
  const texture = new THREE.DataTexture(
    new Float32Array(width * height * 4),
    width,
    height,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.needsUpdate = true;
  return texture;
}

export function gardenLod(
  distance: number,
  threshold: number,
  previous: number,
) {
  return distance <= threshold + (previous === 0 ? 0.32 : 0) ? 0 : 1;
}

// spring_pair(..., distant=True) exports two 17-triangle cups. Connect
// the five existing petal tips around each stem, omitting subpixel pollen.
function distantCups(indices: ArrayLike<number>) {
  const cups: number[] = [];
  for (const start of [0, 51]) {
    cups.push(indices[start], indices[start + 1], indices[start + 2]);
    const tip = (i: number) => indices[start + 5 + 6 * i];
    for (let i = 1; i < 4; i++) cups.push(tip(0), tip(i), tip(i + 1));
  }
  return Uint16Array.from(cups);
}

// The final texture height is unknown until scattering ends. Keep temporary
// pages numeric so an entire route never retains a Matrix4 and Color per tuft.
function collectPlants(
  input: Plant[] | ((sink: GardenSink) => void),
  shapes: readonly string[],
) {
  const pageSize = 4096;
  const pages: { data: Float32Array; types: Uint8Array; chunks: Uint8Array }[] =
    [];
  const sink: GardenSink = {
    length: 0,
    append(kind, chunk, rank, matrix, tint) {
      const id = this.length++;
      if (id >= 4096 * 256)
        throw new RangeError("Spring garden exceeds its WebGL2 lookup tables");
      const pageIndex = Math.floor(id / pageSize);
      pages[pageIndex] ??= {
        data: new Float32Array(pageSize * 16),
        types: new Uint8Array(pageSize),
        chunks: new Uint8Array(pageSize),
      };
      const page = pages[pageIndex];
      const j = id % pageSize;
      const k = j * 16;
      const e = matrix.elements;
      for (let n = 0; n < 12; n++) page.data[k + n] = e[n];
      page.data[k + 3] = e[12];
      page.data[k + 7] = e[13];
      page.data[k + 11] = e[14];
      tint.toArray(page.data, k + 12);
      page.data[k + 15] = rank;
      page.types[j] = shapes.indexOf(kind);
      page.chunks[j] = chunk;
    },
  };
  if (typeof input === "function") input(sink);
  else
    for (const p of input)
      sink.append(p.kind, p.chunk, p.densityRank, p.matrix, p.tint);
  return { pages, pageSize, length: sink.length };
}

export function buildGardenBatch(
  input: Plant[] | ((sink: GardenSink) => void),
  source: THREE.Object3D,
  compact: boolean,
) {
  const shapes = [
    "Moss",
    "Petal",
    "Spring",
    "SpringFar",
    "Crest",
    "Anemone",
    "AnemoneFar",
    "Buttercup",
    "ButtercupFar",
    "Lilac",
    "LilacFar",
  ] as const;
  // Each packed near prototype is immediately followed by its distant mesh.
  const paired = shapes.map((name, i) => shapes[i + 1] === `${name}Far`);
  const templates = shapes.map(
    (name) => (source.getObjectByName(name) as THREE.Mesh).geometry,
  );
  const spring = shapes.indexOf("Spring");
  const crest = shapes.indexOf("Crest");
  const moss = shapes.indexOf("Moss");
  const petal = shapes.indexOf("Petal");
  const indexCounts = templates.map((g) => g.index!.count);
  const nearUpgrade = indexCounts[spring] - indexCounts[spring + 1];
  const distant = templates.map((g, i) => {
    const indices = g.index!.array;
    if (i === crest) return indices.subarray(0, 6);
    if (i === spring + 1) return indices.subarray(0, 15);
    return paired[i - 1] ? distantCups(indices) : indices;
  });
  const width = templates.reduce(
    (sum, g) => sum + g.getAttribute("position").count,
    0,
  );
  const plants = collectPlants(input, shapes);
  const rows = Math.max(1, Math.ceil(plants.length / 256));
  if (width > gardenVertexStride || rows > 4096)
    throw new RangeError("Spring garden exceeds its WebGL2 lookup tables");
  const vertices = table(width, 3);
  const data = vertices.image.data as Float32Array;
  let base = 0;
  const starts = templates.map((g, id) => {
    const start = base;
    const name = shapes[id];
    const debugLod =
      name === "Spring" ? 1 : ["SpringFar", "Crest"].includes(name) ? 2 : 0;
    const fade = id === crest ? crestFade : springFade;
    const p = g.getAttribute("position");
    const n = g.getAttribute("normal");
    const uv = g.getAttribute("uv");
    const color = g.getAttribute("color");
    for (let i = 0; i < p.count; i++, base++) {
      data.set([p.getX(i), p.getY(i), p.getZ(i), uv.getX(i)], 4 * base);
      data.set(
        [n.getX(i), n.getY(i), n.getZ(i), uv.getY(i)],
        4 * (width + base),
      );
      data.set(
        [
          color.getX(i),
          color.getY(i),
          color.getZ(i),
          debugLod === 2 && i >= distant[id].length ? fade : debugLod,
        ],
        4 * (2 * width + base),
      );
    }
    return start;
  });
  const matrices = table(1024, rows);
  const transforms = matrices.image.data as Float32Array;
  const types = new Uint8Array(plants.length);
  const ranks = new Float32Array(plants.length);
  const reaches = new Float32Array(plants.length);
  const crestDepth = new Float32Array(plants.length);
  const originalReach = new Float32Array(plants.length);
  const farLods = new Uint8Array(plants.length).fill(1);
  // Cull small cells before visiting individual plants. Keep only numeric
  // lookup data after packing, so Matrix4 and Color objects can be collected.
  const cells = new Map<
    number,
    { box: THREE.Box3; ids: number[]; reach: number }
  >();
  const position = new THREE.Vector3();
  for (let p = 0; p < plants.pages.length; p++) {
    const offset = p * plants.pageSize;
    const count = Math.min(plants.length - offset, plants.pageSize);
    if (count <= 0) break;
    const page = plants.pages[p];
    transforms.set(page.data.subarray(0, count * 16), offset * 16);
    types.set(page.types.subarray(0, count), offset);
  }
  for (let i = 0; i < plants.length; i++) {
    const k = i * 16;
    position.set(transforms[k + 3], transforms[k + 7], transforms[k + 11]);
    ranks[i] = transforms[k + 15];
    const stagger = ((i * 37) % 113) / 113;
    const distantFan = types[i] === crest && stagger < 0.13;
    let reach = 30;
    if (types[i] === spring)
      reach = compact ? 21 + 17 * stagger : 13 + 13 * stagger;
    if (types[i] === moss) reach = 8;
    if (types[i] === crest) {
      reach = distantFan ? 52 + ranks[i] * 18 : 39 + ranks[i] * 5;
      // Stagger the axial fade separately, leaving the oblique skyline intact.
      crestDepth[i] = distantFan ? reach : 26.5 + 4 * (1 - stagger);
    }
    // Keep the foreground's upgrade allowance independent of the new
    // ridge samples and their cheaper indices.
    const page = plants.pages[Math.floor(i / plants.pageSize)];
    if (page.chunks[i % plants.pageSize] < 6) originalReach[i] = reach * reach;
    if (types[i] === crest) {
      reach = crestReach - 8 * (1 - stagger);
    } else if (types[i] === spring) {
      if (stagger < 0.027) reach = 48 + 480 * stagger;
    } else if (paired[types[i]]) {
      // Only the rising centre behind the last gate needs blooms at 60 m.
      reach =
        position.z < walkwayEnd && Math.abs(position.x) < 6
          ? bloomReach - 5 * (1 - stagger)
          : 48 + 13 * stagger;
    }
    transforms[k + 15] = types[i] === moss || types[i] === petal ? 0 : reach;
    reaches[i] = reach;
    // A distant flower must not keep every short blade in its cell live.
    const key =
      (Math.floor(position.z / 4) * 64 + Math.floor(position.x / 4)) * 4 +
      (reach <= 38 ? 0 : reach <= 48 ? 1 : 2);
    let cell = cells.get(key);
    if (!cell) {
      cell = { box: new THREE.Box3(), ids: [], reach: 0 };
      cells.set(key, cell);
    }
    cell.reach = Math.max(cell.reach, reach);
    cell.box.expandByPoint(position);
    cell.ids.push(i);
  }
  const tiles = Array.from(cells.values(), ({ box, ids, reach }) => ({
    box: box.expandByScalar(0.55),
    sphere: box.getBoundingSphere(new THREE.Sphere()),
    ids: Uint32Array.from(ids),
    reach,
  }));
  const geometry = new THREE.BufferGeometry();
  // Keys are indirect. Three cannot infer bounds from world positions.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 8, -74), 105);
  const capacity = compact ? 22000 : 112000;
  const index = new THREE.BufferAttribute(
    new Uint32Array(capacity * 3),
    1,
  ).setUsage(THREE.DynamicDrawUsage);
  geometry.setIndex(index);
  geometry.setDrawRange(0, 0);
  const view = createViewStep(2 / 3);
  const { frustum } = view;
  const bounds = new THREE.Sphere(new THREE.Vector3(), 0.32);
  const lods = new Uint8Array(plants.length).fill(1);
  const next = new Int32Array(plants.length);
  const heads = new Int32Array(96);
  let lastGrass = -1;
  let lastFlower = -1;
  let lastMoss = -1;
  let submitted = 0;
  let drawn = 0;
  const ends = new Uint32Array(Math.min(plants.length, capacity / 2));
  return {
    geometry,
    vertices,
    matrices,
    // The opaque garden draws last. Leave room for the transparent overlays,
    // petal pool and optional final pass, including on a shadow refresh frame.
    get visible() {
      return submitted > 0;
    },
    limit(used: number) {
      const remaining = (compact ? 275000 : 450000) - used - 1400;
      // Only trim whole clusters, and restore the complete list next frame.
      let n = drawn;
      if (submitted > remaining * 3) {
        let hi = drawn;
        n = 0;
        while (n < hi) {
          const mid = (n + hi) >>> 1;
          if (ends[mid] <= remaining * 3) n = mid + 1;
          else hi = mid;
        }
      }
      geometry.setDrawRange(0, n ? ends[n - 1] : 0);
    },
    select(camera: THREE.Camera, settings = springDefaults, moving = false) {
      if (
        !view.update(camera, moving) &&
        lastGrass === settings.grassDensity &&
        lastFlower === settings.flowerDensity &&
        lastMoss === settings.mossCoverage
      )
        return;
      lastGrass = settings.grassDensity;
      lastFlower = settings.flowerDensity;
      lastMoss = settings.mossCoverage;
      heads.fill(-1);
      let baseIndices = 0;
      const eye = camera.position;
      const { margin } = view;
      for (const tile of tiles) {
        if (
          tile.box.distanceToPoint(eye) > tile.reach + margin ||
          !frustum.intersectsBox(tile.box)
        )
          continue;
        // Only boundary cells need individual sphere tests.
        let inside = true;
        for (const plane of frustum.planes) {
          if (plane.distanceToPoint(tile.sphere.center) < tile.sphere.radius) {
            inside = false;
            break;
          }
        }
        for (let j = 0; j < tile.ids.length; j++) {
          const i = tile.ids[j];
          const type = types[i];
          const rank = ranks[i];
          if (
            rank >=
            (type === spring || type === crest
              ? lastGrass
              : type === moss
                ? lastMoss
                : type === petal
                  ? 1
                  : lastFlower)
          )
            continue;
          const k = i * 16;
          const dx = eye.x - transforms[k + 3];
          const dy = eye.y - transforms[k + 7];
          const dz = eye.z - transforms[k + 11];
          const d2 = dx * dx + dy * dy + dz * dz;
          const distance = Math.sqrt(d2);
          if (distance > reaches[i] + margin) continue;
          if (!inside) {
            bounds.center.set(
              transforms[k + 3],
              transforms[k + 7],
              transforms[k + 11],
            );
            bounds.radius = type === crest ? 0.55 : 0.32;
            if (!frustum.intersectsSphere(bounds)) continue;
          }
          if (type === spring) {
            lods[i] = gardenLod(
              distance,
              (compact ? 6 : 7.4) + (i % 17) * 0.17,
              lods[i],
            );
          } else if (paired[type]) {
            lods[i] = gardenLod(
              distance,
              (compact ? 6 : 8) + (i % 13) * 0.19,
              lods[i],
            );
          }
          const threshold =
            type === crest ? crestFade : type === spring ? springFade : 16;
          farLods[i] = gardenLod(
            distance,
            threshold + (i % staggerSteps) * staggerStep,
            farLods[i],
          );
          if (
            d2 <= originalReach[i] &&
            (type !== crest || Math.abs(dz) <= crestDepth[i])
          )
            baseIndices +=
              indexCounts[
                type === spring
                  ? spring + 1
                  : paired[type]
                    ? type + lods[i]
                    : type
              ];
          // Mix distances beyond the foreground. Even a short draw on a
          // shadow frame retains tufts on both skylines, without a cut line.
          const priority =
            type === crest
              ? 10 + 25 * rank + 0.095 * distance
              : distance < 12
                ? distance
                : 12 +
                  Math.min(16, distance - 12) * (0.26 + 1.42 * rank) +
                  0.063 * (distance - 12);
          const bin = Math.min(heads.length - 1, Math.floor(priority * 2));
          next[i] = heads[bin];
          heads[bin] = i;
        }
      }
      submitted = 0;
      drawn = 0;
      const maxIndices = capacity * 3;
      // Protect the approved foreground when several distant banks overlap.
      let spare = Math.max(
        maxIndices - baseIndices,
        (compact ? 55 : 400) * nearUpgrade,
      );
      outer: for (let h = 0; h < heads.length; h++)
        for (let i = heads[h]; i !== -1; i = next[i]) {
          const base = types[i];
          let type = paired[base] ? base + lods[i] : base;
          if (type === spring) {
            if (spare >= nearUpgrade) spare -= nearUpgrade;
            else type++;
          }
          const src = farLods[i] ? distant[type] : templates[type].index!.array;
          if (submitted + src.length > maxIndices) break outer;
          const offset = i * gardenVertexStride + starts[type];
          for (let j = 0; j < src.length; j++)
            index.array[submitted++] = offset + src[j];
          ends[drawn++] = submitted;
        }
      geometry.setDrawRange(0, submitted);
      index.clearUpdateRanges();
      if (submitted) index.addUpdateRange(0, submitted);
      index.needsUpdate = true;
    },
    dispose() {
      geometry.dispose();
      vertices.dispose();
      matrices.dispose();
    },
  };
}
