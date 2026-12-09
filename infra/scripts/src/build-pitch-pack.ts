import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type PitchEntry,
  normalizePitchLookupKey,
  splitMorae,
} from "../../../frontend/src/core/audio/pitch";
import { type PackProfile, resolvePackProfile } from "./packs";
import { parseUniDicCsv } from "./tokenizer-unidic";

const KANJIUM_NOTICE = `Kanjium Pitch Accent Dictionary Data
Source: https://github.com/mifunetoshiro/kanjium
License: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)
https://creativecommons.org/licenses/by-sa/4.0/
`;

const UNIDIC_NOTICE = `NINJAL UniDic CWJ 2.1.2 Accent Data (aType)
Source: https://clrd.ninjal.ac.jp/unidic/
License: BSD-3-Clause
`;

const WIKTIONARY_NOTICE = `Wiktionary / Kaikki Japanese Pitch Accent Data (Tokyo dialect only)
Source: https://en.wiktionary.org/ / https://kaikki.org/
License: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)
https://creativecommons.org/licenses/by-sa/4.0/
`;

export type PitchPackLevel = "n4" | "n3";

export interface VocabPitchInput {
  id?: string;
  word: string;
  reading: string;
  wordType?: string;
  dictForm?: string;
  dictReading?: string;
  isPoliteMasuVerb?: boolean;
}

export interface BuildPitchPackOptions {
  level?: PitchPackLevel;
  profile?: PackProfile;
  env?: NodeJS.ProcessEnv;
  vocabPath?: string;
  kanjiumTsvPath?: string;
  unidicCsvPath?: string;
  wiktionaryJsonlPath?: string;
  outDir?: string;
}

export interface BuildPitchPackResult {
  outPath: string;
  entryCount: number;
  sha256: string;
  vocabPath: string;
  level: PitchPackLevel;
  profile: PackProfile;
}

// Polite 〜ます attaches to i-row or e-row verb stems (連用形), never a/u/o-row.
const POLITE_MASU_STEM_END_RE =
  /[いきぎしじちぢにひびぴみりえけげせぜてでねへべぺめれ]$/;
const DISALLOWED_MASU_CHARS_RE = /[\s・/、。？?]/;
// Plain dictionary verbs whose stem ends in i/e-row before ます (not polite 〜ます).
const PLAIN_MASU_VERBS = new Set(["励ます|はげます", "はげます|はげます"]);
// Verified N4 compound verbs containing に that follow OJAD 〜ます [n-1].
const VERIFIED_POLITE_COMPOUND_VERBS = new Set([
  "間に合います|まにあいます",
  "気に入ります|きにいります",
  "役に立ちます|やくにたちます",
]);
const NON_VERB_WORD_TYPES = new Set([
  "danh từ",
  "phó từ",
  "tính từ い",
  "tính từ な",
  "trợ từ",
  "liên từ",
  "thán từ",
  "đại từ",
  "số từ",
]);

const TOKYO_TAG_RE =
  /(?:^|[\s/,(])(?:tokyo|東京|hyojungo|hyōjungo|標準語)(?:$|[\s/),])/i;
const NON_TOKYO_REGION_RE =
  /(?:osaka|kyoto|keihan|kansai|kinki|nagoya|kyushu|tohoku|hokkaido|okinawa|kagoshima|hiroshima|hakata|大阪|京都|京阪|関西|近畿)/i;

function splitKey(key: string): [string, string] {
  const idx = key.indexOf("|");
  if (idx < 0) return [key, ""];
  return [key.slice(0, idx), key.slice(idx + 1)];
}

