import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { isPersonalStudy } from "./packProfile";

interface ToriiTelemetry {
  activeTier: string;
  gateIndex: number;
  targetGateIndex: number;
  passingGateIndex: number;
  travelPhase: "idle" | "traveling" | "arriving";
  journeyId: number;
  crossedGates: number[];
  cameraZ: number;
  atmosphereBlend: number;
  petalsPaused: boolean;
  drawCalls: number;
  triangles: number;
  lastFrameMs: number;
  avgFps: number;
  p95FrameMs: number;
  maxFrameMs: number;
  clickToFirstFrameMs: number;
  webglBootMs: number;
  firstAssetReadyMs: number;
  renderedFramesWhenIdle: number;
}

type ToriiWindow = Window & {
  __toriiTelemetry?: ToriiTelemetry;
  __toriiCanvasRef?: HTMLCanvasElement | null;
};

test.use({
  launchOptions: {
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  },
  reducedMotion: "no-preference",
});
test.describe.configure({ mode: "default", timeout: 120_000 });

const fallbackLayer = (page: Page) =>
  page.locator('[data-ocid="torii.fallback"]').locator("xpath=..");

async function readTelemetry(page: Page): Promise<ToriiTelemetry | undefined> {
  return page.evaluate(() => (window as ToriiWindow).__toriiTelemetry);
}

async function isSameCanvas(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const win = window as ToriiWindow;
    const current = document.querySelector("canvas");
    return current !== null && current === win.__toriiCanvasRef;
  });
}

async function waitForToriiReady(page: Page): Promise<void> {
  await expect(fallbackLayer(page)).toHaveCSS("opacity", "0", {
    timeout: 25_000,
  });
  await expect(page.locator("canvas")).toHaveCount(1);
  await expect
    .poll(async () => (await readTelemetry(page)) !== undefined, {
      timeout: 25_000,
    })
    .toBe(true);
}

async function waitForCameraSettled(
  page: Page,
  options?: { fromZ?: number; timeoutMs?: number },
): Promise<ToriiTelemetry> {
  const timeoutMs = options?.timeoutMs ?? 45_000;
  const deadline = Date.now() + timeoutMs;
  if (options?.fromZ !== undefined) {
    const startZ = options.fromZ;
    await expect
      .poll(
        async () => {
          const z = (await readTelemetry(page))?.cameraZ;
          return typeof z === "number" && Math.abs(z - startZ) > 0.05;
        },
        { timeout: Math.max(1_000, deadline - Date.now()) },
      )
      .toBe(true);
  }
  let prev = (await readTelemetry(page))?.cameraZ;
  let stableCount = 0;
  while (Date.now() < deadline) {
    await page.waitForTimeout(200);
    const snap = await readTelemetry(page);
    const curr = snap?.cameraZ;
    if (
      snap &&
      snap.travelPhase === "idle" &&
      typeof prev === "number" &&
      typeof curr === "number" &&
      Math.abs(curr - prev) < 0.002
    ) {
      stableCount += 1;
      if (stableCount >= 2) {
        return snap;
      }
    } else {
      stableCount = 0;
    }
    prev = curr;
  }
  const lastSnap = await readTelemetry(page);
  const canvasCount = await page.locator("canvas").count();
  throw new Error(
    `Torii camera did not settle within ${timeoutMs}ms (activeTier=${String(lastSnap?.activeTier)}, travelPhase=${String(lastSnap?.travelPhase)}, cameraZ=${String(lastSnap?.cameraZ ?? prev)}, targetGateIndex=${String(lastSnap?.targetGateIndex)}, crossedGates=${JSON.stringify(lastSnap?.crossedGates ?? [])}, avgFps=${String(lastSnap?.avgFps)}, triangles=${String(lastSnap?.triangles)}, canvasCount=${canvasCount})`,
  );
}

async function assertNoDesktopBlurOnMobile(page: Page): Promise<void> {
  const blurredElements = await page.evaluate(() => {
    const offending: string[] = [];
    for (const el of Array.from(document.querySelectorAll("*"))) {
      const backdropFilter = getComputedStyle(el).backdropFilter;
      if (backdropFilter !== "none") {
        offending.push(
          `${el.tagName.toLowerCase()}: backdropFilter=${backdropFilter}`,
        );
      }
    }
    return offending;
  });
  expect(blurredElements).toEqual([]);
}

