import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ANDROID_DIR = fileURLToPath(
  new URL("../src-tauri/gen/android", import.meta.url),
);
const BRIDGE_SOURCE_PATH = fileURLToPath(
  new URL("../android-bridge/ProcessTextBridgeActivity.kt", import.meta.url),
);
const MAX_QUERY_CODE_POINTS = 120;

const PROCESS_TEXT_ACTIVITY_BLOCK = `        <activity
            android:name=".ProcessTextBridgeActivity"
            android:exported="true"
            android:label="Tra bằng Ôn JLPT"
            android:theme="@android:style/Theme.NoDisplay"
            android:excludeFromRecents="true">
            <intent-filter>
                <action android:name="android.intent.action.PROCESS_TEXT" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>
        </activity>`;

export function sanitizeAndroidIntentText(mimeType, extraText) {
  if (mimeType !== "text/plain" || typeof extraText !== "string") return null;
  let stripped = "";
  for (const ch of extraText) {
    const code = ch.codePointAt(0);
    if (code !== undefined && code > 0x1f && code !== 0x7f) {
      stripped += ch;
    }
  }
  const normalized = stripped.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  const truncated = [...normalized].slice(0, MAX_QUERY_CODE_POINTS).join("").trim();
  return truncated || null;
}

function patchManifestIntents(xml) {
  if (xml.includes('android:name=".ProcessTextBridgeActivity"')) {
    return xml;
  }
  const closeIdx = xml.lastIndexOf("</application>");
  if (closeIdx === -1) {
    throw new Error("AndroidManifest.xml is missing </application>");
  }
  return `${xml.slice(0, closeIdx)}${PROCESS_TEXT_ACTIVITY_BLOCK}\n    ${xml.slice(closeIdx)}`;
}

export function patchAndroidProject(genAndroidDir = DEFAULT_ANDROID_DIR) {
  const root = resolve(genAndroidDir);
  const mainDir = join(root, "app", "src", "main");
  const manifestPath = join(mainDir, "AndroidManifest.xml");
  const originalManifest = readFileSync(manifestPath, "utf8");
  const patchedManifest = patchManifestIntents(originalManifest);
  writeFileSync(manifestPath, patchedManifest, "utf8");

  const bridgeTarget = join(
    mainDir,
    "java",
    "vn",
    "luyenjlpt",
    "app",
    "ProcessTextBridgeActivity.kt",
  );
  mkdirSync(dirname(bridgeTarget), { recursive: true });
  writeFileSync(bridgeTarget, readFileSync(BRIDGE_SOURCE_PATH, "utf8"), "utf8");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    patchAndroidProject(process.argv[2] || DEFAULT_ANDROID_DIR);
    console.log("Android intent bridge activity and manifest patched.");
  } catch (error) {
    console.error(`patch-android-intents: ${error.message}`);
    process.exitCode = 2;
  }
}
