import * as THREE from "three";
import type { Steps } from "./springGarden";

type Program = { isReady?: () => boolean };

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Leaves most of a frame to the page. */
const TURN_MS = 6;

/** Does long work in short turns. Resolves to undefined when cancelled. */
export async function runInFrames<T>(
  steps: Steps<T>,
  isCancelled: () => boolean,
  pause: () => Promise<void> = nextFrame,
): Promise<T | undefined> {
  while (!isCancelled()) {
    const turnEnds = performance.now() + TURN_MS;
    do {
      const step = steps.next();
      if (step.done) return step.value;
    } while (performance.now() < turnEnds);
    await pause();
  }
  return undefined;
}

/** Starts long work and returns a function that abandons it. */
export function startBuild<T extends { dispose(): void }>(
  steps: Steps<T | null>,
  onDone: (result: T | null) => void,
  onError: (error: unknown) => void,
  pause?: () => Promise<void>,
): () => void {
  let cancelled = false;
  runInFrames(steps, () => cancelled, pause).then(
    (result) => {
      if (cancelled) result?.dispose();
      else onDone(result ?? null);
    },
    (error) => {
      if (!cancelled) onError(error);
    },
  );
  return () => {
    cancelled = true;
  };
}

/** The textures of a compiled material, with those only its own shader code uses. */
function texturesOf(
  gl: THREE.WebGLRenderer,
  material: THREE.Material,
): THREE.Texture[] {
  const { uniforms = {} } = gl.properties.get(material) as {
    uniforms?: Record<string, THREE.IUniform>;
  };
  return [
    ...Object.values(material),
    ...Object.values(uniforms).map((uniform) => uniform?.value),
  ].filter(
    (value): value is THREE.Texture =>
      value instanceof THREE.Texture &&
      value.image != null &&
      !value.isRenderTargetTexture,
  );
}

/**
 * Builds every shader and uploads every texture of a hidden scene a little per
 * frame, so that the first visible frame has nothing left to wait for.
 * Resolves to false when cancelled.
 *
 * `offscreen` must say whether the scene is drawn into a post-processing
 * buffer: Three.js builds different shaders for a buffer and for the canvas.
 */
export async function warmUpScene(
  gl: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  root: THREE.Object3D,
  offscreen: boolean,
  isCancelled: () => boolean,
  pause: () => Promise<void> = nextFrame,
): Promise<boolean> {
  const drawables: THREE.Mesh[] = [];
  root.traverse((object) => {
    if ((object as THREE.Mesh).material) drawables.push(object as THREE.Mesh);
  });
  const buffer = offscreen ? new THREE.WebGLRenderTarget(1, 1) : null;

  try {
    const textures = new Set<THREE.Texture>();
    let turnEnds = performance.now() + TURN_MS;
    for (const object of drawables) {
      const previous = gl.getRenderTarget();
      const visible = root.visible;
      // The lights are inside the root and are skipped while it is hidden.
      root.visible = true;
      gl.setRenderTarget(buffer);
      try {
        gl.compile(object, camera, scene);
      } finally {
        gl.setRenderTarget(previous);
        root.visible = visible;
      }
      for (const material of [object.material].flat()) {
        for (const texture of texturesOf(gl, material)) textures.add(texture);
      }
      if (performance.now() < turnEnds) continue;
      await pause();
      if (isCancelled()) return false;
      turnEnds = performance.now() + TURN_MS;
    }

    for (const texture of textures) {
      // Decodes away from the main thread. A failed decode still uploads.
      await (texture.image as Partial<HTMLImageElement>)
        .decode?.()
        .catch(() => {});
      if (isCancelled()) return false;
      gl.initTexture(texture);
      await pause();
      if (isCancelled()) return false;
    }

    const programs = () => (gl.info.programs ?? []) as unknown as Program[];
    while (programs().some((program) => program.isReady?.() === false)) {
      await pause();
      if (isCancelled()) return false;
    }
    return true;
  } finally {
    buffer?.dispose();
  }
}