test("first visit idle 10s then click Cài đặt walks continuously through all 10 gates (入口..設) and opens settings once", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await waitForToriiReady(page);

  const stage = page.locator('[data-ocid="torii.stage"]');
  await expect(stage).toHaveAttribute("data-gate-index", "0");
  const initialSnap = await waitForCameraSettled(page);
  expect(initialSnap.cameraZ).toBeCloseTo(8.4, 1);

  // Verify all 10 gates on the Sakura Kairō left rail match the specification table.
  const rail = page.locator('[data-ocid="corridor.rail"]');
  await expect(rail).toBeVisible();
  const expectedRail = [
    ["入口", "Trang chủ"],
    ["語", "Từ vựng"],
    ["漢", "Kanji"],
    ["文", "Ngữ pháp"],
    ["読", "Đọc hiểu"],
    ["自", "Tự đọc"],
    ["試", "Luyện đề"],
    ["帳", "Sổ tay"],
    ["進", "Tiến độ"],
    ["設", "Cài đặt"],
  ] as const;
  for (let i = 0; i < expectedRail.length; i += 1) {
    const item = rail.locator(`[data-ocid="corridor.rail.gate.${i}"]`);
    await expect(item).toContainText(expectedRail[i][0]);
    await expect(item).toContainText(expectedRail[i][1]);
  }

  // Wait 10 seconds idle on Home and confirm demand loop stays quiet without downgrading 3D.
  await page.waitForTimeout(10_000);
  await expect(page.locator("canvas")).toHaveCount(1);
  const idleSnap = await readTelemetry(page);
  expect(idleSnap?.renderedFramesWhenIdle).toBe(0);

  // After verifying first-visit default "auto" stays quiet during 10s idle without downgrading,
  // pin "high" for the 90m CPU SwiftShader walk so software rasterization (~0.8 FPS) does not
  // exhaust autoStep into 2D eco (allowWebGL: false) mid-walk before Gate 10.
  await page.evaluate(() => {
    window.localStorage.setItem("jlpt:corridorQuality", "high");
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "jlpt:corridorQuality",
        newValue: "high",
      }),
    );
  });

  // Record intermediate camera Z positions, HUD premature-flip checks, and history length across 1 -> 10.
  const historyBefore = await page.evaluate(() => window.history.length);
  await page.evaluate(() => {
    const win = window as ToriiWindow & {
      __walkSamples?: number[];
      __prematureEndBeforeGate10?: boolean;
      __walkStop?: () => {
        samples: number[];
        prematureEndBeforeGate10: boolean;
      };
    };
    const samples: number[] = [];
    let prematureEndBeforeGate10 = false;
    let running = true;
    const tick = () => {
      const z = win.__toriiTelemetry?.cameraZ;
      if (typeof z === "number") {
        samples.push(z);
        if (z > -89.95) {
          const badge = document.querySelector<HTMLElement>(
            '[data-ocid="corridor.destination_badge"]',
          );
          if (
            badge?.dataset.aheadGateIndex === "none" ||
            badge?.textContent?.includes("Cuối hành lang")
          ) {
            prematureEndBeforeGate10 = true;
          }
        }
      }
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    win.__walkSamples = samples;
    win.__prematureEndBeforeGate10 = false;
    win.__walkStop = () => {
      running = false;
      return { samples, prematureEndBeforeGate10 };
    };
  });

  await rail.locator('[data-ocid="corridor.rail.gate.9"]').click();
  await expect(page).toHaveURL(/\/tai-khoan$/);
  await expect(stage).toHaveAttribute("data-gate-index", "9");

  const finalSnap = await waitForCameraSettled(page, {
    fromZ: initialSnap.cameraZ,
    timeoutMs: 120_000,
  });

  const walkResult = await page.evaluate(
    () =>
      (
        window as ToriiWindow & {
          __walkStop?: () => {
            samples: number[];
            prematureEndBeforeGate10: boolean;
          };
        }
      ).__walkStop?.() ?? { samples: [], prematureEndBeforeGate10: false },
  );
  const walkSamples = walkResult.samples;

  expect(finalSnap.cameraZ).toBeCloseTo(-81.6, 1);
  expect(finalSnap.crossedGates).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  expect(walkResult.prematureEndBeforeGate10).toBe(false);
  expect(walkSamples.length).toBeGreaterThan(25);
  // Confirm intermediate samples actually existed inside the middle corridor (not a teleport).
  expect(walkSamples.some((z) => z < -15 && z > -45)).toBe(true);
  expect(walkSamples.some((z) => z < -45 && z > -80)).toBe(true);

  // Only destination history entry was pushed; Settings content is visible and opaque at rest.
  const historyAfter = await page.evaluate(() => window.history.length);
  expect(historyAfter - historyBefore).toBeLessThanOrEqual(1);
  await expect(page.locator("#account-motion-title")).toBeVisible();
  await expect(page.locator("main")).toHaveAttribute(
    "data-corridor-travel",
    "idle",
  );
  await expect(page.locator("canvas")).toHaveCount(1);
});

