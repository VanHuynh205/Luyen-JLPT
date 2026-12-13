import { isTauri } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { ENTRANCE_OFFSET_Z, computeGateStopZ } from "./cameraRig";
import {
  resolveAheadGateIndex,
  resolveCorridorTarget,
  resolvePassingGateIndex,
} from "./corridorMap";
import type { CorridorTravelPhase } from "./corridorTypes";

export type CorridorDirection = "forward" | "backward" | "none";

export interface CorridorRouteSnapshot {
  readonly pathname: string;
  readonly direction: CorridorDirection;
  readonly originGateIndex: number;
  readonly targetGateIndex: number;
  readonly passingGateIndex: number;
  readonly crossedGateIndices: readonly number[];
  readonly liveCameraZ: number | null;
  readonly travelPhase: CorridorTravelPhase;
  readonly journeyId: number;
  readonly contentVisible: boolean;
  readonly webglActive: boolean;
  readonly lastNavigationAtMs: number;
}

const EMPTY_CROSSED: readonly number[] = [];

const SERVER_SNAPSHOT: CorridorRouteSnapshot = {
  pathname: "/",
  direction: "none",
  originGateIndex: 0,
  targetGateIndex: 0,
  passingGateIndex: 0,
  crossedGateIndices: EMPTY_CROSSED,
  liveCameraZ: ENTRANCE_OFFSET_Z,
  travelPhase: "idle",
  journeyId: 0,
  contentVisible: true,
  webglActive: false,
  lastNavigationAtMs: 0,
};

