import * as THREE from "three";

/** Travel between two foliage selections during a walk. At rest they are exact. */
export const VIEW_STEP_M = 1;
const VIEW_STEP_RAD = 0.01;
const RESTING_EPSILON = 1e-6;

const step = new THREE.Vector3();
const world = new THREE.Matrix4();

/**
 * Decides when a selection is stale, and which region the next one must cover.
 * Different phases keep the selections of one walk out of the same frame.
 */
export function createViewStep(phase = 0) {
  const eye = new THREE.Vector3(Number.POSITIVE_INFINITY, 0, 0);
  const turn = new THREE.Quaternion();
  const projection = new THREE.Matrix4();
  let walking = false;
  let reach = VIEW_STEP_M;
  const view = {
    margin: 0,
    frustum: new THREE.Frustum(),
    ahead: new THREE.Vector3(),
    behind: new THREE.Vector3(),
    /** Returns false while the previous selection still covers the camera. */
    update(camera: THREE.Camera, moving: boolean) {
      const travelled = eye.distanceTo(camera.position);
      if (
        walking === moving &&
        travelled < (moving ? reach : RESTING_EPSILON) &&
        turn.angleTo(camera.quaternion) <
          (moving ? VIEW_STEP_RAD : RESTING_EPSILON) &&
        projection.equals(camera.projectionMatrix)
      )
        return false;
      // Steps keep their marks along the path. Counting from the frame that ran
      // late would bring all selections into the same frame at low speed.
      reach =
        walking === moving
          ? VIEW_STEP_M - ((VIEW_STEP_M - reach + travelled) % VIEW_STEP_M)
          : VIEW_STEP_M * (1 - phase);
      walking = moving;
      eye.copy(camera.position);
      turn.copy(camera.quaternion);
      projection.copy(camera.projectionMatrix);
      // Walks follow the line of sight, so the frustum one step back contains
      // the frustum at every eye position up to the next selection.
      view.margin = moving ? VIEW_STEP_M : 0;
      camera.updateMatrixWorld();
      camera.getWorldDirection(step).multiplyScalar(view.margin);
      view.ahead.copy(eye).add(step);
      view.behind.copy(eye).sub(step);
      world.copy(camera.matrixWorld).setPosition(view.behind).invert();
      view.frustum.setFromProjectionMatrix(
        world.premultiply(camera.projectionMatrix),
      );
      return true;
    },
  };
  return view;
}
