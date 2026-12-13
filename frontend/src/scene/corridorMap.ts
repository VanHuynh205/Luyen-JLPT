import type {
  CameraTransitionDirection,
  CorridorRouteTarget,
  CorridorTravelPhase,
  GateDefinition,
  HorizonGateDefinition,
} from "./corridorTypes";

export const ACTIVE_GATE_COUNT = 10;
export const HORIZON_GATE_COUNT = 0;
export const TOTAL_VISUAL_GATES = ACTIVE_GATE_COUNT + HORIZON_GATE_COUNT;
export const GATE_SPACING_M = 10;
export const DETAIL_STEP_IN_Z = -1.2;
export const CORRIDOR_FORWARD_DIRECTION: readonly [number, number, number] = [
  0, 0, -1,
];

export type CorridorGateId =
  | "home"
  | "vocabulary"
  | "kanji"
  | "grammar"
  | "reading"
  | "reader"
  | "exam"
  | "notebooks"
  | "progress"
  | "account";

export type CorridorGatePath =
  | "/"
  | "/tu-vung"
  | "/kanji"
  | "/ngu-phap"
  | "/doc-hieu"
  | "/tu-doc"
  | "/luyen-de"
  | "/so-tay"
  | "/tien-do"
  | "/tai-khoan";

export interface CorridorGateRecord extends GateDefinition {
  /** 1-based canonical corridor gate number (1..10). */
  readonly number: number;
  readonly id: CorridorGateId;
  readonly path: CorridorGatePath;
  readonly exactNav: boolean;
}

function gateZ(index: number): number {
  return index === 0 ? 0 : -index * GATE_SPACING_M;
}

export const TORII_GATES: readonly CorridorGateRecord[] = [
  {
    index: 0,
    number: 1,
    id: "home",
    path: "/",
    labelVi: "Trang chủ",
    hengaku: "入口",
    exactNav: true,
    z: gateZ(0),
    isNightInLightMode: false,
  },
  {
    index: 1,
    number: 2,
    id: "vocabulary",
    path: "/tu-vung",
    labelVi: "Từ vựng",
    hengaku: "語",
    exactNav: false,
    z: gateZ(1),
    isNightInLightMode: false,
  },
  {
    index: 2,
    number: 3,
    id: "kanji",
    path: "/kanji",
    labelVi: "Kanji",
    hengaku: "漢",
    exactNav: false,
    z: gateZ(2),
    isNightInLightMode: false,
  },
  {
    index: 3,
    number: 4,
    id: "grammar",
    path: "/ngu-phap",
    labelVi: "Ngữ pháp",
    hengaku: "文",
    exactNav: false,
    z: gateZ(3),
    isNightInLightMode: false,
  },
  {
    index: 4,
    number: 5,
    id: "reading",
    path: "/doc-hieu",
    labelVi: "Đọc hiểu",
    hengaku: "読",
    exactNav: false,
    z: gateZ(4),
    isNightInLightMode: false,
  },
  {
    index: 5,
    number: 6,
    id: "reader",
    path: "/tu-doc",
    labelVi: "Tự đọc",
    hengaku: "自",
    exactNav: false,
    z: gateZ(5),
    isNightInLightMode: false,
  },
  {
    index: 6,
    number: 7,
    id: "exam",
    path: "/luyen-de",
    labelVi: "Luyện đề",
    hengaku: "試",
    exactNav: false,
    z: gateZ(6),
    isNightInLightMode: true,
  },
  {
    index: 7,
    number: 8,
    id: "notebooks",
    path: "/so-tay",
    labelVi: "Sổ tay",
    hengaku: "帳",
    exactNav: false,
    z: gateZ(7),
    isNightInLightMode: false,
  },
  {
    index: 8,
    number: 9,
    id: "progress",
    path: "/tien-do",
    labelVi: "Tiến độ",
    hengaku: "進",
    exactNav: false,
    z: gateZ(8),
    isNightInLightMode: false,
  },
  {
    index: 9,
    number: 10,
    id: "account",
    path: "/tai-khoan",
    labelVi: "Cài đặt",
    hengaku: "設",
    exactNav: false,
    z: gateZ(9),
    isNightInLightMode: false,
  },
] as const;

