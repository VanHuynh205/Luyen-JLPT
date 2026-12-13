import * as THREE from "three";
import { MINCHO_FONT_FAMILY } from "./tokens";

export const HENGAKU_GLYPHS = [
  "入口",
  "語",
  "漢",
  "文",
  "読",
  "自",
  "試",
  "帳",
  "進",
  "設",
] as const;

export type HengakuGlyph = (typeof HENGAKU_GLYPHS)[number];

export const HENGAKU_ATLAS_GRID = {
  cols: 5,
  rows: 2,
} as const;

export interface HengakuTileUv {
  offsetX: number;
  offsetY: number;
  repeatX: number;
  repeatY: number;
}

/** Returns Three.js UV offset/repeat for gate index 0..9 in the 5x2 hengaku atlas. */
export function getHengakuTileUv(gateIndex: number): HengakuTileUv {
  const clamped = Math.max(0, Math.min(HENGAKU_GLYPHS.length - 1, gateIndex));
  const col = clamped % HENGAKU_ATLAS_GRID.cols;
  const row = Math.floor(clamped / HENGAKU_ATLAS_GRID.cols);
  const repeatX = 1 / HENGAKU_ATLAS_GRID.cols;
  const repeatY = 1 / HENGAKU_ATLAS_GRID.rows;
  return {
    offsetX: col * repeatX,
    offsetY: 1 - (row + 1) * repeatY,
    repeatX,
    repeatY,
  };
}

interface CanvasPair {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

function createCanvas2D(width: number, height: number): CanvasPair | null {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    return { canvas, ctx };
  } catch {
    return null;
  }
}

/** Deterministic PRNG so procedural textures are identical across mounts. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Draws a 5x2 dark-lacquer and gold-leaf hengaku plaque atlas for Gates 0..9.
 * Returns null in SSR or headless environments without a 2D canvas context.
 */
