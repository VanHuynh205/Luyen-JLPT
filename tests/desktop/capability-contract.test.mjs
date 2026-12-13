import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TAURI_DIR = resolve(REPO_ROOT, "desktop", "src-tauri");
const MOBILE_TAURI_DIR = resolve(REPO_ROOT, "mobile", "src-tauri");

const CANONICAL_ABOUT_URLS = [
  "https://www.edrdg.org/wiki/index.php/KANJIDIC_Project",
  "https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project",
  "https://github.com/scriptin/jmdict-simplified",
  "https://malindo.aa-ken.jp/TUFSOpenLgResources.html",
  "https://github.com/matbahasa/TALPCo",
  "https://github.com/kanjialive/kanji-data-media",
  "https://github.com/mifunetoshiro/kanjium",
  "https://kanjivg.tagaini.net/",
  "https://www.edrdg.org/pub/Nihongo/",
  "https://vi.wiktionary.org/",
  "https://kaikki.org/viwiktionary/",
  "https://clrd.ninjal.ac.jp/unidic/",
  "https://www.unicode.org/reports/tr38/#kVietnamese",
  "https://www.tanos.co.uk/jlpt/",
  "https://creativecommons.org/licenses/by-sa/4.0/",
  "https://creativecommons.org/licenses/by-sa/3.0/",
  "https://creativecommons.org/licenses/by/4.0/",
  "https://polyhaven.com/",
  "https://creativecommons.org/publicdomain/zero/1.0/",
  "https://github.com/VanHuynh205/Luyen-JLPT/releases",
];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function getPermissionId(entry) {
  return typeof entry === "string" ? entry : entry?.identifier ?? "";
}

function getOpenerAllowUrls(capability) {
  const opener = capability.permissions.find(
    (entry) => getPermissionId(entry) === "opener:allow-open-url",
  );
  assert.ok(opener && Array.isArray(opener.allow), "opener:allow-open-url must define allow list");
  return opener.allow.map(({ url }) => url);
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
    const connectTokens = getDirectiveTokens(csp, "connect-src");
    const expectedConnectTokens = [
      "'self'",
      "blob:",
      "ipc:",
      "http://ipc.localhost",
      "https://*.supabase.co",
      "https://luyen-jlpt.vanhuynh20050808.workers.dev",
      ...(field === "devCsp" ? ["ws://localhost:5173"] : []),
    ];
    assert.deepEqual(
      connectTokens,
      expectedConnectTokens,
      `${field} connect-src must match the exact allowlisted sources`,
    );
    assert.equal(
      connectTokens.some(
        (t) => t.includes("*") && t !== "https://*.supabase.co",
      ),
      false,
      `${field} connect-src must not contain wildcards other than dev https://*.supabase.co`,
    );
  }
});

test("Desktop and Mobile opener:allow-open-url allowlists are identical and match the 20 canonical URLs (TK-18)", () => {
  const desktopCap = readJson(resolve(TAURI_DIR, "capabilities", "default.json"));
  const mobileCap = readJson(resolve(MOBILE_TAURI_DIR, "capabilities", "default.json"));

  const desktopUrls = getOpenerAllowUrls(desktopCap);
  const mobileUrls = getOpenerAllowUrls(mobileCap);

  assert.deepEqual(desktopUrls, mobileUrls);
  assert.match(desktopUrls[0], /^https:\/\/(\[a-z0-9\]){20}\.supabase\.co\/auth\/v1\/authorize\[\?\]\*$/);

  const staticUrls = desktopUrls.slice(1);
  assert.deepEqual(staticUrls, CANONICAL_ABOUT_URLS);
  for (const url of staticUrls) {
    assert.equal(url.includes("*"), false, `allowlisted About URL must not contain wildcard: ${url}`);
  }
});

test("AboutPage ExternalLink URLs match the 20 allowlisted URLs 1-1 (TK-18)", () => {
  const aboutSource = readFileSync(
    resolve(REPO_ROOT, "frontend", "src", "pages", "AboutPage.tsx"),
    "utf8",
  );
  const androidUpdateSource = readFileSync(
    resolve(REPO_ROOT, "frontend", "src", "adapters", "native", "androidUpdate.ts"),
    "utf8",
  );

  const nativeReleasesMatch = /export\s+const\s+nativeReleases\s*=\s*"([^"]+)"/.exec(
    androidUpdateSource,
  );
  assert.ok(nativeReleasesMatch?.[1], "androidUpdate.ts must export nativeReleases string constant");
  const resolvedConstants = { nativeReleases: nativeReleasesMatch[1] };

  const allTags = aboutSource.match(/<ExternalLink\b/g) ?? [];
  const extracted = [];
  const hrefRegex =
    /<ExternalLink\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*([A-Za-z_$][\w$]*)\s*\})/g;
  for (let match = hrefRegex.exec(aboutSource); match !== null; match = hrefRegex.exec(aboutSource)) {
    const literal = match[1] ?? match[2];
    if (literal) {
      extracted.push(literal);
    } else {
      const ident = match[3];
      assert.ok(
        ident && Object.hasOwn(resolvedConstants, ident),
        `Unresolved ExternalLink href expression: {${ident}}`,
      );
      extracted.push(resolvedConstants[ident]);
    }
  }

  assert.equal(
    extracted.length,
    allTags.length,
    "Every <ExternalLink> in AboutPage.tsx must have a resolvable href",
  );
  assert.equal(
    new Set(extracted).size,
    extracted.length,
    "AboutPage.tsx must not render duplicate ExternalLink URLs",
  );
  assert.deepEqual(new Set(extracted), new Set(CANONICAL_ABOUT_URLS));
});

