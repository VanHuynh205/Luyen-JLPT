import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionsIndex } from "../../../frontend/src/core/extensions/types";
import {
  safeJsonParse,
  validateExtensionsIndex,
} from "../../../frontend/src/core/extensions/validate";

export const EXTENSIONS_INDEX_FILE = "extensions-index.json";

export function writeExtensionsIndex(
  outDir: string,
  index: ExtensionsIndex,
): void {
  const checked = validateExtensionsIndex(index);
  if (!checked.ok) {
    throw new Error(
      `Invalid extensions-index.json (${checked.error.code}): ${checked.error.detail}`,
    );
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, EXTENSIONS_INDEX_FILE),
    `${JSON.stringify(checked.value, null, 2)}\n`,
    "utf8",
  );
}

export function verifyExtensionsIndex(root: string): string[] {
  const indexPath = join(root, "frontend/public/packs", EXTENSIONS_INDEX_FILE);
  if (!existsSync(indexPath)) return [];
  try {
    const raw = safeJsonParse(readFileSync(indexPath, "utf8"));
    const checked = validateExtensionsIndex(raw);
    if (!checked.ok) {
      return [
        `${indexPath}: ${checked.error.code} (${checked.error.detail})`,
      ];
    }
    return [];
  } catch (error) {
    return [
      `${indexPath}: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
}
