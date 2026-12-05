import { isTauri } from "@tauri-apps/api/core";
import type { ExtensionPackStore } from "../../core/extensions/types";
import { createDexieExtensionStore } from "./dexieExtensionStore";
import { createNativeFsExtensionStore } from "./nativeFsExtensionStore";

export { createDexieExtensionStore } from "./dexieExtensionStore";
export { createNativeFsExtensionStore } from "./nativeFsExtensionStore";

export const extensionPackStore: ExtensionPackStore = isTauri()
  ? createNativeFsExtensionStore()
  : createDexieExtensionStore();
