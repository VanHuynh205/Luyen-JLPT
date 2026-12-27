import * as THREE from "three";
import { TORII_GATES } from "./corridorMap";
import {
  surfaceGLSL,
  surfaceNormalGLSL,
  surfaceVertexGLSL,
} from "./stylizedSurface";

const gateZ = TORII_GATES[9].z;
export const frontColumnZ = gateZ - 30;
export const courtFront = frontColumnZ + 5;
export const courtBack = frontColumnZ - 11;
export const courtHalfWidth = 10;
export const courtGLSL = `
  bool inCourt(vec2 p, float margin) {
    return abs(p.x) < ${courtHalfWidth}. + margin && p.y > ${courtBack}. - margin && p.y < ${courtFront}. + margin;
  }
  bool inCourt(vec2 p) {
    return inCourt(p, 0.);
  }
`;

// Raycast roots against ShrineTerrain_Hero. Leave the original scatter seeds intact.
export const shrineWoodland = [
  [-9.4, 2.1781, -135],
  [8.7, 1.8082, -136],
  [-3.4, 1.6096, -141.5],
  [3.3, 2.1179, -143],
  [-0.2, 2.9223, -147],
  [-6.8, 4.1529, -150.5],
  [6.9, 4.6089, -151.6],
  [-0.4, 4.1086, -152],
] as const;
export const shrineCherry = [
  [-11, 2.3018, -111.75],
  [11.6, 1.9231, -116.45],
  [-11.5, 2.3921, -123.05],
  [11, 2.0125, -125.15],
] as const;

// Rock V spans -85.06..4.01. Reserve a disjoint interval without another attribute.
export const haidenUvOffset = 8;

// All branches use the rock batch's existing PBR lights, fog and depth pass.
export function configureHaidenBatch(
  material: THREE.MeshStandardMaterial,
  atlas: THREE.MeshStandardMaterial,
  glow: THREE.Uniform<number>,
) {
  material.vertexColors = true;
  material.side = THREE.DoubleSide;
  material.customProgramCacheKey = () => "haiden-painted-v1";
  material.onBeforeCompile = (shader) => {
    shader.uniforms.hallAlbedo = { value: atlas.map };
    shader.uniforms.hallNormal = { value: atlas.normalMap };
    shader.uniforms.hallSurface = { value: atlas.roughnessMap };
    shader.uniforms.lanternGlow = glow;
    shader.vertexShader =
      `varying vec4 shrinePoint;\nvarying vec3 vSurface;\n${shader.vertexShader}`.replace(
        "#include <begin_vertex>",
        `${surfaceVertexGLSL}
       shrinePoint = vec4(position.xz, uv);`,
      );
    shader.fragmentShader = `
      varying vec4 shrinePoint;
      uniform sampler2D hallAlbedo, hallNormal, hallSurface;
      uniform float lanternGlow;
      ${courtGLSL}
      ${shader.fragmentShader}`
      .replace("#include <common>", `#include <common>\n${surfaceGLSL}`)
      .replace(
        "#include <map_fragment>",
        `
        bool isHall = shrinePoint.w > ${haidenUvOffset - 0.5};
        vec2 hallUv = shrinePoint.zw - vec2(0.,${haidenUvOffset}.);
        if (isHall) {
          diffuseColor *= texture2D(hallAlbedo, hallUv);
        } else {
          if (inCourt(shrinePoint.xy)) discard;
          #include <map_fragment>
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `
        #include <roughnessmap_fragment>
        if (isHall) roughnessFactor = texture2D(hallSurface, hallUv).g;`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `
        if (isHall) {
          #ifdef USE_NORMALMAP_TANGENTSPACE
            if (hallUv.x < .98 || hallUv.y < .98) {
              vec3 relief = texture2D(hallNormal, hallUv).xyz * 2. - 1.;
              relief.xy *= .78;
              normal = normalize(tbn * relief);
            }
          #endif
        } else {
          #include <normal_fragment_maps>
        }
        ${surfaceNormalGLSL}
        diffuseColor.rgb = isHall ? paintLacquer(diffuseColor.rgb, .29)
          : paintStone(surfaceLum(diffuseColor.rgb) / max(surfaceLum(vColor) * .136, .001),
              surfaceLum(vColor), surfaceNormal, .8);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `
        #include <emissivemap_fragment>
        // Only the paper panels address this swatch, never the bronze ribs.
        if (isHall && hallUv.x > .99 && hallUv.y > .98)
          totalEmissiveRadiance += vec3(1., .52, .16) * lanternGlow * 1.22;`,
      );
  };
}

