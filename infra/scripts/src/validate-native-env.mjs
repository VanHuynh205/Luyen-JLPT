import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateTauriCspConfig } from "./tauri-csp-contract.mjs";

const DEFAULT_TAURI_CONFIGS = [
  fileURLToPath(
    new URL("../../../desktop/src-tauri/tauri.conf.json", import.meta.url),
  ),
  fileURLToPath(
    new URL("../../../mobile/src-tauri/tauri.conf.json", import.meta.url),
  ),
];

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

  const releaseSupabaseOrigin = url.replace(/\/$/, "");
  const releaseCsp = options.releaseCsp ?? env.TAURI_RELEASE_CSP;
  if (releaseCsp !== undefined) {
    const errors = validateTauriCspConfig(releaseCsp, {
      releaseSupabaseOrigin,
    });
    if (errors.length > 0) {
      throw new Error(`Invalid Tauri release CSP: ${errors.join("; ")}`);
    }
  }

  if (options.checkCsp) {
    const configs = options.cspConfigs ?? DEFAULT_TAURI_CONFIGS;
    for (const configPath of configs) {
      const conf = JSON.parse(readFileSync(configPath, "utf8"));
      const csp = conf?.app?.security?.csp;
      const errors = validateTauriCspConfig(csp, { releaseSupabaseOrigin });
      if (errors.length > 0) {
        throw new Error(
          `Invalid Tauri release CSP in ${configPath}: ${errors.join("; ")}`,
        );
      }
    }
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  validateNativeEnv(process.env, {
    checkCsp: process.argv.includes("--check-csp"),
  });
}
