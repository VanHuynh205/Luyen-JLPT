import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
  buildReleaseTauriCsp,
  normalizeHttpsOrigin,
  validateTauriCspConfig,
} from "./tauri-csp-contract.mjs";

const DESKTOP_TAURI_CONFIG = fileURLToPath(
  new URL("../../../desktop/src-tauri/tauri.conf.json", import.meta.url),
);
const MOBILE_TAURI_CONFIG = fileURLToPath(
  new URL("../../../mobile/src-tauri/tauri.conf.json", import.meta.url),
);

const DEFAULT_TAURI_CONFIGS = [DESKTOP_TAURI_CONFIG, MOBILE_TAURI_CONFIG];

export function isAnonKey(key) {
  if (/^sb_publishable_[a-zA-Z0-9_-]+$/.test(key)) return true;
  if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(key))
    return false;
  try {
    return (
      JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8"))
        .role === "anon"
    );
  } catch {
    return false;
  }
}

export function resolveNativeExtensionsOrigin(env = process.env) {
  const raw = env.VITE_EXTENSIONS_BASE_URL;
  if (raw === undefined) {
    return DEFAULT_EXTENSIONS_CATALOG_ORIGIN;
  }
  const text = String(raw);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      throw new Error(
        "VITE_EXTENSIONS_BASE_URL must not contain control characters",
      );
    }
  }
  if (text.trim() === "") {
    return DEFAULT_EXTENSIONS_CATALOG_ORIGIN;
  }
  return normalizeHttpsOrigin(text, "VITE_EXTENSIONS_BASE_URL");
}

function inferPlatformFromConfigPath(configPath) {
  const normalized = String(configPath).replace(/\\/g, "/");
  if (normalized.includes("/desktop/src-tauri/")) return "desktop";
  if (normalized.includes("/mobile/src-tauri/")) return "mobile";
  return undefined;
}

export function validateNativeEnv(env = process.env, options = {}) {
  const url = env.VITE_SUPABASE_URL;
  const publicKey = env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (
    !/^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/.test(url ?? "") ||
    !isAnonKey(publicKey ?? "")
  ) {
    throw new Error(
      "Configure a hosted Supabase URL and a publishable/anon key for native release builds.",
    );
  }

  const extensionsCatalogOrigin = resolveNativeExtensionsOrigin(env);
  const releaseSupabaseOrigin = url.replace(/\/$/, "");
  const releaseCsp = options.releaseCsp ?? env.TAURI_RELEASE_CSP;
  if (releaseCsp !== undefined) {
    const errors = validateTauriCspConfig(releaseCsp, {
      releaseSupabaseOrigin,
      extensionsCatalogOrigin,
      ...(options.platform ? { platform: options.platform } : {}),
    });
    if (errors.length > 0) {
      throw new Error(`Invalid Tauri release CSP: ${errors.join("; ")}`);
    }
  }

  if (options.checkCsp) {
    const defaultConfigs =
      options.platform === "desktop"
        ? [DESKTOP_TAURI_CONFIG]
        : options.platform === "mobile"
          ? [MOBILE_TAURI_CONFIG]
          : DEFAULT_TAURI_CONFIGS;
    const configs = options.cspConfigs ?? defaultConfigs;
    for (const configPath of configs) {
      const conf = JSON.parse(readFileSync(configPath, "utf8"));
      const csp = conf?.app?.security?.csp;
      const platform =
        options.platform ?? inferPlatformFromConfigPath(configPath);
      const errors = validateTauriCspConfig(csp, {
        releaseSupabaseOrigin,
        extensionsCatalogOrigin,
        ...(platform ? { platform } : {}),
      });
      if (errors.length > 0) {
        throw new Error(
          `Invalid Tauri release CSP in ${configPath}: ${errors.join("; ")}`,
        );
      }
    }
  }
}

export function buildNativeReleaseOverlay(options) {
  const {
    platform,
    env = process.env,
    baseOverlayPath,
    updaterPubkeyEnv,
  } = options;
  if (platform !== "desktop" && platform !== "mobile") {
    throw new Error(`Unsupported platform: ${platform}`);
  }
  validateNativeEnv(env);

  const releaseSupabaseOrigin = env.VITE_SUPABASE_URL.replace(/\/$/, "");
  const extensionsCatalogOrigin = resolveNativeExtensionsOrigin(env);
  const baseConfigPath =
    platform === "desktop" ? DESKTOP_TAURI_CONFIG : MOBILE_TAURI_CONFIG;
  const baseConf = JSON.parse(readFileSync(baseConfigPath, "utf8"));
  const baseCsp = baseConf?.app?.security?.csp;

  const releaseCsp = buildReleaseTauriCsp({
    baseCsp,
    releaseSupabaseOrigin,
    extensionsCatalogOrigin,
    platform,
  });

  const overlay = baseOverlayPath
    ? JSON.parse(readFileSync(baseOverlayPath, "utf8"))
    : {};

  if (updaterPubkeyEnv) {
    const pubkey = env[updaterPubkeyEnv];
    if (typeof pubkey !== "string" || pubkey.trim().length === 0) {
      throw new Error(`Missing ${updaterPubkeyEnv}`);
    }
    overlay.plugins = {
      ...(overlay.plugins ?? {}),
      updater: {
        ...(overlay.plugins?.updater ?? {}),
        pubkey: pubkey.trim(),
      },
    };
  }

  overlay.app = {
    ...(overlay.app ?? {}),
    security: {
      ...(overlay.app?.security ?? {}),
      csp: releaseCsp,
    },
  };

  const errors = validateTauriCspConfig(overlay.app.security.csp, {
    releaseSupabaseOrigin,
    extensionsCatalogOrigin,
    platform,
  });
  if (errors.length > 0) {
    throw new Error(
      `Invalid effective Tauri release CSP: ${errors.join("; ")}`,
    );
  }

  return {
    overlay,
    releaseCsp,
    releaseSupabaseOrigin,
    extensionsCatalogOrigin,
  };
}

function getFlagValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1) return undefined;
  const value = argv[idx + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

const isMain =
  Boolean(process.argv[1]) &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const argv = process.argv.slice(2);
  const platform = getFlagValue(argv, "--platform");
  if (
    platform !== undefined &&
    platform !== "desktop" &&
    platform !== "mobile"
  ) {
    throw new Error(`Unsupported platform: ${platform}`);
  }
  const writeReleaseConfig = getFlagValue(argv, "--write-release-config");
  if (writeReleaseConfig !== undefined) {
    const baseOverlayPath = getFlagValue(argv, "--base-overlay");
    const updaterPubkeyEnv = getFlagValue(argv, "--updater-pubkey-env");
    const { overlay } = buildNativeReleaseOverlay({
      platform,
      env: process.env,
      baseOverlayPath,
      updaterPubkeyEnv,
    });
    const outPath = resolve(writeReleaseConfig);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(overlay, null, 2)}\n`, "utf8");
  } else {
    validateNativeEnv(process.env, {
      checkCsp: argv.includes("--check-csp"),
      ...(platform ? { platform } : {}),
    });
  }
}
