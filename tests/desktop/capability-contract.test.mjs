import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TAURI_DIR = resolve(REPO_ROOT, "desktop", "src-tauri");

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function getPermissionId(entry) {
  return typeof entry === "string" ? entry : entry?.identifier ?? "";
}

const FORBIDDEN_QUICK_LOOKUP_PREFIXES = [
  "updater:",
  "opener:",
  "deep-link:",
  "fs:",
  "http:",
  "shell:",
];

test("default.json scopes main-capability strictly to main window (SEC-T09)", () => {
  const defaultCap = readJson(
    resolve(TAURI_DIR, "capabilities", "default.json"),
  );
  assert.deepEqual(defaultCap.windows, ["main"]);
  assert.equal(defaultCap.windows.includes("quick-lookup"), false);
});

test("quick-lookup.json enforces least-privilege local capability (SEC-T09)", () => {
  const quickCap = readJson(
    resolve(TAURI_DIR, "capabilities", "quick-lookup.json"),
  );
  assert.equal(quickCap.identifier, "quick-lookup-capability");
  assert.deepEqual(quickCap.windows, ["quick-lookup"]);
  assert.equal(quickCap.local, true);
  assert.ok(Array.isArray(quickCap.permissions));

  const permIds = quickCap.permissions.map(getPermissionId);
  for (const perm of permIds) {
    for (const forbidden of FORBIDDEN_QUICK_LOOKUP_PREFIXES) {
      assert.equal(
        perm.startsWith(forbidden),
        false,
        `quick-lookup.json must not grant ${forbidden} permission (found ${perm})`,
      );
    }
  }
});

function getDirectiveTokens(csp, directiveName) {
  const directive = csp
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${directiveName} `));
  return directive ? directive.split(/\s+/).slice(1) : [];
}

test("tauri.conf.json registers quick-lookup capability and keeps strict CSP (SEC-T09)", () => {
  const conf = readJson(resolve(TAURI_DIR, "tauri.conf.json"));
  const caps = conf.app?.security?.capabilities ?? [];
  assert.ok(caps.includes("main-capability"));
  assert.ok(caps.includes("quick-lookup-capability"));

  const quickWindow = (conf.app?.windows ?? []).find(
    (w) => w.label === "quick-lookup",
  );
  assert.ok(quickWindow, "tauri.conf.json must define quick-lookup window");
  assert.equal(quickWindow.visible, false);

  for (const field of ["csp", "devCsp"]) {
    const csp = conf.app?.security?.[field] ?? "";
    assert.equal(
      csp.includes("'unsafe-eval'"),
      false,
      `${field} must not allow 'unsafe-eval'`,
    );
    assert.equal(
      getDirectiveTokens(csp, "media-src").includes("*"),
      false,
      `${field} must not contain wildcard media-src *`,
    );
    assert.equal(
      getDirectiveTokens(csp, "script-src").includes("*"),
      false,
      `${field} must not contain wildcard script-src *`,
    );
  }
});
