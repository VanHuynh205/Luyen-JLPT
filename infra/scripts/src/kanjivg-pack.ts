import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import type {
  ExtensionPackEntry,
  ExtensionsIndex,
} from "../../../frontend/src/core/extensions/types";
import { safeJsonParse } from "../../../frontend/src/core/extensions/validate";
import type {
  KanjiStroke,
  KanjiVgEntry,
  KanjiVgPack,
  RadicalNode,
  StrokeIndexEntry,
} from "../../../frontend/src/core/kanji/kanjivgTypes";
import { normalizeDrawnStrokes } from "../../../frontend/src/core/kanji/strokeMatcher";
import { validateKanjiVgEntry } from "../../../frontend/src/core/kanji/svgSanitizer";
import { EXTENSIONS_INDEX_FILE, writeExtensionsIndex } from "./extensions";

const FORBIDDEN_XML_REGEX =
  /<!ENTITY|<script\b|<foreignObject\b|<use\b|<image\b|\bon[a-z]+\s*=/i;

const VALID_RADICAL_KINDS = new Set(["general", "tradit", "nelson"]);
const JOYO_GRADES = new Set(["1", "2", "3", "4", "5", "6", "8"]);
const KANJIVG_VIEWBOX = 109;
const CURVE_STEPS = 16;

export type KanjiVgPackId = "kanjivg-n4" | "kanjivg-n3" | "kanjivg-joyo";

export const EXPECTED_KANJIVG_COUNTS: Readonly<Record<KanjiVgPackId, number>> =
  {
    "kanjivg-n4": 118,
    "kanjivg-n3": 330,
    "kanjivg-joyo": 2136,
  };

export interface ResolveTargetKanjiOptions {
  root: string;
  packId: KanjiVgPackId;
  kanjiListPath?: string;
  kanjidic2Path?: string;
  bunkachoJoyoPath?: string;
  allowCustomCount?: boolean;
}

export interface WriteKanjiVgPackOptions {
  root: string;
  kanjivgDir: string;
  packId?: KanjiVgPackId;
  version?: string;
  kanjiListPath?: string;
  kanjidic2Path?: string;
  bunkachoJoyoPath?: string;
  allowCustomCount?: boolean;
}

export const NOTICE_KANJIVG_TEXT = `KanjiVG stroke order and radical decomposition data (release r20260714, archive kanjivg-20260714-main.zip)
Copyright (C) 2009-2026 Ulrich Apel (https://kanjivg.tagaini.net/)
Licensed under Creative Commons Attribution-Share Alike 3.0 Unported (CC-BY-SA-3.0)
https://creativecommons.org/licenses/by-sa/3.0/
Modifications: converted SVG files into sanitized JSON stroke paths & radical trees with normalized stroke index vectors.

Distributed as an isolated optional data pack separate from AGPL-3.0-only application source code.
`;

function parseAttributes(tagBody: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (
    let match = attrRegex.exec(tagBody);
    match !== null;
    match = attrRegex.exec(tagBody)
  ) {
    const name = match[1];
    const value = match[2] ?? match[3] ?? "";
    if (name) attrs[name] = value;
  }
  return attrs;
}

