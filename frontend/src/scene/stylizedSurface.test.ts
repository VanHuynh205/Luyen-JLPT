import * as THREE from "three";
import { expect, it } from "vitest";
import { configureHaidenBatch } from "./shrineHaiden";
import { type SurfaceKind, stylizeSurface } from "./stylizedSurface";

function compile(material: THREE.Material) {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.physical;
  const shader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader,
    fragmentShader,
  };
  material.onBeforeCompile(
    shader as unknown as THREE.WebGLProgramParametersWithUniforms,
    null as unknown as THREE.WebGLRenderer,
  );
  return shader;
}

const kinds: SurfaceKind[] = ["paving", "stone", "lacquer"];

it("paints every kind after the normal is known and before the lights read the colour", () => {
  for (const kind of kinds) {
    const material = new THREE.MeshStandardMaterial();
    stylizeSurface(material, kind);
    const { vertexShader, fragmentShader } = compile(material);
    const painted = fragmentShader.lastIndexOf("diffuseColor.rgb = ");
    expect(vertexShader).toContain("vSurface = ");
    expect(painted).toBeGreaterThan(
      fragmentShader.indexOf("#include <normal_fragment_maps>"),
    );
    expect(painted).toBeLessThan(
      fragmentShader.indexOf("#include <lights_physical_fragment>"),
    );
  }
});

it("never shares one cached program between two kinds", () => {
  const keys = kinds.map((kind) => {
    const material = new THREE.MeshStandardMaterial();
    stylizeSurface(material, kind);
    return material.customProgramCacheKey();
  });
  expect(new Set(keys).size).toBe(kinds.length);
});

it("adds no texture read and no glow of its own", () => {
  for (const kind of kinds) {
    const material = new THREE.MeshStandardMaterial();
    stylizeSurface(material, kind);
    const { fragmentShader } = compile(material);
    expect(fragmentShader).not.toMatch(/texture2D|texture\(/);
    expect(fragmentShader).not.toMatch(/totalEmissiveRadiance \+=/);
  }
});

it("paints the hall and the rocks in their shared pass, keeping the court clear", () => {
  const material = new THREE.MeshStandardMaterial();
  configureHaidenBatch(
    material,
    new THREE.MeshStandardMaterial(),
    new THREE.Uniform(0),
  );
  const { vertexShader, fragmentShader } = compile(material);
  expect(vertexShader).toContain("vSurface = ");
  expect(fragmentShader).toContain("inCourt(shrinePoint.xy)) discard");
  expect(fragmentShader).toMatch(/isHall[^;]*paintLacquer\(/);
  expect(fragmentShader).toContain("paintStone(");
  expect(fragmentShader.match(/texture2D\(/g)).toHaveLength(3);
});