function dedupeValidDownsteps(values: number[], reading: string): number[] {
  const maxMora = splitMorae(reading).length;
  if (maxMora === 0) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const v of values) {
    if (Number.isSafeInteger(v) && v >= 0 && v <= maxMora && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function hasPhraseParticle(word: string): boolean {
  if (word.includes("を")) return true;
  // Particle に inside a phrase (single verb 死にます has に directly before ます).
  if (/に(?!ます$)/.test(word)) return true;
  // Particle が inside a phrase (rejects clauses like 子どもがいます, 犬がいます, 目が覚めます;
  // allows verb stems がり/がし/がっ/がわ and leading がっかり).
  if (/.が(?!(?:ります|します|っ|わ)$)/.test(word)) return true;
  // Particle と between noun and verb (e.g. 母と話します) or leading particle と before Kanji (～と言います).
  if (/[\p{Script=Han}\p{Script=Katakana}]と\p{Script=Han}/u.test(word)) {
    return true;
  }
  if (/^と\p{Script=Han}/u.test(word)) return true;
  return false;
}

function isNonVerbWordType(wordType: string | undefined): boolean {
  if (!wordType) return false;
  const segments = wordType
    .split(/[/・,、]/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  if (segments.length === 0) return false;
  return segments.every((seg) => NON_VERB_WORD_TYPES.has(seg));
}

export function deriveMasuPitch(
  word: string,
  reading: string,
  meta?: {
    isPoliteMasuVerb?: boolean;
    dictForm?: string;
    dictReading?: string;
  },
): PitchEntry | null {
  if (meta?.isPoliteMasuVerb === false) return null;

  const key = normalizePitchLookupKey(word, reading);
  const [normWord, normReading] = splitKey(key);
  if (!normWord || !normReading) return null;
  if (
    DISALLOWED_MASU_CHARS_RE.test(normWord) ||
    DISALLOWED_MASU_CHARS_RE.test(normReading)
  ) {
    return null;
  }
  if (!normWord.endsWith("ます") || !normReading.endsWith("ます")) {
    return null;
  }
  if (normWord.includes("を")) return null;
  if (
    meta?.isPoliteMasuVerb !== true &&
    !VERIFIED_POLITE_COMPOUND_VERBS.has(key) &&
    hasPhraseParticle(normWord)
  ) {
    return null;
  }
  if (PLAIN_MASU_VERBS.has(key)) return null;

  const stemReading = normReading.slice(0, -2);
  if (!stemReading || !POLITE_MASU_STEM_END_RE.test(stemReading)) {
    return null;
  }

  const moraCount = splitMorae(normReading).length;
  if (moraCount < 3) return null;

  const entry: PitchEntry = {
    downsteps: [moraCount - 1],
    source: "ojad-masu",
    matchType: "exact",
  };
  if (meta?.dictForm?.trim()) entry.dictWord = meta.dictForm.trim();
  if (meta?.dictReading?.trim()) entry.dictReading = meta.dictReading.trim();
  return entry;
}

export function parseKanjiumTsv(
  tsv: string,
  allowedKeys: Set<string>,
): Record<string, number[]> {
  const result: Record<string, number[]> = {};
  for (const rawLine of tsv.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols.length < 3) continue;
    const word = cols[0]?.trim() ?? "";
    const reading = cols[1]?.trim() ?? "";
    const accentRaw = cols[2]?.trim() ?? "";
    if (!word || !reading || !accentRaw) continue;
    const key = normalizePitchLookupKey(word, reading);
    if (!allowedKeys.has(key)) continue;

    const [, normReading] = splitKey(key);
    const parsed: number[] = [];
    for (const part of accentRaw.split(",")) {
      const cleaned = part.trim();
      if (!/^\d+$/.test(cleaned)) continue;
      parsed.push(Number.parseInt(cleaned, 10));
    }
    const downsteps = dedupeValidDownsteps(parsed, normReading);
    if (downsteps.length > 0) {
      result[key] = downsteps;
    }
  }
  return result;
}

export function parseUniDicAccent(
  csvText: string,
  allowedKeys: Set<string>,
): Map<string, PitchEntry> {
  const result = new Map<string, PitchEntry>();
  for (const entry of parseUniDicCsv(csvText)) {
    if (!entry.pitch || entry.pitch.length === 0) continue;
    const key = normalizePitchLookupKey(entry.surface, entry.readingKatakana);
    if (!allowedKeys.has(key) || result.has(key)) continue;

    const [, normReading] = splitKey(key);
    const downsteps = dedupeValidDownsteps(entry.pitch, normReading);
    if (downsteps.length > 0) {
      result.set(key, {
        downsteps,
        source: "unidic",
        matchType: "exact",
      });
    }
  }
  return result;
}

function collectRegionLabels(obj: Record<string, unknown>): string[] {
  const labels: string[] = [];
  for (const field of ["region", "dialect", "accentRegion"]) {
    if (typeof obj[field] === "string" && obj[field].trim()) {
      labels.push(obj[field].trim());
    }
  }
  for (const field of ["tags", "raw_tags"]) {
    const arr = obj[field];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === "string" && item.trim()) {
          labels.push(item.trim());
        }
      }
    }
  }
  return labels;
}

