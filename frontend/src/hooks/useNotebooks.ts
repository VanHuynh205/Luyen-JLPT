import { useAuth } from "@/adapters/auth/session";
import { notebookStore } from "@/adapters/local-store/notebooks";
import { srsStore } from "@/adapters/local-store/srs";
import type {
  NotebookItemRecord,
  NotebookItemType,
  NotebookRecord,
} from "@/core/notebook/types";
import { GUEST_OWNER } from "@/core/progress";
import type { SrsCardRecord, SrsCardType } from "@/core/srs/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useContent } from "./useContent";

export function mapNotebookItemToSrs(item: NotebookItemRecord): {
  cardType: SrsCardType;
  itemId: string;
} {
  const cardType: SrsCardType =
    item.itemType === "kanji" ||
    item.itemType === "compound" ||
    item.itemType === "cloze"
      ? item.itemType
      : "vocab";
  const itemId = item.itemRefId?.trim() || `nb:${item.id}`;
  return { cardType, itemId };
}

export function useNotebookOwner(): string {
  const { session } = useAuth();
  return session?.user.id ?? GUEST_OWNER;
}

export function useNotebooks() {
  const owner = useNotebookOwner();
  return useQuery({
    queryKey: ["notebooks", owner],
    queryFn: () => notebookStore.listNotebooks(owner),
    networkMode: "always",
  });
}

export function useNotebookItems(notebookId: string | null) {
  const owner = useNotebookOwner();
  return useQuery({
    queryKey: ["notebook-items", owner, notebookId],
    queryFn: () =>
      notebookId ? notebookStore.listItems(owner, notebookId) : [],
    enabled: Boolean(notebookId),
    networkMode: "always",
  });
}

export function useSaveNotebook() {
  const owner = useNotebookOwner();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (input: Pick<NotebookRecord, "id" | "title" | "description">) =>
      notebookStore.saveNotebook(owner, input),
    networkMode: "always",
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["notebooks", owner] });
    },
    onError: (error: unknown) => {
      toast.error(
        error instanceof Error
          ? error.message
          : "Không lưu được sổ tay. Vui lòng thử lại.",
      );
    },
  });
}

export function useSoftDeleteNotebook() {
  const owner = useNotebookOwner();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => notebookStore.softDeleteNotebook(owner, id),
    networkMode: "always",
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["notebooks", owner] });
      void cache.invalidateQueries({ queryKey: ["notebook-items", owner] });
    },
    onError: () => toast.error("Không xóa được sổ tay. Vui lòng thử lại."),
  });
}

export function useUpsertNotebookItem() {
  const owner = useNotebookOwner();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (item: {
      id: string;
      notebookId: string;
      itemType: NotebookItemType;
      itemRefId?: string;
      front: string;
      reading?: string;
      hanViet?: string;
      meaning: string;
      note: string;
      payload: Record<string, unknown>;
    }) => notebookStore.upsertItem(owner, item),
    networkMode: "always",
    onSuccess: (_data, variables) => {
      void cache.invalidateQueries({
        queryKey: ["notebook-items", owner, variables.notebookId],
      });
    },
    onError: (error: unknown) => {
      toast.error(
        error instanceof Error
          ? error.message
          : "Không lưu được mục vào sổ tay.",
      );
    },
  });
}

export function useSoftDeleteNotebookItem() {
  const owner = useNotebookOwner();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId }: { itemId: string; notebookId: string }) =>
      notebookStore.softDeleteItem(owner, itemId),
    networkMode: "always",
    onSuccess: (_data, variables) => {
      void cache.invalidateQueries({
        queryKey: ["notebook-items", owner, variables.notebookId],
      });
    },
    onError: () => toast.error("Không xóa được mục khỏi sổ tay."),
  });
}

export function useEnsureNotebookSrsCards() {
  const owner = useNotebookOwner();
  const { level } = useContent();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (items: readonly NotebookItemRecord[]) => {
      const scope = { owner, level };
      const nowIso = new Date().toISOString();
      const cards: SrsCardRecord[] = [];
      for (const item of items) {
        const target = mapNotebookItemToSrs(item);
        const card = await srsStore.ensureCard(scope, {
          cardType: target.cardType,
          itemId: target.itemId,
          nowIso,
        });
        cards.push(card);
      }
      return cards;
    },
    networkMode: "always",
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["srs", owner, level] });
    },
    onError: () => toast.error("Không khởi tạo được phiên ôn FSRS cho sổ tay."),
  });
}