test("walkthrough: Home -> Vocab (3 stable flashcard flips) -> continuous walk Gate 2 to Gate 7 night Exam -> Home", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  // Pin high quality for this 3-leg (140m) CPU SwiftShader walkthrough so
  // software rasterization (~0.8 FPS) does not exhaust autoStep into eco/static2d on leg 3.
  await page.addInitScript(() => {
    window.localStorage.setItem("jlpt:corridorQuality", "high");
  });
  await page.goto("/");
  await waitForToriiReady(page);

  const storedCanvas = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    (window as ToriiWindow).__toriiCanvasRef = canvas;
    return canvas !== null;
  });
  expect(storedCanvas).toBe(true);

  const stage = page.locator('[data-ocid="torii.stage"]');
  await expect(stage).toHaveAttribute("data-gate-index", "0");
  await expect(stage).toHaveAttribute("data-scene-atmosphere", "morning");
  const homeSnap = await waitForCameraSettled(page);
  expect(homeSnap.cameraZ).toBeCloseTo(8.4, 1);

  await page.locator('[data-ocid="home.hero.primary_button"]').click();
  await expect(page).toHaveURL(/\/tu-vung$/);
  await expect(stage).toHaveAttribute("data-gate-index", "1");
  expect(await isSameCanvas(page)).toBe(true);
  const vocabSnap = await waitForCameraSettled(page, {
    fromZ: homeSnap.cameraZ,
  });
  expect(vocabSnap.cameraZ).toBeCloseTo(-1.6, 1);
  expect(vocabSnap.crossedGates).toEqual([0]);

  // Flip 3 flashcards consecutively and verify camera, header, and card geometry stay rock-solid.
  const card = page.locator('[data-ocid="flashcard.card"]');
  await expect(card).toBeVisible();
  const mainStage = page.locator("main.corridor-content-stage");
  await expect(mainStage).toHaveAttribute("data-corridor-travel", "idle");
  await expect(mainStage).toHaveCSS("transform", "none");
  await expect(mainStage).toHaveCSS("opacity", "1");
  const pageTransition = mainStage
    .locator("[data-transition-direction]")
    .first();
  await expect(pageTransition).toHaveCSS("transform", "none");
  await expect(pageTransition).toHaveCSS("opacity", "1");
  const readDocBox = async () =>
    card.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        x: r.left + window.scrollX,
        y: r.top + window.scrollY,
        width: r.width,
      };
    });
  const header = page.locator("header").first();
  const beforeHeaderBox = await header.boundingBox();
  const beforeCardBox = await readDocBox();
  expect(beforeHeaderBox).not.toBeNull();
  const beforeFlipZ = vocabSnap.cameraZ;

  for (let flip = 0; flip < 3; flip += 1) {
    await card.click();
    await expect(
      page.locator('[data-ocid="vocabulary.fsrs.bar"]'),
    ).toBeVisible();
    const flippedBox = await readDocBox();
    expect(Math.abs(flippedBox.x - beforeCardBox.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(flippedBox.y - beforeCardBox.y)).toBeLessThanOrEqual(2);
    expect(
      Math.abs(flippedBox.width - beforeCardBox.width),
    ).toBeLessThanOrEqual(2);
    if (flip === 0) {
      await page.locator('[data-ocid="vocabulary.fsrs.rate_3"]').click();
    }
    await card.click();
    await expect(
      page.locator('[data-ocid="vocabulary.fsrs.bar"]'),
    ).toBeHidden();
  }

  const afterFlipsZ = (await readTelemetry(page))?.cameraZ ?? Number.NaN;
  expect(Math.abs(afterFlipsZ - beforeFlipZ)).toBeLessThan(0.001);

  const afterHeaderBox = await header.boundingBox();
  expect(afterHeaderBox).not.toBeNull();
  expect(Math.abs(afterHeaderBox!.x - beforeHeaderBox!.x)).toBeLessThanOrEqual(
    1,
  );
  expect(Math.abs(afterHeaderBox!.y - beforeHeaderBox!.y)).toBeLessThanOrEqual(
    1,
  );
  const cardTransform = await card.evaluate(
    (el) => getComputedStyle(el).transform,
  );
  expect(cardTransform).not.toContain("matrix3d");

  // Walk continuously from Gate 2 (/tu-vung) -> Gate 7 (/luyen-de): crosses 漢 -> 文 -> 読 -> 自 -> 試 without fade teleport.
  // Also assert Gate 1 is NEVER marked passed and HUD never claims Gate 8 before crossing Gate 7 (-60).
  await page.evaluate(() => {
    const win = window as ToriiWindow & {
      __g2to7Stop?: () => {
        gate1FalselyPassed: boolean;
        prematureGate8Ahead: boolean;
      };
    };
    let gate1FalselyPassed = false;
    let prematureGate8Ahead = false;
    let running = true;
    const tick = () => {
      const gate1 = document.querySelector<HTMLElement>(
        '[data-ocid="corridor.rail.gate.0"]',
      );
      if (gate1?.dataset.passed === "true") {
        gate1FalselyPassed = true;
      }
      const z = win.__toriiTelemetry?.cameraZ;
      if (typeof z === "number" && z > -59.95) {
        const badge = document.querySelector<HTMLElement>(
          '[data-ocid="corridor.destination_badge"]',
        );
        if (badge?.dataset.aheadGateIndex === "7") {
          prematureGate8Ahead = true;
        }
      }
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    win.__g2to7Stop = () => {
      running = false;
      return { gate1FalselyPassed, prematureGate8Ahead };
    };
  });

  await page.locator('[data-ocid="nav.exam.link"]').click();
  await expect(stage).toHaveAttribute("data-gate-index", "6");
  await expect(stage).toHaveAttribute("data-scene-atmosphere", "night");
  expect(await isSameCanvas(page)).toBe(true);

  const examSnap = await waitForCameraSettled(page, {
    fromZ: afterFlipsZ,
    timeoutMs: 90_000,
  });
  const g2to7Audit = await page.evaluate(
    () =>
      (
        window as ToriiWindow & {
          __g2to7Stop?: () => {
            gate1FalselyPassed: boolean;
            prematureGate8Ahead: boolean;
          };
        }
      ).__g2to7Stop?.() ?? {
        gate1FalselyPassed: false,
        prematureGate8Ahead: false,
      },
  );
  expect(examSnap.cameraZ).toBeCloseTo(-51.6, 1);
  expect(examSnap.crossedGates).toEqual([1, 2, 3, 4, 5]);
  expect(g2to7Audit.gate1FalselyPassed).toBe(false);
  expect(g2to7Audit.prematureGate8Ahead).toBe(false);
  await expect
    .poll(async () => (await readTelemetry(page))?.atmosphereBlend ?? 0, {
      timeout: 15_000,
    })
    .toBeGreaterThan(0.9);
  const fadeOpacity = await page.evaluate(() => {
    const el = document.querySelector('[data-ocid="torii.transition_fade"]');
    return el ? Number.parseFloat(getComputedStyle(el).opacity) : 0;
  });
  expect(fadeOpacity).toBeLessThanOrEqual(0.01);

  if (isPersonalStudy) {
    const examLink = page.locator('a[href="/luyen-de/n4-2023-07"]');
    await expect(examLink).toBeVisible();
    await examLink.click();
    await expect(page).toHaveURL(/\/luyen-de\/n4-2023-07$/);

    await page
      .locator('[data-ocid="exam_runner.start_section_button"]')
      .click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-exam-timed-lock",
      "true",
    );
    await expect
      .poll(async () => (await readTelemetry(page))?.petalsPaused, {
        timeout: 5_000,
      })
      .toBe(true);

    const lockedSnap = await waitForCameraSettled(page);
    await page.waitForTimeout(500);
    const lockedTelemetry = await readTelemetry(page);
    expect(
      Math.abs((lockedTelemetry?.cameraZ ?? Number.NaN) - lockedSnap.cameraZ),
    ).toBeLessThan(0.001);
    expect(lockedTelemetry?.renderedFramesWhenIdle).toBe(0);
  }

  // Return backward to Home (Gate 1) smoothly.
  const beforeBackHomeZ = (await readTelemetry(page))?.cameraZ ?? Number.NaN;
  await page.locator('[data-ocid="nav.home.link"]').click();
  await expect(stage).toHaveAttribute("data-gate-index", "0");
  await expect(stage).toHaveAttribute("data-scene-atmosphere", "morning");
  const backHomeSnap = await waitForCameraSettled(page, {
    fromZ: beforeBackHomeZ,
    timeoutMs: 90_000,
  });
  expect(backHomeSnap.cameraZ).toBeCloseTo(8.4, 1);
  expect(backHomeSnap.crossedGates).toEqual([5, 4, 3, 2, 1, 0]);
  expect(await isSameCanvas(page)).toBe(true);
});

