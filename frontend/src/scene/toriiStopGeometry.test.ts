import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { runCameraTransition } from "./ToriiCorridorScene";
import {
  CorridorWalker,
  DESKTOP_EYE_Y,
  DESKTOP_FOV,
  DESKTOP_LOOK_AHEAD_M,
  DESKTOP_LOOK_Y,
  PLAQUE_OUTER_BOTTOM_Y,
  PLAQUE_OUTER_FRONT_Z_OFFSET,
  PLAQUE_OUTER_TOP_Y,
  PORTRAIT_EYE_Y,
  PORTRAIT_FOV,
  PORTRAIT_LOOK_AHEAD_M,
  PORTRAIT_LOOK_Y,
  computeGateStopZ,
  computeRestingPose,
  createViewportProfile,
  planCameraTransition,
  resolveDesktopLookY,
} from "./cameraRig";
import {
  TORII_GATES,
  resolveAheadGateIndex,
  resolveCorridorHudInfo,
  resolveCorridorTarget,
} from "./corridorMap";
import {
  getCorridorRouteSnapshot,
  resetCorridorRouteStoreForTests,
  setCorridorPathname,
  setCorridorWebGLActive,
  syncCorridorJourneyProgress,
} from "./corridorRouteStore";

/**
 * Independent ground-truth specification table (Section 3 & Section 6).
 * Expected gate numbers, characters, Vietnamese labels, and plane Z values
 * are declared literally here — never computed from the functions under test.
 */
const SPEC_GATES = [
  {
    number: 1,
    index: 0,
    path: "/",
    labelVi: "Trang chủ",
    hengaku: "入口",
    planeZ: 0,
  },
  {
    number: 2,
    index: 1,
    path: "/tu-vung",
    labelVi: "Từ vựng",
    hengaku: "語",
    planeZ: -10,
  },
  {
    number: 3,
    index: 2,
    path: "/kanji",
    labelVi: "Kanji",
    hengaku: "漢",
    planeZ: -20,
  },
  {
    number: 4,
    index: 3,
    path: "/ngu-phap",
    labelVi: "Ngữ pháp",
    hengaku: "文",
    planeZ: -30,
  },
  {
    number: 5,
    index: 4,
    path: "/doc-hieu",
    labelVi: "Đọc hiểu",
    hengaku: "読",
    planeZ: -40,
  },
  {
    number: 6,
    index: 5,
    path: "/tu-doc",
    labelVi: "Tự đọc",
    hengaku: "自",
    planeZ: -50,
  },
  {
    number: 7,
    index: 6,
    path: "/luyen-de",
    labelVi: "Luyện đề",
    hengaku: "試",
    planeZ: -60,
  },
  {
    number: 8,
    index: 7,
    path: "/so-tay",
    labelVi: "Sổ tay",
    hengaku: "帳",
    planeZ: -70,
  },
  {
    number: 9,
    index: 8,
    path: "/tien-do",
    labelVi: "Tiến độ",
    hengaku: "進",
    planeZ: -80,
  },
  {
    number: 10,
    index: 9,
    path: "/tai-khoan",
    labelVi: "Cài đặt",
    hengaku: "設",
    planeZ: -90,
  },
] as const;

const DESKTOP = createViewportProfile(1917, 967);
const EPSILON_M = 0.5;

/** Independent plane-crossing detector using literal SPEC_GATES coordinates. */
function independentCrossedGates(prevZ: number, nextZ: number): number[] {
  const crossed: number[] = [];
  if (nextZ < prevZ) {
    for (const g of SPEC_GATES) {
      if (prevZ > g.planeZ && nextZ <= g.planeZ) {
        crossed.push(g.number);
      }
    }
  } else if (nextZ > prevZ) {
    for (let i = SPEC_GATES.length - 1; i >= 0; i -= 1) {
      const g = SPEC_GATES[i];
      if (prevZ < g.planeZ && nextZ >= g.planeZ) {
        crossed.push(g.number);
      }
    }
  }
  return crossed;
}

