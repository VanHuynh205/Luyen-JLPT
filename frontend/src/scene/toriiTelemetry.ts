import type { CorridorTravelPhase, QualityTier } from "./corridorTypes";

export const TELEMETRY_RING_CAPACITY = 120;
const SHELL_GAPS = [57, 23, 10, 4, 1] as const;

export interface ToriiTelemetrySnapshot {
  readonly activeTier: QualityTier;
  readonly gateIndex: number;
  readonly targetGateIndex: number;
  readonly passingGateIndex: number;
  readonly travelPhase: CorridorTravelPhase;
  readonly journeyId: number;
  readonly crossedGates: readonly number[];
  readonly cameraZ: number;
  readonly atmosphereBlend: number;
  readonly petalsPaused: boolean;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly lastFrameMs: number;
  readonly avgFps: number;
  readonly p95FrameMs: number;
  readonly maxFrameMs: number;
  readonly clickToFirstFrameMs: number;
  readonly webglBootMs: number;
  readonly firstAssetReadyMs: number;
  readonly renderedFramesWhenIdle: number;
}

declare global {
  interface Window {
    __toriiTelemetry?: ToriiTelemetrySnapshot;
  }
}

export interface RecordFrameInput {
  deltaSec: number;
  active: boolean;
  activeTier: QualityTier;
  gateIndex: number;
  passingGateIndex?: number;
  travelPhase?: CorridorTravelPhase;
  journeyId?: number;
  crossedGates?: readonly number[];
  cameraZ: number;
  atmosphereBlend: number;
  petalsPaused: boolean;
  drawCalls: number;
  triangles: number;
}

interface MutableTelemetrySnapshot {
  activeTier: QualityTier;
  gateIndex: number;
  targetGateIndex: number;
  passingGateIndex: number;
  travelPhase: CorridorTravelPhase;
  journeyId: number;
  crossedGates: readonly number[];
  cameraZ: number;
  atmosphereBlend: number;
  petalsPaused: boolean;
  drawCalls: number;
  triangles: number;
  lastFrameMs: number;
  avgFps: number;
  p95FrameMs: number;
  maxFrameMs: number;
  clickToFirstFrameMs: number;
  webglBootMs: number;
  firstAssetReadyMs: number;
  renderedFramesWhenIdle: number;
}

function sortPrefixAscending(buf: Float64Array, n: number): void {
  for (let g = 0; g < SHELL_GAPS.length; g += 1) {
    const gap = SHELL_GAPS[g];
    if (gap >= n) continue;
    for (let i = gap; i < n; i += 1) {
      const value = buf[i];
      let j = i;
      while (j >= gap && buf[j - gap] > value) {
        buf[j] = buf[j - gap];
        j -= gap;
      }
      buf[j] = value;
    }
  }
}

function writeFrameStats(
  samples: Float64Array,
  count: number,
  scratch: Float64Array,
  out: { avgFps: number; p95FrameMs: number; maxFrameMs?: number },
): void {
  const n = Math.min(Math.floor(count), samples.length);
  if (n <= 0) {
    out.avgFps = 0;
    out.p95FrameMs = 0;
    if ("maxFrameMs" in out) out.maxFrameMs = 0;
    return;
  }

  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const v = samples[i];
    sum += v;
    scratch[i] = v;
  }

  sortPrefixAscending(scratch, n);

  const avgMs = sum / n;
  const p95Index = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
  out.avgFps = avgMs > 0 ? 1000 / avgMs : 0;
  out.p95FrameMs = scratch[p95Index];
  if ("maxFrameMs" in out) {
    out.maxFrameMs = scratch[n - 1];
  }
}

export function computeFrameStats(
  samples: Float64Array,
  count: number,
  scratch?: Float64Array,
): { avgFps: number; p95FrameMs: number } {
  const n = Math.min(Math.floor(count), samples.length);
  const out = { avgFps: 0, p95FrameMs: 0 };
  if (n <= 0) return out;
  const buf = scratch && scratch.length >= n ? scratch : new Float64Array(n);
  writeFrameStats(samples, n, buf, out);
  return out;
}

export function publishToriiTelemetry(snapshot: ToriiTelemetrySnapshot): void {
  if (typeof window === "undefined") return;
  window.__toriiTelemetry = snapshot;
}

export function clearToriiTelemetry(): void {
  if (typeof window === "undefined") return;
  window.__toriiTelemetry = undefined;
}

export class ToriiTelemetryRecorder {
  private readonly samples = new Float64Array(TELEMETRY_RING_CAPACITY);
  private readonly scratch = new Float64Array(TELEMETRY_RING_CAPACITY);
  private writeIndex = 0;
  private sampleCount = 0;
  private wasActive = false;
  private readonly snapshot: MutableTelemetrySnapshot = {
    activeTier: "static2d",
    gateIndex: 0,
    targetGateIndex: 0,
    passingGateIndex: 0,
    travelPhase: "idle",
    journeyId: 0,
    crossedGates: [],
    cameraZ: 0,
    atmosphereBlend: 0,
    petalsPaused: true,
    drawCalls: 0,
    triangles: 0,
    lastFrameMs: 0,
    avgFps: 0,
    p95FrameMs: 0,
    maxFrameMs: 0,
    clickToFirstFrameMs: 0,
    webglBootMs: 0,
    firstAssetReadyMs: 0,
    renderedFramesWhenIdle: 0,
  };

