import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { N4_FIXTURE, N4_VERSION } from "./packProfile";

// The scene renders every model and the ground texture that the app ships.
const SCENE_ASSETS = (
  JSON.parse(
    readFileSync(
      new URL(
        "../../frontend/public/assets/3d/asset-manifest.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { entries: { path: string }[] }
).entries
  .map(({ path }) => `/assets/3d/${path}`)
  .filter((path) => /\/models\/|\/textures\/leafy-grass/.test(path));

test.use({
  launchOptions: {
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  },
  serviceWorkers: "allow",
});

test.describe("Web PWA offline & NetworkOnly Supabase boundary", () => {
  test("registers SW, serves valid manifest & icons, enforces NetworkOnly for supabase.co (SEC-T03), preserves /tai-khoan/?code=abc, and loads /tu-vung & / offline", async ({
    page,
    context,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("Playwright baseURL is required");
    const appOrigin = new URL(baseURL).origin;
    const errors: string[] = [];

    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
    });

    let sawSupabaseThroughSw = false;
    await context.route("https://demo.supabase.co/**", async (route) => {
      if (route.request().serviceWorker()) {
        sawSupabaseThroughSw = true;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=3600",
        },
        body: JSON.stringify({ access_token: "secret", token_type: "bearer" }),
      });
    });

    const seenInitialSearches: string[] = [];
    await page.addInitScript(() => {
      (
        window as unknown as { __initialLocationSearch?: string }
      ).__initialLocationSearch = window.location.search;
    });

    await page.goto("/");
    await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();

    await page.waitForFunction(() =>
      navigator.serviceWorker.ready.then(() =>
        Boolean(navigator.serviceWorker.controller),
      ),
    );

    const manifestHref = await page
      .locator('link[rel="manifest"]')
      .getAttribute("href");
    expect(manifestHref).toBeTruthy();

    const appleTouchHref = await page
      .locator('link[rel="apple-touch-icon"]')
      .getAttribute("href");
    expect(appleTouchHref).toBe("/icons/pwa-192.png");

    const themeColorCount = await page
      .locator('meta[name="theme-color"]')
      .count();
    expect(themeColorCount).toBeGreaterThanOrEqual(1);

    const manifestRes = await page.request.get(
      new URL(manifestHref!, appOrigin).href,
    );
    expect(manifestRes.status()).toBe(200);
    const manifest = (await manifestRes.json()) as {
      name: string;
      short_name: string;
      lang: string;
      start_url: string;
      scope: string;
      display: string;
      background_color: string;
      theme_color: string;
      icons: Array<{ src: string; sizes: string; type?: string }>;
    };
    expect(manifest.name).toBe("Ôn JLPT N4");
    expect(manifest.short_name).toBe("Ôn JLPT");
    expect(manifest.lang).toBe("vi");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.background_color).toBe("#F9F6F1");
    expect(manifest.theme_color).toBe("#F9F6F1");
    expect(
      manifest.icons.some(
        (icon) => icon.src === "/icons/pwa-192.png" && icon.sizes === "192x192",
      ),
    ).toBe(true);
    expect(
      manifest.icons.some(
        (icon) => icon.src === "/icons/pwa-512.png" && icon.sizes === "512x512",
      ),
    ).toBe(true);

    for (const iconPath of ["/icons/pwa-192.png", "/icons/pwa-512.png"]) {
      const res = await page.request.get(`${appOrigin}${iconPath}`);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain("image/png");
    }

    // SEC-T03: trigger supabase.co auth/rest/signed-storage fetches through SW and verify zero supabase entries in Cache Storage.
    const supabaseStatuses = await page.evaluate(async () => {
      const tokenRes = await fetch("https://demo.supabase.co/auth/v1/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grant_type: "password" }),
      });
      const restRes = await fetch(
        "https://demo.supabase.co/rest/v1/card_status?select=*",
      );
      const signedRes = await fetch(
        "https://demo.supabase.co/storage/v1/object/sign/audio-packs/n4.opus?token=secret",
      );
      return [tokenRes.status, restRes.status, signedRes.status];
    });
    expect(supabaseStatuses).toEqual([200, 200, 200]);
    expect(sawSupabaseThroughSw).toBe(true);

    const cachedUrls = await page.evaluate(async () => {
      const names = await caches.keys();
      const urls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) urls.push(req.url);
      }
      return urls;
    });
    expect(cachedUrls.length).toBeGreaterThan(0);
    expect(cachedUrls.some((u) => u.includes("supabase.co"))).toBe(false);
    expect(cachedUrls.some((u) => u.includes("/packs/index.json"))).toBe(true);
    expect(
      cachedUrls.some((u) =>
        u.includes(`/packs/n4/${N4_VERSION}/vocabulary.json`),
      ),
    ).toBe(true);

    // Review Focus #4: /tai-khoan/?code=abc preserves query param through SW navigation fallback.
    await page.goto("/tai-khoan/?code=abc");
    await expect(page.locator('[data-ocid="account.page"]')).toBeVisible();
    const initialSearch = await page.evaluate(
      () =>
        (window as unknown as { __initialLocationSearch?: string })
          .__initialLocationSearch ?? "",
    );
    seenInitialSearches.push(initialSearch);
    expect(new URLSearchParams(seenInitialSearches[0]).get("code")).toBe("abc");
    if (!process.env.VITE_SUPABASE_URL) {
      expect(new URL(page.url()).searchParams.get("code")).toBe("abc");
    }

    // Cold offline navigations in a fresh tab to /tu-vung and / must succeed via SW precache & IndexedDB.
    await context.setOffline(true);
    await page.close();
    const offlinePage = await context.newPage();
    offlinePage.on("pageerror", (error) =>
      errors.push(`offline pageerror: ${error.message}`),
    );
    offlinePage.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`offline console: ${msg.text()}`);
    });

    await offlinePage.goto("/tu-vung");
    await expect(
      offlinePage.locator('[data-ocid="vocabulary.page"]'),
    ).toBeVisible();
    await expect(
      offlinePage.locator('[data-ocid="vocabulary.position"]'),
    ).toHaveText(`1 / ${N4_FIXTURE.vocabTotal}`);

    await offlinePage.goto("/");
    await expect(offlinePage.locator('[data-ocid="home.page"]')).toBeVisible();
    await expect(offlinePage.locator("h1")).toContainText("Chinh phục JLPT N4");

    expect(errors).toEqual([]);
  });
});

