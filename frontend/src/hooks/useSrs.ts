import { useAuth } from "@/adapters/auth/session";
import { srsStore } from "@/adapters/local-store/srs";
import { GUEST_OWNER } from "@/core/progress";
import type { SrsCardType, SrsRating } from "@/core/srs/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useContent } from "./useContent";

const PENDING_OWNER = "__pending__";

function useSrsAuthScope() {
  const { level } = useContent();
  const { session, authReady, waitForAuthReady } = useAuth();
  const ready = authReady !== false;
  const owner = ready ? (session?.user.id ?? GUEST_OWNER) : PENDING_OWNER;
  return { level, ready, owner, waitForAuthReady };
}

export function useSrsCards(cardType?: SrsCardType) {
  const { owner, level, ready } = useSrsAuthScope();
  return useQuery({
    queryKey: ["srs", owner, level, "cards", cardType ?? "all"],
    queryFn: () => srsStore.listCards({ owner, level }, cardType),
    enabled: ready,
    networkMode: "always",
  });
}

export function useDueSrsCards(cardType?: SrsCardType) {
  const { owner, level, ready } = useSrsAuthScope();
  return useQuery({
    queryKey: ["srs", owner, level, "due", cardType ?? "all"],
    queryFn: () =>
      srsStore.listDueCards(
        { owner, level },
        new Date().toISOString(),
        cardType,
      ),
    enabled: ready,
    networkMode: "always",
  });
}

export function useDueSrsCount(cardType?: SrsCardType) {
  const query = useDueSrsCards(cardType);
  return {
    ...query,
    data: query.data?.length ?? 0,
  };
}

export function useSrsReviews(sinceIso?: string) {
  const { owner, level, ready } = useSrsAuthScope();
  return useQuery({
    queryKey: ["srs", owner, level, "reviews", sinceIso ?? "all"],
    queryFn: () => srsStore.listReviews({ owner, level }, sinceIso),
    enabled: ready,
    networkMode: "always",
  });
}

export function useEnsureSrsSoftMigrated() {
  const { level } = useContent();
  const { session, authReady, waitForAuthReady } = useAuth();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const owner =
        authReady !== false
          ? (session?.user.id ?? GUEST_OWNER)
          : await waitForAuthReady();
      const count = await srsStore.ensureSoftMigrated({ owner, level });
      if (count > 0) {
        void cache.invalidateQueries({
          queryKey: ["srs", owner, level],
        });
      }
      return count;
    },
    networkMode: "always",
  });
}

export function useReviewSrsCard() {
  const { level } = useContent();
  const { session, authReady, waitForAuthReady } = useAuth();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      cardType: SrsCardType;
      itemId: string;
      rating: SrsRating;
      durationMs: number;
      nowIso?: string;
    }) => {
      const owner =
        authReady !== false
          ? (session?.user.id ?? GUEST_OWNER)
          : await waitForAuthReady();
      const result = await srsStore.reviewCard({ owner, level }, input);
      void cache.invalidateQueries({
        queryKey: ["srs", owner, level],
      });
      void cache.invalidateQueries({
        queryKey: ["progress", owner, level],
      });
      void cache.invalidateQueries({
        queryKey: ["activity", owner, level],
      });
      return result;
    },
    networkMode: "always",
    onError: () =>
      toast.error("Không lưu được kết quả ôn tập. Vui lòng thử lại."),
  });
}
