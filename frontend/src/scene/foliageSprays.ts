import * as THREE from "three";
import { type SpringUniforms, springWindGLSL } from "./springWind";

/**
 * Swap the shoot templates of every crown, and the shrubs, for the painted sprays from
 * infra/assets/3d/build_foliage_sprays.py. Placements and draw calls stay the same.
 */
export function swapSprays(
  crowns: Map<string, THREE.Mesh>,
  sprays: THREE.Object3D,
  cherry: boolean,
  highTier: boolean,
) {
  const families: [string, string[]][] = cherry
    ? ["A", "B", "C"].map((key) => [
        "Cherry",
        [
          `Sakura_Variant${key}`,
          `Sakura_Variant${key}_Canopy`,
          `Sakura_Mid_${key}`,
          `Sakura_Far_${key}`,
        ],
      ])
    : [
        ...["WideCanopy", "Leaning"].map((key): [string, string[]] => [
          "Leaf",
          [
            `WoodlandTree_${key}`,
            `WoodlandTree_${key}_Canopy`,
            `WoodlandTree_${key}_Far`,
          ],
        ]),
        ["Cedar", ["WoodlandTree_TallCedar", "WoodlandTree_TallCedar_Far"]],
        ["Azalea", ["Shrub_Azalea_Proto", "Shrub_Azalea_Proto_Far"]],
        ["Fern", ["Shrub_Fern_Proto", "Shrub_Fern_Proto_Far"]],
      ];
  for (const [kind, levels] of families)
    levels.forEach((name, level) => {
      // The shrubs have no far mesh of their own in the woodland GLB.
      const crown = crowns.get(name) ?? crowns.get(levels[0]);
      const key = `${kind}_Spray_${level}`;
      // Lower tiers expand every spray of every tree, so vertices are memory there.
      const spray =
        (!highTier && sprays.getObjectByName(`${key}_Lite`)) ||
        sprays.getObjectByName(key);
      if (!crown || !(spray instanceof THREE.Mesh))
        throw new Error(`Missing foliage spray for ${name}`);
      if (!(crown instanceof THREE.InstancedMesh)) {
        crowns.set(name, new THREE.Mesh(spray.geometry, crown.material));
        return;
      }
      const mesh = new THREE.InstancedMesh(spray.geometry, crown.material, 0);
      mesh.instanceMatrix = crown.instanceMatrix;
      mesh.count = crown.count;
      crowns.set(name, mesh);
    });
}

/**
 * Painted sprays carry their colour in the vertices, with UV.x = 1 as the marker.
 * Bark keeps the atlas, so one material still covers a whole batch.
 */
export function paintSprays(
  material: THREE.MeshStandardMaterial,
  cherry: boolean,
  wind: SpringUniforms,
) {
  const daylight = new THREE.Uniform(1);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wind, { daylight });
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        ${springWindGLSL}
        varying vec2 vSpray;`,
      )
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        vSpray = vec2(step(.9999, uv.x), uv.y);
        // Two centimetres of sway are invisible from afar, where most vertices are.
        if (vSpray.x > .5 && mvPosition.z > -20.) {
          vec4 at = vec4(transformed, 1.);
          #ifdef USE_INSTANCING
            at = instanceMatrix * at;
          #endif
          at = modelMatrix * at;
          float gust = springGust(at.xz * .35);
          float flutter = sin(uTime * 2.7 + dot(at.xyz, vec3(3.1, 4.3, 2.7)));
          vec3 sway = vec3(windDir.x, -.35, windDir.y) * (gust * .6 + flutter * .22)
            * smoothstep(-20., -14., mvPosition.z);
          mvPosition.xyz += (viewMatrix * vec4(sway * uBend, 0.)).xyz;
          gl_Position = projectionMatrix * mvPosition;
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float daylight;
        varying vec2 vSpray;`,
      )
      .replace(
        "#include <map_fragment>",
        `if (vSpray.x < .5) {
          #include <map_fragment>
        } else {
          // Fine veins, faded out before they can shimmer.
          float vein = vSpray.y * ${cherry ? "9." : "7."};
          float line = smoothstep(${cherry ? ".55" : ".7"}, 1., abs(fract(vein) - .5) * 2.);
          line *= 1. - smoothstep(.12, .4, fwidth(vein));
          diffuseColor.rgb *= 1. ${cherry ? "- vec3(.03, .16, .1)" : "+ vec3(.34, .24, .1)"} * line;
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        // Leaves shine in the sun only: moonlight on a gloss reads as frost.
        roughnessFactor = mix(roughnessFactor, ${cherry ? ".9" : "mix(.95, .62, daylight * step(.1, vSpray.y))"}, vSpray.x);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        // The authored normals follow the cluster, on both sides of a petal.
        if (vSpray.x > .5) normal = normalize(vNormal);`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
          if (vSpray.x > .5) {
            // Thin tissue: light wraps around it and glows through against the sun.
            vec3 sun = directionalLights[0].direction;
            float lit = dot(normal, sun);
            float wrap = saturate(lit * .5 + .5) - saturate(lit);
            float through = pow(saturate(-dot(geometryViewDir, sun) * .5 + .5), 2.);
            vec3 glow = diffuseColor.rgb * mix(vec3(1.), diffuseColor.rgb, .35);
            reflectedLight.directDiffuse += glow * directionalLights[0].color
              * RECIPROCAL_PI * (wrap * .55 + through * .4) * daylight;
          }
        #endif`,
      );
  };
  material.customProgramCacheKey = () => `spray-${cherry}-v3`;
  return daylight;
}
