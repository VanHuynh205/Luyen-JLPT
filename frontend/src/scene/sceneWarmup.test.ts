import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { runInFrames, startBuild, warmUpScene } from "./sceneWarmup";

const now = () => Promise.resolve();

function stage() {
  const map = new THREE.Texture({ width: 1, height: 1 } as HTMLImageElement);
  // Reached only through onBeforeCompile, as the garden's lookup tables are.
  const plants = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const sky = new THREE.WebGLRenderTarget(1, 1).texture;
  const root = new THREE.Group();
  root.visible = false;
  root.add(new THREE.DirectionalLight());
  root.add(
    new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshStandardMaterial({ map }),
    ),
    new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshStandardMaterial({ map }),
    ),
  );
  const scene = new THREE.Scene();
  scene.add(root);
  let target: THREE.WebGLRenderTarget | null = null;
  let polls = 0;
  const compiled: { visible: boolean; offscreen: boolean }[] = [];
  const gl = {
    getRenderTarget: () => target,
    setRenderTarget: (next: THREE.WebGLRenderTarget | null) => {
      target = next;
    },
    compile: vi.fn(() =>
      compiled.push({ visible: root.visible, offscreen: target !== null }),
    ),
    initTexture: vi.fn(),
    properties: {
      get: () => ({
        uniforms: { plants: { value: plants }, sky: { value: sky } },
      }),
    },
    info: { programs: [{ isReady: () => ++polls > 3 }] },
  };
  return {
    root,
    scene,
    map,
    plants,
    gl,
    compiled,
    polls: () => polls,
    target: () => target,
  };
}

const run = (
  s: ReturnType<typeof stage>,
  offscreen: boolean,
  cancelled = () => false,
) =>
  warmUpScene(
    s.gl as unknown as THREE.WebGLRenderer,
    s.scene,
    new THREE.PerspectiveCamera(),
    s.root,
    offscreen,
    cancelled,
    now,
  );

describe("warmUpScene", () => {
  it("compiles with the lights on, keeps the scene hidden, and waits for the shaders", async () => {
    const s = stage();
    expect(await run(s, false)).toBe(true);
    expect(s.compiled).toEqual([
      { visible: true, offscreen: false },
      { visible: true, offscreen: false },
    ]);
    expect(s.root.visible).toBe(false);
    expect(s.gl.initTexture.mock.calls).toEqual([[s.map], [s.plants]]);
    expect(s.polls()).toBeGreaterThan(3);
  });

  it("compiles for a buffer when post-processing draws the scene", async () => {
    const s = stage();
    await run(s, true);
    expect(s.compiled.every((c) => c.offscreen)).toBe(true);
    expect(s.target()).toBeNull();
  });

  it("stops at the next pause when cancelled", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => {
      clock += 10;
      return clock;
    });
    const s = stage();
    expect(await run(s, false, () => true)).toBe(false);
    vi.restoreAllMocks();
    expect(s.gl.compile).toHaveBeenCalledOnce();
    expect(s.gl.initTexture).not.toHaveBeenCalled();
  });
});

describe("runInFrames", () => {
  it("returns the result, pausing when a turn runs long", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const pause = vi.fn(now);
    function* work() {
      for (let i = 0; i < 4; i++) {
        clock += 5;
        yield;
      }
      return "done";
    }
    expect(await runInFrames(work(), () => false, pause)).toBe("done");
    expect(pause).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it("gives up when cancelled", async () => {
    function* work() {
      yield;
      return "done";
    }
    expect(await runInFrames(work(), () => true, now)).toBeUndefined();
  });
});

describe("startBuild", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve));
  function* plant(result: { dispose(): void }) {
    yield;
    return result;
  }

  it("hands over the finished result", async () => {
    const tree = { dispose: vi.fn() };
    const done = vi.fn();
    startBuild(plant(tree), done, vi.fn(), now);
    await flush();
    expect(done).toHaveBeenCalledExactlyOnceWith(tree);
    expect(tree.dispose).not.toHaveBeenCalled();
  });

  it("frees a result that finishes just as it is abandoned", async () => {
    const tree = { dispose: vi.fn() };
    const done = vi.fn();
    const cancel = startBuild(plant(tree), done, vi.fn(), now);
    cancel();
    await flush();
    expect(done).not.toHaveBeenCalled();
    expect(tree.dispose).toHaveBeenCalledOnce();
  });

  it("reports an error, but not after it was abandoned", async () => {
    // biome-ignore lint/correctness/useYield: fails before its first pause
    function* broken(): Generator<undefined, null> {
      throw new Error("no terrain");
    }
    const failed = vi.fn();
    startBuild(broken(), vi.fn(), failed, now);
    startBuild(broken(), vi.fn(), failed, now)();
    await flush();
    expect(failed).toHaveBeenCalledOnce();
  });
});
