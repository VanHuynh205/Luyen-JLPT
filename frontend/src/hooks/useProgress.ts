import { useAuth } from "@/adapters/auth/session";
import { progressStore } from "@/adapters/local-store/progress";
import {
  GUEST_OWNER,
  type KanjiQuizInput,
  type ProgressScope,
  type ReadingAttemptInput,
} from "@/core/progress";
import type { ProgressSummary } from "@/core/progress/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useContent } from "./useContent";

const PENDING_OWNER = "__pending__";

export function useIsSignedIn() {
  const { session, authReady } = useAuth();
  return {
    principal: session?.user.id ?? null,
    isSignedIn: !!session,
    isInitializing: authReady === false,
  };
}

function useAuthScope() {
  const { level } = useContent();
  const { session, authReady, waitForAuthReady } = useAuth();
  const ready = authReady !== false;
  const owner = ready ? (session?.user.id ?? GUEST_OWNER) : PENDING_OWNER;
  return { level, ready, owner, waitForAuthReady };
}

function useSummary<Result>(select: (summary: ProgressSummary) => Result) {
  const { owner, level, ready } = useAuthScope();
  return useQuery({
    queryKey: ["progress", owner, level],
    queryFn: () => progressStore.getSummary({ owner, level }),
    enabled: ready,
    select,
    networkMode: "always",
  });
}

export const useMyProgress = () => useSummary((summary) => summary);
export const useMyFlashcardStatuses = () =>
  useSummary((summary) => summary.flashcards);
export const useMyLearnedGrammar = () =>
  useSummary((summary) => summary.learnedGrammarIds);
export const useMyKanjiHistory = () =>
  useSummary((summary) => summary.recentKanjiResults);
export const useMyReadingResults = () =>
  useSummary((summary) => summary.readingResults);

function useSave<Input, Result>(
  write: (scope: ProgressScope, input: Input) => Promise<Result>,
) {
  const { level } = useContent();
  const { session, authReady, waitForAuthReady } = useAuth();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (input: Input) => {
      const owner =
        authReady !== false
          ? (session?.user.id ?? GUEST_OWNER)
          : await waitForAuthReady();
      const result = await write({ owner, level }, input);
      await cache.invalidateQueries({
        queryKey: ["progress", owner, level],
      });
      return result;
    },
    networkMode: "always",
    onError: () =>
      toast.error("Không lưu được tiến độ trên máy. Vui lòng thử lại."),
  });
}

export const useSetFlashcardStatus = () =>
  useSave((scope, { cardId, known }: { cardId: string; known: boolean }) =>
    progressStore.setCardStatus(scope, cardId, known),
  );
export const useSetGrammarLearned = () =>
  useSave(
    (scope, { patternId, learned }: { patternId: string; learned: boolean }) =>
      progressStore.setGrammarLearned(scope, patternId, learned),
  );
export const useRecordKanjiQuiz = () =>
  useSave((scope, input: KanjiQuizInput) =>
    progressStore.recordKanjiQuiz(scope, input),
  );
export const useRecordReadingResult = () =>
  useSave((scope, input: ReadingAttemptInput) =>
    progressStore.recordReadingAttempt(scope, input),
  );

export function timestampToDate(timestamp: bigint): Date | null {
  const date = new Date(Number(timestamp / 1_000_000n));
  return Number.isNaN(date.getTime()) ? null : date;
}
