import type { ExtensionPackId } from "@/core/extensions/types";
import { useSyncExternalStore } from "react";
import { resetExtensionCacheForPack } from "./extensionCache";
import { resetKanjiVgCache } from "./kanjivgSource";
import { resetRadicalsCache } from "./radicalsSource";

export type PackMutationKind = "import" | "remove" | "download";

const PACK_EVENTS_CHANNEL_NAME = "luyen-jlpt:extension-packs";

const packMutationQueues = new Map<ExtensionPackId, Promise<void>>();
const activePackMutations = new Map<ExtensionPackId, PackMutationKind>();
const pendingPackMutationCounts = new Map<ExtensionPackId, number>();
const packMutationListeners = new Set<(packId?: ExtensionPackId) => void>();
const kanjivgMutationListeners = new Set<() => void>();
let packMutationVersion = 0;
let kanjivgMutationVersion = 0;
let broadcastChannel: BroadcastChannel | null = null;
let broadcastCtor: typeof BroadcastChannel | undefined;

function notifyPackMutationListeners(packId?: ExtensionPackId): void {
  for (const listener of packMutationListeners) {
    listener(packId);
  }
}

function bumpKanjiVgMutationVersion(packId?: ExtensionPackId): void {
  if (!packId || packId.startsWith("kanjivg-")) {
    kanjivgMutationVersion += 1;
    for (const listener of kanjivgMutationListeners) {
      listener();
    }
  }
}

function resetCachesForPack(packId?: ExtensionPackId): void {
  resetExtensionCacheForPack(packId);
  if (!packId || packId.startsWith("kanjivg-")) {
    resetKanjiVgCache(packId);
  }
  if (!packId || packId === "radicals-edrdg") {
    resetRadicalsCache();
  }
}

function ensureBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  if (broadcastChannel && broadcastCtor === BroadcastChannel) {
    return broadcastChannel;
  }
  try {
    broadcastChannel?.close();
  } catch {
    // Ignore close errors on stale channel instances.
  }
  try {
    const channel = new BroadcastChannel(PACK_EVENTS_CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent) => {
      const data = event?.data as
        | { type?: unknown; packId?: unknown }
        | null
        | undefined;
      if (data?.type !== "pack-mutated") return;
      const mutatedPackId =
        typeof data.packId === "string"
          ? (data.packId as ExtensionPackId)
          : undefined;
      resetCachesForPack(mutatedPackId);
      packMutationVersion += 1;
      bumpKanjiVgMutationVersion(mutatedPackId);
      notifyPackMutationListeners(mutatedPackId);
    };
    broadcastChannel = channel;
    broadcastCtor = BroadcastChannel;
    return channel;
  } catch {
    broadcastChannel = null;
    broadcastCtor = undefined;
    return null;
  }
}

function broadcastPackMutated(packId?: ExtensionPackId): void {
  const channel = ensureBroadcastChannel();
  if (!channel) return;
  try {
    channel.postMessage(
      packId ? { type: "pack-mutated", packId } : { type: "pack-mutated" },
    );
  } catch {
    // Ignore cross-window broadcast failures (e.g. closed channel).
  }
}

export function getPackMutationVersion(): number {
  return packMutationVersion;
}

export function getKanjiVgMutationVersion(): number {
  return kanjivgMutationVersion;
}

export function subscribeKanjiVgMutations(listener: () => void): () => void {
  ensureBroadcastChannel();
  kanjivgMutationListeners.add(listener);
  return () => {
    kanjivgMutationListeners.delete(listener);
  };
}

export function subscribePackMutations(
  listener: (packId?: ExtensionPackId) => void,
): () => void {
  ensureBroadcastChannel();
  packMutationListeners.add(listener);
  return () => {
    packMutationListeners.delete(listener);
  };
}

export function hasActivePackMutation(): boolean {
  return activePackMutations.size > 0;
}

export function useExtensionPackVersion(): number {
  return useSyncExternalStore(
    subscribePackMutations,
    getPackMutationVersion,
    getPackMutationVersion,
  );
}

export function enqueuePackMutation<T>(
  packId: ExtensionPackId,
  kind: PackMutationKind,
  task: () => Promise<T>,
): Promise<T> {
  const nextCount = (pendingPackMutationCounts.get(packId) ?? 0) + 1;
  pendingPackMutationCounts.set(packId, nextCount);
  if (!activePackMutations.has(packId)) {
    activePackMutations.set(packId, kind);
  }
  notifyPackMutationListeners(packId);

  const prev = packMutationQueues.get(packId) ?? Promise.resolve();
  const run = prev
    .catch(() => {})
    .then(async () => {
      activePackMutations.set(packId, kind);
      notifyPackMutationListeners(packId);
      try {
        return await task();
      } finally {
        const remaining = (pendingPackMutationCounts.get(packId) ?? 1) - 1;
        if (remaining <= 0) {
          pendingPackMutationCounts.delete(packId);
          activePackMutations.delete(packId);
        } else {
          pendingPackMutationCounts.set(packId, remaining);
        }
        resetCachesForPack(packId);
        packMutationVersion += 1;
        bumpKanjiVgMutationVersion(packId);
        notifyPackMutationListeners(packId);
        broadcastPackMutated(packId);
      }
    });

  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  packMutationQueues.set(packId, tail);
  void tail.finally(() => {
    if (packMutationQueues.get(packId) === tail) {
      packMutationQueues.delete(packId);
    }
  });
  return run;
}