test("reverse walk from Tiến độ (Gate 9) to Kanji (Gate 3) crosses intermediate gates in reverse order", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    window.localStorage.setItem("jlpt:corridorQuality", "high");
  });
  await page.goto("/tien-do");
  await waitForToriiReady(page);

  // Direct URL open places camera immediately at Gate 9 stop (-71.6m) without walking.
  const startSnap = await waitForCameraSettled(page);
  expect(startSnap.cameraZ).toBeCloseTo(-71.6, 1);
  expect(startSnap.crossedGates).toEqual([]);

  await page.locator('[data-ocid="corridor.rail.gate.2"]').click();
  await expect(page).toHaveURL(/\/kanji$/);

  const settled = await waitForCameraSettled(page, {
    fromZ: startSnap.cameraZ,
    timeoutMs: 90_000,
  });
  expect(settled.cameraZ).toBeCloseTo(-11.6, 1);
  expect(settled.crossedGates).toEqual([7, 6, 5, 4, 3, 2]);
});

test("reverse walk Gate 7 -> Gate 2, URL reload, and Back/Forward keep direction-aware passing gate and bounded rail passed state", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    window.localStorage.setItem("jlpt:corridorQuality", "high");
  });
  await page.goto("/luyen-de");
  await waitForToriiReady(page);
  const loadedSnap = await waitForCameraSettled(page);
  expect(loadedSnap.cameraZ).toBeCloseTo(-51.6, 1);

  // Full URL reload keeps camera pinned at Gate 7 (-51.6m).
  await page.reload();
  await waitForToriiReady(page);
  const reloadedSnap = await waitForCameraSettled(page);
  expect(reloadedSnap.cameraZ).toBeCloseTo(-51.6, 1);
  await expect(page.locator('[data-ocid="torii.stage"]')).toHaveAttribute(
    "data-gate-index",
    "6",
  );

  // Sample passingGateIndex & Gates 8..10 data-passed across reverse Gate 7 -> Gate 2.
  await page.evaluate(() => {
    const win = window as ToriiWindow & {
      __revAuditStop?: () => {
        earlyJumpBetween7And6: boolean;
        gates8to10FalselyPassed: boolean;
      };
    };
    let earlyJumpBetween7And6 = false;
    let gates8to10FalselyPassed = false;
    let running = true;
    const tick = () => {
      const tel = win.__toriiTelemetry;
      if (tel && tel.travelPhase !== "idle") {
        if (
          tel.cameraZ > -50.0 &&
          tel.cameraZ < -40.2 &&
          tel.passingGateIndex !== 5
        ) {
          earlyJumpBetween7And6 = true;
        }
        for (const idx of [7, 8, 9]) {
          const el = document.querySelector<HTMLElement>(
            `[data-ocid="corridor.rail.gate.${idx}"]`,
          );
          if (el?.dataset.passed === "true") {
            gates8to10FalselyPassed = true;
          }
        }
      }
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    win.__revAuditStop = () => {
      running = false;
      return { earlyJumpBetween7And6, gates8to10FalselyPassed };
    };
  });

  await page.locator('[data-ocid="corridor.rail.gate.1"]').click();
  await expect(page).toHaveURL(/\/tu-vung$/);
  const vocabSnap = await waitForCameraSettled(page, {
    fromZ: reloadedSnap.cameraZ,
    timeoutMs: 90_000,
  });
  const revAudit = await page.evaluate(
    () =>
      (
        window as ToriiWindow & {
          __revAuditStop?: () => {
            earlyJumpBetween7And6: boolean;
            gates8to10FalselyPassed: boolean;
          };
        }
      ).__revAuditStop?.() ?? {
        earlyJumpBetween7And6: false,
        gates8to10FalselyPassed: false,
      },
  );
  expect(vocabSnap.cameraZ).toBeCloseTo(-1.6, 1);
  expect(vocabSnap.crossedGates).toEqual([5, 4, 3, 2, 1]);
  expect(revAudit.earlyJumpBetween7And6).toBe(false);
  expect(revAudit.gates8to10FalselyPassed).toBe(false);

  // Browser Back returns smoothly to Gate 7 (-51.6m), Forward returns to Gate 2 (-1.6m).
  await page.goBack();
  await expect(page).toHaveURL(/\/luyen-de$/);
  const backSnap = await waitForCameraSettled(page, {
    fromZ: vocabSnap.cameraZ,
    timeoutMs: 90_000,
  });
  expect(backSnap.cameraZ).toBeCloseTo(-51.6, 1);
  expect(backSnap.crossedGates).toEqual([1, 2, 3, 4, 5]);

  await page.goForward();
  await expect(page).toHaveURL(/\/tu-vung$/);
  const fwdSnap = await waitForCameraSettled(page, {
    fromZ: backSnap.cameraZ,
    timeoutMs: 90_000,
  });
  expect(fwdSnap.cameraZ).toBeCloseTo(-1.6, 1);
  expect(fwdSnap.crossedGates).toEqual([5, 4, 3, 2, 1]);
});

