import { isVersion } from "../content/validate";
import type { Result } from "../result";
import {
  type LookupComponentEntry,
  RADICALS_EDRDG_LICENSE,
  RADICALS_EDRDG_SOURCE,
  type RadicalsEdrdgPack,
} from "./radicalsTypes";

export type RadicalsValidationError = {
  code: "schema" | "license" | "source" | "unsafe-text";
  detail: string;
};

const FORBIDDEN_PART2_RE = /radkfile2|kradfile2|jim\s+rose/i;
const HTML_TAG_RE = /<[^>]+>/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateSafeText(
  value: unknown,
  field: string,
): Result<string, RadicalsValidationError> {
  if (typeof value !== "string" || value.trim().length === 0) {
    return {
      ok: false,
      error: { code: "schema", detail: `${field} must be a non-empty string` },
    };
  }
  if (value.includes("\0")) {
    return {
      ok: false,
      error: { code: "unsafe-text", detail: `${field} contains null byte` },
    };
  }
  if (value.includes("\uFFFD")) {
    return {
      ok: false,
      error: {
        code: "unsafe-text",
        detail: `${field} contains replacement character U+FFFD`,
      },
    };
  }
  if (HTML_TAG_RE.test(value)) {
    return {
      ok: false,
      error: { code: "unsafe-text", detail: `${field} contains HTML tags` },
    };
  }
  if (FORBIDDEN_PART2_RE.test(value)) {
    return {
      ok: false,
      error: {
        code: "source",
        detail: `${field} references forbidden Part 2 / Jim Rose source`,
      },
    };
  }
  return { ok: true, value };
}

export function validateRadicalsPack(
  raw: unknown,
): Result<RadicalsEdrdgPack, RadicalsValidationError> {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      error: { code: "schema", detail: "Radicals pack must be a plain object" },
    };
  }

  if (!isVersion(raw.version)) {
    return {
      ok: false,
      error: { code: "schema", detail: "Invalid semver version" },
    };
  }

  if (raw.license !== RADICALS_EDRDG_LICENSE) {
    return {
      ok: false,
      error: {
        code: "license",
        detail: `License must be ${RADICALS_EDRDG_LICENSE}`,
      },
    };
  }

  if (raw.source !== RADICALS_EDRDG_SOURCE) {
    return {
      ok: false,
      error: {
        code: "source",
        detail: `Source must be ${RADICALS_EDRDG_SOURCE}`,
      },
    };
  }

  const attributionRes = validateSafeText(raw.attribution, "attribution");
  if (!attributionRes.ok) return attributionRes;

  if (!Array.isArray(raw.components) || raw.components.length === 0) {
    return {
      ok: false,
      error: {
        code: "schema",
        detail: "components must be a non-empty array",
      },
    };
  }

  const seenSymbols = new Set<string>();
  const components: LookupComponentEntry[] = [];

  for (let i = 0; i < raw.components.length; i++) {
    const item = raw.components[i];
    if (!isPlainObject(item)) {
      return {
        ok: false,
        error: {
          code: "schema",
          detail: `components[${i}] must be a plain object`,
        },
      };
    }

    const symbolRes = validateSafeText(item.symbol, `components[${i}].symbol`);
    if (!symbolRes.ok) return symbolRes;
    if (seenSymbols.has(symbolRes.value)) {
      return {
        ok: false,
        error: {
          code: "schema",
          detail: `Duplicate component symbol: ${symbolRes.value}`,
        },
      };
    }
    seenSymbols.add(symbolRes.value);

    if (
      typeof item.strokes !== "number" ||
      !Number.isSafeInteger(item.strokes) ||
      item.strokes < 1
    ) {
      return {
        ok: false,
        error: {
          code: "schema",
          detail: `components[${i}].strokes must be a positive integer`,
        },
      };
    }

    if (!Array.isArray(item.kanji) || item.kanji.length === 0) {
      return {
        ok: false,
        error: {
          code: "schema",
          detail: `components[${i}].kanji must be a non-empty array`,
        },
      };
    }

    const kanji: string[] = [];
    for (let j = 0; j < item.kanji.length; j++) {
      const kRes = validateSafeText(
        item.kanji[j],
        `components[${i}].kanji[${j}]`,
      );
      if (!kRes.ok) return kRes;
      kanji.push(kRes.value);
    }

    if (
      item.isKatakanaSubstitute !== undefined &&
      typeof item.isKatakanaSubstitute !== "boolean"
    ) {
      return {
        ok: false,
        error: {
          code: "schema",
          detail: `components[${i}].isKatakanaSubstitute must be a boolean`,
        },
      };
    }

    const entry: LookupComponentEntry = {
      symbol: symbolRes.value,
      strokes: item.strokes,
      kanji,
    };

    if (item.isKatakanaSubstitute !== undefined) {
      entry.isKatakanaSubstitute = item.isKatakanaSubstitute;
    }
    if (item.noteVi !== undefined) {
      const noteRes = validateSafeText(item.noteVi, `components[${i}].noteVi`);
      if (!noteRes.ok) return noteRes;
      entry.noteVi = noteRes.value;
    }

    components.push(entry);
  }

  return {
    ok: true,
    value: {
      version: raw.version,
      license: RADICALS_EDRDG_LICENSE,
      source: RADICALS_EDRDG_SOURCE,
      attribution: attributionRes.value,
      components,
    },
  };
}
