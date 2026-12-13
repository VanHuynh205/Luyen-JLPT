import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import {
  ExamSourceHttpError,
  clearExamIndexNegativeCache,
} from "@/adapters/content-pack/examSource";
import { db } from "@/adapters/local-store/db";
import type { Level } from "@/core/content/types";
import type { ExamAttemptRecord, ExamIndex } from "@/core/exam/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  level: "n4" as Level,
  indexData: undefined as ExamIndex | undefined,
  indexPending: false,
  indexError: null as unknown,
  attempts: [] as ExamAttemptRecord[],
  refreshExamIndex: vi.fn(),
}));

vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({
    level: state.level,
    pack: {
      manifest: {
        level: state.level,
        version: "1.0.0",
        profile: "personal-study",
      },
    },
  }),
}));

vi.mock("@/hooks/useExams", () => ({
  useExamIndex: () => ({
    data: state.indexData,
    isPending: state.indexPending,
    isError: Boolean(state.indexError),
    error: state.indexError,
    refetch: vi.fn(),
  }),
  useExamAttempts: () => ({
    data: state.attempts,
    isPending: false,
    isError: false,
  }),
  refreshExamIndex: state.refreshExamIndex,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    ...rest
  }: {
    children: ReactNode;
    to: string;
    [key: string]: unknown;
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

import ExamListPage from "./ExamListPage";

function makeIndex(title = "Đề N4 12/2024"): ExamIndex {
  const sha256 = createHash("sha256").update(title, "utf8").digest("hex");
  return {
    level: "n4",
    version: "1.0.0",
    exams: [
      {
        id: "n4-2024-12",
        level: "n4",
        year: 2024,
        month: 12,
        code: "2024-12",
        title,
        answerSourceSummary: "official_key",
        hasListeningScript: false,
        hasSourceAudio: false,
        questionCounts: { vocab: 1, grammar_reading: 0, listening: 0 },
        totalQuestions: 1,
        totalDurationSeconds: 6900,
        sha256,
      },
    ],
  };
}

function renderHtml(): string {
  const client = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ExamListPage />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  state.level = "n4";
  state.indexData = undefined;
  state.indexPending = false;
  state.indexError = null;
  state.attempts = [];
  state.refreshExamIndex.mockReset();
  await db.open();
});

afterEach(async () => {
  clearExamIndexNegativeCache();
  await db.delete();
});

describe("ExamListPage", () => {
  it("renders manual Làm mới button alongside Vietnamese empty state when no exams exist", () => {
    state.indexData = { level: "n4", version: "1.0.0", exams: [] };
    const html = renderHtml();
    expect(html).toContain('data-ocid="exam_list.page"');
    expect(html).toContain('data-ocid="exam_list.refresh_button"');
    expect(html).toContain("Làm mới");
    expect(html).toContain('data-ocid="exam_list.empty_state"');
    expect(html).toContain("Chưa có đề thi cho cấp độ N4");
  });

  it("treats not-found ExamSourceHttpError as empty state rather than error banner", () => {
    state.level = "n3";
    state.indexError = new ExamSourceHttpError({
      code: "not-found",
      detail: "404",
    });
    const html = renderHtml();
    expect(html).toContain('data-ocid="exam_list.empty_state"');
    expect(html).toContain("Chưa có đề thi cho cấp độ N3");
    expect(html).not.toContain('data-ocid="exam_list.error_state"');
  });

  it("renders exam list items with existing data-ocid markers and Làm mới button", () => {
    state.indexData = makeIndex("Đề N4 12/2024");
    const html = renderHtml();
    expect(html).toContain('data-ocid="exam_list.refresh_button"');
    expect(html).toContain('data-ocid="exam_list.list"');
    expect(html).toContain('data-ocid="exam_list.item.1"');
    expect(html).toContain('data-ocid="exam_list.start.1"');
    expect(html).toContain("Đề N4 12/2024");
  });
});
