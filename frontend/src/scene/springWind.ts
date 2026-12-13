import { useEffect, useMemo, useSyncExternalStore } from "react";
import { Uniform, Vector2 } from "three";
import type { QualityBudget } from "./corridorTypes";

export const springRanges = {
  grassDensity: [0, 1.5, 0.01],
  grassHeight: [0.4, 1.6, 0.01],
  flowerDensity: [0, 1.5, 0.01],
  mossCoverage: [0, 1.5, 0.01],
  seed: [1, 99999, 1],
  windDirectionDeg: [-180, 180, 0.01],
  windSpeed: [0, 3, 0.01],
  windNearBend: [0, 0.08, 0.001],
  windFarWave: [0, 0.25, 0.001],
  sunIntensity: [0, 4, 0.01],
  envIntensity: [0, 1.5, 0.01],
  cloudSpeed: [0, 0.08, 0.001],
  fogDensity: [0, 0.012, 0.0001],
  petalDensity: [0, 1.5, 0.05],
  petalFallSpeed: [0.2, 1.6, 0.01],
  petalFlutter: [0, 2, 0.01],
  petalUiMargin: [0, 60, 1],
} as const;

export const DEFAULT_SPRING_GARDEN_CONFIG = {
  grassDensity: 1,
  grassHeight: 1,
  flowerDensity: 1,
  mossCoverage: 1,
  seed: 42651,
  windDirectionDeg: -36.86989764584402,
  windSpeed: 1.12,
  windNearBend: 0.036,
  windFarWave: 0.105,
  windPaused: false,
  sunIntensity: 2.39,
  envIntensity: 0.72,
  cloudSpeed: 0.022,
  fogDensity: 0.0051,
  postProcessingEnabled: false,
  petalDensity: 1,
  petalFallSpeed: 0.63,
  petalFlutter: 1,
  petalUiExclusionEnabled: true,
  petalUiMargin: 28,
  petalStudyMode: "auto" as "auto" | "home" | "study" | "exam",
  qaProfile: "auto" as "auto" | "desktop" | "mobile",
  debugLodView: false,
  windTimeOverride: null as number | null,
};
export const springDefaults = DEFAULT_SPRING_GARDEN_CONFIG;
export type SpringSettings = typeof springDefaults;

