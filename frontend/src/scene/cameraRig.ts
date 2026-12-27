import {
  GATE_SPACING_M,
  TORII_GATES,
  detectCrossedGatePlanes,
  resolveAheadGateIndex,
} from "./corridorMap";
import type {
  CameraPose,
  CameraTransitionDirection,
  CameraTransitionPlan,
  CorridorRouteTarget,
  CorridorTravelPhase,
  ViewportProfile,
} from "./corridorTypes";

export const PORTRAIT_ASPECT_THRESHOLD = 0.75;

/**
 * Real-world meter camera geometry calibrated to the Torii GLB:
 * - Gate pillar centers: x = ±2.48 m, nuki underside y ≈ 4.30 m, kasagi top y ≈ 6.08 m.
 * - Gate planes: z = 0, -10, -20, ..., -90 (10 m spacing, direction -Z).
 * - Every Gate 1..10 stops 8.4 m IN FRONT of its gate plane (z = gate.z + 8.4 m),
 *   placing the selected gate and its Hengaku plaque at the exact 8.4 m hero distance ahead
 *   (and 1.6 m past Gate n-1 for n = 2..10).
 */
export const DESKTOP_EYE_Y = 1.6;
export const ENTRANCE_OFFSET_Z = 8.4;
export const PRE_GATE_STOP_OFFSET_M = ENTRANCE_OFFSET_Z;
export const POST_GATE_STOP_OFFSET_M = 1.6;
export const DESKTOP_LOOK_AHEAD_M = 24;
export const DESKTOP_FOV = 52;

/**
 * Exact 3D Hengaku outer gold-rim dimensions from `torii-gate-lod0.glb`
 * (`build_torii_assets.py:971-981`: 0.72 m wide × 0.815 m tall, front rim at gate.z + 0.145 m).
 */
export const PLAQUE_OUTER_TOP_Y = 5.1475;
export const PLAQUE_OUTER_BOTTOM_Y = 4.3325;
export const PLAQUE_OUTER_HALF_WIDTH = 0.36;
export const PLAQUE_OUTER_FRONT_Z_OFFSET = 0.145;
export const DESKTOP_PLAQUE_TARGET_TOP_PX = 111;

const DESKTOP_TAN_HALF_FOV = Math.tan((DESKTOP_FOV * Math.PI) / 180 / 2);
const PLAQUE_OUTER_TOP_ANGLE_RAD = Math.atan2(
  PLAQUE_OUTER_TOP_Y - DESKTOP_EYE_Y,
  PRE_GATE_STOP_OFFSET_M - PLAQUE_OUTER_FRONT_Z_OFFSET,
);

/**
 * Computes the continuous desktop `lookY` that anchors the top of the GLB outer gold rim
 * cleanly at `DESKTOP_PLAQUE_TARGET_TOP_PX` (+5 px below the 106 px sticky desktop header)
 * across all desktop viewport heights (700..1200 px) with zero step discontinuities.
 */
export function resolveDesktopLookY(viewportHeight: number): number {
  if (viewportHeight <= 0) return DESKTOP_LOOK_Y;
  const clampedH = Math.max(700, Math.min(1200, viewportHeight));
  const ndcTop = 1 - (2 * DESKTOP_PLAQUE_TARGET_TOP_PX) / clampedH;
  const pitch =
    PLAQUE_OUTER_TOP_ANGLE_RAD - Math.atan(ndcTop * DESKTOP_TAN_HALF_FOV);
  return Number(
    (DESKTOP_EYE_Y + DESKTOP_LOOK_AHEAD_M * Math.tan(pitch)).toFixed(3),
  );
}

export const DESKTOP_LOOK_Y = resolveDesktopLookY(900);

export const PORTRAIT_EYE_Y = 1.66;
export const PORTRAIT_LOOK_Y = 2.12;
export const PORTRAIT_LOOK_AHEAD_M = 22.4;
export const PORTRAIT_FOV = 58;

