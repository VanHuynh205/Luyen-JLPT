import { supabase } from "@/adapters/auth/client";
import { useAuth } from "@/adapters/auth/session";
import {
  listAvailableLevels,
  loadPack,
} from "@/adapters/content-pack/packSource";
import { withAbortDeadline } from "@/core/abort";
import type { ContentPack, Level } from "@/core/content/types";
import { resolveLevel } from "@/core/level";
import { GUEST_OWNER } from "@/core/progress";
import { QueryClientContext } from "@tanstack/react-query";
import { liveQuery } from "dexie";
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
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

type ContentState = Selection & {
  setLevel: (level: Level) => void;
  pack: ContentPack | null;
  status: "loading" | "ready" | "error";
  retry: () => void;
  preferenceSync: { pending: boolean; synced: boolean };
};

const ContentContext = createContext<ContentState | null>(null);

function sameLevels(left: Level[] | null, right: Level[]): boolean {
  return (
    left !== null &&
    left.length === right.length &&
    left.every((item, idx) => item === right[idx])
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

export function ContentProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const owner = session?.user.id;
  return (
    <OwnerContentProvider
      key={owner ?? GUEST_OWNER}
      owner={owner}
      confirmed={!!session?.user.email_confirmed_at}
    >
      {children}
    </OwnerContentProvider>
  );
}

function OwnerContentProvider({
  children,
  owner,
  confirmed,
}: { children: ReactNode; owner?: string; confirmed: boolean }) {
  const [attempt, setAttempt] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [available, setAvailable] = useState<Level[] | null>(null);
  const [preference, setPreference] = useState<Awaited<
    ReturnType<typeof readLevelPreference>
  > | null>(undefined);
  const [profileSynced, setProfileSynced] = useState(false);
  const [loaded, setLoaded] = useState<{
    attempt: number;
    level: Level;
    pack: ContentPack | null;
  } | null>(null);

  useEffect(() => {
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
    void listAvailableLevels()
      .catch((): Level[] => ["n4"])
      .then((levels) => {
        if (!active) return;
        const next: Level[] = levels.length ? levels : ["n4"];
        setAvailable((prev) => (sameLevels(prev, next) ? prev : next));
      });
    return () => {
      active = false;
    };
  }, [attempt, refreshTick]);

  useEffect(() => {
    setProfileSynced(false);
    if (!owner || !confirmed || !supabase) return;
    const profile = createLevelProfile(supabase, owner);
    let inFlight: AbortController | undefined;
    const retryMs = 10_000;

    const sync = () => {
      if (inFlight || navigator.onLine === false) return;
      const controller = new AbortController();
      inFlight = controller;
      void withAbortDeadline(controller.signal, retryMs, (signal) =>
        syncLevelPreference(owner, profile, signal),
      )
        .then((synced) => {
          if (!controller.signal.aborted) setProfileSynced(synced);
        })
        .catch(() => {
          if (!controller.signal.aborted) setProfileSynced(false);
        })
        .finally(() => {
          inFlight = undefined;
        });
    };

    const offline = () => {
      inFlight?.abort();
      setProfileSynced(false);
    };
    sync();
    const timer = window.setInterval(sync, retryMs);
    window.addEventListener("online", sync);
    window.addEventListener("offline", offline);
    return () => {
      inFlight?.abort();
      window.clearInterval(timer);
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", offline);
    };
  }, [owner, confirmed]);

  const canLoad = available !== null && preference !== undefined;
  const level = resolveLevel(preference?.level, available ?? []);

  useEffect(() => {
    if (!canLoad) return;
    void refreshTick;
    let active = true;
    void loadPack(level)
      .then((result) => {
        if (!active) return;
        const nextPack = result.ok ? result.value : null;
        setLoaded((prev) => {
          if (nextPack === null) {
            if (prev?.level === level && prev.pack !== null) return prev;
            return { attempt, level, pack: null };
          }
          if (
            prev?.level === level &&
            prev.attempt === attempt &&
            isSamePack(prev.pack, nextPack)
          ) {
            return prev;
          }
          return { attempt, level, pack: nextPack };
        });
      })
      .catch(() => {
        if (!active) return;
        setLoaded((prev) => {
          if (prev?.level === level && prev.pack !== null) return prev;
          return { attempt, level, pack: null };
        });
      });
    return () => {
      active = false;
    };
  }, [attempt, refreshTick, canLoad, level]);

  const current =
    canLoad &&
    loaded?.level === level &&
    (loaded.attempt === attempt || loaded.pack !== null)
      ? loaded
      : null;
  const pack = current?.pack ?? null;
  const packProfile = pack?.manifest.profile;
  const packVersion = pack?.manifest.version;
  const queryClient = useContext(QueryClientContext);

  useEffect(() => {
    const handleOnline = () => {
      setRefreshTick((tick) => tick + 1);
    };
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  useEffect(() => {
    if (!queryClient || (!packProfile && !packVersion)) return;
    void queryClient.invalidateQueries({ queryKey: ["exams"] });
    void queryClient.invalidateQueries({ queryKey: ["exam-index"] });
    void queryClient.invalidateQueries({ queryKey: ["exam-document"] });
  }, [queryClient, packProfile, packVersion]);
  const value: ContentState = {
    level,
    available: available ?? [],
    pack,
    status: !current ? "loading" : pack ? "ready" : "error",
    setLevel: (nextLevel) => {
      if (nextLevel === level || !available?.includes(nextLevel)) return;
      void saveLevelPreference(owner, nextLevel).catch(() =>
        toast.error("Chưa lưu được cấp độ trên máy. Vui lòng thử lại."),
      );
    },
    retry: () => {
      setAvailable(null);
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
