import { useAuth } from "@/adapters/auth/session";
import { CorridorGateRail } from "@/components/CorridorGateRail";
import { LevelSwitcher } from "@/components/LevelSwitcher";
import { SignInPrompt } from "@/components/SignInPrompt";
import { SyncIndicator } from "@/components/SyncIndicator";
import {
  GlobalSearchDialog,
  openGlobalSearch,
} from "@/components/dictionary/GlobalSearchDialog";
import { PageTransition } from "@/components/motion/PageTransition";
import { CorridorDestinationBadge } from "@/components/scene/CorridorDestinationBadge";
import { SceneModeNotice } from "@/components/scene/SceneModeNotice";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useContent } from "@/hooks/useContent";
import { useExamTimedLock } from "@/hooks/useExamTimedLock";
import { prefetchExamIndex } from "@/hooks/useExams";
import { TORII_GATES, getCorridorGateById } from "@/scene/corridorMap";
import { useCorridorRoute } from "@/scene/corridorRouteStore";
import { QueryClientContext } from "@tanstack/react-query";
import { Link, Outlet, useMatch } from "@tanstack/react-router";
import {
  BarChart3,
  BookOpen,
  BookOpenText,
  ChevronRight,
  ClipboardCheck,
  FileText,
  Home,
  Languages,
  Layers,
  LogIn,
  Menu,
  Search,
  X,
} from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

const HOME_GATE = getCorridorGateById("home");
const VOCAB_GATE = getCorridorGateById("vocabulary");
const KANJI_GATE = getCorridorGateById("kanji");
const GRAMMAR_GATE = getCorridorGateById("grammar");
const READING_GATE = getCorridorGateById("reading");
const READER_GATE = getCorridorGateById("reader");
const EXAM_GATE = getCorridorGateById("exam");
const PROGRESS_GATE = getCorridorGateById("progress");

type MobileMenuKey = "study" | "exam";

interface MobileMenuSubLink {
  id: string;
  to:
    | "/tu-vung"
    | "/kanji"
    | "/ngu-phap"
    | "/luyen-de"
    | "/doc-hieu"
    | "/tu-doc";
  label: string;
  hint: string;
  icon: typeof Layers;
}

type MobileTabItem =
  | {
      kind: "link";
      id: "home" | "lookup" | "progress";
      to: "/" | "/kanji/tra-cuu" | "/tien-do";
      label: string;
      exact: boolean;
      icon: typeof Home;
    }
  | {
      kind: "menu";
      id: MobileMenuKey;
      label: string;
      title: string;
      icon: typeof BookOpen;
      items: ReadonlyArray<MobileMenuSubLink>;
    };

export const MOBILE_TABS: ReadonlyArray<MobileTabItem> = [
  {
    kind: "link",
    to: HOME_GATE.path as "/",
    label: HOME_GATE.labelVi,
    id: "home",
    exact: HOME_GATE.exactNav,
    icon: Home,
  },
  {
    kind: "menu",
    id: "study",
    label: "Ôn tập",
    title: "Ôn tập theo phần",
    icon: BookOpen,
    items: [
      {
        id: VOCAB_GATE.id,
        to: VOCAB_GATE.path as "/tu-vung",
        label: VOCAB_GATE.labelVi,
        hint: "Flashcard theo bài",
        icon: Layers,
      },
      {
        id: KANJI_GATE.id,
        to: KANJI_GATE.path as "/kanji",
        label: KANJI_GATE.labelVi,
        hint: "Trắc nghiệm & chữ Hán",
        icon: Languages,
      },
      {
        id: GRAMMAR_GATE.id,
        to: GRAMMAR_GATE.path as "/ngu-phap",
        label: GRAMMAR_GATE.labelVi,
        hint: "Mẫu câu & cách chia",
        icon: BookOpen,
      },
    ],
  },
  {
    kind: "menu",
    id: "exam",
    label: EXAM_GATE.labelVi,
    title: `${EXAM_GATE.labelVi} & ${READING_GATE.labelVi}`,
    icon: ClipboardCheck,
    items: [
      {
        id: READING_GATE.id,
        to: READING_GATE.path as "/doc-hieu",
        label: READING_GATE.labelVi,
        hint: "Đoạn văn & câu hỏi",
        icon: BookOpenText,
      },
      {
        id: READER_GATE.id,
        to: READER_GATE.path as "/tu-doc",
        label: READER_GATE.labelVi,
        hint: "Dán văn bản & gắn Furigana",
        icon: FileText,
      },
      {
        id: "mock",
        to: EXAM_GATE.path as "/luyen-de",
        label: EXAM_GATE.labelVi,
        hint: "Đề mô phỏng 3 phần",
        icon: ClipboardCheck,
      },
    ],
  },
  {
    kind: "link",
    to: "/kanji/tra-cuu",
    label: "Tra cứu",
    id: "lookup",
    exact: false,
    icon: Search,
  },
  {
    kind: "link",
    to: PROGRESS_GATE.path as "/tien-do",
    label: PROGRESS_GATE.labelVi,
    id: "progress",
    exact: PROGRESS_GATE.exactNav,
    icon: BarChart3,
  },
];

