import { type Page, expect, test } from "@playwright/test";

test.use({
  launchOptions: {
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  },
  reducedMotion: "no-preference",
});
test.describe.configure({ mode: "default", timeout: 45_000 });

const sceneScript =
  /(?:\/(?:three-vendor|ToriiCorridorCanvas)-[^/]+\.js$|\/assets\/3d\/)/;
const fallback = '[data-ocid="torii.fallback"]';
const fallbackLayer = (page: Page) =>
  page.locator(fallback).locator("xpath=..");

async function trackWebGLProbes(page: Page) {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      kind: string,
      options?: unknown,
    ) {
      if (kind === "webgl" || kind === "webgl2") {
        document.documentElement.dataset.webglRequested = "true";
      }
      return Reflect.apply(original, this, [kind, options]);
    };
  });
}

test("/tra-nhanh loads without requesting the optional 3D bundle or probing WebGL", async ({
  page,
}) => {
  await trackWebGLProbes(page);
  const sceneRequests: string[] = [];
  await page.route(sceneScript, (route) => {
    sceneRequests.push(route.request().url());
    return route.abort();
  });

  await page.goto("/tra-nhanh");
  await expect(page.locator('[data-ocid="quick_lookup.input"]')).toBeVisible();
  await page.waitForTimeout(750);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-webgl-requested",
    "true",
  );
  await expect(page.locator("canvas")).toHaveCount(0);
  expect(sceneRequests).toEqual([]);
});

test("OS reduced motion defaults auto to static2d and allows explicit in-app 3D override", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await trackWebGLProbes(page);
  const sceneRequests: string[] = [];
  page.on("request", (request) => {
    if (sceneScript.test(request.url())) sceneRequests.push(request.url());
  });

  await page.goto("/");
  await expect(page.locator("html")).toHaveClass(/\breduce-motion\b/);
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(fallbackLayer(page)).toHaveCSS("opacity", "1");
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-webgl-requested",
    "true",
  );
  expect(sceneRequests).toEqual([]);

  // User can explicitly enable 3D in Settings without changing OS Animation settings.
  await page.goto("/tai-khoan");
  const motionSwitch = page.locator('[data-ocid="account.motion.switch"]');
  await expect(motionSwitch).toBeEnabled();
  await motionSwitch.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-motion-override",
    "full",
  );
  await expect(fallbackLayer(page)).toHaveCSS("opacity", "0", {
    timeout: 20_000,
  });
  await expect(page.locator("canvas")).toHaveCount(1);

  // Turning the in-app switch back off returns immediately to reduced static2d.
  await motionSwitch.click();
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(fallbackLayer(page)).toHaveCSS("opacity", "1");
});

for (const failure of ["webgl1-only", "renderer-init"] as const) {
  test(`${failure} keeps the 2D fallback and study link without page errors`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript((failure) => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        kind: string,
        options?: unknown,
      ) {
        if (
          kind === "webgl2" &&
          (failure === "webgl1-only" || this.isConnected)
        ) {
          document.documentElement.dataset.webgl2Refused = "true";
          return null;
        }
        return Reflect.apply(original, this, [kind, options]);
      };
    }, failure);

    await page.goto("/");
    const studyLink = page.getByRole("link", { name: "Bắt đầu học" });
    await expect(studyLink).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("html")).toHaveAttribute(
      "data-webgl2-refused",
      "true",
      { timeout: 15_000 },
    );
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(page.locator(fallback)).toBeVisible();
    await page.getByRole("link", { name: "Đăng nhập" }).first().click();
    await expect(
      page.getByText("Thiết bị đang dùng ảnh tĩnh", { exact: false }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Ôn JLPT" }).click();
    await studyLink.click();
    await expect(
      page.getByRole("button", { name: /Nhấn để lật/ }),
    ).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
}

test("losing a live WebGL2 context restores the fallback and preserves navigation", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/");
  const canvas = page.locator("canvas");
  const backdrop = fallbackLayer(page);
  await expect(backdrop).toHaveCSS("opacity", "0", { timeout: 15_000 });

  const lost = await canvas.evaluate((element: HTMLCanvasElement) => {
    const extension = element
      .getContext("webgl2")
      ?.getExtension("WEBGL_lose_context");
    extension?.loseContext();
    return Boolean(extension);
  });
  expect(lost).toBe(true);
  await expect(canvas).toHaveCount(0);
  await expect(backdrop).toHaveCSS("opacity", "1");
  await page.getByRole("link", { name: "Bắt đầu học" }).click();
  await expect(page.getByRole("button", { name: /Nhấn để lật/ })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("sustained slow active frames switch the scene to the static fallback", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const requestFrame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      requestFrame((time) => {
        if (document.documentElement.dataset.slowFrames === "true") {
          window.setTimeout(() => callback(performance.now()), 95);
        } else {
          callback(time);
        }
      });
  });
  await page.goto("/");
  await expect(fallbackLayer(page)).toHaveCSS("opacity", "0", {
    timeout: 30_000,
  });

  await page.evaluate(() => {
    document.documentElement.dataset.slowFrames = "true";
  });

  const navTargets = [
    page.locator('[data-ocid="nav.vocabulary.link"]'),
    page.locator('[data-ocid="nav.kanji.link"]'),
  ];
  const deadline = Date.now() + 140_000;
  let step = 0;
  while (Date.now() < deadline) {
    if ((await page.locator("canvas").count()) === 0) {
      break;
    }
    await navTargets[step % navTargets.length].click();
    step += 1;
    await page.waitForTimeout(800);
  }

  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(fallbackLayer(page)).toHaveCSS("opacity", "1");
});

test("the mobile drawer does not slide when app effects are off", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.addInitScript(() =>
    localStorage.setItem("jlpt:motionPreference", "reduced"),
  );
  await page.goto("/");
  await expect(page.locator("html")).toHaveClass(/\breduce-motion\b/);
  await page.getByRole("button", { name: "Mở menu" }).click();
  await expect(page.getByRole("dialog")).toHaveCSS("animation-name", "none");
});