function isStrictlyTokyo(labels: string[]): boolean {
  if (labels.length === 0) return false;
  let hasTokyo = false;
  for (const label of labels) {
    if (NON_TOKYO_REGION_RE.test(label)) return false;
    if (TOKYO_TAG_RE.test(label)) hasTokyo = true;
  }
  return hasTokyo;
}

function parseRawDownsteps(raw: unknown): number[] {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? [raw] : [];
  }
  if (Array.isArray(raw)) {
    return raw.filter(
      (n): n is number =>
        typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    );
  }
  if (typeof raw === "string") {
    const out: number[] = [];
    const bracketMatches = [...raw.matchAll(/\[(\d+)\]/g)];
    if (bracketMatches.length > 0) {
      for (const m of bracketMatches) {
        out.push(Number.parseInt(m[1], 10));
      }
      return out;
    }
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (/^\d+$/.test(trimmed)) {
        out.push(Number.parseInt(trimmed, 10));
      }
    }
    return out;
  }
  return [];
}

function extractWiktionarySoundDownsteps(
  obj: Record<string, unknown>,
): number[] {
  for (const field of ["downsteps", "downstep", "accent"]) {
    if (obj[field] !== undefined) {
      const parsed = parseRawDownsteps(obj[field]);
      if (parsed.length > 0) return parsed;
    }
  }
  return [];
}

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export function parseWiktionaryTokyoPitch(
  jsonl: string,
  allowedKeys: Set<string>,
): Map<string, PitchEntry> {
  const result = new Map<string, PitchEntry>();

  const recordCandidate = (
    word: string,
    reading: string,
    labels: string[],
    rawDownsteps: number[],
  ) => {
    if (!word || !reading || rawDownsteps.length === 0) return;
    if (!isStrictlyTokyo(labels)) return;

    const key = normalizePitchLookupKey(word, reading);
    if (!allowedKeys.has(key)) return;

    const [, normReading] = splitKey(key);
    const existing = result.get(key)?.downsteps ?? [];
    const merged = dedupeValidDownsteps(
      [...existing, ...rawDownsteps],
      normReading,
    );
    if (merged.length > 0) {
      result.set(key, {
        downsteps: merged,
        source: "wiktionary-tokyo",
        matchType: "exact",
      });
    }
  };

  for (const rawLine of jsonl.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      continue;
    }
    const obj = parsed as Record<string, unknown>;
    const word = pickString(obj, ["word"]);
    if (!word) continue;

    const topReading = pickString(obj, ["reading", "hira", "kana"]);
    const topLabels = collectRegionLabels(obj);

    if (Array.isArray(obj.sounds)) {
      for (const rawSound of obj.sounds) {
        if (
          typeof rawSound !== "object" ||
          rawSound === null ||
          Array.isArray(rawSound)
        ) {
          continue;
        }
        const sound = rawSound as Record<string, unknown>;
        const reading =
          pickString(sound, ["reading", "hira", "kana", "other"]) || topReading;
        const labels = [...topLabels, ...collectRegionLabels(sound)];
        const downsteps = extractWiktionarySoundDownsteps(sound);
        recordCandidate(word, reading, labels, downsteps);
      }
    } else {
      const downsteps = extractWiktionarySoundDownsteps(obj);
      recordCandidate(word, topReading, topLabels, downsteps);
    }
  }

  return result;
}

