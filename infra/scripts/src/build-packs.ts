import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ComparisonLinkReport } from "../../../frontend/src/core/content/comparisonLinks";
import { buildMinnaKnowledgeGraph } from "../../../frontend/src/core/content/knowledgeGraph";
import {
  type ContentPack,
  LEVELS,
  type Level,
  PACK_PROFILES,
  PACK_TABLES,
  type PackManifest,
  type PackProfile,
  type PackTable,
} from "../../../frontend/src/core/content/types";
import {
  isVersion,
  validatePack,
} from "../../../frontend/src/core/content/validate";
import { tableFilename } from "./write-table";

function checkPack(pack: unknown): void {
  const result = validatePack(pack);
  if (!result.ok) throw new Error(`Invalid pack: ${result.error.detail}`);
}

function checkMetadata(level: Level, version: string): void {
  if (!LEVELS.includes(level) || !isVersion(version)) {
    throw new Error("Invalid pack level or version");
  }
}

function checkProfile(profile: PackProfile): void {
  if (!PACK_PROFILES.includes(profile)) {
    throw new Error(`Invalid pack profile: "${String(profile)}"`);
  }
}

const SHA256_HEX = /^[0-9a-f]{64}$/i;

function isValidManifestObject(
  value: unknown,
  expectedLevel: Level,
  expectedVersion: string,
): value is PackManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  if (m.level !== expectedLevel || m.version !== expectedVersion) return false;
  if (m.profile !== undefined && !PACK_PROFILES.some((p) => p === m.profile)) {
    return false;
  }
  if (
    typeof m.counts !== "object" ||
    m.counts === null ||
    Array.isArray(m.counts) ||
    typeof m.sha256 !== "object" ||
    m.sha256 === null ||
    Array.isArray(m.sha256)
  ) {
    return false;
  }
  const counts = m.counts as Record<string, unknown>;
  const sha256 = m.sha256 as Record<string, unknown>;
  for (const table of PACK_TABLES) {
    const count = counts[table];
    const digest = sha256[table];
    if (
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 0
    ) {
      return false;
    }
    if (typeof digest !== "string" || !SHA256_HEX.test(digest)) {
      return false;
    }
  }
  return true;
}

export function buildPack(
  level: Level,
  contentDir: string,
  outDir: string,
  version: string,
  mirrorDir?: string,
  profile?: PackProfile,
): PackManifest {
  checkMetadata(level, version);
  if (profile !== undefined) checkProfile(profile);
  const bytes = new Map<PackTable, Buffer>();
  const tables: Record<string, unknown> = {};
  const counts = {} as Record<PackTable, number>;
  const sha256 = {} as Record<PackTable, string>;
  for (const table of PACK_TABLES) {
    const data = readFileSync(join(contentDir, tableFilename(table)));
    const rows: unknown = JSON.parse(data.toString("utf8"));
    bytes.set(table, data);
    tables[table] = rows;
    counts[table] = Array.isArray(rows) ? rows.length : 0;
    sha256[table] = createHash("sha256").update(data).digest("hex");
  }
  const manifest: PackManifest =
    profile !== undefined
      ? { level, version, counts, sha256, profile }
      : { level, version, counts, sha256 };
  checkPack({ ...tables, manifest });

  const destinations = [outDir, ...(mirrorDir ? [mirrorDir] : [])].map((dir) =>
    join(dir, level, version),
  );
  for (const packDir of destinations) {
    try {
      const previous: unknown = JSON.parse(
        readFileSync(join(packDir, "manifest.json"), "utf8"),
      );
      if (!isValidManifestObject(previous, level, version)) {
        throw new Error(
          `Corrupt or invalid existing manifest for ${level}/${version}`,
        );
      }
      if (profile === undefined) {
        if (!isDeepStrictEqual(previous, manifest)) {
          throw new Error(
            `Pack content already exists for ${level}/${version}; bump the version`,
          );
        }
      } else {
        const previousProfile: PackProfile =
          previous.profile ?? "personal-study";
        if (
          previousProfile === profile &&
          !isDeepStrictEqual(
            {
              level: previous.level,
              version: previous.version,
              counts: previous.counts,
              sha256: previous.sha256,
            },
            { level, version, counts, sha256 },
          )
        ) {
          throw new Error(
            `Pack content already exists for ${level}/${version}; bump the version`,
          );
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  for (const packDir of destinations) {
    mkdirSync(packDir, { recursive: true });
    for (const [table, data] of bytes)
      writeFileSync(join(packDir, tableFilename(table)), data);
    writeFileSync(
      join(packDir, "manifest.json"),
      JSON.stringify(manifest, null, 1),
      "utf8",
    );
  }
  return manifest;
}

export function writeIndex(
  outDir: string,
  entries: { level: Level; version: string; hasExams?: boolean }[],
  profile?: PackProfile,
): void {
  if (profile !== undefined) checkProfile(profile);
  const levels = entries.map(({ level, version, hasExams }) => {
    checkMetadata(level, version);
    return {
      level,
      version,
      path: `${level}/${version}`,
      ...(profile !== undefined ? { profile } : {}),
      ...(typeof hasExams === "boolean" ? { hasExams } : {}),
    };
  });
  const payload = profile !== undefined ? { profile, levels } : { levels };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, "index.json"),
    JSON.stringify(payload, null, 1),
    "utf8",
  );
}

export function formatComparisonLinkReport(
  level: Level,
  report: ComparisonLinkReport,
): string | null {
  if (report.unmatched.length === 0) return null;
  let totalParts = 0;
  for (const parts of report.partsByComparisonId.values()) {
    totalParts += parts.length;
  }
  const matchedParts = totalParts - report.unmatched.length;
  const lines = [
    `[packs] ${level} comparison links: ${matchedParts}/${totalParts} parts matched, ${report.unmatched.length} unmatched:`,
    ...report.unmatched.map(
      ({ comparisonId, group, part }) =>
        `  - ${comparisonId} (${group}): ${part}`,
    ),
  ];
  return lines.join("\n");
}

export function formatKnowledgeGraphReport(
  level: Level,
  pack: ContentPack,
): string {
  const s = buildMinnaKnowledgeGraph(pack).stats();
  return `[packs] ${level} knowledge graph: vocab=${s.vocabEdges}, kanji=${s.kanjiEdges}, verbPairs=${s.verbPairEdges}, keigo=${s.keigoEdges}, comparisons=${s.comparisonEdges}`;
}
