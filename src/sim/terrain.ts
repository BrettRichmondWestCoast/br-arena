// Heightfield terrain.
//
// A square grid of heights, read back through bicubic (Catmull-Rom)
// interpolation so the surface and its slope are continuous everywhere. That
// matters for skiing: a faceted surface would bleed a little speed at every
// crease. Rendering uses the same grid, so what you see is what you ride.
//
// The ground can also give way from the outside in (battle royale): beyond
// `collapseRadius` of the centre it has sunk, a little just past the edge and
// by the full `collapseDepth` a short way further out. Everything here that
// answers a question about the surface answers it for the surface as it now
// is, and the renderer applies the same formula to the same numbers.

import type { Trace } from './collision';
import type { Vec3 } from './vec';

export interface SurfaceSample {
  /** Height of the surface. */
  y: number;
  /** Unit normal of the surface. */
  nx: number;
  ny: number;
  nz: number;
}

/**
 * The shape of the drop at the edge of collapsed ground. Wide enough that
 * the coarser levels of the ground mesh, far from the camera, can still
 * follow it without gaps opening between them.
 */
export const COLLAPSE_WIDTH = 120;
export const COLLAPSE_DEPTH = 300;

export class Heightfield {
  /** Cells per side; there are (cells + 1)^2 height samples. */
  readonly cells: number;
  /** Metres per cell. */
  readonly cellSize: number;
  /** World coordinate of sample (0, 0); the field is centred on the origin. */
  readonly origin: number;
  readonly heights: Float32Array;
  readonly minY: number;
  readonly maxY: number;
  /** The ground further than this from the centre has fallen away (Infinity: none has). */
  collapseRadius = Infinity;
  /** How far beyond that edge the ground takes to reach its full drop, and how deep that is. */
  collapseWidth = COLLAPSE_WIDTH;
  collapseDepth = COLLAPSE_DEPTH;
  private readonly stride: number;

  constructor(cells: number, cellSize: number, heights: Float32Array) {
    if (heights.length !== (cells + 1) * (cells + 1)) throw new Error('heightfield size mismatch');
    this.cells = cells;
    this.cellSize = cellSize;
    this.origin = (-cells * cellSize) / 2;
    this.heights = heights;
    this.stride = cells + 1;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < heights.length; i++) {
      const h = heights[i];
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
    this.minY = lo;
    this.maxY = hi;
  }

  /** Half the side length: the field spans [-extent, extent] on X and Z. */
  get extent(): number {
    return -this.origin;
  }

  /** Raw grid sample, clamped at the edges. */
  at(i: number, j: number): number {
    const n = this.cells;
    const ci = i < 0 ? 0 : i > n ? n : i;
    const cj = j < 0 ? 0 : j > n ? n : j;
    return this.heights[cj * this.stride + ci];
  }

  /** How far the ground at a world position has sunk from where it was built. */
  sunk(x: number, z: number): number {
    const R = this.collapseRadius;
    const r2 = x * x + z * z;
    if (r2 <= R * R) return 0;
    const k = (Math.sqrt(r2) - R) / this.collapseWidth;
    return k >= 1 ? this.collapseDepth : this.collapseDepth * k * k * (3 - 2 * k);
  }

  /** Height of the surface at a world position. */
  height(x: number, z: number): number {
    const h = this.built(x, z);
    return this.collapseRadius === Infinity ? h : h - this.sunk(x, z);
  }

