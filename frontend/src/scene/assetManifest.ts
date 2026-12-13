export type StoneTextureTier = "stone-1k" | "stone-2k";

export interface StoneTextureSet {
  readonly diffuse: string;
  readonly normal: string;
  readonly roughness: string;
}

export const ASSETS_3D = {
  models: {
    toriiGateLod0: "/assets/3d/models/torii-gate-lod0.glb",
    stoneLanternLod0: "/assets/3d/models/stone-lantern-lod0.glb",
    sakuraTreeLod0: "/assets/3d/models/sakura-tree-lod0.glb",
    sakuraTreeBLod0: "/assets/3d/models/sakura-tree-b-lod0.glb",
    sakuraTreeLod1: "/assets/3d/models/sakura-tree-lod1.glb",
    shrineFenceLod0: "/assets/3d/models/shrine-fence-lod0.glb",
    shrineLandscapeLod0: "/assets/3d/models/shrine-landscape-lod0.glb",
    shrineWoodlandLod0: "/assets/3d/models/shrine-woodland-lod0.glb",
    springGarden: "/assets/3d/models/spring-garden.glb",
    shrineHaiden: "/assets/3d/models/shrine-haiden.glb",
  },
  textures: {
    ground: [
      "/assets/3d/textures/leafy-grass.jpg",
      "/assets/3d/textures/leafy-surface.jpg",
      "/assets/3d/textures/moss-fibers.jpg",
    ],
    "stone-1k": {
      diffuse: "/assets/3d/textures/stone-1k/stone_diff.jpg",
      normal: "/assets/3d/textures/stone-1k/stone_nor.jpg",
      roughness: "/assets/3d/textures/stone-1k/stone_rough.jpg",
    },
    "stone-2k": {
      diffuse: "/assets/3d/textures/stone-2k/stone_diff.jpg",
      normal: "/assets/3d/textures/stone-2k/stone_nor.jpg",
      roughness: "/assets/3d/textures/stone-2k/stone_rough.jpg",
    },
  },
  env: {
    morning: "/assets/3d/env/morning-1k.hdr",
    night: "/assets/3d/env/night-1k.hdr",
  },
} as const;

export type ToriiAssetManifest = typeof ASSETS_3D;
export const TORII_ASSET_MANIFEST: ToriiAssetManifest = ASSETS_3D;

export const ASSETS_3D_CACHE_NAME =
  (import.meta.env as Record<string, string | undefined>)
    .VITE_ASSETS_3D_CACHE_NAME || "assets-3d-v1";

export const RENDERED_TORII_MODEL_PATHS = [
  ASSETS_3D.models.toriiGateLod0,
  ASSETS_3D.models.stoneLanternLod0,
  ASSETS_3D.models.sakuraTreeLod0,
  ASSETS_3D.models.sakuraTreeBLod0,
  ASSETS_3D.models.sakuraTreeLod1,
  ASSETS_3D.models.shrineFenceLod0,
  ASSETS_3D.models.shrineLandscapeLod0,
  ASSETS_3D.models.shrineWoodlandLod0,
  ASSETS_3D.models.springGarden,
  ASSETS_3D.models.shrineHaiden,
] as const;

export const ALL_ASSETS_3D_PATHS: readonly string[] = [
  ...Object.values(ASSETS_3D.models),
  ...ASSETS_3D.textures.ground,
  ...Object.values(ASSETS_3D.textures["stone-1k"]),
  ...Object.values(ASSETS_3D.textures["stone-2k"]),
  ...Object.values(ASSETS_3D.env),
];

export function getStoneTextureTier(isMobile: boolean): StoneTextureTier {
  const buildTier = (import.meta.env as Record<string, string | undefined>)
    .VITE_ASSET_TIER;
  if (buildTier === "mobile" || isMobile) {
    return "stone-1k";
  }
  return "stone-2k";
}

export function getStoneTextures(isMobile: boolean): StoneTextureSet {
  return ASSETS_3D.textures[getStoneTextureTier(isMobile)];
}

export function readRequired3DChunkPaths(): string[] {
  if (
    typeof document === "undefined" ||
    typeof document.querySelector !== "function"
  ) {
    return [];
  }
  const meta = document.querySelector('meta[name="torii-3d-chunks"]');
  const content = meta?.getAttribute("content")?.trim();
  if (!content) {
    return [];
  }
  return content
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}