let config = springDefaults;
const listeners = new Set<() => void>();
export function subscribeSpring(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function getSpringSettings() {
  return config;
}
export function updateSpring(patch: Partial<SpringSettings>) {
  const next = { ...config };
  for (const key of Object.keys(
    springRanges,
  ) as (keyof typeof springRanges)[]) {
    const value = patch[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const [min, max] = springRanges[key];
    next[key] = Math.max(
      min,
      Math.min(max, key === "seed" ? Math.round(value) : value),
    );
  }
  for (const key of [
    "debugLodView",
    "windPaused",
    "postProcessingEnabled",
    "petalUiExclusionEnabled",
  ] as const)
    if (typeof patch[key] === "boolean") next[key] = patch[key];
  const { windTimeOverride, petalStudyMode, qaProfile } = patch;
  if (
    windTimeOverride === null ||
    (typeof windTimeOverride === "number" && Number.isFinite(windTimeOverride))
  )
    next.windTimeOverride = windTimeOverride;
  if (
    petalStudyMode &&
    ["auto", "home", "study", "exam"].includes(petalStudyMode)
  )
    next.petalStudyMode = petalStudyMode;
  if (qaProfile && ["auto", "desktop", "mobile"].includes(qaProfile))
    next.qaProfile = qaProfile;
  if (
    !Object.keys(next).some(
      (k) =>
        next[k as keyof SpringSettings] !== config[k as keyof SpringSettings],
    )
  )
    return;
  config = next;
  for (const notify of listeners) notify();
}

export function createSpringUniforms() {
  return {
    uTime: new Uniform(0),
    windDir: new Uniform(new Vector2(0.8, -0.6)),
    uWindSpeed: new Uniform(springDefaults.windSpeed),
    uBend: new Uniform(springDefaults.windNearBend),
    uWave: new Uniform(springDefaults.windFarWave),
    uCloudSpeed: new Uniform(springDefaults.cloudSpeed),
    uMoss: new Uniform(1),
    uHeight: new Uniform(1),
    uDebug: new Uniform(false),
  };
}
export type SpringUniforms = ReturnType<typeof createSpringUniforms>;

export interface PetalAudit {
  mode: string;
  rects: readonly number[][];
  points: readonly number[][];
  landed: number;
}
declare global {
  interface Window {
    __toriiSpringGarden?: Readonly<SpringSettings> & {
      readonly time: number;
      readonly postProcessingAvailable: boolean;
      readonly petals: PetalAudit;
      set: typeof updateSpring;
      reset: () => void;
    };
  }
}

export function useSpringGardenControls(
  budget: QualityBudget,
  invalidate: () => void,
) {
  const uniforms = useMemo(createSpringUniforms, []);
  const audit = useMemo<PetalAudit>(
    () => ({ mode: "off", rects: [], points: [], landed: 0 }),
    [],
  );
  const settings = useSyncExternalStore(
    subscribeSpring,
    getSpringSettings,
    getSpringSettings,
  );
  const mobile =
    settings.qaProfile === "mobile" ||
    (settings.qaProfile === "auto" && budget.textureTier === "stone-1k");
  const available =
    budget.tier === "high" && budget.textureTier === "stone-2k" && !mobile;
  const enabled = available && settings.postProcessingEnabled;
  useEffect(() => {
    const angle = (settings.windDirectionDeg * Math.PI) / 180;
    uniforms.windDir.value.set(Math.cos(angle), Math.sin(angle));
    uniforms.uWindSpeed.value = settings.windSpeed;
    uniforms.uBend.value = settings.windNearBend;
    uniforms.uWave.value = settings.windFarWave;
    uniforms.uCloudSpeed.value = settings.cloudSpeed;
    uniforms.uMoss.value = settings.mossCoverage;
    uniforms.uHeight.value = settings.grassHeight;
    uniforms.uDebug.value = settings.debugLodView;
    const api = {
      ...settings,
      postProcessingAvailable: available,
      postProcessingEnabled: enabled,
      get time() {
        return uniforms.uTime.value;
      },
      petals: audit,
      set: updateSpring,
      reset: () => updateSpring(springDefaults),
    };
    window.__toriiSpringGarden = api;
    invalidate();
    return () => {
      if (window.__toriiSpringGarden === api)
        window.__toriiSpringGarden = undefined;
    };
  }, [available, enabled, invalidate, settings, uniforms, audit]);
  return { time: uniforms.uTime, uniforms, settings, enabled, mobile, audit };
}

export function advanceWind(
  time: Uniform<number>,
  settings: SpringSettings,
  delta: number,
  inactive: boolean,
) {
  if (settings.windTimeOverride !== null) {
    time.value = settings.windTimeOverride;
    return false;
  }
  if (inactive || settings.windPaused) return false;
  time.value += Math.min(delta, 0.05);
  return true;
}

// The same advected field drives CPU petal trajectories and both GPU materials.
export function springGust(x: number, z: number, uniforms: SpringUniforms) {
  const t = uniforms.uTime.value;
  const dir = uniforms.windDir.value;
  const across = -dir.y * x + dir.x * z;
  const along = dir.x * x + dir.y * z - uniforms.uWindSpeed.value * t;
  const crest = Math.sin(
    1.36 * along + 1.18 * Math.sin(0.91 * across + 0.26 * t),
  );
  const ripple = Math.sin(
    2.43 * along + 1.08 * across + 0.65 * Math.sin(across - 0.49 * t),
  );
  return (
    (0.54 + 0.36 * crest + 0.1 * ripple) *
    (0.77 + 0.23 * Math.sin(0.62 * t + 0.31 * across))
  );
}
export const springWindGLSL = /* glsl */ `
  uniform float uTime, uWindSpeed, uBend, uWave, uCloudSpeed, uMoss, uHeight;
  uniform vec2 windDir;
  uniform bool uDebug;
  float springGust(vec2 xz) {
    float across = dot(xz,vec2(-windDir.y,windDir.x));
    float along = dot(xz,windDir)-uWindSpeed*uTime;
    float crest = sin(1.36*along + 1.18*sin(.91*across+.26*uTime));
    float ripple = sin(2.43*along + 1.08*across + .65*sin(across-.49*uTime));
    return (.54 + .36*crest + .10*ripple)*(.77 + .23*sin(.62*uTime+.31*across));
  }
`;
