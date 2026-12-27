import { resolveQualityTier } from "@/core/motion";
import { describe, expect, it } from "vitest";
import type { QualityEnvironment, QualityPreference } from "./corridorTypes";
import {
  MAX_AUTO_QUALITY_STEP,
  QUALITY_LADDER,
  resolveQualityBudget,
} from "./qualityTier";

const DESKTOP_ENV: QualityEnvironment = {
  isMobile: false,
  osReduced: false,
  webglSupported: true,
  deviceMemoryGb: 8,
};

const MOBILE_ENV: QualityEnvironment = {
  isMobile: true,
  osReduced: false,
  webglSupported: true,
  deviceMemoryGb: 4,
};

describe("qualityTier", () => {
  it("forces static2d with allowWebGL=false when osReduced, motionReduced, pref=static2d, webglSupported=false, or lowPerf", () => {
    const cases = [
      resolveQualityBudget("high", { ...DESKTOP_ENV, osReduced: true }),
      resolveQualityBudget("high", { ...DESKTOP_ENV, motionReduced: true }),
      resolveQualityBudget("static2d", DESKTOP_ENV),
      resolveQualityBudget("auto", { ...DESKTOP_ENV, webglSupported: false }),
      resolveQualityBudget("high", { ...DESKTOP_ENV, lowPerf: true }),
    ];

    for (const budget of cases) {
      expect(budget.tier).toBe("static2d");
      expect(budget.allowWebGL).toBe(false);
      expect(budget.petals).toBe(false);
      expect(budget.petalCount).toBe(0);
      expect(budget.nearGate).toBe(false);
      expect(budget.stonePath).toBe(false);
      expect(budget.contactShadows).toBe(false);
    }
  });

  it("steps desktop auto through granular steps 0..5", () => {
    expect(QUALITY_LADDER).toEqual(["high", "balanced", "eco", "static2d"]);
    expect(MAX_AUTO_QUALITY_STEP).toBe(5);

    const step0 = resolveQualityBudget("auto", DESKTOP_ENV, 0);
    expect(step0.tier).toBe("high");
    expect(step0.allowWebGL).toBe(true);
    expect(step0.dpr).toEqual([1, 2]);
    expect(step0.textureTier).toBe("stone-2k");
    expect(step0.petals).toBe(true);
    expect(step0.petalCount).toBeGreaterThan(28);
    expect(step0.dynamicShadows).toBe(true);
    expect(step0.secondaryShadows).toBe(true);

    const step1 = resolveQualityBudget("auto", DESKTOP_ENV, 1);
    expect(step1.tier).toBe("balanced");
    expect(step1.allowWebGL).toBe(true);
    expect(step1.petals).toBe(true);
    expect(step1.petalCount).toBe(28);
    expect(step1.dynamicShadows).toBe(true);
    expect(step1.secondaryShadows).toBe(false);

    const step2 = resolveQualityBudget("auto", DESKTOP_ENV, 2);
    expect(step2.tier).toBe("balanced");
    expect(step2.allowWebGL).toBe(true);
    expect(step2.petals).toBe(false);
    expect(step2.petalCount).toBe(0);
    expect(step2.dynamicShadows).toBe(true);

    const step3 = resolveQualityBudget("auto", DESKTOP_ENV, 3);
    expect(step3.tier).toBe("balanced");
    expect(step3.allowWebGL).toBe(true);
    expect(step3.petals).toBe(false);
    expect(step3.petalCount).toBe(0);
    expect(step3.dynamicShadows).toBe(false);
    expect(step3.dpr).toEqual([1, 1]);
    expect(step3.textureTier).toBe("stone-2k");

    const step4 = resolveQualityBudget("auto", DESKTOP_ENV, 4);
    expect(step4.tier).toBe("eco");
    expect(step4.allowWebGL).toBe(false);
    expect(step4.dpr).toEqual([1, 1]);
    expect(step4.textureTier).toBe("stone-1k");
    expect(step4.nearGate).toBe(false);
    expect(step4.stonePath).toBe(false);
    expect(step4.contactShadows).toBe(false);
    expect(step4.petals).toBe(false);
    expect(step4.petalCount).toBe(0);
    expect(step4.dynamicShadows).toBe(false);

    const step5 = resolveQualityBudget("auto", DESKTOP_ENV, 5);
    expect(step5.tier).toBe("static2d");
    expect(step5.allowWebGL).toBe(false);

    const clamped = resolveQualityBudget("auto", DESKTOP_ENV, 99);
    expect(clamped.tier).toBe("static2d");
    expect(clamped.allowWebGL).toBe(false);
  });

  it("steps mobile auto through granular steps 0..5 preserving 3D through step 3 and switching to 2D eco at step 4", () => {
    const mobile0 = resolveQualityBudget("auto", MOBILE_ENV, 0);
    expect(mobile0.tier).toBe("balanced");
    expect(mobile0.dpr).toEqual([1, 1.5]);
    expect(mobile0.textureTier).toBe("stone-1k");
    expect(mobile0.petals).toBe(true);
    expect(mobile0.petalCount).toBe(28);
    expect(mobile0.dynamicShadows).toBe(true);
    expect(mobile0.secondaryShadows).toBe(false);
    expect(mobile0.allowWebGL).toBe(true);

    const mobile1 = resolveQualityBudget("auto", MOBILE_ENV, 1);
    expect(mobile1.tier).toBe("balanced");
    expect(mobile1.petals).toBe(true);
    expect(mobile1.dynamicShadows).toBe(true);

    const mobile2 = resolveQualityBudget("auto", MOBILE_ENV, 2);
    expect(mobile2.tier).toBe("balanced");
    expect(mobile2.petals).toBe(false);
    expect(mobile2.petalCount).toBe(0);
    expect(mobile2.dynamicShadows).toBe(true);

    const mobile3 = resolveQualityBudget("auto", MOBILE_ENV, 3);
    expect(mobile3.tier).toBe("balanced");
    expect(mobile3.dynamicShadows).toBe(false);
    expect(mobile3.dpr).toEqual([1, 1]);
    expect(mobile3.nearGate).toBe(true);
    expect(mobile3.stonePath).toBe(true);
    expect(mobile3.contactShadows).toBe(true);
    expect(mobile3.allowWebGL).toBe(true);

    const mobile4 = resolveQualityBudget("auto", MOBILE_ENV, 4);
    expect(mobile4.tier).toBe("eco");
    expect(mobile4.dpr).toEqual([1, 1]);
    expect(mobile4.textureTier).toBe("stone-1k");
    expect(mobile4.nearGate).toBe(false);
    expect(mobile4.stonePath).toBe(false);
    expect(mobile4.contactShadows).toBe(false);
    expect(mobile4.petals).toBe(false);
    expect(mobile4.dynamicShadows).toBe(false);
    expect(mobile4.allowWebGL).toBe(false);

    const mobile5 = resolveQualityBudget("auto", MOBILE_ENV, 5);
    expect(mobile5.tier).toBe("static2d");
    expect(mobile5.allowWebGL).toBe(false);
  });

  it("sheds GPU work on every automatic step that keeps WebGL", () => {
    const load = (env: QualityEnvironment, step: number) => {
      const b = resolveQualityBudget("auto", env, step);
      return [b.dpr[1], b.petalCount, Number(b.dynamicShadows)];
    };
    for (const env of [DESKTOP_ENV, MOBILE_ENV])
      for (let step = 1; step <= 3; step++) {
        const before = load(env, step - 1);
        const after = load(env, step);
        expect(after.every((v, i) => v <= before[i])).toBe(true);
        expect(after.some((v, i) => v < before[i])).toBe(true);
      }
  });

  it("starts low-memory desktop devices at balanced under auto and does not demote explicit high/eco by autoStep", () => {
    const lowMemDesktop = resolveQualityBudget("auto", {
      ...DESKTOP_ENV,
      deviceMemoryGb: 4,
    });
    expect(lowMemDesktop.tier).toBe("balanced");

    const forcedHighDesktop = resolveQualityBudget("high", DESKTOP_ENV, 4);
    expect(forcedHighDesktop.tier).toBe("high");
    expect(forcedHighDesktop.secondaryShadows).toBe(true);
    expect(forcedHighDesktop.allowWebGL).toBe(true);

    const forcedHighMobile = resolveQualityBudget("high", MOBILE_ENV, 4);
    expect(forcedHighMobile.tier).toBe("high");
    expect(forcedHighMobile.textureTier).toBe("stone-1k");
    expect(forcedHighMobile.secondaryShadows).toBe(false);
    expect(forcedHighMobile.allowWebGL).toBe(true);

    const forcedEcoDesktop = resolveQualityBudget("eco", DESKTOP_ENV, 4);
    expect(forcedEcoDesktop.tier).toBe("eco");
    expect(forcedEcoDesktop.nearGate).toBe(false);
    expect(forcedEcoDesktop.stonePath).toBe(false);
    expect(forcedEcoDesktop.contactShadows).toBe(false);
    expect(forcedEcoDesktop.allowWebGL).toBe(false);
  });

  it("agrees 1-to-1 with resolveQualityTier across all preferences, devices, and autoSteps", () => {
    const prefs: QualityPreference[] = ["auto", "high", "eco", "static2d"];
    const envs = [DESKTOP_ENV, MOBILE_ENV];

    for (const pref of prefs) {
      for (const env of envs) {
        for (let step = 0; step <= 6; step += 1) {
          const budget = resolveQualityBudget(pref, env, step);
          const tier = resolveQualityTier({
            qualityPreference: pref,
            osReduced: env.osReduced,
            webglSupported: env.webglSupported,
            lowPerf: Boolean(env.lowPerf),
            isMobile: env.isMobile,
            deviceMemoryGb: env.deviceMemoryGb,
            autoStep: step,
          });
          expect(tier).toBe(budget.tier);
        }
      }
    }
  });
});
