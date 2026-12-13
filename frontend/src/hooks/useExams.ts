import { useAuth } from "@/adapters/auth/session";
import {
  ExamSourceHttpError,
  loadExamDocument,
  loadExamIndex,
} from "@/adapters/content-pack/examSource";
import { expectedBuildProfile } from "@/adapters/content-pack/packSource";
import type { ActiveExamDraft } from "@/adapters/local-store/db";
import { type ExamAttemptInput, examStore } from "@/adapters/local-store/exams";
import { LEVELS, type Level } from "@/core/content/types";
import type {
  ExamAttemptRecord,
  ExamDocument,
  ExamIndex,
} from "@/core/exam/types";
import { GUEST_OWNER } from "@/core/progress";
import {
  type QueryClient,
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { useContent } from "./useContent";

type ContentWithExamHints = ReturnType<typeof useContent> & {
  hasExamsByLevel?: Partial<Record<Level, boolean>>;
};

type AuthWithWait = ReturnType<typeof useAuth> & {
  waitForAuthReady?: () => Promise<string>;
};

const PENDING_OWNER = "__pending__";

export interface UseExamDocumentOptions {
  pinnedSha256?: string;
}

function isLevel(value: unknown): value is Level {
  return (
    typeof value === "string" && (LEVELS as readonly string[]).includes(value)
  );
}

function useExamScope() {
  const { level } = useContent();
  const {
    session,
    authReady = true,
    waitForAuthReady,
  } = useAuth() as AuthWithWait;
  const owner = authReady ? (session?.user.id ?? GUEST_OWNER) : PENDING_OWNER;
  const resolveOwner = async (): Promise<string> =>
    authReady
      ? (session?.user.id ?? GUEST_OWNER)
      : await (waitForAuthReady
          ? waitForAuthReady()
          : Promise.resolve(GUEST_OWNER));
  return { owner, level, authReady, resolveOwner };
}

export function examIndexQueryKey(profile: string, level: Level) {
  return ["exam-index", profile, level] as const;
}

export async function prefetchExamIndex(
  queryClient: QueryClient,
  level: Level,
  hasExamsHint?: boolean,
  profile = expectedBuildProfile() ?? "default",
): Promise<void> {
  if (hasExamsHint === false) return;
  const queryKey = examIndexQueryKey(profile, level);
  await queryClient.prefetchQuery({
    queryKey,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const result = await loadExamIndex(level, undefined, {
        preferCache: true,
        hasExamsHint,
        signal,
        onBackgroundUpdate: (next) => {
          if (next.ok) {
            queryClient.setQueryData(queryKey, next.value);
          }
        },
      });
      if (!result.ok) throw new ExamSourceHttpError(result.error);
      return result.value;
    },
  });
}

export async function refreshExamIndex(
  queryClient: QueryClient,
  level: Level,
  profile = expectedBuildProfile() ?? "default",
): Promise<ExamIndex> {
  const queryKey = examIndexQueryKey(profile, level);
  return queryClient.fetchQuery({
    queryKey,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await loadExamIndex(level, undefined, {
        preferCache: false,
        forceRefresh: true,
        signal,
      });
      if (!result.ok) throw new ExamSourceHttpError(result.error);
      return result.value;
    },
  });
}

export function useExamIndex(overrideLevel?: Level) {
  const content = useContent() as ContentWithExamHints;
  const level = overrideLevel ?? content.level;
  const profile =
    content.pack?.manifest.profile ?? expectedBuildProfile() ?? "default";
  const hasExamsHint = content.hasExamsByLevel?.[level];
  const queryClient = useQueryClient();
  const queryKey = examIndexQueryKey(profile, level);

  return useQuery({
    queryKey,
    enabled: content.status !== "loading",
    queryFn: async ({ signal }) => {
      const result = await loadExamIndex(level, undefined, {
        preferCache: true,
        hasExamsHint,
        signal,
        onBackgroundUpdate: (next) => {
          if (next.ok) {
            queryClient.setQueryData(queryKey, next.value);
          }
        },
      });
      if (!result.ok) throw new ExamSourceHttpError(result.error);
      return result.value;
    },
    networkMode: "always",
  });
}

