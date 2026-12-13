import type {
  QualityBudget,
  QualityEnvironment,
  QualityPreference,
  QualityTier,
} from "./corridorTypes";

export const QUALITY_LADDER: readonly QualityTier[] = [
  "high",
  "balanced",
  "eco",
  "static2d",
] as const;

export const MAX_AUTO_QUALITY_STEP = 5;

const HIGH_PETAL_COUNT = 56;
const BALANCED_PETAL_COUNT = 28;
const LOW_MEMORY_THRESHOLD_GB = 4;

function clampAutoStep(autoStep: number): number {
  if (!Number.isFinite(autoStep) || autoStep <= 0) return 0;
  return Math.min(MAX_AUTO_QUALITY_STEP, Math.floor(autoStep));
}

function buildStatic2dBudget(): QualityBudget {
  return {
    tier: "static2d",
    dpr: [1, 1],
    textureTier: "stone-1k",
    nearGate: false,
    stonePath: false,
    contactShadows: false,
    farTrees: false,
    petals: false,
    petalCount: 0,
    dynamicShadows: false,
    secondaryShadows: false,
    allowWebGL: false,
  };
}

function buildHighBudget(isMobile: boolean): QualityBudget {
  return {
    tier: "high",
    dpr: isMobile ? [1, 1.5] : [1, 2],
    textureTier: isMobile ? "stone-1k" : "stone-2k",
    nearGate: true,
    stonePath: true,
    contactShadows: true,
    farTrees: true,
    petals: true,
    petalCount: HIGH_PETAL_COUNT,
    dynamicShadows: true,
    secondaryShadows: !isMobile,
    allowWebGL: true,
  };
}

function buildEcoBudget(): QualityBudget {
  return {
    tier: "eco",
    dpr: [1, 1],
    textureTier: "stone-1k",
    nearGate: false,
    stonePath: false,
    contactShadows: false,
    farTrees: false,
    petals: false,
    petalCount: 0,
    dynamicShadows: false,
    secondaryShadows: false,
    allowWebGL: false,
  };
}

function buildAutoStepBudget(
  step: number,
  isMobile: boolean,
  lowMemory: boolean,
): QualityBudget {
  const defaultTextureTier = isMobile ? "stone-1k" : "stone-2k";

  if (step >= MAX_AUTO_QUALITY_STEP) {
    return buildStatic2dBudget();
  }

  if (step === 4) {
    return buildEcoBudget();
  }

  if (step === 3) {
    return {
      tier: "balanced",
      dpr: [1, 1.5],
      textureTier: defaultTextureTier,
      nearGate: true,
      stonePath: true,
      contactShadows: true,
      farTrees: false,
      petals: false,
      petalCount: 0,
      dynamicShadows: false,
      secondaryShadows: false,
      allowWebGL: true,
    };
  }

  if (step === 2) {
    return {
      tier: "balanced",
      dpr: [1, 1.5],
      textureTier: defaultTextureTier,
      nearGate: true,
      stonePath: true,
      contactShadows: true,
      farTrees: false,
      petals: false,
      petalCount: 0,
      dynamicShadows: true,
      secondaryShadows: false,
      allowWebGL: true,
    };
  }

  if (step === 1) {
    return {
      tier: "balanced",
      dpr: [1, 1.5],
      textureTier: defaultTextureTier,
      nearGate: true,
      stonePath: true,
      contactShadows: true,
      farTrees: false,
      petals: true,
      petalCount: BALANCED_PETAL_COUNT,
      dynamicShadows: true,
      secondaryShadows: false,
      allowWebGL: true,
    };
  }

  if (isMobile || lowMemory) {
    return {
      tier: "balanced",
      dpr: [1, 1.5],
      textureTier: defaultTextureTier,
      nearGate: true,
      stonePath: true,
      contactShadows: true,
      farTrees: true,
      petals: true,
      petalCount: BALANCED_PETAL_COUNT,
      dynamicShadows: true,
      secondaryShadows: false,
      allowWebGL: true,
    };
  }

  return buildHighBudget(false);
}

export function resolveQualityBudget(
  pref: QualityPreference,
  env: QualityEnvironment,
  autoStep = 0,
): QualityBudget {
  const effectiveOsReduced = env.osReduced && !env.motionOverrideFull;
  if (
    effectiveOsReduced ||
    env.motionReduced ||
    pref === "static2d" ||
    env.webglSupported === false ||
    env.lowPerf
  ) {
    return buildStatic2dBudget();
  }

  if (pref === "high") {
    return buildHighBudget(env.isMobile);
  }

  if (pref === "eco") {
    return buildEcoBudget();
  }

  const lowMemory =
    env.deviceMemoryGb !== undefined &&
    env.deviceMemoryGb <= LOW_MEMORY_THRESHOLD_GB;

  return buildAutoStepBudget(clampAutoStep(autoStep), env.isMobile, lowMemory);
}
