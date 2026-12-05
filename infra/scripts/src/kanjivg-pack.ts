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
import { validateKanjiVgEntry } from "../../../frontend/src/core/kanji/svgSanitizer";
import { EXTENSIONS_INDEX_FILE, writeExtensionsIndex } from "./extensions";

const FORBIDDEN_XML_REGEX =
  /<!ENTITY|<script\b|<foreignObject\b|<use\b|<image\b|\bon[a-z]+\s*=/i;

const VALID_RADICAL_KINDS = new Set(["general", "tradit", "nelson"]);
const KANJIVG_VIEWBOX = 109;
const CURVE_STEPS = 16;

export const NOTICE_KANJIVG_TEXT = `KanjiVG stroke order and radical decomposition data
Copyright (C) 2009-2026 Ulrich Apel (https://kanjivg.tagaini.net/)
Licensed under Creative Commons Attribution-Share Alike 3.0 Unported (CC BY-SA 3.0)
https://creativecommons.org/licenses/by-sa/3.0/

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

function clamp100(value: number): number {
  const scaled = Math.round((value / KANJIVG_VIEWBOX) * 100);
  if (scaled < 0) return 0;
  if (scaled > 100) return 100;
  return scaled;
}

export function sampleSvgPathToPoints(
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
    const pt: [number, number] = [
      clamp100(polyline[0][0]),
      clamp100(polyline[0][1]),
    ];
    return Array.from(
      { length: count },
      () => [pt[0], pt[1]] as [number, number],
    );
  }

  const cumulative: number[] = [0];
  for (let i = 1; i < polyline.length; i++) {
    const dx = polyline[i][0] - polyline[i - 1][0];
    const dy = polyline[i][1] - polyline[i - 1][1];
    cumulative.push(cumulative[i - 1] + Math.hypot(dx, dy));
  }
  const totalLen = cumulative[cumulative.length - 1] ?? 0;
  if (totalLen === 0) {
    const pt: [number, number] = [
      clamp100(polyline[0][0]),
      clamp100(polyline[0][1]),
    ];
    return Array.from(
      { length: count },
      () => [pt[0], pt[1]] as [number, number],
    );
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
    sampled.push([clamp100(x), clamp100(y)]);
  }
  return sampled;
}

export function buildKanjiVgPack(
  entriesList: readonly KanjiVgEntry[],
  version = "1.0.0",
): KanjiVgPack {
  const entries: Record<string, KanjiVgEntry> = {};
  const strokeIndex: StrokeIndexEntry[] = [];

  for (const entry of entriesList) {
    entries[entry.kanji] = entry;
    strokeIndex.push({
      kanji: entry.kanji,
      strokeCount: entry.strokeCount,
      vectors: entry.strokes.map((s) => sampleSvgPathToPoints(s.d, 16)),
    });
  }

  return {
    version,
    license: "CC-BY-SA-3.0",
    attribution: "KanjiVG by Ulrich Apel (CC BY-SA 3.0)",
    entries,
    strokeIndex,
  };
}

export function writeKanjiVgPack(options: {
  root: string;
  kanjivgDir: string;
  packId?: "kanjivg-n4" | "kanjivg-joyo";
  version?: string;
}): { outPath: string; entryCount: number; sha256: string } {
  const packId = options.packId ?? "kanjivg-n4";
  const version = options.version ?? "1.0.0";
  const kanjiPath = join(options.root, "infra/content/n4/kanji.json");
  const kanjiRows = JSON.parse(readFileSync(kanjiPath, "utf8")) as Array<{
    kanji: string;
  }>;

  const compiled: KanjiVgEntry[] = [];
  for (const row of kanjiRows) {
    const cp = row.kanji.codePointAt(0);
    if (cp === undefined) continue;
    const svgPath = join(
      options.kanjivgDir,
      `${cp.toString(16).padStart(5, "0")}.svg`,
    );
    if (!existsSync(svgPath)) continue;
    compiled.push(compileKanjiVgXml(readFileSync(svgPath, "utf8"), row.kanji));
  }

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
    level: packId === "kanjivg-n4" ? "n4" : "all",
    access: "public",
    url: `https://raw.githubusercontent.com/luyen-jlpt/extensions/main/${packId}.json.gz`,
    sha256,
    sizeBytes: compressed.byteLength,
    uncompressedSizeBytes: rawJson.byteLength,
    format: "json-gzip",
    license: "CC-BY-SA-3.0",
    descriptionVi:
      packId === "kanjivg-n4"
        ? "Dữ liệu thứ tự nét & bộ thủ KanjiVG cho 118 chữ Kanji N4"
        : "Dữ liệu thứ tự nét & bộ thủ KanjiVG Joyo",
  };
  writeExtensionsIndex(outDir, {
    version: "1.0.0",
    updatedAt: new Date().toISOString(),
    packs: [...existingPacks.filter((p) => p.id !== packId), nextEntry],
  });

  return { outPath, entryCount: compiled.length, sha256 };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const kanjivgDir = process.argv[2] ?? join(root, "infra/sources/kanjivg");
  const result = writeKanjiVgPack({ root, kanjivgDir });
  console.log(JSON.stringify(result, null, 2));
}