/** Independent first-gate-ahead lookup along -Z from cameraZ. */
function independentFirstGateAhead(cameraZ: number) {
  for (const g of SPEC_GATES) {
    if (g.planeZ < cameraZ - 0.05) return g;
  }
  return null;
}

function expectedCrossedSequence(fromNum: number, toNum: number): number[] {
  const out: number[] = [];
  if (fromNum < toNum) {
    for (let g = fromNum; g <= toNum - 1; g += 1) out.push(g);
  } else if (fromNum > toNum) {
    for (let g = fromNum - 1; g >= toNum; g -= 1) out.push(g);
  }
  return out;
}

function walkToArrival(
  walker: CorridorWalker,
  fromPath: string,
  toPath: string,
) {
  const fromTarget = resolveCorridorTarget(fromPath);
  const toTarget = resolveCorridorTarget(toPath);
  if (!fromTarget || !toTarget) {
    throw new Error(`Invalid route target: ${fromPath} -> ${toPath}`);
  }
  const initPlan = planCameraTransition(null, fromTarget, null, DESKTOP, true);
  walker.applyPlan(initPlan, 1);

  const plan = planCameraTransition(
    fromTarget,
    toTarget,
    walker.getPositionZ(),
    DESKTOP,
    false,
  );
  walker.applyPlan(plan, 2);

  const crossedBySamples: number[] = [];
  let minZ = walker.getPositionZ();
  let maxZ = walker.getPositionZ();
  let prevZ = walker.getPositionZ();

  for (let frame = 0; frame < 900 && walker.isMoving(); frame += 1) {
    const res = walker.step(1 / 60);
    crossedBySamples.push(...independentCrossedGates(prevZ, res.z));
    if (res.z < minZ) minZ = res.z;
    if (res.z > maxZ) maxZ = res.z;
    prevZ = res.z;
  }

  expect(walker.isMoving()).toBe(false);
  return {
    startZ: plan.fromPose.position[2],
    endZ: walker.getPositionZ(),
    endPose: walker.getCurrentPose(),
    minZ,
    maxZ,
    crossedBySamples,
    crossedByWalker: walker.getCrossedGates().map((idx) => idx + 1),
  };
}

