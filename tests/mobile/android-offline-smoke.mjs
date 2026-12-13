import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { readConfig } from "../../mobile/scripts/android-release.mjs";

const rawArgs = process.argv.slice(2);
const apk = rawArgs.find((arg) => !arg.startsWith("--"));
const required = rawArgs.includes("--required");
const profileArg = rawArgs.find((arg) => arg.startsWith("--profile="));
const rawProfile =
  profileArg !== undefined
    ? profileArg.slice("--profile=".length).trim()
    : (process.env.PACK_PROFILE?.trim() || "public-open");
if (rawProfile !== "public-open" && rawProfile !== "personal-study") {
  throw new Error(
    `Invalid pack profile "${rawProfile}". Expected "public-open" or "personal-study".`,
  );
}
const profile = rawProfile;
const adb = process.env.ADB || "adb";
const id = readConfig().identifier;

function skip(reason) {
  if (required) throw new Error(reason);
  console.log(`SKIP Android offline smoke: ${reason}`);
  process.exit(0);
}

function run(...args) {
  // Installing the 190 MB debug APK can take over 30 s on a runner's software-rendered emulator.
  const timeout = args.includes("install") ? 180_000 : 30_000;
  return execFileSync(adb, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

if (!apk || !existsSync(apk)) skip("Pass the built APK path as the first argument.");
let devices;
try {
  devices = run("devices");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  skip("adb is not installed or on PATH.");
}
const emulators = [...devices.matchAll(/^(emulator-\d+)\s+device\s*$/gm)].map((match) => match[1]);
const serial = process.env.ANDROID_SERIAL ?? (emulators.length === 1 ? emulators[0] : undefined);
if (!emulators.includes(serial)) skip("Start one disposable emulator or select it with ANDROID_SERIAL.");
const device = (...args) => run("-s", serial, ...args);
const shell = (...args) => device("shell", ...args);
const settings = (name) => shell("settings", "get", "global", name);
const dumpPath = `/data/local/tmp/luyen-jlpt-smoke-${process.pid}.xml`;

function uiDump() {
  try {
    shell("uiautomator", "dump", dumpPath);
  } catch (error) {
    // API 34 uiautomator is sometimes killed (exit 137) after it has written the dump.
    if (!String(error.stdout).includes(`dumped to: ${dumpPath}`)) throw error;
  }
  return device("exec-out", "cat", dumpPath);
}

const dimensions = [...shell("wm", "size").matchAll(/(\d+)x(\d+)/g)].at(-1);
assert(dimensions, "Could not determine the emulator screen size");
const [, width, height] = dimensions.map(Number);
const center = String(Math.floor(width / 2));

function scrollDown() {
  shell("input", "swipe", center, String(Math.floor(height * 0.8)), center, String(Math.floor(height * 0.35)), "400");
}

function tapNode(xml, predicate) {
  for (const node of xml.match(/<node\b[^>]+>/g) ?? []) {
    if (!predicate(node)) continue;
    const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
    if (!bounds) continue;
    const [left, top, right, bottom] = bounds.slice(1).map(Number);
    if (left >= right || top >= bottom) continue;
    const y = Math.floor((top + bottom) / 2);
    // A node in the bottom 25% sits under the fixed mobile bottom tab bar or system nav bar, where taps miss the content.
    if (y > height * 0.75) {
      scrollDown();
      return true;
    }
    shell("input", "tap", String(Math.floor((left + right) / 2)), String(y));
    return true;
  }
  return false;
}

async function waitForUi(predicate, description) {
  let snapshot = "";
  for (let attempt = 0; attempt < 90; attempt++) {
    snapshot = uiDump();
    if (/isn(?:'|&apos;)t responding/.test(snapshot)) {
      // A system ANR dialog for another app covers ours; let that app keep running.
      tapNode(snapshot, (node) => /resource-id="android:id\/aerr_wait"|text="Wait"/.test(node));
    } else if (!snapshot.includes(`package="${id}"`)) {
      // On a slow runner the launcher can take the foreground after `am start -W` returns; bring the app back.
      if (attempt % 4 === 0) shell("am", "start", "-n", `${id}/.MainActivity`);
    } else if (predicate(snapshot)) return;
    await delay(500);
  }
  const labels = [...snapshot.matchAll(/(?:text|content-desc)="([^"]+)"/g)]
    .map((match) => match[1])
    .slice(0, 30);
  const focus = shell("dumpsys", "window").match(/mCurrentFocus=.*/)?.[0] ?? "unknown";
  const crashes = shell("logcat", "-d", "-b", "crash", "-t", "40");
  throw new Error(
    `Did not find ${description} in the offline app UI. Focus: ${focus}. Labels: ${labels.join(" | ")}\nCrash log:\n${crashes || "(empty)"}`,
  );
}

const installed = shell("pm", "list", "packages", id).split(/\r?\n/);
assert(!installed.includes(`package:${id}`), "Use a clean emulator; refusing to replace or clear an installed app.");
const originalAirplane = settings("airplane_mode_on");
const originalWifi = settings("wifi_on");
assert.match(originalAirplane, /^[01]$/);
assert.match(originalWifi, /^[012]$/);
const expectedHeading =
  profile === "personal-study" ? "Từ vựng Minna no Nihongo" : "Từ vựng N4";
const vocabPath =
  profile === "personal-study"
    ? "../../infra/content/n4/vocabulary.json"
    : "../../infra/content/n4-open-sample/vocabulary.json";
const [card] = JSON.parse(readFileSync(new URL(vocabPath, import.meta.url), "utf8"));
assert(card?.word, "Missing the first N4 vocabulary card in the dataset");

assert.match(device("install", apk), /Success/);
try {
  shell("cmd", "connectivity", "airplane-mode", "enable");
  shell("svc", "wifi", "disable");
  assert.equal(settings("airplane_mode_on"), "1");
  assert.equal(settings("wifi_on"), "0");
  shell("am", "start", "-W", "-n", `${id}/.MainActivity`);
  await waitForUi((xml) => {
    if (xml.includes(expectedHeading)) return true;
    if (xml.includes("Đang tải nội dung")) return false;
    if (
      xml.includes("Chế độ hiển thị mặc định 3D") &&
      tapNode(xml, (node) => /(?:text|content-desc)="Để sau"/.test(node))
    ) {
      return false;
    }
    const foundStart = tapNode(xml, (node) =>
      /(?:text|content-desc)="Bắt đầu học"/.test(node),
    );
    if (
      !foundStart &&
      (xml.includes("Chế độ hiển thị mặc định 3D") ||
        xml.includes("Chinh phục JLPT"))
    ) {
      scrollDown();
    }
    return false;
  }, `the ${profile} N4 vocabulary heading (${expectedHeading}) after tapping Bắt đầu học`);
  await waitForUi((xml) => {
    if (xml.includes(card.word)) return true;
    if (xml.includes("Đang tải nội dung")) return false;
    scrollDown();
    return false;
  }, `the first N4 card (${card.word})`);
  console.log(
    `PASS Android offline smoke (${profile}): fresh install loaded "${expectedHeading}" and N4 card ${card.word} in airplane mode.`,
  );
} finally {
  const cleanup = [
    () => shell("cmd", "connectivity", "airplane-mode", originalAirplane === "1" ? "enable" : "disable"),
    () => shell("svc", "wifi", originalWifi === "0" ? "disable" : "enable"),
    () => shell("rm", "-f", dumpPath),
    () => device("uninstall", id),
  ];
  for (const action of cleanup) {
    try {
      action();
    } catch (error) {
      console.error(`Emulator cleanup failed: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