export function compileKanjiVgXml(
  xml: string,
  expectedKanji: string,
): KanjiVgEntry {
  if (FORBIDDEN_XML_REGEX.test(xml)) {
    throw new Error("Forbidden or unsafe XML construct in KanjiVG input");
  }

  const cp = expectedKanji.codePointAt(0);
  if (cp === undefined) {
    throw new Error("expectedKanji must be a non-empty string");
  }
  const codepoint = cp.toString(16).padStart(5, "0");

  const strokes: KanjiStroke[] = [];
  const radicals: RadicalNode[] = [];
  const groupStack: Array<RadicalNode | null> = [];

  const tagRegex = /<\/?(?:g|path)\b[^>]*>/gi;
  for (
    let match = tagRegex.exec(xml);
    match !== null;
    match = tagRegex.exec(xml)
  ) {
    const rawTag = match[0];
    const lower = rawTag.toLowerCase();

    if (lower.startsWith("</g")) {
      groupStack.pop();
      continue;
    }

    if (lower.startsWith("<g")) {
      const selfClosing = rawTag.endsWith("/>");
      const attrs = parseAttributes(
        rawTag.slice(2, rawTag.length - (selfClosing ? 2 : 1)),
      );
      const element = attrs["kvg:element"]?.trim();
      let node: RadicalNode | null = null;

      if (element) {
        node = { element, children: [] };
        const position = attrs["kvg:position"]?.trim();
        if (position) node.position = position;
        const radical = attrs["kvg:radical"]?.trim();
        if (radical && VALID_RADICAL_KINDS.has(radical)) {
          node.radical = radical as RadicalNode["radical"];
        }

        let parent: RadicalNode | null = null;
        for (let i = groupStack.length - 1; i >= 0; i--) {
          if (groupStack[i] !== null) {
            parent = groupStack[i];
            break;
          }
        }
        if (parent) {
          parent.children.push(node);
        } else {
          radicals.push(node);
        }
      }

      if (!selfClosing) {
        groupStack.push(node);
      }
      continue;
    }

    if (lower.startsWith("<path")) {
      const selfClosing = rawTag.endsWith("/>");
      const attrs = parseAttributes(
        rawTag.slice(5, rawTag.length - (selfClosing ? 2 : 1)),
      );
      if (attrs.d !== undefined) {
        const stroke: KanjiStroke = {
          order: strokes.length + 1,
          d: attrs.d,
        };
        const strokeType = attrs["kvg:type"]?.trim();
        if (strokeType) stroke.type = strokeType;
        strokes.push(stroke);
      }
    }
  }

  const candidate: KanjiVgEntry = {
    kanji: expectedKanji,
    codepoint,
    strokeCount: strokes.length,
    strokes,
    radicals,
  };

  const validated = validateKanjiVgEntry(candidate);
  if (!validated.ok) {
    throw new Error(
      `Invalid KanjiVG entry (${validated.error.code}): ${validated.error.detail}`,
    );
  }
  return validated.value;
}

function cubicPoint(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  t: number,
): [number, number] {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const x =
    mt2 * mt * p0[0] +
    3 * mt2 * t * p1[0] +
    3 * mt * t2 * p2[0] +
    t2 * t * p3[0];
  const y =
    mt2 * mt * p0[1] +
    3 * mt2 * t * p1[1] +
    3 * mt * t2 * p2[1] +
    t2 * t * p3[1];
  return [x, y];
}

function quadPoint(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  t: number,
): [number, number] {
  const mt = 1 - t;
  const x = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0];
  const y = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1];
  return [x, y];
}

function clampInt100(value: number): number {
  const rounded = Math.round(value);
  if (rounded < 0) return 0;
  if (rounded > 100) return 100;
  return rounded;
}

function clamp100(value: number): number {
  return clampInt100((value / KANJIVG_VIEWBOX) * 100);
}