describe("Torii 10-gate pre-gate stop invariants & 100-pair transition matrix", () => {
  it("places every Gate n (1..10) strictly before G[n] and after G[n-1], facing plaque n", () => {
    for (const spec of SPEC_GATES) {
      const target = resolveCorridorTarget(spec.path);
      expect(target).not.toBeNull();
      if (!target) continue;

      const stopZ = computeGateStopZ(target);
      // Travel coordinate s = -z increases from Gate 1 (0) to Gate 10 (90).
      const sStop = -stopZ;
      const gCurrent = -spec.planeZ;

      expect(sStop).toBeLessThan(gCurrent - EPSILON_M);
      if (spec.number > 1) {
        const gPrev = -SPEC_GATES[spec.index - 1].planeZ;
        expect(sStop).toBeGreaterThan(gPrev + EPSILON_M);
      }

      const ahead = independentFirstGateAhead(stopZ);
      expect(ahead?.number).toBe(spec.number);
      expect(ahead?.hengaku).toBe(spec.hengaku);
      expect(resolveAheadGateIndex(stopZ)).toBe(spec.index);
      expect(TORII_GATES[spec.index].hengaku).toBe(spec.hengaku);
      expect(TORII_GATES[spec.index].z).toBe(spec.planeZ);
    }
  });

  it("keeps detail routes strictly between G[n-1] and G[n] without crossing Gate n", () => {
    for (const detailPath of [
      "/kanji/tra-cuu",
      "/ngu-phap/N4-01",
      "/doc-hieu/passage-1",
      "/gioi-thieu",
    ]) {
      const target = resolveCorridorTarget(detailPath);
      expect(target).not.toBeNull();
      if (!target) continue;

      const spec = SPEC_GATES[target.gateIndex];
      const stopZ = computeGateStopZ(target);
      const sStop = -stopZ;
      const gCurrent = -spec.planeZ;
      expect(sStop).toBeLessThan(gCurrent - EPSILON_M);
      if (spec.number > 1) {
        const gPrev = -SPEC_GATES[spec.index - 1].planeZ;
        expect(sStop).toBeGreaterThan(gPrev + EPSILON_M);
      }
      expect(independentFirstGateAhead(stopZ)?.hengaku).toBe(spec.hengaku);
    }
  });

  it("passes all 100 ordered pairs (i -> j) with exact gate-plane crossings and zero overshoot", () => {
    const walker = new CorridorWalker();
    let checkedPairs = 0;

    for (const fromSpec of SPEC_GATES) {
      for (const toSpec of SPEC_GATES) {
        const expected = expectedCrossedSequence(
          fromSpec.number,
          toSpec.number,
        );
        const run = walkToArrival(walker, fromSpec.path, toSpec.path);

        expect(run.crossedBySamples).toEqual(expected);
        expect(run.crossedByWalker).toEqual(expected);

        // Zero overshoot past destination stop Z.
        if (fromSpec.number < toSpec.number) {
          expect(run.minZ).toBeGreaterThanOrEqual(run.endZ - 1e-4);
        } else if (fromSpec.number > toSpec.number) {
          expect(run.maxZ).toBeLessThanOrEqual(run.endZ + 1e-4);
        } else {
          expect(run.endZ).toBeCloseTo(run.startZ, 5);
        }

        // First gate visible ahead at rest MUST be destination gate `toSpec`.
        const ahead = independentFirstGateAhead(run.endZ);
        expect(ahead?.number).toBe(toSpec.number);
        expect(ahead?.hengaku).toBe(toSpec.hengaku);

        // Stride bob returns strictly to 0 at rest.
        expect(run.endPose.position[1]).toBeCloseTo(DESKTOP_EYE_Y, 5);
        expect(run.endPose.lookAt[1]).toBeCloseTo(
          resolveDesktopLookY(DESKTOP.height),
          5,
        );
        checkedPairs += 1;
      }
    }

    expect(checkedPairs).toBe(100);
  });

  it("produces accurate resting HUD labels pointing to the gate standing ahead for all 10 stops", () => {
    for (const spec of SPEC_GATES) {
      const target = resolveCorridorTarget(spec.path);
      expect(target).not.toBeNull();
      if (!target) continue;
      const stopZ = computeGateStopZ(target);

      const hud = resolveCorridorHudInfo(spec.index, spec.index, "idle", stopZ);
      expect(hud.primaryLabel).toBe(
        `Cổng ${spec.number} · ${spec.hengaku} · ${spec.labelVi}`,
      );
      expect(hud.aheadGate?.number).toBe(spec.number);
      expect(hud.aheadGate?.hengaku).toBe(spec.hengaku);
      expect(hud.secondaryLabel).toBe(
        `Trước mặt: Cổng ${spec.number} · ${spec.hengaku}`,
      );
      expect(hud.secondaryLabel).not.toContain("Cổng kế phía trước");
      expect(hud.secondaryLabel).not.toBe("Cuối hành lang");
    }
  });

  it("never reports Gate 1 during 2 -> 3 or Gate 10 during 10 -> 1 while traveling (F3)", () => {
    const walker = new CorridorWalker();
    const vocab = resolveCorridorTarget("/tu-vung")!;
    const kanji = resolveCorridorTarget("/kanji")!;
    walker.applyPlan(planCameraTransition(null, vocab, null, DESKTOP, true), 1);
    const start2to3 = walker.applyPlan(
      planCameraTransition(vocab, kanji, walker.getPositionZ(), DESKTOP, false),
      2,
    );
    expect(start2to3.passingGateIndex).toBe(1);
    expect(
      resolveCorridorHudInfo(
        2,
        start2to3.passingGateIndex,
        "traveling",
        start2to3.z,
      ).secondaryLabel,
    ).toBe("Đang qua Cổng 2 · 語");

    while (walker.isMoving()) {
      const step = walker.step(1 / 60);
      if (step.moving) {
        expect(step.passingGateIndex).not.toBe(0);
      }
    }

    const account = resolveCorridorTarget("/tai-khoan")!;
    const home = resolveCorridorTarget("/")!;
    walker.applyPlan(
      planCameraTransition(null, account, null, DESKTOP, true),
      3,
    );
    const start10to1 = walker.applyPlan(
      planCameraTransition(
        account,
        home,
        walker.getPositionZ(),
        DESKTOP,
        false,
      ),
      4,
    );
    expect(start10to1.passingGateIndex).toBe(8);
    expect(
      resolveCorridorHudInfo(
        0,
        start10to1.passingGateIndex,
        "traveling",
        start10to1.z,
      ).secondaryLabel,
    ).toBe("Đang qua Cổng 9 · 進");

    while (walker.isMoving()) {
      const step = walker.step(1 / 60);
      if (step.moving) {
        expect(step.passingGateIndex).not.toBe(9);
      }
    }
  });

  it("keeps the full 0.815 m GLB outer plaque rim clear across all desktop heights (720..1080) and mobile 360x800 (F2 / M2)", () => {
    const vocab = resolveCorridorTarget("/tu-vung")!;
    const distM = 8.4 - PLAQUE_OUTER_FRONT_Z_OFFSET;

    const projectOuterY = (
      eyeY: number,
      lookY: number,
      lookAhead: number,
      fovDeg: number,
      h: number,
    ) => {
      const pitch = Math.atan2(lookY - eyeY, lookAhead);
      const tanHalf = Math.tan((fovDeg * Math.PI) / 180 / 2);
      const py = (wy: number) =>
        (0.5 -
          (Math.tan(Math.atan2(wy - eyeY, distM) - pitch) / tanHalf) * 0.5) *
        h;
      return {
        topPx: py(PLAQUE_OUTER_TOP_Y),
        bottomPx: py(PLAQUE_OUTER_BOTTOM_Y),
      };
    };

    for (const h of [720, 800, 899, 900, 901, 967, 1020, 1080]) {
      const pose = computeRestingPose(vocab, createViewportProfile(1280, h));
      expect(pose.lookAt[1]).toBe(resolveDesktopLookY(h));
      const box = projectOuterY(
        DESKTOP_EYE_Y,
        pose.lookAt[1],
        DESKTOP_LOOK_AHEAD_M,
        DESKTOP_FOV,
        h,
      );
      expect(
        box.topPx,
        `desktop h=${h} top clears 106px header`,
      ).toBeGreaterThan(108);
      expect(
        box.bottomPx,
        `desktop h=${h} bottom clears 220px card`,
      ).toBeLessThan(219);
    }

    const mobPose = computeRestingPose(vocab, createViewportProfile(360, 800));
    expect(mobPose.lookAt[1]).toBe(PORTRAIT_LOOK_Y);
    const mobBox = projectOuterY(
      PORTRAIT_EYE_Y,
      mobPose.lookAt[1],
      PORTRAIT_LOOK_AHEAD_M,
      PORTRAIT_FOV,
      800,
    );
    expect(mobBox.topPx).toBeGreaterThan(111);
    expect(mobBox.bottomPx).toBeLessThan(186);
  });

  it("keeps HUD passingGateIndex strictly monotonic across all 90 non-trivial (i -> j) journeys at 60 FPS (M1)", () => {
    const walker = new CorridorWalker();
    let journeyId = 1;

    for (const from of SPEC_GATES) {
      const fromTarget = resolveCorridorTarget(from.path)!;
      for (const to of SPEC_GATES) {
        if (from.index === to.index) continue;
        const toTarget = resolveCorridorTarget(to.path)!;

        walker.applyPlan(
          planCameraTransition(null, fromTarget, null, DESKTOP, true),
          journeyId++,
        );
        const start = walker.applyPlan(
          planCameraTransition(
            fromTarget,
            toTarget,
            walker.getPositionZ(),
            DESKTOP,
            false,
          ),
          journeyId++,
        );

        const seq: number[] = [start.passingGateIndex];
        let safety = 0;
        while (walker.isMoving() && safety < 2000) {
          safety += 1;
          const step = walker.step(1 / 60);
          if (step.moving) {
            if (seq[seq.length - 1] !== step.passingGateIndex) {
              seq.push(step.passingGateIndex);
            }
          }
        }

        if (to.index > from.index) {
          for (let k = 1; k < seq.length; k += 1) {
            expect(
              seq[k],
              `Forward ${from.number}->${to.number} flickered: [${seq.join(",")}]`,
            ).toBeGreaterThan(seq[k - 1]);
          }
          expect(seq[0]).toBe(from.index);
          expect(seq[seq.length - 1]).toBe(to.index - 1);
        } else {
          for (let k = 1; k < seq.length; k += 1) {
            expect(
              seq[k],
              `Backward ${from.number}->${to.number} flickered: [${seq.join(",")}]`,
            ).toBeLessThan(seq[k - 1]);
          }
          expect(seq[0]).toBe(from.index - 1);
          expect(seq[seq.length - 1]).toBe(to.index);
        }
      }
    }
  });

  it("keeps walker and store synchronized on same-batch rapid retarget 1 -> 2 -> (3, 2) (F4)", () => {
    resetCorridorRouteStoreForTests("/");
    setCorridorWebGLActive(true);

    const walker = new CorridorWalker();
    const prevTargetRef = {
      current: null as ReturnType<typeof resolveCorridorTarget>,
    };
    const liveZRef = { current: null as number | null };
    const camera = new THREE.PerspectiveCamera(52, 1917 / 967, 0.1, 300);
    const lookAtVecRef = { current: new THREE.Vector3() };
    const cameraProxyRef = {
      current: {
        x: 0,
        y: DESKTOP_EYE_Y,
        z: 8.4,
        lookX: 0,
        lookY: DESKTOP_LOOK_Y,
        lookZ: 8.4 - 24,
        fov: 52,
        fade: 0,
      },
    };
    const activeTimelineRef = { current: null };
    const cameraMovingRef = { current: false };
    const examLockedRef = { current: false };
    const documentHiddenRef = { current: false };

    const bind = () => {
      const snap = getCorridorRouteSnapshot();
      const target = resolveCorridorTarget(snap.pathname)!;
      runCameraTransition({
        prevTargetRef,
        target,
        liveZRef,
        viewport: DESKTOP,
        reducedMotion: false,
        examLockedRef,
        documentHiddenRef,
        activeTimelineRef,
        cameraMovingRef,
        cameraProxyRef,
        lookAtVecRef,
        camera,
        invalidate: () => {},
        walker,
        journeyId: snap.journeyId,
      });
    };

    bind();
    setCorridorPathname("/tu-vung");
    bind();
    for (let i = 0; i < 10 && walker.isMoving(); i += 1) {
      const step = walker.step(1 / 60);
      liveZRef.current = step.z;
      syncCorridorJourneyProgress({
        journeyId: step.journeyId,
        phase: step.phase,
        passingGateIndex: step.passingGateIndex,
        cameraZ: step.z,
        crossedGates: step.crossedGates,
      });
    }

    // Two route mutations in the same render batch (2 -> 3 -> 2) before scene effect runs.
    setCorridorPathname("/kanji");
    setCorridorPathname("/tu-vung");
    bind();

    for (let i = 0; i < 500 && walker.isMoving(); i += 1) {
      const step = walker.step(1 / 60);
      liveZRef.current = step.z;
      syncCorridorJourneyProgress({
        journeyId: step.journeyId,
        phase: step.phase,
        passingGateIndex: step.passingGateIndex,
        cameraZ: step.z,
        crossedGates: step.crossedGates,
      });
    }

    const finalSnap = getCorridorRouteSnapshot();
    expect(walker.getPositionZ()).toBeCloseTo(-1.6, 4);
    expect(walker.getPhase()).toBe("idle");
    expect(walker.getJourneyId()).toBe(finalSnap.journeyId);
    expect(finalSnap.travelPhase).toBe("idle");
    expect(finalSnap.contentVisible).toBe(true);
  });

  it("updates camera lookY immediately when viewport resizes mid-flight without resetting the walk (M3)", () => {
    const walker = new CorridorWalker();
    const prevTargetRef = {
      current: null as ReturnType<typeof resolveCorridorTarget>,
    };
    const liveZRef = { current: null as number | null };
    const camera = new THREE.PerspectiveCamera(52, 1280 / 800, 0.1, 300);
    const lookAtVecRef = { current: new THREE.Vector3() };
    const cameraProxyRef = {
      current: {
        x: 0,
        y: DESKTOP_EYE_Y,
        z: 8.4,
        lookX: 0,
        lookY: resolveDesktopLookY(800),
        lookZ: 8.4 - 24,
        fov: 52,
        fade: 0,
      },
    };
    const activeTimelineRef = { current: null };
    const cameraMovingRef = { current: false };
    const examLockedRef = { current: false };
    const documentHiddenRef = { current: false };

    const compactVp = createViewportProfile(1280, 800);
    const standardVp = createViewportProfile(1917, 967);
    const home = resolveCorridorTarget("/")!;
    const account = resolveCorridorTarget("/tai-khoan")!;

    runCameraTransition({
      prevTargetRef,
      target: home,
      liveZRef,
      viewport: compactVp,
      reducedMotion: true,
      examLockedRef,
      documentHiddenRef,
      activeTimelineRef,
      cameraMovingRef,
      cameraProxyRef,
      lookAtVecRef,
      camera,
      invalidate: () => {},
      walker,
      journeyId: 1,
    });

    runCameraTransition({
      prevTargetRef,
      target: account,
      liveZRef,
      viewport: compactVp,
      reducedMotion: false,
      examLockedRef,
      documentHiddenRef,
      activeTimelineRef,
      cameraMovingRef,
      cameraProxyRef,
      lookAtVecRef,
      camera,
      invalidate: () => {},
      walker,
      journeyId: 2,
    });

    // Advance mid-flight (past Gate 1 and Gate 2) at 1280x800 (lookY = 3.0).
    for (let i = 0; i < 60 && walker.isMoving(); i += 1) {
      const step = walker.step(1 / 60);
      liveZRef.current = step.z;
    }
    const zBeforeResize = walker.getPositionZ();
    const crossedBeforeResize = [...walker.getCrossedGates()];
    expect(walker.isMoving()).toBe(true);
    expect(crossedBeforeResize.length).toBeGreaterThan(0);

    // Resize viewport mid-flight from 1280x800 -> 1917x967 (same target + same journeyId).
    runCameraTransition({
      prevTargetRef,
      target: account,
      liveZRef,
      viewport: standardVp,
      reducedMotion: false,
      examLockedRef,
      documentHiddenRef,
      activeTimelineRef,
      cameraMovingRef,
      cameraProxyRef,
      lookAtVecRef,
      camera,
      invalidate: () => {},
      walker,
      journeyId: 2,
    });

    // Must preserve Z progress, journeyId, and crossedGates while immediately adopting standard lookY.
    expect(walker.isMoving()).toBe(true);
    expect(walker.getPositionZ()).toBeCloseTo(zBeforeResize, 6);
    expect(camera.position.z).toBeCloseTo(zBeforeResize, 6);
    expect(walker.getJourneyId()).toBe(2);
    expect(walker.getCrossedGates()).toEqual(crossedBeforeResize);
    expect(cameraProxyRef.current.lookY).toBe(resolveDesktopLookY(967));

    let lastStep = walker.step(1 / 60);
    while (walker.isMoving()) {
      lastStep = walker.step(1 / 60);
    }
    expect(lastStep.z).toBeCloseTo(-81.6, 4);
    expect(lastStep.lookY).toBe(resolveDesktopLookY(967));
  });
});
