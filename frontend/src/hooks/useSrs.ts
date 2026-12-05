import { useAuth } from "@/adapters/auth/session";
import { srsStore } from "@/adapters/local-store/srs";
import { GUEST_OWNER, type ProgressScope } from "@/core/progress";
import type { SrsCardType, SrsRating } from "@/core/srs/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useContent } from "./useContent";

function useSrsScope(): ProgressScope {
  const { level } = useContent();
  const { session } = useAuth();
  return { owner: session?.user.id ?? GUEST_OWNER, level };
}

export function useSrsCards(cardType?: SrsCardType) {
  const scope = useSrsScope();
  return useQuery({
    queryKey: ["srs", scope.owner, scope.level, "cards", cardType ?? "all"],
    queryFn: () => srsStore.listCards(scope, cardType),
    networkMode: "always",
  });
}

export function useDueSrsCards(cardType?: SrsCardType) {
  const scope = useSrsScope();
  return useQuery({
    queryKey: ["srs", scope.owner, scope.level, "due", cardType ?? "all"],
    queryFn: () =>
      srsStore.listDueCards(scope, new Date().toISOString(), cardType),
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
  const scope = useSrsScope();
  return useQuery({
    queryKey: ["srs", scope.owner, scope.level, "reviews", sinceIso ?? "all"],
    queryFn: () => srsStore.listReviews(scope, sinceIso),
    networkMode: "always",
  });
}

export function useEnsureSrsSoftMigrated() {
  const scope = useSrsScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => srsStore.ensureSoftMigrated(scope),
    networkMode: "always",
    onSuccess: (count) => {
      if (count > 0) {
        void cache.invalidateQueries({
          queryKey: ["srs", scope.owner, scope.level],
        });
      }
    },
  });
}

export function useReviewSrsCard() {
  const scope = useSrsScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      cardType: SrsCardType;
      itemId: string;
      rating: SrsRating;
      durationMs: number;
      nowIso?: string;
    }) => srsStore.reviewCard(scope, input),
    networkMode: "always",
    onSuccess: () => {
      void cache.invalidateQueries({
        queryKey: ["srs", scope.owner, scope.level],
      });
      void cache.invalidateQueries({
        queryKey: ["progress", scope.owner, scope.level],
      });
      void cache.invalidateQueries({
        queryKey: ["activity", scope.owner, scope.level],
      });
    },
    onError: () =>
      toast.error("Không lưu được kết quả ôn tập. Vui lòng thử lại."),
  });
}
