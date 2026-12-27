import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { N4_FIXTURE } from "./packProfile";

// Software WebGL rests even at home (slowIdleFrames), so this needs a real GPU.
test.use({
  launchOptions: {
    args: [
      `--use-angle=${process.platform === "win32" ? "d3d11" : "default"}`,
      "--enable-gpu",
      "--ignore-gpu-blocklist",
    ],
  },
  reducedMotion: "no-preference",
});
test.describe.configure({ timeout: 120_000 });

type SceneWindow = Window & {
  __draws?: number;
  __frames?: number[];
  __toriiTelemetry?: {
    cameraZ: number;
    crossedGates: readonly number[];
    drawCalls: number;
    passingGateIndex: number;
    travelPhase: string;
    triangles: number;
  };
};

const draws = (page: Page) =>
  page.evaluate(() => (window as SceneWindow).__draws ?? 0);

async function walkTo(page: Page, link: string) {
  const from = await page.evaluate(
    () => (window as SceneWindow).__toriiTelemetry?.cameraZ,
  );
  await page.locator(`[data-ocid="${link}"]`).click();
  await page.waitForFunction((z) => {
    const scene = (window as SceneWindow).__toriiTelemetry;
    return scene?.travelPhase === "idle" && scene.cameraZ !== z;
  }, from);
}

/** Every frame of the next few seconds. */
const film = (page: Page, ms: number) =>
  page.evaluate(async (ms) => {
    const seen: { z: number; crossed: number; passing: number }[] = [];
    for (const end = performance.now() + ms; performance.now() < end; ) {
      const scene = (window as SceneWindow).__toriiTelemetry;
      if (scene)
        seen.push({
          z: scene.cameraZ,
          crossed: scene.crossedGates.length,
          passing: scene.passingGateIndex,
        });
      await new Promise(requestAnimationFrame);
    }
    return seen;
  }, ms);

/** The content packs of this run are small, so give every page room to scroll. */
const makeRoom = (page: Page) =>
  page.addStyleTag({ content: "main.corridor-content-stage { min-height: 400vh }" });

async function openHome(page: Page, quality = "high") {
  await page.addInitScript((quality) => {
    window.localStorage.setItem("jlpt:corridorQuality", quality);
    const { prototype } = WebGL2RenderingContext;
    const { drawElements } = prototype;
    prototype.drawElements = function (...args) {
      const scene = window as SceneWindow;
      scene.__draws = (scene.__draws ?? 0) + 1;
      return drawElements.apply(this, args);
    };
  }, quality);
  await page.goto("/");
  const renderer = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    return gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "none";
  });
  test.skip(
    /none|swiftshader|llvmpipe|basic render/i.test(String(renderer)),
    `Needs a GPU, found ${renderer}`,
  );
  await page.waitForFunction(
    () => ((window as SceneWindow).__toriiTelemetry?.drawCalls ?? 0) > 0,
    undefined,
    { timeout: 60_000 },
  );
}

test("wind and petals run at home, and study pages sleep until the next walk", async ({
  page,
}) => {
  await openHome(page);
  await page.waitForTimeout(3_000);
  const home = await draws(page);
  await page.waitForTimeout(2_000);
  expect(await draws(page)).toBeGreaterThan(home + 20);

  await walkTo(page, "nav.vocabulary.link");
  await page.waitForTimeout(3_000);
  const asleep = await draws(page);
  await page.waitForTimeout(3_000);
  expect(await draws(page)).toBe(asleep);

  await walkTo(page, "nav.kanji.link");
  expect(await draws(page)).toBeGreaterThan(asleep);
});

test("scrolling home walks up to gate 1, and leaving goes on from there", async ({
  page,
}) => {
  await openHome(page);
  const cameraZ = () =>
    page.evaluate(() => (window as SceneWindow).__toriiTelemetry?.cameraZ ?? 0);
  await expect.poll(cameraZ).toBeCloseTo(8.4);

  await page.evaluate(() => window.scrollTo(0, window.innerHeight));
  await expect.poll(cameraZ).toBeLessThan(5);
  await page.waitForTimeout(1_500);
  const near = await cameraZ();

  // The page jumps back to its top on navigation. The camera must not follow.
  const walk = page.evaluate(async () => {
    const seen: number[] = [];
    for (const end = performance.now() + 4_000; performance.now() < end; ) {
      seen.push((window as SceneWindow).__toriiTelemetry?.cameraZ ?? 0);
      await new Promise(requestAnimationFrame);
    }
    return seen;
  });
  await page.locator('[data-ocid="nav.vocabulary.link"]').click();
  const seen = await walk;
  expect(Math.max(...seen)).toBeLessThan(near + 0.05);
  expect(seen.at(-1)).toBeCloseTo(-1.6);
});

test("Back to a scrolled home page goes straight there, and the gate marker keeps up", async ({
  page,
}) => {
  await openHome(page);
  await makeRoom(page);
  await page.evaluate(() => window.scrollTo(0, window.innerHeight));
  await page.waitForTimeout(2_500);
  await walkTo(page, "nav.vocabulary.link");
  await page.waitForTimeout(500);

  const walk = film(page, 4_000);
  await page.goBack();
  const seen = await walk;
  const zs = seen.map((f) => f.z);
  expect(zs[0]).toBeCloseTo(-1.6);
  expect(zs.at(-1)).toBeCloseTo(4.4);
  expect(Math.min(...zs)).toBeGreaterThan(-1.65);
  expect(Math.max(...zs)).toBeLessThan(4.45);
  // The first frames still show the gates of the walk before this one.
  const passes = seen.findIndex((f) => f.z > 0);
  const marked = seen.findLastIndex((f) => f.crossed === 0) + 1;
  expect(Math.abs(passes - marked)).toBeLessThanOrEqual(1);
});