test("mid-flight retarget (Gate 2 -> Gate 8, interrupted to Gate 4) redirects smoothly from current position", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    window.localStorage.setItem("jlpt:corridorQuality", "high");
  });
  await page.goto("/tu-vung");
  await waitForToriiReady(page);
  const startSnap = await waitForCameraSettled(page);
  expect(startSnap.cameraZ).toBeCloseTo(-1.6, 1);

  const interruptionPromise = page.evaluate(
    (threshold) =>
      new Promise<{
        dispatchZ: number;
        postClickSamples: number[];
        transitionDirection: string | null;
      }>((resolve, reject) => {
        const grammarLink = document.querySelector<HTMLElement>(
          '[data-ocid="corridor.rail.gate.3"]',
        );
        if (!grammarLink) {
          reject(new Error('Missing [data-ocid="corridor.rail.gate.3"]'));
          return;
        }
        const waitStartedAt = performance.now();
        const waitForGlide = () => {
          const z = (window as ToriiWindow).__toriiTelemetry?.cameraZ;
          if (typeof z === "number" && z < threshold) {
            const dispatchZ = z;
            grammarLink.click();
            const postClickSamples: number[] = [];
            let transitionDirection: string | null = null;
            const sampleStartedAt = performance.now();
            const sampleTick = () => {
              const curr = (window as ToriiWindow).__toriiTelemetry?.cameraZ;
              if (typeof curr === "number") {
                postClickSamples.push(curr);
              }
              if (transitionDirection === null) {
                const pt = document.querySelector<HTMLElement>(
                  "[data-transition-direction]",
                );
                if (
                  pt?.dataset.routeKey?.startsWith("/ngu-phap") &&
                  pt.dataset.transitionDirection
                ) {
                  transitionDirection = pt.dataset.transitionDirection;
                }
              }
              if (performance.now() - sampleStartedAt < 600) {
                requestAnimationFrame(sampleTick);
              } else {
                resolve({ dispatchZ, postClickSamples, transitionDirection });
              }
            };
            requestAnimationFrame(sampleTick);
            return;
          }
          if (performance.now() - waitStartedAt > 30_000) {
            reject(
              new Error(
                `Camera did not pass threshold ${threshold} within 30000ms (lastZ=${String(z)})`,
              ),
            );
            return;
          }
          requestAnimationFrame(waitForGlide);
        };
        requestAnimationFrame(waitForGlide);
      }),
    -12.0,
  );

  // Start walking Gate 2 -> Gate 8 (/so-tay), then interrupt to Gate 4 (/ngu-phap, stop -21.6).
  await page.locator('[data-ocid="corridor.rail.gate.7"]').click();
  const { dispatchZ, postClickSamples, transitionDirection } =
    await interruptionPromise;
  expect(dispatchZ).toBeLessThan(-11.5);
  expect(dispatchZ).toBeGreaterThan(-21.0);
  expect(postClickSamples.length).toBeGreaterThan(0);
  expect(transitionDirection).toBe("forward");
  // Must NOT snap back toward Gate 2 (-1.6m).
  for (const sample of postClickSamples) {
    expect(sample).toBeLessThanOrEqual(dispatchZ + 0.15);
  }

  const stage = page.locator('[data-ocid="torii.stage"]');
  await expect(page).toHaveURL(/\/ngu-phap$/);
  await expect(stage).toHaveAttribute("data-gate-index", "3");
  await expect(
    page.locator('[data-ocid="corridor.rail.gate.3"]'),
  ).toHaveAttribute("aria-current", "page");

  const settled = await waitForCameraSettled(page, {
    fromZ: dispatchZ,
    timeoutMs: 60_000,
  });
  expect(settled.cameraZ).toBeCloseTo(-21.6, 1);
  expect(settled.crossedGates).toEqual([2]);
  await expect(page.locator("h1").first()).toBeVisible();
});

