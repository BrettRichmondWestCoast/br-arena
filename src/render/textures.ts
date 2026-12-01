// Procedural textures, painted onto canvases at load time.
//
// The look being chased is turn-of-the-millennium arena shooters: simple,
// hand-painted-feeling surfaces at low resolution, bilinear filtered and
// mip-mapped so they read as smooth rather than pixelated.

import * as THREE from 'three';

export interface MaterialDef {
  name: string;
  /** World metres per texture repeat. Ignored when `fit` is set. */
  scale: number;
  /** Stretch the texture exactly once across each face instead of tiling in world space. */
  fit?: boolean;
  /** Fixed light level; the surface ignores baked and dynamic light. */
  emissive?: number;
  /** Skip the (expensive) bake and use this constant light instead. For faces nobody sees. */
  flatLight?: number;
  width: number;
  height: number;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, rng: () => number): void;
}

type RGB = [number, number, number];

function mulberry(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable value noise: `cells` lattice points across the width, bilinear with smoothstep. */
function tileNoise(w: number, h: number, cellsX: number, cellsY: number, rng: () => number): Float32Array {
  const lattice = new Float32Array(cellsX * cellsY);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rng();
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = (y / h) * cellsY;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    const sy = ty * ty * (3 - 2 * ty);
    const ya = (y0 % cellsY) * cellsX;
    const yb = ((y0 + 1) % cellsY) * cellsX;
    for (let x = 0; x < w; x++) {
      const fx = (x / w) * cellsX;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const sx = tx * tx * (3 - 2 * tx);
      const xa = x0 % cellsX;
      const xb = (x0 + 1) % cellsX;
      const top = lattice[ya + xa] + (lattice[ya + xb] - lattice[ya + xa]) * sx;
      const bot = lattice[yb + xa] + (lattice[yb + xb] - lattice[yb + xa]) * sx;
      out[y * w + x] = top + (bot - top) * sy;
    }
  }
  return out;
}