export function mergePitchSources(
  vocab: VocabPitchInput[],
  sources: {
    kanjiumTsv?: string;
    unidicCsv?: string;
    wiktionaryJsonl?: string;
  },
): Record<string, PitchEntry> {
  const sourceAllowedKeys = new Set<string>();
  for (const row of vocab) {
    sourceAllowedKeys.add(normalizePitchLookupKey(row.word, row.reading));
    if (row.dictForm && row.dictReading) {
      sourceAllowedKeys.add(
        normalizePitchLookupKey(row.dictForm, row.dictReading),
      );
    }
  }

  const kanjium = sources.kanjiumTsv
    ? parseKanjiumTsv(sources.kanjiumTsv, sourceAllowedKeys)
    : {};
  const unidic = sources.unidicCsv
    ? parseUniDicAccent(sources.unidicCsv, sourceAllowedKeys)
    : new Map<string, PitchEntry>();
  const wiktionary = sources.wiktionaryJsonl
    ? parseWiktionaryTokyoPitch(sources.wiktionaryJsonl, sourceAllowedKeys)
    : new Map<string, PitchEntry>();

  const lookupBase = (key: string): PitchEntry | undefined => {
    const k = kanjium[key];
    if (k && k.length > 0) {
      return { downsteps: k, source: "kanjium", matchType: "exact" };
    }
    return unidic.get(key) ?? wiktionary.get(key);
  };

  const result: Record<string, PitchEntry> = {};

  for (const row of vocab) {
    const key = normalizePitchLookupKey(row.word, row.reading);
    if (result[key]) continue;

    // 1-3. Kanjium -> UniDic aType -> Wiktionary Tokyo
    const exact = lookupBase(key);
    if (exact) {
      result[key] = exact;
      continue;
    }

    // 4. OJAD 〜ます [n-1]
    const inferredPoliteFlag =
      row.isPoliteMasuVerb !== undefined
        ? row.isPoliteMasuVerb
        : isNonVerbWordType(row.wordType)
          ? false
          : undefined;
    const ojad = deriveMasuPitch(row.word, row.reading, {
      isPoliteMasuVerb: inferredPoliteFlag,
      dictForm: row.dictForm,
      dictReading: row.dictReading,
    });
    if (ojad) {
      result[key] = ojad;
      continue;
    }

    // 5. Dictionary-form fallback
    if (row.dictForm && row.dictReading) {
      const dictKey = normalizePitchLookupKey(row.dictForm, row.dictReading);
      const dictBase = lookupBase(dictKey);
      if (dictBase) {
        result[key] = {
          downsteps: dictBase.downsteps,
          source: dictBase.source,
          matchType: "dictionary-form",
          dictWord: row.dictForm.trim(),
          dictReading: row.dictReading.trim(),
        };
      }
    }
  }

  return result;
}

function isPathInside(targetPath: string, parentDir: string): boolean {
  const normalizedTarget = targetPath.toLowerCase();
  const normalizedParent = parentDir.toLowerCase();
  return (
    normalizedTarget === normalizedParent ||
    normalizedTarget.startsWith(`${normalizedParent}${sep}`)
  );
}

function isPersonalVocabPath(root: string, resolvedVocabPath: string): boolean {
  const personalDirs = [
    resolve(root, "infra/content/n4"),
    resolve(root, "infra/content/n3"),
    resolve(root, "infra/content/n3-sample"),
  ];
  return personalDirs.some((dir) => isPathInside(resolvedVocabPath, dir));
}