const GATES_BY_ID: Readonly<Record<CorridorGateId, CorridorGateRecord>> = {
  home: TORII_GATES[0],
  vocabulary: TORII_GATES[1],
  kanji: TORII_GATES[2],
  grammar: TORII_GATES[3],
  reading: TORII_GATES[4],
  reader: TORII_GATES[5],
  exam: TORII_GATES[6],
  notebooks: TORII_GATES[7],
  progress: TORII_GATES[8],
  account: TORII_GATES[9],
};

export function getCorridorGateByIndex(index: number): CorridorGateRecord {
  const clamped = Number.isFinite(index)
    ? Math.max(0, Math.min(TORII_GATES.length - 1, Math.trunc(index)))
    : 0;
  return TORII_GATES[clamped];
}

export function getCorridorGateById(id: CorridorGateId): CorridorGateRecord {
  return GATES_BY_ID[id];
}

export interface CorridorHudInfo {
  readonly currentGate: CorridorGateRecord;
  readonly passingGate: CorridorGateRecord;
  readonly aheadGate: CorridorGateRecord | null;
  readonly primaryLabel: string;
  readonly passingLabel: string;
  readonly aheadLabel: string;
  readonly secondaryLabel: string;
}

/**
 * Given a camera Z position (always facing along -Z), returns the 0-based index
 * of the nearest Torii gate plaque standing directly in front of the camera, or
 * null once the camera has crossed past Gate 10 (z <= -90).
 */
export function resolveAheadGateIndex(cameraZ: number): number | null {
  if (!Number.isFinite(cameraZ)) return 0;
  for (let i = 0; i < TORII_GATES.length; i += 1) {
    if (TORII_GATES[i].z < cameraZ - 0.05) {
      return i;
    }
  }
  return null;
}

/**
 * Derives canonical HUD identity, last-crossed gate, and ahead-gate cue.
 * Every Gate 1..10 rests IN FRONT of its own gate plane, so at rest `aheadGate`
 * is always `currentGate` (`Trước mặt: Cổng N · <hengaku>`).
 */
export function resolveCorridorHudInfo(
  targetGateIndex: number,
  passingGateIndex: number,
  travelPhase: CorridorTravelPhase,
  cameraZ?: number | null,
): CorridorHudInfo {
  const currentGate = getCorridorGateByIndex(targetGateIndex);
  const passingGate = getCorridorGateByIndex(passingGateIndex);
  const hasCameraZ = typeof cameraZ === "number" && Number.isFinite(cameraZ);

  let aheadGate: CorridorGateRecord | null;
  if (travelPhase === "traveling" || travelPhase === "arriving") {
    if (hasCameraZ) {
      const aheadIdx = resolveAheadGateIndex(cameraZ);
      aheadGate = aheadIdx !== null ? TORII_GATES[aheadIdx] : null;
    } else if (travelPhase === "arriving") {
      aheadGate = currentGate;
    } else {
      aheadGate =
        passingGate.index < currentGate.index
          ? TORII_GATES[passingGate.index + 1]
          : currentGate;
    }
  } else {
    aheadGate = currentGate;
  }

  const primaryLabel = `Cổng ${currentGate.number} · ${currentGate.hengaku} · ${currentGate.labelVi}`;
  const passingLabel = `Đang qua Cổng ${passingGate.number} · ${passingGate.hengaku}`;
  const aheadLabel = !aheadGate
    ? "Cuối hành lang"
    : `Trước mặt: Cổng ${aheadGate.number} · ${aheadGate.hengaku}`;
  const secondaryLabel =
    travelPhase === "traveling" ? passingLabel : aheadLabel;

  return {
    currentGate,
    passingGate,
    aheadGate,
    primaryLabel,
    passingLabel,
    aheadLabel,
    secondaryLabel,
  };
}

export const TORII_GATE_PLANES = TORII_GATES.map((gate) => ({
  gateIndex: gate.index,
  planeZ: gate.z,
  openingCenter: [0, 0, gate.z] as const,
  forwardDirection: CORRIDOR_FORWARD_DIRECTION,
}));

/**
 * Given a camera Z position along the corridor and travel direction, returns the
 * 0..9 gate index whose plane was most recently crossed (or occupied at rest).
 * Direction-aware so reverse (+Z) travel stays on Gate N until crossing Gate N-1.
 */
