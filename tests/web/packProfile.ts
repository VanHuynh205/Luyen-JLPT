import { existsSync, readFileSync } from "node:fs";

export type PackProfile = "public-open" | "personal-study";

type PackIndex = {
  profile?: PackProfile;
  levels?: Array<{
    level: string;
    version: string;
    profile?: PackProfile;
  }>;
};

function parseRequestedPackProfile(raw: string | undefined): PackProfile {
  const trimmed = raw?.trim();
  if (!trimmed) return "public-open";
  if (trimmed === "public-open" || trimmed === "personal-study") {
    return trimmed;
  }
  throw new Error(
    `Invalid PACK_PROFILE "${trimmed}". Expected "public-open" or "personal-study".`,
  );
}

function readLocalBuiltPackIndex(): PackIndex | null {
  if (process.env.JLPT_STAGING_URL !== undefined) return null;
  for (const rel of [
    "../../frontend/dist/packs/index.json",
    "../../frontend/public/packs/index.json",
  ]) {
    const url = new URL(rel, import.meta.url);
    if (!existsSync(url)) continue;
    try {
      return JSON.parse(readFileSync(url, "utf8")) as PackIndex;
    } catch {
      return null;
    }
  }
  return null;
}

export const PACK_PROFILE: PackProfile = parseRequestedPackProfile(
  process.env.PACK_PROFILE,
);

const builtIndex = readLocalBuiltPackIndex();
const n4Entry = builtIndex?.levels?.find((entry) => entry.level === "n4");
const builtProfile = builtIndex?.profile ?? n4Entry?.profile;

if (builtProfile && builtProfile !== PACK_PROFILE) {
  throw new Error(
    `Local built pack index has profile "${builtProfile}", which disagrees with requested PACK_PROFILE="${PACK_PROFILE}". Rebuild packs/frontend for "${PACK_PROFILE}" before running E2E.`,
  );
}

export const isPersonalStudy = PACK_PROFILE === "personal-study";
export const N4_VERSION =
  n4Entry?.version ?? (isPersonalStudy ? "1.1.0" : "1.0.0");

export const N4_FIXTURE = isPersonalStudy
  ? {
      vocabTotal: 1182,
      grammarTotal: 148,
      kanjiTotal: 118,
      compoundTotal: 388,
      mixedTotal: 506,
      firstVocabWord: "見ます",
      verbVocabWord: "見ます",
      grammarId: "grammar-G001",
      grammarPattern: "～んですか",
      grammarExamplePlain: "財布をなくしたんですか。",
      comparisonId: "comparison-SS001",
      comparison2Id: "comparison-SS014",
      readingId: "reading-01",
      readingTitle: "Lời nhắn gửi đồng nghiệp",
      readingFirstRt: "たなか",
      readingPlainSnippet: "田中さんへ",
      readingMasteredWord: "会議",
      reading2Id: "reading-02",
      reading2Title: "Thông báo của thư viện",
      kanjiId: "kanji-K-60AA",
      compoundQuery: "悪口",
      compoundMeaning: "nói xấu",
      globalSearchQuery: "hoc",
    }
  : {
      vocabTotal: 4,
      grammarTotal: 3,
      kanjiTotal: 4,
      compoundTotal: 4,
      mixedTotal: 8,
      firstVocabWord: "準備",
      verbVocabWord: "届ける",
      grammarId: "open-n4-grammar-01",
      grammarPattern: "～ておく",
      grammarExamplePlain: "出かける前に、窓を閉めておきます。",
      comparisonId: "open-n4-comparison-01",
      comparison2Id: "open-n4-comparison-02",
      readingId: "open-n4-reading-01",
      readingTitle: "Buổi đi bộ buổi sáng",
      readingFirstRt: "わたし",
      readingPlainSnippet: "私は毎朝六時に起きて",
      readingMasteredWord: "運動",
      reading2Id: "open-n4-reading-02",
      reading2Title: "Chuẩn bị cho chuyến dã ngoại cuối tuần",
      kanjiId: "open-n4-kanji-01",
      compoundQuery: "運動",
      compoundMeaning: "vận động",
      globalSearchQuery: "van dong",
    };