function assertSafeOutDir(
  root: string,
  profile: PackProfile,
  resolvedOutDir: string,
): void {
  if (profile === "personal-study") {
    const publicStagingDirs = [
      resolve(root, "infra/extensions-dist/n4"),
      resolve(root, "infra/extensions-dist/n3"),
      resolve(root, "frontend/public"),
      resolve(root, "infra/packs"),
      resolve(root, "frontend/dist"),
    ];
    if (publicStagingDirs.some((dir) => isPathInside(resolvedOutDir, dir))) {
      throw new Error(
        `Refusing public staging outDir "${resolvedOutDir}" under personal-study profile.`,
      );
    }
  } else {
    const personalOutDir = resolve(root, "infra/extensions-dist/personal");
    const hasPersonalSegment = resolvedOutDir
      .split(sep)
      .some((seg) => seg.toLowerCase() === "personal");
    if (isPathInside(resolvedOutDir, personalOutDir) || hasPersonalSegment) {
      throw new Error(
        `Refusing personal outDir "${resolvedOutDir}" under public-open profile.`,
      );
    }
  }
}

function resolveVocabPath(
  root: string,
  level: PitchPackLevel,
  profile: PackProfile,
  customVocabPath?: string,
): string {
  if (customVocabPath) {
    const resolvedVocab = resolve(root, customVocabPath);
    if (profile === "public-open" && isPersonalVocabPath(root, resolvedVocab)) {
      throw new Error(
        `Refusing personal vocabulary path "${resolvedVocab}" under public-open profile.`,
      );
    }
    if (!existsSync(resolvedVocab)) {
      throw new Error(`Missing vocabulary file: ${resolvedVocab}`);
    }
    return resolvedVocab;
  }

  const openSamplePath = resolve(
    root,
    `infra/content/${level}-open-sample/vocabulary.json`,
  );
  if (profile === "public-open") {
    if (!existsSync(openSamplePath)) {
      throw new Error(`Missing public-open vocabulary file: ${openSamplePath}`);
    }
    return openSamplePath;
  }

  const personalPath = resolve(root, `infra/content/${level}/vocabulary.json`);
  if (existsSync(personalPath)) return personalPath;
  if (existsSync(openSamplePath)) return openSamplePath;

  throw new Error(
    `Missing vocabulary file for level ${level} (checked ${personalPath} and ${openSamplePath})`,
  );
}

