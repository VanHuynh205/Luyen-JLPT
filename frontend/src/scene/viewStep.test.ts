import * as THREE from "three";
import { expect, it } from "vitest";
import { VIEW_STEP_M, createViewStep } from "./viewStep";

function cameraAt(z: number) {
  const camera = new THREE.PerspectiveCamera(52, 1.6, 0.1, 300);
  camera.position.set(0, 1.6, z);
  camera.lookAt(0, 1.6, z - 10);
  return camera;
}

it.each([60, 45, 40, 30])(
  "spreads the selections of one walk over different frames at %i fps",
  (fps) => {
    const views = [0, 1 / 3, 2 / 3].map((phase) => createViewStep(phase));
    let shared = 0;
    let frames = 0;
    const counts = [0, 0, 0];
    // Cruise speed.
    for (let z = 0; z > -40; z -= 17.8 / fps) {
      const camera = cameraAt(z);
      const due = views.map((view) => view.update(camera, true));
      due.forEach((d, i) => {
        if (d) counts[i]++;
      });
      if (z < 0) frames++;
      if (z < 0 && due.filter(Boolean).length > 1) shared++;
    }
    // Slow frames cross several marks at once, but never stay in lockstep.
    expect(shared / frames).toBeLessThanOrEqual(
      Math.max(0, (3 * 17.8) / fps / VIEW_STEP_M - 1) + 0.03,
    );
    for (const n of counts) expect(n).toBeLessThan(40 / VIEW_STEP_M + 2);
  },
);

it("refreshes exactly once when the walk stops", () => {
  const view = createViewStep();
  view.update(cameraAt(0), true);
  expect(view.update(cameraAt(-0.2), true)).toBe(false);
  expect(view.update(cameraAt(-0.2), false)).toBe(true);
  expect(view.margin).toBe(0);
  expect(view.update(cameraAt(-0.2), false)).toBe(false);
});
