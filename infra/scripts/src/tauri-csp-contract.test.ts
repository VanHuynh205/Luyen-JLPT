import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
  buildReleaseTauriCsp,
  normalizeHttpsOrigin,
  validateTauriCspConfig,
} from "./tauri-csp-contract";
import {
  buildNativeReleaseOverlay,
  resolveNativeExtensionsOrigin,
  validateNativeEnv,
} from "./validate-native-env.mjs";

const VALID_DEV_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://*.supabase.co; media-src 'self' blob: https://*.supabase.co; worker-src 'self'; object-src 'none'; base-uri 'self'";

const VALID_RELEASE_CSP = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://abcdefghij1234567890.supabase.co ${DEFAULT_EXTENSIONS_CATALOG_ORIGIN}; media-src 'self' blob: https://abcdefghij1234567890.supabase.co; worker-src 'self'; object-src 'none'; base-uri 'self'`;

describe("Tauri CSP contract (SEC-E9-03 / SEC-T09)", () => {
  it("accepts a hardened dev CSP with media-src blob:, worker-src 'self', and no wss wildcard", () => {
    expect(validateTauriCspConfig(VALID_DEV_CSP, {})).toEqual([]);
  });

  it("rejects unsafe-eval, wss://*.supabase.co, wildcard media-src/script-src, and missing directives", () => {
    const unsafeEval = validateTauriCspConfig(
      `${VALID_DEV_CSP}; script-src 'self' 'unsafe-eval'`,
      {},
    );
    expect(unsafeEval.some((e) => /unsafe-eval/i.test(e))).toBe(true);

    const wssWildcard = validateTauriCspConfig(
      VALID_DEV_CSP.replace(
        "https://*.supabase.co",
        "https://*.supabase.co wss://*.supabase.co",
      ),
      {},
    );
    expect(wssWildcard.some((e) => /wss/i.test(e))).toBe(true);

    const mediaWildcard = validateTauriCspConfig(
      VALID_DEV_CSP.replace(
        "media-src 'self' blob: https://*.supabase.co",
        "media-src *",
      ),
      {},
    );
    expect(mediaWildcard.some((e) => /media-src/i.test(e))).toBe(true);
  });

  it("rejects wildcard connect-src * and https://*.workers.dev", () => {
    const starConnect = validateTauriCspConfig(
      VALID_DEV_CSP.replace(
        "connect-src 'self' https://*.supabase.co",
        "connect-src *",
      ),
      {},
    );
    expect(starConnect.some((e) => /connect-src/i.test(e))).toBe(true);

    const workersWildcard = validateTauriCspConfig(
      VALID_DEV_CSP.replace(
        "connect-src 'self' https://*.supabase.co",
        "connect-src 'self' https://*.supabase.co https://*.workers.dev",
      ),
      {},
    );
    expect(workersWildcard.some((e) => /\*\.workers\.dev/i.test(e))).toBe(true);

    const subWorkersWildcard = validateTauriCspConfig(
      VALID_DEV_CSP.replace(
        "connect-src 'self' https://*.supabase.co",
        "connect-src 'self' https://*.supabase.co https://*.vanhuynh20050808.workers.dev",
      ),
      {},
    );
    expect(
      subWorkersWildcard.some((e) => /vanhuynh20050808\.workers\.dev/i.test(e)),
    ).toBe(true);
  });

  it("rejects missing catalog origin or unlisted HTTPS origins when catalog/platform is enforced", () => {
    const baseDesktop = `default-src 'self'; connect-src 'self' ipc: http://ipc.localhost https://*.supabase.co ${DEFAULT_EXTENSIONS_CATALOG_ORIGIN}; script-src 'self'; media-src 'self' blob: https://*.supabase.co; worker-src 'self'`;
    expect(
      validateTauriCspConfig(baseDesktop, {
        extensionsCatalogOrigin: DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
        platform: "desktop",
      }),
    ).toEqual([]);

    const missingCatalog = validateTauriCspConfig(
      baseDesktop.replace(` ${DEFAULT_EXTENSIONS_CATALOG_ORIGIN}`, ""),
      {
        extensionsCatalogOrigin: DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
        platform: "desktop",
      },
    );
    expect(
      missingCatalog.some((e) => e.includes(DEFAULT_EXTENSIONS_CATALOG_ORIGIN)),
    ).toBe(true);

    const unlistedHost = validateTauriCspConfig(
      baseDesktop.replace(
        DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
        `${DEFAULT_EXTENSIONS_CATALOG_ORIGIN} https://evil.example`,
      ),
      {
        extensionsCatalogOrigin: DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
        platform: "desktop",
      },
    );
    expect(unlistedHost.some((e) => e.includes("https://evil.example"))).toBe(
      true,
    );
  });

  it("rejects duplicate connect-src directives and control characters in extensions origin", () => {
    const duplicateConnect = `${VALID_DEV_CSP}; connect-src 'self' https://*.supabase.co`;
    const dupErrors = validateTauriCspConfig(duplicateConnect, {});
    expect(
      dupErrors.some((e) => /duplicate directive "connect-src"/i.test(e)),
    ).toBe(true);

    expect(() =>
      buildReleaseTauriCsp({
        baseCsp: duplicateConnect,
        releaseSupabaseOrigin: "https://abcdefghij1234567890.supabase.co",
      }),
    ).toThrow(/duplicate directive "connect-src"/i);

    expect(() => normalizeHttpsOrigin("https://cdn.\texample.org")).toThrow(
      /control characters/i,
    );
    expect(() =>
      resolveNativeExtensionsOrigin({
        VITE_EXTENSIONS_BASE_URL: "https://cdn.\texample.org",
      }),
    ).toThrow(/control characters/i);
    expect(() =>
      resolveNativeExtensionsOrigin({
        VITE_EXTENSIONS_BASE_URL: "\t",
      }),
    ).toThrow(/control characters/i);
  });

  it("enforces exact 20-char Supabase project ref pinning when releaseSupabaseOrigin is supplied", () => {
    const releaseOrigin = "https://abcdefghij1234567890.supabase.co";
    expect(
      validateTauriCspConfig(VALID_RELEASE_CSP, {
        releaseSupabaseOrigin: releaseOrigin,
      }),
    ).toEqual([]);

    const unpinned = validateTauriCspConfig(VALID_DEV_CSP, {
      releaseSupabaseOrigin: releaseOrigin,
    });
    expect(unpinned.length).toBeGreaterThan(0);

    const badRef = validateTauriCspConfig(VALID_RELEASE_CSP, {
      releaseSupabaseOrigin: "https://short.supabase.co",
    });
    expect(badRef.some((e) => /20/i.test(e))).toBe(true);
  });

  it("verifies live desktop and mobile tauri.conf.json CSP include media-src blob:, worker-src 'self', and drop wss wildcard", () => {
    for (const { file, platform } of [
      {
        file: "../../../desktop/src-tauri/tauri.conf.json",
        platform: "desktop" as const,
      },
      {
        file: "../../../mobile/src-tauri/tauri.conf.json",
        platform: "mobile" as const,
      },
    ]) {
      const conf = JSON.parse(
        readFileSync(new URL(file, import.meta.url), "utf8"),
      );
      const csp: string = conf.app.security.csp;
      const connectTokens =
        csp
          .split(";")
          .map((part) => part.trim())
          .find((part) => part.startsWith("connect-src "))
          ?.split(/\s+/)
          .slice(1) ?? [];
      expect(connectTokens).toContain(DEFAULT_EXTENSIONS_CATALOG_ORIGIN);
      expect(connectTokens).not.toContain("*");
      expect(connectTokens.some((t) => t.includes("*.workers.dev"))).toBe(
        false,
      );
      expect(csp).toContain("media-src 'self' blob:");
      expect(csp).toContain("worker-src 'self'");
      expect(csp).not.toContain("wss://*.supabase.co");
      expect(csp).not.toContain("media-src *");
      expect(csp).not.toContain("'unsafe-eval'");
      expect(
        validateTauriCspConfig(csp, {
          extensionsCatalogOrigin: DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
          platform,
        }),
      ).toEqual([]);
    }
  });

  it("buildNativeReleaseOverlay pins Supabase and custom extensions origin for desktop and mobile with zero wildcards", () => {
    const releaseEnv = {
      VITE_SUPABASE_URL: "https://abcdefghij1234567890.supabase.co",
      VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_testkey123",
      VITE_EXTENSIONS_BASE_URL: "https://cdn.example.org/",
      TAURI_UPDATER_PUBLIC_KEY: "dW50cnVzdGVkLXB1YmtleQ==",
    };

    const desktopExampleOverlay = fileURLToPath(
      new URL(
        "../../../desktop/src-tauri/tauri.release.conf.example.json",
        import.meta.url,
      ),
    );
    const desktop = buildNativeReleaseOverlay({
      platform: "desktop",
      env: releaseEnv,
      baseOverlayPath: desktopExampleOverlay,
      updaterPubkeyEnv: "TAURI_UPDATER_PUBLIC_KEY",
    });
    expect(desktop.overlay.plugins.updater.pubkey).toBe(
      "dW50cnVzdGVkLXB1YmtleQ==",
    );
    expect(desktop.releaseCsp).toContain(
      "connect-src 'self' blob: ipc: http://ipc.localhost https://abcdefghij1234567890.supabase.co https://cdn.example.org",
    );
    expect(desktop.releaseCsp).toContain(
      "media-src 'self' blob: https://abcdefghij1234567890.supabase.co",
    );
    expect(desktop.releaseCsp).not.toContain(DEFAULT_EXTENSIONS_CATALOG_ORIGIN);
    expect(desktop.releaseCsp).not.toContain("*");

    const mobile = buildNativeReleaseOverlay({
      platform: "mobile",
      env: releaseEnv,
    });
    expect(mobile.releaseCsp).toContain(
      "connect-src 'self' blob: ipc: https://ipc.localhost https://abcdefghij1234567890.supabase.co https://cdn.example.org",
    );
    expect(mobile.releaseCsp).toContain(
      "media-src 'self' blob: https://abcdefghij1234567890.supabase.co",
    );
    expect(mobile.releaseCsp).not.toContain(DEFAULT_EXTENSIONS_CATALOG_ORIGIN);
    expect(mobile.releaseCsp).not.toContain("*");

    const scriptPath = fileURLToPath(
      new URL("./validate-native-env.mjs", import.meta.url),
    );
    const mismatch = spawnSync(
      process.execPath,
      [scriptPath, "--platform", "desktop"],
      {
        env: {
          ...process.env,
          ...releaseEnv,
          TAURI_RELEASE_CSP: mobile.releaseCsp,
        },
        encoding: "utf8",
      },
    );
    expect(mismatch.status).not.toBe(0);

    const matched = spawnSync(
      process.execPath,
      [scriptPath, "--platform", "desktop"],
      {
        env: {
          ...process.env,
          ...releaseEnv,
          TAURI_RELEASE_CSP: desktop.releaseCsp,
        },
        encoding: "utf8",
      },
    );
    expect(matched.status).toBe(0);
  });

  it("validateNativeEnv enforces pinned release CSP via TAURI_RELEASE_CSP and --check-csp configs", () => {
    const validEnv = {
      VITE_SUPABASE_URL: "https://abcdefghij1234567890.supabase.co",
      VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_testkey123",
    };

    expect(() => validateNativeEnv(validEnv)).not.toThrow();
    expect(() =>
      validateNativeEnv({
        ...validEnv,
        TAURI_RELEASE_CSP: VALID_RELEASE_CSP,
      }),
    ).not.toThrow();
    expect(() =>
      validateNativeEnv({
        ...validEnv,
        TAURI_RELEASE_CSP: VALID_DEV_CSP,
      }),
    ).toThrow(/wildcard \*\.supabase\.co/i);

    const wrongCatalogCsp = VALID_RELEASE_CSP.replace(
      DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
      "https://evil.example",
    );
    const missingCatalogCsp = VALID_RELEASE_CSP.replace(
      ` ${DEFAULT_EXTENSIONS_CATALOG_ORIGIN}`,
      "",
    );
    expect(() =>
      validateNativeEnv({
        ...validEnv,
        TAURI_RELEASE_CSP: wrongCatalogCsp,
      }),
    ).toThrow(/unexpected source: https:\/\/evil\.example/i);
    expect(() =>
      validateNativeEnv({
        ...validEnv,
        TAURI_RELEASE_CSP: missingCatalogCsp,
      }),
    ).toThrow(/connect-src must include/i);

    const dir = mkdtempSync(join(tmpdir(), "luyen-csp-check-"));
    try {
      const pinnedPath = join(dir, "pinned.tauri.conf.json");
      const wildcardPath = join(dir, "wildcard.tauri.conf.json");
      const wrongCatalogPath = join(dir, "wrong-catalog.tauri.conf.json");
      const missingCatalogPath = join(dir, "missing-catalog.tauri.conf.json");
      writeFileSync(
        pinnedPath,
        JSON.stringify({ app: { security: { csp: VALID_RELEASE_CSP } } }),
      );
      writeFileSync(
        wildcardPath,
        JSON.stringify({ app: { security: { csp: VALID_DEV_CSP } } }),
      );
      writeFileSync(
        wrongCatalogPath,
        JSON.stringify({ app: { security: { csp: wrongCatalogCsp } } }),
      );
      writeFileSync(
        missingCatalogPath,
        JSON.stringify({ app: { security: { csp: missingCatalogCsp } } }),
      );

      expect(() =>
        validateNativeEnv(validEnv, {
          checkCsp: true,
          cspConfigs: [pinnedPath],
        }),
      ).not.toThrow();

      expect(() =>
        validateNativeEnv(validEnv, {
          checkCsp: true,
          cspConfigs: [wildcardPath],
        }),
      ).toThrow(/wildcard \*\.supabase\.co/i);

      expect(() =>
        validateNativeEnv(validEnv, {
          checkCsp: true,
          cspConfigs: [wrongCatalogPath],
        }),
      ).toThrow(/unexpected source: https:\/\/evil\.example/i);

      expect(() =>
        validateNativeEnv(validEnv, {
          checkCsp: true,
          cspConfigs: [missingCatalogPath],
        }),
      ).toThrow(/connect-src must include/i);

      expect(() =>
        validateNativeEnv(validEnv, {
          checkCsp: true,
          platform: "desktop",
        }),
      ).toThrow(/desktop[\\/]+src-tauri[\\/]+tauri\.conf\.json/i);
      expect(() =>
        validateNativeEnv(validEnv, {
          checkCsp: true,
          platform: "mobile",
        }),
      ).toThrow(/mobile[\\/]+src-tauri[\\/]+tauri\.conf\.json/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
