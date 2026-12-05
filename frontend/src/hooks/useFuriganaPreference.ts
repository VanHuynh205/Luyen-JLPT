import { db } from "@/adapters/local-store/db";
import type { Level } from "@/core/content/types";
import type { FuriganaMode } from "@/core/exam/adaptiveRuby";
import { liveQuery } from "dexie";
import { useCallback, useEffect, useState } from "react";

function defaultFuriganaModeForLevel(level: Level): FuriganaMode {
  return level === "n5" || level === "n4" ? "always" : "off";
}

function furiganaSettingKey(level: Level): string {
  return `furigana:${level}`;
}

function parseStoredMode(value: unknown): FuriganaMode | undefined {
  if (value === "always" || value === "adaptive" || value === "off") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? "always" : "off";
  }
  return undefined;
}

/** Persists per-level furigana display mode ("always" | "adaptive" | "off") in IndexedDB `settings`. */
export function useFuriganaPreference(level: Level): {
  furiganaMode: FuriganaMode;
  setFuriganaMode: (mode: FuriganaMode) => void;
  showFurigana: boolean;
  setShowFurigana: (value: boolean) => void;
} {
  const key = furiganaSettingKey(level);
  const defaultValue = defaultFuriganaModeForLevel(level);
  const [stored, setStored] = useState<{
    level: Level;
    value: FuriganaMode | undefined;
  }>({ level, value: undefined });

  useEffect(() => {
    let active = true;
    const subscription = liveQuery(() => db.settings.get(key)).subscribe({
      next: (row) => {
        if (!active) return;
        setStored({
          level,
          value: parseStoredMode(row?.value),
        });
      },
      error: () => {
        if (!active) return;
        setStored({ level, value: undefined });
      },
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [key, level]);

  const furiganaMode: FuriganaMode =
    stored.level === level && stored.value !== undefined
      ? stored.value
      : defaultValue;

  const setFuriganaMode = useCallback(
    (value: FuriganaMode) => {
      setStored({ level, value });
      void db.settings.put({ key, value }).catch(() => {
        // Keep optimistic UI state if IndexedDB write fails in restricted browsing modes.
      });
    },
    [key, level],
  );

  const setShowFurigana = useCallback(
    (value: boolean) => {
      setFuriganaMode(value ? "always" : "off");
    },
    [setFuriganaMode],
  );

  return {
    furiganaMode,
    setFuriganaMode,
    showFurigana: furiganaMode !== "off",
    setShowFurigana,
  };
}
