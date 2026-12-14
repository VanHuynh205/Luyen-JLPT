import { supabase } from "@/adapters/auth/client";
import { useAuth } from "@/adapters/auth/session";
import { clearExamIndexNegativeCache } from "@/adapters/content-pack/examSource";
import {
  type AvailableLevelMeta,
  listAvailableLevelMeta,
  loadPack,
} from "@/adapters/content-pack/packSource";
import { clearReadIndexCache } from "@/adapters/content-pack/packTransport";
import { withAbortDeadline } from "@/core/abort";
import type { ContentPack, Level, PackProfile } from "@/core/content/types";
import { resolveLevel } from "@/core/level";
import { QueryClientContext } from "@tanstack/react-query";
import { liveQuery } from "dexie";
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  createLevelProfile,
  readLevelPreference,
  saveLevelPreference,
  syncLevelPreference,
} from "./levelPreference";

type Selection = { level: Level; available: Level[] };

export type ContentState = Selection & {
  hasExamsByLevel: Partial<Record<Level, boolean>>;
  setLevel: (level: Level) => void;
  pack: ContentPack | null;
  profile?: PackProfile;
  isRefreshing: boolean;
  status: "loading" | "ready" | "error";
  retry: () => void;
  preferenceSync: { pending: boolean; synced: boolean };
};

const ContentContext = createContext<ContentState | null>(null);

const LEVEL_SYNC_INTERVAL_MS = 60_000;
const LEVEL_SYNC_TIMEOUT_MS = 10_000;
const VISIBILITY_REFRESH_MIN_INTERVAL_MS = 60_000;

function sameLevels(left: Level[] | null, right: Level[]): boolean {
  return (
    left !== null &&
    left.length === right.length &&
    left.every((item, idx) => item === right[idx])
  );
}

function sameHasExams(
  left: Partial<Record<Level, boolean>> | undefined,
  right: Partial<Record<Level, boolean>> | undefined,
): boolean {
  const leftEntries = Object.entries(left ?? {});
  const rightEntries = Object.entries(right ?? {});
  if (leftEntries.length !== rightEntries.length) return false;
  return leftEntries.every(([key, value]) => right?.[key as Level] === value);
}

function sameAvailableMeta(
  left: AvailableLevelMeta | null,
  right: AvailableLevelMeta,
): boolean {
  return (
    left !== null &&
    sameLevels(left.levels, right.levels) &&
    sameHasExams(left.hasExamsByLevel, right.hasExamsByLevel) &&
    left.profile === right.profile &&
    left.sourceKey === right.sourceKey
  );
}

function isSamePack(left: ContentPack | null, right: ContentPack): boolean {
  if (!left) return false;
  return (
    left.manifest.level === right.manifest.level &&
    left.manifest.version === right.manifest.version &&
    left.manifest.profile === right.manifest.profile &&
    JSON.stringify(left.manifest.sha256) ===
      JSON.stringify(right.manifest.sha256)
  );
}

type PublishedContent = {
  attempt: number;
  level: Level;
  pack: ContentPack | null;
  profile?: PackProfile;
  hasExamsByLevel: Partial<Record<Level, boolean>>;
};

export function ContentProvider({ children }: { children: ReactNode }) {
  const { session, authReady = true } = useAuth();
  const owner = authReady ? session?.user.id : undefined;
  return (
    <OwnerContentProvider
      owner={owner}
      confirmed={authReady && !!session?.user.email_confirmed_at}
      authReady={authReady}
    >
      {children}
    </OwnerContentProvider>
  );
}