export function sampleSvgPathRaw(
  d: string,
  count = 16,
): Array<[number, number]> {
  const tokens = d.match(
    /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g,
  );
  if (!tokens || tokens.length === 0) {
    return Array.from({ length: count }, () => [0, 0] as [number, number]);
  }

  const polyline: Array<[number, number]> = [];
  let idx = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let lastCmd = "";

  const nextNum = (): number => {
    const raw = tokens[idx++];
    return raw !== undefined ? Number.parseFloat(raw) : 0;
  };
  const hasNum = (): boolean =>
    idx < tokens.length && !/^[A-Za-z]$/.test(tokens[idx] ?? "");

  while (idx < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[idx] ?? "")) {
      cmd = tokens[idx++] ?? "";
    }

    switch (cmd) {
      case "M":
      case "m": {
        let first = true;
        while (hasNum()) {
          const x = nextNum() + (cmd === "m" ? cx : 0);
          const y = nextNum() + (cmd === "m" ? cy : 0);
          cx = x;
          cy = y;
          if (first) {
            sx = x;
            sy = y;
            first = false;
          }
          polyline.push([cx, cy]);
        }
        lastCtrlX = cx;
        lastCtrlY = cy;
        lastCmd = cmd;
        break;
      }
      case "L":
      case "l": {
        while (hasNum()) {
          cx = nextNum() + (cmd === "l" ? cx : 0);
          cy = nextNum() + (cmd === "l" ? cy : 0);
          polyline.push([cx, cy]);
        }
        lastCtrlX = cx;
        lastCtrlY = cy;
        lastCmd = cmd;
        break;
      }
      case "H":
      case "h": {
        while (hasNum()) {
          cx = nextNum() + (cmd === "h" ? cx : 0);
          polyline.push([cx, cy]);
        }
        lastCtrlX = cx;
        lastCtrlY = cy;
        lastCmd = cmd;
        break;
      }
      case "V":
      case "v": {
        while (hasNum()) {
          cy = nextNum() + (cmd === "v" ? cy : 0);
          polyline.push([cx, cy]);
        }
        lastCtrlX = cx;
        lastCtrlY = cy;
        lastCmd = cmd;
        break;
      }
      case "C":
      case "c": {
        while (hasNum()) {
          const rel = cmd === "c";
          const x1 = nextNum() + (rel ? cx : 0);
          const y1 = nextNum() + (rel ? cy : 0);
          const x2 = nextNum() + (rel ? cx : 0);
          const y2 = nextNum() + (rel ? cy : 0);
          const x = nextNum() + (rel ? cx : 0);
          const y = nextNum() + (rel ? cy : 0);
          const p0: [number, number] = [cx, cy];
          for (let step = 1; step <= CURVE_STEPS; step++) {
            polyline.push(
              cubicPoint(p0, [x1, y1], [x2, y2], [x, y], step / CURVE_STEPS),
            );
          }
          lastCtrlX = x2;
          lastCtrlY = y2;
          cx = x;
          cy = y;
        }
        lastCmd = cmd;
        break;
      }
      case "S":
      case "s": {
        while (hasNum()) {
          const rel = cmd === "s";
          const hasPrevCubic = /[CcSs]/.test(lastCmd);
          const x1 = hasPrevCubic ? 2 * cx - lastCtrlX : cx;
          const y1 = hasPrevCubic ? 2 * cy - lastCtrlY : cy;
          const x2 = nextNum() + (rel ? cx : 0);
          const y2 = nextNum() + (rel ? cy : 0);
          const x = nextNum() + (rel ? cx : 0);
          const y = nextNum() + (rel ? cy : 0);
          const p0: [number, number] = [cx, cy];
          for (let step = 1; step <= CURVE_STEPS; step++) {
            polyline.push(
              cubicPoint(p0, [x1, y1], [x2, y2], [x, y], step / CURVE_STEPS),
            );
          }
          lastCtrlX = x2;
          lastCtrlY = y2;
          cx = x;
          cy = y;
          lastCmd = cmd;
        }
        break;
      }
      case "Q":
      case "q": {
        while (hasNum()) {
          const rel = cmd === "q";
          const x1 = nextNum() + (rel ? cx : 0);
          const y1 = nextNum() + (rel ? cy : 0);
          const x = nextNum() + (rel ? cx : 0);
          const y = nextNum() + (rel ? cy : 0);
          const p0: [number, number] = [cx, cy];
          for (let step = 1; step <= CURVE_STEPS; step++) {
            polyline.push(quadPoint(p0, [x1, y1], [x, y], step / CURVE_STEPS));
          }
          lastCtrlX = x1;
          lastCtrlY = y1;
          cx = x;
          cy = y;
        }
        lastCmd = cmd;
        break;
      }
      case "T":
      case "t": {
        while (hasNum()) {
          const rel = cmd === "t";
          const hasPrevQuad = /[QqTt]/.test(lastCmd);
          const x1 = hasPrevQuad ? 2 * cx - lastCtrlX : cx;
          const y1 = hasPrevQuad ? 2 * cy - lastCtrlY : cy;
          const x = nextNum() + (rel ? cx : 0);
          const y = nextNum() + (rel ? cy : 0);
          const p0: [number, number] = [cx, cy];
          for (let step = 1; step <= CURVE_STEPS; step++) {
            polyline.push(quadPoint(p0, [x1, y1], [x, y], step / CURVE_STEPS));
          }
          lastCtrlX = x1;
          lastCtrlY = y1;
          cx = x;
          cy = y;
          lastCmd = cmd;
        }
        break;
      }
      case "A":
      case "a": {
        while (hasNum()) {
          const rel = cmd === "a";
          nextNum();
          nextNum();
          nextNum();
          nextNum();
          nextNum();
          cx = nextNum() + (rel ? cx : 0);
          cy = nextNum() + (rel ? cy : 0);
          polyline.push([cx, cy]);
        }
        lastCtrlX = cx;
        lastCtrlY = cy;
        lastCmd = cmd;
        break;
      }
      case "Z":
      case "z": {
        cx = sx;
        cy = sy;
        polyline.push([cx, cy]);
        lastCtrlX = cx;
        lastCtrlY = cy;
        lastCmd = cmd;
        break;
      }
      default: {
        idx++;
        break;
      }
    }
  }

  if (polyline.length === 0) {
    return Array.from({ length: count }, () => [0, 0] as [number, number]);
  }
  if (polyline.length === 1) {
    const [x, y] = polyline[0];
    return Array.from({ length: count }, () => [x, y] as [number, number]);
  }

  const cumulative: number[] = [0];
  for (let i = 1; i < polyline.length; i++) {
    const dx = polyline[i][0] - polyline[i - 1][0];
    const dy = polyline[i][1] - polyline[i - 1][1];
    cumulative.push(cumulative[i - 1] + Math.hypot(dx, dy));
  }
  const totalLen = cumulative[cumulative.length - 1] ?? 0;
  if (totalLen === 0) {
    const [x, y] = polyline[0];
    return Array.from({ length: count }, () => [x, y] as [number, number]);
  }

  const sampled: Array<[number, number]> = [];
  let seg = 1;
  for (let i = 0; i < count; i++) {
    const target = count === 1 ? 0 : (i / (count - 1)) * totalLen;
    while (seg < cumulative.length - 1 && cumulative[seg] < target) {
      seg++;
    }
    const prevDist = cumulative[seg - 1] ?? 0;
    const nextDist = cumulative[seg] ?? totalLen;
    const span = nextDist - prevDist;
    const t = span > 0 ? (target - prevDist) / span : 0;
    const p0 = polyline[seg - 1];
    const p1 = polyline[seg];
    const x = p0[0] + (p1[0] - p0[0]) * t;
    const y = p0[1] + (p1[1] - p0[1]) * t;
    sampled.push([x, y]);
  }
  return sampled;
}

