export const CHOUKAI_N3_REQUIRED_LABEL = "Bài luyện mô phỏng N3" as const;
export const CHOUKAI_N3_MONDAI_NUMBERS = [1, 2, 3, 4, 5] as const;

export type ChoukaiN3MondaiNumber = (typeof CHOUKAI_N3_MONDAI_NUMBERS)[number];

export interface ChoukaiN3Question {
  id: string;
  number: number;
  prompt: string;
  choices: string[];
  answerIndex: number;
  script?: string;
  translation?: string;
  explanation?: string;
  audioUrl?: string;
  audioPath?: string;
  mediaUrl?: string;
  illustrationPath?: string;
  altVi?: string;
}

export interface ChoukaiN3Mondai {
  mondai: ChoukaiN3MondaiNumber;
  titleJa: string;
  titleVi: string;
  instructionJa?: string;
  instructionVi?: string;
  audioUrl?: string;
  audioPath?: string;
  mediaUrl?: string;
  questions: ChoukaiN3Question[];
}

export interface ChoukaiN3Exam {
  id: string;
  level: "n3";
  title: string;
  label: string;
  disclaimer?: string;
  audioUrl?: string;
  audioPath?: string;
  mediaUrl?: string;
  mondai: ChoukaiN3Mondai[];
}

export interface ChoukaiN3ValidationResult {
  ok: boolean;
  errors: string[];
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const HTML_TAG_RE = /<!--|<\/?[a-z][a-z0-9-]*(?:[\s/][^>]*)?>/i;
const MEDIA_KEY_RE = /(?:audio|media|url|src|href|path|link)/i;
const JLPT_HOST_RE =
  /(?:^|[\s/\\:@.])(?:[a-z0-9-]+\.)*jlpt\.jp\.*(?:$|[:/?#\s])/i;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const MAX_TREE_DEPTH = 20;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isSafeRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    return false;
  }
  if (
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    value.includes(":") ||
    value.includes("?") ||
    value.includes("#") ||
    /\s/.test(value)
  ) {
    return false;
  }
  const segments = value.split("/");
  return segments.every(
    (seg) =>
      seg.length > 0 &&
      seg !== "." &&
      seg !== ".." &&
      !seg.includes("..") &&
      SAFE_SEGMENT_RE.test(seg),
  );
}

function referencesJlptJp(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const candidate = trimmed.startsWith("//")
    ? `https:${trimmed}`
    : /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
      ? trimmed
      : null;
  if (candidate) {
    try {
      const host = new URL(candidate).hostname
        .toLowerCase()
        .replace(/\.+$/, "");
      return host === "jlpt.jp" || host.endsWith(".jlpt.jp");
    } catch {
      return JLPT_HOST_RE.test(trimmed);
    }
  }
  return JLPT_HOST_RE.test(trimmed);
}

function scanUnsafeTree(
  value: unknown,
  path: string,
  keyName: string,
  errors: string[],
  seen: WeakSet<object>,
  depth: number,
): void {
  if (depth > MAX_TREE_DEPTH) {
    errors.push(`${path}: nesting depth exceeds ${MAX_TREE_DEPTH}`);
    return;
  }
  if (typeof value === "string") {
    if (value.includes("\0")) {
      errors.push(`${path}: contains null byte`);
    }
    if (HTML_TAG_RE.test(value)) {
      errors.push(`${path}: contains disallowed HTML tag`);
    }
    if (MEDIA_KEY_RE.test(keyName) && referencesJlptJp(value)) {
      errors.push(`${path}: references forbidden domain jlpt.jp`);
    }
    return;
  }
  if (typeof value !== "object" || value === null) return;
  if (seen.has(value)) {
    errors.push(`${path}: contains circular reference`);
    return;
  }
  seen.add(value);

  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push(`${path}: contains forbidden key "${key}"`);
    }
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      scanUnsafeTree(
        value[i],
        `${path}[${i}]`,
        keyName,
        errors,
        seen,
        depth + 1,
      );
    }
    return;
  }

  if (!isPlainRecord(value)) {
    errors.push(`${path}: expected plain object`);
    return;
  }

  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    scanUnsafeTree(value[key], `${path}.${key}`, key, errors, seen, depth + 1);
  }
}

function checkOptionalStrings(
  obj: Record<string, unknown>,
  fields: readonly string[],
  prefix: string,
  errors: string[],
): void {
  for (const field of fields) {
    const val = obj[field];
    if (val !== undefined && typeof val !== "string") {
      errors.push(`${prefix}.${field}: expected string`);
    }
  }
}