export function createHengakuAtlasTexture(): THREE.CanvasTexture | null {
  const tileW = 256;
  const tileH = 384;
  const width = tileW * HENGAKU_ATLAS_GRID.cols;
  const height = tileH * HENGAKU_ATLAS_GRID.rows;
  const target = createCanvas2D(width, height);
  if (!target) return null;

  const { canvas, ctx } = target;
  const rand = mulberry32(41010);

  for (let i = 0; i < HENGAKU_GLYPHS.length; i++) {
    const glyph = HENGAKU_GLYPHS[i];
    const col = i % HENGAKU_ATLAS_GRID.cols;
    const row = Math.floor(i / HENGAKU_ATLAS_GRID.cols);
    const ox = col * tileW;
    const oy = row * tileH;

    // Deep urushi dark-lacquer base with subtle vertical sheen.
    const lacquer = ctx.createLinearGradient(ox, oy, ox, oy + tileH);
    lacquer.addColorStop(0, "#1E1917");
    lacquer.addColorStop(0.45, "#141110");
    lacquer.addColorStop(1, "#0C0A09");
    ctx.fillStyle = lacquer;
    ctx.fillRect(ox, oy, tileW, tileH);

    // Fine lacquer woodgrain flecks.
    for (let g = 0; g < 24; g++) {
      const gx = ox + 12 + rand() * (tileW - 24);
      const gy = oy + 12 + rand() * (tileH - 24);
      const glen = 18 + rand() * 44;
      ctx.strokeStyle = `rgba(216, 178, 92, ${0.025 + rand() * 0.03})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(gx, gy + glen);
      ctx.stroke();
    }

    // Gold-leaf outer & inner frame with inset padding to prevent mipmap bleed.
    const frameGrad = ctx.createLinearGradient(ox, oy, ox + tileW, oy + tileH);
    frameGrad.addColorStop(0, "#E7C97B");
    frameGrad.addColorStop(0.5, "#C79B42");
    frameGrad.addColorStop(1, "#F0D58C");

    ctx.strokeStyle = frameGrad;
    ctx.lineWidth = 8;
    ctx.strokeRect(ox + 16, oy + 16, tileW - 32, tileH - 32);

    ctx.strokeStyle = "rgba(231, 201, 123, 0.42)";
    ctx.lineWidth = 2;
    ctx.strokeRect(ox + 28, oy + 28, tileW - 56, tileH - 56);

    // Gold-leaf glyph(s): stack 2-char "入口" vertically like a traditional shrine plaque.
    const chars = Array.from(glyph);
    const glyphGrad = ctx.createLinearGradient(
      ox,
      oy + tileH * 0.2,
      ox,
      oy + tileH * 0.8,
    );
    glyphGrad.addColorStop(0, "#F7E2A4");
    glyphGrad.addColorStop(0.55, "#D9AE52");
    glyphGrad.addColorStop(1, "#B6862E");

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    if (chars.length === 2) {
      ctx.font = `700 108px ${MINCHO_FONT_FAMILY}`;
      const cx = ox + tileW / 2;
      const y1 = oy + tileH * 0.34;
      const y2 = oy + tileH * 0.68;

      ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
      ctx.fillText(chars[0], cx + 3, y1 + 4);
      ctx.fillText(chars[1], cx + 3, y2 + 4);

      ctx.fillStyle = glyphGrad;
      ctx.fillText(chars[0], cx, y1);
      ctx.fillText(chars[1], cx, y2);
    } else {
      ctx.font = `700 156px ${MINCHO_FONT_FAMILY}`;
      const cx = ox + tileW / 2;
      const cy = oy + tileH * 0.52;

      ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
      ctx.fillText(glyph, cx + 3, cy + 5);

      ctx.fillStyle = glyphGrad;
      ctx.fillText(glyph, cx, cy);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Draws a seamlessly tileable morning sakura-canopy dappled sunlight/shadow texture (komorebi)
 * for subtle light variation along the stone walkway.
 */
export function createKomorebiShadowTexture(): THREE.CanvasTexture | null {
  const size = 512;
  const target = createCanvas2D(size, size);
  if (!target) return null;

  const { canvas, ctx } = target;
  const rand = mulberry32(202612);

  // Neutral-bright sunlit stone base; darker patches represent soft canopy shade.
  ctx.fillStyle = "#EAE6DF";
  ctx.fillRect(0, 0, size, size);

  const drawWrappedBlob = (
    x: number,
    y: number,
    radius: number,
    innerColor: string,
    outerColor: string,
  ) => {
    for (let dx = -size; dx <= size; dx += size) {
      for (let dy = -size; dy <= size; dy += size) {
        const cx = x + dx;
        const cy = y + dy;
        if (
          cx + radius < 0 ||
          cx - radius > size ||
          cy + radius < 0 ||
          cy - radius > size
        ) {
          continue;
        }
        const grad = ctx.createRadialGradient(
          cx,
          cy,
          radius * 0.1,
          cx,
          cy,
          radius,
        );
        grad.addColorStop(0, innerColor);
        grad.addColorStop(1, outerColor);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };

  // Broad canopy shadow pools.
  for (let i = 0; i < 42; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 44 + rand() * 84;
    const alpha = 0.08 + rand() * 0.12;
    drawWrappedBlob(
      x,
      y,
      r,
      `rgba(68, 74, 92, ${alpha})`,
      "rgba(68, 74, 92, 0)",
    );
  }

  // Warm morning sunbeams filtering through sakura branches.
  for (let i = 0; i < 56; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 18 + rand() * 44;
    const alpha = 0.12 + rand() * 0.16;
    drawWrappedBlob(
      x,
      y,
      r,
      `rgba(255, 248, 236, ${alpha})`,
      "rgba(255, 248, 236, 0)",
    );
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Draws a soft notched sakura petal alpha sprite for GPU-instanced falling petals.
 */
export function createSakuraPetalTexture(): THREE.CanvasTexture | null {
  const size = 128;
  const target = createCanvas2D(size, size);
  if (!target) return null;

  const { canvas, ctx } = target;
  const cx = size * 0.5;

  ctx.clearRect(0, 0, size, size);

  // Characteristic notched sakura petal silhouette (narrow base, rounded lobes, V-notch tip).
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.9);
  ctx.bezierCurveTo(
    size * 0.18,
    size * 0.72,
    size * 0.12,
    size * 0.28,
    size * 0.36,
    size * 0.12,
  );
  ctx.quadraticCurveTo(size * 0.45, size * 0.12, cx, size * 0.25);
  ctx.quadraticCurveTo(size * 0.55, size * 0.12, size * 0.64, size * 0.12);
  ctx.bezierCurveTo(
    size * 0.88,
    size * 0.28,
    size * 0.82,
    size * 0.72,
    cx,
    size * 0.9,
  );
  ctx.closePath();

  const fillGrad = ctx.createRadialGradient(
    cx,
    size * 0.46,
    size * 0.06,
    cx,
    size * 0.5,
    size * 0.46,
  );
  fillGrad.addColorStop(0, "rgba(255, 255, 255, 0.98)");
  fillGrad.addColorStop(0.68, "rgba(255, 240, 245, 0.90)");
  fillGrad.addColorStop(1, "rgba(255, 224, 234, 0.0)");

  ctx.shadowColor = "rgba(255, 255, 255, 0.45)";
  ctx.shadowBlur = 5;
  ctx.fillStyle = fillGrad;
  ctx.fill();
  ctx.shadowBlur = 0;

  // Delicate center vein highlight for petal depth.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.82);
  ctx.lineTo(cx, size * 0.32);
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Draws a soft radial ambient-occlusion contact shadow disc shared across all
 * Torii pillar bases, stone lantern plinths, and sakura tree root flares in 1 draw call.
 */
export function createContactShadowTexture(): THREE.CanvasTexture | null {
  const size = 128;
  const target = createCanvas2D(size, size);
  if (!target) return null;

  const { canvas, ctx } = target;
  const half = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, "rgba(18, 16, 14, 0.56)");
  grad.addColorStop(0.42, "rgba(18, 16, 14, 0.34)");
  grad.addColorStop(0.75, "rgba(18, 16, 14, 0.10)");
  grad.addColorStop(1.0, "rgba(18, 16, 14, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Deterministic GPU cleanup helper for any subset of procedural Torii textures. */
export function disposeToriiTextures(
  textures: Array<THREE.Texture | null | undefined>,
): void {
  const disposed = new Set<THREE.Texture>();
  for (const texture of textures) {
    if (!texture || disposed.has(texture)) continue;
    texture.dispose();
    disposed.add(texture);
  }
}
