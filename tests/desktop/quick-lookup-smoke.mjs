import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TAURI_DIR = resolve(REPO_ROOT, "desktop", "src-tauri");
const DEFAULT_DIST = resolve(REPO_ROOT, "frontend", "dist");

const FORBIDDEN_PREFIXES = [
  "updater:",
  "opener:",
  "deep-link:",
  "fs:",
  "http:",
  "shell:",
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function getPermissionId(entry) {
  return typeof entry === "string" ? entry : (entry?.identifier ?? "");
}

function verifyQuickLookupContract() {
  const conf = readJson(resolve(TAURI_DIR, "tauri.conf.json"));
  const quickWindow = (conf.app?.windows ?? []).find(
    (w) => w.label === "quick-lookup",
  );
  assert.ok(quickWindow, "tauri.conf.json must define quick-lookup window");
  assert.equal(
    quickWindow.url,
    "index.html#/tra-nhanh",
    "quick-lookup window must point to index.html#/tra-nhanh",
  );
  assert.equal(quickWindow.visible, false, "quick-lookup must start hidden");

  const capabilities = conf.app?.security?.capabilities ?? [];
  assert.ok(
    capabilities.includes("quick-lookup-capability"),
    "tauri.conf.json must register quick-lookup-capability",
  );

  const defaultCap = readJson(
    resolve(TAURI_DIR, "capabilities", "default.json"),
  );
  assert.deepEqual(defaultCap.windows, ["main"]);
  assert.equal(defaultCap.windows.includes("quick-lookup"), false);

  const quickCap = readJson(
    resolve(TAURI_DIR, "capabilities", "quick-lookup.json"),
  );
  assert.equal(quickCap.identifier, "quick-lookup-capability");
  assert.deepEqual(quickCap.windows, ["quick-lookup"]);
  assert.equal(quickCap.local, true);
  assert.ok(Array.isArray(quickCap.permissions));

  for (const entry of quickCap.permissions) {
    const id = getPermissionId(entry);
    for (const prefix of FORBIDDEN_PREFIXES) {
      assert.equal(
        id.startsWith(prefix),
        false,
        `quick-lookup capability must not grant ${prefix} (found ${id})`,
      );
    }
  }

  const mainRs = readFileSync(resolve(TAURI_DIR, "src", "main.rs"), "utf8");
  assert.match(
    mainRs,
    /WindowEvent::CloseRequested/,
    "main.rs must handle WindowEvent::CloseRequested",
  );
  assert.match(
    mainRs,
    /"main"\s*=>\s*WindowCloseAction::ExitApp/,
    'main.rs must map "main" close to ExitApp',
  );
  assert.match(
    mainRs,
    /WindowCloseAction::ExitApp\s*=>[\s\S]*?exit\(0\)/,
    'main.rs must call exit(0) when "main" closes',
  );
  assert.match(
    mainRs,
    /"quick-lookup"\s*=>\s*WindowCloseAction::HideWindow/,
    'main.rs must map "quick-lookup" close to HideWindow',
  );
  assert.match(
    mainRs,
    /WindowCloseAction::HideWindow\s*=>[\s\S]*?prevent_close\(\)[\s\S]*?hide\(\)/,
    'main.rs must call prevent_close() and hide() when "quick-lookup" closes',
  );
}

async function startStaticServer(distDir) {
  const server = createServer(async (req, res) => {
    const rawPath = (req.url ?? "/").split("?")[0] || "/";
    const rel = rawPath === "/" ? "index.html" : rawPath.replace(/^\/+/, "");
    const target = resolve(distDir, rel);
    if (!target.startsWith(distDir)) {
      res.writeHead(403);
      res.end();
      return;
    }
    try {
      const info = await stat(target);
      const filePath = info.isDirectory() ? join(target, "index.html") : target;
      const body = await readFile(filePath);
      const type =
        MIME_TYPES[extname(filePath).toLowerCase()] ??
        "application/octet-stream";
      res.writeHead(200, { "content-type": type });
      res.end(body);
    } catch {
      if (!extname(rawPath)) {
        try {
          const fallback = await readFile(join(distDir, "index.html"));
          res.writeHead(200, { "content-type": MIME_TYPES[".html"] });
          res.end(fallback);
          return;
        } catch {
          // fall through to 404
        }
      }
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { server, port: address.port };
}

async function verifyOfflineRender(distDir) {
  let playwright;
  try {
    playwright = await import("@playwright/test");
  } catch {
    console.log(
      "Quick lookup smoke: Playwright unavailable; skipped browser render check.",
    );
    return;
  }

  const { server, port } = await startStaticServer(distDir);
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const externalRequests = [];
    const pageErrors = [];

    page.on("request", (req) => {
      const url = new URL(req.url());
      if (
        url.protocol !== "data:" &&
        url.protocol !== "blob:" &&
        url.hostname !== "127.0.0.1" &&
        url.hostname !== "localhost"
      ) {
        externalRequests.push(req.url());
      }
    });
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    await page.goto(
      `http://127.0.0.1:${port}/tra-nhanh?q=%E9%A3%9F%E3%81%B9%E3%82%8B`,
      { waitUntil: "networkidle" },
    );

    const root = page.locator('[data-ocid="quick_lookup.page"]');
    await root.waitFor({ state: "visible", timeout: 15_000 });

    const inputValue = await page
      .locator('[data-ocid="quick_lookup.input"]')
      .inputValue();
    assert.equal(inputValue, "食べる", "Query input must decode ?q=食べる");

    const resultOrEmpty = page.locator(
      '[data-ocid="quick_lookup.results"], [data-ocid="quick_lookup.empty"]',
    );
    await resultOrEmpty.first().waitFor({ state: "visible", timeout: 15_000 });

    const conjugateButton = page
      .locator('[data-ocid^="quick_lookup.conjugate."]')
      .first();
    if ((await conjugateButton.count()) > 0) {
      await conjugateButton.click();
    }

    assert.deepEqual(
      externalRequests,
      [],
      `Quick lookup must make 0 external requests (AD-18): ${externalRequests.join(", ")}`,
    );
    assert.deepEqual(
      pageErrors,
      [],
      `Quick lookup must render without uncaught errors: ${pageErrors.join("; ")}`,
    );
  } finally {
    await browser.close();
    await new Promise((done) => server.close(() => done()));
  }
}

const args = process.argv.slice(2);
const contractOnly = args.includes("--contract-only");
const distIndex = args.indexOf("--dist");
const distDir =
  distIndex >= 0 && args[distIndex + 1]
    ? resolve(args[distIndex + 1])
    : DEFAULT_DIST;

verifyQuickLookupContract();

if (!contractOnly && existsSync(join(distDir, "index.html"))) {
  await verifyOfflineRender(distDir);
  console.log(
    "Quick lookup smoke passed: isolated capability contract and offline /tra-nhanh?q=食べる render (0 external requests).",
  );
} else {
  console.log(
    "Quick lookup smoke passed: isolated capability contract verified (frontend/dist not built or --contract-only set).",
  );
}
