export type WordClass =
  | "v1"
  | "v2"
  | "v3-suru"
  | "v3-kuru"
  | "adj-i"
  | "adj-na";

export type ConjugationFormKey =
  | "dictionary"
  | "masu"
  | "nai"
  | "ta"
  | "te"
  | "nakatta"
  | "potential"
  | "passive"
  | "causative"
  | "causativePassive"
  | "volitional"
  | "imperative"
  | "conditionalBa"
  | "conditionalTara";

export interface ConjugationRow {
  key: ConjugationFormKey;
  labelVi: string;
  labelJa: string;
  form: string;
  reading?: string;
  conjugationRuleId?: string;
}

interface FormMeta {
  labelVi: string;
  labelJa: string;
  ruleId: string;
}

const FORM_META: Record<ConjugationFormKey, FormMeta> = {
  dictionary: {
    labelVi: "Thể từ điển",
    labelJa: "辞書形",
    ruleId: "conjugation-C001",
  },
  masu: {
    labelVi: "Thể lịch sự (ます)",
    labelJa: "丁寧形",
    ruleId: "conjugation-C002",
  },
  nai: {
    labelVi: "Thể phủ định (ない)",
    labelJa: "ない形",
    ruleId: "conjugation-C007",
  },
  ta: {
    labelVi: "Thể quá khứ (た)",
    labelJa: "た形",
    ruleId: "conjugation-C006",
  },
  te: {
    labelVi: "Thể て",
    labelJa: "て形",
    ruleId: "conjugation-C005",
  },
  nakatta: {
    labelVi: "Quá khứ phủ định",
    labelJa: "なかった形",
    ruleId: "conjugation-C004",
  },
  potential: {
    labelVi: "Thể khả năng",
    labelJa: "可能形",
    ruleId: "conjugation-C009",
  },
  passive: {
    labelVi: "Thể bị động",
    labelJa: "受身形",
    ruleId: "conjugation-C017",
  },
  causative: {
    labelVi: "Thể sai khiến",
    labelJa: "使役形",
    ruleId: "conjugation-C018",
  },
  causativePassive: {
    labelVi: "Sai khiến bị động",
    labelJa: "使役受身形",
    ruleId: "conjugation-C019",
  },
  volitional: {
    labelVi: "Thể ý hướng",
    labelJa: "意向形",
    ruleId: "conjugation-C010",
  },
  imperative: {
    labelVi: "Thể mệnh lệnh",
    labelJa: "命令形",
    ruleId: "conjugation-C011",
  },
  conditionalBa: {
    labelVi: "Điều kiện ば",
    labelJa: "条件形",
    ruleId: "conjugation-C013",
  },
  conditionalTara: {
    labelVi: "Điều kiện たら",
    labelJa: "たら形",
    ruleId: "conjugation-C014",
  },
};

interface GodanRow {
  a: string;
  i: string;
  e: string;
  o: string;
  te: string;
  ta: string;
}

const GODAN_TABLE: Record<string, GodanRow> = {
  う: { a: "わ", i: "い", e: "え", o: "お", te: "って", ta: "った" },
  く: { a: "か", i: "き", e: "け", o: "こ", te: "いて", ta: "いた" },
  ぐ: { a: "が", i: "ぎ", e: "げ", o: "ご", te: "いで", ta: "いだ" },
  す: { a: "さ", i: "し", e: "せ", o: "そ", te: "して", ta: "した" },
  つ: { a: "た", i: "ち", e: "て", o: "と", te: "って", ta: "った" },
  ぬ: { a: "な", i: "に", e: "ね", o: "の", te: "んで", ta: "んだ" },
  ぶ: { a: "ば", i: "び", e: "べ", o: "ぼ", te: "んで", ta: "んだ" },
  む: { a: "ま", i: "み", e: "め", o: "も", te: "んで", ta: "んだ" },
  る: { a: "ら", i: "り", e: "れ", o: "ろ", te: "って", ta: "った" },
};

const GODAN_RU_WORDS = new Set([
  "帰る",
  "走る",
  "知る",
  "切る",
  "入る",
  "要る",
  "滑る",
  "喋る",
  "減る",
  "焦る",
  "限る",
  "握る",
  "蹴る",
  "参る",
  "散る",
  "照る",
  "練る",
  "湿る",
  "茂る",
  "混じる",
]);