export function sampleSvgPathToPoints(
  d: string,
  count = 16,
): Array<[number, number]> {
  return sampleSvgPathRaw(d, count).map(([x, y]) => [clamp100(x), clamp100(y)]);
}

export function buildKanjiVgPack(
  entriesList: readonly KanjiVgEntry[],
  version = "1.0.0",
): KanjiVgPack {
  const entries: Record<string, KanjiVgEntry> = {};
  const strokeIndex: StrokeIndexEntry[] = [];

  for (const entry of entriesList) {
    entries[entry.kanji] = entry;
    const rawStrokes = entry.strokes.map((s) => sampleSvgPathRaw(s.d, 16));
    const vectors =
      rawStrokes.length > 0
        ? normalizeDrawnStrokes(rawStrokes, 16).map((stroke) =>
            stroke.map(([x, y]) => [clampInt100(x), clampInt100(y)]),
          )
        : [];
    strokeIndex.push({
      kanji: entry.kanji,
      strokeCount: entry.strokeCount,
      vectors,
    });
  }

  return {
    version,
    license: "CC-BY-SA-3.0",
    attribution: "KanjiVG by Ulrich Apel (CC BY-SA 3.0)",
    coordSpace: "bbox-100",
    entries,
    strokeIndex,
  };
}

function formatKanjiCodepoint(kanji: string): string {
  const cp = kanji.codePointAt(0);
  if (cp === undefined) return `${kanji} (invalid)`;
  return `${kanji} (U+${cp.toString(16).toUpperCase().padStart(4, "0")})`;
}

