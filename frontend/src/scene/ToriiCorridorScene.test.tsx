import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useGLTF, useTexture } from "@react-three/drei";
import { useLoader } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { WebGLObjects } from "three/src/renderers/webgl/WebGLObjects.js";
import { WebGLShadowMap } from "three/src/renderers/webgl/WebGLShadowMap.js";
import { describe, expect, it, vi } from "vitest";
import {
  SAKURA_PETAL_WAVE_CONFIG,
  SakuraPetalWavePool,
  createCurvedPetalGeometry,
} from "./SakuraPetals";
import {
  SPRING_DAYLIGHT_LIGHTING,
  computeLanternGlow,
  lanternPairZ,
  loadEnvironment,
  preloadEnvironment,
  resolveAtmosphereTarget,
  shadowFocusZ,
} from "./ToriiAtmosphere";
import {
  type MergedGltfBuckets,
  RENDERED_TORII_MODEL_PATHS,
  SAKURA_TREE_ENTRIES,
  applyBotanicalRoughness,
  bakesShadows,
  beginUploadFrame,
  buildMergedGltfBuckets,
  cancelActiveCameraTween,
  clearStoneTextureCache,
  clearToriiLoaderCaches,
  computeShojiEmissiveIntensity,
  configurePbrAnisotropy,
  createFoliageRenderer,
  crownLod,
  estimateBucketDrawCalls,
  estimateMaterialDrawPasses,
  estimateSceneDrawCalls,
  foliageDetail,
  getStoneTexturePaths,
  handleWindowOfflineForLoaders,
  hiddenByGate,
  hullPoints,
  markToriiLoaderCacheDirty,
  markToriiSceneAssetsReady,
  preloadToriiModels,
  preloadToriiTextures,
  recoverToriiLoaderCachesIfNeeded,
  resetToriiLoaderRecoveryForTest,
  resolveEffectiveStoneTextureTier,
  resolvePetalMode,
  runCameraTransition,
  shouldKeepRendering,
} from "./ToriiCorridorScene";
import { ASSETS_3D } from "./assetManifest";
import { createViewportProfile } from "./cameraRig";
import { resolveDesktopLookY } from "./cameraRig";
import {
  ACTIVE_GATE_COUNT,
  HORIZON_GATES,
  TORII_GATES,
  TOTAL_VISUAL_GATES,
  resolveCorridorTarget,
} from "./corridorMap";
import { resolveQualityBudget } from "./qualityTier";
import { TORII_SCENE_PALETTE } from "./tokens";
import { HENGAKU_GLYPHS, getHengakuTileUv, mulberry32 } from "./toriiTextures";
import { VIEW_STEP_M } from "./viewStep";

interface GlbJsonChunk {
  meshes?: Array<{
    name?: string;
    primitives?: Array<{ material?: number }>;
  }>;
  materials?: Array<{
    name?: string;
    alphaMode?: string;
    doubleSided?: boolean;
    emissiveFactor?: [number, number, number];
    pbrMetallicRoughness?: {
      baseColorFactor?: [number, number, number, number];
      metallicFactor?: number;
      roughnessFactor?: number;
    };
  }>;
}