export function buildPitchPack(
  root: string,
  kanjiumTsvPathOrOptions?: string | BuildPitchPackOptions,
  extraOptions?: BuildPitchPackOptions,
): BuildPitchPackResult {
  const options: BuildPitchPackOptions =
    typeof kanjiumTsvPathOrOptions === "string"
      ? { ...extraOptions, kanjiumTsvPath: kanjiumTsvPathOrOptions }
      : { ...kanjiumTsvPathOrOptions, ...extraOptions };

  const level: PitchPackLevel = options.level ?? "n4";
  const profile: PackProfile = resolvePackProfile(options.profile, options.env);
  const kanjiumTsvPath = options.kanjiumTsvPath;
  if (kanjiumTsvPath && !existsSync(kanjiumTsvPath)) {
    throw new Error(`Missing Kanjium TSV file: ${kanjiumTsvPath}`);
  }
  if (options.unidicCsvPath && !existsSync(options.unidicCsvPath)) {
    throw new Error(`Missing UniDic CSV file: ${options.unidicCsvPath}`);
  }
  if (options.wiktionaryJsonlPath && !existsSync(options.wiktionaryJsonlPath)) {
    throw new Error(
      `Missing Wiktionary JSONL file: ${options.wiktionaryJsonlPath}`,
    );
  }

  const vocabPath = resolveVocabPath(root, level, profile, options.vocabPath);
  const vocab = JSON.parse(
    readFileSync(vocabPath, "utf8"),
  ) as VocabPitchInput[];

  if (
    profile === "public-open" &&
    isPathInside(vocabPath, resolve(root, "infra/content"))
  ) {
    const invalidRow = vocab.find(
      (row) => typeof row.id !== "string" || !row.id.startsWith("open-"),
    );
    if (invalidRow) {
      throw new Error(
        `Refusing non-open or missing vocabulary id "${String(invalidRow.id ?? "")}" from "${vocabPath}" under public-open profile.`,
      );
    }
  }

  const pitchMap = mergePitchSources(vocab, {
    kanjiumTsv: kanjiumTsvPath
      ? readFileSync(kanjiumTsvPath, "utf8")
      : undefined,
    unidicCsv: options.unidicCsvPath
      ? readFileSync(options.unidicCsvPath, "utf8")
      : undefined,
    wiktionaryJsonl: options.wiktionaryJsonlPath
      ? readFileSync(options.wiktionaryJsonlPath, "utf8")
      : undefined,
  });

  const defaultOutDir =
    profile === "personal-study"
      ? resolve(root, `infra/extensions-dist/personal/${level}`)
      : resolve(root, `infra/extensions-dist/${level}`);
  const outDir = options.outDir ? resolve(root, options.outDir) : defaultOutDir;
  assertSafeOutDir(root, profile, outDir);
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `pitch-${level}.json`);
  const payload = Buffer.from(`${JSON.stringify(pitchMap, null, 2)}\n`, "utf8");
  writeFileSync(outPath, payload);
  if (kanjiumTsvPath) {
    writeFileSync(join(outDir, "NOTICE-KANJIUM.txt"), KANJIUM_NOTICE, "utf8");
  }
  if (options.unidicCsvPath) {
    writeFileSync(join(outDir, "NOTICE-UNIDIC.txt"), UNIDIC_NOTICE, "utf8");
  }
  if (options.wiktionaryJsonlPath) {
    writeFileSync(
      join(outDir, "NOTICE-WIKTIONARY.txt"),
      WIKTIONARY_NOTICE,
      "utf8",
    );
  }
  const sha256 = createHash("sha256").update(payload).digest("hex");
  return {
    outPath,
    entryCount: Object.keys(pitchMap).length,
    sha256,
    vocabPath,
    level,
    profile,
  };
}

function parseCliArgs(argv: string[], root: string): BuildPitchPackOptions {
  const options: BuildPitchPackOptions = {};
  let positionalKanjium: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg.startsWith("--level=")) {
      const val = arg.slice("--level=".length);
      if (val !== "n4" && val !== "n3") {
        throw new Error(`Invalid --level value: ${val} (expected n4 or n3)`);
      }
      options.level = val;
    } else if (arg === "--level") {
      const val = argv[++i];
      if (val !== "n4" && val !== "n3") {
        throw new Error(`Invalid --level value: ${val} (expected n4 or n3)`);
      }
      options.level = val;
    } else if (arg.startsWith("--profile=")) {
      const val = arg.slice("--profile=".length);
      if (val !== "public-open" && val !== "personal-study") {
        throw new Error(`Invalid --profile value: ${val}`);
      }
      options.profile = val;
    } else if (arg.startsWith("--vocab=")) {
      options.vocabPath = arg.slice("--vocab=".length);
    } else if (arg.startsWith("--kanjium=")) {
      options.kanjiumTsvPath = arg.slice("--kanjium=".length);
    } else if (arg.startsWith("--unidic=")) {
      options.unidicCsvPath = arg.slice("--unidic=".length);
    } else if (arg.startsWith("--wiktionary=")) {
      options.wiktionaryJsonlPath = arg.slice("--wiktionary=".length);
    } else if (arg.startsWith("--out-dir=")) {
      options.outDir = arg.slice("--out-dir=".length);
    } else if (!arg.startsWith("-") && !positionalKanjium) {
      positionalKanjium = arg;
    }
  }

  options.kanjiumTsvPath =
    options.kanjiumTsvPath ??
    positionalKanjium ??
    join(root, "infra/sources/kanjium-accents.txt");
  return options;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const options = parseCliArgs(process.argv.slice(2), root);
  const result = buildPitchPack(root, options);
  console.log(JSON.stringify(result, null, 2));
}