export function resolvePassingGateIndex(
  cameraZ: number,
  direction: CameraTransitionDirection = "forward",
): number {
  if (!Number.isFinite(cameraZ)) return 0;
  if (direction === "backward") {
    for (let i = 0; i < TORII_GATES.length; i += 1) {
      if (cameraZ >= TORII_GATES[i].z - 0.05) {
        return i;
      }
    }
    return TORII_GATES.length - 1;
  }
  for (let i = TORII_GATES.length - 1; i >= 0; i -= 1) {
    if (cameraZ <= TORII_GATES[i].z + 0.05) {
      return i;
    }
  }
  return 0;
}

/**
 * Lists all 0-based gate indices whose vertical gate plane (z = gate.z) was crossed
 * when moving from prevZ to nextZ, ordered chronologically along the direction of travel.
 */
export function detectCrossedGatePlanes(
  prevZ: number,
  nextZ: number,
): number[] {
  if (!Number.isFinite(prevZ) || !Number.isFinite(nextZ) || prevZ === nextZ) {
    return [];
  }
  const crossed: number[] = [];
  if (nextZ < prevZ) {
    // Moving forward into corridor (-Z): gates 0 -> 9
    for (let i = 0; i < TORII_GATES.length; i += 1) {
      const planeZ = TORII_GATES[i].z;
      if (prevZ > planeZ && nextZ <= planeZ) {
        crossed.push(i);
      }
    }
  } else {
    // Moving backward toward entrance (+Z): gates 9 -> 0
    for (let i = TORII_GATES.length - 1; i >= 0; i -= 1) {
      const planeZ = TORII_GATES[i].z;
      if (prevZ < planeZ && nextZ >= planeZ) {
        crossed.push(i);
      }
    }
  }
  return crossed;
}

export const HORIZON_GATES: readonly HorizonGateDefinition[] = Array.from(
  { length: HORIZON_GATE_COUNT },
  (_, offset) => {
    const index = ACTIVE_GATE_COUNT + offset;
    return {
      index,
      id: `horizon-${offset + 1}`,
      z: gateZ(index),
    };
  },
);

function normalizePathname(raw: string): string {
  const withoutQueryOrHash = raw.split(/[?#]/, 1)[0] ?? "";
  const trimmed = withoutQueryOrHash.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withLeadingSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const stripped = withLeadingSlash.replace(/\/+$/, "");
  return stripped || "/";
}

function buildTarget(
  gate: GateDefinition,
  isDetail: boolean,
  pathname: string,
): CorridorRouteTarget {
  return {
    gateIndex: gate.index,
    gate,
    isDetail,
    stepInZ: isDetail ? DETAIL_STEP_IN_Z : 0,
    pathname,
  };
}

function decodeFirstSegmentLower(normalized: string): {
  firstLower: string;
  hasRemainder: boolean;
} {
  const rest = normalized.replace(/^\/+/, "");
  if (!rest) {
    return { firstLower: "", hasRemainder: false };
  }
  const slashIdx = rest.indexOf("/");
  const firstRaw = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  const hasRemainder = slashIdx !== -1;
  let decoded = firstRaw;
  try {
    decoded = decodeURIComponent(firstRaw);
  } catch {
    decoded = firstRaw;
  }
  return {
    firstLower: decoded.toLowerCase(),
    hasRemainder,
  };
}

export function isQuickLookupPath(pathname: string): boolean {
  return (
    decodeFirstSegmentLower(normalizePathname(pathname)).firstLower ===
    "tra-nhanh"
  );
}

export function resolveCorridorTarget(
  pathname: string,
): CorridorRouteTarget | null {
  const normalized = normalizePathname(pathname);
  const { firstLower, hasRemainder } = decodeFirstSegmentLower(normalized);

  if (firstLower === "tra-nhanh") {
    return null;
  }

  if (firstLower === "gioi-thieu") {
    return buildTarget(TORII_GATES[9], true, normalized);
  }

  if (normalized === "/") {
    return buildTarget(TORII_GATES[0], false, normalized);
  }

  for (let i = 1; i < TORII_GATES.length; i += 1) {
    const gate = TORII_GATES[i];
    if (firstLower === gate.path.slice(1)) {
      return buildTarget(gate, hasRemainder, normalized);
    }
  }

  return buildTarget(TORII_GATES[0], false, normalized);
}

export const EXAM_GATE_INDEX = 6;

export function resolveAtmosphereTarget(
  gateIndex: number,
  theme: "light" | "dark",
): 0 | 1 {
  if (theme === "dark" || gateIndex === EXAM_GATE_INDEX) {
    return 1;
  }
  return 0;
}