test("mobile 360x800 framing has zero horizontal overflow, no backdrop blur, and stays under draw-call ceiling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  await waitForToriiReady(page);

  const homeScrollWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  expect(homeScrollWidth).toBeLessThanOrEqual(360);

  await assertNoDesktopBlurOnMobile(page);

  const portalButton = page.locator('[data-ocid="home.gate1.portal_button"]');
  const heading = page.locator("h1").first();
  await expect(portalButton).toBeVisible();
  await expect(heading).toBeVisible();
  const portalBox = await portalButton.boundingBox();
  const headingBox = await heading.boundingBox();
  expect(portalBox).not.toBeNull();
  expect(headingBox).not.toBeNull();
  expect(portalBox!.y).toBeLessThan(headingBox!.y);

  const telemetry = await readTelemetry(page);
  expect(telemetry?.drawCalls).toBeLessThanOrEqual(16);

  await page.goto("/tu-vung");
  await waitForToriiReady(page);
  const card = page.locator('[data-ocid="flashcard.card"]');
  await expect(card).toBeVisible();

  const vocabTelemetry = await readTelemetry(page);
  expect(vocabTelemetry?.drawCalls).toBeLessThanOrEqual(16);

  const vocabScrollWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  expect(vocabScrollWidth).toBeLessThanOrEqual(360);

  const cardBox = await card.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(360);

  await assertNoDesktopBlurOnMobile(page);

  // Verify mobile "exam" bottom popover follows canonical corridor order 5 -> 6 -> 7.
  await page.locator('[data-ocid="nav.tab.exam.button"]').click();
  const examPopover = page.locator('[data-ocid="nav.tab.exam.popover"]');
  await expect(examPopover).toBeVisible();
  const examPopoverHrefs = await examPopover
    .locator("a[href]")
    .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
  expect(examPopoverHrefs).toEqual(["/doc-hieu", "/tu-doc", "/luyen-de"]);
  await page.keyboard.press("Escape");
});