type CssSize = { width: number; height: number; top?: number; left?: number };
export function measureShrine(
  camera: THREE.Camera,
  size: CssSize,
  card?: DOMRect,
) {
  camera.updateMatrixWorld();
  const z = frontColumnZ;
  const project = (x: number, y: number, depth: number) => {
    const p = new THREE.Vector3(x, y, depth).project(camera);
    return {
      x: ((p.x + 1) * size.width) / 2,
      y: ((1 - p.y) * size.height) / 2,
      inView: Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1,
    };
  };
  const span = (half: number, y: number, depth: number) => {
    const left = project(-half, y, depth);
    const right = project(half, y, depth);
    return { left, right, widthPx: Math.abs(right.x - left.x) };
  };
  const roof = span(6.75, 4, z + 0.95);
  const ridgeEnds = span(5.18, 8.2, z - 4.3);
  const ridge = project(0, 8.075, z - 4.28);
  const eave = project(0, 3.6, z + 1.645);
  // Physical cross-section at the upturned eave height (4.00 m).
  const gateAtRoof = span(2.1057, 4, gateZ);
  const cardTop = card && card.height > 0 ? card.top - (size.top ?? 0) : null;
  return {
    variant: "B",
    setbackM: gateZ - z,
    frontColumnZ: z,
    roofWidthM: 13.5,
    ridgeHeightM: 8.2,
    doorClearHeightM: 2.25,
    doorClearWidthM: 2.9,
    floorHeightM: 0.8,
    roofEdgeHeightM: 4,
    roofProjectedWidthPx: roof.widthPx,
    gate10InnerGapAtRoofYPx: gateAtRoof.widthPx,
    roofToGateGapRatioPct: (100 * roof.widthPx) / gateAtRoof.widthPx,
    ridgeY_px: Math.min(ridgeEnds.left.y, ridgeEnds.right.y),
    eaveY_px: eave.y,
    nukiUndersideY_px: project(0, 4.05, gateZ - 0.112).y,
    settingsCardTopPx: cardTop,
    visibleAboveSettingsCard:
      cardTop === null
        ? null
        : [ridgeEnds.left, ridgeEnds.right, ridge].some(
            (p) => p.inView && p.y < cardTop,
          ),
    visibleAboveSettingsCardPx:
      cardTop === null
        ? null
        : Math.max(
            0,
            Math.min(cardTop, eave.y) -
              Math.min(ridgeEnds.left.y, ridgeEnds.right.y),
          ),
    viewport: { width: size.width, height: size.height },
    gate10: {
      eye: span(2.1339, 1.6, gateZ),
      at3m: span(2.1175, 3, gateZ),
      atRoof: gateAtRoof,
    },
    roof,
    ridge,
    ridgeEnds,
    eave,
    door: {
      top: span(1.45, 3.05, z - 1.74),
      bottom: span(1.45, 0.8, z - 1.74),
    },
    firstStep: span(2.4, 0, z + 1.95),
    frontColumns: [-5.25, -3.5, -1.75, 1.75, 3.5, 5.25].map((x) => ({
      foot: project(x, 0.8, z),
      top: project(x, 3.6, z),
    })),
  };
}