/** First frame after waking from idle or returning from a hidden tab is capped at 1/60s. */
export const FIRST_FRAME_STEP_SEC = 1 / 60;
/** Max per-frame simulation step (0.22s * 17.825 m/s = 3.92 m << 10 m gate spacing, >= 2.5 frames/gate even on software WebGL). */
export const MAX_WALK_STEP_SEC = 0.22;
/** Reveal destination content smoothly during the final approach before stopping. */
export const ARRIVAL_REVEAL_DISTANCE_M = 4.2;

/**
 * Single shared corridor walk tuning config (symmetric forward & backward).
 * `cruiseSpeedMultiplier: 1.15` applies a +15% bidirectional cruise velocity
 * boost while preserving smooth departure accel and arrival decel ramps.
 */
export const CORRIDOR_WALK_CONFIG = {
  cruiseSpeedMultiplier: 1.15,
  accelSec: 0.4,
  decelSec: 0.55,
  baseSpeedMps: 11.5,
  maxSpeedMps: 15.5,
  speedSlopePerM: 0.045,
  detailAccelSec: 0.16,
  detailDecelSec: 0.22,
  detailSpeedMps: 3.2,
  maxStepSec: MAX_WALK_STEP_SEC,
  arrivalRevealDistanceM: ARRIVAL_REVEAL_DISTANCE_M,
} as const;

/** Very subtle eye-level stride cadence (only active while cruising, strictly 0 at rest). */
const WALK_BOB_AMPLITUDE_M = 0.014;
const WALK_BOB_RAD_PER_M = Math.PI * 0.65;

export function createViewportProfile(
  width: number,
  height: number,
): ViewportProfile {
  const safeWidth = Math.max(0, width);
  const safeHeight = Math.max(0, height);
  const isPortrait =
    safeHeight > 0 && safeWidth / safeHeight < PORTRAIT_ASPECT_THRESHOLD;
  return {
    width: safeWidth,
    height: safeHeight,
    isPortrait,
  };
}

/**
 * Computes the resting Z coordinate for a corridor target:
 * - Every Gate 1..10 (Trang chủ .. Cài đặt) stops 8.4 m IN FRONT of its gate plane
 *   (`gate.z + PRE_GATE_STOP_OFFSET_M`), so the selected gate and plaque stand directly ahead.
 * Detail routes gently step in by `target.stepInZ` (-1.2 m) while staying strictly before Gate n.
 */
export function computeGateStopZ(target: CorridorRouteTarget): number {
  return target.gate.z + PRE_GATE_STOP_OFFSET_M + target.stepInZ;
}

export function computeRestingPose(
  target: CorridorRouteTarget,
  viewport: ViewportProfile,
): CameraPose {
  const stopZ = computeGateStopZ(target);
  if (viewport.isPortrait) {
    return {
      position: [0, PORTRAIT_EYE_Y, stopZ],
      lookAt: [0, PORTRAIT_LOOK_Y, stopZ - PORTRAIT_LOOK_AHEAD_M],
      fov: PORTRAIT_FOV,
    };
  }

  const desktopLookY = resolveDesktopLookY(viewport.height);

  return {
    position: [0, DESKTOP_EYE_Y, stopZ],
    lookAt: [0, desktopLookY, stopZ - DESKTOP_LOOK_AHEAD_M],
    fov: DESKTOP_FOV,
  };
}

/**
 * Metres the view walks up to its gate while the page scrolls by one screen.
 * Only pages for browsing are listed. Study and exam pages keep a still background,
 * and so do the notebooks, because their card reviews share the list's path.
 */
const SCROLL_APPROACH_M: Readonly<Record<string, number>> = {
  "/": 4,
  "/kanji/tra-cuu": 2,
  "/ngu-phap": 2,
  "/ngu-phap/so-sanh": 2,
  "/doc-hieu": 2,
  "/tien-do": 2,
  "/tai-khoan": 2,
};
/** Metres the home view leans to each side with the mouse. */
export const HOME_LEAN_M = 0.3;
const DRIFT_RATE_PER_SEC = 5;
const DRIFT_REST_M = 0.002;