const GODAN_RU_READINGS = new Set([
  "かえる",
  "はしる",
  "しる",
  "きる",
  "はいる",
  "すべる",
  "しゃべる",
  "へる",
  "あせる",
  "かぎる",
  "にぎる",
  "ける",
  "まいる",
  "ちる",
  "てる",
  "ねる",
  "しめる",
  "しげる",
  "まじる",
]);

const KEIGO_GODAN_RU = new Set([
  "いらっしゃる",
  "おっしゃる",
  "仰る",
  "くださる",
  "下さる",
  "なさる",
  "為さる",
  "ござる",
]);

const TOU_KOU_VERBS = new Set(["問う", "とう", "請う", "乞う", "こう"]);

const I_E_VOWELS = new Set([
  "い",
  "き",
  "ぎ",
  "し",
  "じ",
  "ち",
  "ぢ",
  "に",
  "ひ",
  "び",
  "ぴ",
  "み",
  "り",
  "え",
  "け",
  "げ",
  "せ",
  "ぜ",
  "て",
  "で",
  "ね",
  "へ",
  "べ",
  "ぺ",
  "め",
  "れ",
]);

function row(
  key: ConjugationFormKey,
  form: string,
  reading?: string,
): ConjugationRow {
  const meta = FORM_META[key];
  return {
    key,
    labelVi: meta.labelVi,
    labelJa: meta.labelJa,
    form,
    reading,
    conjugationRuleId: meta.ruleId,
  };
}

function conjugateGodanPair(
  word: string,
  reading: string,
): Record<ConjugationFormKey, { form: string; reading: string }> {
  const lastW = word.slice(-1);
  const lastR = reading.slice(-1);
  const stemW = word.slice(0, -1);
  const stemR = reading.slice(0, -1);
  const g = GODAN_TABLE[lastW] ?? GODAN_TABLE[lastR];
  if (!g) {
    const fallback = { form: word, reading };
    return {
      dictionary: fallback,
      masu: fallback,
      nai: fallback,
      ta: fallback,
      te: fallback,
      nakatta: fallback,
      potential: fallback,
      passive: fallback,
      causative: fallback,
      causativePassive: fallback,
      volitional: fallback,
      imperative: fallback,
      conditionalBa: fallback,
      conditionalTara: fallback,
    };
  }

  const isIku =
    word === "行く" ||
    word === "いく" ||
    word.endsWith("行く") ||
    (word === "ゆく" && reading === "ゆく");
  const isAru = word === "ある" || word === "有る" || word === "在る";
  const isTouKou = TOU_KOU_VERBS.has(word);
  const isKeigoRu = KEIGO_GODAN_RU.has(word) || KEIGO_GODAN_RU.has(reading);

  const masuStem = isKeigoRu ? "い" : g.i;
  const impEnd = isKeigoRu ? "い" : g.e;

  let teEnd = g.te;
  let taEnd = g.ta;
  if (isIku) {
    teEnd = "って";
    taEnd = "った";
  } else if (isTouKou) {
    teEnd = "うて";
    taEnd = "うた";
  }

  const naiForm = isAru ? "ない" : `${stemW}${g.a}ない`;
  const naiRead = isAru ? "ない" : `${stemR}${g.a}ない`;
  const nakattaForm = isAru ? "なかった" : `${stemW}${g.a}なかった`;
  const nakattaRead = isAru ? "なかった" : `${stemR}${g.a}なかった`;

  const causPassiveSuffix = lastW === "す" ? "せられる" : "せられる";

  return {
    dictionary: { form: word, reading },
    masu: {
      form: `${stemW}${masuStem}ます`,
      reading: `${stemR}${masuStem}ます`,
    },
    nai: { form: naiForm, reading: naiRead },
    ta: { form: `${stemW}${taEnd}`, reading: `${stemR}${taEnd}` },
    te: { form: `${stemW}${teEnd}`, reading: `${stemR}${teEnd}` },
    nakatta: { form: nakattaForm, reading: nakattaRead },
    potential: { form: `${stemW}${g.e}る`, reading: `${stemR}${g.e}る` },
    passive: { form: `${stemW}${g.a}れる`, reading: `${stemR}${g.a}れる` },
    causative: { form: `${stemW}${g.a}せる`, reading: `${stemR}${g.a}せる` },
    causativePassive: {
      form: `${stemW}${g.a}${causPassiveSuffix}`,
      reading: `${stemR}${g.a}${causPassiveSuffix}`,
    },
    volitional: { form: `${stemW}${g.o}う`, reading: `${stemR}${g.o}う` },
    imperative: { form: `${stemW}${impEnd}`, reading: `${stemR}${impEnd}` },
    conditionalBa: {
      form: `${stemW}${g.e}ば`,
      reading: `${stemR}${g.e}ば`,
    },
    conditionalTara: {
      form: `${stemW}${taEnd}ら`,
      reading: `${stemR}${taEnd}ら`,
    },
  };
}

