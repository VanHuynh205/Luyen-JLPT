import { completeNativeSignIn } from "@/adapters/auth/client";
import { useAuth } from "@/adapters/auth/session";
import { db } from "@/adapters/local-store/db";
import { listenForAppDeepLinks } from "@/adapters/native/deepLinkDispatcher";
import { syncLocalStudyReminder } from "@/adapters/native/localNotifications";
import { isQuickLookupOverlayWindow } from "@/adapters/native/windowContext";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { normalizeReminderConfig } from "@/core/notifications/reminder";
import { useContent } from "@/hooks/useContent";
import { useDueSrsCount } from "@/hooks/useSrs";
import NotebooksPageModule from "@/pages/NotebooksPage";
import { isQuickLookupPath } from "@/scene/corridorMap";
import {
  registerCorridorNavigator,
  setCorridorPathname,
} from "@/scene/corridorRouteStore";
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
import { type ComponentType, Suspense, lazy, useEffect, useState } from "react";
import { toast } from "sonner";

type PageLoader = () => Promise<{ default: ComponentType }>;

export const pageLoaders = {
  "/": () => import("@/pages/HomePage"),
  "/gioi-thieu": () => import("@/pages/AboutPage"),
  "/tai-khoan": () => import("@/pages/AccountPage"),
  "/tu-vung": () => import("@/pages/VocabularyPage"),
  "/kanji": () => import("@/pages/KanjiQuizPage"),
  "/kanji/tra-cuu": () => import("@/pages/KanjiLibraryPage"),
  "/ngu-phap": () => import("@/pages/GrammarListPage"),
  "/ngu-phap/so-sanh": () => import("@/pages/GrammarComparisonsPage"),
  "/ngu-phap/so-sanh/$comparisonId": () =>
    import("@/pages/GrammarComparisonDetailPage"),
  "/ngu-phap/cach-chia": () => import("@/pages/GrammarConjugationsPage"),
  "/ngu-phap/kinh-ngu": () => import("@/pages/GrammarKeigoPage"),
  "/ngu-phap/tu-dong-tha-dong": () => import("@/pages/GrammarVerbPairsPage"),
  "/ngu-phap/$patternId": () => import("@/pages/GrammarDetailPage"),
  "/doc-hieu": () => import("@/pages/ReadingListPage"),
  "/doc-hieu/$passageId": () => import("@/pages/ReadingDetailPage"),
  "/tu-doc": () => import("@/pages/LocalReaderPage"),
  "/tra-nhanh": () => import("@/pages/QuickLookupPage"),
  "/luyen-de": () => import("@/pages/ExamListPage"),
  "/luyen-de/$examId": () => import("@/pages/ExamRunnerPage"),
  "/so-tay": () => Promise.resolve({ default: NotebooksPageModule }),
  "/tien-do": () => import("@/pages/ProgressPage"),
} satisfies Record<string, PageLoader>;

export type RoutePrefetchKey = keyof typeof pageLoaders;

const STATIC_ROUTE_KEYS: ReadonlySet<string> = new Set<RoutePrefetchKey>([
  "/",
  "/gioi-thieu",
  "/tai-khoan",
  "/tu-vung",
  "/kanji",
  "/kanji/tra-cuu",
  "/ngu-phap",
  "/ngu-phap/so-sanh",
  "/ngu-phap/cach-chia",
  "/ngu-phap/kinh-ngu",
  "/ngu-phap/tu-dong-tha-dong",
  "/doc-hieu",
  "/tu-doc",
  "/tra-nhanh",
  "/luyen-de",
  "/so-tay",
  "/tien-do",
]);

const DYNAMIC_ROUTE_MATCHERS: ReadonlyArray<
  readonly [RegExp, RoutePrefetchKey]
> = [
  [/^\/luyen-de\/[^/]+$/, "/luyen-de/$examId"],
  [/^\/doc-hieu\/[^/]+$/, "/doc-hieu/$passageId"],
  [/^\/ngu-phap\/so-sanh\/[^/]+$/, "/ngu-phap/so-sanh/$comparisonId"],
  [/^\/ngu-phap\/[^/]+$/, "/ngu-phap/$patternId"],
];

export function resolveRoutePrefetchKey(to: string): RoutePrefetchKey | null {
  const rawPath = to.split(/[?#]/)[0]?.trim() ?? "";
  if (!rawPath) return null;
  const normalized =
    rawPath.length > 1 && rawPath.endsWith("/")
      ? rawPath.slice(0, -1)
      : rawPath;

  if (STATIC_ROUTE_KEYS.has(normalized)) {
    return normalized as RoutePrefetchKey;
  }

  for (const [pattern, target] of DYNAMIC_ROUTE_MATCHERS) {
    if (pattern.test(normalized)) {
      return target;
    }
  }

  return null;
}

const prefetchedRouteChunks = new Set<RoutePrefetchKey>();
const loadedPages = new Map<RoutePrefetchKey, ComponentType>();

export function resetPrefetchedRouteChunks(): void {
  prefetchedRouteChunks.clear();
  loadedPages.clear();
}

export function prefetchRouteChunk(to: string): void {
  const key = resolveRoutePrefetchKey(to);
  if (!key || prefetchedRouteChunks.has(key)) return;
  prefetchedRouteChunks.add(key);
  void pageLoaders[key]().then(
    (page) => loadedPages.set(key, page.default),
    () => prefetchedRouteChunks.delete(key),
  );
}

const PREFETCH_DELAY_MS = 5_000;

/** Fetches the other pages one by one in idle time, after the first page and scene. */
function prefetchPagesWhenIdle(): () => void {
  const keys = Object.keys(pageLoaders) as RoutePrefetchKey[];
  let idle: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = () => {
    if (navigator.onLine === false) {
      schedule(PREFETCH_DELAY_MS);
      return;
    }
    const key = keys.shift();
    if (!key) return;
    prefetchRouteChunk(key);
    schedule(200);
  };
  const schedule = (delay: number) => {
    timer = setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") {
        idle = window.requestIdleCallback(next, { timeout: 2_000 });
      } else {
        next();
      }
    }, delay);
  };
  schedule(PREFETCH_DELAY_MS);
  return () => {
    clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
  };
}

