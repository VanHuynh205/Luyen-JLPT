import { resolveQualityBudget } from "@/scene/qualityTier";

export type MotionPreference = "auto" | "full" | "reduced";
export type MotionMode = "full" | "reduced" | "static";

export type QualityPreference = "auto" | "high" | "eco" | "static2d";
export type QualityTier = "high" | "balanced" | "eco" | "static2d";

export interface MotionModeInput {
  preference: MotionPreference;
  osReduced: boolean;
  webglSupported: boolean | null;
  lowPerf: boolean;
}

export interface QualityTierInput {
  qualityPreference: QualityPreference;
  osReduced: boolean;
  webglSupported: boolean | null;
  lowPerf: boolean;
  motionReduced?: boolean;
  motionOverrideFull?: boolean;
  isMobile?: boolean;
  deviceMemoryGb?: number;
  autoStep?: number;
}

export function isMotionPreference(value: unknown): value is MotionPreference {
  return value === "auto" || value === "full" || value === "reduced";
}

export function parseMotionPreference(value: unknown): MotionPreference {
  return isMotionPreference(value) ? value : "auto";
}

export function resolveMotionMode({
  preference,
  osReduced,
  webglSupported,
  lowPerf,
}: MotionModeInput): MotionMode {
  if (preference === "reduced") return "reduced";
  if (preference === "auto" && osReduced) return "reduced";
  if (webglSupported === false || lowPerf) return "static";
  return "full";
}

export function isQualityPreference(
  value: unknown,
): value is QualityPreference {
  return (
    value === "auto" ||
    value === "high" ||
    value === "eco" ||
    value === "static2d"
  );
}

export function parseQualityPreference(value: unknown): QualityPreference {
  if (isQualityPreference(value)) return value;
  if (value === "full") return "high";
  if (value === "reduced") return "static2d";
  return "auto";
}

export function qualityToLegacyMotionPreference(
  q: QualityPreference,
): MotionPreference {
  if (q === "static2d") return "reduced";
  if (q === "high") return "full";
  return "auto";
}

export function resolveQualityTier({
  qualityPreference,
  osReduced,
  webglSupported,
  lowPerf,
  motionReduced = false,
  motionOverrideFull = false,
  isMobile = false,
  deviceMemoryGb,
  autoStep = 0,
}: QualityTierInput): QualityTier {
  return resolveQualityBudget(
    qualityPreference,
    {
      isMobile,
      osReduced,
      webglSupported,
      lowPerf,
      motionReduced,
      motionOverrideFull,
      deviceMemoryGb,
    },
    autoStep,
  ).tier;
}
