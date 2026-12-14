import { miniPack } from "@/core/content/__fixtures__/mini-pack";
import type { ContentPack, Level } from "@/core/content/types";
import { setExamTimedLock } from "@/hooks/useExamTimedLock";
import { TORII_GATES } from "@/scene/corridorMap";
import {
  resetCorridorRouteStoreForTests,
  setCorridorPathname,
} from "@/scene/corridorRouteStore";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Layout, MOBILE_TABS } from "./Layout";

const state = vi.hoisted(() => ({
  level: "n4" as Level,
  route: "/",
  status: "loading" as "loading" | "ready" | "error",
  pack: null as ContentPack | null,
  isRefreshing: false,
  hasExamsByLevel: { n4: true } as Partial<Record<Level, boolean>>,
  online: true,
  signedIn: false,
  authReady: true,
  progress: { synced: false, queued: 0 as number | null, rejected: 0 },
  preference: { synced: false, pending: false },
  prefetchExamIndex: vi.fn(async () => undefined),
  capturedLinks: [] as Array<{
    to: string;
    onMouseEnter?: () => void;
    onFocus?: () => void;
    activeProps?: Record<string, unknown>;
    inactiveProps?: Record<string, unknown>;
    dataOcid?: string;
  }>,
}));

vi.mock("@/adapters/auth/session", () => ({
  useAuth: () => ({
    session: state.signedIn ? { user: { id: "owner" } } : null,
    authReady: state.authReady,
  }),
}));
vi.mock("@/adapters/auth/AccountProgress", () => ({
  useAccountProgress: () => ({
    ...state.progress,
    enabled: state.signedIn,
    online: state.online,
  }),
}));
vi.mock("@/hooks/useContent", () => ({
  useContent: () => ({
    level: state.level,
    pack: state.pack,
    status: state.status,
    isRefreshing: state.isRefreshing,
    hasExamsByLevel: state.hasExamsByLevel,
    preferenceSync: state.preference,
  }),
}));
vi.mock("@/hooks/useExams", () => ({
  prefetchExamIndex: state.prefetchExamIndex,
}));
vi.mock("./LevelSwitcher", () => ({ LevelSwitcher: () => null }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    onMouseEnter,
    onFocus,
    activeProps,
    inactiveProps,
    "data-ocid": dataOcid,
    children,
  }: {
    to: string;
    onMouseEnter?: () => void;
    onFocus?: () => void;
    activeProps?: Record<string, unknown>;
    inactiveProps?: Record<string, unknown>;
    "data-ocid"?: string;
    children: React.ReactNode;
  }) => {
    state.capturedLinks.push({
      to,
      onMouseEnter,
      onFocus,
      activeProps,
      inactiveProps,
      dataOcid,
    });
    return <span data-ocid={dataOcid}>{children}</span>;
  },
  Outlet: () => <span>Route content</span>,
  useMatch: ({ from }: { from: string }) =>
    state.route === from ? {} : undefined,
}));

beforeEach(() => {
  state.level = "n4";
  state.route = "/";
  state.status = "loading";
  state.pack = null;
  state.isRefreshing = false;
  state.hasExamsByLevel = { n4: true };
  state.online = true;
  state.signedIn = false;
  state.authReady = true;
  state.progress = { synced: false, queued: 0, rejected: 0 };
  state.preference = { synced: false, pending: false };
  state.prefetchExamIndex.mockReset().mockResolvedValue(undefined);
  state.capturedLinks = [];
  resetCorridorRouteStoreForTests("/");
});

afterEach(() => {
  setExamTimedLock(false);
});

it.each(["loading", "error"] as const)(
  "renders account content while the pack is %s",
  (status) => {
    state.route = "/tai-khoan";
    state.status = status;
    const html = renderToStaticMarkup(<Layout />);
    expect(html).toContain("Route content");
    expect(html).not.toContain("Không tải được nội dung");
    expect(html).not.toContain("Đang tải nội dung");
  },
);

it("keeps content routes gated and offers guests a non-blocking invite", () => {
  state.status = "error";
  const html = renderToStaticMarkup(<Layout />);
  expect(html).not.toContain("Route content");
  expect(html).toContain("Không tải được nội dung");
  expect(html).toContain("Tiến độ của bạn chỉ lưu trên máy này");
  state.signedIn = true;
  expect(renderToStaticMarkup(<Layout />)).not.toContain(
    "Tiến độ của bạn chỉ lưu trên máy này",
  );
});

it("only reports fully synced after both initial reads, with no pending operations", () => {
  state.signedIn = true;
  expect(renderToStaticMarkup(<Layout />)).toContain("Chưa đồng bộ");
  state.progress = { synced: true, queued: 2, rejected: 0 };
  state.preference.pending = true;
  expect(renderToStaticMarkup(<Layout />)).toContain("Chờ đồng bộ 3");
  state.progress.queued = 0;
  state.preference.pending = false;
  expect(renderToStaticMarkup(<Layout />)).not.toContain("Đã đồng bộ");
  state.preference.synced = true;
  expect(renderToStaticMarkup(<Layout />)).toContain("Đã đồng bộ");
});

