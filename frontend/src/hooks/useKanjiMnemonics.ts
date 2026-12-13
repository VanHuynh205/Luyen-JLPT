import { useAuth } from "@/adapters/auth/session";
import type { UserMnemonicRow } from "@/adapters/local-store/db";
import { progressStore } from "@/adapters/local-store/progress";
import { GUEST_OWNER } from "@/core/progress";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useContent } from "./useContent";

const PENDING_OWNER = "__pending__";

export function useKanjiMnemonics() {
  const { level } = useContent();
  const { session, authReady } = useAuth();
  const ready = authReady !== false;
  const owner = ready ? (session?.user.id ?? GUEST_OWNER) : PENDING_OWNER;
  return useQuery<UserMnemonicRow[]>({
    queryKey: ["kanji-mnemonics", owner, level],
    queryFn: () => progressStore.listKanjiMnemonics({ owner, level }),
    enabled: ready,
    networkMode: "always",
  });
}

export function useSaveKanjiMnemonic() {
  const { level } = useContent();
  const { session, authReady, waitForAuthReady } = useAuth();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async ({
      kanjiId,
      mnemonic,
    }: { kanjiId: string; mnemonic: string }) => {
      const owner =
        authReady !== false
          ? (session?.user.id ?? GUEST_OWNER)
          : await waitForAuthReady();
      const result = await progressStore.setKanjiMnemonic(
        { owner, level },
        kanjiId,
        mnemonic,
      );
      await cache.invalidateQueries({
        queryKey: ["kanji-mnemonics", owner, level],
      });
      return result;
    },
    networkMode: "always",
    onError: () =>
      toast.error(
        "Không lưu được mẹo nhớ. Vui lòng kiểm tra nội dung và thử lại.",
      ),
  });
}

export function useDeleteKanjiMnemonic() {
  const { level } = useContent();
  const { session, authReady, waitForAuthReady } = useAuth();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (kanjiId: string) => {
      const owner =
        authReady !== false
          ? (session?.user.id ?? GUEST_OWNER)
          : await waitForAuthReady();
      const result = await progressStore.deleteKanjiMnemonic(
        { owner, level },
        kanjiId,
      );
      await cache.invalidateQueries({
        queryKey: ["kanji-mnemonics", owner, level],
      });
      return result;
    },
    networkMode: "always",
    onError: () =>
      toast.error("Không xóa được mẹo nhớ trên máy. Vui lòng thử lại."),
  });
}