  /** Height of the surface as it was built, whatever has happened to it since. */
  built(x: number, z: number): number {
    const gx = (x - this.origin) / this.cellSize;
    const gz = (z - this.origin) / this.cellSize;
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const tx = gx - i;
    const tz = gz - j;
    // Catmull-Rom weights along X and Z.
    const tx2 = tx * tx;
    const tx3 = tx2 * tx;
    const ax = -0.5 * tx3 + tx2 - 0.5 * tx;
    const bx = 1.5 * tx3 - 2.5 * tx2 + 1;
    const cx = -1.5 * tx3 + 2 * tx2 + 0.5 * tx;
    const dx = 0.5 * tx3 - 0.5 * tx2;
    const tz2 = tz * tz;
    const tz3 = tz2 * tz;
    const az = -0.5 * tz3 + tz2 - 0.5 * tz;
    const bz = 1.5 * tz3 - 2.5 * tz2 + 1;
    const cz = -1.5 * tz3 + 2 * tz2 + 0.5 * tz;
    const dz = 0.5 * tz3 - 0.5 * tz2;

    const n = this.cells;
    if (i >= 1 && j >= 1 && i < n - 1 && j < n - 1) {
      // Interior: read the 4x4 neighbourhood directly.
      const h = this.heights;
      const s = this.stride;
      let k = (j - 1) * s + i - 1;
      const r0 = ax * h[k] + bx * h[k + 1] + cx * h[k + 2] + dx * h[k + 3];
      k += s;
      const r1 = ax * h[k] + bx * h[k + 1] + cx * h[k + 2] + dx * h[k + 3];
      k += s;
      const r2 = ax * h[k] + bx * h[k + 1] + cx * h[k + 2] + dx * h[k + 3];
      k += s;
      const r3 = ax * h[k] + bx * h[k + 1] + cx * h[k + 2] + dx * h[k + 3];
      return az * r0 + bz * r1 + cz * r2 + dz * r3;
    }
    let out = 0;
    for (let m = 0; m < 4; m++) {
      const jj = j - 1 + m;
      const row = ax * this.at(i - 1, jj) + bx * this.at(i, jj) + cx * this.at(i + 1, jj) + dx * this.at(i + 2, jj);
      out += (m === 0 ? az : m === 1 ? bz : m === 2 ? cz : dz) * row;
    }
    return out;
  }

  /** Height and unit normal at a world position. */
  sample(x: number, z: number, out: SurfaceSample): SurfaceSample {
    const inv = 1 / this.cellSize;
    const gx = (x - this.origin) * inv;
    const gz = (z - this.origin) * inv;
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const tx = gx - i;
    const tz = gz - j;
    const tx2 = tx * tx;
    const tx3 = tx2 * tx;
    const tz2 = tz * tz;
    const tz3 = tz2 * tz;
    // Catmull-Rom weights and their derivatives, along X then Z.
    const x0 = -0.5 * tx3 + tx2 - 0.5 * tx;
    const x1 = 1.5 * tx3 - 2.5 * tx2 + 1;
    const x2 = -1.5 * tx3 + 2 * tx2 + 0.5 * tx;
    const x3 = 0.5 * tx3 - 0.5 * tx2;
    const dx0 = -1.5 * tx2 + 2 * tx - 0.5;
    const dx1 = 4.5 * tx2 - 5 * tx;
    const dx2 = -4.5 * tx2 + 4 * tx + 0.5;
    const dx3 = 1.5 * tx2 - tx;
    const z0 = -0.5 * tz3 + tz2 - 0.5 * tz;
    const z1 = 1.5 * tz3 - 2.5 * tz2 + 1;
    const z2 = -1.5 * tz3 + 2 * tz2 + 0.5 * tz;
    const z3 = 0.5 * tz3 - 0.5 * tz2;
    const dz0 = -1.5 * tz2 + 2 * tz - 0.5;
    const dz1 = 4.5 * tz2 - 5 * tz;
    const dz2 = -4.5 * tz2 + 4 * tz + 0.5;
    const dz3 = 1.5 * tz2 - tz;

    let h = 0;
    let hx = 0;
    let hz = 0;
    for (let m = 0; m < 4; m++) {
      const jj = j - 1 + m;
      const h0 = this.at(i - 1, jj);
      const h1 = this.at(i, jj);
      const h2 = this.at(i + 1, jj);
      const h3 = this.at(i + 2, jj);
      const row = x0 * h0 + x1 * h1 + x2 * h2 + x3 * h3;
      const drow = dx0 * h0 + dx1 * h1 + dx2 * h2 + dx3 * h3;
      const wz = m === 0 ? z0 : m === 1 ? z1 : m === 2 ? z2 : z3;
      const dwz = m === 0 ? dz0 : m === 1 ? dz1 : m === 2 ? dz2 : dz3;
      h += wz * row;
      hx += wz * drow;
      hz += dwz * row;
    }
    hx *= inv;
    hz *= inv;
    const R = this.collapseRadius;
    const r2 = x * x + z * z;
    if (r2 > R * R) {
      // Past the edge: lower, and (on the way down) tilted outwards.
      const r = Math.sqrt(r2);
      const k = (r - R) / this.collapseWidth;
      if (k >= 1) {
        h -= this.collapseDepth;
      } else {
        h -= this.collapseDepth * k * k * (3 - 2 * k);
        const slope = (this.collapseDepth * 6 * k * (1 - k)) / (this.collapseWidth * r);
        hx -= slope * x;
        hz -= slope * z;
      }
    }
    // Normal of y = h(x, z) is (-dh/dx, 1, -dh/dz), normalised.
    const l = 1 / Math.sqrt(hx * hx + 1 + hz * hz);
    out.y = h;
    out.nx = -hx * l;
    out.ny = l;
    out.nz = -hz * l;
    return out;
  }

