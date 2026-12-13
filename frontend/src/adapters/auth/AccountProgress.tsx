import { db } from "@/adapters/local-store/db";
import {
  outboxRejectedKey,
  progressStore,
} from "@/adapters/local-store/progress";
import { isQuickLookupOverlayWindow } from "@/adapters/native/windowContext";
import { createSupabaseProgressRemote } from "@/adapters/supabase-sync";
import { Button } from "@/components/ui/button";
import { createProgressSync } from "@/core/sync";
import { useQueryClient } from "@tanstack/react-query";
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
import { supabase } from "./client";
import { useAuth } from "./session";

const AccountProgressContext = createContext<{
  enabled: boolean;
  online: boolean;
  queued: number | null;
  rejected: number;
  synced: boolean;
}>({
  enabled: false,
  online: true,
  queued: null,
  rejected: 0,
  synced: false,
});

export const useAccountProgress = () => useContext(AccountProgressContext);

export function AccountProgress({ children }: { children: ReactNode }) {
  const { session, authReady = true } = useAuth();
  if (isQuickLookupOverlayWindow()) return <>{children}</>;
  const owner = authReady ? session?.user.id : undefined;
  const confirmed = authReady && !!session?.user.email_confirmed_at;
  return (
    <OwnerProgress
      key={authReady ? `${owner ?? "guest"}:${confirmed}` : "pending"}
      owner={owner}
      confirmed={confirmed}
      authReady={authReady}
    >
      {children}
    </OwnerProgress>
  );
}

function OwnerProgress({
  owner,
  confirmed,
  authReady,
  children,
}: {
  owner?: string;
  confirmed: boolean;
  authReady: boolean;
  children: ReactNode;
}) {
  const cache = useQueryClient();
  const [prompt, setPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(
    () => globalThis.navigator?.onLine !== false,
  );
  const [queued, setQueued] = useState<number | null>(null);
  const [rejected, setRejected] = useState(0);
  const [pulled, setPulled] = useState(false);
  const syncRef = useRef<ReturnType<typeof createProgressSync> | null>(null);

  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine !== false);
      if (navigator.onLine === false) setPulled(false);
    };
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    if (!authReady || !owner || !confirmed || !supabase) return;
    let active = true;
    const remote = createSupabaseProgressRemote(supabase);
    let errorShown = false;
    const sync = createProgressSync({
      owner,
      store: progressStore,
      remote: {
        ...remote,
        push: (...args) => {
          setPulled(false);
          return remote.push(...args);
        },
      },
      onChange: () => {
        void cache.invalidateQueries({ queryKey: ["progress", owner] });
        void cache.invalidateQueries({ queryKey: ["exam-attempts", owner] });
        void cache.invalidateQueries({ queryKey: ["exam-draft", owner] });
        void cache.invalidateQueries({ queryKey: ["srs", owner] });
        void cache.invalidateQueries({ queryKey: ["activity", owner] });
        void cache.invalidateQueries({ queryKey: ["kanji-mnemonics", owner] });
      },
      onComplete: () => {
        errorShown = false;
        toast.dismiss("progress-sync-error");
        setPulled(true);
      },
      onError: () => {
        setPulled(false);
        if (!errorShown) {
          errorShown = true;
          toast.error(
            "Chưa đồng bộ được. Tiến độ vẫn còn trên máy; ứng dụng sẽ thử lại.",
            { id: "progress-sync-error" },
          );
        }
      },
    });
    syncRef.current = sync;
    let seenOpIds: Set<string> | null = null;
    const subscription = liveQuery(() =>
      db.progressOutbox.where("owner").equals(owner).primaryKeys(),
    ).subscribe({
      next: (opIds) => {
        const count = opIds.length;
        setQueued(count);
        if (count > 0) setPulled(false);
        if (seenOpIds === null) {
          if (count > 0) {
            syncRef.current?.notifyLocalMutation();
          }
        } else {
          const hasNewOp = opIds.some((opId) => !seenOpIds?.has(opId));
          if (hasNewOp) {
            syncRef.current?.notifyLocalMutation();
          }
        }
        seenOpIds = new Set(opIds);
      },
      error: () => setQueued(null),
    });
    const rejectedSubscription = liveQuery(() =>
      db.settings.get(outboxRejectedKey(owner)),
    ).subscribe({
      next: (row) => {
        setRejected(Array.isArray(row?.value) ? row.value.length : 0);
      },
      error: () => setRejected(0),
    });
    void progressStore
      .hasGuestProgress()
      .then((hasGuest) => {
        if (active) setPrompt(hasGuest);
      })
      .catch(() => toast.error("Không đọc được tiến độ khách."));
    sync.start();
    return () => {
      active = false;
      syncRef.current = null;
      toast.dismiss("progress-sync-error");
      subscription.unsubscribe();
      rejectedSubscription.unsubscribe();
      sync.stop();
      cache.removeQueries({ queryKey: ["progress", owner] });
      cache.removeQueries({ queryKey: ["exam-attempts", owner] });
      cache.removeQueries({ queryKey: ["exam-draft", owner] });
      cache.removeQueries({ queryKey: ["srs", owner] });
      cache.removeQueries({ queryKey: ["activity", owner] });
      cache.removeQueries({ queryKey: ["kanji-mnemonics", owner] });
    };
  }, [authReady, owner, confirmed, cache]);
  const merge = async () => {
    if (!authReady || !owner) return;
    setBusy(true);
    try {
      await progressStore.mergeGuest(owner, true);
      syncRef.current?.notifyLocalMutation();
      await cache.invalidateQueries({ queryKey: ["progress"] });
      await cache.invalidateQueries({ queryKey: ["exam-attempts"] });
      await cache.invalidateQueries({ queryKey: ["exam-draft"] });
      await cache.invalidateQueries({ queryKey: ["srs"] });
      await cache.invalidateQueries({ queryKey: ["activity"] });
      await cache.invalidateQueries({ queryKey: ["kanji-mnemonics"] });
      setPrompt(false);
    } catch {
      toast.error("Chưa gộp được tiến độ. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <AccountProgressContext.Provider
      value={{
        enabled: !!(authReady && owner && confirmed && supabase),
        online,
        queued,
        rejected,
        synced: pulled && queued === 0 && rejected === 0,
      }}
    >
      {prompt && (
        <aside
          aria-label="Tiến độ khách"
          className="flex flex-wrap items-center justify-center gap-3 border-b bg-card px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-sm"
        >
          <p>Gộp tiến độ khách trên máy này vào tài khoản đang đăng nhập?</p>
          <Button disabled={busy} onClick={() => void merge()}>
            Gộp tiến độ
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setPrompt(false)}
          >
            Giữ riêng
          </Button>
        </aside>
      )}
      {children}
    </AccountProgressContext.Provider>
  );
}