test("an item opened from a scrolled list keeps the view where it is", async ({
  page,
}) => {
  await openHome(page);
  await makeRoom(page);
  await walkTo(page, "nav.grammar.link");
  await page.evaluate(() => window.scrollTo(0, window.innerHeight));
  await page.waitForTimeout(2_500);

  const item = `/ngu-phap/${N4_FIXTURE.grammarId}`;
  // Waits for the link like click(), but does not scroll the list to it.
  const open = () =>
    page.locator(`main a[href="${item}"]`).first().dispatchEvent("click");
  const walk = film(page, 5_000);
  await open();
  await page.waitForTimeout(1_500);
  expect(new URL(page.url()).pathname).toBe(item);
  // Back to the list, and into an item again before a walk could end.
  await page.goBack();
  await page.waitForTimeout(250);
  await open();
  const seen = await walk;
  expect(new URL(page.url()).pathname).toBe(item);
  for (const { z, passing } of seen) {
    expect(z).toBeCloseTo(-23.6);
    expect(passing).toBe(3);
  }
});

test("a scrolled page falls asleep on its exact foliage at night", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openHome(page);
  await makeRoom(page);
  await walkTo(page, "nav.grammar.link");
  // Without petals and wind nothing else asks for another frame.
  await page.evaluate(() => {
    document.documentElement.dataset.toriiPetalsPause = "true";
  });
  const triangles = () =>
    page.evaluate(() => (window as SceneWindow).__toriiTelemetry?.triangles);
  await page.evaluate(() => window.scrollTo(0, 0.95 * window.innerHeight));
  await page.waitForTimeout(4_500);
  const asleep = await draws(page);
  const count = await triangles();
  await page.waitForTimeout(500);
  expect(await draws(page)).toBe(asleep);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("torii:inspect", { detail: null })),
  );
  await expect.poll(() => draws(page)).toBeGreaterThan(asleep);
  expect(await triangles()).toBe(count);
});

test("slow scrolling lowers the automatic quality, a slow rest does not", async ({
  page,
}) => {
  // Computers with little memory start one level lower.
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "deviceMemory", { value: 8 }),
  );
  await openHome(page, "auto");
  await makeRoom(page);
  const tier = () =>
    page.locator('[data-ocid="torii.stage"]').getAttribute("data-quality-tier");
  await page.waitForTimeout(2_000);
  expect(await tier()).toBe("high");
  // Each rendered frame takes 30 ms longer: a slow scroll, but a normal rest.
  await page.evaluate(() => {
    const { prototype } = WebGL2RenderingContext;
    const { drawElements } = prototype;
    let fresh = true;
    const tick = () => {
      fresh = true;
      requestAnimationFrame(tick);
    };
    tick();
    const frames: number[] = [];
    (window as SceneWindow).__frames = frames;
    prototype.drawElements = function (...args) {
      if (fresh) {
        frames.push(performance.now());
        for (const end = performance.now() + 30; performance.now() < end; );
      }
      fresh = false;
      return drawElements.apply(this, args);
    };
  });
  await page.waitForTimeout(7_000);
  // The scene judges windows of 250 ms, and a rest below 15 fps counts as slow.
  const slowest = await page.evaluate(() => {
    const frames = (window as SceneWindow).__frames ?? [];
    const windows = frames.flatMap((from, i) => {
      const n = frames.slice(i).findIndex((t) => t - from >= 250);
      return n > 0 ? [(n * 1000) / (frames[i + n] - from)] : [];
    });
    return Math.min(...windows);
  });
  test.skip(slowest < 15, `Rested at ${slowest} fps, which is slow by itself`);
  expect(await tier()).toBe("high");
  await page.evaluate(() => {
    let down = false;
    setInterval(() => {
      down = !down;
      window.scrollTo(0, down ? window.innerHeight : 0);
    }, 400);
  });
  await expect.poll(tier, { timeout: 15_000 }).toBe("balanced");
});

test("home wakes for the mouse only when the view has to lean", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openHome(page);
  await page.evaluate(() => {
    document.documentElement.dataset.toriiPetalsPause = "true";
  });
  await page.mouse.move(40, 300);
  await page.waitForTimeout(3_000);
  const asleep = await draws(page);
  await page.mouse.move(40, 500, { steps: 5 });
  await page.waitForTimeout(500);
  expect(await draws(page)).toBe(asleep);
  await page.mouse.move(900, 500);
  await expect.poll(() => draws(page)).toBeGreaterThan(asleep);
});

test("list pages walk up a little and sleep again, study pages stay still", async ({
  page,
}) => {
  await openHome(page);
  const cameraZ = () =>
    page.evaluate(() => (window as SceneWindow).__toriiTelemetry?.cameraZ ?? 0);
  await makeRoom(page);
  const scrollTo = (screens: number) =>
    page.evaluate((n) => window.scrollTo(0, n * window.innerHeight), screens);

  await walkTo(page, "nav.grammar.link");
  const stop = await cameraZ();
  await scrollTo(1);
  await expect.poll(cameraZ).toBeCloseTo(stop - 2);
  await page.waitForTimeout(3_000);
  const asleep = await draws(page);
  await scrollTo(2);
  await page.waitForTimeout(1_000);
  expect(await draws(page)).toBe(asleep);

  await walkTo(page, "nav.vocabulary.link");
  await page.waitForTimeout(3_000);
  const still = await draws(page);
  await scrollTo(1);
  await page.waitForTimeout(1_000);
  expect(await draws(page)).toBe(still);
});