export function scrollApproach(
  pathname: string,
  scrollY: number,
  screenHeight: number,
): number {
  return (
    (SCROLL_APPROACH_M[pathname] ?? 0) *
    Math.min(1, Math.max(0, scrollY) / Math.max(1, screenHeight))
  );
}

/** How far a scrolled list can bring the view past the stop of its pages. */
const MAX_HELD_M = 2;

/** Eases `drift` to the goal. Returns false once it already rests there. */
export function stepCameraDrift(
  drift: { x: number; z: number },
  goalX: number,
  goalZ: number,
  deltaSec: number,
): boolean {
  const dx = goalX - drift.x;
  const dz = goalZ - drift.z;
  if (dx === 0 && dz === 0) return false;
  const near = Math.hypot(dx, dz) < DRIFT_REST_M;
  const ease = near ? 1 : 1 - Math.exp(-DRIFT_RATE_PER_SEC * deltaSec);
  drift.x = ease === 1 ? goalX : drift.x + dx * ease;
  drift.z = ease === 1 ? goalZ : drift.z + dz * ease;
  return true;
}

function resolveDirection(
  gateDelta: number,
  fromZ: number,
  toZ: number,
): CameraTransitionDirection {
  if (toZ < fromZ - 1e-4) return "forward";
  if (toZ > fromZ + 1e-4) return "backward";
  if (gateDelta > 0) return "forward";
  if (gateDelta < 0) return "backward";
  return "none";
}

/**
 * Resolves the gate plane the camera is about to cross before any plane has
 * been crossed on the current journey, or the gate of its end if it crosses none:
 * - Forward (-Z): 2 -> 3 at z=-1.6 approaches Gate 2, never Gate 1.
 * - Backward (+Z): 10 -> 1 at z=-81.6 backs toward Gate 9, never Gate 10.
 */
function resolveUpcomingPlaneGateIndex(cameraZ: number, goalZ: number): number {
  return (
    detectCrossedGatePlanes(cameraZ, goalZ)[0] ??
    resolveAheadGateIndex(goalZ) ??
    TORII_GATES.length - 1
  );
}

export interface WalkKinematics {
  readonly durationSec: number;
  readonly cruiseSpeedMps: number;
  readonly accelSec: number;
  readonly cruiseSec: number;
  readonly decelSec: number;
}

/**
 * Computes a single continuous S-curve trapezoidal walk profile:
 * gentle acceleration -> constant cruise velocity across intermediate gates -> soft brake.
 */
