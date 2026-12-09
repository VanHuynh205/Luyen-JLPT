import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const GRAPHIFY_IGNORE_PATH = resolve(REPO_ROOT, ".graphifyignore");
const GRAPHIFY_INCLUDE_PATH = resolve(REPO_ROOT, ".graphifyinclude");

const REQUIRED_EXCLUSIONS = [
  "infra/content/",
  "infra/packs/",
  "frontend/public/packs/",
  "infra/dataset_n4_minnanihongo/",
  "infra/dataset_n3/",
  "infra/dataset_n4_exams/",
  "infra/de_jlptn4/",
  "infra/de_jlptn4_2/",
  "playwright-report/",
  "test-results/",
];

test(".graphifyignore exists at repo root and excludes generated and dataset directories (TK-20)", () => {
  assert.equal(
    existsSync(GRAPHIFY_IGNORE_PATH),
    true,
    ".graphifyignore must exist at repo root",
  );

  const patterns = new Set(
    readFileSync(GRAPHIFY_IGNORE_PATH, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#")),
  );

  for (const required of REQUIRED_EXCLUSIONS) {
    assert.equal(
      patterns.has(required),
      true,
      `.graphifyignore must exclude ${required}`,
    );
  }
});

test(".graphifyinclude does not exist at repo root (TK-20)", () => {
  assert.equal(
    existsSync(GRAPHIFY_INCLUDE_PATH),
    false,
    ".graphifyinclude must not exist (use .graphifyignore instead)",
  );
});