function isMobileMenuActive(id: MobileMenuKey, pathname: string): boolean {
  if (id === "study") {
    return (
      pathname === "/tu-vung" ||
      pathname === "/kanji" ||
      pathname === "/ngu-phap" ||
      pathname.startsWith("/ngu-phap/")
    );
  }
  return (
    pathname === "/luyen-de" ||
    pathname.startsWith("/luyen-de/") ||
    pathname === "/doc-hieu" ||
    pathname.startsWith("/doc-hieu/") ||
    pathname === "/tu-doc" ||
    pathname.startsWith("/tu-doc/")
  );
}

function Logo() {
  const { level } = useContent();
  return (
    <Link
      to="/"
      data-ocid="nav.logo.link"
      className="flex shrink-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="font-display text-xl font-semibold tracking-tight text-foreground">
        Ôn JLPT
      </span>
      <span
        className="hanko size-7 text-[0.7rem] leading-none"
        aria-hidden="true"
      >
        {level.toUpperCase()}
      </span>
    </Link>
  );
}

function AuthButton({
  className,
  onClick,
}: { className?: string; onClick?: () => void }) {
  const { session } = useAuth();
  return (
    <Button
      asChild
      className={`shrink-0 whitespace-nowrap${className ? ` ${className}` : ""}`}
    >
      <Link to="/tai-khoan" data-ocid="auth.button" onClick={onClick}>
        <LogIn aria-hidden="true" />
        {session ? "Tài khoản" : "Đăng nhập"}
      </Link>
    </Button>
  );
}

const linkBase =
  "whitespace-nowrap rounded-md px-1.5 py-2 text-[13px] font-medium transition-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:px-2 xl:text-sm";

