import { Matrix4, PerspectiveCamera } from "three";
import { expect, it, vi } from "vitest";
import { SakuraPetalWavePool, petalTarget } from "./SakuraPetals";
import { SAKURA_TREE_ENTRIES } from "./ToriiCorridorScene";
import {
  MAX_PETAL_RECTS,
  type UiRect,
  compactRects,
  createPetalMask,
  observePetalMask,
  uiDistance,
} from "./petalMask";
import {
  createSpringUniforms,
  getSpringSettings,
  springDefaults,
  subscribeSpring,
  updateSpring,
} from "./springWind";

it("covers every reading card even when the GPU rectangle budget is exceeded", () => {
  const cards: UiRect[] = Array.from({ length: 40 }, (_, i) => {
    const y = 20 + Math.floor(i / 2) * 36;
    const x = i % 2 ? 600 : 40;
    return [x, y, x + 150, y + 30];
  });
  const rects = compactRects(cards);
  expect(rects.length).toBeLessThanOrEqual(MAX_PETAL_RECTS);
  for (const [x, y, r, b] of cards) {
    expect(
      rects.some(
        ([l, t, right, bottom]) =>
          l <= x && t <= y && right >= r && bottom >= b,
      ),
    ).toBe(true);
  }
  expect(uiDistance(400, 200, rects)).toBeGreaterThan(100);
  expect(uiDistance(40, 20, rects)).toBe(0);
  expect(uiDistance(38, 20, rects)).toBe(2);
});

it("clamps QA edits, ignores non-finite values and resets both subscribers once", () => {
  const a = vi.fn();
  const b = vi.fn();
  const stopA = subscribeSpring(a);
  const stopB = subscribeSpring(b);
  try {
    updateSpring({
      petalDensity: 999,
      seed: 4.7,
      windTimeOverride: 0,
      petalUiMargin: Number.NaN,
    });
    expect(getSpringSettings()).toMatchObject({
      petalDensity: 1.5,
      seed: 5,
      windTimeOverride: 0,
      petalUiMargin: 28,
    });
    updateSpring({ petalDensity: 1.5 });
    updateSpring(springDefaults);
    expect(getSpringSettings()).toEqual(springDefaults);
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(2);
  } finally {
    stopA();
    stopB();
    updateSpring(springDefaults);
  }
});

it.each([true, false])(
  "keeps the projected pool outside cards, bounded and responsive to an updated mask (mobile %s)",
  (mobile) => {
    const pool = new SakuraPetalWavePool();
    const mask = createPetalMask();
    mask.width = mobile ? 360 : 1920;
    mask.height = mobile ? 800 : 1080;
    mask.rects = [
      [0, 0, mask.width, 90],
      [mask.width * 0.25, 150, mask.width * 0.74, 550],
    ];
    const camera = new PerspectiveCamera(
      mobile ? 58 : 52,
      mask.width / mask.height,
      0.1,
      300,
    );
    camera.position.set(0, 1.6, 8.4);
    camera.lookAt(0, 2.4, -15.6);
    camera.updateMatrixWorld();
    const view = {
      camera,
      mask,
      mobile,
      trees: SAKURA_TREE_ENTRIES,
      study: false,
      points: [] as number[][],
      landed: 0,
      limit: mobile ? 8 : 16,
      settings: springDefaults,
      uniforms: createSpringUniforms(),
      projection: new Matrix4().multiplyMatrices(
        camera.projectionMatrix,
        camera.matrixWorldInverse,
      ),
    };
    let max = 0;
    let landings = 0;
    for (let i = 0; i < 450; i++) {
      const time = i / 30;
      view.uniforms.uTime.value = time;
      const target = petalTarget(false, mobile, 1, time);
      pool.spawnWave({
        cameraZ: 8.4,
        isMobileTier: mobile,
        isPortrait: mobile,
        maxAllowedCount: target - pool.countActive(),
        view,
      });
      pool.step(1 / 30, undefined, undefined, undefined, view);
      max = Math.max(max, view.points.length);
      landings = Math.max(landings, view.landed);
      for (const [x, y] of view.points)
        if (uiDistance(x, y, mask.rects) <= 1)
          throw new Error("reading overlap");
    }
    expect(max).toBeGreaterThanOrEqual(mobile ? 4 : 8);
    expect(max).toBeLessThanOrEqual(view.limit);
    expect(landings).toBeLessThanOrEqual(3);
    if (!mobile) expect(landings).toBeGreaterThan(0);
    mask.rects = [[0, 0, mask.width, mask.height]];
    pool.step(1 / 30, undefined, undefined, undefined, view);
    expect(view.points).toHaveLength(0);
  },
);

it("coalesces scroll and resize, reads layout only when dirty and detaches on cleanup", () => {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), {
    body: {},
    querySelectorAll: () => [],
  });
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("MutationObserver", Observer);
  try {
    const measure = vi.fn(() => ({ width: 360, height: 800, top: 0, left: 0 }));
    const mask = createPetalMask();
    const stop = observePetalMask(
      { getBoundingClientRect: measure } as unknown as HTMLCanvasElement,
      mask,
    );
    for (let i = 0; i < 60; i++) mask.flush?.();
    expect(measure).toHaveBeenCalledTimes(1);
    win.dispatchEvent(new Event("resize"));
    win.dispatchEvent(new Event("scroll"));
    win.dispatchEvent(new Event("scroll"));
    expect(measure).toHaveBeenCalledTimes(1);
    mask.flush?.();
    expect(measure).toHaveBeenCalledTimes(2);
    doc.dispatchEvent(new Event("transitionend"));
    stop();
    win.dispatchEvent(new Event("resize"));
    expect(mask.flush).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