export function computeWalkKinematics(
  distanceMeters: number,
  cruiseSpeedMultiplier: number = CORRIDOR_WALK_CONFIG.cruiseSpeedMultiplier,
): WalkKinematics {
  const d = Math.max(0, distanceMeters);
  if (d < 1e-4) {
    return {
      durationSec: 0,
      cruiseSpeedMps: 0,
      accelSec: 0,
      cruiseSec: 0,
      decelSec: 0,
    };
  }

  if (d <= 3.5) {
    const scale = Math.max(0.55, Math.min(1, d / 1.5));
    const accelSec = CORRIDOR_WALK_CONFIG.detailAccelSec * scale;
    const decelSec = CORRIDOR_WALK_CONFIG.detailDecelSec * scale;
    const rampDist =
      0.5 * CORRIDOR_WALK_CONFIG.detailSpeedMps * (accelSec + decelSec);
    if (d >= rampDist) {
      const cruiseSec = (d - rampDist) / CORRIDOR_WALK_CONFIG.detailSpeedMps;
      return {
        durationSec: accelSec + cruiseSec + decelSec,
        cruiseSpeedMps: CORRIDOR_WALK_CONFIG.detailSpeedMps,
        accelSec,
        cruiseSec,
        decelSec,
      };
    }
    const peakSpeed = (2 * d) / (accelSec + decelSec);
    return {
      durationSec: accelSec + decelSec,
      cruiseSpeedMps: peakSpeed,
      accelSec,
      cruiseSec: 0,
      decelSec,
    };
  }

  const safeMultiplier =
    Number.isFinite(cruiseSpeedMultiplier) && cruiseSpeedMultiplier > 0
      ? cruiseSpeedMultiplier
      : CORRIDOR_WALK_CONFIG.cruiseSpeedMultiplier;
  const baseTargetSpeed = Math.min(
    CORRIDOR_WALK_CONFIG.maxSpeedMps,
    CORRIDOR_WALK_CONFIG.baseSpeedMps +
      Math.max(0, d - GATE_SPACING_M) * CORRIDOR_WALK_CONFIG.speedSlopePerM,
  );
  const targetSpeed = baseTargetSpeed * safeMultiplier;
  const rampScale = Math.max(0.65, Math.min(1, d / GATE_SPACING_M));
  const accelSec = CORRIDOR_WALK_CONFIG.accelSec * rampScale;
  const decelSec = CORRIDOR_WALK_CONFIG.decelSec * rampScale;
  const rampDist = 0.5 * targetSpeed * (accelSec + decelSec);

  if (d >= rampDist) {
    const cruiseSec = (d - rampDist) / targetSpeed;
    return {
      durationSec: accelSec + cruiseSec + decelSec,
      cruiseSpeedMps: targetSpeed,
      accelSec,
      cruiseSec,
      decelSec,
    };
  }

  const peakSpeed = (2 * d) / (accelSec + decelSec);
  return {
    durationSec: accelSec + decelSec,
    cruiseSpeedMps: peakSpeed,
    accelSec,
    cruiseSec: 0,
    decelSec,
  };
}

export interface WalkSample {
  readonly distance: number;
  readonly speedMps: number;
  readonly normalizedSpeed: number;
  readonly finished: boolean;
}

/**
 * Analytically integrates the cosine S-curve trapezoidal velocity profile at `elapsedSec`.
 * Guarantees C1 continuity (zero jerk spikes) and constant cruise velocity across middle gates.
 */
export function sampleWalkProfile(
  elapsedSec: number,
  totalDistance: number,
  kinematics: WalkKinematics,
): WalkSample {
  if (totalDistance <= 1e-4 || kinematics.durationSec <= 1e-5) {
    return {
      distance: totalDistance,
      speedMps: 0,
      normalizedSpeed: 0,
      finished: true,
    };
  }

  const t = Math.max(0, Math.min(kinematics.durationSec, elapsedSec));
  const {
    cruiseSpeedMps: v,
    accelSec: ta,
    cruiseSec: tc,
    decelSec: td,
  } = kinematics;

  if (t >= kinematics.durationSec - 1e-6) {
    return {
      distance: totalDistance,
      speedMps: 0,
      normalizedSpeed: 0,
      finished: true,
    };
  }

  if (ta > 0 && t < ta) {
    const u = t / ta;
    const distance = 0.5 * v * (t - (ta / Math.PI) * Math.sin(Math.PI * u));
    const speedMps = 0.5 * v * (1 - Math.cos(Math.PI * u));
    return {
      distance,
      speedMps,
      normalizedSpeed: v > 0 ? speedMps / v : 0,
      finished: false,
    };
  }

  const accelDist = 0.5 * v * ta;
  if (t <= ta + tc) {
    const cruiseElapsed = t - ta;
    return {
      distance: accelDist + v * cruiseElapsed,
      speedMps: v,
      normalizedSpeed: 1,
      finished: false,
    };
  }

  const decelStartDist = accelDist + v * tc;
  const tau = t - ta - tc;
  const u = td > 0 ? Math.min(1, tau / td) : 1;
  const decelDist = 0.5 * v * (tau + (td / Math.PI) * Math.sin(Math.PI * u));
  const speedMps = 0.5 * v * (1 + Math.cos(Math.PI * u));
  return {
    distance: Math.min(totalDistance, decelStartDist + decelDist),
    speedMps,
    normalizedSpeed: v > 0 ? speedMps / v : 0,
    finished: false,
  };
}