export function useExamDocument(
  examId: string | undefined,
  options?: UseExamDocumentOptions,
): UseQueryResult<ExamDocument>;
export function useExamDocument(
  level: Level,
  examId: string | undefined,
  options?: UseExamDocumentOptions,
): UseQueryResult<ExamDocument>;
export function useExamDocument(
  levelOrId: Level | string | undefined,
  idOrOptions?: string | UseExamDocumentOptions,
  maybeOptions?: UseExamDocumentOptions,
): UseQueryResult<ExamDocument> {
  const content = useContent();
  const hasExplicitLevel =
    isLevel(levelOrId) &&
    (typeof idOrOptions === "string" ||
      idOrOptions === undefined ||
      maybeOptions !== undefined);
  const targetLevel: Level = hasExplicitLevel ? levelOrId : content.level;
  const examId: string | undefined = hasExplicitLevel
    ? typeof idOrOptions === "string"
      ? idOrOptions
      : undefined
    : levelOrId;
  const options: UseExamDocumentOptions | undefined = hasExplicitLevel
    ? maybeOptions
    : typeof idOrOptions === "object" && idOrOptions !== null
      ? idOrOptions
      : undefined;

  const profile =
    content.pack?.manifest.profile ?? expectedBuildProfile() ?? "default";
  const indexQuery = useExamIndex(targetLevel);
  const entry = examId
    ? indexQuery.data?.exams.find((item) => item.id === examId)
    : undefined;
  const pinnedSha256 = options?.pinnedSha256;
  const effectiveSha256 = pinnedSha256 ?? entry?.sha256;

  return useQuery({
    queryKey: ["exam-document", profile, targetLevel, examId, effectiveSha256],
    enabled: Boolean(examId && (entry || pinnedSha256)),
    queryFn: async ({ signal }) => {
      if (!examId) throw new Error("Exam id is missing");
      if (!entry && pinnedSha256) {
        const pinned = await examStore.getCachedExam(
          targetLevel,
          examId,
          pinnedSha256,
        );
        if (pinned) return pinned;
        throw new ExamSourceHttpError({
          code: "not-found",
          detail: `Pinned exam ${targetLevel}/${examId} not found in cache`,
        });
      }
      if (!entry) throw new Error("Exam entry not found");
      const result = await loadExamDocument(targetLevel, entry, undefined, {
        pinnedSha256,
        signal,
      });
      if (!result.ok) throw new ExamSourceHttpError(result.error);
      return result.value;
    },
    networkMode: "always",
  });
}

export function useExamAttempts(examId?: string) {
  const { owner, level, authReady } = useExamScope();
  return useQuery({
    queryKey: ["exam-attempts", owner, level, examId ?? null],
    enabled: authReady,
    queryFn: () => examStore.listAttempts(owner, level, examId),
    staleTime: 0,
    networkMode: "always",
  });
}

export function useActiveExamAttempt(examId: string | undefined) {
  const { owner, level, authReady } = useExamScope();
  return useQuery({
    queryKey: ["exam-attempts", owner, level, examId ?? null, "active"],
    enabled: authReady && Boolean(examId),
    queryFn: () =>
      examId
        ? examStore.getActiveAttempt(owner, level, examId)
        : Promise.resolve(null),
    staleTime: 0,
    networkMode: "always",
  });
}

export function useExamDraft(examId: string | undefined) {
  const { owner, level, authReady } = useExamScope();
  return useQuery({
    queryKey: ["exam-draft", owner, level, examId ?? null],
    enabled: authReady && Boolean(examId),
    queryFn: () =>
      examId
        ? examStore.loadDraft(owner, level, examId)
        : Promise.resolve(null),
    staleTime: 0,
    networkMode: "always",
  });
}

export function syncExamDraftCache(
  queryClient: QueryClient,
  owner: string,
  level: Level,
  examId: string,
  draft: ActiveExamDraft | null,
): void {
  queryClient.setQueryData(["exam-draft", owner, level, examId], draft);
}

export function useSaveExamProgress() {
  const { authReady, resolveOwner } = useExamScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (record: ExamAttemptRecord) => {
      const settledOwner = authReady ? record.owner : await resolveOwner();
      return examStore.saveAttemptProgress(
        settledOwner === record.owner
          ? record
          : { ...record, owner: settledOwner },
      );
    },
    networkMode: "always",
    onSuccess: async (record) => {
      cache.setQueryData(
        ["exam-attempts", record.owner, record.level, record.examId, "active"],
        record.status === "in_progress" ? record : null,
      );
      if (record.status === "completed") {
        syncExamDraftCache(
          cache,
          record.owner,
          record.level,
          record.examId,
          null,
        );
        await cache.invalidateQueries({
          queryKey: ["exam-draft", record.owner, record.level, record.examId],
        });
      }
      await cache.invalidateQueries({
        queryKey: ["exam-attempts", record.owner, record.level],
      });
    },
    onError: () =>
      toast.error("Không lưu được tiến độ đề thi trên máy. Vui lòng thử lại."),
  });
}

export type RecordExamAttemptInput = Omit<
  ExamAttemptInput,
  "owner" | "level"
> & {
  owner?: string;
  level?: Level;
};

export function useRecordExamAttempt() {
  const { level, authReady, resolveOwner } = useExamScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (input: RecordExamAttemptInput) => {
      const settledOwner = authReady
        ? (input.owner ?? (await resolveOwner()))
        : await resolveOwner();
      return examStore.recordAttempt({
        ...input,
        owner: settledOwner,
        level: input.level ?? level,
      });
    },
    networkMode: "always",
    onSuccess: (record) => {
      if (record.status === "completed") {
        cache.setQueryData(
          [
            "exam-attempts",
            record.owner,
            record.level,
            record.examId,
            "active",
          ],
          null,
        );
      }
      return cache.invalidateQueries({
        queryKey: ["exam-attempts", record.owner, record.level],
      });
    },
    onError: () =>
      toast.error("Không lưu được kết quả đề thi trên máy. Vui lòng thử lại."),
  });
}
