/** Lowercase, strip Vietnamese diacritics, fold katakana to hiragana while keeping dakuten/handakuten. */
export function normalizeQuery(value: string): string {
  return (
    value
      .normalize("NFD")
      // Keep Japanese voicing marks (U+3099/U+309A); drop Latin diacritics
      .replace(/\p{M}/gu, (m) => (m === "\u3099" || m === "\u309a" ? m : ""))
      .normalize("NFC")
      .replace(/[đĐ]/g, "d")
      .toLowerCase()
      .replace(/[\u30a1-\u30f6]/g, (ch) =>
        String.fromCharCode(ch.charCodeAt(0) - 0x60),
      )
      .trim()
  );
}

const ROMAJI_3: Record<string, string> = {
  sha: "しゃ",
  shi: "し",
  shu: "しゅ",
  sho: "しょ",
  chi: "ち",
  cha: "ちゃ",
  chu: "ちゅ",
  cho: "ちょ",
  tsu: "つ",
  kya: "きゃ",
  kyu: "きゅ",
  kyo: "きょ",
  gya: "ぎゃ",
  gyu: "ぎゅ",
  gyo: "ぎょ",
  sya: "しゃ",
  syu: "しゅ",
  syo: "しょ",
  zya: "じゃ",
  zyu: "じゅ",
  zyo: "じょ",
  jya: "じゃ",
  jyu: "じゅ",
  jyo: "じょ",
  tya: "ちゃ",
  tyu: "ちゅ",
  tyo: "ちょ",
  dya: "ぢゃ",
  dyu: "ぢゅ",
  dyo: "ぢょ",
  nya: "にゃ",
  nyu: "にゅ",
  nyo: "にょ",
  hya: "ひゃ",
  hyu: "ひゅ",
  hyo: "ひょ",
  bya: "びゃ",
  byu: "びゅ",
  byo: "びょ",
  pya: "ぴゃ",
  pyu: "ぴゅ",
  pyo: "ぴょ",
  mya: "みゃ",
  myu: "みゅ",
  myo: "みょ",
  rya: "りゃ",
  ryu: "りゅ",
  ryo: "りょ",
  fya: "ふゃ",
  fyu: "ふゅ",
  fyo: "ふょ",
};

const ROMAJI_2: Record<string, string> = {
  ka: "か",
  ki: "き",
  ku: "く",
  ke: "け",
  ko: "こ",
  ga: "が",
  gi: "ぎ",
  gu: "ぐ",
  ge: "げ",
  go: "ご",
  sa: "さ",
  si: "し",
  su: "す",
  se: "せ",
  so: "そ",
  za: "ざ",
  zi: "じ",
  zu: "ず",
  ze: "ぜ",
  zo: "ぞ",
  ta: "た",
  ti: "ち",
  tu: "つ",
  te: "て",
  to: "と",
  da: "だ",
  di: "ぢ",
  du: "づ",
  de: "で",
  do: "ど",
  na: "な",
  ni: "に",
  nu: "ぬ",
  ne: "ね",
  no: "の",
  ha: "は",
  hi: "ひ",
  hu: "ふ",
  fu: "ふ",
  he: "へ",
  ho: "ほ",
  ba: "ば",
  bi: "び",
  bu: "ぶ",
  be: "べ",
  bo: "ぼ",
  pa: "ぱ",
  pi: "ぴ",
  pu: "ぷ",
  pe: "ぺ",
  po: "ぽ",
  ma: "ま",
  mi: "み",
  mu: "む",
  me: "め",
  mo: "も",
  ya: "や",
  yu: "ゆ",
  yo: "よ",
  ra: "ら",
  ri: "り",
  ru: "る",
  re: "れ",
  ro: "ろ",
  wa: "わ",
  wo: "を",
  ja: "じゃ",
  ji: "じ",
  ju: "じゅ",
  jo: "じょ",
  fa: "ふぁ",
  fi: "ふぃ",
  fe: "ふぇ",
  fo: "ふぉ",
};

const ROMAJI_1: Record<string, string> = {
  a: "あ",
  i: "い",
  u: "う",
  e: "え",
  o: "お",
  "-": "ー",
};

const VOWELS = new Set(["a", "i", "u", "e", "o"]);
const SOKUON_CONSONANTS = new Set([
  "b",
  "c",
  "d",
  "f",
  "g",
  "h",
  "j",
  "k",
  "p",
  "r",
  "s",
  "t",
  "w",
  "z",
]);

/** Convert Hepburn/Kunrei romaji (including sokuon, m-before-labial, and n') into hiragana. */
export function romajiToHiragana(value: string): string {
  const s = value.toLowerCase().trim();
  let out = "";
  let i = 0;

  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1] ?? "";

    // Sokuon: "tch" -> っ + ch, or doubled consonant (except n/m)
    if (s.startsWith("tch", i)) {
      out += "っ";
      i += 1;
      continue;
    }
    if (ch === next && SOKUON_CONSONANTS.has(ch)) {
      out += "っ";
      i += 1;
      continue;
    }

    // Hepburn syllabic n: "n'", "nn", "m" before b/p/m, or "n" not followed by vowel/y
    if (ch === "n") {
      if (next === "'") {
        out += "ん";
        i += 2;
        continue;
      }
      if (next === "n" && !VOWELS.has(s[i + 2] ?? "") && s[i + 2] !== "y") {
        out += "ん";
        i += 2;
        continue;
      }
      if (!next || (!VOWELS.has(next) && next !== "y")) {
        out += "ん";
        i += 1;
        continue;
      }
    }
    if (ch === "m" && (next === "b" || next === "p" || next === "m")) {
      out += "ん";
      i += 1;
      continue;
    }

    const tri = s.slice(i, i + 3);
    if (tri.length === 3 && ROMAJI_3[tri]) {
      out += ROMAJI_3[tri];
      i += 3;
      continue;
    }

    const bi = s.slice(i, i + 2);
    if (bi.length === 2 && ROMAJI_2[bi]) {
      out += ROMAJI_2[bi];
      i += 2;
      continue;
    }

    if (ROMAJI_1[ch]) {
      out += ROMAJI_1[ch];
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}