export function planCameraTransition(
  from: CorridorRouteTarget | null,
  to: CorridorRouteTarget,
  liveZ: number | null,
  viewport: ViewportProfile,
  reducedMotion: boolean,
): CameraTransitionPlan {
  const toPose = computeRestingPose(to, viewport);

  if (!from) {
    return {
      kind: "instant",
      fromPose: toPose,
      toPose,
      durationSec: 0,
      fadeDurationSec: 0,
      direction: "none",
      gateDelta: 0,
      distanceMeters: 0,
      cruiseSpeedMps: 0,
      accelSec: 0,
      decelSec: 0,
    };
  }

  const gateDelta = to.gateIndex - from.gateIndex;
  const fromResting = computeRestingPose(from, viewport);
  const startZ = liveZ !== null ? liveZ : fromResting.position[2];
  const distanceMeters = Math.abs(toPose.position[2] - startZ);
  const direction = resolveDirection(gateDelta, startZ, toPose.position[2]);

  const startPose: CameraPose = {
    position: [fromResting.position[0], fromResting.position[1], startZ],
    lookAt: [
      fromResting.lookAt[0],
      fromResting.lookAt[1],
      startZ -
        (viewport.isPortrait ? PORTRAIT_LOOK_AHEAD_M : DESKTOP_LOOK_AHEAD_M),
    ],
    fov: fromResting.fov,
  };

  if (reducedMotion || distanceMeters < 1e-4) {
    return {
      kind: "instant",
      fromPose: startPose,
      toPose,
      durationSec: 0,
      fadeDurationSec: 0,
      direction,
      gateDelta,
      distanceMeters: 0,
      cruiseSpeedMps: 0,
      accelSec: 0,
      decelSec: 0,
    };
  }

  const kinematics = computeWalkKinematics(distanceMeters);
  return {
    kind: "walk",
    fromPose: startPose,
    toPose,
    durationSec: kinematics.durationSec,
    fadeDurationSec: 0,
    direction,
    gateDelta,
    distanceMeters,
    cruiseSpeedMps: kinematics.cruiseSpeedMps,
    accelSec: kinematics.accelSec,
    decelSec: kinematics.decelSec,
  };
}

export interface WalkerStepResult {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Where the view is: `z`, less the share of the drift walked so far. */
  readonly viewZ: number;
  readonly lookX: number;
  readonly lookY: number;
  readonly lookZ: number;
  readonly fov: number;
  readonly moving: boolean;
  readonly direction: CameraTransitionDirection;
  readonly phase: CorridorTravelPhase;
  readonly passingGateIndex: number;
  readonly newlyCrossedGates: readonly number[];
  readonly crossedGates: readonly number[];
  readonly journeyId: number;
  readonly arrived: boolean;
}

/**
 * Pure real-time kinematic corridor walker driven inside R3F `useFrame`.
 * Handles continuous 1..10 gate traversal, mid-flight retargeting from live position,
 * 10s-idle & hidden-tab delta clamping, and exact gate-plane crossing tracking.
 */
export class CorridorWalker {
  private x = 0;
  private y = DESKTOP_EYE_Y;
  private z = ENTRANCE_OFFSET_Z;
  private lookX = 0;
  private lookY = DESKTOP_LOOK_Y;
  private lookZ = ENTRANCE_OFFSET_Z - DESKTOP_LOOK_AHEAD_M;
  private fov = DESKTOP_FOV;

  private startX = 0;
  private startY = DESKTOP_EYE_Y;
  private startZ = ENTRANCE_OFFSET_Z;
  private startLookY = DESKTOP_LOOK_Y;
  private startFov = DESKTOP_FOV;

  private targetX = 0;
  private targetY = DESKTOP_EYE_Y;
  private targetZ = ENTRANCE_OFFSET_Z;
  private targetLookY = DESKTOP_LOOK_Y;
  private targetLookAhead = DESKTOP_LOOK_AHEAD_M;
  private targetFov = DESKTOP_FOV;

