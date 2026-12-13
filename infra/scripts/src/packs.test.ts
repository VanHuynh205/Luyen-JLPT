import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PACK_TABLES } from "../../../frontend/src/core/content/types";
import { buildPack } from "./build-packs";
import { buildPacks, resolvePackProfile, verifyPacks } from "./packs";
import { tableFilename } from "./write-table";

const infra = fileURLToPath(new URL("../../", import.meta.url));
const hasPersonalN4 =
  existsSync(join(infra, "content/n4/VERSION")) &&
  existsSync(join(infra, "dataset_n4_minnanihongo/jsonl"));
const isCi =
  /^(?:true|1)$/i.test(process.env.CI ?? "") ||
  /^true$/i.test(process.env.GITHUB_ACTIONS ?? "");
const canRunPersonal = hasPersonalN4 && !isCi;
const n4Version = hasPersonalN4
  ? readFileSync(join(infra, "content/n4/VERSION"), "utf8").trim()
  : "";
const published = "frontend/public/packs";
let root: string;

function collectIds(packDir: string): Set<string> {
  const ids = new Set<string>();
  for (const table of PACK_TABLES) {
    const rows = JSON.parse(
      readFileSync(join(packDir, tableFilename(table)), "utf8"),
    ) as Array<{ id: string }>;
    for (const row of rows) ids.add(row.id);
  }
  return ids;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jlpt-release-"));
  cpSync(join(infra, "content"), join(root, "infra/content"), {
    recursive: true,
  });
  if (existsSync(join(infra, "dataset_n4_minnanihongo/jsonl"))) {
    cpSync(
      join(infra, "dataset_n4_minnanihongo/jsonl"),
      join(root, "infra/dataset_n4_minnanihongo/jsonl"),
      { recursive: true },
    );
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("resolves pack profile with public-open default and blocks personal-study in CI", () => {
  expect(resolvePackProfile(undefined, {})).toBe("public-open");
  expect(
    resolvePackProfile(undefined, { PACK_PROFILE: "personal-study" }),
  ).toBe("personal-study");
  expect(
    resolvePackProfile("public-open", { PACK_PROFILE: "personal-study" }),
  ).toBe("public-open");
  expect(
    resolvePackProfile("public-open", { CI: "true", GITHUB_ACTIONS: "true" }),
  ).toBe("public-open");

  expect(() => resolvePackProfile("invalid-profile", {})).toThrow(
    /Invalid pack profile/i,
  );
  expect(() => resolvePackProfile("personal-study", { CI: "true" })).toThrow(
    /CI/i,
  );
  expect(() => resolvePackProfile("personal-study", { CI: "1" })).toThrow(
    /CI/i,
  );
  expect(() =>
    resolvePackProfile("personal-study", { GITHUB_ACTIONS: "true" }),
  ).toThrow(/CI|GITHUB_ACTIONS/i);
  expect(() =>
    resolvePackProfile(undefined, {
      PACK_PROFILE: "personal-study",
      CI: "true",
    }),
  ).toThrow(/CI/i);
});

it("blocks personal-study inside exported buildPacks and verifyPacks when CI or GITHUB_ACTIONS is set", () => {
  vi.stubEnv("CI", "true");
  expect(() => buildPacks(root, { profile: "personal-study" })).toThrow(/CI/i);
  expect(() => verifyPacks(root, { profile: "personal-study" })).toThrow(/CI/i);

  vi.unstubAllEnvs();
  vi.stubEnv("CI", "");
  vi.stubEnv("GITHUB_ACTIONS", "true");
  expect(() => buildPacks(root, { profile: "personal-study" })).toThrow(
    /CI|GITHUB_ACTIONS/i,
  );
  expect(() => verifyPacks(root, { profile: "personal-study" })).toThrow(
    /CI|GITHUB_ACTIONS/i,
  );
});

it("fails fast in public-open when n3-open-sample is missing", () => {
  const missingN3 = mkdtempSync(join(tmpdir(), "jlpt-missing-n3-open-"));
  try {
    cpSync(
      join(infra, "content/n4-open-sample"),
      join(missingN3, "infra/content/n4-open-sample"),
      { recursive: true },
    );
    expect(() => buildPacks(missingN3, { profile: "public-open" })).toThrow(
      /n3-open-sample|ENOENT/i,
    );
    expect(() => verifyPacks(missingN3, { profile: "public-open" })).toThrow(
      /n3-open-sample|ENOENT/i,
    );
  } finally {
    rmSync(missingN3, { recursive: true, force: true });
  }
});

it("builds and verifies public-open from a clean checkout without personal N4/N3 datasets", () => {
  const cleanRoot = mkdtempSync(join(tmpdir(), "jlpt-public-open-"));
  try {
    cpSync(
      join(infra, "content/n4-open-sample"),
      join(cleanRoot, "infra/content/n4-open-sample"),
      { recursive: true },
    );
    cpSync(
      join(infra, "content/n3-open-sample"),
      join(cleanRoot, "infra/content/n3-open-sample"),
      { recursive: true },
    );

    expect(existsSync(join(cleanRoot, "infra/content/n4"))).toBe(false);
    expect(existsSync(join(cleanRoot, "infra/dataset_n4_minnanihongo"))).toBe(
      false,
    );
    expect(existsSync(join(cleanRoot, "infra/dataset_n4_exams"))).toBe(false);
    expect(existsSync(join(cleanRoot, "infra/content/n3"))).toBe(false);

    buildPacks(cleanRoot);
    verifyPacks(cleanRoot);

    const openN4Ver = readFileSync(
      join(cleanRoot, "infra/content/n4-open-sample/VERSION"),
      "utf8",
    ).trim();
    const openN3Ver = readFileSync(
      join(cleanRoot, "infra/content/n3-open-sample/VERSION"),
      "utf8",
    ).trim();

    for (const dir of ["infra/packs", published]) {
      const index = JSON.parse(
        readFileSync(join(cleanRoot, dir, "index.json"), "utf8"),
      );
      expect(index).toEqual({
        profile: "public-open",
        levels: [
          {
            level: "n4",
            version: openN4Ver,
            path: `n4/${openN4Ver}`,
            profile: "public-open",
            hasExams: false,
          },
          {
            level: "n3",
            version: openN3Ver,
            path: `n3/${openN3Ver}`,
            profile: "public-open",
            hasExams: false,
          },
        ],
      });
      const n4Manifest = JSON.parse(
        readFileSync(
          join(cleanRoot, dir, `n4/${openN4Ver}/manifest.json`),
          "utf8",
        ),
      );
      const n3Manifest = JSON.parse(
        readFileSync(
          join(cleanRoot, dir, `n3/${openN3Ver}/manifest.json`),
          "utf8",
        ),
      );
      expect(n4Manifest.profile).toBe("public-open");
      expect(n3Manifest.profile).toBe("public-open");
      expect(existsSync(join(cleanRoot, dir, "n4/exams"))).toBe(false);
    }

    const openN4Ids = collectIds(
      join(cleanRoot, `infra/packs/n4/${openN4Ver}`),
    );
    const openN3Ids = collectIds(
      join(cleanRoot, `infra/packs/n3/${openN3Ver}`),
    );
    expect(openN4Ids.size).toBeGreaterThan(0);
    expect(openN3Ids.size).toBeGreaterThan(0);
    for (const id of openN4Ids) expect(id.startsWith("open-n4-")).toBe(true);
    for (const id of openN3Ids) expect(id.startsWith("open-n3-")).toBe(true);

    // Ensure open-n4-* IDs never collide with personal N4 Minna Supabase progress keys
    if (hasPersonalN4) {
      const personalN4Ids = collectIds(join(infra, "content/n4"));
      for (const id of openN4Ids) {
        expect(personalN4Ids.has(id)).toBe(false);
      }
    }
  } finally {
    rmSync(cleanRoot, { recursive: true, force: true });
  }
});

it("cleans stale personal-study packs, exams, and nested personal tar files when switching to public-open while keeping local-note.txt", () => {
  if (canRunPersonal) {
    const n3Dir = join(root, "infra/content/n3");
    rmSync(n3Dir, { recursive: true, force: true });
    cpSync(join(root, "infra/content/n3-sample"), n3Dir, { recursive: true });
    writeFileSync(join(n3Dir, "VERSION"), "1.0.9\n");

    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    verifyPacks(root, { profile: "personal-study", allowPartial: true });
  }

  for (const dir of ["infra/packs", published]) {
    mkdirSync(join(root, dir, "n3/1.0.9"), { recursive: true });
    writeFileSync(join(root, dir, "n3/1.0.9/vocabulary.json"), "[]");
    writeFileSync(join(root, dir, "n3/1.0.9/manifest.json"), "{}");
    writeFileSync(join(root, dir, "n3/1.0.9/local-note.txt"), "keep");
    mkdirSync(join(root, dir, "n4/exams"), { recursive: true });
    writeFileSync(join(root, dir, "n4/exams/index.json"), "{}");
    writeFileSync(join(root, dir, "audio-n4-exams-1.0.0.tar"), "tar");
    writeFileSync(join(root, dir, "voicevox-nemo-1.0.0.tar"), "tar");
    mkdirSync(join(root, dir, "extensions/n4"), { recursive: true });
    writeFileSync(
      join(root, dir, "extensions/n4/audio-n4-exams-1.0.0.tar"),
      "tar",
    );
  }

  buildPacks(root, { profile: "public-open" });
  verifyPacks(root, { profile: "public-open" });

  const openN4Ver = readFileSync(
    join(root, "infra/content/n4-open-sample/VERSION"),
    "utf8",
  ).trim();
  for (const dir of ["infra/packs", published]) {
    const index = JSON.parse(
      readFileSync(join(root, dir, "index.json"), "utf8"),
    );
    expect(index.profile).toBe("public-open");
    expect(existsSync(join(root, dir, "n3/1.0.9/vocabulary.json"))).toBe(false);
    expect(existsSync(join(root, dir, "n3/1.0.9/manifest.json"))).toBe(false);
    expect(existsSync(join(root, dir, "n3/1.0.9/local-note.txt"))).toBe(true);
    expect(existsSync(join(root, dir, "n4/exams"))).toBe(false);
    expect(existsSync(join(root, dir, "audio-n4-exams-1.0.0.tar"))).toBe(false);
    expect(existsSync(join(root, dir, "voicevox-nemo-1.0.0.tar"))).toBe(false);
    expect(
      existsSync(join(root, dir, "extensions/n4/audio-n4-exams-1.0.0.tar")),
    ).toBe(false);
    expect(existsSync(join(root, dir, "extensions"))).toBe(false);
    if (canRunPersonal && n4Version !== openN4Ver) {
      expect(existsSync(join(root, dir, `n4/${n4Version}`))).toBe(false);
    }
  }

  // Re-planting a nested personal tar after build must fail verifyPacks
  mkdirSync(join(root, published, "extensions/n4"), { recursive: true });
  writeFileSync(
    join(root, published, "extensions/n4/audio-n4-exams-1.0.0.tar"),
    "tar",
  );
  expect(() => verifyPacks(root, { profile: "public-open" })).toThrow(
    /audio-n4-exams-1\.0\.0\.tar.*personal artifact/i,
  );
  buildPacks(root, { profile: "public-open" });

  // Nested exams/ directory at arbitrary depth must fail verifyPacks and be removed by buildPacks
  mkdirSync(join(root, published, "review-extension/exams"), {
    recursive: true,
  });
  writeFileSync(
    join(root, published, "review-extension/exams/audio-n4-exams-1.0.0.tar"),
    "tar",
  );
  expect(() => verifyPacks(root, { profile: "public-open" })).toThrow(
    /review-extension[/\\]exams.*not allowed in public-open/i,
  );
  buildPacks(root, { profile: "public-open" });
  verifyPacks(root, { profile: "public-open" });
  expect(existsSync(join(root, published, "review-extension"))).toBe(false);
}, 20_000);

it("rejects non-allowlisted extensions-index.json entries in public-open profile", () => {
  buildPacks(root, { profile: "public-open" });
  const extPath = join(root, published, "extensions-index.json");

  writeFileSync(
    extPath,
    JSON.stringify({
      version: "1.0.0",
      updatedAt: "2026-12-08T00:00:00Z",
      packs: [
        {
          id: "audio-n4-exams",
          version: "1.0.0",
          level: "n4",
          format: "tar-opus",
          url: "https://cdn.example.com/audio-n4-exams-1.0.0.tar",
          sizeBytes: 1024,
          uncompressedSizeBytes: 1024,
          sha256: "a".repeat(64),
          access: "private-signed",
          license: "Personal-Study-Only",
          descriptionVi: "Personal study audio",
        },
      ],
    }),
  );
  expect(() => verifyPacks(root, { profile: "public-open" })).toThrow(
    /audio-n4-exams.*public-open/i,
  );

  writeFileSync(
    extPath,
    JSON.stringify({
      version: "1.0.0",
      updatedAt: "2026-12-08T00:00:00Z",
      packs: [
        {
          id: "kanjivg-n4",
          version: "1.0.0",
          level: "n4",
          format: "json-gzip",
          url: "https://cdn.example.com/kanjivg-n4-1.0.0.json.gz",
          sizeBytes: 1024,
          uncompressedSizeBytes: 2048,
          sha256: "b".repeat(64),
          access: "public",
          license: "CC-BY-SA-3.0",
          descriptionVi: "KanjiVG N4",
        },
      ],
    }),
  );
  expect(() => verifyPacks(root, { profile: "public-open" })).not.toThrow();
});

it.runIf(canRunPersonal)(
  "fails fast in strict personal-study before writing output when N3 content, N3 JSONL, or 9/719 exams are missing, even with experimental: true",
  () => {
    rmSync(join(root, "infra/content/n3"), { recursive: true, force: true });
    expect(() => buildPacks(root, { profile: "personal-study" })).toThrow(
      /content[/\\]n3|ENOENT/i,
    );
    expect(existsSync(join(root, "infra/packs/index.json"))).toBe(false);

    // Add N3 content but omit N3 JSONL -> buildPacks fails BEFORE writing output
    const n3Dir = join(root, "infra/content/n3");
    cpSync(join(root, "infra/content/n3-sample"), n3Dir, { recursive: true });
    writeFileSync(join(n3Dir, "VERSION"), "1.0.0\n");
    expect(() => buildPacks(root, { profile: "personal-study" })).toThrow(
      /dataset_n3\/jsonl/i,
    );
    expect(existsSync(join(root, "infra/packs/index.json"))).toBe(false);

    // Add N3 JSONL dir + incomplete exam dataset (0 exams) -> buildPacks fails BEFORE writing output
    mkdirSync(join(root, "infra/dataset_n3/jsonl"), { recursive: true });
    mkdirSync(join(root, "infra/dataset_n4_exams/exams"), { recursive: true });
    expect(() => buildPacks(root, { profile: "personal-study" })).toThrow(
      /expected 9 exams/i,
    );
    expect(existsSync(join(root, "infra/packs/index.json"))).toBe(false);
    expect(existsSync(join(root, published, "index.json"))).toBe(false);

    // Partial build succeeds, but strict verifyPacks rejects even when experimental: true
    rmSync(join(root, "infra/dataset_n3/jsonl"), {
      recursive: true,
      force: true,
    });
    buildPacks(root, { profile: "personal-study", allowPartial: true });
    expect(() => verifyPacks(root, { profile: "personal-study" })).toThrow(
      /dataset_n3\/jsonl/i,
    );
    expect(() =>
      verifyPacks(root, { profile: "personal-study", experimental: true }),
    ).toThrow(/dataset_n3\/jsonl/i);
  },
);

it.runIf(canRunPersonal)(
  "publishes N4 from VERSION and includes the N3 sample only while enabled in personal-study",
  () => {
    rmSync(join(root, "infra/content/n3"), { recursive: true, force: true });
    writeFileSync(join(root, "infra/content/n4/VERSION"), "1.2.3\n");
    buildPacks(root, {
      profile: "personal-study",
      experimental: true,
      allowPartial: true,
    });
    verifyPacks(root, {
      profile: "personal-study",
      experimental: true,
      allowPartial: true,
    });
    for (const dir of ["infra/packs", published]) {
      const manifest = JSON.parse(
        readFileSync(join(root, dir, "n3/1.0.0/manifest.json"), "utf8"),
      );
      expect(manifest.profile).toBe("personal-study");
      expect(Object.values(manifest.counts)).toEqual(Array(9).fill(2));
      writeFileSync(join(root, dir, "n3/1.0.0/local-note.txt"), "keep");
      expect(existsSync(join(root, dir, "n4/1.2.3/verb-pairs.json"))).toBe(
        true,
      );
    }
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    verifyPacks(root, { profile: "personal-study", allowPartial: true });
    for (const dir of ["infra/packs", published]) {
      expect(
        JSON.parse(readFileSync(join(root, dir, "index.json"), "utf8")),
      ).toEqual({
        profile: "personal-study",
        levels: [
          {
            level: "n4",
            version: "1.2.3",
            path: "n4/1.2.3",
            profile: "personal-study",
            hasExams: false,
          },
        ],
      });
      expect(existsSync(join(root, dir, "n3/1.0.0/vocabulary.json"))).toBe(
        false,
      );
      expect(existsSync(join(root, dir, "n3/1.0.0/local-note.txt"))).toBe(true);
    }
  },
);

it.runIf(canRunPersonal)(
  "reports a removed reading ID from the supplied previous release in personal-study",
  () => {
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    const baseline = join(root, "baseline");
    const content = join(root, "previous-content");
    cpSync(join(root, "infra/content/n4"), content, { recursive: true });
    const reading = join(content, "reading.json");
    const rows = JSON.parse(readFileSync(reading, "utf8"));
    rows[0].id = "reading-retired";
    writeFileSync(reading, JSON.stringify(rows));
    buildPack("n4", content, baseline, "0.9.0");
    expect(() =>
      verifyPacks(root, {
        profile: "personal-study",
        previousN4: join(baseline, "n4/0.9.0"),
        allowPartial: true,
      }),
    ).toThrow(/Removed N4 IDs: reading-retired/);
  },
);

it.runIf(canRunPersonal)(
  "rejects a changed public file and an index that points outside the release in personal-study",
  () => {
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    appendFileSync(join(root, published, `n4/${n4Version}/grammar.json`), " ");
    expect(() =>
      verifyPacks(root, { profile: "personal-study", allowPartial: true }),
    ).toThrow(/grammar/);
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    writeFileSync(
      join(root, "infra/packs/index.json"),
      JSON.stringify({
        profile: "personal-study",
        levels: [
          {
            level: "n4",
            version: n4Version,
            path: "../../content/n4",
            profile: "personal-study",
          },
        ],
      }),
    );
    expect(() =>
      verifyPacks(root, { profile: "personal-study", allowPartial: true }),
    ).toThrow(/index/);
  },
);

it.runIf(canRunPersonal)(
  "rejects a stale pack after a source field changes without changing IDs in personal-study",
  () => {
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    const path = join(root, "infra/content/n4/grammar.json");
    const grammar = JSON.parse(readFileSync(path, "utf8"));
    grammar[0].meaning = "Nghĩa đã hiệu đính";
    writeFileSync(path, JSON.stringify(grammar));
    expect(() =>
      verifyPacks(root, { profile: "personal-study", allowPartial: true }),
    ).toThrow(/grammar.json/);
  },
);

it.runIf(canRunPersonal)(
  "detects same-version content changes against a supplied release on a clean build in personal-study",
  () => {
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    const previous = join(root, "prior-release");
    cpSync(join(root, `infra/packs/n4/${n4Version}`), previous, {
      recursive: true,
    });
    for (const dir of ["infra/packs", published])
      rmSync(join(root, dir), { recursive: true });
    appendFileSync(join(root, "infra/content/n4/grammar.json"), " ");
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    expect(() =>
      verifyPacks(root, {
        profile: "personal-study",
        previousN4: previous,
        allowPartial: true,
      }),
    ).toThrow(/version/i);
  },
);

it.runIf(canRunPersonal)(
  "protects the published version even if the intermediate output is missing in personal-study",
  () => {
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    const file = join(root, published, `n4/${n4Version}/grammar.json`);
    const before = readFileSync(file);
    rmSync(join(root, "infra/packs"), { recursive: true });
    appendFileSync(join(root, "infra/content/n4/grammar.json"), " ");
    expect(() =>
      buildPacks(root, {
        profile: "personal-study",
        experimental: false,
        allowPartial: true,
      }),
    ).toThrow(/version/i);
    expect(readFileSync(file)).toEqual(before);
    expect(
      existsSync(join(root, `infra/packs/n4/${n4Version}/manifest.json`)),
    ).toBe(false);
  },
);

it.runIf(canRunPersonal)(
  "auto-publishes and verifies real N3 when infra/content/n3/VERSION exists without EXPERIMENTAL_LEVELS in personal-study",
  () => {
    const n3Dir = join(root, "infra/content/n3");
    rmSync(n3Dir, { recursive: true, force: true });
    cpSync(join(root, "infra/content/n3-sample"), n3Dir, { recursive: true });
    writeFileSync(join(n3Dir, "VERSION"), "1.0.0\n");

    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    verifyPacks(root, { profile: "personal-study", allowPartial: true });

    for (const dir of ["infra/packs", published]) {
      expect(
        JSON.parse(readFileSync(join(root, dir, "index.json"), "utf8")),
      ).toEqual({
        profile: "personal-study",
        levels: [
          {
            level: "n4",
            version: n4Version,
            path: `n4/${n4Version}`,
            profile: "personal-study",
            hasExams: false,
          },
          {
            level: "n3",
            version: "1.0.0",
            path: "n3/1.0.0",
            profile: "personal-study",
            hasExams: false,
          },
        ],
      });
      expect(existsSync(join(root, dir, "n3/1.0.0/vocabulary.json"))).toBe(
        true,
      );
    }

    // Cross-level ID collision between real N3 and N4 must fail verifyPacks
    const vocabPath = join(n3Dir, "vocabulary.json");
    const n4Vocab = JSON.parse(
      readFileSync(join(root, "infra/content/n4/vocabulary.json"), "utf8"),
    );
    const n3Vocab = JSON.parse(readFileSync(vocabPath, "utf8"));
    n3Vocab[0].id = n4Vocab[0].id;
    writeFileSync(vocabPath, JSON.stringify(n3Vocab, null, 1));
    writeFileSync(join(n3Dir, "VERSION"), "1.0.1\n");
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    expect(() =>
      verifyPacks(root, { profile: "personal-study", allowPartial: true }),
    ).toThrow(/collision/i);
  },
);

it.runIf(canRunPersonal)(
  "detects N3-vs-N4 ID collisions whenever infra/content/n3/VERSION exists even without dataset_n3/jsonl in personal-study",
  () => {
    const n3Dir = join(root, "infra/content/n3");
    rmSync(n3Dir, { recursive: true, force: true });
    cpSync(join(root, "infra/content/n3-sample"), n3Dir, { recursive: true });
    writeFileSync(join(n3Dir, "VERSION"), "1.0.0\n");
    expect(existsSync(join(root, "infra/dataset_n3/jsonl"))).toBe(false);

    const kanjiPath = join(n3Dir, "kanji.json");
    const n4Kanji = JSON.parse(
      readFileSync(join(root, "infra/content/n4/kanji.json"), "utf8"),
    );
    const n3Kanji = JSON.parse(readFileSync(kanjiPath, "utf8"));
    n3Kanji[0].id = n4Kanji[0].id;
    writeFileSync(kanjiPath, JSON.stringify(n3Kanji, null, 1));

    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    expect(() =>
      verifyPacks(root, { profile: "personal-study", allowPartial: true }),
    ).toThrow(/cross-level ID collision with N4/i);
  },
);

it("rejects mismatched hasExams in public-open index.json", () => {
  buildPacks(root, { profile: "public-open" });
  verifyPacks(root, { profile: "public-open" });

  for (const dir of ["infra/packs", published]) {
    const indexPath = join(root, dir, "index.json");
    const index = JSON.parse(readFileSync(indexPath, "utf8")) as {
      profile: string;
      levels: Array<Record<string, unknown>>;
    };
    index.levels[0] = { ...index.levels[0], hasExams: true };
    writeFileSync(indexPath, JSON.stringify(index, null, 1));
  }

  expect(() => verifyPacks(root, { profile: "public-open" })).toThrow(
    /packs\/index\.json/i,
  );
});

it.runIf(canRunPersonal)(
  "emits hasExams: true for N4 when exams exist, false for N3 without exams, and rejects hasExams mismatches in verifyPacks",
  () => {
    const n3Dir = join(root, "infra/content/n3");
    rmSync(n3Dir, { recursive: true, force: true });
    cpSync(join(root, "infra/content/n3-sample"), n3Dir, { recursive: true });
    writeFileSync(join(n3Dir, "VERSION"), "1.0.0\n");

    const examsDir = join(root, "infra/dataset_n4_exams/exams");
    mkdirSync(examsDir, { recursive: true });
    writeFileSync(
      join(examsDir, "n4-2024-07.json"),
      JSON.stringify({
        id: "n4-2024-07",
        level: "n4",
        year: 2024,
        month: 7,
        code: "2024-07",
        title: "Đề thi JLPT N4 tháng 7/2024",
        answerSourceSummary: "official_key",
        hasListeningScript: false,
        hasSourceAudio: false,
        sections: [
          {
            key: "vocab",
            title: "Từ vựng",
            titleJa: "言語知識（文字・語彙）",
            durationSeconds: 1500,
            audioAvailable: false,
            groups: [
              {
                id: "v-m1",
                label: "問題1",
                instructionJa: "読み方をえらびなさい。",
                instructionVi: "Chọn cách đọc đúng.",
                questions: [
                  {
                    id: "n4-2024-07-v1",
                    number: 1,
                    prompt: "[[学校]]へ行きます。",
                    promptRuby: "[[{学校|がっこう}]]へ{行|い}きます。",
                    choices: ["がっこう", "かっこう", "がくこう", "かくこう"],
                    answerIndex: 0,
                    answerSource: "official_key",
                    translation: "Đi đến trường.",
                    explanation: "学校 là がっこう.",
                  },
                ],
              },
            ],
          },
          {
            key: "grammar_reading",
            title: "Ngữ pháp & Đọc hiểu",
            titleJa: "言語知識（文法）・読解",
            durationSeconds: 3300,
            audioAvailable: false,
            groups: [
              {
                id: "g-m1",
                label: "問題1",
                instructionJa: "（　）に入るものをえらびなさい。",
                instructionVi: "Chọn đáp án điền vào chỗ trống.",
                questions: [
                  {
                    id: "n4-2024-07-g1",
                    number: 1,
                    prompt: "雨が降って（　）ます。",
                    promptRuby: "{雨|あめ}が{降|ふ}って（　）ます。",
                    choices: ["い", "あ", "お", "し"],
                    answerIndex: 0,
                    answerSource: "official_key",
                    translation: "Trời đang mưa.",
                    explanation: "Dùng ています.",
                  },
                ],
              },
            ],
          },
          {
            key: "listening",
            title: "Nghe hiểu",
            titleJa: "聴解",
            durationSeconds: 2100,
            audioAvailable: false,
            groups: [],
          },
        ],
      }),
    );

    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    verifyPacks(root, { profile: "personal-study", allowPartial: true });

    for (const dir of ["infra/packs", published]) {
      expect(
        JSON.parse(readFileSync(join(root, dir, "index.json"), "utf8")),
      ).toEqual({
        profile: "personal-study",
        levels: [
          {
            level: "n4",
            version: n4Version,
            path: `n4/${n4Version}`,
            profile: "personal-study",
            hasExams: true,
          },
          {
            level: "n3",
            version: "1.0.0",
            path: "n3/1.0.0",
            profile: "personal-study",
            hasExams: false,
          },
        ],
      });
    }

    // Flipping N4 hasExams to false when exams are emitted must fail verifyPacks
    for (const dir of ["infra/packs", published]) {
      const indexPath = join(root, dir, "index.json");
      const index = JSON.parse(readFileSync(indexPath, "utf8")) as {
        profile: string;
        levels: Array<Record<string, unknown>>;
      };
      index.levels[0] = { ...index.levels[0], hasExams: false };
      writeFileSync(indexPath, JSON.stringify(index, null, 1));
    }
    expect(() =>
      verifyPacks(root, { profile: "personal-study", allowPartial: true }),
    ).toThrow(/packs\/index\.json/i);

    // Restoring index and removing emitted exam index must also fail verifyPacks
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });
    rmSync(join(root, published, "n4/exams/index.json"));
    expect(() =>
      verifyPacks(root, { profile: "personal-study", allowPartial: true }),
    ).toThrow(/Inconsistent emitted exams/i);
  },
);

it.runIf(canRunPersonal)(
  "throws explicitly when infra/packs and frontend/public/packs disagree on emitted exams (M8)",
  () => {
    buildPacks(root, {
      profile: "personal-study",
      experimental: false,
      allowPartial: true,
    });

    // Stage an emitted exam index in infra/packs ONLY (not in frontend/public/packs)
    mkdirSync(join(root, "infra/packs/n4/exams"), { recursive: true });
    writeFileSync(
      join(root, "infra/packs/n4/exams/index.json"),
      JSON.stringify({ exams: [{ id: "n4-2024-07" }] }),
    );

    // Even though both index.json files currently have hasExams: false, verifyPacks must fail
    expect(() =>
      verifyPacks(root, { profile: "personal-study", allowPartial: true }),
    ).toThrow(/Inconsistent emitted exams for n4/i);

    // buildPacks must also refuse to silently emit hasExams: false when staging trees disagree
    expect(() =>
      buildPacks(root, {
        profile: "personal-study",
        experimental: false,
        allowPartial: true,
      }),
    ).toThrow(/Inconsistent emitted exams for n4/i);
  },
);
