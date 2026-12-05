import type { Result } from "../result";
import {
  type KanjiStroke,
  type KanjiVgEntry,
  MAX_KANJI_STROKES,
  MAX_STROKE_D_LENGTH,
  type RadicalNode,
  SVG_PATH_D_REGEX,
} from "./kanjivgTypes";

export { MAX_KANJI_STROKES, MAX_STROKE_D_LENGTH, SVG_PATH_D_REGEX };

export type PathValidationError = { code: "invalid-path"; detail: string };
export type KanjiVgValidationError = {
  code: "schema" | "invalid-path" | "stroke-limit";
  detail: string;
};

const VALID_RADICAL_KINDS = new Set(["general", "tradit", "nelson"]);
const CODEPOINT_REGEX = /^[0-9a-f]{4,6}$/i;
const MAX_RADICAL_DEPTH = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateStrokePathD(
  d: unknown,
): Result<string, PathValidationError> {
  if (typeof d !== "string") {
    return {
      ok: false,
      error: { code: "invalid-path", detail: "Stroke path d must be a string" },
    };
  }
  const trimmed = d.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: { code: "invalid-path", detail: "Stroke path d cannot be empty" },
    };
  }
  if (trimmed.length > MAX_STROKE_D_LENGTH) {
    return {
      ok: false,
      error: {
        code: "invalid-path",
        detail: `Stroke path d exceeds ${MAX_STROKE_D_LENGTH} characters`,
      },
    };
  }
  if (!SVG_PATH_D_REGEX.test(trimmed)) {
    return {
      ok: false,
      error: {
        code: "invalid-path",
        detail: "Stroke path d contains disallowed characters",
      },
    };
  }
  return { ok: true, value: trimmed };
}

function validateRadicalNode(
  raw: unknown,
  depth: number,
): Result<RadicalNode, { code: "schema"; detail: string }> {
  if (depth > MAX_RADICAL_DEPTH) {
    return {
      ok: false,
      error: { code: "schema", detail: "Radical tree exceeds maximum depth" },
    };
  }
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: { code: "schema", detail: "Radical node must be an object" },
    };
  }
  if (typeof raw.element !== "string" || raw.element.trim().length === 0) {
    return {
      ok: false,
      error: { code: "schema", detail: "Radical node requires element string" },
    };
  }
  if (raw.position !== undefined && typeof raw.position !== "string") {
    return {
      ok: false,
      error: { code: "schema", detail: "Radical position must be a string" },
    };
  }
  if (
    raw.radical !== undefined &&
    (typeof raw.radical !== "string" || !VALID_RADICAL_KINDS.has(raw.radical))
  ) {
    return {
      ok: false,
      error: { code: "schema", detail: "Invalid radical kind" },
    };
  }
  if (!Array.isArray(raw.children)) {
    return {
      ok: false,
      error: { code: "schema", detail: "Radical children must be an array" },
    };
  }

  const children: RadicalNode[] = [];
  for (const child of raw.children) {
    const childRes = validateRadicalNode(child, depth + 1);
    if (!childRes.ok) return childRes;
    children.push(childRes.value);
  }

  const node: RadicalNode = {
    element: raw.element,
    children,
  };
  if (raw.position !== undefined) node.position = raw.position;
  if (raw.radical !== undefined) {
    node.radical = raw.radical as RadicalNode["radical"];
  }
  return { ok: true, value: node };
}

export function validateKanjiVgEntry(
  raw: unknown,
): Result<KanjiVgEntry, KanjiVgValidationError> {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: { code: "schema", detail: "KanjiVgEntry must be an object" },
    };
  }
  if (typeof raw.kanji !== "string" || raw.kanji.trim().length === 0) {
    return {
      ok: false,
      error: { code: "schema", detail: "Missing kanji character" },
    };
  }
  if (
    typeof raw.codepoint !== "string" ||
    !CODEPOINT_REGEX.test(raw.codepoint)
  ) {
    return {
      ok: false,
      error: { code: "schema", detail: "Invalid KanjiVG codepoint" },
    };
  }
  if (!Array.isArray(raw.strokes)) {
    return {
      ok: false,
      error: { code: "schema", detail: "Strokes must be an array" },
    };
  }
  if (
    raw.strokes.length > MAX_KANJI_STROKES ||
    (typeof raw.strokeCount === "number" && raw.strokeCount > MAX_KANJI_STROKES)
  ) {
    return {
      ok: false,
      error: {
        code: "stroke-limit",
        detail: `Kanji exceeds ${MAX_KANJI_STROKES} strokes`,
      },
    };
  }
  if (raw.strokes.length === 0) {
    return {
      ok: false,
      error: { code: "schema", detail: "Kanji must have at least 1 stroke" },
    };
  }
  if (
    typeof raw.strokeCount !== "number" ||
    !Number.isInteger(raw.strokeCount) ||
    raw.strokeCount !== raw.strokes.length
  ) {
    return {
      ok: false,
      error: {
        code: "schema",
        detail: "strokeCount must match strokes.length",
      },
    };
  }

  const strokes: KanjiStroke[] = [];
  for (let i = 0; i < raw.strokes.length; i++) {
    const item = raw.strokes[i];
    if (!isRecord(item)) {
      return {
        ok: false,
        error: { code: "schema", detail: `Stroke ${i + 1} must be an object` },
      };
    }
    if (
      typeof item.order !== "number" ||
      !Number.isInteger(item.order) ||
      item.order < 1 ||
      item.order > MAX_KANJI_STROKES
    ) {
      return {
        ok: false,
        error: { code: "schema", detail: `Stroke ${i + 1} has invalid order` },
      };
    }
    const dRes = validateStrokePathD(item.d);
    if (!dRes.ok) return dRes;
    if (item.type !== undefined && typeof item.type !== "string") {
      return {
        ok: false,
        error: {
          code: "schema",
          detail: `Stroke ${i + 1} type must be a string`,
        },
      };
    }
    const stroke: KanjiStroke = { order: item.order, d: dRes.value };
    if (item.type !== undefined) stroke.type = item.type;
    strokes.push(stroke);
  }

  if (!Array.isArray(raw.radicals)) {
    return {
      ok: false,
      error: { code: "schema", detail: "Radicals must be an array" },
    };
  }
  const radicals: RadicalNode[] = [];
  for (const r of raw.radicals) {
    const radRes = validateRadicalNode(r, 0);
    if (!radRes.ok) return radRes;
    radicals.push(radRes.value);
  }

  return {
    ok: true,
    value: {
      kanji: raw.kanji,
      codepoint: raw.codepoint.toLowerCase(),
      strokeCount: raw.strokeCount,
      strokes,
      radicals,
    },
  };
}
