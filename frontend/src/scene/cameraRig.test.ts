import { describe, expect, it } from "vitest";
import {
  CORRIDOR_WALK_CONFIG,
  CorridorWalker,
  DESKTOP_EYE_Y,
  DESKTOP_FOV,
  DESKTOP_LOOK_AHEAD_M,
  DESKTOP_LOOK_Y,
  ENTRANCE_OFFSET_Z,
  MAX_WALK_STEP_SEC,
  PORTRAIT_EYE_Y,
  PORTRAIT_FOV,
  PORTRAIT_LOOK_AHEAD_M,
  PORTRAIT_LOOK_Y,
  PRE_GATE_STOP_OFFSET_M,
  computeGateStopZ,
  computeRestingPose,
  computeWalkKinematics,
  createViewportProfile,
  planCameraTransition,
  sampleWalkProfile,
} from "./cameraRig";
import {
  DETAIL_STEP_IN_Z,
  GATE_SPACING_M,
  TORII_GATES,
  detectCrossedGatePlanes,
  resolveCorridorTarget,
} from "./corridorMap";

const DESKTOP = createViewportProfile(1440, 900);
const PORTRAIT_MOBILE = createViewportProfile(360, 800);

function targetFor(path: string) {
  const resolved = resolveCorridorTarget(path);
  if (!resolved) {
    throw new Error(`Expected corridor target for ${path}`);
  }
  return resolved;
}

