import type * as THREE from "three";

export type SurfaceKind = "paving" | "stone" | "lacquer";

/** Stone photo repeats: 1.2 x 0.63 m slabs, three across and four along one photo. */
export const PAVING_REPEAT = [2, 60] as const;

export const surfaceVertexGLSL = /* glsl */ `
  #include <begin_vertex>
  vec4 surfaceAt = vec4(transformed, 1.);
  #ifdef USE_INSTANCING
    surfaceAt = instanceMatrix * surfaceAt;
  #endif
  vSurface = (modelMatrix * surfaceAt).xyz;`;

/**
 * Painted look for stone and lacquer. The photos only lend their grain: each
 * paint divides by the mean of its own photo, so the hue comes from here.
 * It changes albedo alone, so night, lanterns and fog keep working unchanged.
 */
export const surfaceGLSL = /* glsl */ `
  varying vec3 vSurface;
  float surfaceLum(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
  float surfaceHash(vec2 p) {
    vec3 a = fract(p.xyx * vec3(.1031, .103, .0973));
    a += dot(a, a.yzx + 33.33);
    return fract((a.x + a.y) * a.z);
  }
  float surfaceNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3. - 2. * f);
    return mix(mix(surfaceHash(i), surfaceHash(i + vec2(1, 0)), f.x),
               mix(surfaceHash(i + vec2(0, 1)), surfaceHash(i + 1.), f.x), f.y);
  }
  // Worn, brighter arrises where the normal turns quickly. Gone before the
  // bevel shrinks under a pixel, so distant edges cannot shimmer.
  float surfaceEdge(vec3 n) {
    float pixel = length(fwidth(vSurface));
    float bend = length(fwidth(n)) / max(pixel, 1e-4);
    return smoothstep(7., 24., bend) * (1. - smoothstep(.006, .02, pixel));
  }
  // grain: photo brightness around 1. shade: baked occlusion. moss: how green.
  vec3 paintStone(float grain, float shade, vec3 n, float moss) {
    vec3 p = vSurface;
    float cloud = surfaceNoise(vec2(p.x + p.z * .6, p.y + p.z * .8) * 4.3);
    vec3 stone = mix(vec3(.27, .235, .17), vec3(.50, .445, .335), cloud);
    stone *= mix(1., clamp(grain, .4, 1.7), .4) * (1. + .18 * surfaceEdge(n));
    float patchy = .62 * surfaceNoise(p.xz * 4.1 + p.y * 2.3)
      + .38 * surfaceNoise(p.xz * 15. - p.y * 9.);
    float green = moss * smoothstep(.35, .75, n.y + 1.1 * (patchy - .55));
    vec3 cushion = mix(vec3(.07, .125, .022), vec3(.25, .33, .075), patchy);
    stone = mix(stone, cushion * mix(1., clamp(grain, .3, 1.9), .5), green);
    return stone * shade;
  }
  // c: albedo with its occlusion. level: mean red of the source paint.
  vec3 paintLacquer(vec3 c, float level) {
    float isRed = smoothstep(.2, .4, c.r / level) * (1. - smoothstep(.22, .32, c.g / max(c.r, .001)));
    float height = smoothstep(1.1, 5.2, vSurface.y);
    vec3 red = mix(vec3(.74, .083, .022), vec3(.60, .043, .012), height);
    // Broad brush strokes along the posts, on top of the photo's fine grain.
    red *= .9 + .2 * surfaceNoise(vec2((vSurface.x + vSurface.z) * 9., vSurface.y * .7));
    red *= mix(.55, 1.12, clamp(c.r / level, 0., 1.4));
    // Black lacquer keeps a cool blue body instead of a hole in the picture.
    // Damp stone and dark cedar are just as dark, but never blue.
    float isBlack = (1. - smoothstep(.07, .1, surfaceLum(c)))
      * smoothstep(1.02, 1.14, c.b / max(c.r, .001));
    vec3 other = mix(c * vec3(1.07, 1., .87), vec3(.021, .026, .037) + c * .4, isBlack);
    return mix(other, red, isRed);
  }
`;

