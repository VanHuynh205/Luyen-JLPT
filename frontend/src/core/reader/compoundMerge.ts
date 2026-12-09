import type { MorphemeToken } from "./tokenizerPort";

export interface CompoundMergeRule {
  surface: string;
  readingHiragana: string;
  baseForm: string;
  pos: string;
  pitch?: number[];
}

const PUNCTUATION_RE = /^[、。！？・「」『』（）(),.!?:;…―—\-]+$/;
const UNICODE_PUNCT_OR_SYMBOL_RE = /^[\p{P}\p{S}]+$/u;
const HAN_RE = /\p{Script=Han}|々/u;

function isBoundaryToken(token: MorphemeToken): boolean {
  return (
    token.pos === "空白" ||
    token.pos === "記号" ||
    token.pos === "補助記号" ||
    token.pos.startsWith("補助記号") ||
    /\s/.test(token.surface) ||
    PUNCTUATION_RE.test(token.surface) ||
    UNICODE_PUNCT_OR_SYMBOL_RE.test(token.surface)
  );
}

export function mergeSuwCompounds(
  tokens: readonly MorphemeToken[],
  compounds: ReadonlyMap<string, CompoundMergeRule>,
  maxTokensPerCompound = 3,
): MorphemeToken[] {
  if (compounds.size === 0 || tokens.length < 2 || maxTokensPerCompound < 2) {
    return [...tokens];
  }

  const result: MorphemeToken[] = [];
  let i = 0;

  while (i < tokens.length) {
    let eligibleMax = Math.min(maxTokensPerCompound, tokens.length - i);
    for (let k = 0; k < eligibleMax; k += 1) {
      const candidate = tokens[i + k];
      if (!candidate || isBoundaryToken(candidate)) {
        eligibleMax = k;
        break;
      }
    }

    let matched = false;
    for (let len = eligibleMax; len >= 2; len -= 1) {
      let surface = "";
      for (let k = 0; k < len; k += 1) {
        surface += tokens[i + k]?.surface ?? "";
      }

      const rule = compounds.get(surface);
      if (rule && rule.surface === surface) {
        const merged: MorphemeToken = {
          surface: rule.surface,
          readingHiragana: rule.readingHiragana,
          baseForm: rule.baseForm,
          pos: rule.pos,
          hasKanji: HAN_RE.test(rule.surface),
          ...(rule.pitch !== undefined ? { pitch: [...rule.pitch] } : {}),
        };
        result.push(merged);
        i += len;
        matched = true;
        break;
      }
    }

    if (!matched) {
      const current = tokens[i];
      if (current) {
        result.push(current);
      }
      i += 1;
    }
  }

  return result;
}