  private moving = false;
  private phase: CorridorTravelPhase = "idle";
  private journeyId = 0;
  private elapsedSec = 0;
  private totalDistance = 0;
  private directionSign = 0;
  private kinematics: WalkKinematics = computeWalkKinematics(0);
  private justStarted = false;
  private passingGateIndex = 0;
  private crossedGates: number[] = [];
  private progress = 1;
  private viewZ = ENTRANCE_OFFSET_Z;

  /**
   * Where the page pulls the view: metres ahead of the walker and to its right.
   * A walk fades `z` in, so it goes straight to where the page's scroll will be.
   */
  readonly drift = { x: 0, z: 0 };
  /** Where the mouse leans the view, until the next journey. */
  lean = 0;
  /** The `drift.z` that an item keeps, as its own scroll does not move the view. */
  private held = 0;

  getPositionZ(): number {
    return this.z;
  }

  /**
   * Prepares for a journey to a page that is scrolled by `scrolled` metres.
   * Returns where the walk has to start for the view to go on from its place.
   */
  headFor(
    from: CorridorRouteTarget | null,
    to: CorridorRouteTarget,
    scrolled: number,
  ): number {
    const stopZ = computeGateStopZ(to);
    const viewZ = this.getCurrentPose().position[2];
    const past = stopZ - viewZ;
    const near = (z: number) => Math.abs(past - z) < DRIFT_REST_M;
    // A scrolled list may already stand past the stop of its items. Opening one
    // must not step back, so the view keeps its place there.
    const opensItem =
      to.isDetail &&
      !(to.pathname in SCROLL_APPROACH_M) &&
      from?.gateIndex === to.gateIndex &&
      past > 0 &&
      past < MAX_HELD_M + DRIFT_REST_M;
    this.lean = 0;
    this.held = opensItem ? past : 0;
    // No walk if the view is there already. The drift covers what is left.
    const arrived = opensItem || near(0) || near(scrolled);
    this.drift.z = arrived ? Math.max(0, past) : scrolled;
    return arrived ? stopZ : viewZ;
  }

  /** Where the drift comes to rest on a page that is scrolled by `scrolled`. */
  driftGoal(scrolled: number): number {
    return Math.max(this.held, scrolled);
  }

  /** Eases the drift to the page's scroll. Returns false once it rests there. */
  driftTo(scrolled: number, deltaSec: number): boolean {
    return stepCameraDrift(
      this.drift,
      this.lean,
      this.driftGoal(scrolled),
      deltaSec,
    );
  }

  isMoving(): boolean {
    return this.moving;
  }

  getPhase(): CorridorTravelPhase {
    return this.phase;
  }

  getJourneyId(): number {
    return this.journeyId;
  }

  getPassingGateIndex(): number {
    return this.passingGateIndex;
  }

  getCrossedGates(): readonly number[] {
    return this.crossedGates;
  }

  getDirection(): CameraTransitionDirection {
    if (this.directionSign < 0) return "forward";
    if (this.directionSign > 0) return "backward";
    return "none";
  }

  /** What the camera shows: the walker's pose moved by its drift. */
  getCurrentPose(): CameraPose {
    const ahead = this.drift.z * this.progress;
    return {
      position: [this.x + this.drift.x, this.y, this.z - ahead],
      lookAt: [this.lookX, this.lookY, this.lookZ - ahead],
      fov: this.fov,
    };
  }

