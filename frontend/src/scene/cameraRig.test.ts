import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { placeView, runCameraTransition } from "./ToriiCorridorScene";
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
  scrollApproach,
  stepCameraDrift,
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

describe("camera drift", () => {
  it("walks up to gate 1 over one screen of scrolling and stops before it", () => {
    expect(scrollApproach("/", 0, 900)).toBe(0);
    expect(scrollApproach("/", 450, 900)).toBe(2);
    expect(scrollApproach("/", 5000, 900)).toBe(4);
    // Overscroll, and a stage that has no size yet.
    expect(scrollApproach("/", -80, 900)).toBe(0);
    expect(scrollApproach("/", 0, 0)).toBe(0);
  });

  it("moves half as far on list pages and never behind study or exam content", () => {
    for (const path of [
      "/kanji/tra-cuu",
      "/ngu-phap",
      "/ngu-phap/so-sanh",
      "/doc-hieu",
      "/tien-do",
      "/tai-khoan",
    ]) {
      expect(scrollApproach(path, 5000, 900), path).toBe(2);
      // The keys must be paths as the corridor reports them.
      expect(targetFor(path).pathname).toBe(path);
    }
    for (const path of [
      "/tu-vung",
      "/kanji",
      "/ngu-phap/te-iru",
      "/ngu-phap/kinh-ngu",
      "/doc-hieu/bai-1",
      "/tu-doc",
      "/so-tay",
      "/luyen-de",
      "/luyen-de/n4-1",
    ]) {
      expect(scrollApproach(path, 5000, 900), path).toBe(0);
    }
  });

  it("settles on the goal, then reports rest, at any frame rate", () => {
    for (const fps of [20, 60, 144]) {
      const drift = { x: 0, z: 0 };
      let frames = 0;
      while (stepCameraDrift(drift, 0.3, 4, 1 / fps)) frames++;
      expect(drift).toEqual({ x: 0.3, z: 4 });
      expect(frames / fps).toBeGreaterThan(0.8);
      expect(frames / fps).toBeLessThan(2.5);
      expect(stepCameraDrift(drift, 0.3, 4, 1 / fps)).toBe(false);
    }
  });
});

/** Moves the camera of a scene from page to page, one frame at a time. */
class Visitor {
  readonly walker = new CorridorWalker();
  readonly camera = new THREE.PerspectiveCamera();
  private path = "/";
  private journeyId = 0;
  private readonly refs = {
    prevTargetRef: { current: null },
    liveZRef: { current: null as number | null },
    lookAtVecRef: { current: new THREE.Vector3() },
    examLockedRef: { current: false },
    documentHiddenRef: { current: false },
    activeTimelineRef: { current: null },
    cameraMovingRef: { current: false },
    cameraProxyRef: {
      current: {
        x: 0,
        y: 0,
        z: 0,
        lookX: 0,
        lookY: 0,
        lookZ: 0,
        fov: 0,
        fade: 0,
      },
    },
  };

  constructor(path: string, screens = 0) {
    this.path = path;
    this.bind(0);
    this.scroll(() => screens);
  }

  /** The effect of the scene, which also runs when only the window changes. */
  bind(screens: number, viewport = DESKTOP) {
    runCameraTransition({
      ...this.refs,
      target: targetFor(this.path),
      viewport,
      reducedMotion: false,
      camera: this.camera,
      invalidate: () => {},
      walker: this.walker,
      journeyId: this.journeyId,
      scrolled: scrollApproach(this.path, screens * 900, 900),
    });
  }

  /** `screens` is how far the new page has scrolled at each frame. */
  go(
    path: string,
    screens: (frame: number) => number = () => 0,
    { fps = 60, frames = 5 * fps } = {},
  ) {
    const { z } = this.camera.position;
    this.path = path;
    this.journeyId++;
    this.bind(screens(0));
    // Only the frames after it move the view.
    expect(this.camera.position.z).toBeCloseTo(z);
    return [this.look(), ...this.scroll(screens, { fps, frames })];
  }

  scroll(
    screens: (frame: number) => number,
    { fps = 60, frames = 5 * fps } = {},
  ) {
    return Array.from({ length: frames }, (_, frame) => {
      this.walker.driftTo(
        scrollApproach(this.path, screens(frame) * 900, 900),
        1 / fps,
      );
      if (this.walker.isMoving())
        this.refs.liveZRef.current = this.walker.step(1 / fps).z;
      placeView(this.camera, this.walker, this.refs.lookAtVecRef.current);
      return this.look();
    });
  }

