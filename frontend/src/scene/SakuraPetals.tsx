import { useFrame, useThree } from "@react-three/fiber";
import {
  type MutableRefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import * as THREE from "three";
import {
  MAX_PETAL_RECTS,
  createPetalMask,
  observePetalMask,
  uiDistance,
} from "./petalMask";
import {
  type PetalAudit,
  type SpringSettings,
  type SpringUniforms,
  springGust,
} from "./springWind";
import {
  createSakuraPetalTexture,
  disposeToriiTextures,
  mulberry32,
} from "./toriiTextures";

export const TORII_PETALS_PAUSE_EVENT = "torii:petals-pause";

export function setToriiPetalsStudyPaused(paused: boolean): void {
  if (typeof document !== "undefined") {
    if (paused) {
      document.documentElement.dataset.toriiPetalsPause = "true";
    } else {
      delete document.documentElement.dataset.toriiPetalsPause;
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<{ paused: boolean }>(TORII_PETALS_PAUSE_EVENT, {
        detail: { paused },
      }),
    );
  }
}

export interface SakuraPetalWaveConfig {
  /** Bounded reusable GPU instance pool capacity (1 instanced draw call). */
  readonly maxPoolSize: number;
  /** Petals spawned per burst on desktop (multiple overlapping waves). */
  readonly desktopBurstRange: readonly [number, number];
  /** Petals spawned per burst on mobile/balanced (multiple overlapping waves). */
  readonly mobileBurstRange: readonly [number, number];
  /** Stagger window (seconds) over which petals in a burst detach from boughs. */
  readonly burstSpreadSec: number;
  /** Individual petal fall lifetime range (seconds). */
  readonly petalLifetimeRangeSec: readonly [number, number];
  /** Physical petal scale range (meters) calibrated for real viewport scale. */
  readonly petalSizeRangeM: readonly [number, number];
  /** Downward fall speed range (m/s). */
  readonly fallSpeedRangeMps: readonly [number, number];
  /** Gentle lateral breeze drift amplitude range (m). */
  readonly lateralDriftRangeM: readonly [number, number];
}

export const SAKURA_PETAL_WAVE_CONFIG: SakuraPetalWaveConfig = {
  maxPoolSize: 40,
  desktopBurstRange: [3, 5],
  mobileBurstRange: [2, 3],
  burstSpreadSec: 0.75,
  petalLifetimeRangeSec: [2.4, 3.2],
  petalSizeRangeM: [0.095, 0.145],
  fallSpeedRangeMps: [0.82, 1.18],
  lateralDriftRangeM: [0.28, 0.62],
};

export interface SakuraPetalsProps {
  count: number;
  visible: boolean;
  paused: boolean;
  study: boolean;
  mobile: boolean;
  nightBlendRef: MutableRefObject<number>;
  documentHidden?: boolean;
  petalsActiveRef: MutableRefObject<boolean>;
  uniforms: SpringUniforms;
  settings: SpringSettings;
  audit: PetalAudit;
  trees: readonly {
    position: readonly [number, number, number];
    scale: number;
  }[];
}

interface PetalView {
  camera: THREE.Camera;
  projection: THREE.Matrix4;
  mask: ReturnType<typeof createPetalMask>;
  trees: SakuraPetalsProps["trees"];
  settings: SpringSettings;
  uniforms: SpringUniforms;
  study: boolean;
  mobile: boolean;
  limit: number;
  points: number[][];
  landed: number;
}

export function petalTarget(
  study: boolean,
  mobile: boolean,
  density: number,
  time: number,
) {
  const middle = study ? (mobile ? 2.5 : 4.5) : mobile ? 7 : 14;
  const variation = study ? 0.48 : mobile ? 0.9 : 1.6;
  return Math.round(
    density *
      (middle +
        variation * Math.sin(0.91 * time + 0.6 * Math.sin(0.36 * time))),
  );
}

const emptyRects: readonly number[][] = [];
const MAX_FRAME_DELTA_SEC = 0.75;
const PETAL_GRID_COLS = 4;
const PETAL_GRID_ROWS = 5;

const PETAL_VERTEX_SHADER = /* glsl */ `
  attribute vec4 aPosScale;
  attribute vec4 aRotFade;
  attribute vec4 aShapeTint;

  varying vec2 vUv;
  varying vec2 vNdc;
  varying float vFade;
  varying float vTintMix;
  varying vec3 vWorldNormal;

  mat3 rotationXYZ(vec3 angles) {
    vec3 c = cos(angles);
    vec3 s = sin(angles);
    mat3 rx = mat3(
      1.0, 0.0, 0.0,
      0.0, c.x, -s.x,
      0.0, s.x, c.x
    );
    mat3 ry = mat3(
      c.y, 0.0, s.y,
      0.0, 1.0, 0.0,
      -s.y, 0.0, c.y
    );
    mat3 rz = mat3(
      c.z, -s.z, 0.0,
      s.z, c.z, 0.0,
      0.0, 0.0, 1.0
    );
    return rz * ry * rx;
  }

  void main() {
    float scale = aPosScale.w;
    float widthScale = aShapeTint.x;
    float cupScale = aShapeTint.y;
    float twist = aShapeTint.z;

    // Apply per-instance subtle width, cup curvature, and helical curl variation on the 3D petal mesh.
    vec3 shaped = vec3(
      position.x * widthScale,
      position.y,
      position.z * cupScale + position.x * position.y * twist
    );

    vec3 shapedNormal = normalize(vec3(
      normal.x / max(widthScale, 0.25),
      normal.y,
      normal.z / max(cupScale, 0.25)
    ));

    mat3 rot = rotationXYZ(aRotFade.xyz);
    vec3 localPos = rot * (shaped * scale);
    vec3 worldPos = aPosScale.xyz + localPos;

    vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
    gl_Position = clipPos;

    vUv = uv;
    vNdc = clipPos.xy / max(clipPos.w, 0.0001);
    vFade = aRotFade.w;
    vTintMix = aShapeTint.w;
    vWorldNormal = normalize(rot * shapedNormal);
  }
`;

const PETAL_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uPetalMap;
  uniform float uHasMap;
  uniform float uNightBlend;
  uniform vec4 uUiExclusionRects[${MAX_PETAL_RECTS}];
  uniform int uRectCount;
  uniform float uMargin;
  uniform vec2 uViewport;
  uniform float uStudy;
  uniform vec3 uDayLight;
  uniform vec3 uDayDeep;
  uniform vec3 uNightLight;
  uniform vec3 uNightDeep;

  varying vec2 vUv;
  varying vec2 vNdc;
  varying float vFade;
  varying float vTintMix;
  varying vec3 vWorldNormal;

  float fallbackPetalAlpha(vec2 uv) {
    vec2 p = uv * 2.0 - 1.0;
    float notch = smoothstep(0.0, 0.25, abs(p.x)) * 0.18;
    float d = length(vec2(p.x * 1.25, p.y - 0.08 + notch));
    return 1.0 - smoothstep(0.52, 0.78, d);
  }

  void main() {
    if (vFade <= 0.005) discard;

    vec4 tex = uHasMap > 0.5
      ? texture2D(uPetalMap, vUv)
      : vec4(1.0, 1.0, 1.0, fallbackPetalAlpha(vUv));

    if (tex.a < 0.02) discard;

    // CSS pixels relative to the canvas, independent of DPR and render target.
    vec2 pixel = (.5 + vNdc * vec2(.5,-.5)) * uViewport;
    float readingMask = mix(1.,smoothstep(.60,.80,abs(vNdc.x)),uStudy);
    for (int i=0;i<${MAX_PETAL_RECTS};i++) {
      if(i>=uRectCount) break;
      vec4 r = uUiExclusionRects[i];
      vec2 d = max(r.xy-pixel,pixel-r.zw);
      float distancePx = max(d.x,d.y);
      if(distancePx<=1.) discard;
      readingMask = min(readingMask,sqrt(smoothstep(1.,max(2.,uMargin),distancePx)));
    }

    vec3 n = normalize(gl_FrontFacing ? vWorldNormal : -vWorldNormal);
    vec3 sunDir = normalize(vec3(-0.64, 0.54, 0.53));
    float ndl = dot(n, sunDir);
    // Soft wrap diffuse + delicate warm backlighting so cupped 3D folds read clearly without clipping white.
    float daySun = clamp(ndl * 0.5 + 0.5, 0.0, 1.0);
    float backTranslucency = pow(clamp(-ndl, 0.0, 1.0), 1.6) * 0.22;
    float skyFill = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);

    vec3 dayBase = mix(uDayLight, uDayDeep, vTintMix);
    // Subtle deeper pink blush toward petal base for natural sakura depth.
    dayBase = mix(uDayDeep, dayBase, smoothstep(0.08, 0.78, vUv.y));
    vec3 dayLit =
      dayBase * (0.64 + daySun * 0.34 + backTranslucency) +
      vec3(0.04, 0.06, 0.09) * skyFill;

    vec3 nightBase = mix(uNightLight, uNightDeep, vTintMix);
    vec3 nightLit = nightBase * (0.58 + skyFill * 0.34);

    vec3 finalColor = mix(dayLit, nightLit, clamp(uNightBlend, 0.0, 1.0));

    float alpha = tex.a * vFade * readingMask * 0.90;
    if (alpha < 0.01) discard;

    gl_FragColor = vec4(tex.rgb * finalColor, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(
    0,
    Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)),
  );
  return t * t * (3 - 2 * t);
}