  /**
   * Sweep a point (or, approximately, a sphere of the given radius) along a
   * segment and report where it first meets the ground.
   */
  traceRay(tr: Trace, start: Vec3, end: Vec3, radius = 0): Trace {
    const f = this.firstContact(tr, start, end, radius);
    tr.fraction = f;
    tr.endpos.x = start.x + (end.x - start.x) * f;
    tr.endpos.y = start.y + (end.y - start.y) * f;
    tr.endpos.z = start.z + (end.z - start.z) * f;
    return tr;
  }

  /** Fraction of the segment travelled before touching the ground (1 for a clear run). Fills in the normal. */
  private firstContact(tr: Trace, start: Vec3, end: Vec3, radius: number): number {
    tr.startSolid = false;
    tr.normal.x = 0;
    tr.normal.y = 0;
    tr.normal.z = 0;
    const sx = start.x;
    const sy = start.y - radius;
    const sz = start.z;
    const ex = end.x;
    const ey = end.y - radius;
    const ez = end.z;
    // Entirely above the highest point of the terrain: cannot hit.
    if (sy > this.maxY && ey > this.maxY) return 1;

    const dx = ex - sx;
    const dy = ey - sy;
    const dz = ez - sz;
    const d0 = sy - this.height(sx, sz);
    if (d0 <= 0) {
      // Started at or under the surface.
      this.sample(sx, sz, scratch);
      tr.startSolid = d0 < -0.01;
      tr.normal.x = scratch.nx;
      tr.normal.y = scratch.ny;
      tr.normal.z = scratch.nz;
      return 0;
    }
    // Step no further than half a cell across the ground so no hill is skipped.
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (this.cellSize * 0.5)));
    let prevT = 0;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      if (sy + dy * t - this.height(sx + dx * t, sz + dz * t) <= 0) {
        // Crossed the surface between prevT and t: bisect for the crossing.
        let lo = prevT;
        let hi = t;
        for (let k = 0; k < 10; k++) {
          const mid = (lo + hi) * 0.5;
          if (sy + dy * mid - this.height(sx + dx * mid, sz + dz * mid) > 0) lo = mid;
          else hi = mid;
        }
        this.sample(sx + dx * lo, sz + dz * lo, scratch);
        tr.normal.x = scratch.nx;
        tr.normal.y = scratch.ny;
        tr.normal.z = scratch.nz;
        return lo;
      }
      prevT = t;
    }
    return 1;
  }

  /** Does the segment pass under the surface anywhere? */
  rayBlocked(sx: number, sy: number, sz: number, ex: number, ey: number, ez: number): boolean {
    if (sy > this.maxY && ey > this.maxY) return false;
    const dx = ex - sx;
    const dy = ey - sy;
    const dz = ez - sz;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (this.cellSize * 0.5)));
    // The end points themselves are allowed to rest on the surface.
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (sy + dy * t < this.height(sx + dx * t, sz + dz * t)) return true;
    }
    return false;
  }
}

const scratch: SurfaceSample = { y: 0, nx: 0, ny: 1, nz: 0 };

// --- deterministic noise for building terrain ----------------------------------

/** Integer lattice hash to [0, 1). Pure arithmetic, so it gives the same field on any machine. */
function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1]. */
export function noise2(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  // Quintic fade: continuous second derivative, so no visible lattice creases.
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/** Fractal noise in roughly [0, 1]. */
export function fbm2(x: number, z: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  let fx = x;
  let fz = z;
  for (let o = 0; o < octaves; o++) {
    sum += noise2(fx, fz, seed + o * 101) * amp;
    total += amp;
    amp *= 0.5;
    // Rotate each octave so their lattices don't line up.
    const rx = fx * 1.6 - fz * 1.2;
    fz = fx * 1.2 + fz * 1.6;
    fx = rx;
  }
  return sum / total;
}