test.describe("Web PWA offline 3D asset fallback", () => {
  test.describe.configure({ timeout: 120_000 });
  test.use({
    reducedMotion: "no-preference",
    serviceWorkers: "allow",
  });

  test("falls back to static Torii backdrop when offline without cached 3D assets", async ({
    page,
    context,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto("/");
    await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();

    await page.waitForFunction(() =>
      navigator.serviceWorker.ready.then(() =>
        Boolean(navigator.serviceWorker.controller),
      ),
    );

    await page.evaluate(async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith("assets-3d-"))
          .map((name) => caches.delete(name)),
      );
    });

    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();
    await page.waitForTimeout(600);
    await expect(page.locator('[data-ocid="torii.fallback"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator("canvas")).toHaveCount(0, { timeout: 15_000 });
    expect(pageErrors).toEqual([]);
  });

  test("cold unsupported WebGL1-only visit with SW enabled downloads zero 3D chunks or assets", async ({
    page,
    context,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const forbidden3dRequests: string[] = [];
    const forbidden3dPathnamePattern =
      /(?:^\/assets\/(?:three-vendor|ToriiCorridorCanvas)-[^/]+\.js$|^\/assets\/3d\/)/;
    const recordForbiddenRequest = (url: string) => {
      try {
        const pathname = new URL(url).pathname;
        if (forbidden3dPathnamePattern.test(pathname)) {
          forbidden3dRequests.push(url);
        }
      } catch {
        // Ignore malformed non-URL strings.
      }
    };
    context.on("request", (req) => recordForbiddenRequest(req.url()));
    page.on("request", (req) => recordForbiddenRequest(req.url()));

    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        kind: string,
        options?: unknown,
      ) {
        if (kind === "webgl2") {
          return null;
        }
        return Reflect.apply(original, this, [kind, options]);
      };
    });

    await page.goto("/");
    await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();
    await page.waitForFunction(() =>
      navigator.serviceWorker.ready.then(() =>
        Boolean(navigator.serviceWorker.controller),
      ),
    );
    await page.waitForTimeout(750);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(page.locator('[data-ocid="torii.fallback"]')).toBeVisible();
    expect(forbidden3dRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("falls back cleanly to 2D when offline with 3D assets cached but ToriiCorridorCanvas chunk missing, then recovers online", async ({
    page,
    context,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto("/");
    await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();
    await page.waitForFunction(() =>
      navigator.serviceWorker.ready.then(() =>
        Boolean(navigator.serviceWorker.controller),
      ),
    );

    // Reload once under active SW control so runtimeCaching populates assets-3d-* with 3D chunks + assets.
    await page.reload();
    await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(1, { timeout: 25_000 });
    await page.waitForFunction(() => {
      const t = (
        window as unknown as {
          __toriiTelemetry?: { drawCalls?: number };
        }
      ).__toriiTelemetry;
      return Boolean(t && typeof t.drawCalls === "number" && t.drawCalls > 0);
    });

    // Wait until EVERY required desktop morning 3D asset & chunk is cached and fresh in assets-3d-*.
    const auditRequiredMorningCache = async () =>
      page.evaluate(async (sceneAssets) => {
        const maxAgeMs = 30 * 24 * 60 * 60 * 1000;
        const meta = document.querySelector('meta[name="torii-3d-chunks"]');
        const chunks = (meta?.getAttribute("content") ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const stoneTier =
          document
            .querySelector('[data-ocid="torii.stage"]')
            ?.getAttribute("data-stone-tier") || "stone-2k";
        const required = [
          ...chunks,
          ...sceneAssets,
          `/assets/3d/textures/${stoneTier}/stone_diff.jpg`,
          "/assets/3d/env/morning-1k.hdr",
        ];
        const cacheNames = (await caches.keys()).filter((n) =>
          n.startsWith("assets-3d-"),
        );
        const cache = cacheNames[0] ? await caches.open(cacheNames[0]) : null;
        const missing: string[] = [];
        const expired: string[] = [];
        for (const url of required) {
          const res = cache
            ? await cache.match(url, { ignoreVary: true })
            : undefined;
          if (!res) {
            missing.push(url);
            continue;
          }
          const dateHeader = res.headers.get("date");
          if (dateHeader) {
            const parsed = Date.parse(dateHeader);
            if (Number.isFinite(parsed) && Date.now() - parsed > maxAgeMs) {
              expired.push(url);
            }
          }
        }
        return { chunks, required, missing, expired };
      }, SCENE_ASSETS);

    await expect
      .poll(
        async () => {
          const audit = await auditRequiredMorningCache();
          return audit.missing.length === 0 && audit.expired.length === 0;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const beforeAudit = await auditRequiredMorningCache();
    expect(beforeAudit.missing).toEqual([]);
    expect(beforeAudit.expired).toEqual([]);
    const canvasChunkPath = beforeAudit.chunks.find((c) =>
      /^\/assets\/ToriiCorridorCanvas-[^/]+\.js$/.test(c),
    );
    expect(canvasChunkPath).toBeTruthy();
    expect(
      beforeAudit.chunks.some((c) =>
        /^\/assets\/three-vendor-[^/]+\.js$/.test(c),
      ),
    ).toBe(true);

    // Delete ONLY ToriiCorridorCanvas-*.js from assets-3d-* and verify it is the single missing URL.
    await page.evaluate(async (targetChunk: string) => {
      const cacheNames = (await caches.keys()).filter((n) =>
        n.startsWith("assets-3d-"),
      );
      for (const name of cacheNames) {
        const cache = await caches.open(name);
        await cache.delete(targetChunk, { ignoreVary: true });
      }
    }, canvasChunkPath as string);

    const afterAudit = await auditRequiredMorningCache();
    expect(afterAudit.missing).toEqual([canvasChunkPath]);
    expect(afterAudit.expired).toEqual([]);

    // Go offline and reload: must stay on 2D fallback WITHOUT attempting to fetch ToriiCorridorCanvas-*.js.
    const offlineCanvasChunkRequests: string[] = [];
    const onOfflineRequest = (req: { url: () => string }) => {
      try {
        const pathname = new URL(req.url()).pathname;
        if (/^\/assets\/ToriiCorridorCanvas-[^/]+\.js$/.test(pathname)) {
          offlineCanvasChunkRequests.push(pathname);
        }
      } catch {
        // ignore non-URL
      }
    };
    context.on("request", onOfflineRequest);
    page.on("request", onOfflineRequest);

    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();
    await page.waitForTimeout(750);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    await expect(page.locator('[data-ocid="torii.fallback"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator("canvas")).toHaveCount(0);
    expect(offlineCanvasChunkRequests).toEqual([]);
    expect(pageErrors).toEqual([]);

    context.off("request", onOfflineRequest);
    page.off("request", onOfflineRequest);

    // Reconnect online on the SAME document (no reload) -> dynamic import was never poisoned, so 3D recovers live.
    await context.setOffline(false);
    await expect(page.locator("canvas")).toHaveCount(1, { timeout: 25_000 });
    await page.waitForFunction(() => {
      const t = (
        window as unknown as {
          __toriiTelemetry?: { drawCalls?: number };
        }
      ).__toriiTelemetry;
      return Boolean(t && typeof t.drawCalls === "number" && t.drawCalls > 0);
    });
    expect(pageErrors).toEqual([]);
  });

  test("preserves the exact WebGL2 canvas DOM element across cached offline morning-to-night navigation", async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.addInitScript(() => {
      window.localStorage.setItem("jlpt:corridorQuality", "high");
    });
    await page.goto("/");
    await expect(page.locator('[data-ocid="home.page"]')).toBeVisible();
    await page.waitForFunction(() =>
      navigator.serviceWorker.ready.then(() =>
        Boolean(navigator.serviceWorker.controller),
      ),
    );

    // Reload under SW control so morning assets & chunks cache, then warm night HDRI on /luyen-de.
    await page.reload();
    await expect(page.locator("canvas")).toHaveCount(1, { timeout: 25_000 });
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const names = (await caches.keys()).filter((n) =>
              n.startsWith("assets-3d-"),
            );
            if (!names[0]) return false;
            const cache = await caches.open(names[0]);
            return Boolean(
              await cache.match("/assets/3d/env/morning-1k.hdr", {
                ignoreVary: true,
              }),
            );
          }),
        { timeout: 25_000 },
      )
      .toBe(true);

    await page.locator('header a[href="/luyen-de"], nav a[href="/luyen-de"]').first().click();
    await expect(page.locator('[data-ocid="torii.stage"]')).toHaveAttribute(
      "data-scene-atmosphere",
      "night",
    );
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const names = (await caches.keys()).filter((n) =>
              n.startsWith("assets-3d-"),
            );
            if (!names[0]) return false;
            const cache = await caches.open(names[0]);
            return Boolean(
              await cache.match("/assets/3d/env/night-1k.hdr", {
                ignoreVary: true,
              }),
            );
          }),
        { timeout: 25_000 },
      )
      .toBe(true);

    // Return to "/" online and wait for morning atmosphere to settle.
    await page.locator('header a[href="/"], nav a[href="/"]').first().click();
    await expect(page.locator('[data-ocid="torii.stage"]')).toHaveAttribute(
      "data-scene-atmosphere",
      "morning",
    );
    await page.waitForFunction(
      () => {
        const t = (
          window as unknown as {
            __toriiTelemetry?: {
              gateIndex?: number;
              travelPhase?: string;
              atmosphereBlend?: number;
            };
          }
        ).__toriiTelemetry;
        return Boolean(
          t &&
            t.gateIndex === 0 &&
            t.travelPhase === "idle" &&
            typeof t.atmosphereBlend === "number" &&
            t.atmosphereBlend < 0.15,
        );
      },
      undefined,
      { timeout: 120_000 },
    );
    await expect(page.locator("canvas")).toHaveCount(1);

    // Save the live DOM <canvas> identity, go offline, and navigate to cached /luyen-de.
    await page.evaluate(() => {
      (
        window as unknown as { __offlineCanvasIdentity?: HTMLCanvasElement | null }
      ).__offlineCanvasIdentity = document.querySelector("canvas");
    });

    await context.setOffline(true);
    await page.locator('header a[href="/luyen-de"], nav a[href="/luyen-de"]').first().click();
    await expect(page.locator('[data-ocid="torii.stage"]')).toHaveAttribute(
      "data-scene-atmosphere",
      "night",
    );
    await page.waitForFunction(
      () => {
        const t = (
          window as unknown as {
            __toriiTelemetry?: { atmosphereBlend?: number };
          }
        ).__toriiTelemetry;
        return Boolean(
          t && typeof t.atmosphereBlend === "number" && t.atmosphereBlend > 0.9,
        );
      },
      undefined,
      { timeout: 120_000 },
    );

    const sameCanvas = await page.evaluate(() => {
      const saved = (
        window as unknown as { __offlineCanvasIdentity?: HTMLCanvasElement | null }
      ).__offlineCanvasIdentity;
      const current = document.querySelector("canvas");
      return current !== null && current === saved;
    });
    expect(sameCanvas).toBe(true);
    expect(pageErrors).toEqual([]);
  });
});