function buildGroupFromGlbJson(glbFilePath: string): {
  root: THREE.Group;
  dispose: () => void;
} {
  const buf = readFileSync(glbFilePath);
  // GLB header: magic (4 bytes "glTF") + version (4) + length (4) + chunk0Length (4) + chunk0Type (4 "JSON")
  expect(buf.toString("ascii", 0, 4)).toBe("glTF");
  const jsonLength = buf.readUInt32LE(12);
  const json = JSON.parse(
    buf.subarray(20, 20 + jsonLength).toString("utf8"),
  ) as GlbJsonChunk;

  const root = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = (json.materials ?? []).map((m) => {
    const pbr = m.pbrMetallicRoughness;
    const base = pbr?.baseColorFactor ?? [1, 1, 1, 1];
    const emissive = m.emissiveFactor ?? [0, 0, 0];
    return new THREE.MeshStandardMaterial({
      name: m.name ?? "",
      color: new THREE.Color(base[0], base[1], base[2]),
      emissive: new THREE.Color(emissive[0], emissive[1], emissive[2]),
      roughness: pbr?.roughnessFactor ?? 0.5,
      metalness: pbr?.metallicFactor ?? 0,
      transparent: m.alphaMode === "BLEND",
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    });
  });

  let defaultMaterial: THREE.MeshStandardMaterial | null = null;
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      let mat =
        prim.material !== undefined ? materials[prim.material] : undefined;
      if (!mat) {
        // Matches Three.js GLTFLoader default material when a GLB shares a runtime material override.
        if (!defaultMaterial) {
          defaultMaterial = new THREE.MeshStandardMaterial({
            name: "DefaultGltfPlaceholder",
          });
          materials.push(defaultMaterial);
        }
        mat = defaultMaterial;
      }
      const geom = new THREE.PlaneGeometry(1, 1);
      geometries.push(geom);
      const node = new THREE.Mesh(geom, mat);
      node.name = mesh.name ?? "";
      root.add(node);
    }
  }

  return {
    root,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

const modelsDir = resolve(__dirname, "../../public/assets/3d/models");

describe("corridor foliage GLBs", () => {
  const files = [
    "sakura-tree-lod0.glb",
    "sakura-tree-b-lod0.glb",
    "sakura-tree-lod1.glb",
    "shrine-woodland-lod0.glb",
  ];
  async function loadTrees(legacy = false) {
    const loader = new GLTFLoader();
    // Node has no WebP decoder. Parse the real indices, attributes and instancing extensions.
    loader.register(() => ({
      name: "geometryOnly",
      loadMaterial: async () => new THREE.MeshStandardMaterial(),
    }));
    const dir = legacy
      ? resolve(
          __dirname,
          "../../../infra/assets/3d/corridor-upgrade/baseline-a-glbs",
        )
      : modelsDir;
    return Promise.all(
      files.map(async (file) => {
        const bytes = readFileSync(resolve(dir, file));
        const json = JSON.parse(
          bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8"),
        );
        if (!legacy) {
          expect(json.extensionsRequired).toContain("KHR_mesh_quantization");
          expect(json.extensionsRequired).toContain("EXT_mesh_gpu_instancing");
          expect(json.images?.length ?? 0).toBe(
            file === files[0] || file === files[3] ? 3 : 0,
          );
        }
        return (await loader.parseAsync(Uint8Array.from(bytes).buffer, ""))
          .scene;
      }),
    );
  }
  async function loadSprays() {
    const bytes = readFileSync(resolve(modelsDir, "foliage-sprays.glb"));
    return (
      await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "")
    ).scene;
  }
  it("skips the metalness read on materials that are not metal", () => {
    // GLTFLoader hands the packed texture to both slots, even with a zero factor.
    const packed = new THREE.Texture();
    for (const [metalness, expected] of [
      [0, null],
      [0.4, packed],
    ] as const) {
      const material = new THREE.MeshStandardMaterial({
        map: new THREE.Texture(),
        roughnessMap: packed,
        metalnessMap: packed,
        metalness,
      });
      const root = new THREE.Group();
      root.add(new THREE.Mesh(new THREE.PlaneGeometry(), material));
      const { opaque } = buildMergedGltfBuckets(root);
      const merged = opaque!.material as THREE.MeshStandardMaterial;
      expect(merged.metalnessMap).toBe(expected);
      expect(merged.roughnessMap).toBe(packed);
      const single = material.clone();
      configurePbrAnisotropy(single, 1);
      expect(single.metalnessMap).toBe(expected);
    }
  });
  it("follows a shadow bake with one clean frame, and never waits for a bake that cannot run", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const state = { setBlending() {}, setScissorTest() {} };
    const shadowMap = new WebGLShadowMap(
      {
        getRenderTarget: () => null,
        getActiveCubeFace: () => 0,
        getActiveMipmapLevel: () => 0,
        setRenderTarget() {},
        state: {
          ...state,
          buffers: { color: { setClear() {} }, depth: { setTest() {} } },
        },
      } as never,
      {} as never,
      { maxTextureSize: 4096 } as never,
    );
    shadowMap.enabled = true;
    shadowMap.autoUpdate = false;
    shadowMap.needsUpdate = true;
    expect(bakesShadows(true, shadowMap)).toBe(true);
    // Without a casting light three leaves the flag up for good.
    shadowMap.render([], scene, camera);
    expect(shadowMap.needsUpdate).toBe(true);
    expect(bakesShadows(false, shadowMap)).toBe(false);
    shadowMap.enabled = false;
    expect(bakesShadows(true, shadowMap)).toBe(false);
    shadowMap.enabled = true;
    shadowMap.needsUpdate = false;
    expect(bakesShadows(true, shadowMap)).toBe(false);
  });
  it("reselects when only the size of the picture changes", async () => {
    const roots = await loadTrees();
    const build = () =>
      createFoliageRenderer({
        family: "sakura",
        roots: roots.slice(0, 3),
        highTier: false,
        legacy: false,
      });
    const resized = build();
    const fresh = build();
    const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 300);
    camera.position.set(0, 1.6, 8.4);
    camera.lookAt(0, 3, -16);
    const drawn = (r: typeof fresh) =>
      (r.group.getObjectByName("sakura-trees-indexed") as THREE.Mesh).geometry
        .drawRange.count;
    resized.update(camera, 0, false, 1);
    const full = drawn(resized);
    resized.update(camera, 0, false, 0.5);
    fresh.update(camera, 0, false, 0.5);
    expect(drawn(resized)).toBeLessThan(full);
    expect(drawn(resized)).toBe(drawn(fresh));
    resized.dispose();
    fresh.dispose();
  });
  it("bounds a shoot in any orientation by its hull", async () => {
    const sprays = await loadSprays();
    const point = new THREE.Vector3();
    for (const name of ["Cherry_Spray_0", "Leaf_Spray_0", "Cedar_Spray_0"]) {
      const { geometry } = sprays.getObjectByName(name) as THREE.Mesh;
      const all = geometry.getAttribute("position");
      const hull = hullPoints([geometry]);
      expect(hull.length).toBeLessThan(all.count / 2);
      for (let i = 0; i < 20; i++) {
        const turn = new THREE.Matrix4().makeRotationFromEuler(
          new THREE.Euler(i, i * 1.7, i * 2.3),
        );
        const box = new THREE.Box3();
        const exact = new THREE.Box3();
        for (const p of hull)
          box.expandByPoint(point.copy(p).applyMatrix4(turn));
        for (let v = 0; v < all.count; v++)
          exact.expandByPoint(
            point.fromBufferAttribute(all, v).applyMatrix4(turn),
          );
        expect(box.expandByScalar(1e-4).containsBox(exact)).toBe(true);
      }
    }
  });
  it("hides a shoot behind a gate only if no eye on the way can see it", () => {
    const random = mulberry32(5);
    const between = (a: number, b: number) => a + (b - a) * random();
    let hidden = 0;
    for (let i = 0; i < 60_000; i++) {
      const sign = random() < 0.5 ? 1 : -1;
      const a = new THREE.Vector3(0, 1.6, between(-100, 0));
      const b = a.clone();
      b.y += between(-0.1, 0.1);
      b.z += 2 * sign;
      const centre = new THREE.Vector3(
        between(-14, 14),
        between(1, 12),
        a.z + sign * between(14, 60),
      );
      const box = new THREE.Box3().setFromCenterAndSize(
        centre,
        new THREE.Vector3().setScalar(between(0.1, 0.6)),
      );
      if (!hiddenByGate(a, b, box)) continue;
      hidden++;
      for (const t of [0.2, 0.5, 0.8]) {
        const eye = a.clone().lerp(b, t);
        expect(hiddenByGate(eye, eye, box)).toBe(true);
      }
    }
    expect(hidden).toBeGreaterThan(200);
  });
  it("keeps every painted spray inside the shoot it replaces", async () => {
    const group = new THREE.Group();
    group.add(...(await loadTrees()));
    const sprays = await loadSprays();
    for (const [kind, names] of [
      [
        "Cherry",
        [
          "Sakura_VariantA",
          "Sakura_VariantA_Canopy",
          "Sakura_Mid_A",
          "Sakura_Far_A",
        ],
      ],
      [
        "Leaf",
        [
          "WoodlandTree_WideCanopy",
          "WoodlandTree_WideCanopy_Canopy",
          "WoodlandTree_WideCanopy_Far",
        ],
      ],
      ["Cedar", ["WoodlandTree_TallCedar", "WoodlandTree_TallCedar_Far"]],
      ["Azalea", ["Shrub_Azalea_Proto", "far"]],
      ["Fern", ["Shrub_Fern_Proto", "far"]],
    ] as const) {
      const box = (name: string, from: THREE.Object3D) =>
        new THREE.Box3().setFromBufferAttribute(
          (from.getObjectByName(name) as THREE.Mesh).geometry.getAttribute(
            "position",
          ) as THREE.BufferAttribute,
        );
      const envelope = box(names[0], group).expandByScalar(0.011);
      for (const suffix of ["", "_Lite"]) {
        let previous = Number.POSITIVE_INFINITY;
        names.forEach((_, level) => {
          const lite = `${kind}_Spray_${level}${suffix}`;
          const name = sprays.getObjectByName(lite)
            ? lite
            : `${kind}_Spray_${level}`;
          const { geometry } = sprays.getObjectByName(name) as THREE.Mesh;
          // Aisle, gate and lantern clearances are checked on the old shoots.
          expect(envelope.containsBox(box(name, sprays))).toBe(true);
          const uv = geometry.getAttribute("uv");
          for (let i = 0; i < uv.count; i++) expect(uv.getX(i)).toBe(1);
          expect(geometry.getAttribute("color").count).toBe(uv.count);
          expect(geometry.index!.count).toBeLessThan(previous);
          previous = geometry.index!.count;
        });
      }
    }
  });
  it("retains all six distinct crowns, root skirts, shoot transforms, bark seams and mobile headroom", async () => {
    const manifest = JSON.parse(
      readFileSync(resolve(modelsDir, "../asset-manifest.json"), "utf8"),
    );
    expect(manifest.mobileBytes).toBeLessThanOrEqual(5_033_164);
    const roots = await loadTrees();
    const group = new THREE.Group();
    group.add(...roots);
    const signatures = new Set<number>();
    for (const key of ["A", "B", "C", "WideCanopy", "Leaning", "TallCedar"]) {
      const cherry = key.length === 1;
      const base = cherry ? `Sakura_Variant${key}` : `WoodlandTree_${key}`;
      const wood = group.getObjectByName(`${base}_Wood`) as THREE.Mesh;
      const farWood = group.getObjectByName(`${base}_WoodFar`) as THREE.Mesh;
      const near = group.getObjectByName(base) as THREE.InstancedMesh;
      const pos = wood.geometry.getAttribute("position");
      expect(farWood.geometry.getAttribute("position").array).toEqual(
        pos.array,
      );
      expect(farWood.geometry.index!.count).toBeGreaterThan(0);
      wood.geometry.computeBoundingBox();
      expect(wood.geometry.boundingBox!.min.y).toBeCloseTo(-0.4);
      signatures.add(wood.geometry.boundingBox!.max.y);
      const normal = wood.geometry.getAttribute("normal");
      expect(normal.normalized).toBe(true);
      if (!cherry) {
        const uv = wood.geometry.getAttribute("uv");
        const at = (i: number) =>
          new THREE.Vector3().fromBufferAttribute(pos, i);
        for (let i = 0; i < (key === "TallCedar" ? 32 : 16) * 17; i += 17) {
          const pixels = Math.abs(uv.getY(i + 17) - uv.getY(i)) * 1024;
          expect(pixels / at(i).distanceTo(at(i + 17))).toBeGreaterThan(350);
          expect(
            new THREE.Vector3()
              .fromBufferAttribute(normal, i)
              .distanceTo(
                new THREE.Vector3().fromBufferAttribute(normal, i + 16),
              ),
          ).toBeLessThan(0.012);
        }
      }
      const names = cherry
        ? [base, `${base}_Canopy`, `Sakura_Mid_${key}`, `Sakura_Far_${key}`]
        : key === "TallCedar"
          ? [base, `${base}_Far`]
          : [base, `${base}_Canopy`, `${base}_Far`];
      let previous = Number.POSITIVE_INFINITY;
      for (const name of names) {
        const shoots = group.getObjectByName(name) as THREE.InstancedMesh;
        expect(shoots.instanceMatrix.array).toEqual(near.instanceMatrix.array);
        const triangles = (shoots.geometry.index!.count * shoots.count) / 3;
        expect(triangles).toBeLessThan(previous);
        previous = triangles;
        shoots.computeBoundingBox();
        for (const end of ["min", "max"] as const)
          expect(
            shoots.boundingBox![end].distanceTo(near.boundingBox![end]),
          ).toBeLessThan(0.15);
        expect(shoots.boundingBox!.max.z).toBeGreaterThan(1.6);
        expect(shoots.boundingBox!.min.z).toBeLessThan(-1.6);
        if (cherry) {
          const uv = shoots.geometry.getAttribute("uv");
          for (let i = 0; i < uv.count; i++)
            expect(uv.getX(i)).toBeLessThan(0.5);
        }
      }
    }
    expect(signatures.size).toBe(6);
  });
  it("keeps the aisle, gate timbers and lantern roofs clear at all 26 placements", async () => {
    const group = new THREE.Group();
    group.add(...(await loadTrees()));
    const p = new THREE.Vector3();
    const local = new THREE.Matrix4();
    const world = new THREE.Matrix4();
    for (const tree of SAKURA_TREE_ENTRIES) {
      const key = tree.variant;
      const base = `Sakura_Variant${key}`;
      for (const name of [
        `${base}_Wood`,
        base,
        `${base}_Canopy`,
        `Sakura_Mid_${key}`,
        `Sakura_Far_${key}`,
      ]) {
        const obj = group.getObjectByName(name) as THREE.Mesh;
        const vertices = obj.geometry.getAttribute("position");
        const count = obj instanceof THREE.InstancedMesh ? obj.count : 1;
        for (let j = 0; j < count; j++) {
          if (obj instanceof THREE.InstancedMesh) obj.getMatrixAt(j, local);
          else local.identity();
          world.multiplyMatrices(tree.matrix, local);
          for (let i = 0; i < vertices.count; i++) {
            p.fromBufferAttribute(vertices, i).applyMatrix4(world);
            const x = Math.abs(p.x);
            const dz = Math.abs(
              p.z + 10 * THREE.MathUtils.clamp(Math.round(-p.z / 10), 0, 9),
            );
            const lamp = Math.abs(
              p.z -
                1.65 +
                10 *
                  THREE.MathUtils.clamp(Math.round((1.65 - p.z) / 10), 0, 10),
            );
            if (
              // Conservative envelope around the whole sanctuary, including the kohai.
              (x < 6.75 && p.z >= -134.95 && p.z <= -113.35 && p.y < 8.2) ||
              (x < 1.55 && p.y < 4.85) ||
              (Math.abs(x - 2.48) < 0.38 && dz < 0.38 && p.y < 5.37) ||
              (x < 4.49 && dz < 0.48 && p.y > 4.6 && p.y < 6.15) ||
              (x < 3.8 && dz < 0.23 && p.y > 3.6 && p.y < 4.6) ||
              (Math.abs(x - 3.35) < 0.63 && lamp < 0.63 && p.y < 2.3)
            ) {
              throw new Error(`${tree.id} hits scenery at ${p.toArray()}`);
            }
          }
        }
      }
    }
  });
  it("keeps close petals and skips unchanged GPU slots across tiny view changes", async () => {
    const roots = await loadTrees();
    const sakura = createFoliageRenderer({
      family: "sakura",
      roots: roots.slice(0, 3),
      sprays: await loadSprays(),
      highTier: true,
      legacy: false,
      castShadow: true,
    });
    try {
      const camera = new THREE.PerspectiveCamera(52, 1.6, 0.1, 300);
      camera.position.set(2.85, 3.45, -3.85);
      camera.lookAt(3.95, 3.65, -4.65);
      sakura.update(camera, 0);
      const passes = sakura.group.children.filter(
        (o): o is THREE.InstancedMesh =>
          o instanceof THREE.InstancedMesh && o.visible,
      );
      const close = passes.find(
        (o) => o.name === "sakura-trees-sakura-trees-0",
      );
      expect(close?.count).toBeGreaterThan(0);
      expect(close?.material).toMatchObject({ alphaTest: 0, depthWrite: true });
      const versions = () =>
        passes.map((o) => [
          o.count,
          o.instanceMatrix.version,
          o.instanceColor!.version,
        ]);
      const before = versions();
      camera.position.x += 1e-8;
      sakura.update(camera, 1);
      expect(versions()).toEqual(before);
      expect(
        (close?.material as THREE.MeshStandardMaterial).color.r,
      ).toBeLessThan(1);
    } finally {
      sakura.dispose();
    }
  });
  it.each([true, false])(
    "reselects per step of travel without dropping foliage in between (high tier %s)",
    async (highTier) => {
      const roots = await loadTrees();
      const build = () =>
        createFoliageRenderer({
          family: "sakura",
          roots: roots.slice(0, 3),
          highTier,
          legacy: false,
        });
      const walked = build();
      const exact = build();
      const camera = new THREE.PerspectiveCamera(52, 1.6, 0.1, 250);
      const look = (z: number) => {
        camera.position.set(0, 1.6, z);
        camera.lookAt(0, 2.4, z - 24);
      };
      const meshes = (r: typeof walked) =>
        r.group.children.filter(
          (o): o is THREE.Mesh => o instanceof THREE.Mesh,
        );
      const uploads = () =>
        meshes(walked).reduce(
          (n, o) =>
            n +
            o.geometry.index!.version +
            (o instanceof THREE.InstancedMesh ? o.instanceMatrix.version : 0),
          0,
        );
      // Occupied 2 m cells of everything a selection submits.
      const cells = (r: typeof walked) => {
        const found = new Set<string>();
        const p = new THREE.Vector3();
        const m = new THREE.Matrix4();
        for (const o of meshes(r)) {
          if (!o.visible) continue;
          const position = o.geometry.getAttribute("position");
          const add = () =>
            found.add(p.divideScalar(2).floor().toArray().join());
          if (o instanceof THREE.InstancedMesh)
            for (let i = 0; i < o.count; i++) {
              o.getMatrixAt(i, m);
              p.fromBufferAttribute(position, 0).applyMatrix4(m);
              add();
            }
          else
            for (let i = 0; i < o.geometry.drawRange.count; i += 30) {
              p.fromBufferAttribute(position, o.geometry.index!.getX(i));
              add();
            }
        }
        return found;
      };
      try {
        // The camera always faces the hall, so walking back reveals new trees.
        look(-30);
        walked.update(camera, 0, true);
        const before = uploads();
        const distance = 12;
        for (let k = 1; k <= distance * 10; k++) {
          look(-30 + k / 10);
          walked.update(camera, 0, true);
          if (k % 17) continue;
          look(200);
          exact.update(camera, 0);
          look(-30 + k / 10);
          exact.update(camera, 0);
          const shown = cells(walked);
          const missing = [...cells(exact)].filter((c) => {
            const [x, y, z] = c.split(",").map(Number);
            for (let i = -1; i <= 1; i++)
              for (let j = -1; j <= 1; j++)
                for (let l = -1; l <= 1; l++)
                  if (shown.has([x + i, y + j, z + l].join())) return false;
            return true;
          });
          expect(missing).toEqual([]);
        }
        const steps = Math.ceil(distance / VIEW_STEP_M);
        expect(uploads() - before).toBeLessThanOrEqual(
          steps * meshes(walked).length,
        );
      } finally {
        walked.dispose();
        exact.dispose();
      }
    },
    20_000,
  );
  it("leaves the GPU with the exact stop selection after a walk", async () => {
    const roots = await loadTrees();
    const build = () =>
      createFoliageRenderer({
        family: "sakura",
        roots: roots.slice(0, 3),
        highTier: true,
        legacy: false,
        castShadow: true,
      });
    const walked = build();
    const fresh = build();
    const camera = new THREE.PerspectiveCamera(52, 1280 / 720, 0.1, 300);
    const look = (z: number) => {
      camera.position.set(0, 1.6, z);
      camera.lookAt(0, 2.4, z - 24);
    };
    const passes = (r: typeof walked) =>
      r.group.children.filter(
        (o): o is THREE.InstancedMesh => o instanceof THREE.InstancedMesh,
      );
    // Three's own bookkeeping decides which buffers reach the GPU.
    const gpu = new Map<THREE.BufferAttribute, Float32Array>();
    const info = { render: { frame: 0 } };
    const upload = (attr: THREE.BufferAttribute) => {
      const source = attr.array as Float32Array;
      const uploaded = gpu.get(attr);
      if (!uploaded) gpu.set(attr, source.slice());
      else
        for (const { start, count } of attr.updateRanges)
          uploaded.set(source.subarray(start, start + count), start);
      attr.clearUpdateRanges();
    };
    const objects = new WebGLObjects(
      { ARRAY_BUFFER: 34962 } as WebGLRenderingContext,
      {
        get: (_: unknown, geometry: THREE.BufferGeometry) => geometry,
        update: () => {},
      } as never,
      { update: upload, remove: () => {} } as never,
      info as never,
    );
    // The order of WebGLRenderer.render: scene hook, main list, counter, shadows.
    // Shadows are baked now and then, so a bake is often followed by none.
    const draw = (r: typeof walked, bake = false) => {
      const visible = passes(r).filter((o) => o.visible);
      beginUploadFrame({ info } as never);
      for (const o of visible) objects.update(o);
      info.render.frame++;
      if (bake) for (const o of visible) if (o.castShadow) objects.update(o);
    };
    const drawn = (r: typeof walked) =>
      passes(r)
        .filter((o) => o.visible)
        .map((o) => [
          o.name,
          Array.from(gpu.get(o.instanceMatrix)!.subarray(0, o.count * 16)),
          Array.from(gpu.get(o.instanceColor!)!.subarray(0, o.count * 3)),
        ]);
    try {
      look(8.4);
      walked.update(camera, 0);
      draw(walked);
      for (let z = 8.4; z > -11.6; z -= 0.21) {
        look(z);
        walked.update(camera, 0, true);
        draw(walked, true);
      }
      look(-11.6);
      walked.update(camera, 0);
      draw(walked);
      fresh.update(camera, 0);
      draw(fresh);
      expect(drawn(walked)).toEqual(drawn(fresh));
    } finally {
      walked.dispose();
      fresh.dispose();
    }
  }, 20_000);
  it("thins a shrub out past 14 m and restores it within 12 m", async () => {
    const sprays = await loadSprays();
    const green = createFoliageRenderer({
      family: "green",
      roots: [(await loadTrees())[3]],
      sprays,
      highTier: true,
      legacy: false,
    });
    const batch = green.group.getObjectByName("woodland-indexed") as THREE.Mesh;
    const indices = (level: number) =>
      (sprays.getObjectByName(`Azalea_Spray_${level}`) as THREE.Mesh).geometry
        .index!.count;
    // A narrow view straight down isolates one azalea from the trees around it.
    const camera = new THREE.PerspectiveCamera(2, 1, 0.1, 30);
    try {
      for (const [height, level] of [
        [16, 1],
        [13.8, 1],
        [11, 0],
        [13.8, 0],
        [16, 1],
      ]) {
        camera.position.set(5.747, 0.251 + height, -53.014);
        camera.lookAt(5.747, 0.251, -53.014);
        green.update(camera, 0);
        expect(batch.geometry.drawRange.count).toBe(indices(level));
      }
    } finally {
      green.dispose();
    }
  });
  it("keeps hysteresis on both sides of each transition", () => {
    for (const [family, enter, exit, level] of [
      ["green", 38, 42, 0],
      ["sakura", 28, 31, 0],
      ["sakura", 66, 70, 1],
    ] as const) {
      expect(crownLod(family, enter, level + 1)).toBe(level);
      expect(crownLod(family, enter + 0.1, level + 1)).toBe(level + 1);
      expect(crownLod(family, exit, level)).toBe(level);
      expect(crownLod(family, exit + 0.1, level)).toBe(level + 1);
    }
  });
  it.each(["desktop", "mobile", "landscape phone", "eco"])(
    "renders the %s corridor in both directions",
    async (mode) => {
      const highTier = mode === "desktop";
      const landscape = mode === "landscape phone";
      const portrait = mode === "mobile";
      const roots = await loadTrees();
      const sprays = await loadSprays();
      const sakura = createFoliageRenderer({
        family: "sakura",
        roots: roots.slice(0, 3),
        sprays,
        highTier,
        legacy: false,
        castShadow: highTier,
      });
      const green = createFoliageRenderer({
        family: "green",
        roots: [roots[3]],
        sprays,
        highTier,
        legacy: false,
      });
      let peak = 0;
      let calls = 0;
      const camera = new THREE.PerspectiveCamera(
        portrait ? 58 : 52,
        portrait
          ? 360 / 800
          : landscape
            ? 915 / 412
            : highTier
              ? 1917 / 971
              : 1280 / 800,
        0.1,
        250,
      );
      try {
        // A walk also selects the foliage one step ahead and behind.
        for (const [sign, moving] of [
          [-1, false],
          [1, false],
          [-1, true],
          [1, true],
        ] as const)
          for (let k = 0; k <= 130; k++) {
            if (moving && !landscape) break;
            const z = sign === -1 ? 8.4 - k : -121.6 + k;
            camera.position.set(0, portrait ? 1.66 : 1.6, z);
            camera.lookAt(
              0,
              portrait ? 1.88 : landscape ? resolveDesktopLookY(412) : 2.4,
              z + sign * (portrait ? 22.4 : 24),
            );
            let triangles = 0;
            let draws = 0;
            for (const renderer of [sakura, green]) {
              renderer.update(
                camera,
                k === 60 ? 1 : 0,
                moving,
                landscape ? foliageDetail(412) : 1,
              );
              renderer.group.traverseVisible((obj) => {
                if (!(obj instanceof THREE.Mesh)) return;
                const instances =
                  obj instanceof THREE.InstancedMesh ? obj.count : 1;
                const range = obj.geometry.drawRange;
                const count =
                  instances * Math.min(range.count, obj.geometry.index!.count);
                expect(count).toBeGreaterThanOrEqual(0);
                triangles += count / 3;
                if (count) draws++;
                if (obj.castShadow) {
                  const colorCount = range.count;
                  Reflect.apply(obj.onBeforeShadow, obj, []);
                  expect(range.start).toBe(colorCount);
                  expect(range.count).toBeLessThan(colorCount);
                  triangles += (instances * range.count) / 3;
                  draws++;
                  Reflect.apply(obj.onAfterShadow, obj, []);
                  expect(range.start).toBe(0);
                  expect(range.count).toBe(colorCount);
                }
                if (k === 60) expect(obj.material.color.r).toBeLessThan(1);
              });
              expect(renderer.duplicates).toEqual([]);
            }
            expect(Object.keys(green.assignments)).toHaveLength(48);
            expect(Object.keys(sakura.assignments)).toHaveLength(26);
            // Looking back out of the entrance can leave every shrub behind us.
            if (sign === -1 || z < 0) expect(triangles).toBeGreaterThan(0);
            if (sign === 1 && k === 130) expect(triangles).toBe(0);
            // Gate 1 also submits the gate and lantern shadow casters on departure.
            if (sign === -1 && k === 0 && mode === "desktop")
              expect(triangles).toBeLessThanOrEqual(275000);
            peak = Math.max(peak, triangles);
            calls = Math.max(calls, draws);
          }
        console.log("peaks", mode, peak, calls);
        expect(calls).toBeLessThanOrEqual(highTier ? 13 : 2);
        // Leave room for the rest of the scene, including arrival shadow bakes.
        expect(peak).toBeLessThanOrEqual(
          portrait
            ? 220000
            : landscape
              ? // Gates, lanterns, hall and terrain take 102,110 of the 275,000.
                165000
              : highTier
                ? 310000
                : 280000,
        );
        expect(sakura.assignments["sakura-r-0"]).toBe("Sakura_VariantA");
        expect(sakura.assignments["sakura-l-0"]).toBe("Sakura_VariantB");
        expect(sakura.assignments["sakura-r-1"]).toBe("Sakura_VariantC");
      } finally {
        sakura.dispose();
        green.dispose();
      }
    },
    20_000,
  );
});

