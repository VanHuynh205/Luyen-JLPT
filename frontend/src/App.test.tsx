import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("virtual:pwa-register/react", () => ({
  useRegisterSW: () => ({
    needRefresh: [false, () => {}],
    offlineReady: [false, () => {}],
    updateServiceWorker: () => Promise.resolve(),
  }),
}));

import {
  type RoutePrefetchKey,
  pageLoaders,
  prefetchRouteChunk,
  resetPrefetchedRouteChunks,
  resolveRoutePrefetchKey,
} from "./App";

const dummyModule = { default: () => null };

function spyAllPageLoaders() {
  const spies = {} as Record<RoutePrefetchKey, ReturnType<typeof vi.spyOn>>;
  for (const key of Object.keys(pageLoaders) as RoutePrefetchKey[]) {
    spies[key] = vi.spyOn(pageLoaders, key).mockResolvedValue(dummyModule);
  }
  return spies;
}

describe("resolveRoutePrefetchKey", () => {
  it("resolves exact static routes first, normalizing trailing slash, query, and hash", () => {
    const cases: Array<[string, RoutePrefetchKey]> = [
      ["/", "/"],
      ["/tu-vung", "/tu-vung"],
      ["/tu-vung?lesson=26", "/tu-vung"],
      ["/tu-vung/", "/tu-vung"],
      ["/kanji", "/kanji"],
      ["/kanji/tra-cuu", "/kanji/tra-cuu"],
      ["/ngu-phap", "/ngu-phap"],
      ["/ngu-phap/so-sanh", "/ngu-phap/so-sanh"],
      ["/ngu-phap/cach-chia", "/ngu-phap/cach-chia"],
      ["/ngu-phap/kinh-ngu", "/ngu-phap/kinh-ngu"],
      ["/ngu-phap/tu-dong-tha-dong", "/ngu-phap/tu-dong-tha-dong"],
      ["/doc-hieu", "/doc-hieu"],
      ["/tu-doc", "/tu-doc"],
      ["/luyen-de", "/luyen-de"],
      ["/so-tay", "/so-tay"],
      ["/tien-do", "/tien-do"],
      ["/tai-khoan", "/tai-khoan"],
      ["/gioi-thieu", "/gioi-thieu"],
      ["/tra-nhanh?q=%E6%97%A5#top", "/tra-nhanh"],
    ];

    for (const [input, expected] of cases) {
      expect(resolveRoutePrefetchKey(input)).toBe(expected);
    }
  });

  it("resolves parameterized detail routes to their detail chunk keys", () => {
    expect(resolveRoutePrefetchKey("/luyen-de/n4-2024-12")).toBe(
      "/luyen-de/$examId",
    );
    expect(resolveRoutePrefetchKey("/luyen-de/n4-2024-12/?mode=timed#q1")).toBe(
      "/luyen-de/$examId",
    );
    expect(resolveRoutePrefetchKey("/doc-hieu/passage-01")).toBe(
      "/doc-hieu/$passageId",
    );
    expect(resolveRoutePrefetchKey("/ngu-phap/so-sanh/te-iru-vs-te-aru")).toBe(
      "/ngu-phap/so-sanh/$comparisonId",
    );
    expect(resolveRoutePrefetchKey("/ngu-phap/n4-g01")).toBe(
      "/ngu-phap/$patternId",
    );
  });

  it("returns null for empty, unknown, or over-nested routes", () => {
    expect(resolveRoutePrefetchKey("")).toBeNull();
    expect(resolveRoutePrefetchKey("   ")).toBeNull();
    expect(resolveRoutePrefetchKey("/khong-ton-tai")).toBeNull();
    expect(
      resolveRoutePrefetchKey("/unknown/nested/path?foo=1#bar"),
    ).toBeNull();
    expect(resolveRoutePrefetchKey("/luyen-de/n4-2024-12/extra")).toBeNull();
    expect(resolveRoutePrefetchKey("/doc-hieu/p1/extra")).toBeNull();
    expect(resolveRoutePrefetchKey("/ngu-phap/so-sanh/cmp1/extra")).toBeNull();
    expect(resolveRoutePrefetchKey("/tu-vung/extra")).toBeNull();
    expect(resolveRoutePrefetchKey("/kanji/unknown")).toBeNull();
  });
});

describe("prefetchRouteChunk", () => {
  beforeEach(() => {
    resetPrefetchedRouteChunks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPrefetchedRouteChunks();
  });

  it("loads ExamRunnerPage (not ExamListPage) for /luyen-de/n4-2024-12 and deduplicates repeats", () => {
    const spies = spyAllPageLoaders();

    prefetchRouteChunk("/luyen-de/n4-2024-12");
    prefetchRouteChunk("/luyen-de/n4-2024-12?mode=practice");
    prefetchRouteChunk("/luyen-de/n4-2025-07");

    expect(spies["/luyen-de/$examId"]).toHaveBeenCalledTimes(1);
    expect(spies["/luyen-de"]).not.toHaveBeenCalled();

    prefetchRouteChunk("/luyen-de");
    prefetchRouteChunk("/luyen-de/");

    expect(spies["/luyen-de"]).toHaveBeenCalledTimes(1);
    expect(spies["/luyen-de/$examId"]).toHaveBeenCalledTimes(1);
  });

  it("loads the exact detail or static loader for reading and grammar routes", () => {
    const spies = spyAllPageLoaders();

    prefetchRouteChunk("/doc-hieu/passage-01");
    expect(spies["/doc-hieu/$passageId"]).toHaveBeenCalledTimes(1);
    expect(spies["/doc-hieu"]).not.toHaveBeenCalled();

    prefetchRouteChunk("/ngu-phap/so-sanh");
    expect(spies["/ngu-phap/so-sanh"]).toHaveBeenCalledTimes(1);
    expect(spies["/ngu-phap/$patternId"]).not.toHaveBeenCalled();
    expect(spies["/ngu-phap/so-sanh/$comparisonId"]).not.toHaveBeenCalled();

    prefetchRouteChunk("/ngu-phap/so-sanh/te-iru-vs-te-aru");
    expect(spies["/ngu-phap/so-sanh/$comparisonId"]).toHaveBeenCalledTimes(1);
    expect(spies["/ngu-phap/$patternId"]).not.toHaveBeenCalled();

    prefetchRouteChunk("/ngu-phap/n4-g01");
    expect(spies["/ngu-phap/$patternId"]).toHaveBeenCalledTimes(1);
    expect(spies["/ngu-phap"]).not.toHaveBeenCalled();
  });

  it("ignores unknown or empty routes without calling any loader", () => {
    const spies = spyAllPageLoaders();

    prefetchRouteChunk("");
    prefetchRouteChunk("   ");
    prefetchRouteChunk("/khong-ton-tai");
    prefetchRouteChunk("/unknown/nested/path?foo=1#bar");
    prefetchRouteChunk("/luyen-de/n4-2024-12/extra");

    for (const spy of Object.values(spies)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("retries prefetch if a previous chunk import failed", async () => {
    const spies = spyAllPageLoaders();
    spies["/tu-vung"]
      .mockRejectedValueOnce(new Error("chunk load failed"))
      .mockResolvedValueOnce(dummyModule);

    prefetchRouteChunk("/tu-vung");
    await Promise.resolve();
    await Promise.resolve();

    prefetchRouteChunk("/tu-vung");
    expect(spies["/tu-vung"]).toHaveBeenCalledTimes(2);
  });
});