  recordFrame(input: RecordFrameInput): ToriiTelemetrySnapshot {
    if (!input.active) {
      if (this.wasActive) {
        this.snapshot.renderedFramesWhenIdle = 0;
        this.wasActive = false;
      } else {
        this.snapshot.renderedFramesWhenIdle += 1;
      }
    } else if (!this.wasActive) {
      // First frame waking from idle (or initial mount): delta spans the sleep gap,
      // so transition to active without recording it into FPS/p95 stats.
      this.wasActive = true;
    } else if (Number.isFinite(input.deltaSec) && input.deltaSec > 0) {
      const frameMs = input.deltaSec * 1000;
      this.samples[this.writeIndex] = frameMs;
      this.writeIndex = (this.writeIndex + 1) % TELEMETRY_RING_CAPACITY;
      if (this.sampleCount < TELEMETRY_RING_CAPACITY) {
        this.sampleCount += 1;
      }
      this.snapshot.lastFrameMs = frameMs;
      writeFrameStats(
        this.samples,
        this.sampleCount,
        this.scratch,
        this.snapshot,
      );
    }

    this.snapshot.activeTier = input.activeTier;
    this.snapshot.gateIndex = input.gateIndex;
    this.snapshot.targetGateIndex = input.gateIndex;
    this.snapshot.passingGateIndex = input.passingGateIndex ?? input.gateIndex;
    this.snapshot.travelPhase = input.travelPhase ?? "idle";
    this.snapshot.journeyId = input.journeyId ?? this.snapshot.journeyId;
    if (input.crossedGates !== undefined) {
      this.snapshot.crossedGates = input.crossedGates;
    }
    this.snapshot.cameraZ = input.cameraZ;
    this.snapshot.atmosphereBlend = input.atmosphereBlend;
    this.snapshot.petalsPaused = input.petalsPaused;
    this.snapshot.drawCalls = input.drawCalls;
    this.snapshot.triangles = input.triangles;

    publishToriiTelemetry(this.snapshot);
    return this.snapshot;
  }

  recordClickToFirstFrame(latencyMs: number): void {
    if (!Number.isFinite(latencyMs) || latencyMs < 0) return;
    this.snapshot.clickToFirstFrameMs = latencyMs;
    publishToriiTelemetry(this.snapshot);
  }

  recordBootTiming(metrics: {
    webglBootMs?: number;
    firstAssetReadyMs?: number;
  }): void {
    if (
      metrics.webglBootMs !== undefined &&
      Number.isFinite(metrics.webglBootMs) &&
      metrics.webglBootMs >= 0
    ) {
      this.snapshot.webglBootMs = metrics.webglBootMs;
    }
    if (
      metrics.firstAssetReadyMs !== undefined &&
      Number.isFinite(metrics.firstAssetReadyMs) &&
      metrics.firstAssetReadyMs >= 0
    ) {
      this.snapshot.firstAssetReadyMs = metrics.firstAssetReadyMs;
    }
    publishToriiTelemetry(this.snapshot);
  }

  updateRenderStats(drawCalls: number, triangles: number): void {
    this.snapshot.drawCalls = drawCalls;
    this.snapshot.triangles = triangles;
    publishToriiTelemetry(this.snapshot);
  }

  markInactive(): void {
    this.wasActive = false;
  }

  resetIdleFrameCounter(): void {
    this.snapshot.renderedFramesWhenIdle = 0;
    publishToriiTelemetry(this.snapshot);
  }

  getSnapshot(): ToriiTelemetrySnapshot {
    return this.snapshot;
  }

  reset(): void {
    this.samples.fill(0);
    this.scratch.fill(0);
    this.writeIndex = 0;
    this.sampleCount = 0;
    this.wasActive = false;
    this.snapshot.activeTier = "static2d";
    this.snapshot.gateIndex = 0;
    this.snapshot.targetGateIndex = 0;
    this.snapshot.passingGateIndex = 0;
    this.snapshot.travelPhase = "idle";
    this.snapshot.journeyId = 0;
    this.snapshot.crossedGates = [];
    this.snapshot.cameraZ = 0;
    this.snapshot.atmosphereBlend = 0;
    this.snapshot.petalsPaused = true;
    this.snapshot.drawCalls = 0;
    this.snapshot.triangles = 0;
    this.snapshot.lastFrameMs = 0;
    this.snapshot.avgFps = 0;
    this.snapshot.p95FrameMs = 0;
    this.snapshot.maxFrameMs = 0;
    this.snapshot.clickToFirstFrameMs = 0;
    this.snapshot.webglBootMs = 0;
    this.snapshot.firstAssetReadyMs = 0;
    this.snapshot.renderedFramesWhenIdle = 0;
    clearToriiTelemetry();
  }
}

