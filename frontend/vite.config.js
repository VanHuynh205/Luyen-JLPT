import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { URL, fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const require = createRequire(import.meta.url);
const pwaRequire = createRequire(
  require.resolve("vite-plugin-pwa/package.json"),
);
const workboxWindowDir = path.dirname(
  pwaRequire.resolve("workbox-window/package.json"),
);
const VALID_PACK_PROFILES = new Set(["public-open", "personal-study"]);

function readBuiltPackIndex() {
  try {
    const indexPath = fileURLToPath(
      new URL("./public/packs/index.json", import.meta.url),
    );
    return JSON.parse(readFileSync(indexPath, "utf8"));
  } catch {
    return null;
  }
}

const builtPackIndex = readBuiltPackIndex();

const builtPackProfile = (() => {
  const envProfile =
    process.env.VITE_PACK_PROFILE?.trim() ||
    process.env.PACK_PROFILE?.trim() ||
    undefined;
  if (envProfile && !VALID_PACK_PROFILES.has(envProfile)) {
    throw new Error(`Invalid pack profile: ${envProfile}`);
  }
  const indexProfile =
    typeof builtPackIndex?.profile === "string"
      ? builtPackIndex.profile.trim()
      : undefined;
  if (
    builtPackIndex?.profile !== undefined &&
    (!indexProfile || !VALID_PACK_PROFILES.has(indexProfile))
  ) {
    throw new Error(
      `Invalid profile in public/packs/index.json: ${String(builtPackIndex.profile)}`,
    );
  }
  if (envProfile && indexProfile && envProfile !== indexProfile) {
    throw new Error(
      `Pack profile mismatch: env=${envProfile} vs public/packs/index.json=${indexProfile}`,
    );
  }
  const resolved =
    envProfile ??
    (indexProfile === "personal-study" ? "personal-study" : "public-open");
  const isCi =
    process.env.CI === "true" ||
    process.env.CI === "1" ||
    process.env.GITHUB_ACTIONS === "true";
  if (isCi && resolved === "personal-study") {
    throw new Error("personal-study pack profile is forbidden in CI");
  }
  return resolved;
})();

// Match the active N4 pack version from packs/index.json without precaching exams or stale dirs.
const activeN4PackGlob = (() => {
  const n4 = builtPackIndex?.levels?.find((entry) => entry?.level === "n4");
  if (typeof n4?.path === "string" && n4.path) {
    return `packs/${n4.path}/*.json`;
  }
  return "packs/n4/[0-9]*/*.json";
})();

const assets3dManifestHash = (() => {
  try {
    const manifestPath = fileURLToPath(
      new URL("./public/assets/3d/asset-manifest.json", import.meta.url),
    );
    return createHash("sha256")
      .update(readFileSync(manifestPath))
      .digest("hex")
      .slice(0, 8);
  } catch {
    return "v1";
  }
})();
export default defineConfig({
  logLevel: "error",
  define: {
    global: "globalThis",
    "import.meta.env.VITE_PACK_PROFILE": JSON.stringify(builtPackProfile),
    "import.meta.env.VITE_ASSETS_3D_CACHE_NAME": JSON.stringify(
      `assets-3d-${assets3dManifestHash}`,
    ),
  },
  build: {
    target: ["chrome109", "edge109", "firefox115", "safari15"],
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (!normalized.includes("/node_modules/")) {
            return undefined;
          }
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/scheduler/")
          ) {
            return "react-vendor";
          }
          if (normalized.includes("/node_modules/@tanstack/")) {
            return "tanstack-vendor";
          }
          if (normalized.includes("/node_modules/@supabase/")) {
            return "supabase-vendor";
          }
          if (normalized.includes("/node_modules/dexie/")) {
            return "dexie-vendor";
          }
          if (
            normalized.includes("/node_modules/@radix-ui/") ||
            normalized.includes("/node_modules/lucide-react/") ||
            normalized.includes("/node_modules/sonner/")
          ) {
            return "radix-vendor";
          }
          if (
            normalized.includes("/node_modules/three/") ||
            normalized.includes("/node_modules/@react-three/")
          ) {
            return "three-vendor";
          }
          if (
            normalized.includes("/node_modules/gsap/") ||
            normalized.includes("/node_modules/lenis/")
          ) {
            return "motion-vendor";
          }
          return undefined;
        },
      },
    },
  },
  optimizeDeps: {
    rolldownOptions: {
      transform: { define: { global: "globalThis" } },
    },
  },
  plugins: [
    react(),
    {
      name: "write-vite-dist-inventory",
      apply: "build",
      writeBundle(_options, bundle) {
        const inventoryPath = fileURLToPath(
          new URL("./.vite-dist-inventory.json", import.meta.url),
        );
        writeFileSync(
          inventoryPath,
          `${JSON.stringify({ assets: Object.keys(bundle).sort() }, null, 2)}\n`,
          "utf8",
        );
      },
    },
    {
      name: "strip-desktop-3d-assets-on-mobile",
      apply: "build",
      closeBundle() {
        if (process.env.VITE_ASSET_TIER !== "mobile") return;
        const stone2kDir = fileURLToPath(
          new URL("./dist/assets/3d/textures/stone-2k", import.meta.url),
        );
        rmSync(stone2kDir, { recursive: true, force: true });
      },
    },
    {
      name: "inject-torii-3d-chunks-meta",
      apply: "build",
      transformIndexHtml: {
        order: "post",
        handler(_html, ctx) {
          const bundleKeys = Object.keys(ctx.bundle ?? {});
          const chunkPaths = bundleKeys
            .filter((key) =>
              /^assets\/(?:three-vendor|ToriiCorridorCanvas)-[^/]+\.js$/.test(
                key,
              ),
            )
            .sort()
            .map((key) => `/${key}`);
          if (chunkPaths.length === 0) {
            return [];
          }
          return [
            {
              tag: "meta",
              attrs: {
                name: "torii-3d-chunks",
                content: chunkPaths.join(","),
              },
              injectTo: "head",
            },
          ];
        },
      },
    },
    VitePWA({
      registerType: "prompt",
      injectRegister: null,
      manifest: {
        name: "Ôn JLPT N4",
        short_name: "Ôn JLPT",
        lang: "vi",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#F9F6F1",
        theme_color: "#F9F6F1",
        icons: [
          {
            src: "/icons/pwa-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/pwa-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "/icons/pwa-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/pwa-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: [
          "**/*.{js,css,html,woff2,ico,png,svg}",
          "assets/backgrounds/*.webp",
          activeN4PackGlob,
        ],
        globIgnores: [
          "assets/3d/**",
          "assets/three-vendor-*.js",
          "assets/ToriiCorridorCanvas-*.js",
          "packs/*/exams/**",
        ],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/packs\//],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/[^/]+\.supabase\.co\//i,
            handler: "NetworkOnly",
          },
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin &&
              (url.pathname.startsWith("/assets/3d/") ||
                /^\/assets\/(?:three-vendor|ToriiCorridorCanvas)-[^/]+\.js$/.test(
                  url.pathname,
                )),
            handler: "CacheFirst",
            options: {
              cacheName: `assets-3d-${assets3dManifestHash}`,
              expiration: {
                maxEntries: 40,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname === "/packs/index.json",
            handler: "NetworkFirst",
            options: {
              cacheName: "pack-index",
              networkTimeoutSeconds: 3,
              expiration: {
                maxEntries: 4,
                maxAgeSeconds: 7 * 24 * 60 * 60,
              },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin &&
              (url.pathname.startsWith("/packs/n3/") ||
                /^\/packs\/n[1-5]\/exams\//.test(url.pathname)),
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "content-packs",
              expiration: {
                maxEntries: 60,
                maxAgeSeconds: 7 * 24 * 60 * 60,
              },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: [
      {
        find: "@",
        replacement: fileURLToPath(new URL("./src", import.meta.url)),
      },
      {
        find: "workbox-window",
        replacement: workboxWindowDir,
      },
    ],
  },
});