function OwnerContentProvider({
  children,
  owner,
  confirmed,
  authReady,
}: {
  children: ReactNode;
  owner?: string;
  confirmed: boolean;
  authReady: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [availableMeta, setAvailableMeta] = useState<AvailableLevelMeta | null>(
    null,
  );
  const [preference, setPreference] = useState<Awaited<
    ReturnType<typeof readLevelPreference>
  > | null>(undefined);
  const [profileSynced, setProfileSynced] = useState(false);
  const [loadingPack, setLoadingPack] = useState(false);
  const [published, setPublished] = useState<PublishedContent | null>(null);
  const availableMetaRef = useRef<AvailableLevelMeta | null>(null);
  availableMetaRef.current = availableMeta;
  const triggerLevelSyncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setPreference(undefined);
    const subscription = liveQuery(() => readLevelPreference(owner)).subscribe({
      next: (value) => setPreference(value ?? null),
      error: () => {
        setPreference(null);
        setProfileSynced(false);
      },
    });
    return () => subscription.unsubscribe();
  }, [owner]);

  useEffect(() => {
    void attempt;
    void refreshTick;
    let active = true;
    void listAvailableLevelMeta()
      .catch(
        (): AvailableLevelMeta => ({
          levels: ["n4"],
          hasExamsByLevel: {},
          sourceKey: "",
        }),
      )
      .then((meta) => {
        if (!active) return;
        const next: AvailableLevelMeta = {
          ...meta,
          levels: meta.levels.length ? meta.levels : ["n4"],
        };
        setAvailableMeta((prev) =>
          sameAvailableMeta(prev, next) ? prev : next,
        );
      });
    return () => {
      active = false;
    };
  }, [attempt, refreshTick]);

  useEffect(() => {
    setProfileSynced(false);
    triggerLevelSyncRef.current = null;
    if (!authReady || !owner || !confirmed || !supabase) return;
    const profile = createLevelProfile(supabase, owner);
    let inFlight: AbortController | undefined;
    let pendingRerun = false;
    let disposed = false;
    let timer: number | undefined;

    const isHidden = () =>
      typeof document !== "undefined" && document.hidden === true;

    const stopTimer = () => {
      if (timer === undefined) return;
      window.clearInterval(timer);
      timer = undefined;
    };

    const sync = () => {
      if (disposed || navigator.onLine === false || isHidden()) return;
      if (inFlight) {
        pendingRerun = true;
        return;
      }
      const controller = new AbortController();
      inFlight = controller;
      void withAbortDeadline(
        controller.signal,
        LEVEL_SYNC_TIMEOUT_MS,
        (signal) => syncLevelPreference(owner, profile, signal),
      )
        .then((synced) => {
          if (!controller.signal.aborted) setProfileSynced(synced);
        })
        .catch(() => {
          if (!controller.signal.aborted) setProfileSynced(false);
        })
        .finally(() => {
          if (inFlight === controller) {
            inFlight = undefined;
          }
          if (pendingRerun) {
            pendingRerun = false;
            if (
              !disposed &&
              !controller.signal.aborted &&
              navigator.onLine !== false &&
              !isHidden()
            ) {
              sync();
            }
          }
        });
    };

    const startTimer = () => {
      if (timer !== undefined || isHidden()) return;
      timer = window.setInterval(sync, LEVEL_SYNC_INTERVAL_MS);
    };

    const offline = () => {
      pendingRerun = false;
      inFlight?.abort();
      setProfileSynced(false);
    };

    const handleVisibilityChange = () => {
      if (isHidden()) {
        pendingRerun = false;
        stopTimer();
        inFlight?.abort();
      } else {
        startTimer();
        sync();
      }
    };

    triggerLevelSyncRef.current = sync;
    if (!isHidden()) {
      sync();
      startTimer();
    }
    window.addEventListener("online", sync);
    window.addEventListener("offline", offline);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      disposed = true;
      pendingRerun = false;
      triggerLevelSyncRef.current = null;
      inFlight?.abort();
      stopTimer();
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", offline);
      if (typeof document !== "undefined") {
        document.removeEventListener(
          "visibilitychange",
          handleVisibilityChange,
        );
      }
    };
  }, [authReady, owner, confirmed]);

  useEffect(() => {
    void preference?.level;
    if (preference?.pending) {
      triggerLevelSyncRef.current?.();
    }
  }, [preference?.pending, preference?.level]);

  const available = availableMeta?.levels ?? null;
  const canLoad = preference !== undefined;
  const targetLevel: Level =
    available !== null
      ? resolveLevel(preference?.level, available)
      : (preference?.level ?? "n4");

  useEffect(() => {
    if (!availableMeta) return;
    setPublished((prev) => {
      if (!prev || prev.level !== targetLevel) return prev;
      if (sameHasExams(prev.hasExamsByLevel, availableMeta.hasExamsByLevel)) {
        return prev;
      }
      return {
        ...prev,
        hasExamsByLevel: availableMeta.hasExamsByLevel,
      };
    });
  }, [availableMeta, targetLevel]);

  useEffect(() => {
    if (!canLoad) return;
    void refreshTick;
    let active = true;
    setLoadingPack(true);

    const getActiveHasExams = () =>
      availableMetaRef.current?.hasExamsByLevel ?? {};

    const applyPack = (nextPack: ContentPack) => {
      const activeHasExams = getActiveHasExams();
      setPublished((prev) => {
        if (
          prev?.level === targetLevel &&
          prev.attempt === attempt &&
          isSamePack(prev.pack, nextPack) &&
          sameHasExams(prev.hasExamsByLevel, activeHasExams)
        ) {
          return prev;
        }
        return {
          attempt,
          level: targetLevel,
          pack: nextPack,
          profile: nextPack.manifest.profile,
          hasExamsByLevel: activeHasExams,
        };
      });
    };

    void loadPack(targetLevel, undefined, {
      preferCache: true,
      onBackgroundUpdate: (updatedPack) => {
        if (!active) return;
        clearExamIndexNegativeCache();
        applyPack(updatedPack);
        void listAvailableLevelMeta()
          .then((meta) => {
            if (!active) return;
            const next: AvailableLevelMeta = {
              ...meta,
              levels: meta.levels.length ? meta.levels : ["n4"],
            };
            setAvailableMeta((prev) =>
              sameAvailableMeta(prev, next) ? prev : next,
            );
          })
          .catch(() => undefined);
      },
    })
      .then((result) => {
        if (!active) return;
        const nextPack = result.ok ? result.value : null;
        if (nextPack === null) {
          const activeHasExams = getActiveHasExams();
          setPublished((prev) => {
            if (prev?.level === targetLevel && prev.pack !== null) return prev;
            return {
              attempt,
              level: targetLevel,
              pack: null,
              profile: undefined,
              hasExamsByLevel: activeHasExams,
            };
          });
          return;
        }
        applyPack(nextPack);
      })
      .catch(() => {
        if (!active) return;
        const activeHasExams = getActiveHasExams();
        setPublished((prev) => {
          if (prev?.level === targetLevel && prev.pack !== null) return prev;
          return {
            attempt,
            level: targetLevel,
            pack: null,
            profile: undefined,
            hasExamsByLevel: activeHasExams,
          };
        });
      })
      .finally(() => {
        if (active) setLoadingPack(false);
      });
    return () => {
      active = false;
    };
  }, [attempt, refreshTick, canLoad, targetLevel]);

  const hasPublishedPack = published !== null && published.pack !== null;
  const activePublished = hasPublishedPack
    ? published
    : canLoad &&
        published?.level === targetLevel &&
        published.attempt === attempt
      ? published
      : null;
  const level = activePublished ? activePublished.level : targetLevel;
  const pack = activePublished?.pack ?? null;
  const profile = activePublished?.profile;
  const hasExamsByLevel =
    activePublished?.hasExamsByLevel ?? availableMeta?.hasExamsByLevel ?? {};
  const isRefreshing =
    hasPublishedPack && (published.level !== targetLevel || loadingPack);
  const packProfile = pack?.manifest.profile;
  const packVersion = pack?.manifest.version;
  const queryClient = useContext(QueryClientContext);

  useEffect(() => {
    let lastRefreshAt = Date.now();
    const triggerRefresh = () => {
      lastRefreshAt = Date.now();
      clearReadIndexCache();
      setRefreshTick((tick) => tick + 1);
    };
    const handleOnline = () => {
      triggerRefresh();
    };
    const handleVisibilityChange = () => {
      if (
        typeof document === "undefined" ||
        document.hidden ||
        (typeof navigator !== "undefined" && navigator.onLine === false)
      ) {
        return;
      }
      if (Date.now() - lastRefreshAt < VISIBILITY_REFRESH_MIN_INTERVAL_MS) {
        return;
      }
      triggerRefresh();
    };
    const handleControllerChange = () => {
      // Warm /packs/index.json through the newly active SW NetworkFirst cache for first-load offline support.
      if (typeof fetch === "function") {
        void fetch("/packs/index.json", { cache: "no-cache" }).catch(
          () => undefined,
        );
      }
    };
    window.addEventListener("online", handleOnline);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    const sw =
      typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    sw?.addEventListener?.("controllerchange", handleControllerChange);
    return () => {
      window.removeEventListener("online", handleOnline);
      if (typeof document !== "undefined") {
        document.removeEventListener(
          "visibilitychange",
          handleVisibilityChange,
        );
      }
      sw?.removeEventListener?.("controllerchange", handleControllerChange);
    };
  }, []);

  useEffect(() => {
    if (!packProfile && !packVersion) return;
    clearExamIndexNegativeCache();
    if (!queryClient) return;
    void queryClient.invalidateQueries({ queryKey: ["exams"] });
    void queryClient.invalidateQueries({ queryKey: ["exam-index"] });
    void queryClient.invalidateQueries({ queryKey: ["exam-document"] });
  }, [queryClient, packProfile, packVersion]);

  const value: ContentState = {
    level,
    available: available ?? [],
    hasExamsByLevel,
    pack,
    profile,
    isRefreshing,
    status: !activePublished ? "loading" : pack ? "ready" : "error",
    setLevel: (nextLevel) => {
      if (
        !authReady ||
        nextLevel === targetLevel ||
        !available?.includes(nextLevel)
      )
        return;
      void saveLevelPreference(owner, nextLevel).catch(() =>
        toast.error("Chưa lưu được cấp độ trên máy. Vui lòng thử lại."),
      );
    },
    retry: () => {
      clearReadIndexCache();
      clearExamIndexNegativeCache();
      setAvailableMeta(null);
      setPublished(null);
      setAttempt((current) => current + 1);
    },
    preferenceSync: {
      pending: preference?.pending ?? false,
      synced: profileSynced,
    },
  };

  return (
    <ContentContext.Provider value={value}>{children}</ContentContext.Provider>
  );
}

export function useContent(): ContentState {
  const content = useContext(ContentContext);
  if (!content) throw new Error("ContentProvider is missing");
  return content;
}

export function useReadyPack(): ContentPack {
  const { pack } = useContent();
  if (!pack) throw new Error("No content pack is ready");
  return pack;
}
