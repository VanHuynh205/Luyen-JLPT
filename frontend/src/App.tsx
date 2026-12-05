import { completeNativeSignIn } from "@/adapters/auth/client";
import { db } from "@/adapters/local-store/db";
import { listenForAppDeepLinks } from "@/adapters/native/deepLinkDispatcher";
import { syncLocalStudyReminder } from "@/adapters/native/localNotifications";
import { Layout } from "@/components/Layout";
import { NativeUpdates } from "@/components/NativeUpdates";
import { PwaUpdatePrompt } from "@/components/PwaUpdatePrompt";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { normalizeReminderConfig } from "@/core/notifications/reminder";
import { useContent } from "@/hooks/useContent";
import { useDueSrsCount } from "@/hooks/useSrs";
import { useThemePreference } from "@/hooks/useThemePreference";
import AboutPage from "@/pages/AboutPage";
import AccountPage from "@/pages/AccountPage";
import ExamListPage from "@/pages/ExamListPage";
import ExamRunnerPage from "@/pages/ExamRunnerPage";
import GrammarComparisonDetailPage from "@/pages/GrammarComparisonDetailPage";
import GrammarComparisonsPage from "@/pages/GrammarComparisonsPage";
import GrammarConjugationsPage from "@/pages/GrammarConjugationsPage";
import GrammarDetailPage from "@/pages/GrammarDetailPage";
import GrammarKeigoPage from "@/pages/GrammarKeigoPage";
import GrammarListPage from "@/pages/GrammarListPage";
import GrammarVerbPairsPage from "@/pages/GrammarVerbPairsPage";
import HomePage from "@/pages/HomePage";
import KanjiLibraryPage from "@/pages/KanjiLibraryPage";
import KanjiQuizPage from "@/pages/KanjiQuizPage";
import LocalReaderPage from "@/pages/LocalReaderPage";
import NotebooksPage from "@/pages/NotebooksPage";
import ProgressPage from "@/pages/ProgressPage";
import QuickLookupPage from "@/pages/QuickLookupPage";
import ReadingDetailPage from "@/pages/ReadingDetailPage";
import ReadingListPage from "@/pages/ReadingListPage";
import VocabularyPage from "@/pages/VocabularyPage";
import {
  Link,
  Outlet,
  RouterProvider,
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { toast } from "sonner";

function StudyReminderSync() {
  const { level } = useContent();
  const { data: dueCount } = useDueSrsCount("vocab");

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void db.settings
      .get("reminderConfig")
      .then((row) => {
        if (!active) return;
        const config = normalizeReminderConfig(row?.value);
        if (!config.enabled) return;
        return syncLocalStudyReminder(config, dueCount, level);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [dueCount, level]);

  return null;
}

function RootShell() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { resolved } = useThemePreference();
  if (pathname === "/tra-nhanh") {
    return (
      <>
        <Outlet />
        <Toaster theme={resolved} position="top-center" closeButton />
      </>
    );
  }
  return (
    <>
      <Layout routeKey={pathname} />
      <Toaster theme={resolved} position="top-center" closeButton />
      <NativeUpdates />
      <StudyReminderSync />
      <PwaUpdatePrompt />
    </>
  );
}

function NotFoundPage() {
  return (
    <section
      data-ocid="not_found.page"
      className="mx-auto flex max-w-xl flex-col items-center px-4 py-20 text-center md:px-6"
    >
      <p lang="ja" className="font-jp text-5xl font-semibold text-primary/35">
        迷
      </p>
      <h1 className="mt-4 text-3xl font-semibold">Không tìm thấy trang</h1>
      <p className="mt-2 text-muted-foreground">
        Đường dẫn này không tồn tại hoặc đã được chuyển đi. Bạn có thể quay lại
        trang chủ để tiếp tục ôn tập.
      </p>
      <Button asChild className="mt-6 rounded-md">
        <Link to="/">Về trang chủ</Link>
      </Button>
    </section>
  );
}

const rootRoute = createRootRoute({
  component: RootShell,
});

const routes = [
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/gioi-thieu",
    component: AboutPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tai-khoan",
    component: AccountPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: HomePage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tu-vung",
    component: VocabularyPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/kanji",
    component: KanjiQuizPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/kanji/tra-cuu",
    component: KanjiLibraryPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ngu-phap",
    component: GrammarListPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ngu-phap/so-sanh",
    component: GrammarComparisonsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ngu-phap/so-sanh/$comparisonId",
    component: GrammarComparisonDetailPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ngu-phap/cach-chia",
    component: GrammarConjugationsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ngu-phap/kinh-ngu",
    component: GrammarKeigoPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ngu-phap/tu-dong-tha-dong",
    component: GrammarVerbPairsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ngu-phap/$patternId",
    component: GrammarDetailPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/doc-hieu",
    component: ReadingListPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/doc-hieu/$passageId",
    component: ReadingDetailPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tu-doc",
    component: LocalReaderPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tra-nhanh",
    validateSearch: (search: Record<string, unknown>): { q?: string } =>
      typeof search.q === "string" ? { q: search.q } : {},
    component: QuickLookupPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/luyen-de",
    component: ExamListPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/luyen-de/$examId",
    component: ExamRunnerPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/so-tay",
    component: NotebooksPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tien-do",
    component: ProgressPage,
  }),
] as const;

const routeTree = rootRoute.addChildren(routes);

const router = createRouter({
  routeTree,
  scrollRestoration: true,
  defaultNotFoundComponent: NotFoundPage,
  history: isTauri() ? createHashHistory() : undefined,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

export default function App() {
  useEffect(() => {
    if (!isTauri()) return;
    // Skip deep-link listener inside the isolated quick-lookup window (denies deep-link:allow-get-current).
    if (
      window.location.hash.startsWith("#/tra-nhanh") ||
      window.location.pathname === "/tra-nhanh"
    ) {
      return;
    }
    let active = true;
    let cleanup: (() => void) | undefined;
    let exchange = Promise.resolve();
    void listenForAppDeepLinks({
      onAuth: (callback) => {
        exchange = exchange
          .then(async () => {
            if (!active) return;
            let signedIn = false;
            if (callback.code) {
              signedIn = await completeNativeSignIn(
                callback.code,
                callback.flowId,
              ).then(
                () => true,
                () => false,
              );
            }
            if (!active) return;
            await router.navigate({ to: "/tai-khoan", replace: true });
            if (!signedIn) {
              toast.error("Liên kết tài khoản không hợp lệ hoặc đã hết hạn.");
            }
          })
          .catch(() => {
            if (active) toast.error("Không mở được liên kết tài khoản.");
          });
      },
      onLookup: (query) => {
        if (!active) return;
        void router.navigate({ to: "/tra-nhanh", search: { q: query } });
      },
    })
      .then((unlisten) => {
        if (active) cleanup = unlisten;
        else unlisten();
      })
      .catch(() => {
        if (active) toast.error("Không mở được liên kết tài khoản.");
      });
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);
  return <RouterProvider router={router} />;
}