export function computeWindowFpsFromFrames(
  frames: readonly number[] | undefined,
  fallbackFps: number,
): number {
  if (frames && frames.length >= 2) {
    const spanMs = frames[frames.length - 1] - frames[0];
    if (Number.isFinite(spanMs) && spanMs > 0) {
      return ((frames.length - 1) * 1000) / spanMs;
    }
  }
  return fallbackFps;
}

/**
 * When a severely stalled GPU takes > 500ms to render a single frame, a nominal
 * 250ms PerformanceMonitor window spans multiple 250ms intervals. Weight severe
 * stalls (< 10 FPS) by up to 2 elapsed 250ms intervals so stalled devices step
 * down within ~60s instead of hanging for minutes, without prematurely dropping
 * normal walkthroughs or affecting >= 10 FPS streams.
 */
export function computePerfWindowSlots(
  frames: readonly number[] | undefined,
  windowFps: number,
  windowMs = 250,
): number {
  if (
    !frames ||
    frames.length < 2 ||
    !Number.isFinite(windowFps) ||
    windowFps <= 0 ||
    windowFps >= 10
  ) {
    return 1;
  }
  const spanMs = frames[frames.length - 1] - frames[0];
  if (!Number.isFinite(spanMs) || spanMs < windowMs * 2) {
    return 1;
  }
  return Math.max(1, Math.min(2, Math.floor(spanMs / windowMs)));
}

export class ActivePerfWindowTracker {
  private readonly samples: Float64Array;
  private readonly iterations: number;
  private readonly lowerBoundFps: number;
  private readonly threshold: number;
  private count = 0;

  constructor(iterations = 10, lowerBoundFps = 26, threshold = 0.75) {
    this.iterations = Math.max(1, Math.floor(iterations));
    this.lowerBoundFps = lowerBoundFps;
    this.threshold = threshold;
    this.samples = new Float64Array(this.iterations);
  }

  recordWindow(fps: number, lowerBoundFps = this.lowerBoundFps): boolean {
    if (!Number.isFinite(fps) || fps <= 0) {
      return false;
    }
    this.samples[this.count] = fps < lowerBoundFps ? 1 : 0;
    this.count += 1;
    if (this.count < this.iterations) {
      return false;
    }
    let slowCount = 0;
    for (let i = 0; i < this.iterations; i += 1) {
      slowCount += this.samples[i];
    }
    this.count = 0;
    return slowCount > this.iterations * this.threshold;
  }

  reset(): void {
    this.count = 0;
  }
}

const WALK_FPS_WITH_EFFECTS = 45;
const WALK_FPS = 26;
// Decorative frames are capped near 30 fps, so only a stall counts there.
const REST_FPS = 15;
// Browsers round timestamps, which shows a steady 45 fps as 44.99 or less.
const TIMER_SLACK_FPS = 0.5;

/**
 * Judges walks and rests apart. Most trips between gates take about a second,
 * so rests would otherwise outvote every slow walk.
 */
export class ScenePerfMonitor {
  private readonly walks = new ActivePerfWindowTracker();
  private readonly rests = new ActivePerfWindowTracker();
  private sleptAt = Number.NaN;
  private movingSince = Number.POSITIVE_INFINITY;

  /** Call each frame. The view also moves without a walk, as the page scrolls. */
  setMoving(moving: boolean, now = performance.now()): void {
    this.movingSince = moving
      ? Math.min(this.movingSince, now)
      : Number.POSITIVE_INFINITY;
  }

  /** The frame meter keeps its open window through a nap. Drop that window. */
  sleep(now = performance.now()): void {
    this.sleptAt = now;
  }

  reset(): void {
    this.walks.reset();
    this.rests.reset();
  }

  /** Returns true when the scene should step down one quality level. */
  record(
    window: { fps: number; frames?: number[] },
    walking: boolean,
    effects: boolean,
  ): boolean {
    const { frames } = window;
    if (
      frames?.length &&
      frames[0] <= this.sleptAt &&
      frames[frames.length - 1] > this.sleptAt
    )
      return false;
    const fps = computeWindowFpsFromFrames(window.frames, window.fps);
    const slots = computePerfWindowSlots(window.frames, fps, 250);
    // A drift can be shorter than a window, whose other frames are capped.
    const moving = walking || (frames?.length && frames[0] >= this.movingSince);
    const tracker = moving ? this.walks : this.rests;
    // A walk below 45 fps sheds effects, but 3D is only given up below 26.
    const floor = !moving
      ? REST_FPS
      : effects
        ? WALK_FPS_WITH_EFFECTS
        : WALK_FPS;
    for (let i = 0; i < slots; i += 1) {
      if (tracker.recordWindow(fps + TIMER_SLACK_FPS, floor)) {
        this.reset();
        return true;
      }
    }
    return false;
  }
}