const mobileTabBase =
  "flex min-h-12 min-w-11 w-full flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[0.6875rem] leading-tight font-medium transition-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function Layout({ routeKey = "" }: { routeKey?: string }) {
  const {
    level,
    pack,
    status,
    isRefreshing = false,
    hasExamsByLevel,
    retry,
  } = useContent();
  const { session, authReady = true } = useAuth();
  const { direction, travelPhase, contentVisible } = useCorridorRoute();
  const queryClient = useContext(QueryClientContext);
  const currentPath = routeKey;
  const handlePrefetchExams = () => {
    if (!queryClient) return;
    try {
      void prefetchExamIndex(
        queryClient,
        level,
        hasExamsByLevel?.[level],
        pack?.manifest.profile,
      ).catch(() => {});
    } catch {
      // Ignore hover/focus prefetch errors
    }
  };
  const handlePrefetchNav = (to: string) => {
    void import("@/App")
      .then((mod) => {
        mod.prefetchRouteChunk(to);
      })
      .catch(() => {
        // Ignore hover/focus route chunk prefetch errors
      });
    if (to === "/luyen-de") {
      handlePrefetchExams();
    }
  };
  const accountRoute = useMatch({ from: "/tai-khoan", shouldThrow: false });
  const aboutRoute = useMatch({ from: "/gioi-thieu", shouldThrow: false });
  const standaloneRoute = accountRoute || aboutRoute;
  const homeRoute = useMatch({ from: "/", shouldThrow: false });
  const [open, setOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<MobileMenuKey | null>(null);
  const bottomNavRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDialogElement>(null);
  const menuTriggerRefs = useRef<
    Partial<Record<MobileMenuKey, HTMLButtonElement | null>>
  >({});
  const year = new Date().getFullYear();
  const examLocked = useExamTimedLock();

  const activePopoverTab =
    openMenu !== null
      ? MOBILE_TABS.find(
          (tab): tab is Extract<MobileTabItem, { kind: "menu" }> =>
            tab.kind === "menu" && tab.id === openMenu,
        )
      : undefined;

  useEffect(() => {
    void currentPath;
    setOpenMenu(null);
  }, [currentPath]);

  useEffect(() => {
    if (!openMenu) return;
    popoverRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      const trigger = menuTriggerRefs.current[openMenu];
      setOpenMenu(null);
      trigger?.focus();
    };

    const handleOutsideInteraction = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && bottomNavRef.current?.contains(target)) {
        return;
      }
      setOpenMenu(null);
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handleOutsideInteraction);
    document.addEventListener("click", handleOutsideInteraction);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handleOutsideInteraction);
      document.removeEventListener("click", handleOutsideInteraction);
    };
  }, [openMenu]);

  return (
    <div className="relative z-10 flex min-h-screen flex-col overflow-x-clip bg-transparent pl-safe pr-safe supports-[height:100dvh]:min-h-dvh">
      <header className="sticky top-0 z-40 border-b washi-control-bar pt-safe shadow-subtle desktop-blur-safe">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-3 md:h-16 md:gap-2.5 md:px-5">
          <Logo />
          <nav
            aria-label="Điều hướng chính"
            className="hidden min-w-0 lg:block"
          >
            <ul className="flex items-center gap-0.5 xl:gap-1">
              {TORII_GATES.map((gate) => (
                <li key={gate.id}>
                  <Link
                    to={gate.path}
                    data-ocid={`nav.${gate.id}.link`}
                    activeOptions={{ exact: gate.exactNav }}
                    onMouseEnter={() => handlePrefetchNav(gate.path)}
                    onFocus={() => handlePrefetchNav(gate.path)}
                    className={linkBase}
                    inactiveProps={{
                      className:
                        "text-foreground/85 hover:bg-secondary hover:text-secondary-foreground",
                    }}
                    activeProps={{
                      className: "bg-secondary font-semibold text-primary",
                      "aria-current": "page",
                    }}
                  >
                    {gate.labelVi}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="flex shrink-0 items-center gap-1.5 xl:gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={examLocked}
              aria-disabled={examLocked ? "true" : undefined}
              onClick={openGlobalSearch}
              title={
                examLocked
                  ? "Tra nhanh bị khóa khi đang làm bài thi tính giờ"
                  : "Tra nhanh (Ctrl+K)"
              }
              aria-label={
                examLocked
                  ? "Tra nhanh bị khóa khi đang làm bài thi tính giờ"
                  : "Tra nhanh (Ctrl+K)"
              }
              data-ocid="nav.search.button"
              className="min-h-11 shrink-0 gap-1.5 bg-card px-2.5 text-foreground hover:bg-secondary"
            >
              <Search className="size-4 shrink-0" aria-hidden="true" />
              <span className="hidden 2xl:inline">Tra nhanh</span>
              <kbd className="hidden rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground 2xl:inline">
                Ctrl+K
              </kbd>
            </Button>
            <SyncIndicator />
            <AuthButton className="hidden sm:inline-flex" />
            <Sheet
              open={open}
              onOpenChange={(next) => {
                setOpen(next);
                if (next) setOpenMenu(null);
              }}
            >
              <SheetTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="min-h-11 min-w-11 lg:hidden"
                  aria-label="Mở menu"
                  data-ocid="nav.menu.open_modal_button"
                >
                  <Menu className="size-5" aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent
                side="right"
                className="w-72 bg-card"
                data-ocid="nav.sheet"
              >
                <SheetHeader>
                  <SheetTitle className="text-left">
                    <Logo />
                  </SheetTitle>
                </SheetHeader>
                <nav aria-label="Điều hướng di động" className="px-4">
                  <ul className="flex flex-col gap-1">
                    {TORII_GATES.map((gate) => (
                      <li key={gate.id}>
                        <Link
                          to={gate.path}
                          data-ocid={`nav.mobile.${gate.id}.link`}
                          activeOptions={{ exact: gate.exactNav }}
                          onClick={() => setOpen(false)}
                          onMouseEnter={() => handlePrefetchNav(gate.path)}
                          onFocus={() => handlePrefetchNav(gate.path)}
                          className={`${linkBase} flex min-h-11 items-center gap-2.5 text-base`}
                          inactiveProps={{
                            className: "text-foreground hover:bg-secondary",
                          }}
                          activeProps={{
                            className:
                              "ink-rule bg-secondary font-semibold text-primary",
                            "aria-current": "page",
                          }}
                        >
                          <span
                            aria-hidden="true"
                            className="font-jp inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-card text-xs text-foreground"
                          >
                            {gate.hengaku}
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {gate.labelVi}
                          </span>
                          <span
                            aria-hidden="true"
                            className="tabular-nums text-xs text-muted-foreground"
                          >
                            {gate.number}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-6 sm:hidden">
                    <AuthButton
                      className="min-h-11 w-full"
                      onClick={() => setOpen(false)}
                    />
                  </div>
                </nav>
              </SheetContent>
            </Sheet>
          </div>
        </div>
        <LevelSwitcher />
      </header>

      <CorridorGateRail onPrefetch={handlePrefetchNav} />
      <CorridorDestinationBadge pathname={currentPath} />

      <main
        className="corridor-content-stage relative min-h-screen flex-1 bg-transparent print:min-h-0 md:pt-4 lg:pl-[11.5rem]"
        data-corridor-travel={travelPhase}
        data-content-visible={contentVisible ? "true" : "false"}
      >
        <SceneModeNotice />
        {authReady && !session && homeRoute && <SignInPrompt />}
        {!standaloneRoute && status === "loading" && !pack && (
          <section className="mx-auto max-w-6xl px-4 py-12 md:px-6">
            <div className="washi-header-panel rounded-2xl border p-6 shadow-subtle">
              <output className="sr-only">Đang tải nội dung</output>
              <div aria-hidden="true" className="space-y-4">
                <Skeleton className="h-10 w-2/3 max-w-80 motion-reduce:animate-none" />
                <Skeleton className="h-36 max-w-2xl motion-reduce:animate-none" />
              </div>
            </div>
          </section>
        )}
        {!standaloneRoute && isRefreshing && pack && (
          <output
            aria-live="polite"
            data-ocid="content.refreshing"
            className="sr-only"
          >
            Đang cập nhật nội dung
          </output>
        )}
        {!standaloneRoute && status === "error" && !pack && (
          <section className="mx-auto max-w-6xl px-4 py-12 md:px-6">
            <div className="washi-header-panel space-y-4 rounded-2xl border p-6 shadow-subtle">
              <h1 role="alert" className="text-lg font-semibold">
                Không tải được nội dung. Vui lòng thử lại.
              </h1>
              <Button type="button" onClick={retry}>
                Thử lại
              </Button>
            </div>
          </section>
        )}
        {standaloneRoute ? (
          <PageTransition routeKey={routeKey} direction={direction}>
            <Outlet />
          </PageTransition>
        ) : (
          pack && (
            <PageTransition
              routeKey={`${routeKey}:${pack.manifest.level}`}
              direction={direction}
            >
              <Outlet key={pack.manifest.level} />
            </PageTransition>
          )
        )}
      </main>

      <footer className="relative border-t washi-control-bar pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-safe">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-8 text-sm text-muted-foreground md:flex-row md:items-center md:justify-between md:px-6">
          <p>
            Ôn JLPT {level.toUpperCase()} · Từ vựng, kanji, ngữ pháp và đọc
            hiểu.
          </p>
          <p className="flex flex-wrap gap-x-3 gap-y-1">
            <span>© {year} Ôn JLPT.</span>
            <Link to="/gioi-thieu" className="underline underline-offset-4">
              Giới thiệu
            </Link>
          </p>
        </div>
      </footer>

      {openMenu !== null && (
        <div
          aria-hidden="true"
          data-ocid="nav.tab.popover_backdrop"
          className="fixed inset-0 z-30 bg-foreground/15 md:hidden"
        />
      )}

      <div
        ref={bottomNavRef}
        className="fixed inset-x-0 bottom-0 z-40 pl-safe pr-safe md:hidden"
      >
        {activePopoverTab && (
          <dialog
            ref={popoverRef}
            open
            id={`mobile-nav-popover-${activePopoverTab.id}`}
            aria-label={activePopoverTab.title}
            tabIndex={-1}
            data-ocid={`nav.tab.${activePopoverTab.id}.popover`}
            className="static inset-auto mx-auto mb-2 block w-[calc(100%-1.5rem)] max-w-md rounded-2xl border bg-popover p-2 text-popover-foreground shadow-elevated focus:outline-none"
          >
            <div className="flex items-center justify-between gap-2 pl-3 pr-0.5">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {activePopoverTab.title}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Đóng menu ${activePopoverTab.label}`}
                data-ocid={`nav.tab.${activePopoverTab.id}.close_button`}
                className="min-h-11 min-w-11 sm:size-11"
                onClick={() => {
                  const trigger = menuTriggerRefs.current[activePopoverTab.id];
                  setOpenMenu(null);
                  trigger?.focus();
                }}
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>
            <ul className="mt-1 flex flex-col gap-1">
              {activePopoverTab.items.map((sub) => {
                const SubIcon = sub.icon;
                return (
                  <li key={sub.id}>
                    <Link
                      to={sub.to}
                      data-ocid={`nav.tab.${activePopoverTab.id}.${sub.id}.link`}
                      onClick={() => setOpenMenu(null)}
                      onMouseEnter={() => handlePrefetchNav(sub.to)}
                      onFocus={() => handlePrefetchNav(sub.to)}
                      className="flex min-h-11 items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm transition-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      inactiveProps={{
                        className:
                          "font-medium text-popover-foreground hover:bg-secondary",
                      }}
                      activeProps={{
                        className: "bg-secondary font-semibold text-primary",
                        "aria-current": "page",
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <SubIcon
                          className="size-4 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                        <span className="min-w-0">
                          <span className="block truncate">{sub.label}</span>
                          <span className="block truncate text-xs font-normal text-muted-foreground">
                            {sub.hint}
                          </span>
                        </span>
                      </span>
                      <ChevronRight
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </dialog>
        )}

        <nav
          aria-label="Điều hướng nhanh"
          data-ocid="nav.bottom_bar"
          className="border-t washi-control-bar pb-safe shadow-subtle desktop-blur-safe"
        >
          <ul className="mx-auto grid max-w-lg grid-cols-5">
            {MOBILE_TABS.map((item) => {
              const Icon = item.icon;
              if (item.kind === "link") {
                return (
                  <li key={item.id} className="min-w-0">
                    <Link
                      to={item.to}
                      data-ocid={`nav.tab.${item.id}.link`}
                      activeOptions={{ exact: item.exact }}
                      onClick={() => setOpenMenu(null)}
                      onMouseEnter={() => handlePrefetchNav(item.to)}
                      onFocus={() => handlePrefetchNav(item.to)}
                      className={mobileTabBase}
                      inactiveProps={{
                        className: "text-muted-foreground",
                      }}
                      activeProps={{
                        className: "font-semibold text-primary",
                        "aria-current": "page",
                      }}
                    >
                      <Icon className="size-5 shrink-0" aria-hidden="true" />
                      <span className="max-w-full truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              }

              const isOpen = openMenu === item.id;
              const isActive = isMobileMenuActive(item.id, currentPath);
              return (
                <li key={item.id} className="min-w-0">
                  <button
                    ref={(el) => {
                      menuTriggerRefs.current[item.id] = el;
                    }}
                    type="button"
                    data-ocid={`nav.tab.${item.id}.button`}
                    aria-expanded={isOpen}
                    aria-haspopup="dialog"
                    aria-controls={`mobile-nav-popover-${item.id}`}
                    data-active={isActive ? "true" : undefined}
                    onClick={() =>
                      setOpenMenu((prev) => (prev === item.id ? null : item.id))
                    }
                    className={`${mobileTabBase} ${
                      isOpen || isActive
                        ? "font-semibold text-primary"
                        : "text-muted-foreground"
                    }`}
                  >
                    <Icon className="size-5 shrink-0" aria-hidden="true" />
                    <span className="max-w-full truncate">{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
      <GlobalSearchDialog />
    </div>
  );
}