function dedupeKanji(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    const cp = trimmed.codePointAt(0);
    if (cp === undefined) continue;
    const ch = String.fromCodePoint(cp);
    if (!seen.has(ch)) {
      seen.add(ch);
      out.push(ch);
    }
  }
  return out;
}

function parseKanjiListFile(filePath: string): string[] {
  const raw = readFileSync(filePath, "utf8");
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];

  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error(`Expected JSON array in kanji list: ${filePath}`);
    }
    const extracted: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string") {
        extracted.push(item);
      } else if (
        typeof item === "object" &&
        item !== null &&
        typeof (item as { kanji?: unknown }).kanji === "string"
      ) {
        extracted.push((item as { kanji: string }).kanji);
      }
    }
    return dedupeKanji(extracted);
  }

  const extracted: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#")) continue;
    for (const token of stripped.split(/\s+/)) {
      if (token) extracted.push(token);
    }
  }
  return dedupeKanji(extracted);
}

export function parseJoyoFromKanjidic2(xml: string): string[] {
  if (FORBIDDEN_XML_REGEX.test(xml)) {
    throw new Error("Forbidden or unsafe XML construct in KANJIDIC2 input");
  }

  const found: string[] = [];
  const charRegex = /<character\b[^>]*>([\s\S]*?)<\/character>/gi;
  for (
    let match = charRegex.exec(xml);
    match !== null;
    match = charRegex.exec(xml)
  ) {
    const block = match[1] ?? "";
    const literalMatch = /<literal>\s*([^<\s]+)\s*<\/literal>/i.exec(block);
    const gradeMatch = /<grade>\s*(\d+)\s*<\/grade>/i.exec(block);
    if (!literalMatch?.[1] || !gradeMatch?.[1]) continue;
    if (!JOYO_GRADES.has(gradeMatch[1])) continue;
    found.push(literalMatch[1]);
  }
  return dedupeKanji(found);
}

function assertExpectedKanjiCount(
  packId: KanjiVgPackId,
  kanji: readonly string[],
  allowCustomCount?: boolean,
): void {
  if (allowCustomCount) return;
  const expected = EXPECTED_KANJIVG_COUNTS[packId];
  if (kanji.length !== expected) {
    throw new Error(
      `Expected exactly ${expected} unique kanji code points for ${packId}, got ${kanji.length}`,
    );
  }
}

