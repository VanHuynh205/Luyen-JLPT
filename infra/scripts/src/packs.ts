import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { buildComparisonLinks } from "../../../frontend/src/core/content/comparisonLinks";
import {
  type ContentPack,
  type GrammarComparison,
  type GrammarPattern,
  LEVELS,
  type Level,
  PACK_TABLES,
  type PackManifest,
  type PackProfile,
  type ReadingPassage,
} from "../../../frontend/src/core/content/types";
import { isVersion } from "../../../frontend/src/core/content/validate";
import {
  buildPack,
  formatComparisonLinkReport,
  formatKnowledgeGraphReport,
  writeIndex,
} from "./build-packs";
import { assertExamDatasetTotals, buildExams, verifyExams } from "./exams";
import { PUBLIC_OPEN_EXTENSION_IDS, verifyExtensionsIndex } from "./extensions";
import {
  auditFuriganaString,
  findUnannotatedKanji,
  hasKanji,
} from "./verify-furigana";
import {
  findCrossLevelIdCollisions,
  verifyN3AgainstDataset,
} from "./verify-n3";
import { removedIds, verifyN4AgainstDataset, verifyPack } from "./verify-packs";
import { tableFilename } from "./write-table";

export type { PackProfile };

export interface BuildPacksOptions {
  profile?: PackProfile;
  experimental?: boolean;
  allowPartial?: boolean;
}

export interface VerifyPacksOptions {
  profile?: PackProfile;
  previousN4?: string;
  experimental?: boolean;
  allowPartial?: boolean;
}

interface ReleaseEntry {
  level: Level;
  version: string;
  path: string;
  profile: PackProfile;
  hasExams?: boolean;
}

const sampleBase = {
  level: "n3",
  version: "1.0.0",
  path: "n3/1.0.0",
} as const;
const tableFiles = PACK_TABLES.map(tableFilename);
const packFiles = [...tableFiles, "manifest.json"];
const PERSONAL_AUDIO_PATTERN = /(?:^|[^a-z])nemo(?:[^a-z]|$)|voicevox/i;
const PERSONAL_STUDY_EXPECTED_EXAMS = 9;
const PERSONAL_STUDY_EXPECTED_QUESTIONS = 719;

function isCiEnvironment(env: NodeJS.ProcessEnv): boolean {
  const ci = env.CI?.trim().toLowerCase();
  const gha = env.GITHUB_ACTIONS?.trim().toLowerCase();
  return ci === "true" || ci === "1" || gha === "true";
}

export function resolvePackProfile(
  rawProfile?: string,
  env: NodeJS.ProcessEnv = process.env,
): PackProfile {
  const candidate =
    rawProfile?.trim() || env.PACK_PROFILE?.trim() || "public-open";
  if (candidate !== "public-open" && candidate !== "personal-study") {
    throw new Error(
      `Invalid pack profile "${candidate}". Expected "public-open" or "personal-study".`,
    );
  }
  if (candidate === "personal-study" && isCiEnvironment(env)) {
    throw new Error(
      "Refusing to run personal-study pack profile in CI (CI/GITHUB_ACTIONS is set). Use public-open instead.",
    );
  }
  return candidate;
}

function hasExamDataset(root: string): boolean {
  return existsSync(join(root, "infra/dataset_n4_exams/exams"));
}

function hasEmittedExams(dir: string, level: Level): boolean {
  const indexPath = join(dir, level, "exams/index.json");
  if (!existsSync(indexPath)) return false;
  try {
    const parsed = JSON.parse(readFileSync(indexPath, "utf8")) as {
      exams?: unknown;
    };
    return Array.isArray(parsed.exams) && parsed.exams.length > 0;
  } catch {
    return false;
  }
}

function resolveConsistentHasExams(
  profile: PackProfile,
  output: string,
  published: string,
  level: Level,
): boolean {
  if (profile !== "personal-study") return false;
  const outputHasExams = hasEmittedExams(output, level);
  const publishedHasExams = hasEmittedExams(published, level);
  if (outputHasExams !== publishedHasExams) {
    throw new Error(
      `Inconsistent emitted exams for ${level}: infra/packs hasExams=${outputHasExams}, frontend/public/packs hasExams=${publishedHasExams}`,
    );
  }
  return outputHasExams;
}

function isPersonalArtifactFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  if (
    PERSONAL_AUDIO_PATTERN.test(lower) ||
    lower.startsWith("audio-n4-exams")
  ) {
    return true;
  }
  if (lower.endsWith(".tar")) {
    const allowed = [...PUBLIC_OPEN_EXTENSION_IDS].some(
      (id) => lower === `${id}.tar` || lower.startsWith(`${id}-`),
    );
    return !allowed;
  }
  return false;
}

function collectPublicOpenDisallowed(rootDir: string): {
  files: string[];
  examDirs: string[];
} {
  const files: string[] = [];
  const examDirs: string[] = [];
  if (!existsSync(rootDir)) return { files, examDirs };
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "exams") {
          examDirs.push(fullPath);
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile() && isPersonalArtifactFile(entry.name)) {
        files.push(fullPath);
      }
    }
  };
  walk(rootDir);
  return { files, examDirs };
}

function pruneEmptyParentDirs(
  startDir: string,
  rootDir: string,
  protectedDirs: ReadonlySet<string>,
): void {
  let current = startDir;
  while (current !== rootDir && current.startsWith(rootDir)) {
    if (protectedDirs.has(current) || !existsSync(current)) break;
    if (readdirSync(current).length > 0) break;
    rmSync(current, { recursive: true, force: true });
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function readRelease(
  root: string,
  level: "n4" | "n3",
  relDir: string,
  profile: PackProfile,
): ReleaseEntry {
  const versionPath = join(root, relDir, "VERSION");
  const version = readFileSync(versionPath, "utf8").trim();
  if (!isVersion(version)) throw new Error(`Invalid ${relDir}/VERSION`);
  return { level, version, path: `${level}/${version}`, profile };
}

function readOptionalRelease(
  root: string,
  level: "n4" | "n3",
  relDir: string,
  profile: PackProfile,
): ReleaseEntry | null {
  if (!existsSync(join(root, relDir, "VERSION"))) return null;
  return readRelease(root, level, relDir, profile);
}

function contentDir(
  root: string,
  level: "n4" | "n3",
  profile: PackProfile,
  hasRealN3: boolean,
): string {
  if (profile === "public-open") {
    return join(
      root,
      "infra/content",
      level === "n4" ? "n4-open-sample" : "n3-open-sample",
    );
  }
  if (level === "n4") return join(root, "infra/content/n4");
  return join(root, "infra/content", hasRealN3 ? "n3" : "n3-sample");
}

function cleanStalePackFiles(packDir: string): void {
  for (const file of packFiles) {
    rmSync(join(packDir, file), { force: true });
  }
  if (existsSync(packDir) && readdirSync(packDir).length === 0) {
    rmSync(packDir, { recursive: true, force: true });
  }
}

function cleanPublicOpenStaleArtifacts(
  dir: string,
  releases: ReleaseEntry[],
): void {
  if (!existsSync(dir)) return;
  const activeByLevel = new Map(releases.map((r) => [r.level, r.version]));
  const protectedDirs = new Set<string>([
    dir,
    ...releases.map((r) => join(dir, r.level)),
    ...releases.map((r) => join(dir, r.path)),
  ]);

  const { files, examDirs } = collectPublicOpenDisallowed(dir);
  for (const examDir of examDirs) {
    rmSync(examDir, { recursive: true, force: true });
    pruneEmptyParentDirs(dirname(examDir), dir, protectedDirs);
  }
  for (const filePath of files) {
    rmSync(filePath, { force: true });
    pruneEmptyParentDirs(dirname(filePath), dir, protectedDirs);
  }

  for (const level of LEVELS) {
    const levelDir = join(dir, level);
    if (!existsSync(levelDir)) continue;
    const activeVersion = activeByLevel.get(level);
    for (const entry of readdirSync(levelDir, { withFileTypes: true })) {
      const entryPath = join(levelDir, entry.name);
      if (entry.isDirectory() && entry.name !== activeVersion) {
        cleanStalePackFiles(entryPath);
      }
    }
  }
}

function verifyPublicOpenPrefixIds(
  packDir: string,
  expectedPrefix: string,
  releasePath: string,
): string[] {
  const errors: string[] = [];
  for (const table of PACK_TABLES) {
    const filename = tableFilename(table);
    const rows = JSON.parse(readFileSync(join(packDir, filename), "utf8")) as {
      id?: unknown;
    }[];
    for (const row of rows) {
      if (typeof row.id !== "string" || !row.id.startsWith(expectedPrefix)) {
        errors.push(
          `${releasePath}/${filename}: id "${String(row.id)}" must start with "${expectedPrefix}" in public-open profile`,
        );
      }
    }
  }
  return errors;
}

function findStalePublicOpenArtifacts(
  dir: string,
  releases: ReleaseEntry[],
): string[] {
  if (!existsSync(dir)) return [];
  const errors: string[] = [];
  const activeByLevel = new Map(releases.map((r) => [r.level, r.version]));

  const { files, examDirs } = collectPublicOpenDisallowed(dir);
  for (const examDir of examDirs) {
    errors.push(
      `${examDir}: personal exams directory not allowed in public-open`,
    );
  }
  for (const filePath of files) {
    errors.push(`${filePath}: disallowed personal artifact`);
  }
  for (const level of LEVELS) {
    const levelDir = join(dir, level);
    if (!existsSync(levelDir)) continue;
    const activeVersion = activeByLevel.get(level);
    for (const entry of readdirSync(levelDir, { withFileTypes: true })) {
      const entryPath = join(levelDir, entry.name);
      if (
        entry.isDirectory() &&
        entry.name !== "exams" &&
        entry.name !== activeVersion
      ) {
        const hasStalePackFile = packFiles.some((f) =>
          existsSync(join(entryPath, f)),
        );
        if (hasStalePackFile) {
          errors.push(
            `${entryPath}: stale pack version directory not allowed in public-open`,
          );
        }
      }
    }
  }
  return errors;
}

export function buildPacks(
  root: string,
  experimentalOrOptions?: boolean | BuildPacksOptions,
): void {
  const opts: BuildPacksOptions =
    typeof experimentalOrOptions === "boolean"
      ? { experimental: experimentalOrOptions }
      : (experimentalOrOptions ?? {});
  const profile = resolvePackProfile(
    opts.profile ?? "public-open",
    process.env,
  );
  const experimental = opts.experimental ?? false;
  const allowPartial = opts.allowPartial ?? false;
  const strictPersonal = profile === "personal-study" && !allowPartial;

  const output = join(root, "infra/packs");
  const published = join(root, "frontend/public/packs");

  let n3Real: ReleaseEntry | null = null;
  let releases: ReleaseEntry[];
  if (profile === "public-open") {
    const n4Open = readRelease(
      root,
      "n4",
      "infra/content/n4-open-sample",
      "public-open",
    );
    const n3Open = readRelease(
      root,
      "n3",
      "infra/content/n3-open-sample",
      "public-open",
    );
    releases = [n4Open, n3Open];
  } else {
    const n4 = readRelease(root, "n4", "infra/content/n4", "personal-study");
    if (strictPersonal) {
      n3Real = readRelease(root, "n3", "infra/content/n3", "personal-study");
      if (!existsSync(join(root, "infra/dataset_n3/jsonl"))) {
        throw new Error(
          "Missing required N3 dataset (infra/dataset_n3/jsonl) for personal-study profile",
        );
      }
      if (!hasExamDataset(root)) {
        throw new Error(
          "Missing required exam dataset (infra/dataset_n4_exams/exams) for personal-study profile",
        );
      }
      assertExamDatasetTotals(root, {
        expectedExamCount: PERSONAL_STUDY_EXPECTED_EXAMS,
        expectedTotalQuestions: PERSONAL_STUDY_EXPECTED_QUESTIONS,
      });
      releases = [n4, n3Real];
    } else {
      n3Real = readOptionalRelease(
        root,
        "n3",
        "infra/content/n3",
        "personal-study",
      );
      const sample: ReleaseEntry = { ...sampleBase, profile: "personal-study" };
      releases = [n4, ...(n3Real ? [n3Real] : experimental ? [sample] : [])];
    }
  }

  for (const release of releases) {
    const content = contentDir(
      root,
      release.level as "n4" | "n3",
      profile,
      n3Real !== null,
    );
    const manifest = buildPack(
      release.level,
      content,
      output,
      release.version,
      published,
      profile,
    );
    const comparisons = JSON.parse(
      readFileSync(join(content, tableFilename("comparisons")), "utf8"),
    ) as GrammarComparison[];
    const grammar = JSON.parse(
      readFileSync(join(content, tableFilename("grammar")), "utf8"),
    ) as GrammarPattern[];
    const linkReport = formatComparisonLinkReport(
      release.level,
      buildComparisonLinks(comparisons, grammar),
    );
    if (linkReport) console.warn(linkReport);
    const packForGraph = {
      manifest,
      vocabulary: JSON.parse(
        readFileSync(join(content, tableFilename("vocabulary")), "utf8"),
      ),
      kanji: JSON.parse(
        readFileSync(join(content, tableFilename("kanji")), "utf8"),
      ),
      compounds: JSON.parse(
        readFileSync(join(content, tableFilename("compounds")), "utf8"),
      ),
      grammar,
      comparisons,
      conjugations: JSON.parse(
        readFileSync(join(content, tableFilename("conjugations")), "utf8"),
      ),
      keigo: JSON.parse(
        readFileSync(join(content, tableFilename("keigo")), "utf8"),
      ),
      verbPairs: JSON.parse(
        readFileSync(join(content, tableFilename("verbPairs")), "utf8"),
      ),
      reading: JSON.parse(
        readFileSync(join(content, tableFilename("reading")), "utf8"),
      ),
    } as ContentPack;
    console.log(formatKnowledgeGraphReport(release.level, packForGraph));
  }

  if (profile === "personal-study" && hasExamDataset(root)) {
    buildExams(root);
  }

  const indexedReleases: ReleaseEntry[] = releases.map((release) => ({
    ...release,
    hasExams: resolveConsistentHasExams(
      profile,
      output,
      published,
      release.level,
    ),
  }));

  for (const dir of [output, published]) {
    writeIndex(dir, indexedReleases, profile);
    if (profile === "public-open") {
      cleanPublicOpenStaleArtifacts(dir, indexedReleases);
    } else if (!n3Real && !experimental) {
      for (const file of packFiles) {
        rmSync(join(dir, sampleBase.path, file), { force: true });
      }
    }
  }
}

export function verifyPacks(
  root: string,
  previousOrOptions?: string | VerifyPacksOptions,
): void {
  const opts: VerifyPacksOptions =
    typeof previousOrOptions === "string"
      ? { previousN4: previousOrOptions }
      : (previousOrOptions ?? {});
  const profile = resolvePackProfile(
    opts.profile ?? "public-open",
    process.env,
  );
  const previousN4 = opts.previousN4;
  const experimental = opts.experimental ?? false;
  const allowPartial = opts.allowPartial ?? false;
  const strictPersonal = profile === "personal-study" && !allowPartial;

  const output = join(root, "infra/packs");
  const published = join(root, "frontend/public/packs");
  const readIndex = (dir: string): unknown =>
    JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
  const index = readIndex(output);

  const expectedHasExams = (level: Level): boolean =>
    resolveConsistentHasExams(profile, output, published, level);

  let n4: ReleaseEntry;
  let n3: ReleaseEntry | null;
  let releases: ReleaseEntry[];
  if (profile === "public-open") {
    n4 = {
      ...readRelease(root, "n4", "infra/content/n4-open-sample", "public-open"),
      hasExams: false,
    };
    n3 = {
      ...readRelease(root, "n3", "infra/content/n3-open-sample", "public-open"),
      hasExams: false,
    };
    releases = [n4, n3];
  } else {
    n4 = {
      ...readRelease(root, "n4", "infra/content/n4", "personal-study"),
      hasExams: expectedHasExams("n4"),
    };
    if (strictPersonal) {
      n3 = {
        ...readRelease(root, "n3", "infra/content/n3", "personal-study"),
        hasExams: expectedHasExams("n3"),
      };
      releases = [n4, n3];
    } else {
      const rawN3 = readOptionalRelease(
        root,
        "n3",
        "infra/content/n3",
        "personal-study",
      );
      n3 = rawN3 ? { ...rawN3, hasExams: expectedHasExams("n3") } : null;
      const sample: ReleaseEntry = {
        ...sampleBase,
        profile: "personal-study",
        hasExams: expectedHasExams("n3"),
      };
      releases = n3
        ? [n4, n3]
        : [
            n4,
            ...(experimental ||
            isDeepStrictEqual(index, {
              profile: "personal-study",
              levels: [n4, sample],
            })
              ? [sample]
              : []),
          ];
    }
  }

  if (
    !isDeepStrictEqual(index, { profile, levels: releases }) ||
    !isDeepStrictEqual(index, readIndex(published))
  ) {
    throw new Error("Invalid or inconsistent packs/index.json");
  }

  const errors: string[] = [];
  for (const release of releases) {
    for (const dir of [output, published]) {
      const pack = join(dir, release.path);
      for (const error of verifyPack(pack, release)) {
        errors.push(`${pack}: ${error}`);
      }
      try {
        const manifest = JSON.parse(
          readFileSync(join(pack, "manifest.json"), "utf8"),
        ) as Partial<PackManifest>;
        if (manifest.profile !== profile) {
          errors.push(
            `${pack}: manifest.profile expected "${profile}", got "${String(manifest.profile)}"`,
          );
        }
      } catch (error) {
        errors.push(`${pack}: ${String(error)}`);
      }
    }
    const source = contentDir(
      root,
      release.level as "n4" | "n3",
      profile,
      n3 !== null,
    );
    for (const file of tableFiles) {
      if (
        !readFileSync(join(source, file)).equals(
          readFileSync(join(output, release.path, file)),
        )
      ) {
        errors.push(`Source differs from built pack: ${release.path}/${file}`);
      }
    }
    const manifest = join(release.path, "manifest.json");
    if (
      !readFileSync(join(output, manifest)).equals(
        readFileSync(join(published, manifest)),
      )
    ) {
      errors.push(`Published manifest differs: ${manifest}`);
    }
    const readingRows = JSON.parse(
      readFileSync(
        join(output, release.path, tableFilename("reading")),
        "utf8",
      ),
    ) as ReadingPassage[];
    for (const passage of readingRows) {
      if (release.level === "n4" && typeof passage.textRuby !== "string") {
        errors.push(`${release.path}/reading[${passage.id}]: missing textRuby`);
        continue;
      }
      if (typeof passage.textRuby === "string") {
        for (const err of auditFuriganaString(passage.text, passage.textRuby)) {
          errors.push(
            `${release.path}/reading[${passage.id}].textRuby: ${err}`,
          );
        }
        if (release.level === "n4") {
          const unannotated = findUnannotatedKanji(passage.textRuby);
          if (unannotated.length > 0) {
            errors.push(
              `${release.path}/reading[${passage.id}].textRuby: unannotated Kanji ${unannotated.join("")}`,
            );
          }
        }
      }
    }
    const grammarRows = JSON.parse(
      readFileSync(
        join(output, release.path, tableFilename("grammar")),
        "utf8",
      ),
    ) as GrammarPattern[];
    for (const pattern of grammarRows) {
      for (let i = 0; i < pattern.examples.length; i++) {
        const example = pattern.examples[i];
        if (!example) continue;
        const needsFurigana =
          release.level === "n4" && hasKanji(example.japanese);
        if (needsFurigana && typeof example.reading !== "string") {
          errors.push(
            `${release.path}/grammar[${pattern.id}].examples[${i}]: missing reading for Kanji example`,
          );
          continue;
        }
        if (
          typeof example.reading === "string" &&
          (needsFurigana ||
            example.reading.includes("{") ||
            example.reading.includes("}"))
        ) {
          for (const err of auditFuriganaString(
            example.japanese,
            example.reading,
          )) {
            errors.push(
              `${release.path}/grammar[${pattern.id}].examples[${i}].reading: ${err}`,
            );
          }
          if (release.level === "n4") {
            const unannotated = findUnannotatedKanji(example.reading);
            if (unannotated.length > 0) {
              errors.push(
                `${release.path}/grammar[${pattern.id}].examples[${i}].reading: unannotated Kanji ${unannotated.join("")}`,
              );
            }
          }
        }
      }
    }
  }

  const pack = join(output, n4.path);
  if (profile === "public-open") {
    errors.push(...verifyPublicOpenPrefixIds(pack, "open-n4-", n4.path));
    if (n3) {
      const n3Pack = join(output, n3.path);
      errors.push(...verifyPublicOpenPrefixIds(n3Pack, "open-n3-", n3.path));
      errors.push(...findCrossLevelIdCollisions(n3Pack, pack));
    }
    for (const dir of [output, published]) {
      errors.push(...findStalePublicOpenArtifacts(dir, releases));
    }
  } else {
    errors.push(
      ...verifyN4AgainstDataset(
        pack,
        join(root, "infra/dataset_n4_minnanihongo/jsonl"),
      ),
    );
    if (n3) {
      const n3Pack = join(output, n3.path);
      const n3Dataset = join(root, "infra/dataset_n3/jsonl");
      if (existsSync(n3Dataset)) {
        errors.push(
          ...verifyN3AgainstDataset(n3Pack, n3Dataset, { n4PackDir: pack }),
        );
      } else if (strictPersonal) {
        errors.push(
          "Missing required N3 dataset (infra/dataset_n3/jsonl) for personal-study profile",
        );
      } else {
        errors.push(...findCrossLevelIdCollisions(n3Pack, pack));
      }
    }
    if (hasExamDataset(root)) {
      try {
        verifyExams(
          root,
          strictPersonal
            ? {
                expectedExamCount: PERSONAL_STUDY_EXPECTED_EXAMS,
                expectedTotalQuestions: PERSONAL_STUDY_EXPECTED_QUESTIONS,
              }
            : undefined,
        );
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    } else if (strictPersonal) {
      errors.push(
        "Missing required exam dataset (infra/dataset_n4_exams/exams) for personal-study profile",
      );
    }
  }

  if (previousN4) {
    const previous = JSON.parse(
      readFileSync(join(previousN4, "manifest.json"), "utf8"),
    );
    if (!isVersion(previous?.version))
      throw new Error("Invalid previous N4 version");
    const invalid = verifyPack(previousN4, {
      level: "n4",
      version: previous.version,
    });
    if (invalid.length)
      throw new Error(`Invalid previous N4 pack: ${invalid.join("\n")}`);
    if (previous.version === n4.version) {
      const current = JSON.parse(
        readFileSync(join(pack, "manifest.json"), "utf8"),
      );
      if (!isDeepStrictEqual(previous.sha256, current.sha256))
        errors.push(`N4 content changed without a version bump: ${n4.version}`);
    }
    const missing = removedIds(previousN4, pack);
    if (missing.length) errors.push(`Removed N4 IDs: ${missing.join(", ")}`);
  }

  errors.push(...verifyExtensionsIndex(root, { profile }));
  if (errors.length) throw new Error(errors.join("\n"));
}

function parseCliArgs(argv: string[]): {
  command: "build" | "verify";
  rawProfile?: string;
  previousN4?: string;
  experimental: boolean;
} {
  const [command, ...rest] = argv;
  if (command !== "build" && command !== "verify") {
    throw new Error(
      "Usage: packs.ts build|verify [previous-n4-pack-dir] [--profile public-open|personal-study]",
    );
  }
  let rawProfile: string | undefined;
  let previousN4: string | undefined;
  let experimental = process.env.EXPERIMENTAL_LEVELS === "1";

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--profile") {
      const next = rest[++i];
      if (!next) throw new Error("Missing value for --profile");
      rawProfile = next;
    } else if (arg.startsWith("--profile=")) {
      rawProfile = arg.slice("--profile=".length);
    } else if (arg === "--experimental") {
      experimental = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (command === "verify" && previousN4 === undefined) {
      previousN4 = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return { command, rawProfile, previousN4, experimental };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  try {
    const { command, rawProfile, previousN4, experimental } = parseCliArgs(
      process.argv.slice(2),
    );
    const profile = resolvePackProfile(rawProfile, process.env);
    if (command === "build") {
      buildPacks(root, { profile, experimental });
    } else {
      verifyPacks(root, { profile, previousN4, experimental });
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