  applyPlan(plan: CameraTransitionPlan, journeyId?: number): WalkerStepResult {
    this.progress = plan.kind === "instant" ? 1 : 0;
    this.journeyId = journeyId ?? this.journeyId + 1;
    this.targetX = plan.toPose.position[0];
    this.targetY = plan.toPose.position[1];
    this.targetZ = plan.toPose.position[2];
    this.targetLookY = plan.toPose.lookAt[1];
    this.targetLookAhead = Math.max(
      1,
      plan.toPose.position[2] - plan.toPose.lookAt[2],
    );
    this.targetFov = plan.toPose.fov;
    this.crossedGates = [];

    if (plan.kind === "instant") {
      this.x = this.targetX;
      this.y = this.targetY;
      this.z = this.targetZ;
      this.lookX = plan.toPose.lookAt[0];
      this.lookY = this.targetLookY;
      this.lookZ = plan.toPose.lookAt[2];
      this.fov = this.targetFov;
      this.startX = this.x;
      this.startY = this.y;
      this.startZ = this.z;
      this.startLookY = this.lookY;
      this.startFov = this.fov;
      this.moving = false;
      this.phase = "idle";
      this.elapsedSec = 0;
      this.totalDistance = 0;
      this.directionSign = 0;
      this.kinematics = computeWalkKinematics(0);
      this.justStarted = false;
      this.passingGateIndex =
        resolveAheadGateIndex(this.z) ?? TORII_GATES.length - 1;
      return this.buildResult([], false);
    }

    this.startX = this.x;
    this.startY = this.y;
    this.startZ = plan.fromPose.position[2];
    this.z = this.startZ;
    this.startLookY = this.lookY;
    this.startFov = this.fov;

    const deltaZ = this.targetZ - this.startZ;
    this.totalDistance = Math.abs(deltaZ);
    this.directionSign = deltaZ < 0 ? -1 : deltaZ > 0 ? 1 : 0;
    this.kinematics = computeWalkKinematics(this.totalDistance);
    this.elapsedSec = 0;
    this.moving = this.totalDistance > 1e-4 && this.kinematics.durationSec > 0;
    this.justStarted = this.moving;
    this.passingGateIndex = resolveUpcomingPlaneGateIndex(
      this.z,
      this.targetZ - this.drift.z,
    );
    this.phase = !this.moving
      ? "idle"
      : this.totalDistance <= ARRIVAL_REVEAL_DISTANCE_M
        ? "arriving"
        : "traveling";

    return this.buildResult([], false);
  }

  /**
   * Synchronize vertical eye height, pitch (`lookY`), look-ahead distance, and FOV
   * when the viewport resizes mid-flight without resetting Z velocity, elapsed time,
   * journeyId, or crossed-gate history.
   */
  syncViewport(pose: CameraPose): WalkerStepResult {
    this.targetY = pose.position[1];
    this.targetLookY = pose.lookAt[1];
    this.targetLookAhead = pose.position[2] - pose.lookAt[2];
    this.targetFov = pose.fov;
    this.startY = this.targetY;
    this.startLookY = this.targetLookY;
    this.startFov = this.targetFov;
    this.y = this.targetY;
    this.lookY = this.targetLookY;
    this.lookZ = this.z - this.targetLookAhead;
    this.fov = this.targetFov;
    return this.buildResult([], false);
  }

  /** Halt immediately in place (e.g., exam timed lock engaged). */
  freezeInPlace(): WalkerStepResult {
    this.moving = false;
    this.phase = "idle";
    this.justStarted = false;
    this.y = this.targetY;
    this.lookY = this.targetLookY;
    this.lookZ = this.z - this.targetLookAhead;
    this.passingGateIndex =
      this.crossedGates.length > 0
        ? this.crossedGates[this.crossedGates.length - 1]
        : (resolveAheadGateIndex(this.z) ?? TORII_GATES.length - 1);
    return this.buildResult([], false);
  }

  /** Force an exact camera pose (diagnostic inspection mode). */
  setManualPose(pose: CameraPose): void {
    this.progress = 1;
    this.moving = false;
    this.phase = "idle";
    this.justStarted = false;
    this.x = pose.position[0];
    this.y = pose.position[1];
    this.z = pose.position[2];
    this.lookX = pose.lookAt[0];
    this.lookY = pose.lookAt[1];
    this.lookZ = pose.lookAt[2];
    this.fov = pose.fov;
    this.passingGateIndex =
      resolveAheadGateIndex(this.z) ?? TORII_GATES.length - 1;
  }

