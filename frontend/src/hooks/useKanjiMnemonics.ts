import { useAuth } from "@/adapters/auth/session";
import type { UserMnemonicRow } from "@/adapters/local-store/db";
import { progressStore } from "@/adapters/local-store/progress";
import { GUEST_OWNER, type ProgressScope } from "@/core/progress";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useContent } from "./useContent";

function useMnemonicScope(): ProgressScope {
  const { level } = useContent();
  const { session } = useAuth();
  return { owner: session?.user.id ?? GUEST_OWNER, level };
}

export function useKanjiMnemonics() {
  const scope = useMnemonicScope();
  return useQuery<UserMnemonicRow[]>({
    queryKey: ["kanji-mnemonics", scope.owner, scope.level],
    queryFn: () => progressStore.listKanjiMnemonics(scope),
    networkMode: "always",
  });
}

export function useSaveKanjiMnemonic() {
  const scope = useMnemonicScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({
      kanjiId,
      mnemonic,
    }: { kanjiId: string; mnemonic: string }) =>
      progressStore.setKanjiMnemonic(scope, kanjiId, mnemonic),
    networkMode: "always",
    onSuccess: () =>
      cache.invalidateQueries({
        queryKey: ["kanji-mnemonics", scope.owner, scope.level],
      }),
    onError: () =>
      toast.error(
        "Không lưu được mẹo nhớ. Vui lòng kiểm tra nội dung và thử lại.",
      ),
  });
}

export function useDeleteKanjiMnemonic() {
  const scope = useMnemonicScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (kanjiId: string) =>
      progressStore.deleteKanjiMnemonic(scope, kanjiId),
    networkMode: "always",
    onSuccess: () =>
      cache.invalidateQueries({
        queryKey: ["kanji-mnemonics", scope.owner, scope.level],
      }),
    onError: () =>
      toast.error("Không xóa được mẹo nhớ trên máy. Vui lòng thử lại."),
  });
}
