import {
  resolveCorridorHudInfo,
  resolveCorridorTarget,
} from "@/scene/corridorMap";
import { useCorridorRoute } from "@/scene/corridorRouteStore";

export interface CorridorDestinationBadgeProps {
  /** Optional router pathname so SSR and first paint match the active route immediately. */
  pathname?: string;
}

/**
 * Compact destination HUD badge anchored cleanly below the header across both
 * desktop and 360px mobile viewports. Clarifies the active gate stop alongside
 * the next gate plaque framed ahead in the 3D corridor.
 */
export function CorridorDestinationBadge({
  pathname,
}: CorridorDestinationBadgeProps) {
  const { targetGateIndex, passingGateIndex, travelPhase, liveCameraZ } =
    useCorridorRoute();
  const routeTarget = pathname ? resolveCorridorTarget(pathname) : null;
  const activeGateIndex = routeTarget?.gateIndex ?? targetGateIndex;
  const effectiveCameraZ =
    routeTarget && routeTarget.gateIndex !== targetGateIndex
      ? null
      : liveCameraZ;
  const hud = resolveCorridorHudInfo(
    activeGateIndex,
    passingGateIndex,
    travelPhase,
    effectiveCameraZ,
  );

  return (
    <div
      data-ocid="corridor.destination_badge"
      data-gate-index={hud.currentGate.index}
      data-gate-number={hud.currentGate.number}
      data-passing-gate-index={hud.passingGate.index}
      data-ahead-gate-index={hud.aheadGate ? hud.aheadGate.index : "none"}
      data-travel-phase={travelPhase}
      className="print:hidden relative z-20 lg:pl-[11.5rem]"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-1.5 px-3 pt-2 sm:px-4 sm:pt-2.5 md:px-6">
        <span
          data-ocid="corridor.destination_badge.current"
          className="washi-floating-badge inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-tight shadow-subtle sm:gap-1.5 sm:px-3 sm:py-1 sm:text-xs"
        >
          <span className="truncate">Cổng {hud.currentGate.number}</span>
          <span aria-hidden="true" className="opacity-65">
            ·
          </span>
          <span className="font-jp shrink-0" lang="ja">
            {hud.currentGate.hengaku}
          </span>
          <span aria-hidden="true" className="opacity-65">
            ·
          </span>
          <span className="truncate">{hud.currentGate.labelVi}</span>
        </span>
        <span
          data-ocid="corridor.destination_badge.ahead"
          className={`washi-floating-pill max-w-full items-center rounded-full px-2.5 py-1 text-[11px] font-medium shadow-subtle ${
            travelPhase === "traveling"
              ? "inline-flex"
              : "hidden sm:inline-flex"
          }`}
        >
          <span className="truncate">{hud.secondaryLabel}</span>
        </span>
      </div>
    </div>
  );
}
