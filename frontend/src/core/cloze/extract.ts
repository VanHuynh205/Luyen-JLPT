import { parseRubyText } from "../exam/ruby";

export const CLOZE_BLANK = "【 ___ 】";
export const MAX_CLOZE_CHARS = 400;

export interface ClozeCardPayload {
  sentenceJa: string;
  clozeJa: string;
  targetWord: string;
  targetReading?: string;
  hanViet?: string;
  meaningVi: string;
  meaningEn?: string;
  meaningLang?: "vi" | "en";
  sentenceTranslationVi?: string;
  sourceLabel: string;
  audioKey?: string;
}

export interface ExtractSentenceClozeParams {
  fullText: string;
  targetWord: string;
  offsetHint?: number;
  meaningVi: string;
  meaningEn?: string;
  meaningLang?: "vi" | "en";
  targetReading?: string;
  hanViet?: string;
  sentenceTranslationVi?: string;
  sourceLabel: string;
  audioKey?: string;
}

export function stripJapaneseMarkup(raw: string): string {
  if (!raw) return "";
  return parseRubyText(raw)
    .map((segment) => (segment.kind === "ruby" ? segment.base : segment.text))
    .join("");
}

interface SentenceSpan {
  text: string;
  start: number;
}

function splitSentences(plain: string): SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  let start = 0;

  for (let i = 0; i < plain.length; i++) {
    const ch = plain[i];
    if (ch === "。" || ch === "！" || ch === "？") {
      const slice = plain.slice(start, i + 1).trim();
      if (slice) {
        const leading = plain.slice(start, i + 1).indexOf(slice);
        spans.push({ text: slice, start: start + Math.max(0, leading) });
      }
      start = i + 1;
    } else if (ch === "\n") {
      const slice = plain.slice(start, i).trim();
      if (slice) {
        const leading = plain.slice(start, i).indexOf(slice);
        spans.push({ text: slice, start: start + Math.max(0, leading) });
      }
      start = i + 1;
    }
  }

  if (start < plain.length) {
    const tail = plain.slice(start).trim();
    if (tail) {
      const leading = plain.slice(start).indexOf(tail);
      spans.push({ text: tail, start: start + Math.max(0, leading) });
    }
  }

  return spans;
}

function clampAroundRange(
  text: string,
  rangeStart: number,
  rangeLength: number,
  maxChars: number,
): string {
  const chars = [...text];
  if (chars.length <= maxChars) return text;

  const cpStart = [...text.slice(0, rangeStart)].length;
  const cpLen = [...text.slice(rangeStart, rangeStart + rangeLength)].length;
  const center = cpStart + Math.floor(cpLen / 2);
  let winStart = Math.max(0, center - Math.floor(maxChars / 2));
  let winEnd = winStart + maxChars;
  if (winEnd > chars.length) {
    winEnd = chars.length;
    winStart = Math.max(0, winEnd - maxChars);
  }
  return chars.slice(winStart, winEnd).join("");
}

function truncateChars(value: string, maxChars: number): string {
  const chars = [...value];
  return chars.length <= maxChars ? value : chars.slice(0, maxChars).join("");
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function buildDeterministicUuidV4(seed: string): string {
  const h0 = fnv1a32(`0:${seed}`, 0x811c9dc5);
  const h1 = fnv1a32(`1:${seed}`, 0x811c9dc5);
  const h2 = fnv1a32(`2:${seed}`, 0x811c9dc5);
  const h3 = fnv1a32(`3:${seed}`, 0x811c9dc5);

  const bytes = new Uint8Array(16);
  const words = [h0, h1, h2, h3];
  for (let i = 0; i < 4; i++) {
    const w = words[i] ?? 0;
    bytes[i * 4] = (w >>> 24) & 0xff;
    bytes[i * 4 + 1] = (w >>> 16) & 0xff;
    bytes[i * 4 + 2] = (w >>> 8) & 0xff;
    bytes[i * 4 + 3] = w & 0xff;
  }

  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

export function buildClozeDedupeKey(
  sentenceJa: string,
  targetWord: string,
): string {
  const normalizedSentence = sentenceJa.trim().replace(/\s+/g, " ");
  const normalizedTarget = targetWord.trim();
  const digest = buildDeterministicUuidV4(
    `cloze|${normalizedSentence}|${normalizedTarget}`,
  );
  return `cloze:${digest}`;
}

export function extractSentenceCloze(
  params: ExtractSentenceClozeParams,
): ClozeCardPayload {
  const plain = stripJapaneseMarkup(params.fullText);
  const target = stripJapaneseMarkup(params.targetWord).trim();
  const hint = Math.max(0, params.offsetHint ?? 0);
  const spans = splitSentences(plain);

  let chosenSentence = plain.trim();
  let matchIndexInSentence = -1;

  if (target && spans.length > 0) {
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const span of spans) {
      let searchFrom = 0;
      while (searchFrom <= span.text.length) {
        const idx = span.text.indexOf(target, searchFrom);
        if (idx === -1) break;
        const absOffset = span.start + idx;
        const distance = Math.abs(absOffset - hint);
        if (distance < bestDistance) {
          bestDistance = distance;
          chosenSentence = span.text;
          matchIndexInSentence = idx;
        }
        searchFrom = idx + Math.max(1, target.length);
      }
    }
  } else if (spans.length > 0) {
    chosenSentence = spans[0]?.text ?? chosenSentence;
  }

  const sentenceJa =
    matchIndexInSentence >= 0
      ? clampAroundRange(
          chosenSentence,
          matchIndexInSentence,
          target.length,
          MAX_CLOZE_CHARS,
        )
      : truncateChars(chosenSentence, MAX_CLOZE_CHARS);

  const clampedIdx = target ? sentenceJa.indexOf(target) : -1;
  let clozeJa: string;
  if (clampedIdx >= 0) {
    const rawCloze = `${sentenceJa.slice(0, clampedIdx)}${CLOZE_BLANK}${sentenceJa.slice(clampedIdx + target.length)}`;
    clozeJa = clampAroundRange(
      rawCloze,
      clampedIdx,
      CLOZE_BLANK.length,
      MAX_CLOZE_CHARS,
    );
  } else {
    clozeJa = truncateChars(sentenceJa || CLOZE_BLANK, MAX_CLOZE_CHARS);
  }

  const isEnglishOnly = params.meaningLang === "en";
  const resolvedMeaningVi = isEnglishOnly
    ? ""
    : truncateChars(params.meaningVi.trim(), 500);
  const resolvedMeaningEn = params.meaningEn?.trim()
    ? truncateChars(params.meaningEn.trim(), 500)
    : undefined;

  return {
    sentenceJa,
    clozeJa,
    targetWord: truncateChars(target || params.targetWord.trim(), 120),
    ...(params.targetReading
      ? { targetReading: truncateChars(params.targetReading.trim(), 200) }
      : {}),
    ...(params.hanViet
      ? { hanViet: truncateChars(params.hanViet.trim(), 120) }
      : {}),
    meaningVi: resolvedMeaningVi,
    ...(resolvedMeaningEn ? { meaningEn: resolvedMeaningEn } : {}),
    ...(params.meaningLang ? { meaningLang: params.meaningLang } : {}),
    ...(params.sentenceTranslationVi
      ? {
          sentenceTranslationVi: truncateChars(
            params.sentenceTranslationVi.trim(),
            400,
          ),
        }
      : {}),
    sourceLabel: truncateChars(params.sourceLabel.trim(), 160),
    ...(params.audioKey
      ? { audioKey: truncateChars(params.audioKey.trim(), 200) }
      : {}),
  };
}