  private look() {
    return {
      z: this.camera.position.z,
      moving: this.walker.isMoving(),
      passing: this.walker.getPassingGateIndex(),
      crossed: [...this.walker.getCrossedGates()],
    };
  }
}

describe("journeys between scrolled pages", () => {
  it.each([0, 17, 50, 100, 170])(
    "goes straight back to a home page whose scroll returns after %i ms",
    (restored) => {
      for (const fps of [20, 60, 144]) {
        const zs = new Visitor("/tu-vung")
          .go("/", (frame) => (frame * 1000 >= restored * fps ? 1 : 0), { fps })
          .map((f) => f.z);
        expect(zs[0]).toBeCloseTo(-1.6);
        expect(zs.at(-1)).toBeCloseTo(4.4);
        expect(zs[0] - Math.min(...zs)).toBeLessThan(0.05);
        expect(Math.max(...zs) - 4.4).toBeLessThan(0.05);
        // No frame moves further than a walk at cruise speed could.
        for (let i = 1; i < zs.length; i++)
          expect(Math.abs(zs[i] - zs[i - 1])).toBeLessThan(20 / fps);
      }
    },
  );

  it.each([
    ["/tu-vung", "/", 1],
    ["/", "/ngu-phap", 1],
    ["/tien-do", "/ngu-phap", 0.5],
  ])("reports a gate in the frame the view passes it, %s to %s", (a, b, n) => {
    const frames = new Visitor(a).go(b, (frame) => (frame > 20 ? n : 0));
    const passed: number[] = [];
    for (let i = 1; i < frames.length; i++) {
      const { z, moving, passing, crossed } = frames[i];
      passed.push(...detectCrossedGatePlanes(frames[i - 1].z, z));
      expect(crossed, `frame ${i}`).toEqual(passed);
      if (moving && passed.length > 0) expect(passing).toBe(passed.at(-1));
    }
    expect(passed.length).toBeGreaterThan(0);
  });

  it("keeps the marker on the gate it turns back from, a step before it", () => {
    const fps = 90;
    const out = new Visitor("/").go("/tu-vung", undefined, { fps });
    const last = out.findLastIndex((f) => f.z > 0);
    expect(out[last].z).toBeLessThan(0.05);

    const visitor = new Visitor("/");
    visitor.go("/tu-vung", undefined, { fps, frames: last });
    for (const { passing, crossed } of visitor.go("/", undefined, { fps })) {
      expect(passing).toBe(0);
      expect(crossed).toEqual([]);
    }
  });

  it.each([
    ["/ngu-phap", "/ngu-phap/te-iru", "/ngu-phap/ta-koto-ga-aru", 3],
    ["/doc-hieu", "/doc-hieu/bai-1", "/doc-hieu/bai-2", 4],
  ])(
    "opens an item of a scrolled %s without a step back",
    (list, a, b, gate) => {
      const visitor = new Visitor(list, 1);
      const from = visitor.camera.position.z;
      for (const path of [a, b]) {
        for (const f of visitor.go(path)) {
          expect(f.z).toBeCloseTo(from);
          expect(f.passing).toBe(gate);
        }
      }
      // Back to the same place in the list, then on to another gate.
      for (const f of visitor.go(list, () => 1)) {
        expect(f.z).toBeCloseTo(from);
        expect(f.passing).toBe(gate);
      }
      expect(visitor.go("/so-tay").at(-1)?.z).toBeCloseTo(-61.6);
    },
  );

  it.each([1, 5, 20, 30])(
    "opens another item %i frames after Back without a step back",
    (frames) => {
      const visitor = new Visitor("/ngu-phap", 1);
      visitor.go("/ngu-phap/te-iru");
      for (const f of [
        ...visitor.go("/ngu-phap", () => 1, { frames }),
        ...visitor.go("/ngu-phap/ta-koto-ga-aru"),
      ]) {
        expect(f.z).toBeCloseTo(-23.6);
        // A view that stands still is no journey, or it would be judged as one.
        expect(f.moving).toBe(false);
      }
    },
  );

  it("lets go of a list inside a list once its items are closed", () => {
    const list = "/ngu-phap/so-sanh";
    const item = `${list}/wa-ga`;
    const visitor = new Visitor(list, 1);
    expect(visitor.camera.position.z).toBeCloseTo(-24.8);
    for (const f of [...visitor.go(item), ...visitor.go(list, () => 1)])
      expect(f.z).toBeCloseTo(-24.8);
    expect(visitor.scroll(() => 0).at(-1)?.z).toBeCloseTo(-22.8);

    // The same through a link, which opens the list at its top.
    visitor.scroll(() => 1);
    visitor.go(item);
    expect(visitor.go(list).at(-1)?.z).toBeCloseTo(-22.8);
  });

  it("follows the scroll of a list opened from another scrolled list", () => {
    const frames = new Visitor("/ngu-phap", 1).go("/ngu-phap/so-sanh");
    expect(frames.at(-1)?.z).toBeCloseTo(-22.8);
    for (let i = 1; i < frames.length; i++)
      expect(frames[i].z).toBeGreaterThanOrEqual(frames[i - 1].z);
    for (const { passing, crossed } of frames) {
      expect(passing).toBe(3);
      expect(crossed).toEqual([]);
    }
  });

  it.each([300, 500])(
    "lets go of a list that was left %i ms into its drift",
    (ms) => {
      for (const fps of [20, 60, 144]) {
        const visitor = new Visitor("/ngu-phap/so-sanh", 1);
        visitor.scroll(() => 0.1, { fps, frames: (ms * fps) / 1000 });
        visitor.go("/ngu-phap/kinh-ngu");
        visitor.go("/ngu-phap/so-sanh", () => 0.1);
        expect(visitor.scroll(() => 0).at(-1)?.z).toBeCloseTo(-22.8);
      }
    },
  );

  it.each([0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 0.9])(
    "lets go of a list that was scrolled by %f screens when it returns there",
    (screens) => {
      const visitor = new Visitor("/ngu-phap/so-sanh", screens);
      visitor.go("/ngu-phap/kinh-ngu");
      visitor.go("/ngu-phap/so-sanh", () => screens);
      expect(visitor.scroll(() => 0).at(-1)?.z).toBeCloseTo(-22.8);
    },
  );

  it("goes on from the same place when a journey is planned anew halfway", () => {
    const visitor = new Visitor("/");
    visitor.go("/ngu-phap", () => 1, { frames: 150 });
    expect(visitor.walker.isMoving()).toBe(true);
    // Two changes of page in one batch end at the page the walk already heads for.
    expect(visitor.go("/ngu-phap", () => 1).at(-1)?.z).toBeCloseTo(-23.6);
  });

  it("stays where the page has scrolled to when the window changes", () => {
    const visitor = new Visitor("/ngu-phap", 1);
    visitor.bind(1, PORTRAIT_MOBILE);
    expect(visitor.camera.position.z).toBeCloseTo(-23.6);
  });

  it("forgets on the next journey how the mouse leaned the home view", () => {
    const visitor = new Visitor("/");
    visitor.walker.lean = -0.3;
    visitor.scroll(() => 0);
    expect(visitor.camera.position.x).toBeCloseTo(-0.3);
    for (const path of ["/tu-vung", "/"]) {
      visitor.go(path);
      expect(visitor.camera.position.x).toBe(0);
    }
  });

  it("steps in from a list at its top, and never lights the gate behind", () => {
    const visitor = new Visitor("/ngu-phap");
    expect(visitor.go("/ngu-phap/te-iru").at(-1)?.z).toBeCloseTo(-22.8);
    const back = visitor.go("/ngu-phap");
    expect(back.at(-1)?.z).toBeCloseTo(-21.6);
    expect(new Set(back.map((f) => f.passing))).toEqual(new Set([3]));
  });

  it.each([
    ["/ngu-phap/te-iru", "/ngu-phap/so-sanh", 2],
    ["/khong-co-trang", "/", 4],
  ])("eases to the scroll of a page at the same stop, %s to %s", (a, b, m) => {
    const zs = new Visitor(a).go(b, () => 1).map((f) => f.z);
    for (let i = 1; i < zs.length; i++)
      expect(Math.abs(zs[i] - zs[i - 1])).toBeLessThan(0.4);
    expect(zs[0] - (zs.at(-1) ?? 0)).toBeCloseTo(m);
  });
});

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