function conjugateIchidan(word: string, reading: string): ConjugationRow[] {
  const stemW = word.endsWith("る") ? word.slice(0, -1) : word;
  const stemR = reading.endsWith("る") ? reading.slice(0, -1) : reading;
  return [
    row("dictionary", word, reading),
    row("masu", `${stemW}ます`, `${stemR}ます`),
    row("nai", `${stemW}ない`, `${stemR}ない`),
    row("ta", `${stemW}た`, `${stemR}た`),
    row("te", `${stemW}て`, `${stemR}て`),
    row("nakatta", `${stemW}なかった`, `${stemR}なかった`),
    row("potential", `${stemW}られる`, `${stemR}られる`),
    row("passive", `${stemW}られる`, `${stemR}られる`),
    row("causative", `${stemW}させる`, `${stemR}させる`),
    row("causativePassive", `${stemW}させられる`, `${stemR}させられる`),
    row("volitional", `${stemW}よう`, `${stemR}よう`),
    row("imperative", `${stemW}ろ`, `${stemR}ろ`),
    row("conditionalBa", `${stemW}れば`, `${stemR}れば`),
    row("conditionalTara", `${stemW}たら`, `${stemR}たら`),
  ];
}

function conjugateSuru(word: string, reading: string): ConjugationRow[] {
  const pW = word.endsWith("する") ? word.slice(0, -2) : word;
  const pR = reading.endsWith("する") ? reading.slice(0, -2) : reading;
  return [
    row("dictionary", `${pW}する`, `${pR}する`),
    row("masu", `${pW}します`, `${pR}します`),
    row("nai", `${pW}しない`, `${pR}しない`),
    row("ta", `${pW}した`, `${pR}した`),
    row("te", `${pW}して`, `${pR}して`),
    row("nakatta", `${pW}しなかった`, `${pR}しなかった`),
    row("potential", `${pW}できる`, `${pR}できる`),
    row("passive", `${pW}される`, `${pR}される`),
    row("causative", `${pW}させる`, `${pR}させる`),
    row("causativePassive", `${pW}させられる`, `${pR}させられる`),
    row("volitional", `${pW}しよう`, `${pR}しよう`),
    row("imperative", `${pW}しろ`, `${pR}しろ`),
    row("conditionalBa", `${pW}すれば`, `${pR}すれば`),
    row("conditionalTara", `${pW}したら`, `${pR}したら`),
  ];
}

function conjugateKuru(word: string, reading: string): ConjugationRow[] {
  const usesKanji = word.endsWith("来る");
  const pW = usesKanji
    ? word.slice(0, -2)
    : word.endsWith("くる")
      ? word.slice(0, -2)
      : "";
  const pR = reading.endsWith("くる") ? reading.slice(0, -2) : "";
  const k = (kanaHead: string, tail: string) => ({
    form: `${pW}${usesKanji ? "来" : kanaHead}${tail}`,
    reading: `${pR}${kanaHead}${tail}`,
  });

  const forms: Array<[ConjugationFormKey, { form: string; reading: string }]> =
    [
      ["dictionary", k("く", "る")],
      ["masu", k("き", "ます")],
      ["nai", k("こ", "ない")],
      ["ta", k("き", "た")],
      ["te", k("き", "て")],
      ["nakatta", k("こ", "なかった")],
      ["potential", k("こ", "られる")],
      ["passive", k("こ", "られる")],
      ["causative", k("こ", "させる")],
      ["causativePassive", k("こ", "させられる")],
      ["volitional", k("こ", "よう")],
      ["imperative", k("こ", "い")],
      ["conditionalBa", k("く", "れば")],
      ["conditionalTara", k("き", "たら")],
    ];

  return forms.map(([key, val]) => row(key, val.form, val.reading));
}