it("reports offline ahead of synced, and still shows the queued count", () => {
  state.signedIn = true;
  state.online = false;
  state.progress = { synced: true, queued: 2, rejected: 0 };
  state.preference = { synced: true, pending: false };
  const html = renderToStaticMarkup(<Layout />);
  expect(html).toContain("Ngoại tuyến · Chờ đồng bộ 2");
  expect(html).not.toContain("Đã đồng bộ");
});

it("does not call an unknown outbox size synced", () => {
  state.signedIn = true;
  state.progress = { synced: true, queued: null, rejected: 0 };
  state.preference.synced = true;
  expect(renderToStaticMarkup(<Layout />)).toContain("Chưa đồng bộ");
});

it("shows rejected status instead of synced when quarantined items exist", () => {
  state.signedIn = true;
  state.online = true;
  state.progress = { synced: false, queued: 0, rejected: 2 };
  state.preference = { synced: true, pending: false };
  const html = renderToStaticMarkup(<Layout />);
  expect(html).toContain("Có 2 mục bị từ chối");
  expect(html).not.toContain("Đã đồng bộ");
});

it("includes Luyện đề in desktop/sheet nav while keeping 5 FR-39 mobile bottom tabs", () => {
  const html = renderToStaticMarkup(<Layout />);
  expect(html).toContain("Luyện đề");
  const bottomBar = html.split('data-ocid="nav.bottom_bar"')[1] ?? "";
  expect(bottomBar).toContain("grid-cols-5");
  expect(bottomBar).toContain("Trang chủ");
  expect(bottomBar).toContain("Ôn tập");
  expect(bottomBar).toContain("Luyện đề");
  expect(bottomBar).toContain("Tra cứu");
  expect(bottomBar).toContain("Tiến độ");
});

it("disables the header global search button while a timed exam section is locked", () => {
  setExamTimedLock(false);
  const unlockedHtml = renderToStaticMarkup(<Layout />);
  const unlockedBtn = unlockedHtml.match(
    /<button[^>]*data-ocid="nav\.search\.button"[^>]*>/,
  )?.[0];
  expect(unlockedBtn).toBeTruthy();
  expect(unlockedBtn).not.toMatch(/\sdisabled(?:=""|[\s>])/);
  expect(unlockedBtn).not.toContain('aria-disabled="true"');

  setExamTimedLock(true);
  const lockedHtml = renderToStaticMarkup(<Layout />);
  const lockedBtn = lockedHtml.match(
    /<button[^>]*data-ocid="nav\.search\.button"[^>]*>/,
  )?.[0];
  expect(lockedBtn).toBeTruthy();
  expect(lockedBtn).toMatch(/\sdisabled(?:=""|[\s>])/);
  expect(lockedBtn).toContain('aria-disabled="true"');
});

it("keeps desktop header navigation links and sync indicator single-line with whitespace-nowrap", () => {
  state.signedIn = true;
  const html = renderToStaticMarkup(<Layout />);
  const headerHtml = html.split("</header>")[0] ?? "";
  expect(headerHtml).toContain("whitespace-nowrap");
  expect(headerHtml).not.toContain("Tiến độ của tôi");
  const syncOutput = headerHtml.match(
    /<output[^>]*data-ocid="sync\.status"[^>]*>/,
  )?.[0];
  expect(syncOutput).toContain("whitespace-nowrap");
});

it("keeps Outlet mounted during isRefreshing when pack is present instead of showing full-screen skeleton", () => {
  state.status = "ready";
  state.pack = structuredClone(miniPack);
  state.isRefreshing = true;
  const html = renderToStaticMarkup(<Layout />);
  expect(html).toContain("Route content");
  expect(html).toContain('data-ocid="content.refreshing"');
  expect(html).not.toContain("Đang tải nội dung");
});

it("hides guest SignInPrompt while authReady is false", () => {
  state.authReady = false;
  state.signedIn = false;
  state.route = "/";
  const html = renderToStaticMarkup(<Layout />);
  expect(html).not.toContain("Tiến độ của bạn chỉ lưu trên máy này");
});

it("prefetches exam index on /luyen-de nav link hover and focus", () => {
  const queryClient = new QueryClient();
  const pack: ContentPack = structuredClone(miniPack);
  pack.manifest.profile = "personal-study";
  state.pack = pack;
  renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Layout />
    </QueryClientProvider>,
  );
  const examLink = state.capturedLinks.find((link) => link.to === "/luyen-de");
  expect(examLink).toBeTruthy();
  examLink?.onMouseEnter?.();
  examLink?.onFocus?.();
  expect(state.prefetchExamIndex).toHaveBeenCalledTimes(2);
  expect(state.prefetchExamIndex).toHaveBeenCalledWith(
    queryClient,
    "n4",
    true,
    "personal-study",
  );
});