function disposeBuckets(buckets: MergedGltfBuckets): void {
  buckets.opaque?.geometry.dispose();
  buckets.opaque?.material.dispose();
  buckets.emissive?.geometry.dispose();
  buckets.emissive?.material.dispose();
  buckets.bakedShadow?.geometry.dispose();
  buckets.bakedShadow?.material.dispose();
}

describe("resolveAtmosphereTarget", () => {
  it("returns 1 (Yozakura night) for Gate 6 (/luyen-de) in light mode", () => {
    expect(resolveAtmosphereTarget(6, "light")).toBe(1);
  });

  it("returns 0 (Haru Sando morning) for Gates 0..5 and 7..9 in light mode", () => {
    for (const gateIndex of [0, 1, 2, 3, 4, 5, 7, 8, 9]) {
      expect(resolveAtmosphereTarget(gateIndex, "light")).toBe(0);
    }
  });

  it("returns 1 (Yozakura night) for all 10 gates in dark mode", () => {
    for (let gateIndex = 0; gateIndex < ACTIVE_GATE_COUNT; gateIndex += 1) {
      expect(resolveAtmosphereTarget(gateIndex, "dark")).toBe(1);
    }
  });

  it("ramps lantern glow only after nightBlend passes 0.15", () => {
    expect(computeLanternGlow(0)).toBe(0);
    expect(computeLanternGlow(0.15)).toBe(0);
    expect(computeLanternGlow(0.5)).toBeGreaterThan(0);
    expect(computeLanternGlow(0.5)).toBeLessThan(1);
    expect(computeLanternGlow(1)).toBe(1);
  });
});