function conjugateAdjI(word: string, reading: string): ConjugationRow[] {
  const isIi =
    word === "いい" ||
    word === "良い" ||
    word === "よい" ||
    word === "かっこいい";
  const stemW = isIi
    ? word === "かっこいい"
      ? "かっこよ"
      : word === "良い"
        ? "良"
        : "よ"
    : word.endsWith("い")
      ? word.slice(0, -1)
      : word;
  const stemR = isIi
    ? word === "かっこいい"
      ? "かっこよ"
      : "よ"
    : reading.endsWith("い")
      ? reading.slice(0, -1)
      : reading;

  return [
    row("dictionary", word, reading),
    row("masu", `${word}です`, `${reading}です`),
    row("nai", `${stemW}くない`, `${stemR}くない`),
    row("ta", `${stemW}かった`, `${stemR}かった`),
    row("te", `${stemW}くて`, `${stemR}くて`),
    row("nakatta", `${stemW}くなかった`, `${stemR}くなかった`),
    row("conditionalBa", `${stemW}ければ`, `${stemR}ければ`),
    row("conditionalTara", `${stemW}かったら`, `${stemR}かったら`),
  ];
}

function conjugateAdjNa(word: string, reading: string): ConjugationRow[] {
  const stemW = word.replace(/[なだ]$/, "");
  const stemR = reading.replace(/[なだ]$/, "");
  return [
    row("dictionary", `${stemW}だ`, `${stemR}だ`),
    row("masu", `${stemW}です`, `${stemR}です`),
    row("nai", `${stemW}じゃない`, `${stemR}じゃない`),
    row("ta", `${stemW}だった`, `${stemR}だった`),
    row("te", `${stemW}で`, `${stemR}で`),
    row("nakatta", `${stemW}じゃなかった`, `${stemR}じゃなかった`),
    row("conditionalBa", `${stemW}なら`, `${stemR}なら`),
    row("conditionalTara", `${stemW}だったら`, `${stemR}だったら`),
  ];
}

const VERB_ORDER: readonly ConjugationFormKey[] = [
  "dictionary",
  "masu",
  "nai",
  "ta",
  "te",
  "nakatta",
  "potential",
  "passive",
  "causative",
  "causativePassive",
  "volitional",
  "imperative",
  "conditionalBa",
  "conditionalTara",
];

/** Conjugate a Japanese verb (14 rows: dictionary + 13 forms) or adjective (8 rows). */
export function conjugateJapanese(
  word: string,
  reading: string,
  wordClass: WordClass,
): ConjugationRow[] {
  const r = reading || word;
  switch (wordClass) {
    case "v1": {
      const forms = conjugateGodanPair(word, r);
      return VERB_ORDER.map((key) =>
        row(key, forms[key].form, forms[key].reading),
      );
    }
    case "v2":
      return conjugateIchidan(word, r);
    case "v3-suru":
      return conjugateSuru(word, r);
    case "v3-kuru":
      return conjugateKuru(word, r);
    case "adj-i":
      return conjugateAdjI(word, r);
    case "adj-na":
      return conjugateAdjNa(word, r);
  }
}

/** Infer Japanese word class from Minna wordType metadata or surface/reading heuristics. */
export function inferWordClass(
  word: string,
  reading: string,
  wordType?: string,
): WordClass | null {
  const w = word.trim();
  const r = (reading || word).trim();
  const t = wordType?.trim().toLowerCase() ?? "";

  if (t) {
    if (t === "iii" || t === "3" || t === "v3" || t.includes("nhóm iii")) {
      if (w.endsWith("来る") || r.endsWith("くる")) return "v3-kuru";
      return "v3-suru";
    }
    if (t === "v3-kuru") return "v3-kuru";
    if (t === "v3-suru") return "v3-suru";
    if (t === "ii" || t === "2" || t === "v2" || t.includes("nhóm ii")) {
      return "v2";
    }
    if (t === "i" || t === "1" || t === "v1" || t.includes("nhóm i")) {
      return "v1";
    }
    if (
      t === "adj-i" ||
      t === "aい" ||
      t === "い" ||
      t.includes("tính từ い")
    ) {
      return "adj-i";
    }
    if (
      t === "adj-na" ||
      t === "aな" ||
      t === "な" ||
      t.includes("tính từ な")
    ) {
      return "adj-na";
    }
  }

  if (w === "来る" || r === "くる" || w.endsWith("来る")) return "v3-kuru";
  if (w === "する" || w.endsWith("する")) return "v3-suru";

  if (GODAN_RU_WORDS.has(w) || GODAN_RU_READINGS.has(r)) return "v1";
  if (KEIGO_GODAN_RU.has(w) || KEIGO_GODAN_RU.has(r)) return "v1";

  const last = r.slice(-1);
  if (last === "る" && r.length >= 2) {
    const prev = r.slice(-2, -1);
    return I_E_VOWELS.has(prev) ? "v2" : "v1";
  }
  if (last in GODAN_TABLE) return "v1";

  return null;
}