test("N3 and N4 share identical canonical 10-gate corridor order", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await waitForToriiReady(page);

  const readRailHrefs = () =>
    page
      .locator('[data-ocid="corridor.rail"] a[href]')
      .evaluateAll((links) => links.map((a) => a.getAttribute("href")));

  const expectedOrder = [
    "/",
    "/tu-vung",
    "/kanji",
    "/ngu-phap",
    "/doc-hieu",
    "/tu-doc",
    "/luyen-de",
    "/so-tay",
    "/tien-do",
    "/tai-khoan",
  ];
  expect(await readRailHrefs()).toEqual(expectedOrder);

  const n3Button = page.locator('[data-ocid="level.switcher.n3"]');
  if (await n3Button.isEnabled()) {
    await n3Button.click();
    await expect(n3Button).toHaveAttribute("aria-pressed", "true");
    expect(await readRailHrefs()).toEqual(expectedOrder);
    const n4Button = page.locator('[data-ocid="level.switcher.n4"]');
    await n4Button.click();
    await expect(n4Button).toHaveAttribute("aria-pressed", "true");
    expect(await readRailHrefs()).toEqual(expectedOrder);
  }
});

test("SceneModeNotice supports temporary dismiss, permanent versioned dismiss, and 2D eco/static2d responsive backgrounds", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  const notice = page.locator('[data-ocid="scene_mode.notice"]');
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-notice-id", "scene-mode-v0.6.0");
  await expect(
    notice.locator('[data-ocid="scene_mode.notice.mode_auto"]'),
  ).toHaveAttribute("aria-pressed", "true");

  // Switch to Tiết kiệm pin (eco) -> turns off WebGL canvas and renders landscape 2D WebP.
  await notice.locator('[data-ocid="scene_mode.notice.mode_eco"]').click();
  await expect(page.locator("canvas")).toHaveCount(0);
  const fallback = page.locator('[data-ocid="torii.fallback"]');
  await expect(fallback).toBeVisible();
  await expect(fallback).toHaveAttribute("data-backdrop-mode", "eco");
  await expect
    .poll(async () =>
      fallback
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.currentSrc),
    )
    .toContain("/assets/backgrounds/torii-corridor-landscape.webp");

  // Switch viewport to portrait (360x800) -> <picture> switches to portrait WebP.
  await page.setViewportSize({ width: 360, height: 800 });
  await expect
    .poll(async () =>
      fallback
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.currentSrc),
    )
    .toContain("/assets/backgrounds/torii-corridor-portrait.webp");

  // Switch to Tĩnh 2D (static2d) -> still uses 2D WebP with zero canvas.
  await notice.locator('[data-ocid="scene_mode.notice.mode_static2d"]').click();
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(fallback).toHaveAttribute("data-backdrop-mode", "static2d");

  // Temporary dismiss ("Để sau") hides for this visit only -> reappears on reload.
  await notice.locator('[data-ocid="scene_mode.notice.later_button"]').click();
  await expect(notice).toBeHidden();
  await page.reload();
  await expect(notice).toBeVisible();

  // Permanent dismiss ("Không hiện lại thông báo này") persists across reload.
  await notice
    .locator('[data-ocid="scene_mode.notice.dismiss_forever_button"]')
    .click();
  await expect(notice).toBeHidden();
  await page.reload();
  await expect(notice).toBeHidden();

  const storedIds = await page.evaluate(() =>
    JSON.parse(window.localStorage.getItem("jlpt:dismissedNotices") ?? "[]"),
  );
  expect(storedIds).toContain("scene-mode-v0.6.0");
});