describe("lights that follow the walk", () => {
  it("keeps the shadow map over the visible path between all stops", () => {
    for (let eye = 8.4; eye >= -81.6; eye -= 0.5) {
      const focus = shadowFocusZ(eye);
      // The sun frustum reaches 18 m either way. The camera looks towards -z.
      expect(focus + 18).toBeGreaterThan(eye);
      expect(focus - 18).toBeLessThan(eye - 25);
    }
  });
  it("matches the composed lighting at every gate from either direction", () => {
    for (const gate of TORII_GATES) {
      const stop = gate.z + 8.4;
      for (const eye of [stop - 0.4, stop, stop + 0.4]) {
        expect(shadowFocusZ(eye)).toBeCloseTo(gate.z - 2);
        expect(lanternPairZ(eye)).toBeCloseTo(gate.z + 1.65);
      }
    }
  });
});

describe("shouldKeepRendering", () => {
  it("returns false whenever documentHidden is true", () => {
    expect(
      shouldKeepRendering({
        cameraMoving: true,
        atmosphereBlending: true,
        petalsActive: true,
        examLocked: false,
        documentHidden: true,
      }),
    ).toBe(false);
  });

  it("returns false whenever examLocked is true even if cameraMoving or petalsActive is true", () => {
    expect(
      shouldKeepRendering({
        cameraMoving: true,
        atmosphereBlending: false,
        petalsActive: true,
        examLocked: true,
        documentHidden: false,
      }),
    ).toBe(false);

    expect(
      shouldKeepRendering({
        cameraMoving: false,
        atmosphereBlending: true,
        petalsActive: false,
        examLocked: true,
        documentHidden: false,
      }),
    ).toBe(false);
  });

  it("returns false when stationary and converged with petals inactive (eco/reduced)", () => {
    expect(
      shouldKeepRendering({
        cameraMoving: false,
        atmosphereBlending: false,
        petalsActive: false,
        examLocked: false,
        documentHidden: false,
      }),
    ).toBe(false);
  });

  it("returns true while camera is moving and exam is not locked", () => {
    expect(
      shouldKeepRendering({
        cameraMoving: true,
        atmosphereBlending: false,
        petalsActive: false,
        examLocked: false,
        documentHidden: false,
      }),
    ).toBe(true);
  });

  it("returns true while atmosphere is blending and exam is not locked", () => {
    expect(
      shouldKeepRendering({
        cameraMoving: false,
        atmosphereBlending: true,
        petalsActive: false,
        examLocked: false,
        documentHidden: false,
      }),
    ).toBe(true);
  });

  it("returns true when petals are active and exam is not locked", () => {
    expect(
      shouldKeepRendering({
        cameraMoving: false,
        atmosphereBlending: false,
        petalsActive: true,
        examLocked: false,
        documentHidden: false,
      }),
    ).toBe(true);
  });
});