export function resolveTargetKanji(
  options: ResolveTargetKanjiOptions,
): string[] {
  if (options.packId === "kanjivg-joyo") {
    if (!options.kanjidic2Path) {
      throw new Error(
        'kanjivg-joyo requires "kanjidic2Path" to extract Joyo kanji by <grade>',
      );
    }
    if (!options.bunkachoJoyoPath) {
      throw new Error(
        'kanjivg-joyo requires "bunkachoJoyoPath" to verify the official Joyo codepoint set',
      );
    }

    const fromKanjidic2 = parseJoyoFromKanjidic2(
      readFileSync(options.kanjidic2Path, "utf8"),
    );
    const fromBunkacho = parseKanjiListFile(options.bunkachoJoyoPath);

    const kanjidic2Set = new Set(fromKanjidic2);
    const bunkachoSet = new Set(fromBunkacho);
    const missing = fromBunkacho.filter((k) => !kanjidic2Set.has(k));
    const extra = fromKanjidic2.filter((k) => !bunkachoSet.has(k));

    if (missing.length > 0 || extra.length > 0) {
      const missingText =
        missing.length > 0
          ? missing.map(formatKanjiCodepoint).join(", ")
          : "none";
      const extraText =
        extra.length > 0 ? extra.map(formatKanjiCodepoint).join(", ") : "none";
      throw new Error(
        `Joyo kanji mismatch between KANJIDIC2 (${fromKanjidic2.length}) and Bunkacho (${fromBunkacho.length}): missing from KANJIDIC2=[${missingText}]; extra in KANJIDIC2=[${extraText}]`,
      );
    }
    assertExpectedKanjiCount(
      options.packId,
      fromKanjidic2,
      options.allowCustomCount,
    );
    return fromKanjidic2;
  }

  const listPath =
    options.kanjiListPath ??
    join(
      options.root,
      options.packId === "kanjivg-n3"
        ? "infra/content/n3/kanji.json"
        : "infra/content/n4/kanji.json",
    );
  const kanji = parseKanjiListFile(listPath);
  assertExpectedKanjiCount(options.packId, kanji, options.allowCustomCount);
  return kanji;
}

function getPackLevel(packId: KanjiVgPackId): "n4" | "n3" | "all" {
  if (packId === "kanjivg-n4") return "n4";
  if (packId === "kanjivg-n3") return "n3";
  return "all";
}

function getPackDescriptionVi(packId: KanjiVgPackId): string {
  if (packId === "kanjivg-n4") {
    return "Dữ liệu thứ tự nét & bộ thủ KanjiVG cho 118 chữ Kanji N4";
  }
  if (packId === "kanjivg-n3") {
    return "Dữ liệu thứ tự nét & bộ thủ KanjiVG cho 330 chữ Kanji N3";
  }
  return "Dữ liệu thứ tự nét & bộ thủ KanjiVG cho 2.136 chữ Kanji Jōyō";
}

export function writeKanjiVgPack(options: WriteKanjiVgPackOptions): {
  outPath: string;
  entryCount: number;
  sha256: string;
} {
  const packId: KanjiVgPackId = options.packId ?? "kanjivg-n4";
  const version = options.version ?? "1.0.0";
  const targetKanji = resolveTargetKanji({
    root: options.root,
    packId,
    kanjiListPath: options.kanjiListPath,
    kanjidic2Path: options.kanjidic2Path,
    bunkachoJoyoPath: options.bunkachoJoyoPath,
    allowCustomCount: options.allowCustomCount,
  });

  const resolvedTargets: Array<{ kanji: string; svgPath: string }> = [];
  const missingSvgs: string[] = [];
  for (const kanji of targetKanji) {
    const cp = kanji.codePointAt(0);
    if (cp === undefined) continue;
    const codepoint = cp.toString(16).padStart(5, "0");
    const svgPath = join(options.kanjivgDir, `${codepoint}.svg`);
    if (!existsSync(svgPath)) {
      missingSvgs.push(`${formatKanjiCodepoint(kanji)} (${codepoint}.svg)`);
    } else {
      resolvedTargets.push({ kanji, svgPath });
    }
  }

  if (missingSvgs.length > 0) {
    throw new Error(
      `Missing ${missingSvgs.length} KanjiVG SVG file(s) for ${packId}: ${missingSvgs.join(", ")}`,
    );
  }

  const compiled: KanjiVgEntry[] = resolvedTargets.map(({ kanji, svgPath }) =>
    compileKanjiVgXml(readFileSync(svgPath, "utf8"), kanji),
  );

  const pack = buildKanjiVgPack(compiled, version);
  const outDir = join(options.root, "infra/extensions-dist");
  mkdirSync(outDir, { recursive: true });
  const rawJson = Buffer.from(`${JSON.stringify(pack)}\n`, "utf8");
  const compressed = gzipSync(rawJson);
  const outPath = join(outDir, `${packId}.json.gz`);
  writeFileSync(outPath, compressed);
  writeFileSync(
    join(outDir, "NOTICE-KANJIVG.txt"),
    NOTICE_KANJIVG_TEXT,
    "utf8",
  );

  const sha256 = createHash("sha256").update(compressed).digest("hex");
  const indexPath = join(outDir, EXTENSIONS_INDEX_FILE);
  const existingPacks: ExtensionPackEntry[] = existsSync(indexPath)
    ? ((safeJsonParse(readFileSync(indexPath, "utf8")) as ExtensionsIndex)
        .packs ?? [])
    : [];
  const nextEntry: ExtensionPackEntry = {
    id: packId,
    version,
    level: getPackLevel(packId),
    access: "public",
    url: `https://raw.githubusercontent.com/luyen-jlpt/extensions/main/${packId}.json.gz`,
    sha256,
    sizeBytes: compressed.byteLength,
    uncompressedSizeBytes: rawJson.byteLength,
    format: "json-gzip",
    license: "CC-BY-SA-3.0",
    descriptionVi: getPackDescriptionVi(packId),
  };
  writeExtensionsIndex(outDir, {
    version: "1.0.0",
    updatedAt: new Date().toISOString(),
    packs: [...existingPacks.filter((p) => p.id !== packId), nextEntry],
  });

  return { outPath, entryCount: compiled.length, sha256 };
}