function nowMs(): number {
  return typeof performance !== "undefined" &&
    typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function normalizePathname(raw: string): string {
  const withoutQueryOrHash = raw.split(/[?#]/, 1)[0] ?? "";
  const trimmed = withoutQueryOrHash.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withLeadingSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const stripped = withLeadingSlash.replace(/\/+$/, "");
  return stripped || "/";
}

export function resolveInitialPathname(tauriOverride?: boolean): string {
  if (typeof window === "undefined") return "/";
  const useHashRouting = tauriOverride ?? isTauri();
  if (useHashRouting) {
    const hash = window.location.hash ?? "";
    if (hash.startsWith("#/")) {
      return normalizePathname(hash.slice(1));
    }
  }
  return normalizePathname(window.location.pathname ?? "/");
}

function buildInitialSnapshot(initialPath: string): CorridorRouteSnapshot {
  const normalized = normalizePathname(initialPath);
  const initialTarget = resolveCorridorTarget(normalized);
  const initialGate = initialTarget?.gateIndex ?? 0;
  const initialZ = initialTarget ? computeGateStopZ(initialTarget) : null;
  return {
    pathname: normalized,
    direction: "none",
    originGateIndex: initialGate,
    targetGateIndex: initialGate,
    passingGateIndex: initialGate,
    crossedGateIndices: EMPTY_CROSSED,
    liveCameraZ: initialZ,
    travelPhase: "idle",
    journeyId: 0,
    contentVisible: true,
    webglActive: false,
    lastNavigationAtMs: 0,
  };
}

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function deriveCrossedGateIndices(
  originGateIndex: number,
  targetGateIndex: number,
  passingGateIndex: number,
  direction: CorridorDirection,
  phase: CorridorTravelPhase,
): readonly number[] {
  if (phase === "idle") return EMPTY_CROSSED;
  if (direction === "forward" && originGateIndex < targetGateIndex) {
    const start = originGateIndex;
    const end = Math.min(passingGateIndex, targetGateIndex - 1);
    if (
      end >= start &&
      (passingGateIndex > originGateIndex || phase === "arriving")
    ) {
      const crossed: number[] = [];
      for (let i = start; i <= end; i += 1) {
        crossed.push(i);
      }
      return crossed;
    }
    return EMPTY_CROSSED;
  }
  if (direction === "backward" && originGateIndex > targetGateIndex) {
    const start = originGateIndex - 1;
    const end = Math.max(passingGateIndex, targetGateIndex);
    if (passingGateIndex < originGateIndex && start >= end) {
      const crossed: number[] = [];
      for (let i = start; i >= end; i -= 1) {
        crossed.push(i);
      }
      return crossed;
    }
    return EMPTY_CROSSED;
  }
  return EMPTY_CROSSED;
}

const listeners = new Set<() => void>();
let navigatorFn: ((to: string) => void) | null = null;
let snapshot: CorridorRouteSnapshot = buildInitialSnapshot(
  resolveInitialPathname(),
);
let latestLiveCameraZ: number | null = snapshot.liveCameraZ;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getServerSnapshot(): CorridorRouteSnapshot {
  return snapshot ?? SERVER_SNAPSHOT;
}

export function getCorridorRouteSnapshot(): CorridorRouteSnapshot {
  return snapshot;
}

export function setCorridorPathname(nextRaw: string): void {
  const next = normalizePathname(nextRaw);
  if (next === snapshot.pathname) return;

  const prevTarget = resolveCorridorTarget(snapshot.pathname);
  const prevGate = prevTarget?.gateIndex;
  const nextTarget = resolveCorridorTarget(next);
  const nextGate = nextTarget?.gateIndex;
  const nextStopZ = nextTarget ? computeGateStopZ(nextTarget) : null;

  const currentLiveZ =
    snapshot.travelPhase !== "idle"
      ? (latestLiveCameraZ ?? snapshot.liveCameraZ)
      : (latestLiveCameraZ ??
        snapshot.liveCameraZ ??
        (prevTarget ? computeGateStopZ(prevTarget) : null));

  let direction: CorridorDirection = "none";
  if (snapshot.travelPhase !== "idle" && nextTarget !== null) {
    if (currentLiveZ !== null && nextStopZ !== null) {
      if (nextStopZ < currentLiveZ - 1e-4) direction = "forward";
      else if (nextStopZ > currentLiveZ + 1e-4) direction = "backward";
    } else if (nextGate !== undefined) {
      if (nextGate > snapshot.passingGateIndex) direction = "forward";
      else if (nextGate < snapshot.passingGateIndex) direction = "backward";
    }
  } else if (prevGate !== undefined && nextGate !== undefined) {
    if (nextGate > prevGate) direction = "forward";
    else if (nextGate < prevGate) direction = "backward";
  }

  const nextTargetGateIndex = nextGate ?? 0;
  const crossesGates =
    nextTarget !== null &&
    snapshot.webglActive &&
    (prevGate !== nextGate || snapshot.travelPhase !== "idle");

  const nextOriginGateIndex = crossesGates
    ? snapshot.travelPhase !== "idle"
      ? currentLiveZ !== null
        ? (resolveAheadGateIndex(currentLiveZ) ??
          resolvePassingGateIndex(currentLiveZ, direction))
        : snapshot.passingGateIndex
      : (prevGate ?? nextTargetGateIndex)
    : nextTargetGateIndex;

  const nextPassingGateIndex = crossesGates
    ? snapshot.travelPhase !== "idle"
      ? snapshot.passingGateIndex
      : (prevGate ?? nextTargetGateIndex)
    : nextTargetGateIndex;

  const nextLiveCameraZ = crossesGates ? currentLiveZ : nextStopZ;
  latestLiveCameraZ = nextLiveCameraZ;

  snapshot = {
    pathname: next,
    direction,
    originGateIndex: nextOriginGateIndex,
    targetGateIndex: nextTargetGateIndex,
    passingGateIndex: nextPassingGateIndex,
    crossedGateIndices: EMPTY_CROSSED,
    liveCameraZ: nextLiveCameraZ,
    travelPhase: crossesGates ? "traveling" : "idle",
    journeyId: snapshot.journeyId + 1,
    contentVisible: !crossesGates,
    webglActive: snapshot.webglActive,
    lastNavigationAtMs: nowMs(),
  };
  emit();
}

export function setCorridorWebGLActive(active: boolean): void {
  if (snapshot.webglActive === active) return;
  if (!active) {
    const activeTarget = resolveCorridorTarget(snapshot.pathname);
    const restingZ = activeTarget ? computeGateStopZ(activeTarget) : null;
    latestLiveCameraZ = restingZ;
    snapshot = {
      ...snapshot,
      webglActive: false,
      travelPhase: "idle",
      originGateIndex: snapshot.targetGateIndex,
      passingGateIndex: snapshot.targetGateIndex,
      crossedGateIndices: EMPTY_CROSSED,
      liveCameraZ: restingZ,
      contentVisible: true,
    };
  } else {
    snapshot = {
      ...snapshot,
      webglActive: true,
    };
  }
  emit();
}

export function syncCorridorJourneyProgress(update: {
  readonly journeyId: number;
  readonly phase: CorridorTravelPhase;
  readonly passingGateIndex: number;
  readonly cameraZ?: number;
  readonly crossedGates?: readonly number[];
}): void {
  if (update.journeyId !== snapshot.journeyId) {
    return;
  }
  const effectivePhase: CorridorTravelPhase = snapshot.webglActive
    ? update.phase
    : "idle";
  const effectivePassing = snapshot.webglActive
    ? update.passingGateIndex
    : snapshot.targetGateIndex;
  const nextContentVisible =
    effectivePhase !== "traveling" || !snapshot.webglActive;

  const activeTarget = resolveCorridorTarget(snapshot.pathname);
  const restingZ = activeTarget ? computeGateStopZ(activeTarget) : null;
  const nextLiveCameraZ = !snapshot.webglActive
    ? restingZ
    : typeof update.cameraZ === "number" && Number.isFinite(update.cameraZ)
      ? update.cameraZ
      : effectivePhase === "idle"
        ? restingZ
        : null;
  latestLiveCameraZ = nextLiveCameraZ;

  const nextCrossedGateIndices =
    effectivePhase === "idle"
      ? EMPTY_CROSSED
      : update.crossedGates !== undefined
        ? [...update.crossedGates]
        : deriveCrossedGateIndices(
            snapshot.originGateIndex,
            snapshot.targetGateIndex,
            effectivePassing,
            snapshot.direction,
            effectivePhase,
          );

  const prevAhead =
    snapshot.liveCameraZ !== null
      ? resolveAheadGateIndex(snapshot.liveCameraZ)
      : null;
  const nextAhead =
    nextLiveCameraZ !== null ? resolveAheadGateIndex(nextLiveCameraZ) : null;

  if (
    snapshot.travelPhase === effectivePhase &&
    snapshot.passingGateIndex === effectivePassing &&
    snapshot.contentVisible === nextContentVisible &&
    arraysEqual(snapshot.crossedGateIndices, nextCrossedGateIndices) &&
    prevAhead === nextAhead
  ) {
    return;
  }

  snapshot = {
    ...snapshot,
    travelPhase: effectivePhase,
    passingGateIndex: effectivePassing,
    crossedGateIndices: nextCrossedGateIndices,
    liveCameraZ: nextLiveCameraZ,
    contentVisible: nextContentVisible,
  };
  emit();
}

export function registerCorridorNavigator(
  fn: ((to: string) => void) | null,
): void {
  navigatorFn = fn;
}

export function navigateCorridor(to: string): void {
  navigatorFn?.(to);
}

export function useCorridorRoute(): CorridorRouteSnapshot {
  return useSyncExternalStore(
    subscribe,
    getCorridorRouteSnapshot,
    getServerSnapshot,
  );
}

export function resetCorridorRouteStoreForTests(initialPath = "/"): void {
  snapshot = buildInitialSnapshot(initialPath);
  latestLiveCameraZ = snapshot.liveCameraZ;
  navigatorFn = null;
  listeners.clear();
}
