import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALL_ASSETS_3D_PATHS,
  ASSETS_3D,
  TORII_ASSET_MANIFEST,
  getStoneTextureTier,
  getStoneTextures,
} from "./assetManifest";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("3D asset manifest", () => {
  it("declares all 21 local assets under /assets/3d/ with zero external URLs", () => {
    expect(TORII_ASSET_MANIFEST).toBe(ASSETS_3D);
    expect(Object.keys(ASSETS_3D.models)).toHaveLength(10);
    expect(ASSETS_3D.models.shrineHaiden).toBe(
      "/assets/3d/models/shrine-haiden.glb",
    );
    expect(ALL_ASSETS_3D_PATHS.some((path) => path.includes("pilot"))).toBe(
      false,
    );
    expect(ASSETS_3D.textures.ground).toHaveLength(3);
    expect(Object.keys(ASSETS_3D.env)).toHaveLength(2);
    expect(Object.keys(ASSETS_3D.textures["stone-1k"])).toHaveLength(3);
    expect(Object.keys(ASSETS_3D.textures["stone-2k"])).toHaveLength(3);
    expect(new Set(ALL_ASSETS_3D_PATHS).size).toBe(21);

    for (const assetPath of ALL_ASSETS_3D_PATHS) {
      expect(assetPath.startsWith("/assets/3d/")).toBe(true);
      expect(assetPath).not.toMatch(/^https?:\/\//i);
      expect(assetPath).not.toContain("..");
    }
  });

  it("selects stone-2k on desktop and stone-1k on mobile or mobile asset tier", () => {
    vi.stubEnv("VITE_ASSET_TIER", "");
    expect(getStoneTextureTier(false)).toBe("stone-2k");
    expect(getStoneTextures(false)).toBe(ASSETS_3D.textures["stone-2k"]);

    expect(getStoneTextureTier(true)).toBe("stone-1k");
    expect(getStoneTextures(true)).toBe(ASSETS_3D.textures["stone-1k"]);

    vi.stubEnv("VITE_ASSET_TIER", "mobile");
    expect(getStoneTextureTier(false)).toBe("stone-1k");
    expect(getStoneTextures(false)).toBe(ASSETS_3D.textures["stone-1k"]);
  });
});