describe("cancelActiveCameraTween (exam-lock mid-tween cancellation)", () => {
  it("kills active tween, clears cameraMovingRef, syncs liveZRef, and resets transition fade to 0", () => {
    const kill = vi.fn();
    const onTransitionFade = vi.fn();
    const tweenRef = { current: { kill } };
    const cameraMovingRef = { current: true };
    const liveZRef = { current: -12.4 };

    const cancelled = cancelActiveCameraTween({
      tweenRef,
      cameraMovingRef,
      liveZRef,
      currentCameraZ: -38.75,
      onTransitionFade,
    });

    expect(cancelled).toBe(true);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(tweenRef.current).toBeNull();
    expect(cameraMovingRef.current).toBe(false);
    expect(liveZRef.current).toBe(-38.75);
    expect(onTransitionFade).toHaveBeenCalledWith(0);
  });

  it("does not snap frozen camera or call invalidate() when examLocked is true and viewport changes mid-glide", () => {
    const target = resolveCorridorTarget("/luyen-de/n4-2025");
    if (!target) {
      throw new Error("Expected corridor target for /luyen-de/n4-2025");
    }

    const camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.1, 200);
    camera.position.set(0, 1.6, -18.5);
    const lookAtSpy = vi.spyOn(camera, "lookAt");
    const invalidate = vi.fn();
    const onTransitionFade = vi.fn();
    const kill = vi.fn();

    const prevTargetRef = { current: resolveCorridorTarget("/kanji") };
    const liveZRef = { current: -18.5 };
    const examLockedRef = { current: true };
    const documentHiddenRef = { current: false };
    const activeTimelineRef = { current: { kill } };
    const cameraMovingRef = { current: true };
    const lookAtVecRef = { current: new THREE.Vector3(0, 1.58, -36) };
    const cameraProxyRef = {
      current: {
        x: 0,
        y: 1.6,
        z: -18.5,
        lookX: 0,
        lookY: 1.58,
        lookZ: -36,
        fov: 48,
        fade: 0.4,
      },
    };

    // Simulate device rotation (desktop -> portrait) while examLocked mid-glide.
    runCameraTransition({
      prevTargetRef,
      target,
      liveZRef,
      viewport: createViewportProfile(390, 844),
      reducedMotion: false,
      examLockedRef,
      documentHiddenRef,
      activeTimelineRef,
      cameraMovingRef,
      cameraProxyRef,
      lookAtVecRef,
      camera,
      invalidate,
      onTransitionFade,
    });

    expect(kill).toHaveBeenCalledTimes(1);
    expect(activeTimelineRef.current).toBeNull();
    expect(cameraMovingRef.current).toBe(false);
    expect(onTransitionFade).toHaveBeenCalledWith(0);
    // Camera must stay frozen at its mid-glide pose with zero invalidation.
    expect(camera.position.toArray()).toEqual([0, 1.6, -18.5]);
    expect(camera.fov).toBe(48);
    expect(liveZRef.current).toBe(-18.5);
    expect(lookAtSpy).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("draw-call budget and merged GLB bucketing", () => {
  it("accounts for transparent DoubleSide two-pass draws in estimateMaterialDrawPasses", () => {
    const doubleSidedTransparent = new THREE.MeshBasicMaterial({
      transparent: true,
      side: THREE.DoubleSide,
    });
    const frontSideTransparent = new THREE.MeshBasicMaterial({
      transparent: true,
      side: THREE.FrontSide,
    });
    const forcedSinglePassTransparent = new THREE.MeshBasicMaterial({
      transparent: true,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    });
    const doubleSidedOpaque = new THREE.MeshStandardMaterial({
      transparent: false,
      side: THREE.DoubleSide,
    });

    expect(estimateMaterialDrawPasses(doubleSidedTransparent)).toBe(2);
    expect(estimateMaterialDrawPasses(frontSideTransparent)).toBe(1);
    expect(estimateMaterialDrawPasses(forcedSinglePassTransparent)).toBe(1);
    expect(estimateMaterialDrawPasses(doubleSidedOpaque)).toBe(1);

    doubleSidedTransparent.dispose();
    frontSideTransparent.dispose();
    forcedSinglePassTransparent.dispose();
    doubleSidedOpaque.dispose();
  });

  it("keeps real GLB scene draw calls <= 28 on Desktop and <= 16 on Mobile night + petals while preserving PBR materials and lantern emissive glow", () => {
    const torii = buildGroupFromGlbJson(
      resolve(modelsDir, "torii-gate-lod0.glb"),
    );
    const lantern = buildGroupFromGlbJson(
      resolve(modelsDir, "stone-lantern-lod0.glb"),
    );
    const sakura = buildGroupFromGlbJson(
      resolve(modelsDir, "sakura-tree-lod0.glb"),
    );
    const sakuraB = buildGroupFromGlbJson(
      resolve(modelsDir, "sakura-tree-b-lod0.glb"),
    );
    const sakuraFar = buildGroupFromGlbJson(
      resolve(modelsDir, "sakura-tree-lod1.glb"),
    );
    const fence = buildGroupFromGlbJson(
      resolve(modelsDir, "shrine-fence-lod0.glb"),
    );
    const landscape = buildGroupFromGlbJson(
      resolve(modelsDir, "shrine-landscape-lod0.glb"),
    );

    const glbBuckets = {
      toriiGate: buildMergedGltfBuckets(torii.root),
      stoneLantern: buildMergedGltfBuckets(lantern.root),
      sakuraTree: buildMergedGltfBuckets(sakura.root),
      sakuraTreeB: buildMergedGltfBuckets(sakuraB.root),
      sakuraTreeFar: buildMergedGltfBuckets(sakuraFar.root),
      shrineFence: buildMergedGltfBuckets(fence.root),
      shrineLandscape: buildMergedGltfBuckets(landscape.root),
    };

    try {
      // Stone lantern must preserve LanternShojiGlow in its dedicated emissive bucket.
      expect(glbBuckets.stoneLantern.emissive).not.toBeNull();
      const shojiMat = glbBuckets.stoneLantern.emissive
        ?.material as THREE.MeshStandardMaterial;
      expect(shojiMat).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect(shojiMat.name).toBe("LanternShojiGlow");
      expect(shojiMat.emissive.r).toBeCloseTo(0.15, 2);
      expect(shojiMat.emissive.g).toBeCloseTo(0.108, 2);
      expect(shojiMat.emissive.b).toBeCloseTo(0.042, 2);
      expect(computeShojiEmissiveIntensity(0)).toBe(0);
      expect(computeShojiEmissiveIntensity(1)).toBeGreaterThan(0);

      // Per-GLB color-pass counts (unified contact shadows render in 1 shared scene pass):
      // torii=1, lantern=2 (opaque+emissive), sakuraA=1, sakuraB=1, sakuraFar=1, fence=1, landscape=1.
      expect(estimateBucketDrawCalls(glbBuckets.toriiGate)).toBe(1);
      expect(estimateBucketDrawCalls(glbBuckets.stoneLantern)).toBe(2);
      expect(estimateBucketDrawCalls(glbBuckets.sakuraTree)).toBe(1);
      expect(estimateBucketDrawCalls(glbBuckets.sakuraTreeB)).toBe(1);
      expect(estimateBucketDrawCalls(glbBuckets.sakuraTreeFar)).toBe(1);
      expect(estimateBucketDrawCalls(glbBuckets.shrineFence)).toBe(1);
      expect(estimateBucketDrawCalls(glbBuckets.shrineLandscape)).toBe(1);

      const desktopHigh = resolveQualityBudget("auto", {
        isMobile: false,
        osReduced: false,
        webglSupported: true,
      });
      const mobileBalanced = resolveQualityBudget("auto", {
        isMobile: true,
        osReduced: false,
        webglSupported: true,
      });
      const mobileHigh = resolveQualityBudget("high", {
        isMobile: true,
        osReduced: false,
        webglSupported: true,
      });
      const eco = resolveQualityBudget("eco", {
        isMobile: true,
        osReduced: false,
        webglSupported: true,
      });
      const static2d = resolveQualityBudget("static2d", {
        isMobile: false,
        osReduced: false,
        webglSupported: true,
      });

      const desktopCalls = estimateSceneDrawCalls(desktopHigh, glbBuckets);
      const mobileCalls = estimateSceneDrawCalls(mobileBalanced, glbBuckets);
      const mobileHighCalls = estimateSceneDrawCalls(mobileHigh, glbBuckets);
      const ecoCalls = estimateSceneDrawCalls(eco, glbBuckets);

      expect(mobileBalanced.petals).toBe(true);
      expect(mobileBalanced.petalCount).toBeGreaterThan(0);
      expect(desktopCalls).toBeLessThanOrEqual(28);
      expect(mobileCalls).toBeLessThanOrEqual(16);
      expect(mobileHighCalls).toBeLessThanOrEqual(16);
      expect(ecoCalls).toBeLessThanOrEqual(16);
      expect(estimateSceneDrawCalls(static2d, glbBuckets)).toBe(0);
    } finally {
      disposeBuckets(glbBuckets.toriiGate);
      disposeBuckets(glbBuckets.stoneLantern);
      disposeBuckets(glbBuckets.sakuraTree);
      disposeBuckets(glbBuckets.sakuraTreeB);
      disposeBuckets(glbBuckets.sakuraTreeFar);
      disposeBuckets(glbBuckets.shrineFence);
      disposeBuckets(glbBuckets.shrineLandscape);
      torii.dispose();
      lantern.dispose();
      sakura.dispose();
      sakuraB.dispose();
      sakuraFar.dispose();
      fence.dispose();
      landscape.dispose();
    }
  });

  it("merges heterogeneous sub-meshes (including missing normals/UVs) into <= 2 owned buckets without mutating sources", () => {
    const root = new THREE.Group();

    const geomNoUvOrNormal = new THREE.BufferGeometry();
    geomNoUvOrNormal.setAttribute(
      "position",
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
    );
    const matA = new THREE.MeshStandardMaterial({
      color: "#C43B2B",
      roughness: 0.4,
      metalness: 0.1,
    });
    const meshA = new THREE.Mesh(geomNoUvOrNormal, matA);
    meshA.name = "Pillar";
    meshA.position.set(1, 0, 0);

    const geomBox = new THREE.BoxGeometry(1, 1, 1);
    const matB = new THREE.MeshStandardMaterial({
      color: "#222222",
      roughness: 0.8,
      metalness: 0.3,
    });
    const meshB = new THREE.Mesh(geomBox, matB);
    meshB.name = "Kasagi";

    const geomShadow = new THREE.PlaneGeometry(2, 2);
    const matShadow = new THREE.MeshBasicMaterial({
      name: "ContactShadowMat",
      transparent: true,
      opacity: 0.35,
    });
    const meshShadow = new THREE.Mesh(geomShadow, matShadow);
    meshShadow.name = "ContactShadow";

    root.add(meshA, meshB, meshShadow);

    const buckets = buildMergedGltfBuckets(root);
    expect(buckets.opaque).not.toBeNull();
    expect(buckets.bakedShadow).not.toBeNull();

    expect(buckets.opaque?.geometry).not.toBe(geomNoUvOrNormal);
    expect(buckets.opaque?.geometry).not.toBe(geomBox);
    expect(buckets.opaque?.geometry.getAttribute("color")).toBeDefined();
    expect(buckets.opaque?.geometry.getAttribute("normal")).toBeDefined();
    expect(buckets.opaque?.geometry.getAttribute("uv")).toBeDefined();
    expect(
      (buckets.opaque?.material as THREE.MeshStandardMaterial).vertexColors,
    ).toBe(true);

    expect(buckets.bakedShadow?.material).not.toBe(matShadow);

    // Clean up test GPU resources.
    buckets.opaque?.geometry.dispose();
    buckets.opaque?.material.dispose();
    buckets.bakedShadow?.geometry.dispose();
    buckets.bakedShadow?.material.dispose();
    geomNoUvOrNormal.dispose();
    geomBox.dispose();
    geomShadow.dispose();
    matA.dispose();
    matB.dispose();
    matShadow.dispose();
  });
});

describe("Torii corridor gates and hengaku atlas", () => {
  it("covers all 10 exact hengaku kanji glyphs in order", () => {
    expect(HENGAKU_GLYPHS).toEqual([
      "入口",
      "語",
      "漢",
      "文",
      "読",
      "自",
      "試",
      "帳",
      "進",
      "設",
    ]);
    expect(TORII_GATES.map((gate) => gate.hengaku)).toEqual([
      ...HENGAKU_GLYPHS,
    ]);

    for (let i = 0; i < HENGAKU_GLYPHS.length; i += 1) {
      const uv = getHengakuTileUv(i);
      expect(uv.offsetX).toBeGreaterThanOrEqual(0);
      expect(uv.offsetX).toBeLessThan(1);
      expect(uv.offsetY).toBeGreaterThanOrEqual(0);
      expect(uv.offsetY).toBeLessThan(1);
      expect(uv.repeatX).toBeCloseTo(0.2);
      expect(uv.repeatY).toBeCloseTo(0.5);
    }
  });

  it("has strictly 10 active gates and 10 total visual gates in the corridor", () => {
    expect(TORII_GATES.length).toBe(ACTIVE_GATE_COUNT);
    expect(ACTIVE_GATE_COUNT).toBe(10);
    expect(TORII_GATES.length + HORIZON_GATES.length).toBe(TOTAL_VISUAL_GATES);
    expect(TOTAL_VISUAL_GATES).toBe(10);
  });
});

describe("Torii scene offline, Environment, and invalidation hygiene", () => {
  const sceneFiles = ["ToriiAtmosphere.tsx", "ToriiCorridorScene.tsx"] as const;

  for (const filename of sceneFiles) {
    it(`${filename} contains zero <Environment preset=...> usages and zero external http(s):// URLs`, () => {
      const filePath = resolve(__dirname, filename);
      const source = readFileSync(filePath, "utf8");

      expect(source).not.toMatch(/<Environment\b[^>]*\bpreset\s*=/);
      expect(source).not.toMatch(/\bpreset\s*=\s*["'`]/);
      expect(source).not.toMatch(/https?:\/\//i);
    });
  }

  it("SakuraPetals never calls state.invalidate() in useFrame and never returns null on eco/zero count", () => {
    const source = readFileSync(resolve(__dirname, "SakuraPetals.tsx"), "utf8");
    expect(source).not.toMatch(/state\.invalidate\s*\(/);
    expect(source).not.toMatch(
      /if\s*\(\s*count\s*<=\s*0\s*\)\s*\{\s*return\s+null/,
    );
    expect(source).toMatch(/documentHidden\?:\s*boolean/);
  });

  it("preloads all 11 rendered corridor models and disables Draco and Meshopt decoders everywhere in ToriiCorridorScene", () => {
    expect(RENDERED_TORII_MODEL_PATHS).toHaveLength(11);
    for (const path of RENDERED_TORII_MODEL_PATHS) {
      expect(path).toMatch(/\.glb$/);
    }

    const preloadSpy = vi
      .spyOn(useGLTF, "preload")
      .mockImplementation(() => {});
    try {
      preloadToriiModels();
      expect(preloadSpy).toHaveBeenCalledTimes(11);
      for (const modelPath of RENDERED_TORII_MODEL_PATHS) {
        expect(preloadSpy).toHaveBeenCalledWith(modelPath, false, false);
      }
    } finally {
      preloadSpy.mockRestore();
    }

    const source = readFileSync(
      resolve(__dirname, "ToriiCorridorScene.tsx"),
      "utf8",
    );
    expect(source).toMatch(/useGLTF\.preload\([^)]*,\s*false,\s*false\)/);
    expect(source).not.toMatch(/useGLTF(?:\.preload)?\([^)]*,\s*true\s*\)/);
    expect(source).not.toMatch(/useGLTF\(\s*ASSETS_3D\.models\.\w+\s*\)/);
  });
});

describe("loading alongside the models", () => {
  it("requests stone, ground and sky at once and hands the scene the same sky", async () => {
    const urls: string[] = [];
    const images = vi
      .spyOn(useTexture, "preload")
      .mockImplementation((list) => {
        urls.push(...list);
      });
    const skies = vi
      .spyOn(RGBELoader.prototype, "load")
      .mockImplementation((url, onLoad) => {
        urls.push(url as string);
        const texture = new THREE.DataTexture();
        onLoad?.(texture, {});
        return texture;
      });
    try {
      preloadToriiTextures("stone-1k", "night");
      expect(urls.sort()).toEqual(
        [
          ...Object.values(ASSETS_3D.textures["stone-1k"]),
          ...ASSETS_3D.textures.ground,
          ASSETS_3D.env.night,
        ].sort(),
      );
      await loadEnvironment("night");
      expect(skies).toHaveBeenCalledTimes(1);
      // The scene disposes the source after filtering it, so a revisit loads again.
      await loadEnvironment("night");
      expect(skies).toHaveBeenCalledTimes(2);
    } finally {
      images.mockRestore();
      skies.mockRestore();
    }
  });

  it("asks again when the preload already failed before the scene mounts", async () => {
    const skies = vi
      .spyOn(RGBELoader.prototype, "load")
      .mockImplementationOnce((_url, _onLoad, _progress, onError) => {
        onError?.(new Error("offline"));
        return new THREE.DataTexture();
      })
      .mockImplementationOnce((_url, onLoad) => {
        const texture = new THREE.DataTexture();
        onLoad?.(texture, {});
        return texture;
      });
    try {
      preloadEnvironment("morning");
      await new Promise((resolve) => setTimeout(resolve));
      await expect(loadEnvironment("morning")).resolves.toBeInstanceOf(
        THREE.DataTexture,
      );
    } finally {
      skies.mockRestore();
    }
  });

  it("retries a sky whose load failed", async () => {
    const skies = vi
      .spyOn(RGBELoader.prototype, "load")
      .mockImplementationOnce((_url, _onLoad, _progress, onError) => {
        onError?.(new Error("offline"));
        return new THREE.DataTexture();
      })
      .mockImplementationOnce((_url, onLoad) => {
        const texture = new THREE.DataTexture();
        onLoad?.(texture, {});
        return texture;
      });
    try {
      await expect(loadEnvironment("morning")).rejects.toThrow("offline");
      await expect(loadEnvironment("morning")).resolves.toBeInstanceOf(
        THREE.DataTexture,
      );
    } finally {
      skies.mockRestore();
    }
  });
});

describe("mobile stone texture clamping", () => {
  it("clamps stone textures to stone-1k when VITE_ASSET_TIER is mobile even if budget requests stone-2k", () => {
    vi.stubEnv("VITE_ASSET_TIER", "mobile");
    try {
      expect(resolveEffectiveStoneTextureTier("stone-2k")).toBe("stone-1k");
      expect(resolveEffectiveStoneTextureTier("stone-1k")).toBe("stone-1k");
    } finally {
      vi.unstubAllEnvs();
    }

    vi.stubEnv("VITE_ASSET_TIER", "desktop");
    try {
      expect(resolveEffectiveStoneTextureTier("stone-2k")).toBe("stone-2k");
      expect(resolveEffectiveStoneTextureTier("stone-1k")).toBe("stone-1k");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("clearStoneTextureCache evicts a rejected stone texture so retry succeeds", async () => {
    const readUseLoader = async <T,>(read: () => T): Promise<T> => {
      for (;;) {
        try {
          return read();
        } catch (thrown) {
          if (
            thrown &&
            typeof (thrown as PromiseLike<unknown>).then === "function"
          ) {
            await (thrown as Promise<unknown>).catch(() => undefined);
            continue;
          }
          throw thrown;
        }
      }
    };

    let shouldFail = true;
    const loadSpy = vi
      .spyOn(THREE.TextureLoader.prototype, "load")
      .mockImplementation((_url, onLoad, _onProgress, onError) => {
        const tex = new THREE.Texture();
        queueMicrotask(() => {
          if (shouldFail) {
            onError?.(new Error("offline texture fetch"));
          } else {
            onLoad?.(tex);
          }
        });
        return tex;
      });

    try {
      for (const tier of ["stone-1k", "stone-2k"] as const) {
        const paths = getStoneTexturePaths(tier);
        clearStoneTextureCache([tier]);

        shouldFail = true;
        await expect(
          readUseLoader(() => useLoader(THREE.TextureLoader, paths)),
        ).rejects.toThrow(/Could not load/);

        // Even after connectivity returns, R3F retains the rejection until cleared.
        shouldFail = false;
        await expect(
          readUseLoader(() => useLoader(THREE.TextureLoader, paths)),
        ).rejects.toThrow(/Could not load/);

        // Evicting it allows the retry to resolve cleanly.
        clearStoneTextureCache();
        const textures = await readUseLoader(() =>
          useLoader(THREE.TextureLoader, paths),
        );
        expect(textures).toHaveLength(1);
        expect(textures.every((t) => t instanceof THREE.Texture)).toBe(true);
      }
    } finally {
      clearToriiLoaderCaches();
      loadSpy.mockRestore();
    }
  });

  it("clearToriiLoaderCaches evicts rejected cold GLB preloads so reconnect succeeds", async () => {
    const readUseLoader = async <T,>(read: () => T): Promise<T> => {
      for (;;) {
        try {
          return read();
        } catch (thrown) {
          if (
            thrown &&
            typeof (thrown as PromiseLike<unknown>).then === "function"
          ) {
            await (thrown as Promise<unknown>).catch(() => undefined);
            continue;
          }
          throw thrown;
        }
      }
    };

    let capturedGltfLoader: {
      prototype: {
        load: (
          url: string,
          onLoad?: (data: unknown) => void,
          onProgress?: (event: unknown) => void,
          onError?: (err: unknown) => void,
        ) => void;
      };
    } | null = null;
    const captureSpy = vi
      .spyOn(useLoader, "preload")
      .mockImplementation((loader) => {
        capturedGltfLoader = loader as typeof capturedGltfLoader;
      });
    useGLTF.preload(RENDERED_TORII_MODEL_PATHS[0], false, false);
    captureSpy.mockRestore();
    expect(capturedGltfLoader).not.toBeNull();

    let shouldFail = true;
    const gltfLoadSpy = vi
      .spyOn(capturedGltfLoader!.prototype, "load")
      .mockImplementation((url, onLoad, _onProgress, onError) => {
        queueMicrotask(() => {
          if (shouldFail) {
            onError?.(new Error(`offline glb fetch: ${url}`));
          } else {
            onLoad?.({
              scene: new THREE.Group(),
              scenes: [],
              animations: [],
              cameras: [],
              asset: {},
              parser: {} as never,
              userData: {},
            });
          }
        });
      });

    try {
      clearToriiLoaderCaches();

      // Simulate a cold visit where preloadToriiModels() starts while offline / interrupted.
      shouldFail = true;
      preloadToriiModels();
      const targetModel = RENDERED_TORII_MODEL_PATHS[0];
      await expect(
        readUseLoader(() => useGLTF(targetModel, false, false)),
      ).rejects.toThrow(/Could not load/);

      // Without clearing model cache, reconnect replays the cached rejection.
      shouldFail = false;
      await expect(
        readUseLoader(() => useGLTF(targetModel, false, false)),
      ).rejects.toThrow(/Could not load/);

      // Mount-time recoverToriiLoaderCachesIfNeeded() clears rejected GLBs and starts 4 fresh parallel preloads.
      markToriiLoaderCacheDirty();
      gltfLoadSpy.mockClear();
      expect(recoverToriiLoaderCachesIfNeeded()).toBe(true);
      expect(gltfLoadSpy).toHaveBeenCalledTimes(
        RENDERED_TORII_MODEL_PATHS.length,
      );
      const recoveredModels = await Promise.all(
        RENDERED_TORII_MODEL_PATHS.map((modelPath) =>
          readUseLoader(() => useGLTF(modelPath, false, false)),
        ),
      );
      expect(recoveredModels).toHaveLength(RENDERED_TORII_MODEL_PATHS.length);
      expect(recoveredModels.every((m) => m.scene instanceof THREE.Group)).toBe(
        true,
      );
      // Reading all 4 models reused the 4 parallel recovery preloads (no duplicate calls).
      expect(gltfLoadSpy).toHaveBeenCalledTimes(
        RENDERED_TORII_MODEL_PATHS.length,
      );
    } finally {
      clearToriiLoaderCaches();
      resetToriiLoaderRecoveryForTest();
      gltfLoadSpy.mockRestore();
    }
  });

  it("healthy cold start preserves all 4 module-level GLB preloads (4 loader calls total, not 8)", async () => {
    const readUseLoader = async <T,>(read: () => T): Promise<T> => {
      for (;;) {
        try {
          return read();
        } catch (thrown) {
          if (
            thrown &&
            typeof (thrown as PromiseLike<unknown>).then === "function"
          ) {
            await (thrown as Promise<unknown>).catch(() => undefined);
            continue;
          }
          throw thrown;
        }
      }
    };

    let capturedGltfLoader: {
      prototype: {
        load: (
          url: string,
          onLoad?: (data: unknown) => void,
          onProgress?: (event: unknown) => void,
          onError?: (err: unknown) => void,
        ) => void;
      };
    } | null = null;
    const captureSpy = vi
      .spyOn(useLoader, "preload")
      .mockImplementation((loader) => {
        capturedGltfLoader = loader as typeof capturedGltfLoader;
      });
    useGLTF.preload(RENDERED_TORII_MODEL_PATHS[0], false, false);
    captureSpy.mockRestore();
    expect(capturedGltfLoader).not.toBeNull();

    const gltfLoadSpy = vi
      .spyOn(capturedGltfLoader!.prototype, "load")
      .mockImplementation((_url, onLoad) => {
        queueMicrotask(() => {
          onLoad?.({
            scene: new THREE.Group(),
            scenes: [],
            animations: [],
            cameras: [],
            asset: {},
            parser: {} as never,
            userData: {},
          });
        });
      });

    try {
      clearToriiLoaderCaches();
      resetToriiLoaderRecoveryForTest();

      preloadToriiModels();
      expect(gltfLoadSpy).toHaveBeenCalledTimes(
        RENDERED_TORII_MODEL_PATHS.length,
      );

      // Healthy canvas mount must NOT discard the 4 in-flight/resolved preloads.
      expect(recoverToriiLoaderCachesIfNeeded()).toBe(false);

      const loaded = await Promise.all(
        RENDERED_TORII_MODEL_PATHS.map((modelPath) =>
          readUseLoader(() => useGLTF(modelPath, false, false)),
        ),
      );
      expect(loaded).toHaveLength(RENDERED_TORII_MODEL_PATHS.length);
      expect(gltfLoadSpy).toHaveBeenCalledTimes(
        RENDERED_TORII_MODEL_PATHS.length,
      );
    } finally {
      clearToriiLoaderCaches();
      resetToriiLoaderRecoveryForTest();
      gltfLoadSpy.mockRestore();
    }
  });

  it("ready-scene offline -> online reconnect does not clear active tier or trigger new GLB/texture loader calls", async () => {
    const readUseLoader = async <T,>(read: () => T): Promise<T> => {
      for (;;) {
        try {
          return read();
        } catch (thrown) {
          if (
            thrown &&
            typeof (thrown as PromiseLike<unknown>).then === "function"
          ) {
            await (thrown as Promise<unknown>).catch(() => undefined);
            continue;
          }
          throw thrown;
        }
      }
    };

    let capturedGltfLoader: {
      prototype: {
        load: (
          url: string,
          onLoad?: (data: unknown) => void,
          onProgress?: (event: unknown) => void,
          onError?: (err: unknown) => void,
        ) => void;
      };
    } | null = null;
    const captureSpy = vi
      .spyOn(useLoader, "preload")
      .mockImplementation((loader) => {
        capturedGltfLoader = loader as typeof capturedGltfLoader;
      });
    useGLTF.preload(RENDERED_TORII_MODEL_PATHS[0], false, false);
    captureSpy.mockRestore();
    expect(capturedGltfLoader).not.toBeNull();

    const gltfLoadSpy = vi
      .spyOn(capturedGltfLoader!.prototype, "load")
      .mockImplementation((_url, onLoad) => {
        queueMicrotask(() => {
          onLoad?.({
            scene: new THREE.Group(),
            scenes: [],
            animations: [],
            cameras: [],
            asset: {},
            parser: {} as never,
            userData: {},
          });
        });
      });

    const texLoadSpy = vi
      .spyOn(THREE.TextureLoader.prototype, "load")
      .mockImplementation((_url, onLoad) => {
        const tex = new THREE.Texture();
        queueMicrotask(() => {
          onLoad?.(tex);
        });
        return tex;
      });

    try {
      clearToriiLoaderCaches();
      resetToriiLoaderRecoveryForTest();

      // Finish initial load of all 4 GLBs + active stone-1k texture.
      preloadToriiModels();
      await Promise.all(
        RENDERED_TORII_MODEL_PATHS.map((modelPath) =>
          readUseLoader(() => useGLTF(modelPath, false, false)),
        ),
      );
      const activePaths = getStoneTexturePaths("stone-1k");
      await readUseLoader(() => useLoader(THREE.TextureLoader, activePaths));
      markToriiSceneAssetsReady();

      gltfLoadSpy.mockClear();
      texLoadSpy.mockClear();

      // Offline -> online on an already-ready scene must NOT mark dirty or clear active assets.
      handleWindowOfflineForLoaders();
      expect(recoverToriiLoaderCachesIfNeeded()).toBe(false);
      clearStoneTextureCache(["stone-2k"]);

      // Re-reading all 4 GLBs and active stone-1k texture must hit cache with 0 new loader calls.
      await Promise.all(
        RENDERED_TORII_MODEL_PATHS.map((modelPath) =>
          readUseLoader(() => useGLTF(modelPath, false, false)),
        ),
      );
      await readUseLoader(() => useLoader(THREE.TextureLoader, activePaths));

      expect(gltfLoadSpy).toHaveBeenCalledTimes(0);
      expect(texLoadSpy).toHaveBeenCalledTimes(0);
    } finally {
      clearToriiLoaderCaches();
      resetToriiLoaderRecoveryForTest();
      gltfLoadSpy.mockRestore();
      texLoadSpy.mockRestore();
    }
  });
});

describe("Spring daylight lighting, botanical roughness, and wave-based 3D sakura petals", () => {
  it("uses clear soft-blue spring sky & cool shadow fill with zero global pink wash and balanced exposure", () => {
    const zenith = new THREE.Color(TORII_SCENE_PALETTE.morning.skyZenith);
    const horizon = new THREE.Color(TORII_SCENE_PALETTE.morning.skyHorizon);
    const fog = new THREE.Color(TORII_SCENE_PALETTE.morning.fogTint);
    const shadowFill = new THREE.Color(
      SPRING_DAYLIGHT_LIGHTING.shadowFillColorDay,
    );

    // Clear soft-blue daylight: blue strictly dominates red on sky, horizon, fog, and shadow fill.
    expect(zenith.b).toBeGreaterThan(zenith.r);
    expect(horizon.b).toBeGreaterThan(horizon.r);
    expect(fog.b).toBeGreaterThan(fog.r);
    expect(shadowFill.b).toBeGreaterThan(shadowFill.r);

    // Balanced exposure & directional/ambient ratios to preserve petal folds, trunk bark, and stone modeling.
    expect(SPRING_DAYLIGHT_LIGHTING.toneMappingExposure).toBeGreaterThanOrEqual(
      0.9,
    );
    expect(SPRING_DAYLIGHT_LIGHTING.toneMappingExposure).toBeLessThanOrEqual(
      1.02,
    );
    expect(SPRING_DAYLIGHT_LIGHTING.shadowFillIntensityDay).toBeGreaterThan(
      0.25,
    );
    expect(SPRING_DAYLIGHT_LIGHTING.sunIntensityDay).toBeGreaterThan(
      SPRING_DAYLIGHT_LIGHTING.hemiIntensityDay,
    );
  });

  it("preserves authored botanical roughnessMap with roughness=1.0 and falls back to scalar when absent", () => {
    const roughTex = new THREE.Texture();
    const mappedMat = new THREE.MeshStandardMaterial({
      roughnessMap: roughTex,
      roughness: 0.5,
      metalness: 0.2,
    });
    const unmappedMat = new THREE.MeshStandardMaterial({
      roughness: 0.4,
      metalness: 0.1,
    });

    try {
      applyBotanicalRoughness(mappedMat, 0.88);
      expect(mappedMat.roughnessMap).toBe(roughTex);
      expect(mappedMat.roughness).toBe(1.0);
      expect(mappedMat.roughnessMap?.colorSpace).toBe(THREE.NoColorSpace);
      expect(mappedMat.metalness).toBe(0);

      applyBotanicalRoughness(unmappedMat, 0.9);
      expect(unmappedMat.roughnessMap).toBeNull();
      expect(unmappedMat.roughness).toBe(0.9);
      expect(unmappedMat.metalness).toBe(0);
    } finally {
      roughTex.dispose();
      mappedMat.dispose();
      unmappedMat.dispose();
    }
  });

  it("builds a gently cupped 3D curved petal mesh with normals and single-pass reading-zone mask (0.0 center)", () => {
    const geom = createCurvedPetalGeometry(
      SAKURA_PETAL_WAVE_CONFIG.maxPoolSize,
    );
    try {
      const pos = geom.getAttribute("position");
      const norm = geom.getAttribute("normal");
      expect(pos.count).toBeGreaterThan(4);
      expect(norm).toBeDefined();
      expect(geom.getAttribute("aPosScale")).toBeDefined();
      expect(geom.getAttribute("aRotFade")).toBeDefined();
      expect(geom.getAttribute("aShapeTint")).toBeDefined();
      expect(geom.instanceCount).toBe(0);

      let minZ = Number.POSITIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < pos.count; i += 1) {
        const z = pos.getZ(i);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      // Genuine 3D cupping rather than a flat Z=0 quad.
      expect(maxZ - minZ).toBeGreaterThan(0.08);
    } finally {
      geom.dispose();
    }

    const source = readFileSync(resolve(__dirname, "SakuraPetals.tsx"), "utf8");
    expect(source).toContain("uUiExclusionRects[i]");
    expect(source).toContain("if(distancePx<=1.) discard");
    expect(source).toMatch(/forceSinglePass:\s*true/);
  });

  it("spawns flank-biased desktop/mobile bursts and settles cleanly to 0 active petals (zero mid-air freeze)", () => {
    const pool = new SakuraPetalWavePool(SAKURA_PETAL_WAVE_CONFIG, 12345);
    const posBuf = new Float32Array(pool.capacity * 4);
    const rotBuf = new Float32Array(pool.capacity * 4);
    const shapeBuf = new Float32Array(pool.capacity * 4);

    // Desktop burst: 3..5 petals
    const desktopSpawned = pool.spawnWave({
      cameraZ: 8.4,
      isMobileTier: false,
      isPortrait: false,
      maxAllowedCount: 56,
    });
    expect(desktopSpawned).toBeGreaterThanOrEqual(
      SAKURA_PETAL_WAVE_CONFIG.desktopBurstRange[0],
    );
    expect(desktopSpawned).toBeLessThanOrEqual(
      SAKURA_PETAL_WAVE_CONFIG.desktopBurstRange[1],
    );

    // Advance past stagger so all burst petals are falling and verify flank-biased bough emission.
    let res = pool.step(0, posBuf, rotBuf, shapeBuf);
    for (let i = 0; i < 30; i += 1) {
      res = pool.step(0.05, posBuf, rotBuf, shapeBuf);
    }
    expect(res.visibleCount).toBeGreaterThanOrEqual(2);
    expect(res.visibleCount).toBeLessThanOrEqual(5);
    for (let i = 0; i < res.visibleCount; i += 1) {
      const x = posBuf[i * 4];
      const z = posBuf[i * 4 + 2];
      expect(Math.abs(x)).toBeGreaterThan(1.4);
      expect(z).toBeLessThan(8.4);
    }

    // Advance until all falling petals complete their lifetime and fade out cleanly.
    for (let i = 0; i < 200; i += 1) {
      res = pool.step(0.05, posBuf, rotBuf, shapeBuf);
    }
    expect(res.activeCount).toBe(0);
    expect(res.visibleCount).toBe(0);
    expect(res.hasPendingOrActive).toBe(false);

    // Mobile burst: 2..3 petals
    const mobileSpawned = pool.spawnWave({
      cameraZ: 8.4,
      isMobileTier: true,
      isPortrait: true,
      maxAllowedCount: 28,
    });
    expect(mobileSpawned).toBeGreaterThanOrEqual(
      SAKURA_PETAL_WAVE_CONFIG.mobileBurstRange[0],
    );
    expect(mobileSpawned).toBeLessThanOrEqual(
      SAKURA_PETAL_WAVE_CONFIG.mobileBurstRange[1],
    );

    // Eco / reduced count=0 spawns nothing
    pool.clear();
    expect(
      pool.spawnWave({
        cameraZ: 8.4,
        isMobileTier: false,
        isPortrait: false,
        maxAllowedCount: 0,
      }),
    ).toBe(0);
  });

  it("keeps study petals on the edges and gives exams and explicit pauses priority", () => {
    const home = resolveCorridorTarget("/")!;
    expect(resolvePetalMode(home, "auto", false)).toBe("home");
    expect(resolvePetalMode(home, "study", false)).toBe("study");
    expect(resolvePetalMode(home, "exam", false)).toBe("off");
    expect(resolvePetalMode(home, "home", true)).toBe("off");
    for (const path of [
      "/tu-vung",
      "/kanji",
      "/ngu-phap/g1",
      "/doc-hieu/p1",
      "/tu-doc",
      "/so-tay",
      "/tien-do",
      "/tai-khoan",
    ]) {
      expect(
        resolvePetalMode(resolveCorridorTarget(path)!, "auto", false),
      ).toBe("study");
    }
    for (const path of ["/luyen-de", "/luyen-de/n4-2025"]) {
      expect(
        resolvePetalMode(resolveCorridorTarget(path)!, "home", false),
      ).toBe("off");
    }
  });
});