function RouteFallback({ compact = false }: { compact?: boolean }) {
  return (
    <div
      data-ocid="route.loading_fallback"
      aria-busy="true"
      className={
        compact
          ? "mx-auto min-h-[160px] w-full p-4"
          : "mx-auto min-h-[60vh] w-full max-w-5xl px-4 py-8 md:px-6"
      }
    >
      <div className="space-y-4">
        <div className="h-7 w-48 animate-pulse rounded-md bg-muted/70" />
        <div className="h-4 w-72 animate-pulse rounded bg-muted/50" />
        <div className="mt-6 h-40 w-full animate-pulse rounded-xl border border-border/50 bg-card/60" />
      </div>
    </div>
  );
}

function createLazyRouteComponent(
  key: RoutePrefetchKey,
  options?: { compact?: boolean },
) {
  const LazyPage = lazy<ComponentType>(pageLoaders[key]);
  return function LazyRoutePage() {
    // A fetched page mounts at once. React would keep the fallback of a lazy one
    // on screen for 300 ms and then swap it halfway through the walk.
    const [Page] = useState<ComponentType>(
      () => loadedPages.get(key) ?? LazyPage,
    );
    return (
      <Suspense fallback={<RouteFallback compact={options?.compact} />}>
        <Page />
      </Suspense>
    );
  };
}

const AboutPage = createLazyRouteComponent("/gioi-thieu");
const AccountPage = createLazyRouteComponent("/tai-khoan");
const ExamListPage = createLazyRouteComponent("/luyen-de");
const ExamRunnerPage = createLazyRouteComponent("/luyen-de/$examId");
const GrammarComparisonDetailPage = createLazyRouteComponent(
  "/ngu-phap/so-sanh/$comparisonId",
);
const GrammarComparisonsPage = createLazyRouteComponent("/ngu-phap/so-sanh");
const GrammarConjugationsPage = createLazyRouteComponent("/ngu-phap/cach-chia");
const GrammarDetailPage = createLazyRouteComponent("/ngu-phap/$patternId");
const GrammarKeigoPage = createLazyRouteComponent("/ngu-phap/kinh-ngu");
const GrammarListPage = createLazyRouteComponent("/ngu-phap");
const GrammarVerbPairsPage = createLazyRouteComponent(
  "/ngu-phap/tu-dong-tha-dong",
);
const HomePage = createLazyRouteComponent("/");
const KanjiLibraryPage = createLazyRouteComponent("/kanji/tra-cuu");
const KanjiQuizPage = createLazyRouteComponent("/kanji");
const LocalReaderPage = createLazyRouteComponent("/tu-doc");
const NotebooksPage = NotebooksPageModule;
const ProgressPage = createLazyRouteComponent("/tien-do");
const QuickLookupPage = createLazyRouteComponent("/tra-nhanh", {
  compact: true,
});
const ReadingDetailPage = createLazyRouteComponent("/doc-hieu/$passageId");
const ReadingListPage = createLazyRouteComponent("/doc-hieu");
const VocabularyPage = createLazyRouteComponent("/tu-vung");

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

  useEffect(() => {
    setCorridorPathname(pathname);
  }, [pathname]);

  if (isQuickLookupPath(pathname)) {
    return <Outlet />;
  }
  return (
    <>
      <Layout routeKey={pathname} />
      <StudyReminderSync />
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

setCorridorPathname(router.state.location.pathname);
router.history.subscribe(() => {
  setCorridorPathname(router.history.location.pathname);
});
router.subscribe("onBeforeLoad", ({ toLocation }) => {
  setCorridorPathname(toLocation.pathname);
});
registerCorridorNavigator((to) => {
  void router.navigate({ to });
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

export default function App() {
  const { authReady } = useAuth();
  useEffect(() => {
    if (!isQuickLookupOverlayWindow()) return prefetchPagesWhenIdle();
  }, []);
  useEffect(() => {
    if (!isTauri() || !authReady) return;
    // Skip deep-link listener inside the isolated quick-lookup window (denies deep-link:allow-get-current).
    if (isQuickLookupOverlayWindow()) {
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
              toast.error("Liên kết tài khoản không hợp lệ hoặc đã hết hạn.", {
                duration: 15_000,
              });
            }
          })
          .catch(() => {
            if (active) {
              toast.error("Không mở được liên kết tài khoản.", {
                duration: 15_000,
              });
            }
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
        if (active) {
          toast.error("Không mở được liên kết tài khoản.", {
            duration: 15_000,
          });
        }
      });
    return () => {
      active = false;
      cleanup?.();
    };
  }, [authReady]);
  return <RouterProvider router={router} />;
}
