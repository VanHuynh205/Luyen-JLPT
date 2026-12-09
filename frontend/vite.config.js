import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, URL } from "url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const require = createRequire(import.meta.url);
const pwaRequire = createRequire(require.resolve("vite-plugin-pwa/package.json"));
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
export default defineConfig({
  logLevel: "error",
  define: {
    global: "globalThis",
    "import.meta.env.VITE_PACK_PROFILE": JSON.stringify(builtPackProfile),
  },
  build: {
    target: ["chrome109", "edge109", "firefox115", "safari15"],
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (
            normalized.includes("/node_modules/gsap/") ||
            normalized.includes("/node_modules/lenis/")
          ) {
            return "motion-vendor";
          }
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
          "packs/index.json",
          activeN4PackGlob,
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