test("NOTICE and AboutPage.tsx remove legacy IPADIC and KanjiDictVN references (TK-18)", () => {
  const notice = readFileSync(resolve(REPO_ROOT, "NOTICE"), "utf8");
  const aboutSource = readFileSync(
    resolve(REPO_ROOT, "frontend", "src", "pages", "AboutPage.tsx"),
    "utf8",
  );

  assert.doesNotMatch(notice, /ipadic|kanjidictvn/i);
  assert.doesNotMatch(aboutSource, /ipadic|kanjidictvn/i);
});

test("NOTICE records all settled attributions and stays aligned with NOTICE_KANJIVG_TEXT (TK-18)", () => {
  const notice = readFileSync(resolve(REPO_ROOT, "NOTICE"), "utf8");
  const requiredTokens = [
    "accents.txt",
    "r20260714",
    "kanjivg-20260714-main.zip",
    "JSON stroke paths",
    "Kanji alive",
    "TUFS",
    "TALPCo",
    "UniDic CWJ 2.1.2",
    "NAIST-jdic 0.6.3b",
    "RADKFILE",
    "tanos.co.uk",
    "VOICEVOX Nemo",
    "機械学習での利用",
  ];
  for (const token of requiredTokens) {
    assert.ok(notice.includes(token), `NOTICE must include ${JSON.stringify(token)}`);
  }

  const kanjivgPackSource = readFileSync(
    resolve(REPO_ROOT, "infra", "scripts", "src", "kanjivg-pack.ts"),
    "utf8",
  );
  const noticeKanjiVgMatch = /export\s+const\s+NOTICE_KANJIVG_TEXT\s*=\s*`([\s\S]*?)`;/.exec(
    kanjivgPackSource,
  );
  assert.ok(noticeKanjiVgMatch?.[1], "kanjivg-pack.ts must export NOTICE_KANJIVG_TEXT");
  const noticeKanjiVgText = noticeKanjiVgMatch[1];

  for (const sharedFact of [
    "r20260714",
    "kanjivg-20260714-main.zip",
    "Ulrich Apel",
    "https://kanjivg.tagaini.net/",
    "https://creativecommons.org/licenses/by-sa/3.0/",
    "JSON stroke paths & radical trees",
  ]) {
    assert.ok(
      noticeKanjiVgText.includes(sharedFact),
      `NOTICE_KANJIVG_TEXT must include ${JSON.stringify(sharedFact)}`,
    );
    assert.ok(
      notice.includes(sharedFact),
      `NOTICE must match NOTICE_KANJIVG_TEXT on ${JSON.stringify(sharedFact)}`,
    );
  }
});

test("dictionary validate.ts enforces strict vi.wiktionary.org URL parsing and quick-lookup forbids opener (TK-18)", () => {
  const validateSource = readFileSync(
    resolve(REPO_ROOT, "frontend", "src", "core", "dictionary", "validate.ts"),
    "utf8",
  );
  assert.match(validateSource, /export\s+function\s+parseSafeWiktionaryArticleUrl/);
  assert.match(validateSource, /parsed\.protocol\s*===\s*"https:"/);
  assert.match(validateSource, /parsed\.hostname\s*===\s*"vi\.wiktionary\.org"/);
  assert.match(validateSource, /parsed\.username\s*===\s*""/);
  assert.match(validateSource, /parsed\.password\s*===\s*""/);
  assert.match(validateSource, /parsed\.pathname\.startsWith\("\/wiki\/"\)/);
  assert.match(validateSource, /parsed\.pathname\s*===\s*"\/w\/index\.php"/);

  const quickCap = readJson(resolve(TAURI_DIR, "capabilities", "quick-lookup.json"));
  const openerPerms = quickCap.permissions
    .map(getPermissionId)
    .filter((id) => id.startsWith("opener:"));
  assert.deepEqual(openerPerms, []);
});
