import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { buildComparisonLinks } from "../../../frontend/src/core/content/comparisonLinks";
import {
  type ContentPack,
  type GrammarComparison,
  type GrammarPattern,
  PACK_TABLES,
  type ReadingPassage,
} from "../../../frontend/src/core/content/types";
import { isVersion } from "../../../frontend/src/core/content/validate";
import {
  buildPack,
  formatComparisonLinkReport,
  formatKnowledgeGraphReport,
  writeIndex,
} from "./build-packs";
import { buildExams, verifyExams } from "./exams";
import { verifyExtensionsIndex } from "./extensions";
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

const sample = { level: "n3", version: "1.0.0", path: "n3/1.0.0" } as const;
const tableFiles = PACK_TABLES.map(tableFilename);
const packFiles = [...tableFiles, "manifest.json"];

function hasExamDataset(root: string): boolean {
  return existsSync(join(root, "infra/dataset_n4_exams/exams"));
}

function contentDir(
  root: string,
  level: "n4" | "n3",
  hasRealN3: boolean,
): string {
  if (level === "n4") return join(root, "infra/content/n4");
  return join(root, "infra/content", hasRealN3 ? "n3" : "n3-sample");
}

function n4Release(root: string) {
  const version = readFileSync(
    join(root, "infra/content/n4/VERSION"),
    "utf8",
  ).trim();
  if (!isVersion(version)) throw new Error("Invalid infra/content/n4/VERSION");
  return { level: "n4" as const, version, path: `n4/${version}` };
}

function n3Release(root: string) {
  const versionFile = join(root, "infra/content/n3/VERSION");
  if (!existsSync(versionFile)) return null;
  const version = readFileSync(versionFile, "utf8").trim();
  if (!isVersion(version)) throw new Error("Invalid infra/content/n3/VERSION");
  return { level: "n3" as const, version, path: `n3/${version}` };
}

export function buildPacks(root: string, experimental: boolean): void {
  const output = join(root, "infra/packs");
  const published = join(root, "frontend/public/packs");
  const n3 = n3Release(root);
  const releases = [
    n4Release(root),
    ...(n3 ? [n3] : experimental ? [sample] : []),
  ];
  for (const release of releases) {
    const content = contentDir(root, release.level, n3 !== null);
    const manifest = buildPack(
      release.level,
      content,
      output,
      release.version,
      published,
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
  for (const dir of [output, published]) {
    writeIndex(dir, releases);
    if (!n3 && !experimental) {
      for (const file of packFiles)
        rmSync(join(dir, sample.path, file), { force: true });
    }
  }
  if (hasExamDataset(root)) buildExams(root);
}

export function verifyPacks(root: string, previousN4?: string): void {
  const output = join(root, "infra/packs");
  const published = join(root, "frontend/public/packs");
  const n4 = n4Release(root);
  const n3 = n3Release(root);
  const readIndex = (dir: string): unknown =>
    JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
  const index = readIndex(output);
  const releases = n3
    ? [n4, n3]
    : [
        n4,
        ...(isDeepStrictEqual(index, { levels: [n4, sample] }) ? [sample] : []),
      ];
  if (
    !isDeepStrictEqual(index, { levels: releases }) ||
    !isDeepStrictEqual(index, readIndex(published))
  ) {
    throw new Error("Invalid or inconsistent packs/index.json");
  }
  const errors: string[] = [];
  for (const release of releases) {
    for (const dir of [output, published]) {
      const pack = join(dir, release.path);
      for (const error of verifyPack(pack, release))
        errors.push(`${pack}: ${error}`);
    }
    const source = contentDir(root, release.level, n3 !== null);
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
    } else {
      errors.push(...findCrossLevelIdCollisions(n3Pack, pack));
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
  if (hasExamDataset(root)) {
    try {
      verifyExams(root);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  errors.push(...verifyExtensionsIndex(root));
  if (errors.length) throw new Error(errors.join("\n"));
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  try {
    const [command, previousN4, ...rest] = process.argv.slice(2);
    if (command === "build" && previousN4 === undefined)
      buildPacks(root, process.env.EXPERIMENTAL_LEVELS === "1");
    else if (command === "verify" && !rest.length)
      verifyPacks(root, previousN4);
    else
      throw new Error("Usage: packs.ts build | verify [previous-n4-pack-dir]");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
