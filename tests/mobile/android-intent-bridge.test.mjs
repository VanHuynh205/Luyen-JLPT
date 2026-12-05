import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { patchAndroidProject as patchEpic7Manifest } from "../../mobile/scripts/patch-android-manifest.mjs";
import {
  patchAndroidProject,
  sanitizeAndroidIntentText,
} from "../../mobile/scripts/patch-android-intents.mjs";

test("sanitizeAndroidIntentText rejects non-text/plain MIME types and empty strings (SEC-E12-02 / SEC-T12)", () => {
  for (const mime of ["image/png", "image/*", "text/html", "application/pdf", "", null]) {
    assert.equal(sanitizeAndroidIntentText(mime, "食べる"), null);
  }
  for (const empty of [null, "", "   ", "\u0000\u0007\n\t\r\u007F"]) {
    assert.equal(sanitizeAndroidIntentText("text/plain", empty), null);
  }
});

test("sanitizeAndroidIntentText strips control chars and truncates to 120 Unicode code points", () => {
  const dirty = `\u0000\u0007  ${"漢".repeat(150)}\n\r\t\u007F`;
  const clean = sanitizeAndroidIntentText("text/plain", dirty);
  assert.ok(clean);
  assert.equal([...clean].length, 120);
  assert.doesNotMatch(clean, /[\u0000-\u001F\u007F]/);

  // Surrogate pair characters (CJK Extension B) count as single code points
  const surrogate = sanitizeAndroidIntentText("text/plain", "𠮷".repeat(140));
  assert.ok(surrogate);
  assert.equal([...surrogate].length, 120);

  assert.equal(sanitizeAndroidIntentText("text/plain", "  図書館  "), "図書館");
});

test("patchAndroidProject idempotently registers ProcessTextBridgeActivity while preserving Epic 7 hardening", () => {
  const dir = mkdtempSync(join(tmpdir(), "luyen-android-intents-"));
  try {
    const manifestPath = join(dir, "app", "src", "main", "AndroidManifest.xml");
    mkdirSync(join(dir, "app", "src", "main"), { recursive: true });
    writeFileSync(
      manifestPath,
      `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application
        android:label="@string/app_name"
        android:usesCleartextTraffic="true">
        <activity android:name=".MainActivity" android:exported="true" />
    </application>
</manifest>
`,
    );

    // Apply Epic 7 hardening first, matching CI order
    patchEpic7Manifest(dir);

    patchAndroidProject(dir);
    const afterFirst = readFileSync(manifestPath, "utf8");
    patchAndroidProject(dir);
    const afterSecond = readFileSync(manifestPath, "utf8");

    assert.equal(afterSecond, afterFirst, "patchAndroidProject must be idempotent");

    const activityMatches = afterFirst.match(/android:name="\.ProcessTextBridgeActivity"/g) ?? [];
    assert.equal(activityMatches.length, 1, "expected exactly one ProcessTextBridgeActivity declaration");
    assert.match(afterFirst, /android:exported="true"/);
    assert.match(afterFirst, /android:label="Tra bằng Ôn JLPT"/);
    assert.match(afterFirst, /android\.intent\.action\.PROCESS_TEXT/);
    assert.match(afterFirst, /android\.intent\.action\.SEND/);

    // Only text/plain MIME type is declared inside ProcessTextBridgeActivity
    const bridgeSection = afterFirst.slice(afterFirst.indexOf(".ProcessTextBridgeActivity"));
    const mimeMatches = [...bridgeSection.matchAll(/android:mimeType="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(mimeMatches, ["text/plain", "text/plain"]);

    // Epic 7 security attributes and FileProvider remain intact
    assert.match(afterFirst, /android:usesCleartextTraffic="false"/);
    assert.doesNotMatch(afterFirst, /android:usesCleartextTraffic="true"/);
    assert.match(afterFirst, /android:networkSecurityConfig="@xml\/network_security_config"/);
    assert.match(afterFirst, /androidx\.core\.content\.FileProvider/);
    assert.match(afterFirst, /android:exported="false"/);
    const filePathsXml = readFileSync(join(dir, "app", "src", "main", "res", "xml", "file_paths.xml"), "utf8");
    assert.match(filePathsXml, /path="updates\/"/);

    // Kotlin bridge copied and adheres to SEC-E12-02 invariants
    const kotlinSrc = readFileSync(
      join(dir, "app", "src", "main", "java", "vn", "luyenjlpt", "app", "ProcessTextBridgeActivity.kt"),
      "utf8",
    );
    assert.match(kotlinSrc, /package vn\.luyenjlpt\.app/);
    assert.match(kotlinSrc, /class ProcessTextBridgeActivity\s*:\s*Activity\(\)/);
    assert.match(kotlinSrc, /intent\?\.type\s*!=\s*"text\/plain"|intent\?\.type\s*==\s*"text\/plain"/);
    assert.match(kotlinSrc, /Intent\.EXTRA_PROCESS_TEXT/);
    assert.match(kotlinSrc, /Intent\.EXTRA_TEXT/);
    assert.doesNotMatch(kotlinSrc, /get\w*Extra\s*\(\s*Intent\.EXTRA_STREAM/);
    assert.match(kotlinSrc, /codePointCount/);
    assert.match(kotlinSrc, /offsetByCodePoints/);
    assert.match(kotlinSrc, /Uri\.encode\(/);
    assert.match(kotlinSrc, /luyenjlpt:\/\/lookup\?q=/);
    assert.match(kotlinSrc, /\.setPackage\(packageName\)/);
    assert.match(kotlinSrc, /FLAG_ACTIVITY_SINGLE_TOP/);
    assert.match(kotlinSrc, /FLAG_ACTIVITY_CLEAR_TOP/);
    assert.match(kotlinSrc, /finish\(\)/);
    assert.doesNotMatch(kotlinSrc, /\bLog\.[dviwe]\(/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