test("release Content-Security-Policy header runs WebGL2 Torii corridor with zero violations", async ({
  page,
  baseURL,
}) => {
  const headersPath = fileURLToPath(
    new URL("../../frontend/public/_headers", import.meta.url),
  );
  const headersContent = readFileSync(headersPath, "utf8");
  const cspMatch = headersContent.match(
    /^\s*Content-Security-Policy:\s*(.+)$/m,
  );
  expect(cspMatch).not.toBeNull();
  const releaseCsp = cspMatch![1].trim();
  expect(releaseCsp).toContain("script-src 'self'");
  expect(releaseCsp).not.toContain("'wasm-unsafe-eval'");

  const targetUrl = new URL("/", baseURL ?? "http://127.0.0.1:4174").href;
  await page.route(targetUrl, async (route) => {
    if (route.request().resourceType() !== "document") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        "content-security-policy": releaseCsp,
      },
    });
  });

  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const win = window as ToriiWindow & { __cspViolations?: string[] };
    win.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      win.__cspViolations?.push(
        `${event.violatedDirective}: ${event.blockedURI || "inline"}`,
      );
    });
  });

  const response = await page.goto("/");
  expect(response).not.toBeNull();
  expect(response!.headers()["content-security-policy"]).toBe(releaseCsp);

  await waitForToriiReady(page);

  const cspViolations = await page.evaluate(
    () =>
      (window as ToriiWindow & { __cspViolations?: string[] })
        .__cspViolations ?? [],
  );
  expect(cspViolations).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("shows the page before it starts building the 3D scene", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as Window & { __order?: string[] }).__order = seen;
    new MutationObserver(() => {
      for (const id of ["torii.canvas", "home.page"])
        if (
          !seen.includes(id) &&
          document.querySelector(`[data-ocid="${id}"]`) !== null
        )
          seen.push(id);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/");
  await waitForToriiReady(page);
  expect(
    await page.evaluate(
      () => (window as Window & { __order?: string[] }).__order,
    ),
  ).toEqual(["home.page", "torii.canvas"]);
});

test("the frame a study page rests on is complete", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("jlpt:corridorQuality", "high");
    const win = window as Window & { __draws?: number };
    win.__draws = 0;
    const { prototype } = WebGL2RenderingContext;
    const { drawElements } = prototype;
    prototype.drawElements = function (...args) {
      win.__draws = (win.__draws ?? 0) + 1;
      return drawElements.apply(this, args);
    };
  });
  const draws = () =>
    page.evaluate(() => (window as Window & { __draws?: number }).__draws ?? 0);
  await page.goto("/");
  await waitForToriiReady(page);
  await page.evaluate(() => {
    const garden = (
      window as Window & {
        __toriiSpringGarden?: { set(patch: Record<string, number>): void };
      }
    ).__toriiSpringGarden;
    garden?.set({ windTimeOverride: 3, petalDensity: 0 });
  });
  const start = (await readTelemetry(page))?.cameraZ;
  await page.locator('[data-ocid="nav.vocabulary.link"]').click();
  await waitForCameraSettled(page, { fromZ: start });
  // Sky, stone and theme changes can still request single frames on arrival.
  await page.waitForTimeout(4_000);
  const before = await draws();

  await page.addStyleTag({
    content:
      "body *{visibility:hidden!important}[data-ocid='torii.canvas'] canvas{visibility:visible!important}",
  });
  const rested = await page.screenshot();
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("torii:inspect", { detail: null })),
  );
  await expect.poll(draws, { timeout: 15_000 }).toBeGreaterThan(before);
  await page.waitForTimeout(1_000);
  expect((await page.screenshot()).equals(rested)).toBe(true);
});

test("@media print hides .torii-stage-root", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('[data-ocid="torii.stage"]')).toBeAttached();
  await page.emulateMedia({ media: "print" });

  const display = await page.evaluate(() => {
    const el = document.querySelector(".torii-stage-root");
    return el ? getComputedStyle(el).display : null;
  });
  expect(display).toBe("none");
});
