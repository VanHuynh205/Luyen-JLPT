const SMALL_YOON_KANA = new Set([
  "ゃ",
  "ゅ",
  "ょ",
  "ぁ",
  "ぃ",
  "ぅ",
  "ぇ",
  "ぉ",
  "ゎ",
  "ャ",
  "ュ",
  "ョ",
  "ァ",
  "ィ",
  "ゥ",
  "ェ",
  "ォ",
  "ヮ",
]);

export interface PitchMoraPoint {
  mora: string;
  high: boolean;
  dropAfter: boolean;
}

export function splitMorae(kana: string): string[] {
  const morae: string[] = [];
  for (const ch of kana.trim()) {
    if (SMALL_YOON_KANA.has(ch) && morae.length > 0) {
      const last = morae.length - 1;
      morae[last] = `${morae[last]}${ch}`;
    } else {
      morae.push(ch);
    }
  }
  return morae;
}

export function computePitchContour(
  reading: string,
  downstep: number,
): PitchMoraPoint[] {
  const morae = splitMorae(reading);
  const n = morae.length;
  if (n === 0) return [];
  const drop =
    Number.isSafeInteger(downstep) && downstep >= 0 && downstep <= n
      ? downstep
      : 0;

  return morae.map((mora, index) => {
    const pos = index + 1;
    let high: boolean;
    if (drop === 0) {
      // Heiban: L H H ...
      high = pos >= 2;
    } else if (drop === 1) {
      // Atamadaka: H L L ...
      high = pos === 1;
    } else {
      // Nakadaka / Odaka: L H ... H (up to drop) L ...
      high = pos >= 2 && pos <= drop;
    }
    const dropAfter = drop > 0 && pos === drop;
    return { mora, high, dropAfter };
  });
}
