import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const KANJIUM_NOTICE = `Kanjium Pitch Accent Dictionary Data
Source: https://github.com/mifunetoshiro/kanjium
License: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)
https://creativecommons.org/licenses/by-sa/4.0/
`;

export function parseKanjiumTsv(
  tsv: string,
  allowedWords: Set<string>,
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
    const key = `${word}|${reading}`;
    if (!allowedWords.has(key)) continue;

    const downsteps: number[] = [];
    for (const part of accentRaw.split(",")) {
      const cleaned = part.trim();
      if (!/^\d+$/.test(cleaned)) continue;
      const value = Number.parseInt(cleaned, 10);
      if (Number.isSafeInteger(value) && value >= 0) {
        downsteps.push(value);
      }
    }
    if (downsteps.length > 0) {
      result[key] = downsteps;
    }
  }
  return result;
}

export function buildPitchPack(
  root: string,
  kanjiumTsvPath: string,
): { outPath: string; entryCount: number; sha256: string } {
  if (!existsSync(kanjiumTsvPath)) {
    throw new Error(`Missing Kanjium TSV file: ${kanjiumTsvPath}`);
  }
  const vocabPath = join(root, "infra/content/n4/vocabulary.json");
  const vocab = JSON.parse(readFileSync(vocabPath, "utf8")) as Array<{
    word: string;
    reading: string;
  }>;
  const allowedWords = new Set(
    vocab.map((row) => `${row.word}|${row.reading}`),
  );
  const pitchMap = parseKanjiumTsv(
    readFileSync(kanjiumTsvPath, "utf8"),
    allowedWords,
  );

  const outDir = join(root, "infra/extensions-dist/n4");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "pitch-n4.json");
  const payload = Buffer.from(`${JSON.stringify(pitchMap, null, 2)}\n`, "utf8");
  writeFileSync(outPath, payload);
  writeFileSync(join(outDir, "NOTICE-KANJIUM.txt"), KANJIUM_NOTICE, "utf8");
  const sha256 = createHash("sha256").update(payload).digest("hex");
  return { outPath, entryCount: Object.keys(pitchMap).length, sha256 };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const tsvPath =
    process.argv[2] ?? join(root, "infra/sources/kanjium-accents.txt");
  const result = buildPitchPack(root, tsvPath);
  console.log(JSON.stringify(result, null, 2));
}