it("uses desktop-blur-safe instead of raw backdrop-blur-sm on header and mobile bottom bar", () => {
  const html = renderToStaticMarkup(<Layout />);
  const headerTag = html.match(/<header[^>]*>/)?.[0] ?? "";
  const bottomBarTag =
    html.match(/<nav[^>]*data-ocid="nav\.bottom_bar"[^>]*>/)?.[0] ?? "";

  expect(headerTag).toContain("desktop-blur-safe");
  expect(headerTag).not.toContain("backdrop-blur-sm");
  expect(bottomBarTag).toContain("desktop-blur-safe");
  expect(bottomBarTag).not.toContain("backdrop-blur-sm");
});

it("renders main with transparent shell background instead of bg-paper", () => {
  const html = renderToStaticMarkup(<Layout />);
  const mainTag = html.match(/<main[^>]*>/)?.[0] ?? "";

  expect(mainTag).toContain("bg-transparent");
  expect(mainTag).not.toContain("bg-paper");
});

it("drives all 10 canonical gates in desktop nav with explicit inactiveProps and renders CorridorDestinationBadge", () => {
  setCorridorPathname("/kanji");
  const html = renderToStaticMarkup(<Layout routeKey="/kanji" />);

  for (const gate of TORII_GATES) {
    const desktopLink = state.capturedLinks.find(
      (link) => link.dataOcid === `nav.${gate.id}.link`,
    );
    expect(desktopLink).toBeTruthy();
    expect(desktopLink?.to).toBe(gate.path);
    expect(desktopLink?.activeProps).toBeTruthy();
    expect(desktopLink?.inactiveProps).toBeTruthy();
  }

  expect(html).toContain('data-ocid="corridor.destination_badge"');
  expect(html).toContain("Cổng 3");
  expect(html).toContain("漢");
  expect(html).toContain("Kanji");
  expect(html).toContain("Trước mặt: Cổng 3 · 漢");

  setCorridorPathname("/tai-khoan");
  const settingsHtml = renderToStaticMarkup(<Layout routeKey="/tai-khoan" />);
  expect(settingsHtml).toContain("Cổng 10");
  expect(settingsHtml).toContain("設");
  expect(settingsHtml).toContain("Cài đặt");
  expect(settingsHtml).toContain("Trước mặt: Cổng 10 · 設");
});

it("orders mobile bottom nav study (2->3->4) and exam (5->6->7) popovers in canonical corridor gate order", () => {
  const studyTab = MOBILE_TABS.find(
    (tab) => tab.kind === "menu" && tab.id === "study",
  );
  const examTab = MOBILE_TABS.find(
    (tab) => tab.kind === "menu" && tab.id === "exam",
  );
  expect(studyTab?.kind).toBe("menu");
  expect(examTab?.kind).toBe("menu");
  if (studyTab?.kind === "menu") {
    expect(studyTab.items.map((item) => item.to)).toEqual([
      "/tu-vung",
      "/kanji",
      "/ngu-phap",
    ]);
    expect(studyTab.items.map((item) => item.label)).toEqual([
      "Từ vựng",
      "Kanji",
      "Ngữ pháp",
    ]);
  }
  if (examTab?.kind === "menu") {
    expect(examTab.items.map((item) => item.to)).toEqual([
      "/doc-hieu",
      "/tu-doc",
      "/luyen-de",
    ]);
    expect(examTab.items.map((item) => item.label)).toEqual([
      "Đọc hiểu",
      "Tự đọc",
      "Luyện đề",
    ]);
    expect(examTab.items.map((item) => item.id)).toEqual([
      "reading",
      "reader",
      "mock",
    ]);
  }
});

it("keeps identical canonical 10-gate desktop nav and corridor rail order across N3 and N4", () => {
  const expectedOrder = TORII_GATES.map((g) => g.path);
  for (const lvl of ["n4", "n3"] as const) {
    state.level = lvl;
    state.capturedLinks = [];
    renderToStaticMarkup(<Layout routeKey="/" />);
    const desktopNavLinks = state.capturedLinks
      .filter(
        (link) =>
          link.dataOcid?.startsWith("nav.") &&
          link.dataOcid.endsWith(".link") &&
          !link.dataOcid.startsWith("nav.mobile.") &&
          !link.dataOcid.startsWith("nav.tab.") &&
          link.dataOcid !== "nav.logo.link",
      )
      .map((link) => link.to);
    const railLinks = state.capturedLinks
      .filter((link) => link.dataOcid?.startsWith("corridor.rail.gate."))
      .map((link) => link.to);
    expect(desktopNavLinks).toEqual(expectedOrder);
    expect(railLinks).toEqual(expectedOrder);
  }
});