describe("cameraRig & CorridorWalker", () => {
  it("classifies desktop and portrait viewports by 0.75 aspect threshold", () => {
    expect(DESKTOP.isPortrait).toBe(false);
    expect(PORTRAIT_MOBILE.isPortrait).toBe(true);
    expect(createViewportProfile(750, 1000).isPortrait).toBe(false);
    expect(createViewportProfile(749, 1000).isPortrait).toBe(true);
  });

  it("places every Gate 1..10 resting stop 8.4m IN FRONT of its gate plane", () => {
    const homePose = computeRestingPose(targetFor("/"), DESKTOP);
    expect(homePose.position).toEqual([0, DESKTOP_EYE_Y, ENTRANCE_OFFSET_Z]);
    expect(homePose.lookAt).toEqual([
      0,
      DESKTOP_LOOK_Y,
      ENTRANCE_OFFSET_Z - DESKTOP_LOOK_AHEAD_M,
    ]);
    expect(homePose.fov).toBe(DESKTOP_FOV);

    // Gate 2 (/tu-vung, plane z=-10) stops at -1.6m; Gate 7 at -51.6m; Gate 10 (plane z=-90) stops at -81.6m.
    expect(computeGateStopZ(targetFor("/tu-vung"))).toBeCloseTo(
      -10 + PRE_GATE_STOP_OFFSET_M,
      5,
    );
    expect(computeGateStopZ(targetFor("/luyen-de"))).toBeCloseTo(
      -60 + PRE_GATE_STOP_OFFSET_M,
      5,
    );
    expect(computeGateStopZ(targetFor("/tai-khoan"))).toBeCloseTo(
      -90 + PRE_GATE_STOP_OFFSET_M,
      5,
    );

    const kanjiDetailPose = computeRestingPose(
      targetFor("/kanji/tra-cuu"),
      DESKTOP,
    );
    expect(kanjiDetailPose.position[2]).toBeCloseTo(
      -20 + PRE_GATE_STOP_OFFSET_M + DETAIL_STEP_IN_Z,
      5,
    );
  });

  it("computes portrait mobile resting pose with opening clear above the study card", () => {
    const homePose = computeRestingPose(targetFor("/"), PORTRAIT_MOBILE);
    expect(homePose.position).toEqual([0, PORTRAIT_EYE_Y, ENTRANCE_OFFSET_Z]);
    expect(homePose.lookAt).toEqual([
      0,
      PORTRAIT_LOOK_Y,
      ENTRANCE_OFFSET_Z - PORTRAIT_LOOK_AHEAD_M,
    ]);
    expect(homePose.fov).toBe(PORTRAIT_FOV);
  });

  it("snaps instantly only on initial mount or when reducedMotion is true", () => {
    const to = targetFor("/tai-khoan");
    const initialPlan = planCameraTransition(null, to, null, DESKTOP, false);
    expect(initialPlan.kind).toBe("instant");
    expect(initialPlan.durationSec).toBe(0);
    expect(initialPlan.toPose).toEqual(computeRestingPose(to, DESKTOP));

    const reducedPlan = planCameraTransition(
      targetFor("/"),
      to,
      null,
      DESKTOP,
      true,
    );
    expect(reducedPlan.kind).toBe("instant");
    expect(reducedPlan.durationSec).toBe(0);
    expect(reducedPlan.gateDelta).toBe(9);
  });

  it("plans continuous walking without crossfade teleport even for 1 -> 10 or 2 -> 7", () => {
    const shortWalk = planCameraTransition(
      targetFor("/tu-vung"),
      targetFor("/kanji"),
      null,
      DESKTOP,
      false,
    );
    const midWalk = planCameraTransition(
      targetFor("/tu-vung"),
      targetFor("/luyen-de"),
      null,
      DESKTOP,
      false,
    );
    const fullWalk = planCameraTransition(
      targetFor("/"),
      targetFor("/tai-khoan"),
      null,
      DESKTOP,
      false,
    );

    for (const plan of [shortWalk, midWalk, fullWalk]) {
      expect(plan.kind).toBe("walk");
      expect(plan.fadeDurationSec).toBe(0);
      expect(plan.direction).toBe("forward");
    }

    // Longer journeys take proportionally more time than shorter ones.
    expect(shortWalk.durationSec).toBeGreaterThan(1.0);
    expect(midWalk.durationSec).toBeGreaterThan(shortWalk.durationSec * 2);
    expect(fullWalk.durationSec).toBeGreaterThan(midWalk.durationSec * 1.4);
  });

  it("maintains constant cruise velocity across intermediate gates with zero per-gate pulsing", () => {
    const kin = computeWalkKinematics(100);
    expect(kin.cruiseSec).toBeGreaterThan(4);
    const s1 = sampleWalkProfile(kin.accelSec + 0.5, 100, kin);
    const s2 = sampleWalkProfile(kin.accelSec + 2.0, 100, kin);
    const s3 = sampleWalkProfile(kin.accelSec + 4.0, 100, kin);
    expect(s1.speedMps).toBeCloseTo(kin.cruiseSpeedMps, 5);
    expect(s2.speedMps).toBeCloseTo(kin.cruiseSpeedMps, 5);
    expect(s3.speedMps).toBeCloseTo(kin.cruiseSpeedMps, 5);
  });

  it("walks continuously from entrance (1) through all 10 gates (0..9) in exact order", () => {
    const walker = new CorridorWalker();
    const home = targetFor("/");
    const settings = targetFor("/tai-khoan");

    walker.applyPlan(planCameraTransition(null, home, null, DESKTOP, false), 0);
    expect(walker.getPositionZ()).toBeCloseTo(ENTRANCE_OFFSET_Z, 5);

    const plan = planCameraTransition(
      home,
      settings,
      walker.getPositionZ(),
      DESKTOP,
      false,
    );
    walker.applyPlan(plan, 1);

    let steps = 0;
    while (walker.isMoving() && steps < 2000) {
      walker.step(1 / 60);
      steps += 1;
    }

    expect(walker.isMoving()).toBe(false);
    expect(walker.getPositionZ()).toBeCloseTo(-81.6, 4);
    expect(walker.getCrossedGates()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("walks Gate 2 -> Gate 7 crossing gates 語..自 (1..5) and Gate 9 -> Gate 3 backward crossing 7..2", () => {
    const walker = new CorridorWalker();
    const vocab = targetFor("/tu-vung");
    const exam = targetFor("/luyen-de");
    walker.applyPlan(planCameraTransition(null, vocab, null, DESKTOP, false));
    walker.applyPlan(
      planCameraTransition(vocab, exam, walker.getPositionZ(), DESKTOP, false),
    );
    while (walker.isMoving()) {
      walker.step(1 / 60);
    }
    expect(walker.getCrossedGates()).toEqual([1, 2, 3, 4, 5]);
    expect(walker.getPositionZ()).toBeCloseTo(-51.6, 4);

    // Reverse: Gate 9 (/tien-do, -71.6) -> Gate 3 (/kanji, -11.6)
    const progress = targetFor("/tien-do");
    const kanji = targetFor("/kanji");
    walker.applyPlan(
      planCameraTransition(null, progress, null, DESKTOP, false),
    );
    walker.applyPlan(
      planCameraTransition(
        progress,
        kanji,
        walker.getPositionZ(),
        DESKTOP,
        false,
      ),
    );
    while (walker.isMoving()) {
      walker.step(1 / 60);
    }
    expect(walker.getCrossedGates()).toEqual([7, 6, 5, 4, 3, 2]);
    expect(walker.getPositionZ()).toBeCloseTo(-11.6, 4);
  });

  it("retargets smoothly mid-flight from current live Z (2 -> 8, interrupted to 4) without snap-back", () => {
    const walker = new CorridorWalker();
    const vocab = targetFor("/tu-vung");
    const notebooks = targetFor("/so-tay");
    const grammar = targetFor("/ngu-phap");

    walker.applyPlan(
      planCameraTransition(null, vocab, null, DESKTOP, false),
      1,
    );
    walker.applyPlan(
      planCameraTransition(
        vocab,
        notebooks,
        walker.getPositionZ(),
        DESKTOP,
        false,
      ),
      2,
    );

    // Walk partway until past Gate 5 (z < -42)
    while (walker.isMoving() && walker.getPositionZ() > -42) {
      walker.step(1 / 60);
    }
    const midZ = walker.getPositionZ();
    expect(midZ).toBeLessThan(-42);

    // Retarget to Gate 4 (/ngu-phap, stop z = -21.6) from live midZ (< -42)
    walker.applyPlan(
      planCameraTransition(notebooks, grammar, midZ, DESKTOP, false),
      3,
    );
    expect(walker.getPositionZ()).toBeCloseTo(midZ, 5);
    const firstStep = walker.step(1 / 60);
    expect(firstStep.z).toBeGreaterThanOrEqual(midZ);
    expect(firstStep.z).toBeLessThan(-21.6);

    while (walker.isMoving()) {
      walker.step(1 / 60);
    }
    expect(walker.getPositionZ()).toBeCloseTo(-21.6, 4);
    expect(walker.getJourneyId()).toBe(3);
  });

  it("clamps huge 10s idle wake and hidden-tab resume deltas so no intermediate gate is ever skipped", () => {
    const walker = new CorridorWalker();
    const home = targetFor("/");
    const settings = targetFor("/tai-khoan");

    walker.applyPlan(planCameraTransition(null, home, null, DESKTOP, false), 0);
    walker.applyPlan(
      planCameraTransition(
        home,
        settings,
        walker.getPositionZ(),
        DESKTOP,
        false,
      ),
      1,
    );

    // Simulate waking up after 10 seconds idle: frame 1 must barely leave +8.4m.
    const wakeStep = walker.step(10.0);
    expect(wakeStep.z).toBeGreaterThan(8.0);
    expect(wakeStep.crossedGates).toEqual([]);

    // Simulate returning from a 30-second hidden tab mid-walk: must clamp to 1/60s.
    for (let i = 0; i < 60; i += 1) {
      walker.step(1 / 60);
    }
    const beforeResumeZ = walker.getPositionZ();
    const resumedStep = walker.step(30.0, { resumedFromHidden: true });
    expect(Math.abs(resumedStep.z - beforeResumeZ)).toBeLessThan(0.35);

    // Finish walking and verify all 9 intermediate gates (1..9) were crossed in exact order before stopping in front of Gate 10.
    while (walker.isMoving()) {
      walker.step(1 / 60);
    }
    expect(walker.getCrossedGates()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("detects crossed gate planes accurately in both directions", () => {
    expect(detectCrossedGatePlanes(8.4, -1.2)).toEqual([0]);
    expect(detectCrossedGatePlanes(-11.6, -21.6)).toEqual([2]);
    expect(detectCrossedGatePlanes(-21.6, -11.6)).toEqual([2]);
    expect(detectCrossedGatePlanes(8.4, 8.4)).toEqual([]);
  });

  it("applies +15% bidirectional cruise speed via CORRIDOR_WALK_CONFIG without skipping gates at MAX_WALK_STEP_SEC", () => {
    expect(CORRIDOR_WALK_CONFIG.cruiseSpeedMultiplier).toBe(1.15);

    const pairs: Array<[string, string, number]> = [
      ["/tu-vung", "/kanji", 10],
      ["/tu-vung", "/luyen-de", 50],
      ["/", "/tai-khoan", 90],
      ["/tien-do", "/", 80],
    ];

    for (const [fromPath, toPath, expectedDist] of pairs) {
      const fwd = planCameraTransition(
        targetFor(fromPath),
        targetFor(toPath),
        null,
        DESKTOP,
        false,
      );
      const rev = planCameraTransition(
        targetFor(toPath),
        targetFor(fromPath),
        null,
        DESKTOP,
        false,
      );
      const baseline = computeWalkKinematics(expectedDist, 1.0);

      expect(fwd.distanceMeters).toBeCloseTo(expectedDist, 4);
      expect(rev.distanceMeters).toBeCloseTo(expectedDist, 4);
      expect(fwd.durationSec).toBeCloseTo(rev.durationSec, 5);
      expect(fwd.cruiseSpeedMps).toBeCloseTo(rev.cruiseSpeedMps, 5);
      expect(fwd.cruiseSpeedMps).toBeCloseTo(baseline.cruiseSpeedMps * 1.15, 5);
      expect(fwd.accelSec).toBeCloseTo(baseline.accelSec, 5);
      expect(fwd.decelSec).toBeCloseTo(baseline.decelSec, 5);
      expect(fwd.durationSec).toBeLessThan(baseline.durationSec);
    }

    // Long journeys speed up ~11.5–13% while adjacent 10m hops remain > 1.15s.
    const longBase = computeWalkKinematics(100, 1.0);
    const longBoost = computeWalkKinematics(100);
    const longReduction =
      (longBase.durationSec - longBoost.durationSec) / longBase.durationSec;
    expect(longReduction).toBeGreaterThan(0.115);
    expect(longReduction).toBeLessThan(0.14);

    const maxDistancePerFrame =
      MAX_WALK_STEP_SEC *
      CORRIDOR_WALK_CONFIG.maxSpeedMps *
      CORRIDOR_WALK_CONFIG.cruiseSpeedMultiplier;
    expect(maxDistancePerFrame).toBeLessThan(GATE_SPACING_M * 0.45);

    // Worst-case MAX_WALK_STEP_SEC frames still cross every gate plane in both directions.
    const walker = new CorridorWalker();
    const home = targetFor("/");
    const settings = targetFor("/tai-khoan");
    walker.applyPlan(planCameraTransition(null, home, null, DESKTOP, false), 0);
    walker.applyPlan(
      planCameraTransition(
        home,
        settings,
        walker.getPositionZ(),
        DESKTOP,
        false,
      ),
      1,
    );
    while (walker.isMoving()) {
      walker.step(MAX_WALK_STEP_SEC);
    }
    expect(walker.getCrossedGates()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);

    walker.applyPlan(
      planCameraTransition(
        settings,
        home,
        walker.getPositionZ(),
        DESKTOP,
        false,
      ),
      2,
    );
    while (walker.isMoving()) {
      walker.step(MAX_WALK_STEP_SEC);
    }
    expect(walker.getCrossedGates()).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0]);
    expect(walker.getPositionZ()).toBeCloseTo(ENTRANCE_OFFSET_Z, 4);
  });

  it("keeps resting eye height/FOV rock-solid on re-select, reload, and all 10 gate stops", () => {
    for (const gate of TORII_GATES) {
      const target = targetFor(gate.path);
      const expectedZ = gate.z + PRE_GATE_STOP_OFFSET_M;
      expect(computeGateStopZ(target)).toBeCloseTo(expectedZ, 5);

      const reloadPlan = planCameraTransition(
        null,
        target,
        null,
        DESKTOP,
        false,
      );
      expect(reloadPlan.kind).toBe("instant");
      expect(reloadPlan.toPose.position[1]).toBe(DESKTOP_EYE_Y);
      expect(reloadPlan.toPose.fov).toBe(DESKTOP_FOV);

      const reselectPlan = planCameraTransition(
        target,
        target,
        expectedZ,
        DESKTOP,
        false,
      );
      expect(reselectPlan.kind).toBe("instant");
      expect(reselectPlan.distanceMeters).toBe(0);
    }
  });

  it("tracks direction-aware passingGateIndex during reverse Gate 7 -> Gate 2 without jumping 10m early", () => {
    const walker = new CorridorWalker();
    const exam = targetFor("/luyen-de");
    const vocab = targetFor("/tu-vung");

    walker.applyPlan(planCameraTransition(null, exam, null, DESKTOP, false), 1);
    const startRes = walker.applyPlan(
      planCameraTransition(exam, vocab, walker.getPositionZ(), DESKTOP, false),
      2,
    );
    // Backing from Gate 7 (-51.6) approaches Gate 6 (-50), never falsely claiming Gate 7 (-60).
    expect(startRes.passingGateIndex).toBe(5);

    const observations: Array<{ z: number; passing: number; moving: boolean }> =
      [];
    while (walker.isMoving()) {
      const step = walker.step(1 / 60);
      observations.push({
        z: step.z,
        passing: step.passingGateIndex,
        moving: step.moving,
      });
    }

    // Between Gate 7 (-51.6) and Gate 6 (-50), passingGateIndex MUST be 5 (approaching Gate 6), never 6!
    const beforeGate6 = observations.filter(
      (o) => o.moving && o.z > -60 && o.z < -50.1,
    );
    expect(beforeGate6.length).toBeGreaterThan(0);
    for (const obs of beforeGate6) {
      expect(obs.passing).toBe(5);
    }

    // Between Gate 6 (-50) and Gate 5 (-40), passingGateIndex MUST stay 5 (Gate 6), never jumping early to 4!
    const between6And5 = observations.filter(
      (o) => o.moving && o.z > -50 && o.z < -40.1,
    );
    expect(between6And5.length).toBeGreaterThan(0);
    for (const obs of between6And5) {
      expect(obs.passing).toBe(5);
    }

    expect(walker.getCrossedGates()).toEqual([5, 4, 3, 2, 1]);
    expect(walker.getPositionZ()).toBeCloseTo(-1.6, 4);
    expect(walker.getPassingGateIndex()).toBe(1);
  });

  it("retargets mid-flight 2 -> 8 -> 4 at z=-15 as forward travel without snap-back", () => {
    const walker = new CorridorWalker();
    const vocab = targetFor("/tu-vung");
    const notebooks = targetFor("/so-tay");
    const grammar = targetFor("/ngu-phap");

    walker.applyPlan(
      planCameraTransition(null, vocab, null, DESKTOP, false),
      1,
    );
    walker.applyPlan(
      planCameraTransition(
        vocab,
        notebooks,
        walker.getPositionZ(),
        DESKTOP,
        false,
      ),
      2,
    );

    // Interrupt early at z ≈ -15 (still ahead of Gate 4 stop at -21.6)
    while (walker.isMoving() && walker.getPositionZ() > -15) {
      walker.step(1 / 60);
    }
    const midZ = walker.getPositionZ();
    expect(midZ).toBeLessThan(-14.5);
    expect(midZ).toBeGreaterThan(-20);

    const retargetPlan = planCameraTransition(
      notebooks,
      grammar,
      midZ,
      DESKTOP,
      false,
    );
    expect(retargetPlan.direction).toBe("forward");

    walker.applyPlan(retargetPlan, 3);
    const firstStep = walker.step(1 / 60);
    expect(firstStep.z).toBeLessThan(midZ);

    while (walker.isMoving()) {
      walker.step(1 / 60);
    }
    expect(walker.getCrossedGates()).toEqual([2]);
    expect(walker.getPositionZ()).toBeCloseTo(-21.6, 4);
    expect(walker.getPassingGateIndex()).toBe(3);
  });

  it("walks sequentially 1->10 and reverse 10->1 hop-by-hop with exact stop positions", () => {
    const walker = new CorridorWalker();
    walker.applyPlan(
      planCameraTransition(null, targetFor("/"), null, DESKTOP, false),
      0,
    );
    expect(walker.getPositionZ()).toBeCloseTo(ENTRANCE_OFFSET_Z, 4);

    // Forward 1 -> 2 -> ... -> 10 (each hop i-1 -> i crosses exactly gate plane i-1)
    for (let i = 1; i < TORII_GATES.length; i += 1) {
      const prev = targetFor(TORII_GATES[i - 1].path);
      const next = targetFor(TORII_GATES[i].path);
      const plan = planCameraTransition(
        prev,
        next,
        walker.getPositionZ(),
        DESKTOP,
        false,
      );
      expect(plan.direction).toBe("forward");
      walker.applyPlan(plan, i);
      while (walker.isMoving()) {
        walker.step(1 / 60);
      }
      expect(walker.getPositionZ()).toBeCloseTo(computeGateStopZ(next), 4);
      expect(walker.getPassingGateIndex()).toBe(i);
      expect(walker.getCrossedGates()).toEqual([i - 1]);
    }

    // Reverse 10 -> 9 -> ... -> 1 (each hop i+1 -> i crosses exactly gate plane i backward)
    for (let i = TORII_GATES.length - 2; i >= 0; i -= 1) {
      const prev = targetFor(TORII_GATES[i + 1].path);
      const next = targetFor(TORII_GATES[i].path);
      const plan = planCameraTransition(
        prev,
        next,
        walker.getPositionZ(),
        DESKTOP,
        false,
      );
      expect(plan.direction).toBe("backward");
      walker.applyPlan(plan, 20 - i);
      while (walker.isMoving()) {
        walker.step(1 / 60);
      }
      expect(walker.getPositionZ()).toBeCloseTo(computeGateStopZ(next), 4);
      expect(walker.getPassingGateIndex()).toBe(i);
      expect(walker.getCrossedGates()).toEqual([i]);
    }
  });
});
