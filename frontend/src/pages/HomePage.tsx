import { ProgressPanel } from "@/components/home/ProgressPanel";
import { SectionCard } from "@/components/home/SectionCard";
import {
  computeSectionStats,
  getStudySections,
} from "@/components/home/sections";
import { HomeSmoothScroll } from "@/components/motion/HomeSmoothScroll";
import { PaperTiltCard } from "@/components/motion/PaperTiltCard";
import { Button } from "@/components/ui/button";
import { useContent, useReadyPack } from "@/hooks/useContent";
import { prefetchExamIndex } from "@/hooks/useExams";
import { useIsSignedIn, useMyProgress } from "@/hooks/useProgress";
import { useDueSrsCount } from "@/hooks/useSrs";
import { getCorridorGateById } from "@/scene/corridorMap";
import { QueryClientContext } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { useContext, useEffect, useMemo } from "react";

const HOME_GATE = getCorridorGateById("home");
const VOCAB_GATE = getCorridorGateById("vocabulary");

export default function HomePage() {
  const pack = useReadyPack();
  const { hasExamsByLevel } = useContent();
  const queryClient = useContext(QueryClientContext);
  const levelCode = pack.manifest.level;
  const packProfile = pack.manifest.profile;
  const hasExamsHint = hasExamsByLevel?.[levelCode];
  const level = levelCode.toUpperCase();
  const studySections = useMemo(() => getStudySections(pack), [pack]);
  const { isInitializing } = useIsSignedIn();
  const progress = useMyProgress();
  const { data: dueCount } = useDueSrsCount("vocab");

  useEffect(() => {
    if (!queryClient) return;
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      try {
        void prefetchExamIndex(
          queryClient,
          levelCode,
          hasExamsHint,
          packProfile,
        ).catch(() => {});
      } catch {
        // Ignore idle prefetch errors
      }
    };
    const idleWindow = globalThis.window as
      | (Window & {
          requestIdleCallback?: (
            cb: () => void,
            options?: { timeout: number },
          ) => number;
          cancelIdleCallback?: (id: number) => void;
        })
      | undefined;
    if (typeof idleWindow?.requestIdleCallback === "function") {
      const id = idleWindow.requestIdleCallback(run, { timeout: 1_500 });
      return () => {
        cancelled = true;
        idleWindow.cancelIdleCallback?.(id);
      };
    }
    const timer = globalThis.setTimeout(run, 300);
    return () => {
      cancelled = true;
      globalThis.clearTimeout(timer);
    };
  }, [queryClient, levelCode, hasExamsHint, packProfile]);

  const stats = useMemo(
    () => (progress.data ? computeSectionStats(progress.data, pack) : null),
    [progress.data, pack],
  );
  const showStats = !progress.isError ? stats : null;
  const isLoading =
    isInitializing ||
    ((progress.isPending || !progress.data) && !progress.isError);

  return (
    <HomeSmoothScroll>
      <div data-ocid="home.page">
        <section className="relative overflow-hidden bg-transparent">
          <img
            src="/assets/backgrounds/home-sakura-bough.webp"
            alt=""
            width={840}
            height={638}
            loading="lazy"
            decoding="async"
            className="pointer-events-none absolute right-0 top-0 hidden h-full w-auto max-w-none translate-x-1/4 select-none lg:block print:hidden dark:brightness-50"
          />
          <div className="relative mx-auto grid max-w-6xl gap-5 px-4 py-4 md:px-6 md:py-8 lg:grid-cols-[1.08fr_1fr] lg:items-center lg:gap-10 lg:py-10">
            <div className="flex min-h-[6.5rem] min-w-0 flex-col items-center justify-end gap-2 pb-2 lg:order-2 lg:min-h-[16rem]">
              <p
                data-ocid="home.gate1.identity"
                className="washi-floating-badge inline-flex max-w-full items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold shadow-subtle"
              >
                <span>Cổng {HOME_GATE.number}</span>
                <span aria-hidden="true" className="opacity-65">
                  ·
                </span>
                <span className="font-jp" lang="ja">
                  {HOME_GATE.hengaku}
                </span>
                <span aria-hidden="true" className="opacity-65">
                  ·
                </span>
                <span>{HOME_GATE.labelVi}</span>
              </p>
              <Link
                to={VOCAB_GATE.path}
                data-ocid="home.gate1.portal_button"
                className="washi-floating-pill inline-flex min-h-11 max-w-full items-center gap-2 rounded-full border px-4 py-2 text-center text-sm font-semibold shadow-subtle transition-smooth hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 break-words">
                  Đi đến {VOCAB_GATE.labelVi}
                </span>
                <ArrowUpRight
                  className="size-4 shrink-0 text-primary"
                  aria-hidden="true"
                />
              </Link>
            </div>

            <div className="washi-header-panel min-w-0 rounded-2xl border p-5 shadow-card md:p-8 lg:order-1">
              <h1 className="break-words text-4xl font-semibold leading-tight md:text-6xl">
                Chinh phục JLPT {level} mỗi ngày
              </h1>
              <p className="mt-5 max-w-xl text-base text-muted-foreground md:text-lg">
                Từ vựng, kanji, ngữ pháp và đọc hiểu trên một bàn học gọn gàng.
                Mỗi chữ Nhật đều có cách đọc{" "}
                <ruby className="font-jp text-foreground" lang="ja">
                  振<rt>ふ</rt>
                </ruby>
                <span className="font-jp text-foreground" lang="ja">
                  り
                </span>
                <ruby className="font-jp text-foreground" lang="ja">
                  仮名<rt>がな</rt>
                </ruby>
                , âm Hán Việt và nghĩa tiếng Việt.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Button
                  asChild
                  size="lg"
                  className="rounded-md transition-smooth"
                >
                  <Link to="/tu-vung" data-ocid="home.hero.primary_button">
                    Bắt đầu học
                    <ArrowUpRight className="size-4" aria-hidden="true" />
                  </Link>
                </Button>
                <Button
                  asChild
                  size="lg"
                  variant="outline"
                  className="rounded-md bg-card transition-smooth"
                >
                  <Link to="/kanji" data-ocid="home.hero.secondary_button">
                    Làm trắc nghiệm kanji
                  </Link>
                </Button>
              </div>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="home-sections-title"
          className="mx-auto max-w-6xl px-4 py-12 md:px-6 md:py-16"
        >
          <div className="grid gap-10 lg:grid-cols-[1.55fr_1fr] lg:items-start">
            <div className="min-w-0">
              <div className="washi-header-panel flex flex-wrap items-end justify-between gap-4 rounded-2xl border p-5 shadow-subtle">
                <div>
                  <h2 id="home-sections-title" className="text-2xl md:text-3xl">
                    Lộ trình học tập
                  </h2>
                  <p className="mt-2 text-muted-foreground">
                    Bốn phần bám sát cấu trúc đề thi JLPT {level}. Chọn một phần
                    để bắt đầu.
                  </p>
                </div>
              </div>
              <div
                data-ocid="home.section.list"
                className="mt-6 grid gap-5 sm:grid-cols-2"
              >
                {studySections.map((section, i) => (
                  <div key={section.key} className="h-full min-w-0">
                    <PaperTiltCard className="h-full">
                      <SectionCard
                        section={section}
                        level={level}
                        index={i + 1}
                        stat={showStats ? showStats[section.key] : null}
                      />
                    </PaperTiltCard>
                  </div>
                ))}
              </div>
              <div className="mt-6 flex flex-col gap-4 rounded-xl border bg-card p-5 shadow-card sm:flex-row sm:items-center sm:justify-between md:p-6">
                <div className="min-w-0">
                  <h3 className="text-xl font-semibold text-foreground">
                    Đề thi thử JLPT {level}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Làm đề mô phỏng 3 phần có bấm giờ chuẩn, tự động khóa đáp án
                    khi hết giờ và xem lời giải chi tiết.
                  </p>
                </div>
                <Button
                  asChild
                  className="min-h-11 shrink-0 rounded-md transition-smooth"
                >
                  <Link to="/luyen-de" data-ocid="home.exam.link">
                    Luyện đề JLPT {level}
                    <ArrowUpRight className="size-4" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </div>

            <div className="min-w-0 lg:sticky lg:top-32">
              <ProgressPanel
                level={level}
                sections={studySections}
                isLoading={isLoading}
                isError={progress.isError}
                isRefetching={progress.isFetching}
                stats={showStats}
                dueCount={dueCount}
                onRetry={() => void progress.refetch()}
              />
            </div>
          </div>
        </section>
      </div>
    </HomeSmoothScroll>
  );
}