/** Fractal noise in roughly -1..1, tileable. */
function fbm(w: number, h: number, cells: number, octaves: number, rng: () => number, aspect = 1): Float32Array {
  const out = new Float32Array(w * h);
  let amp = 1;
  let total = 0;
  let c = cells;
  for (let o = 0; o < octaves; o++) {
    const n = tileNoise(w, h, Math.max(1, Math.round(c * aspect)), c, rng);
    for (let i = 0; i < out.length; i++) out[i] += (n[i] - 0.5) * 2 * amp;
    total += amp;
    amp *= 0.5;
    c *= 2;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/** Fill the whole canvas with a base colour modulated by fractal noise. */
function noiseFill(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  base: RGB,
  amp: number,
  rng: () => number,
  cells = 4,
  octaves = 4,
  aspect = 1,
): void {
  const n = fbm(w, h, cells, octaves, rng, aspect);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let i = 0; i < n.length; i++) {
    const v = n[i] * amp + (rng() - 0.5) * amp * 0.25;
    d[i * 4] = base[0] + v;
    d[i * 4 + 1] = base[1] + v;
    d[i * 4 + 2] = base[2] + v * 0.9;
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

/** A recessed seam: dark line with a thin highlight on its lower/right side. */
function seamH(ctx: CanvasRenderingContext2D, y: number, w: number, dark = 0.45, light = 0.18): void {
  ctx.fillStyle = `rgba(0,0,0,${dark})`;
  ctx.fillRect(0, y, w, 2);
  ctx.fillStyle = `rgba(255,255,255,${light})`;
  ctx.fillRect(0, y + 2, w, 1);
}

function seamV(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, dark = 0.45, light = 0.18): void {
  ctx.fillStyle = `rgba(0,0,0,${dark})`;
  ctx.fillRect(x, y, 2, h);
  ctx.fillStyle = `rgba(255,255,255,${light})`;
  ctx.fillRect(x + 2, y, 1, h);
}

function tint(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, v: number): void {
  ctx.fillStyle = v >= 0 ? `rgba(255,255,255,${v})` : `rgba(0,0,0,${-v})`;
  ctx.fillRect(x, y, w, h);
}

function rivet(ctx: CanvasRenderingContext2D, x: number, y: number, r = 2.2): void {
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.arc(x + 0.6, y + 0.8, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.beginPath();
  ctx.arc(x - 0.3, y - 0.4, r * 0.75, 0, Math.PI * 2);
  ctx.fill();
}

function stain(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a: number): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(0,0,0,${a})`);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** Raised frame around a rectangle: light top/left, dark bottom/right. */
function bevel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t = 2, a = 0.3): void {
  ctx.fillStyle = `rgba(255,255,255,${a})`;
  ctx.fillRect(x, y, w, t);
  ctx.fillRect(x, y, t, h);
  ctx.fillStyle = `rgba(0,0,0,${a * 1.3})`;
  ctx.fillRect(x, y + h - t, w, t);
  ctx.fillRect(x + w - t, y, t, h);
}

export const MATERIALS: MaterialDef[] = [
  {
    // Yard floor: big poured-concrete tiles.
    name: 'floor',
    scale: 4,
    width: 256,
    height: 256,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [122, 115, 106], 15, rng, 4, 5);
      for (let ty = 0; ty < 2; ty++) {
        for (let tx = 0; tx < 2; tx++) tint(ctx, tx * 128, ty * 128, 128, 128, (rng() - 0.5) * 0.1);
      }
      for (let i = 0; i < 9; i++) stain(ctx, rng() * w, rng() * h, 14 + rng() * 30, 0.1 + rng() * 0.1);
      for (let i = 0; i < 2; i++) {
        seamH(ctx, i * 128, w);
        seamV(ctx, i * 128, 0, h);
      }
    },
  },
  {
    // Arcade floor under the gallery: smaller, darker flagstones.
    name: 'floor2',
    scale: 4,
    width: 256,
    height: 256,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [96, 90, 88], 13, rng, 6, 4);
      for (let row = 0; row < 4; row++) {
        const off = row % 2 ? 32 : 0;
        for (let col = 0; col < 4; col++) {
          const x = (col * 64 + off) % w;
          const v = (rng() - 0.5) * 0.16;
          tint(ctx, x, row * 64, Math.min(64, w - x), 64, v);
          if (x + 64 > w) tint(ctx, 0, row * 64, x + 64 - w, 64, v);
        }
        seamH(ctx, row * 64, w, 0.5, 0.14);
        for (let col = 0; col < 4; col++) seamV(ctx, (col * 64 + off) % w, row * 64, 64, 0.5, 0.14);
      }
    },
  },
  {
    // Perimeter walls: big sandstone blocks in running bond.
    name: 'wall',
    scale: 4,
    width: 256,
    height: 256,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [136, 120, 100], 16, rng, 5, 5);
      for (let row = 0; row < 4; row++) {
        const off = row % 2 ? 64 : 0;
        for (let col = 0; col < 2; col++) {
          const x = (col * 128 + off) % w;
          const v = (rng() - 0.5) * 0.18;
          tint(ctx, x, row * 64, Math.min(128, w - x), 64, v);
          if (x + 128 > w) tint(ctx, 0, row * 64, x + 128 - w, 64, v);
        }
        // Slight darkening towards the bottom of each course.
        const g = ctx.createLinearGradient(0, row * 64, 0, row * 64 + 64);
        g.addColorStop(0, 'rgba(255,255,255,0.05)');
        g.addColorStop(1, 'rgba(0,0,0,0.1)');
        ctx.fillStyle = g;
        ctx.fillRect(0, row * 64, w, 64);
        seamH(ctx, row * 64, w, 0.5, 0.2);
        for (let col = 0; col < 2; col++) seamV(ctx, (col * 128 + off) % w, row * 64, 64, 0.5, 0.2);
      }
      for (let i = 0; i < 6; i++) stain(ctx, rng() * w, rng() * h, 10 + rng() * 22, 0.12);
    },
  },
  {
    // Upper walls, plinths, ramps: smooth cast-concrete panels.
    name: 'wall2',
    scale: 4,
    width: 256,
    height: 256,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [150, 149, 150], 9, rng, 3, 5);
      for (let py = 0; py < 2; py++) {
        for (let px = 0; px < 2; px++) {
          const x = px * 128;
          const y = py * 128;
          tint(ctx, x, y, 128, 128, (rng() - 0.5) * 0.07);
          // Streaks running down from the top edge.
          for (let i = 0; i < 5; i++) {
            const sx = x + 8 + rng() * 112;
            const g = ctx.createLinearGradient(0, y, 0, y + 50 + rng() * 60);
            g.addColorStop(0, 'rgba(0,0,0,0.14)');
            g.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = g;
            ctx.fillRect(sx, y, 3 + rng() * 5, 120);
          }
          for (const [dx, dy] of [
            [18, 18],
            [110, 18],
            [18, 110],
            [110, 110],
          ]) {
            rivet(ctx, x + dx, y + dy, 3);
          }
        }
      }
      for (let i = 0; i < 2; i++) {
        seamH(ctx, i * 128, w, 0.4, 0.2);
        seamV(ctx, i * 128, 0, h, 0.4, 0.2);
      }
    },
  },
  {
    // Dark brushed metal for edges, belts and caps.
    name: 'trim',
    scale: 2,
    width: 128,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [64, 66, 74], 10, rng, 2, 4, 8);
      for (let band = 0; band < 2; band++) {
        const y = band * 64;
        const g = ctx.createLinearGradient(0, y, 0, y + 64);
        g.addColorStop(0, 'rgba(255,255,255,0.16)');
        g.addColorStop(0.12, 'rgba(255,255,255,0.03)');
        g.addColorStop(0.85, 'rgba(0,0,0,0.05)');
        g.addColorStop(1, 'rgba(0,0,0,0.3)');
        ctx.fillStyle = g;
        ctx.fillRect(0, y, w, 64);
        seamH(ctx, y, w, 0.55, 0.22);
        for (let x = 16; x < w; x += 32) {
          rivet(ctx, x, y + 12);
          rivet(ctx, x, y + 54);
        }
      }
    },
  },
  {
    // Gallery and platform decks: steel plate with raised tread.
    name: 'plate',
    scale: 2,
    width: 128,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [108, 112, 120], 9, rng, 3, 4);
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      for (let y = 0; y < h; y += 8) {
        for (let x = 0; x < w; x += 8) {
          const flip = ((x + y) / 8) % 2 === 0;
          const cx = x + 4;
          const cy = y + 4;
          ctx.strokeStyle = 'rgba(0,0,0,0.3)';
          ctx.beginPath();
          ctx.moveTo(cx - 2.2, cy + (flip ? -2.2 : 2.2) + 1);
          ctx.lineTo(cx + 2.2, cy + (flip ? 2.2 : -2.2) + 1);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(255,255,255,0.22)';
          ctx.beginPath();
          ctx.moveTo(cx - 2.2, cy + (flip ? -2.2 : 2.2));
          ctx.lineTo(cx + 2.2, cy + (flip ? 2.2 : -2.2));
          ctx.stroke();
        }
      }
      for (let i = 0; i < 2; i++) {
        seamH(ctx, i * 64, w, 0.5, 0.2);
        seamV(ctx, i * 64, 0, h, 0.5, 0.2);
      }
      for (let i = 0; i < 4; i++) stain(ctx, rng() * w, rng() * h, 10 + rng() * 16, 0.12);
    },
  },
  {
    // Bridge deck, ramps and stair treads: darker ribbed plate.
    name: 'plate2',
    scale: 2,
    width: 128,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [88, 92, 102], 9, rng, 3, 4);
      for (let y = 0; y < h; y += 16) {
        tint(ctx, 0, y + 5, w, 2, -0.3);
        tint(ctx, 0, y + 7, w, 1, 0.16);
        tint(ctx, 0, y + 12, w, 2, -0.3);
        tint(ctx, 0, y + 14, w, 1, 0.16);
      }
      for (let i = 0; i < 2; i++) seamV(ctx, i * 64, 0, h, 0.55, 0.2);
      seamH(ctx, 0, w, 0.55, 0.2);
      for (let i = 0; i < 4; i++) stain(ctx, rng() * w, rng() * h, 10 + rng() * 16, 0.14);
    },
  },
  {
    // Pillars and columns: fluted concrete.
    name: 'pillar',
    scale: 2,
    width: 128,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [146, 138, 126], 11, rng, 4, 5);
      for (let x = 0; x < w; x += 32) {
        const g = ctx.createLinearGradient(x, 0, x + 32, 0);
        g.addColorStop(0, 'rgba(0,0,0,0.26)');
        g.addColorStop(0.2, 'rgba(0,0,0,0)');
        g.addColorStop(0.75, 'rgba(255,255,255,0.08)');
        g.addColorStop(1, 'rgba(0,0,0,0.22)');
        ctx.fillStyle = g;
        ctx.fillRect(x, 0, 32, h);
      }
      seamH(ctx, 0, w, 0.4, 0.18);
      seamH(ctx, 64, w, 0.25, 0.1);
    },
  },
  {
    // Undersides of slabs: dark coffered concrete.
    name: 'ceil',
    scale: 4,
    width: 128,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [86, 86, 94], 9, rng, 4, 4);
      for (let i = 0; i < 2; i++) {
        tint(ctx, 0, i * 64, w, 6, -0.3);
        tint(ctx, i * 64, 0, 6, h, -0.3);
        tint(ctx, 0, i * 64 + 6, w, 1, 0.14);
        tint(ctx, i * 64 + 6, 0, 1, h, 0.14);
      }
    },
  },
  {
    // Out-of-sight faces.
    name: 'dark',
    scale: 4,
    width: 64,
    height: 64,
    flatLight: 0.5,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [44, 44, 50], 6, rng, 4, 3);
    },
  },
  {
    name: 'hazard',
    scale: 1,
    width: 64,
    height: 64,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [226, 172, 34], 10, rng, 4, 3);
      ctx.fillStyle = 'rgb(34,32,32)';
      for (let i = -2; i < 4; i++) {
        ctx.beginPath();
        ctx.moveTo(i * 32, h);
        ctx.lineTo(i * 32 + 16, h);
        ctx.lineTo(i * 32 + 16 + h, 0);
        ctx.lineTo(i * 32 + h, 0);
        ctx.closePath();
        ctx.fill();
      }
      for (let i = 0; i < 40; i++) {
        ctx.fillStyle = `rgba(0,0,0,${rng() * 0.25})`;
        ctx.fillRect(rng() * w, rng() * h, 1 + rng() * 3, 1 + rng() * 2);
      }
      tint(ctx, 0, 0, w, 2, 0.25);
      tint(ctx, 0, h - 3, w, 3, -0.4);
    },
  },
  {
    name: 'crate',
    scale: 2,
    fit: true,
    width: 128,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [150, 100, 52], 12, rng, 3, 4, 4);
      // Recessed centre panel.
      tint(ctx, 16, 16, w - 32, h - 32, -0.2);
      bevel(ctx, 16, 16, w - 32, h - 32, 2, 0.28);
      // Diagonal brace.
      ctx.lineWidth = 12;
      ctx.strokeStyle = 'rgba(176,122,66,1)';
      ctx.beginPath();
      ctx.moveTo(20, h - 20);
      ctx.lineTo(w - 20, 20);
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.moveTo(26, h - 16);
      ctx.lineTo(w - 14, 26);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.25)';
      ctx.beginPath();
      ctx.moveTo(14, h - 26);
      ctx.lineTo(w - 26, 14);
      ctx.stroke();
      bevel(ctx, 0, 0, w, h, 3, 0.3);
      for (const [x, y] of [
        [8, 8],
        [w - 8, 8],
        [8, h - 8],
        [w - 8, h - 8],
      ]) {
        rivet(ctx, x, y, 3);
      }
      for (let i = 0; i < 5; i++) stain(ctx, rng() * w, rng() * h, 8 + rng() * 14, 0.15);
    },
  },
  {
    name: 'accent_teal',
    scale: 4,
    fit: true,
    width: 256,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [30, 112, 118], 10, rng, 3, 4, 2);
      // Three stepped bars.
      ctx.fillStyle = 'rgba(160,240,236,0.85)';
      ctx.fillRect(28, 34, 130, 14);
      ctx.fillRect(28, 57, 170, 14);
      ctx.fillRect(28, 80, 100, 14);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillRect(28, 48, 130, 2);
      ctx.fillRect(28, 71, 170, 2);
      ctx.fillRect(28, 94, 100, 2);
      tint(ctx, 0, 0, w, 8, -0.35);
      tint(ctx, 0, h - 8, w, 8, -0.35);
      tint(ctx, 0, 0, 8, h, -0.35);
      tint(ctx, w - 8, 0, 8, h, -0.35);
      bevel(ctx, 8, 8, w - 16, h - 16, 2, 0.22);
      for (let x = 16; x < w; x += 32) {
        rivet(ctx, x, 4, 1.8);
        rivet(ctx, x, h - 4, 1.8);
      }
    },
  },
  {
    name: 'accent_orange',
    scale: 4,
    fit: true,
    width: 256,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [196, 98, 34], 11, rng, 3, 4, 2);
      // Chevrons.
      ctx.lineWidth = 13;
      ctx.lineJoin = 'miter';
      for (let i = 0; i < 4; i++) {
        const x = 54 + i * 46;
        ctx.strokeStyle = 'rgba(0,0,0,0.25)';
        ctx.beginPath();
        ctx.moveTo(x + 2, 30);
        ctx.lineTo(x + 32, 66);
        ctx.lineTo(x + 2, 102);
        ctx.stroke();
        ctx.strokeStyle = `rgba(255,222,170,${0.9 - i * 0.16})`;
        ctx.beginPath();
        ctx.moveTo(x, 28);
        ctx.lineTo(x + 30, 64);
        ctx.lineTo(x, 100);
        ctx.stroke();
      }
      tint(ctx, 0, 0, w, 8, -0.4);
      tint(ctx, 0, h - 8, w, 8, -0.4);
      tint(ctx, 0, 0, 8, h, -0.4);
      tint(ctx, w - 8, 0, 8, h, -0.4);
      bevel(ctx, 8, 8, w - 16, h - 16, 2, 0.22);
      for (let x = 16; x < w; x += 32) {
        rivet(ctx, x, 4, 1.8);
        rivet(ctx, x, h - 4, 1.8);
      }
    },
  },
  {
    // Jump pad plate.
    name: 'pad',
    scale: 2,
    fit: true,
    width: 128,
    height: 128,
    draw(ctx, w, h, rng) {
      noiseFill(ctx, w, h, [46, 50, 60], 8, rng, 3, 4);
      const cx = w / 2;
      const cy = h / 2;
      ctx.lineWidth = 6;
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.beginPath();
      ctx.arc(cx, cy, 52, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(90,230,255,0.95)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, 50, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(90,230,255,0.7)';
      ctx.beginPath();
      ctx.arc(cx, cy, 34, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(150,245,255,0.95)';
      ctx.beginPath();
      ctx.moveTo(cx, cy - 20);
      ctx.lineTo(cx + 17, cy + 8);
      ctx.lineTo(cx + 7, cy + 8);
      ctx.lineTo(cx + 7, cy + 20);
      ctx.lineTo(cx - 7, cy + 20);
      ctx.lineTo(cx - 7, cy + 8);
      ctx.lineTo(cx - 17, cy + 8);
      ctx.closePath();
      ctx.fill();
      bevel(ctx, 0, 0, w, h, 3, 0.3);
    },
  },
  {
    name: 'light_warm',
    scale: 1,
    fit: true,
    emissive: 1.5,
    width: 64,
    height: 32,
    draw(ctx, w, h) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgb(255,214,150)');
      g.addColorStop(0.5, 'rgb(255,240,206)');
      g.addColorStop(1, 'rgb(255,196,120)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(80,40,10,0.55)';
      ctx.fillRect(0, 0, w, 2);
      ctx.fillRect(0, h - 2, w, 2);
      ctx.fillRect(0, 0, 2, h);
      ctx.fillRect(w - 2, 0, 2, h);
    },
  },
  {
    name: 'light_cool',
    scale: 1,
    fit: true,
    emissive: 1.5,
    width: 64,
    height: 32,
    draw(ctx, w, h) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgb(120,226,255)');
      g.addColorStop(0.5, 'rgb(214,250,255)');
      g.addColorStop(1, 'rgb(110,214,250)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(10,50,70,0.5)';
      ctx.fillRect(0, 0, w, 2);
      ctx.fillRect(0, h - 2, w, 2);
    },
  },
];

export interface LoadedMaterial {
  def: MaterialDef;
  texture: THREE.CanvasTexture;
}

/** Paint every world texture. Missing names fall back to 'wall'. */
export function createWorldTextures(maxAnisotropy: number): Map<string, LoadedMaterial> {
  const out = new Map<string, LoadedMaterial>();
  MATERIALS.forEach((def, i) => {
    const canvas = document.createElement('canvas');
    canvas.width = def.width;
    canvas.height = def.height;
    const ctx = canvas.getContext('2d')!;
    def.draw(ctx, def.width, def.height, mulberry(1000 + i * 7919));
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = Math.min(8, maxAnisotropy);
    // The world shader works directly in display space, like the engines it imitates.
    texture.colorSpace = THREE.NoColorSpace;
    texture.needsUpdate = true;
    out.set(def.name, { def, texture });
  });
  return out;
}

/** Soft round glow, used by sprites (projectile halos, muzzle flashes). */
export function createGlowTexture(size = 64, core = 0.15): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(core, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.22)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Scorch mark for explosion decals: dark, irregular, fading out at the edge. */
export function createScorchTexture(size = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = mulberry(4242);
  const c = size / 2;
  for (let i = 0; i < 26; i++) {
    const a = rng() * Math.PI * 2;
    const d = rng() * size * 0.2;
    const r = size * (0.12 + rng() * 0.2);
    const x = c + Math.cos(a) * d;
    const y = c + Math.sin(a) * d;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,0.5)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Banded skin for target spheres (equirectangular). */
export function createTargetTexture(accent: string): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const rng = mulberry(77);
  noiseFill(ctx, w, h, [226, 228, 232], 8, rng, 4, 3, 2);
  // Equatorial band in the accent colour, with thin outlines.
  ctx.fillStyle = accent;
  ctx.fillRect(0, 50, w, 28);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(0, 47, w, 3);
  ctx.fillRect(0, 78, w, 3);
  // Vertical panel breaks so spin and travel are readable.
  for (let i = 0; i < 8; i++) {
    const x = i * 32;
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x, 14, 2, 33);
    ctx.fillRect(x + 16, 81, 2, 33);
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.25)';
    ctx.fillRect(x + 4, 56, 24, 16);
  }
  // Dark polar caps.
  ctx.fillStyle = 'rgba(40,42,50,0.9)';
  ctx.fillRect(0, 0, w, 14);
  ctx.fillRect(0, h - 14, w, 14);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** Light brushed metal for the first-person weapons; tinted per part by material colour. */
export function createGunTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = mulberry(909);
  // Mostly plain: fine horizontal brushing with one soft panel line.
  noiseFill(ctx, size, size, [216, 218, 224], 10, rng, 2, 4, 10);
  tint(ctx, 0, 62, size, 2, -0.16);
  tint(ctx, 0, 64, size, 1, 0.12);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  return t;
}