function parseCliArgs(
  argv: readonly string[],
  root: string,
): {
  packIds: KanjiVgPackId[];
  kanjivgDir: string;
  kanjiListPath?: string;
  kanjidic2Path?: string;
  bunkachoJoyoPath?: string;
} {
  let packArg = "kanjivg-n4";
  let kanjivgDir: string | undefined;
  let kanjiListPath: string | undefined;
  let kanjidic2Path: string | undefined;
  let bunkachoJoyoPath: string | undefined;
  let positionalDir: string | undefined;

  for (const arg of argv) {
    if (arg.startsWith("--pack=")) {
      packArg = arg.slice("--pack=".length);
    } else if (arg.startsWith("--kanjivg-dir=")) {
      kanjivgDir = arg.slice("--kanjivg-dir=".length);
    } else if (arg.startsWith("--kanji-list=")) {
      kanjiListPath = arg.slice("--kanji-list=".length);
    } else if (arg.startsWith("--kanjidic2=")) {
      kanjidic2Path = arg.slice("--kanjidic2=".length);
    } else if (arg.startsWith("--bunkacho-joyo=")) {
      bunkachoJoyoPath = arg.slice("--bunkacho-joyo=".length);
    } else if (!arg.startsWith("--") && positionalDir === undefined) {
      positionalDir = arg;
    }
  }

  let packIds: KanjiVgPackId[];
  if (packArg === "all") {
    packIds = ["kanjivg-n4", "kanjivg-n3", "kanjivg-joyo"];
  } else if (
    packArg === "kanjivg-n4" ||
    packArg === "kanjivg-n3" ||
    packArg === "kanjivg-joyo"
  ) {
    packIds = [packArg];
  } else {
    throw new Error(
      `Invalid --pack value "${packArg}". Expected kanjivg-n4|kanjivg-n3|kanjivg-joyo|all`,
    );
  }

  return {
    packIds,
    kanjivgDir:
      kanjivgDir ?? positionalDir ?? join(root, "infra/sources/kanjivg"),
    kanjiListPath,
    kanjidic2Path,
    bunkachoJoyoPath,
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const parsed = parseCliArgs(process.argv.slice(2), root);
  const results = parsed.packIds.map((packId) =>
    writeKanjiVgPack({
      root,
      kanjivgDir: parsed.kanjivgDir,
      packId,
      kanjiListPath: parsed.kanjiListPath,
      kanjidic2Path: parsed.kanjidic2Path,
      bunkachoJoyoPath: parsed.bunkachoJoyoPath,
    }),
  );
  console.log(
    JSON.stringify(results.length === 1 ? results[0] : results, null, 2),
  );
}