function validateQuestion(
  raw: unknown,
  mondaiNum: ChoukaiN3MondaiNumber,
  prefix: string,
  seenQuestionIds: Set<string>,
  errors: string[],
): void {
  if (!isPlainRecord(raw)) {
    errors.push(`${prefix}: expected object`);
    return;
  }

  if (!isNonEmptyString(raw.id) || raw.id.length > 128) {
    errors.push(`${prefix}.id: expected non-empty string (<= 128 chars)`);
  } else if (seenQuestionIds.has(raw.id)) {
    errors.push(`${prefix}.id: duplicate question id "${raw.id}"`);
  } else {
    seenQuestionIds.add(raw.id);
  }

  if (
    typeof raw.number !== "number" ||
    !Number.isSafeInteger(raw.number) ||
    raw.number < 1
  ) {
    errors.push(`${prefix}.number: expected positive integer`);
  }

  if (!isNonEmptyString(raw.prompt)) {
    errors.push(`${prefix}.prompt: expected non-empty string`);
  }

  checkOptionalStrings(
    raw,
    [
      "script",
      "translation",
      "explanation",
      "audioUrl",
      "audioPath",
      "mediaUrl",
      "altVi",
    ],
    prefix,
    errors,
  );

  if (!Array.isArray(raw.choices)) {
    errors.push(`${prefix}.choices: expected array of non-empty strings`);
  } else {
    const validChoices = raw.choices.every((c) => isNonEmptyString(c));
    if (!validChoices) {
      errors.push(`${prefix}.choices: every choice must be a non-empty string`);
    }
    if (mondaiNum === 5) {
      if (raw.choices.length !== 3) {
        errors.push(`${prefix}.choices: Mondai 5 requires exactly 3 choices`);
      }
    } else if (mondaiNum === 4) {
      if (raw.choices.length !== 3 && raw.choices.length !== 4) {
        errors.push(`${prefix}.choices: Mondai 4 requires 3 or 4 choices`);
      }
    } else if (raw.choices.length !== 4) {
      errors.push(`${prefix}.choices: Mondai ${mondaiNum} requires 4 choices`);
    }

    const maxIndex = mondaiNum === 5 ? 2 : raw.choices.length - 1;
    if (
      typeof raw.answerIndex !== "number" ||
      !Number.isSafeInteger(raw.answerIndex) ||
      raw.answerIndex < 0 ||
      raw.answerIndex > maxIndex
    ) {
      errors.push(
        `${prefix}.answerIndex: expected integer in 0..${Math.max(0, maxIndex)}`,
      );
    }
  }

  if (mondaiNum === 4) {
    if (!isSafeRelativePath(raw.illustrationPath)) {
      errors.push(
        `${prefix}.illustrationPath: Mondai 4 requires a safe relative path`,
      );
    }
    if (!isNonEmptyString(raw.altVi)) {
      errors.push(`${prefix}.altVi: Mondai 4 requires non-empty altVi`);
    }
  } else if (
    raw.illustrationPath !== undefined &&
    !isSafeRelativePath(raw.illustrationPath)
  ) {
    errors.push(`${prefix}.illustrationPath: expected a safe relative path`);
  }
}

export function validateChoukaiN3Exam(raw: unknown): ChoukaiN3ValidationResult {
  const errors: string[] = [];

  if (!isPlainRecord(raw)) {
    return { ok: false, errors: ["root: expected plain object"] };
  }

  scanUnsafeTree(raw, "root", "", errors, new WeakSet<object>(), 0);

  if (!isNonEmptyString(raw.id) || raw.id.length > 128) {
    errors.push("root.id: expected non-empty string (<= 128 chars)");
  }
  if (raw.level !== "n3") {
    errors.push('root.level: expected "n3"');
  }
  if (!isNonEmptyString(raw.title)) {
    errors.push("root.title: expected non-empty string");
  }
  if (!isNonEmptyString(raw.label)) {
    errors.push("root.label: expected non-empty string");
  }

  checkOptionalStrings(
    raw,
    ["disclaimer", "audioUrl", "audioPath", "mediaUrl"],
    "root",
    errors,
  );

  const labelText = typeof raw.label === "string" ? raw.label : "";
  const disclaimerText =
    typeof raw.disclaimer === "string" ? raw.disclaimer : "";
  if (
    !labelText.includes(CHOUKAI_N3_REQUIRED_LABEL) &&
    !disclaimerText.includes(CHOUKAI_N3_REQUIRED_LABEL)
  ) {
    errors.push(
      `root.label: must contain exact "${CHOUKAI_N3_REQUIRED_LABEL}"`,
    );
  }

  if (!Array.isArray(raw.mondai)) {
    errors.push("root.mondai: expected array of 5 Mondai");
    return { ok: false, errors };
  }

  const seenMondai = new Set<number>();
  const seenQuestionIds = new Set<string>();

  for (let i = 0; i < raw.mondai.length; i += 1) {
    const item = raw.mondai[i];
    const prefix = `root.mondai[${i}]`;
    if (!isPlainRecord(item)) {
      errors.push(`${prefix}: expected object`);
      continue;
    }

    const mondaiNum = item.mondai;
    const isValidNum =
      typeof mondaiNum === "number" &&
      CHOUKAI_N3_MONDAI_NUMBERS.includes(mondaiNum as ChoukaiN3MondaiNumber);

    if (!isValidNum) {
      errors.push(`${prefix}.mondai: expected integer 1..5`);
      continue;
    }

    if (seenMondai.has(mondaiNum)) {
      errors.push(`${prefix}.mondai: duplicate Mondai ${mondaiNum}`);
    } else {
      seenMondai.add(mondaiNum);
    }

    if (!isNonEmptyString(item.titleJa)) {
      errors.push(`${prefix}.titleJa: expected non-empty string`);
    }
    if (!isNonEmptyString(item.titleVi)) {
      errors.push(`${prefix}.titleVi: expected non-empty string`);
    }

    checkOptionalStrings(
      item,
      ["instructionJa", "instructionVi", "audioUrl", "audioPath", "mediaUrl"],
      prefix,
      errors,
    );

    if (!Array.isArray(item.questions) || item.questions.length === 0) {
      errors.push(`${prefix}.questions: expected non-empty array`);
      continue;
    }

    for (let q = 0; q < item.questions.length; q += 1) {
      validateQuestion(
        item.questions[q],
        mondaiNum as ChoukaiN3MondaiNumber,
        `${prefix}.questions[${q}]`,
        seenQuestionIds,
        errors,
      );
    }
  }

  for (const requiredNum of CHOUKAI_N3_MONDAI_NUMBERS) {
    if (!seenMondai.has(requiredNum)) {
      errors.push(`root.mondai: missing Mondai ${requiredNum}`);
    }
  }

  return { ok: errors.length === 0, errors };
}