/**
 * Builds a gently cupped 3D sakura petal mesh (30 vertices, 40 triangles) with
 * tapered claw base, rounded notched apex, transverse bowl curvature, subtle
 * longitudinal arch, smooth normals, and preallocated instanced attributes.
 */
export function createCurvedPetalGeometry(
  capacity: number,
): THREE.InstancedBufferGeometry {
  const safeCapacity = Math.max(1, Math.floor(capacity));
  const cols = PETAL_GRID_COLS;
  const rows = PETAL_GRID_ROWS;
  const vertCount = (cols + 1) * (rows + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  let vi = 0;
  for (let r = 0; r <= rows; r += 1) {
    const v = r / rows; // 0 = base/claw, 1 = notched apex
    const halfWidth = 0.1 + 0.42 * Math.sin(v ** 0.72 * Math.PI * 0.92);
    for (let c = 0; c <= cols; c += 1) {
      const u = c / cols;
      const s = (u - 0.5) * 2; // -1..+1 across width

      // Characteristic apical V-notch along v -> 1 near centerline.
      const notch = v ** 5 * (1 - smoothstep01(0, 0.36, Math.abs(s))) * 0.14;
      const x = s * halfWidth;
      const y = (v - 0.48 - notch) * 1.24;

      // Gentle 3D cupping across width + longitudinal arch + fine center vein crease.
      const transverseCup = s * s * (0.14 + 0.1 * Math.sin(v * Math.PI));
      const longitudinalArch = Math.sin(v * Math.PI) * 0.085 - v ** 2.4 * 0.065;
      const midrib =
        -0.025 * (1 - Math.min(1, Math.abs(s) * 2.4)) * Math.sin(v * Math.PI);
      const z = transverseCup + longitudinalArch + midrib;

      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
      vi += 1;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = (r + 1) * (cols + 1) + c;
      const e = d + 1;
      indices.push(a, b, e, a, e, d);
    }
  }

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.instanceCount = 0;

  const posScaleAttr = new THREE.InstancedBufferAttribute(
    new Float32Array(safeCapacity * 4),
    4,
  );
  posScaleAttr.setUsage(THREE.DynamicDrawUsage);

  const rotFadeAttr = new THREE.InstancedBufferAttribute(
    new Float32Array(safeCapacity * 4),
    4,
  );
  rotFadeAttr.setUsage(THREE.DynamicDrawUsage);

  const shapeTintAttr = new THREE.InstancedBufferAttribute(
    new Float32Array(safeCapacity * 4),
    4,
  );
  shapeTintAttr.setUsage(THREE.DynamicDrawUsage);

  geometry.setAttribute("aPosScale", posScaleAttr);
  geometry.setAttribute("aRotFade", rotFadeAttr);
  geometry.setAttribute("aShapeTint", shapeTintAttr);

  return geometry;
}

interface PetalSlot {
  onGround: number;
  screenX: number;
  screenY: number;
  active: boolean;
  delay: number;
  age: number;
  lifetime: number;
  originX: number;
  originY: number;
  originZ: number;
  fallSpeed: number;
  driftX: number;
  driftZ: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  scale: number;
  widthScale: number;
  cupScale: number;
  twist: number;
  tintMix: number;
}

export interface PetalPoolStepResult {
  readonly activeCount: number;
  readonly visibleCount: number;
  readonly hasPendingOrActive: boolean;
}

/**
 * Bounded reusable particle pool driving wave-based falling petals with zero
 * per-frame allocations and deterministic clean idle settle (0 frozen petals).
 */
export class SakuraPetalWavePool {
  readonly capacity: number;
  readonly config: SakuraPetalWaveConfig;
  private readonly slots: PetalSlot[];
  private readonly rand: () => number;
  private sideCursor = 1;
  private readonly point = new THREE.Vector3();
  private readonly projected: number[][];

  constructor(
    config: SakuraPetalWaveConfig = SAKURA_PETAL_WAVE_CONFIG,
    seed = 90421,
  ) {
    this.config = config;
    this.capacity = Math.max(1, Math.floor(config.maxPoolSize));
    this.rand = mulberry32(seed);
    this.projected = Array.from({ length: this.capacity }, () => [0, 0, 0, 0]);
    this.slots = Array.from({ length: this.capacity }, () => ({
      active: false,
      onGround: 0,
      screenX: 0,
      screenY: 0,
      delay: 0,
      age: 0,
      lifetime: 1,
      originX: 0,
      originY: 4,
      originZ: 0,
      fallSpeed: 0.85,
      driftX: 0,
      driftZ: 0,
      swayAmp: 0.4,
      swayFreq: 1.1,
      phase: 0,
      rotX: 0,
      rotY: 0,
      rotZ: 0,
      spinX: 0,
      spinY: 0,
      spinZ: 0,
      scale: 0.11,
      widthScale: 1,
      cupScale: 1,
      twist: 0,
      tintMix: 0,
    }));
  }

  private randRange(min: number, max: number): number {
    return min + this.rand() * (max - min);
  }

  private findFreeSlot(): PetalSlot | null {
    for (let i = 0; i < this.capacity; i += 1) {
      if (!this.slots[i].active) {
        return this.slots[i];
      }
    }
    return null;
  }

  private spawnSinglePetal(
    cameraZ: number,
    isPortrait: boolean,
    delaySec: number,
    view?: PetalView,
  ): boolean {
    const slot = this.findFreeSlot();
    if (!slot) return false;

    const side = this.sideCursor;
    this.sideCursor = -side;

    // Emit from roadside sakura boughs flanking the walkway, keeping the center UI clear.
    const flankMin = isPortrait ? 1.55 : 2.35;
    const flankMax = isPortrait ? 3.25 : 5.15;
    const lateral = side * this.randRange(flankMin, flankMax);
    const depthAhead = isPortrait
      ? this.randRange(6.2, 14.5)
      : this.randRange(5.4, 14.8);
    const canopyY = this.randRange(3.55, 5.75);

    slot.active = true;
    slot.onGround = 0;
    slot.delay = Math.max(0, delaySec);
    slot.age = 0;
    slot.lifetime = this.randRange(
      this.config.petalLifetimeRangeSec[0],
      this.config.petalLifetimeRangeSec[1],
    );
    slot.originX = lateral;
    slot.originY = canopyY;
    slot.originZ = cameraZ - depthAhead;
    slot.fallSpeed = this.randRange(
      this.config.fallSpeedRangeMps[0],
      this.config.fallSpeedRangeMps[1],
    );
    // Gentle breeze bias along the flank rather than across center reading cards.
    slot.driftX = side * this.randRange(-0.08, 0.22);
    slot.driftZ = this.randRange(-0.24, 0.16);
    slot.swayAmp = this.randRange(
      this.config.lateralDriftRangeM[0],
      this.config.lateralDriftRangeM[1],
    );
    slot.swayFreq = this.randRange(0.95, 1.55);
    slot.phase = this.rand() * Math.PI * 2;

    slot.rotX = this.rand() * Math.PI * 2;
    slot.rotY = this.rand() * Math.PI * 2;
    slot.rotZ = this.rand() * Math.PI * 2;
    slot.spinX = (this.rand() - 0.5) * 2.1;
    slot.spinY = (this.rand() - 0.5) * 2.4;
    slot.spinZ = (this.rand() - 0.5) * 1.8;

    slot.scale = this.randRange(
      this.config.petalSizeRangeM[0],
      this.config.petalSizeRangeM[1],
    );
    slot.widthScale = this.randRange(0.86, 1.16);
    slot.cupScale = this.randRange(0.75, 1.35);
    slot.twist = this.randRange(-0.45, 0.45);
    slot.tintMix = this.rand();
    if (view && !this.placeUnderCanopy(slot, view, side)) {
      slot.active = false;
      return false;
    }
    return true;
  }

  // Pre-roll individual falls from the nearest real crown. Only accept a
  // visible section of the trajectory, so an opaque card never consumes the quota.
  private placeUnderCanopy(s: PetalSlot, view: PetalView, side: number) {
    const { camera, mask, trees, mobile, study, settings } = view;
    const eye = camera.position;
    let tree: PetalView["trees"][number] | undefined;
    let nearest = Number.POSITIVE_INFINITY;
    for (const t of trees) {
      if (t.position[0] * side <= 0) continue;
      const ahead = eye.z - t.position[2];
      // Re-evaluate on every emission, including direct jumps to the
      // sanctuary. A crown behind the eye cannot seed the visible descent.
      if (ahead < 5.35 || ahead > 21) continue;
      const distance = Math.hypot(ahead - 11, eye.x - t.position[0]);
      if (distance < nearest) {
        nearest = distance;
        tree = t;
      }
    }
    if (!tree) return false;
    const [tx, ty, tz] = tree.position;
    const canopyY = ty + tree.scale * this.randRange(4.1, 5.95);
    const tight = mobile && study;
    const margin = settings.petalUiExclusionEnabled
      ? settings.petalUiMargin
      : 0;
    const ray = this.point;
    for (let attempt = 0; attempt < 24; attempt++) {
      const edge = tight
        ? this.randRange(5.2, 10.8) / mask.width
        : study
          ? this.randRange(0.022, 0.135)
          : this.randRange(0.024, mobile ? 0.43 : 0.28);
      const px = mask.width * (side < 0 ? edge : 1 - edge);
      // Prefer the upper crown on replenishment. Pre-roll lower sections
      // when the header or a study card covers the top of the trajectory.
      const py =
        mask.height *
        (attempt < 3 && this.rand() < 0.55
          ? this.randRange(0.015, 0.26)
          : this.randRange(0.08, 0.89));
      if (
        settings.petalUiExclusionEnabled &&
        uiDistance(px, py, mask.rects) <
          (tight ? 5 : Math.max(6, margin * 0.74))
      )
        continue;
      if (
        this.slots.some(
          (other) =>
            other !== s &&
            other.active &&
            Math.abs(other.screenX - px) < (mobile ? 19 : 42) &&
            Math.abs(other.screenY - py) < (mobile ? 28 : 48),
        )
      )
        continue;
      const depth = THREE.MathUtils.clamp(
        eye.z - tz - this.randRange(2.7, 6.6) * tree.scale,
        5.35,
        mobile ? 10.8 : 8.2,
      );
      ray
        .set((px / mask.width) * 2 - 1, 1 - (py / mask.height) * 2, 0.5)
        .unproject(camera)
        .sub(eye);
      if (ray.z >= -0.001) continue;
      ray.multiplyScalar(-depth / ray.z).add(eye);
      if (
        ray.y < 0.38 + Math.max(0, Math.abs(ray.x) - 3.6) * 0.32 ||
        ray.y > canopyY ||
        Math.abs(ray.z - tz) > 6.6 * tree.scale + (canopyY - ray.y) * 0.45 ||
        Math.abs(ray.x - tx) > 6.3 * tree.scale
      )
        continue;
      if (obstacleFade(ray.x, ray.y, ray.z) < 0.8) continue;
      s.screenX = px;
      s.screenY = py;
      s.originX = ray.x;
      s.originY = ray.y;
      s.originZ = ray.z;
      s.lifetime = 12;
      s.scale = this.randRange(0.105, 0.158) * (mobile ? 1.15 : 1);
      s.rotX = this.randRange(-0.9, 0.9);
      s.rotY = this.randRange(-0.98, 0.98);
      s.spinX *= 0.65;
      s.spinY *= 0.6;
      s.delay *= 0.18;
      return true;
    }
    return false;
  }

  /** Spawns one natural burst wave (desktop ~3-5 petals, mobile ~2-3 petals). */
  spawnWave(options: {
    cameraZ: number;
    isMobileTier: boolean;
    isPortrait: boolean;
    maxAllowedCount: number;
    view?: PetalView;
  }): number {
    const cap = Math.min(
      this.capacity,
      Math.max(0, Math.floor(options.maxAllowedCount)),
    );
    if (cap <= 0) return 0;

    const [minBurst, maxBurst] =
      options.isMobileTier || options.isPortrait
        ? this.config.mobileBurstRange
        : this.config.desktopBurstRange;
    const desired = Math.min(
      cap,
      minBurst + Math.floor(this.rand() * (maxBurst - minBurst + 1)),
    );

    let spawned = 0;
    for (let i = 0; i < desired; i += 1) {
      const stagger =
        i === 0 ? 0 : this.randRange(0.12, this.config.burstSpreadSec);
      if (
        this.spawnSinglePetal(
          options.cameraZ,
          options.isPortrait,
          stagger,
          options.view,
        )
      ) {
        spawned += 1;
      }
    }
    return spawned;
  }

  countActive(): number {
    let count = 0;
    for (let i = 0; i < this.capacity; i += 1) {
      if (this.slots[i].active) count += 1;
    }
    return count;
  }

  hasActivePetals(): boolean {
    for (let i = 0; i < this.capacity; i += 1) {
      if (this.slots[i].active) return true;
    }
    return false;
  }

  clear(): void {
    for (let i = 0; i < this.capacity; i += 1) {
      this.slots[i].active = false;
      this.slots[i].age = 0;
      this.slots[i].delay = 0;
    }
  }

  step(
    deltaSec: number,
    outPosScale?: Float32Array,
    outRotFade?: Float32Array,
    outShapeTint?: Float32Array,
    view?: PetalView,
  ): PetalPoolStepResult {
    const dt = Math.min(Math.max(0, deltaSec), MAX_FRAME_DELTA_SEC);
    let activeCount = 0;
    let visibleCount = 0;
    let landed = 0;
    for (const s of this.slots) if (s.active && s.onGround > 0) landed++;
    if (view) view.points.length = 0;
    for (const s of this.slots) {
      if (!s.active) continue;
      if (s.delay > 0) {
        s.delay = Math.max(0, s.delay - dt);
        activeCount++;
        continue;
      }
      s.age += dt;
      if (s.age >= s.lifetime) {
        s.active = false;
        continue;
      }
      const t = s.age * s.swayFreq + s.phase;
      const flutter = view?.settings.petalFlutter ?? 1;
      if (s.onGround > 0) {
        s.onGround += dt;
        if (s.onGround > 1.3) {
          s.active = false;
          continue;
        }
      } else {
        const wind = view?.uniforms;
        const gust = wind
          ? springGust(s.originX, s.originZ, wind) * wind.uWindSpeed.value
          : 0;
        const drift = view?.study && view.mobile ? 0.085 : 1;
        s.originX +=
          dt *
          drift *
          (s.driftX * 0.36 +
            (wind?.windDir.value.x ?? 0) * gust * 0.47 +
            Math.cos(t * 1.9) * s.swayAmp * 0.58 * flutter);
        s.originZ +=
          dt *
          drift *
          (s.driftZ * 0.32 +
            (wind?.windDir.value.y ?? 0) * gust * 0.34 +
            Math.sin(t * 1.17) * 0.105 * flutter);
        s.originY -=
          dt *
          s.fallSpeed *
          (view?.settings.petalFallSpeed ?? 1) *
          (1 + 0.14 * Math.cos(t * 2.3) * flutter);
        if (s.originY < 0.015) {
          // The stone verge is at y=0. Only settle there, never on a guessed hill height.
          if (
            !view ||
            Math.abs(s.originX) < 2.6 ||
            Math.abs(s.originX) > 3.54 ||
            landed >= 3
          ) {
            s.active = false;
            continue;
          }
          s.originY = 0.015;
          s.onGround = 0.001;
          landed++;
        }
      }
      const x = s.originX;
      const y = s.originY;
      const z = s.originZ;
      let fade =
        smoothstep01(0, 0.28, s.age) *
        (1 - smoothstep01(s.lifetime - 0.55, s.lifetime, s.age)) *
        (1 - smoothstep01(0.18, 1.3, s.onGround));
      if (view) {
        const { camera, projection, mask, settings } = view;
        const verge = Math.abs(x) >= 2.6 && Math.abs(x) <= 3.54;
        if (!s.onGround && (!verge || landed >= 3))
          fade *= smoothstep01(0.015, 0.34, y);
        const depth = camera.position.z - z;
        if (depth < 2.35 || depth > 18) {
          s.active = false;
          continue;
        }
        const ndc = this.point.set(x, y, z).applyMatrix4(projection);
        const px = (ndc.x * 0.5 + 0.5) * mask.width;
        s.screenX = px;
        const py = (0.5 - ndc.y * 0.5) * mask.height;
        s.screenY = py;
        if (
          ndc.z > 1 ||
          ndc.z < -1 ||
          Math.abs(ndc.x) > 1.04 ||
          Math.abs(ndc.y) > 1.04
        ) {
          s.active = false;
          continue;
        }
        const d = settings.petalUiExclusionEnabled
          ? uiDistance(px, py, mask.rects)
          : Number.POSITIVE_INFINITY;
        const uiFade = Math.sqrt(
          smoothstep01(1, Math.max(2, settings.petalUiMargin), d),
        );
        fade *= smoothstep01(2.35, 4.3, depth) * obstacleFade(x, y, z);
        if (view.study) fade *= smoothstep01(0.6, 0.8, Math.abs(ndc.x));
        if (
          d <= 1 ||
          (fade <= 0.001 && s.age > 0.32) ||
          Math.abs(ndc.x) >= 1 ||
          Math.abs(ndc.y) >= 1
        ) {
          s.active = false;
          continue;
        }
        if (visibleCount >= view.limit) {
          s.active = false;
          continue;
        }
        if (fade * uiFade > 0.1) {
          const point = this.projected[view.points.length];
          point[0] = px;
          point[1] = py;
          point[2] = fade * uiFade;
          point[3] = s.scale;
          view.points.push(point);
        }
      }
      const i = visibleCount * 4;
      if (outPosScale && outRotFade && outShapeTint) {
        outPosScale[i] = x;
        outPosScale[i + 1] = y;
        outPosScale[i + 2] = z;
        outPosScale[i + 3] = s.scale;
        const sit = smoothstep01(0.01, 0.22, s.onGround);
        outRotFade[i] = THREE.MathUtils.lerp(
          s.rotX + s.spinX * s.age + Math.sin(t * 2.1) * 0.45 * flutter,
          Math.PI / 2,
          sit,
        );
        outRotFade[i + 1] = (s.rotY + s.spinY * s.age) * (1 - sit);
        outRotFade[i + 2] =
          (s.rotZ + s.spinZ * s.age + Math.cos(t * 0.9) * 0.25 * flutter) *
          (1 - sit);
        outRotFade[i + 3] = fade;
        outShapeTint[i] = s.widthScale;
        outShapeTint[i + 1] = s.cupScale;
        outShapeTint[i + 2] = s.twist;
        outShapeTint[i + 3] = s.tintMix;
      }
      activeCount++;
      visibleCount++;
    }
    if (view) {
      view.landed = 0;
      for (const s of this.slots) if (s.active && s.onGround > 0) view.landed++;
    }
    return { activeCount, visibleCount, hasPendingOrActive: activeCount > 0 };
  }
}

// Pillars at ±2.48 m, lanterns at ±3.35 m. Fade before the roof or
// crossbeam can bisect an airborne petal. Depth testing handles occlusion.
function obstacleFade(x: number, y: number, z: number) {
  const ax = Math.abs(x);
  const gate = Math.abs(z - 10 * Math.round(z / 10));
  const lamp = Math.abs(z - 1.65 - 10 * Math.round((z - 1.65) / 10));
  const pillar = Math.max(gate, Math.abs(ax - 2.48));
  const roof = Math.max(lamp, Math.abs(ax - 3.35), y - 2.04);
  const beam = Math.max(gate, Math.abs(y - 5.15) - 0.46, ax - 3.8);
  return (
    smoothstep01(0.38, 0.66, pillar) *
    smoothstep01(0.68, 0.94, roof) *
    smoothstep01(0.46, 0.72, beam)
  );
}

export function SakuraPetals({
  count,
  visible,
  paused,
  study,
  mobile,
  nightBlendRef,
  documentHidden = false,
  petalsActiveRef,
  settings,
  uniforms,
  trees,
  audit,
}: SakuraPetalsProps) {
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);
  const mask = useMemo(createPetalMask, []);
  const pool = useMemo(() => new SakuraPetalWavePool(), []);
  const geometry = useMemo(
    () => createCurvedPetalGeometry(pool.capacity),
    [pool],
  );
  const petalTexture = useMemo(() => createSakuraPetalTexture(), []);
  const enabled = visible && count > 0 && !paused && settings.petalDensity > 0;
  const points = useMemo<number[][]>(() => [], []);
  const projection = useMemo(() => new THREE.Matrix4(), []);
  const cooldown = useRef(0);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uPetalMap: { value: petalTexture },
          uHasMap: { value: petalTexture ? 1 : 0 },
          uNightBlend: { value: 0 },
          uUiExclusionRects: { value: mask.gpu },
          uRectCount: { value: 0 },
          uMargin: { value: 28 },
          uStudy: { value: 0 },
          uViewport: { value: new THREE.Vector2() },
          uDayLight: { value: new THREE.Color("#FFE9F0") },
          uDayDeep: { value: new THREE.Color("#F7B8CC") },
          uNightLight: { value: new THREE.Color("#EBC4DD") },
          uNightDeep: { value: new THREE.Color("#C384A5") },
        },
        vertexShader: PETAL_VERTEX_SHADER,
        fragmentShader: PETAL_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
      }),
    [mask, petalTexture],
  );
  useLayoutEffect(
    () =>
      enabled && settings.petalUiExclusionEnabled
        ? observePetalMask(gl.domElement, mask)
        : undefined,
    [enabled, gl, mask, settings.petalUiExclusionEnabled],
  );
  useLayoutEffect(() => {
    pool.clear();
    geometry.instanceCount = 0;
    cooldown.current = 0;
    points.length = 0;
    audit.points = points;
    audit.rects = [];
    audit.landed = 0;
    audit.mode = enabled ? (study ? "study" : "home") : "off";
    petalsActiveRef.current = enabled && !documentHidden;
    if (enabled && !documentHidden) invalidate();
  }, [
    pool,
    geometry,
    enabled,
    study,
    documentHidden,
    petalsActiveRef,
    points,
    audit,
    invalidate,
  ]);
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
      disposeToriiTextures([petalTexture]);
    },
    [geometry, material, petalTexture],
  );

  const view: PetalView = {
    camera,
    projection,
    settings,
    uniforms,
    trees,
    mask,
    study,
    mobile,
    limit: 0,
    points,
    landed: 0,
  };
  useFrame(({ size }, delta) => {
    if (!enabled || documentHidden) return;
    mask.flush?.();
    const dt = Math.min(0.05, delta);
    if (!settings.petalUiExclusionEnabled) {
      mask.width = size.width;
      mask.height = size.height;
    }
    camera.updateMatrixWorld();
    projection.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    const u = material.uniforms;
    u.uNightBlend.value = nightBlendRef.current;
    u.uViewport.value.set(mask.width, mask.height);
    u.uStudy.value = study ? 1 : 0;
    u.uMargin.value = settings.petalUiMargin;
    u.uRectCount.value = settings.petalUiExclusionEnabled
      ? mask.rects.length
      : 0;
    audit.rects = settings.petalUiExclusionEnabled ? mask.rects : emptyRects;
    const goal = Math.min(
      count,
      petalTarget(study, mobile, settings.petalDensity, uniforms.uTime.value),
    );
    view.limit = Math.min(
      count,
      Math.ceil(
        settings.petalDensity * (study ? (mobile ? 3 : 5) : mobile ? 8 : 16),
      ),
    );
    cooldown.current -= dt;
    if (cooldown.current <= 0) {
      const needed = goal - pool.countActive();
      if (needed > 0) {
        pool.spawnWave({
          cameraZ: camera.position.z,
          isMobileTier: mobile,
          isPortrait: mobile,
          maxAllowedCount: needed,
          view,
        });
      }
      cooldown.current = 0.075;
    }
    const pos = geometry.getAttribute("aPosScale");
    const rot = geometry.getAttribute("aRotFade");
    const shape = geometry.getAttribute("aShapeTint");
    const res = pool.step(
      dt,
      pos.array as Float32Array,
      rot.array as Float32Array,
      shape.array as Float32Array,
      view,
    );
    geometry.instanceCount = res.visibleCount;
    audit.landed = view.landed;
    if (res.visibleCount) {
      pos.needsUpdate = true;
      rot.needsUpdate = true;
      shape.needsUpdate = true;
    }
  });
  return (
    <mesh
      name="sakura-petals"
      geometry={geometry}
      material={material}
      visible={enabled && !documentHidden}
      raycast={() => {}}
      frustumCulled={false}
      renderOrder={2}
    />
  );
}
