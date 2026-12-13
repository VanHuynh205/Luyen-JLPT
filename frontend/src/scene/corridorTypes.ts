export type QualityPreference = "auto" | "high" | "eco" | "static2d";

export type QualityTier = "high" | "balanced" | "eco" | "static2d";

export interface GateDefinition {
  readonly index: number;
  readonly id: string;
  readonly path: string;
  readonly labelVi: string;
  readonly hengaku: string;
  readonly z: number;
  readonly isNightInLightMode: boolean;
}

export interface HorizonGateDefinition {
  readonly index: number;
  readonly id: string;
  readonly z: number;
}

export interface CorridorRouteTarget {
  readonly gateIndex: number;
  readonly gate: GateDefinition;
  readonly isDetail: boolean;
  readonly stepInZ: number;
  readonly pathname: string;
}

export interface ViewportProfile {
  readonly width: number;
  readonly height: number;
  readonly isPortrait: boolean;
}

export interface CameraPose {
  readonly position: [number, number, number];
  readonly lookAt: [number, number, number];
  readonly fov: number;
}

export type CameraTransitionKind = "instant" | "walk";

export type CameraTransitionDirection = "forward" | "backward" | "none";

export type CorridorTravelPhase = "idle" | "traveling" | "arriving";

export interface GatePlaneMetadata {
  readonly gateIndex: number;
  readonly planeZ: number;
  readonly openingCenter: readonly [number, number, number];
  readonly forwardDirection: readonly [number, number, number];
}

export interface CameraTransitionPlan {
  readonly kind: CameraTransitionKind;
  readonly fromPose: CameraPose;
  readonly toPose: CameraPose;
  readonly durationSec: number;
  readonly fadeDurationSec: number;
  readonly direction: CameraTransitionDirection;
  readonly gateDelta: number;
  readonly distanceMeters: number;
  readonly cruiseSpeedMps: number;
  readonly accelSec: number;
  readonly decelSec: number;
}

export interface QualityEnvironment {
  readonly isMobile: boolean;
  readonly osReduced: boolean;
  readonly webglSupported: boolean | null;
  readonly deviceMemoryGb?: number;
  readonly motionReduced?: boolean;
  readonly motionOverrideFull?: boolean;
  readonly lowPerf?: boolean;
}

export interface QualityBudget {
  readonly tier: QualityTier;
  readonly dpr: [number, number];
  readonly textureTier: "stone-2k" | "stone-1k";
  readonly nearGate: boolean;
  readonly stonePath: boolean;
  readonly contactShadows: boolean;
  readonly farTrees: boolean;
  readonly petals: boolean;
  readonly petalCount: number;
  readonly dynamicShadows: boolean;
  readonly secondaryShadows: boolean;
  readonly allowWebGL: boolean;
}