const pavingGLSL = /* glsl */ `
  {
    vec2 metres = vMapUv * vec2(3.6, 2.5333);
    vec2 pixel = fwidth(metres);
    vec2 cell = vMapUv * vec2(3., 4.);
    float row = floor(cell.y);
    // Joints follow the photo, whose four courses start at these offsets.
    vec4 course = step(abs(vec4(0, 1, 2, 3) - mod(row, 4.)), vec4(.5));
    cell.x -= dot(course, vec4(.13, .32, .845, .38));
    float slab = surfaceHash(vec2(floor(cell.x), row) + 7.);
    vec2 inside = fract(cell);
    vec2 side = sign(inside - .5);
    float hand = surfaceNoise(vSurface.xz * 3.1);
    vec2 gap = min(inside, 1. - inside) * vec2(1.2, .6333) + .012 * (hand - .5);
    // A line thinner than a pixel fades by its coverage instead of flickering.
    vec2 coverage = min(vec2(1.), .05 / max(pixel, vec2(1e-4)));
    // Without the courses, the short joints between them would read as dots.
    coverage.x *= coverage.y;
    vec2 line = (1. - smoothstep(vec2(.007), .017 + pixel, gap)) * coverage;
    float joint = max(line.x, line.y);
    float near = 1. - smoothstep(.05, .22, max(pixel.x, pixel.y));

    float grain = clamp(surfaceLum(diffuseColor.rgb) / .095, .4, 1.8);
    float cloud = surfaceNoise(vSurface.xz * 1.35 + slab * 9.);
    vec3 stone = mix(vec3(.275, .172, .118), vec3(.475, .325, .225), mix(.5, .62 * slab + .38 * cloud, near));
    stone *= mix(1., grain, .3);
    vec2 rim = 1. - smoothstep(vec2(.012), vec2(.05), gap);
    stone *= 1. + .12 * max(rim.x, rim.y) * near;
    stone = mix(stone, vec3(.085, .06, .048), .82 * joint);

    float verge = smoothstep(2.75, 3.65, abs(vSurface.x) + .9 * (hand - .5));
    if (verge > 0.) {
      // The photo's own pits break the outline, so the moss grows into the stone.
      float tuft = surfaceNoise(vSurface.xz * 17.);
      float moss = verge * smoothstep(.5, .74, .45 * cloud + .3 * hand + .25 * tuft
        + .3 * (grain - .9) + .3 * max(rim.x, rim.y));
      vec3 cushion = mix(vec3(.055, .085, .02), vec3(.2, .24, .065), .6 * tuft + .4 * hand);
      stone = mix(stone, cushion * mix(1., grain, .5) * (1. - .45 * joint), .85 * moss);
    }
    diffuseColor.rgb = stone;

    vec2 tilt = side * rim * .28 * near;
    normal = normalize((viewMatrix * vec4(tilt.x, 1., -tilt.y, 0.)).xyz);
  }
`;

const paint: Record<SurfaceKind, string> = {
  paving: pavingGLSL,
  stone: /* glsl */ `
    diffuseColor.rgb = paintStone(
      surfaceLum(diffuseColor.rgb) / max(surfaceLum(vColor) * .167, .001),
      surfaceLum(vColor) * 1.25, surfaceNormal, .55 * (1. - smoothstep(0., .5, vSurface.y)));`,
  lacquer: /* glsl */ `
    // Curbs and column footings are the only pale neutral parts.
    float cool = diffuseColor.b / max(diffuseColor.r, .001);
    float pale = smoothstep(.04, .06, diffuseColor.r)
      * smoothstep(.6, .75, cool) * (1. - smoothstep(1.02, 1.15, cool));
    diffuseColor.rgb = mix(paintLacquer(diffuseColor.rgb, .56),
      paintStone(1., .8, surfaceNormal, .35), pale);`,
};

export const surfaceNormalGLSL =
  "vec3 surfaceNormal = inverseTransformDirection(normalize(vNormal), viewMatrix);";

export function stylizeSurface(
  material: THREE.MeshStandardMaterial,
  kind: SurfaceKind,
) {
  material.customProgramCacheKey = () => `stylized-${kind}-v1`;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `varying vec3 vSurface;\n${shader.vertexShader.replace(
      "#include <begin_vertex>",
      surfaceVertexGLSL,
    )}`;
    // After <common>, which declares inverseTransformDirection.
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${surfaceGLSL}`)
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        ${surfaceNormalGLSL}
        ${paint[kind]}`,
      );
  };
}
