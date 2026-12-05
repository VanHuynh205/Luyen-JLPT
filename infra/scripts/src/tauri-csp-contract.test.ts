import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateTauriCspConfig } from "./tauri-csp-contract";
import { validateNativeEnv } from "./validate-native-env.mjs";

const VALID_DEV_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://*.supabase.co; media-src 'self' blob: https://*.supabase.co; worker-src 'self'; object-src 'none'; base-uri 'self'";

const VALID_RELEASE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://abcdefghij1234567890.supabase.co; media-src 'self' blob: https://abcdefghij1234567890.supabase.co; worker-src 'self'; object-src 'none'; base-uri 'self'";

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
    for (const file of [
      "../../../desktop/src-tauri/tauri.conf.json",
      "../../../mobile/src-tauri/tauri.conf.json",
    ]) {
      const conf = JSON.parse(
        readFileSync(new URL(file, import.meta.url), "utf8"),
      );
      const csp: string = conf.app.security.csp;
      expect(csp).toContain("media-src 'self' blob:");
      expect(csp).toContain("worker-src 'self'");
      expect(csp).not.toContain("wss://*.supabase.co");
      expect(csp).not.toContain("media-src *");
      expect(csp).not.toContain("'unsafe-eval'");
      expect(validateTauriCspConfig(csp, {})).toEqual([]);
    }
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

    const dir = mkdtempSync(join(tmpdir(), "luyen-csp-check-"));
    try {
      const pinnedPath = join(dir, "pinned.tauri.conf.json");
      const wildcardPath = join(dir, "wildcard.tauri.conf.json");
      writeFileSync(
        pinnedPath,
        JSON.stringify({ app: { security: { csp: VALID_RELEASE_CSP } } }),
      );
      writeFileSync(
        wildcardPath,
        JSON.stringify({ app: { security: { csp: VALID_DEV_CSP } } }),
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
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