  step(
    rawDeltaSec: number,
    options?: { resumedFromHidden?: boolean },
  ): WalkerStepResult {
    if (!this.moving) {
      return this.buildResult([], false);
    }

    const safeRaw =
      Number.isFinite(rawDeltaSec) && rawDeltaSec > 0 ? rawDeltaSec : 0;
    const cap =
      this.justStarted || options?.resumedFromHidden
        ? FIRST_FRAME_STEP_SEC
        : MAX_WALK_STEP_SEC;
    const dt = Math.min(safeRaw, cap);
    this.justStarted = false;

    const prevViewZ = this.viewZ;
    this.elapsedSec = Math.min(
      this.kinematics.durationSec,
      this.elapsedSec + dt,
    );

    const sample = sampleWalkProfile(
      this.elapsedSec,
      this.totalDistance,
      this.kinematics,
    );
    const nextZ = sample.finished
      ? this.targetZ
      : this.startZ + this.directionSign * sample.distance;
    const progress =
      this.totalDistance > 1e-4
        ? Math.min(1, Math.max(0, sample.distance / this.totalDistance))
        : 1;
    this.progress = progress;
    this.viewZ = nextZ - this.drift.z * progress;

    const newlyCrossed = detectCrossedGatePlanes(prevViewZ, this.viewZ);
    if (newlyCrossed.length > 0) {
      for (const gateIdx of newlyCrossed) {
        this.crossedGates.push(gateIdx);
      }
    }

    const baseEyeY = this.startY + (this.targetY - this.startY) * progress;
    const baseLookY =
      this.startLookY + (this.targetLookY - this.startLookY) * progress;
    // Ultra-subtle eye-level stride cadence only while cruising, smoothly 0 at rest.
    const bobWeight =
      this.totalDistance >= GATE_SPACING_M * 0.8 && !sample.finished
        ? sample.normalizedSpeed
        : 0;
    const bobOffset =
      bobWeight > 0.01
        ? Math.sin(sample.distance * WALK_BOB_RAD_PER_M) *
          WALK_BOB_AMPLITUDE_M *
          bobWeight
        : 0;

    this.x = this.startX + (this.targetX - this.startX) * progress;
    this.y = baseEyeY + bobOffset;
    this.z = nextZ;
    this.lookX = 0;
    this.lookY = baseLookY + bobOffset * 0.35;
    this.lookZ = nextZ - this.targetLookAhead;
    this.fov = this.startFov + (this.targetFov - this.startFov) * progress;
    this.passingGateIndex =
      this.crossedGates.length > 0
        ? this.crossedGates[this.crossedGates.length - 1]
        : resolveUpcomingPlaneGateIndex(
            this.viewZ,
            this.targetZ - this.drift.z,
          );

    const remaining = Math.abs(this.targetZ - this.z);
    if (sample.finished || remaining <= 1e-4) {
      this.x = this.targetX;
      this.y = this.targetY;
      this.z = this.targetZ;
      this.lookX = 0;
      this.lookY = this.targetLookY;
      this.lookZ = this.targetZ - this.targetLookAhead;
      this.fov = this.targetFov;
      this.progress = 1;
      this.moving = false;
      this.phase = "idle";
      this.passingGateIndex =
        resolveAheadGateIndex(this.z) ?? TORII_GATES.length - 1;
      return this.buildResult(newlyCrossed, true);
    }

    this.phase =
      remaining <= ARRIVAL_REVEAL_DISTANCE_M ? "arriving" : "traveling";
    return this.buildResult(newlyCrossed, false);
  }

  private buildResult(
    newlyCrossedGates: readonly number[],
    arrived: boolean,
  ): WalkerStepResult {
    this.viewZ = this.z - this.drift.z * this.progress;
    return {
      x: this.x,
      y: this.y,
      z: this.z,
      viewZ: this.viewZ,
      lookX: this.lookX,
      lookY: this.lookY,
      lookZ: this.lookZ,
      fov: this.fov,
      moving: this.moving,
      direction: this.getDirection(),
      phase: this.phase,
      passingGateIndex: this.passingGateIndex,
      newlyCrossedGates,
      crossedGates: this.crossedGates,
      journeyId: this.journeyId,
      arrived,
    };
  }
}
