import { Vector4 } from "three";

export const MAX_PETAL_RECTS = 16;
export type UiRect = [number, number, number, number];
const blocks = [
  "header",
  "nav",
  "footer",
  "aside",
  "[role=dialog]",
  "[role=menu]",
  "[role=listbox]",
  "[data-spring-panel]",
  "[data-corridor-ui-card]",
  "[data-torii-study-focus]",
  "[data-ocid='flashcard.card']",
  "[data-ocid='kanji_quiz.question.panel']",
  "[data-ocid='reading_detail.passage.panel']",
  "[data-ocid='local_reader.reading_panel']",
  ".washi-header-panel",
  ".washi-control-bar",
  ".washi-surface",
  ".washi-paper-solid",
  ".washi-subtle-panel",
  ".washi-floating-badge",
  ".washi-floating-pill",
  ".washi-input-surface",
  "main .bg-card",
  "main .shadow-card",
  "main [class*='rounded'][class*='border']",
  "main article",
  "main button",
  "main input",
  "main select",
  "main textarea",
  "main a",
  "main ruby",
  "main label",
  "main h1",
  "main h2",
  "main h3",
  "main p",
  "[role=button]",
  "[role=tablist]",
].join(",");

function union(a: UiRect, b: UiRect): UiRect {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}
const area = ([x, y, r, b]: UiRect) => (r - x) * (b - y);

// Never drop a reading region on dense pages. Merge the pair that adds the
// least empty area, preferring stacked cards over a box across the whole sky.
export function compactRects(input: UiRect[]) {
  const rects: UiRect[] = [];
  for (const next of input) {
    if (
      rects.some(
        (r) =>
          r[0] <= next[0] &&
          r[1] <= next[1] &&
          r[2] >= next[2] &&
          r[3] >= next[3],
      )
    )
      continue;
    rects.push(next);
    if (rects.length <= MAX_PETAL_RECTS) continue;
    let best = Number.POSITIVE_INFINITY;
    let a = 0;
    let b = 1;
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const cost =
          area(union(rects[i], rects[j])) - area(rects[i]) - area(rects[j]);
        if (cost < best) {
          best = cost;
          a = i;
          b = j;
        }
      }
    rects[a] = union(rects[a], rects[b]);
    rects.splice(b, 1);
  }
  return rects;
}

export function uiDistance(x: number, y: number, rects: readonly UiRect[]) {
  let d = Number.POSITIVE_INFINITY;
  for (const r of rects)
    d = Math.min(d, Math.max(r[0] - x, r[1] - y, x - r[2], y - r[3]));
  return d;
}

export function createPetalMask() {
  return {
    rects: [] as UiRect[],
    gpu: Array.from({ length: MAX_PETAL_RECTS }, () => new Vector4()),
    flush: undefined as (() => void) | undefined,
    width: 1,
    height: 1,
  };
}

export function observePetalMask(
  canvas: HTMLCanvasElement,
  mask: ReturnType<typeof createPetalMask>,
) {
  const observed = new Set<Element>();
  // Coalesce measurements into the next existing R3F frame. A separate RAF
  // can run after the draw and expose the previous layout during a fast scroll.
  const schedule = () => {
    mask.flush = measure;
  };
  const resize = new ResizeObserver(schedule);
  function measure() {
    mask.flush = undefined;
    const view = canvas.getBoundingClientRect();
    mask.width = Math.max(view.width, 1);
    mask.height = Math.max(view.height, 1);
    const raw: UiRect[] = [];
    const next = new Set<Element>([canvas]);
    for (const el of document.querySelectorAll(blocks)) {
      if (el.closest(".torii-stage-root") || el.parentElement?.closest(blocks))
        continue;
      next.add(el);
      const r = el.getBoundingClientRect();
      if (
        !r.width ||
        !r.height ||
        r.bottom < view.top ||
        r.top > view.bottom ||
        r.right < view.left ||
        r.left > view.right
      )
        continue;
      raw.push([
        r.left - view.left,
        r.top - view.top,
        r.right - view.left,
        r.bottom - view.top,
      ]);
    }
    for (const el of observed)
      if (!next.has(el)) {
        resize.unobserve(el);
        observed.delete(el);
      }
    for (const el of next)
      if (!observed.has(el)) {
        resize.observe(el);
        observed.add(el);
      }
    mask.rects = compactRects(raw);
    mask.rects.forEach((rect, i) => mask.gpu[i].fromArray(rect));
  }
  const mutation = new MutationObserver((records) => {
    if (
      records.some(
        (r) =>
          !(
            r.target instanceof Element && r.target.closest(".torii-stage-root")
          ),
      )
    )
      schedule();
  });
  mutation.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "class",
      "style",
      "open",
      "hidden",
      "data-state",
      "data-corridor-travel",
    ],
  });
  window.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule);
  document.addEventListener("transitionend", schedule, true);
  document.addEventListener("animationend", schedule, true);
  schedule();
  return () => {
    mutation.disconnect();
    resize.disconnect();
    window.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("transitionend", schedule, true);
    document.removeEventListener("animationend", schedule, true);
    mask.flush = undefined;
  };
}
