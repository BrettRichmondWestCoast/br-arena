// Convex-brush collision, in the style of the Quake engines.
//
// The world is a set of convex brushes, each defined by outward-facing planes
// (a point is inside when it is behind every plane). Movement is resolved by
// sweeping an axis-aligned box (the player hull), a sphere, or a point through
// the brushes and returning the fraction of the move that is unobstructed.
//
// This gives exact, tunnelling-free collision at any speed with no physics
// engine, and the same code is cheap enough to run on a server.

import type { Heightfield } from './terrain';
import { type Vec3, vec3 } from './vec';

export const CONTENTS_SOLID = 1; // blocks everything
export const CONTENTS_PLAYERCLIP = 2; // blocks players only (invisible walls)

export const MASK_PLAYER = CONTENTS_SOLID | CONTENTS_PLAYERCLIP;
export const MASK_SHOT = CONTENTS_SOLID;

/** Traces stop this far in front of a surface so the next trace starts outside it. */
export const SURFACE_CLIP_EPSILON = 1 / 256;

export interface BrushPlane {
  nx: number;
  ny: number;
  nz: number;
  d: number;
  /** Material name used when rendering this face. */
  mat: string;
  /** Collision-only plane added so box sweeps behave around non-axial faces. */
  bevel: boolean;
}

export interface BrushFace {
  plane: BrushPlane;
  /** Convex polygon, counter-clockwise when seen from outside the brush. */
  verts: Vec3[];
}

export interface Brush {
  id: number;
  contents: number;
  /** Rendered? Clip brushes are not. */
  visible: boolean;
  /** Blocks light during the lighting bake? */
  castShadow: boolean;
  planes: BrushPlane[];
  faces: BrushFace[];
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export class Trace {
  /** 0..1 — how far along the move we got before hitting something. */
  fraction = 1;
  readonly endpos: Vec3 = vec3();
  /** Surface normal at the impact point (only valid when fraction < 1). */
  readonly normal: Vec3 = vec3();
  /** The start position was inside a brush. */
  startSolid = false;
  /** The whole move was inside a brush. */
  allSolid = false;
  brush: Brush | null = null;
  mat: string | null = null;
}

const ZERO: Vec3 = Object.freeze(vec3()) as Vec3;

export class CollisionWorld {
  readonly brushes: Brush[];
  /** Optional ground surface. Rays and spheres collide with it; box sweeps do not. */
  readonly terrain: Heightfield | null;

  constructor(brushes: readonly Brush[], terrain: Heightfield | null = null) {
    this.brushes = brushes.filter((b) => b.contents !== 0);
    this.terrain = terrain;
  }

  /** Sweep an AABB (mins/maxs relative to the moving origin) from start to end. */
  traceBox(tr: Trace, start: Vec3, end: Vec3, mins: Vec3, maxs: Vec3, mask: number): Trace {
    return this.sweep(tr, start, end, mins, maxs, 0, mask, false);
  }

  /** Sweep a sphere from start to end. */
  traceSphere(tr: Trace, start: Vec3, end: Vec3, radius: number, mask: number): Trace {
    return this.sweep(tr, start, end, ZERO, ZERO, radius, mask, true);
  }

  /** Sweep a point from start to end. */
  traceRay(tr: Trace, start: Vec3, end: Vec3, mask: number): Trace {
    return this.sweep(tr, start, end, ZERO, ZERO, 0, mask, true);
  }

  private sweep(
    tr: Trace,
    start: Vec3,
    end: Vec3,
    mins: Vec3,
    maxs: Vec3,
    radius: number,
    mask: number,
    useTerrain: boolean,
  ): Trace {
    const sx = start.x;
    const sy = start.y;
    const sz = start.z;
    const ex = end.x;
    const ey = end.y;
    const ez = end.z;
    const minx = mins.x;
    const miny = mins.y;
    const minz = mins.z;
    const maxx = maxs.x;
    const maxy = maxs.y;
    const maxz = maxs.z;

    tr.fraction = 1;
    tr.startSolid = false;
    tr.allSolid = false;
    tr.brush = null;
    tr.mat = null;
    tr.normal.x = 0;
    tr.normal.y = 0;
    tr.normal.z = 0;

    // Bounds of the whole swept volume, for a cheap reject per brush.
    const pad = radius + SURFACE_CLIP_EPSILON;
    const bminx = (sx < ex ? sx : ex) + minx - pad;
    const bminy = (sy < ey ? sy : ey) + miny - pad;
    const bminz = (sz < ez ? sz : ez) + minz - pad;
    const bmaxx = (sx > ex ? sx : ex) + maxx + pad;
    const bmaxy = (sy > ey ? sy : ey) + maxy + pad;
    const bmaxz = (sz > ez ? sz : ez) + maxz + pad;

    const brushes = this.brushes;
    for (let bi = 0; bi < brushes.length; bi++) {
      const b = brushes[bi];
      if ((b.contents & mask) === 0) continue;
      if (bminx > b.maxX || bmaxx < b.minX || bminy > b.maxY || bmaxy < b.minY || bminz > b.maxZ || bmaxz < b.minZ) {
        continue;
      }

      // Find the latest time the move crosses a plane going inwards and the
      // earliest time it crosses one going outwards. If enter < leave the move
      // passes through the brush.
      let enter = -1;
      let leave = 1;
      let clip: BrushPlane | null = null;
      let getout = false;
      let startout = false;
      let miss = false;
      const planes = b.planes;
      for (let i = 0; i < planes.length; i++) {
        const p = planes[i];
        // Push the plane out by the extent of the moving volume along its normal.
        const ofs =
          (p.nx < 0 ? maxx : minx) * p.nx + (p.ny < 0 ? maxy : miny) * p.ny + (p.nz < 0 ? maxz : minz) * p.nz;
        const dist = p.d - ofs + radius;
        const d1 = sx * p.nx + sy * p.ny + sz * p.nz - dist;
        const d2 = ex * p.nx + ey * p.ny + ez * p.nz - dist;

        if (d2 > 0) getout = true; // end point is not in solid
        if (d1 > 0) startout = true;

        // Completely in front of this face: cannot touch the brush at all.
        if (d1 > 0 && (d2 >= SURFACE_CLIP_EPSILON || d2 >= d1)) {
          miss = true;
          break;
        }
        // Does not cross the plane: it is irrelevant.
        if (d1 <= 0 && d2 <= 0) continue;

        if (d1 > d2) {
          // entering
          let f = (d1 - SURFACE_CLIP_EPSILON) / (d1 - d2);
          if (f < 0) f = 0;
          if (f > enter) {
            enter = f;
            clip = p;
          }
        } else {
          // leaving
          let f = (d1 + SURFACE_CLIP_EPSILON) / (d1 - d2);
          if (f > 1) f = 1;
          if (f < leave) leave = f;
        }
      }
      if (miss) continue;

      if (!startout) {
        // The start point was inside this brush.
        tr.startSolid = true;
        if (!getout) {
          tr.allSolid = true;
          tr.fraction = 0;
          tr.brush = b;
        }
        continue;
      }

      if (enter < leave && enter > -1 && enter < tr.fraction) {
        if (enter < 0) enter = 0;
        tr.fraction = enter;
        tr.normal.x = clip!.nx;
        tr.normal.y = clip!.ny;
        tr.normal.z = clip!.nz;
        tr.brush = b;
        tr.mat = clip!.mat;
      }
    }

    if (useTerrain && this.terrain) this.terrain.traceRay(tr, start, end, radius);

    const f = tr.fraction;
    if (f === 1) {
      tr.endpos.x = ex;
      tr.endpos.y = ey;
      tr.endpos.z = ez;
    } else {
      tr.endpos.x = sx + (ex - sx) * f;
      tr.endpos.y = sy + (ey - sy) * f;
      tr.endpos.z = sz + (ez - sz) * f;
    }
    return tr;
  }

  /**
   * Fast any-hit test for a point moving from start to end (line of sight,
   * shadow rays). A ray that starts inside a brush and exits it is not counted
   * as blocked by that brush.
   */
  rayBlocked(sx: number, sy: number, sz: number, ex: number, ey: number, ez: number, mask: number): boolean {
    const bminx = sx < ex ? sx : ex;
    const bminy = sy < ey ? sy : ey;
    const bminz = sz < ez ? sz : ez;
    const bmaxx = sx > ex ? sx : ex;
    const bmaxy = sy > ey ? sy : ey;
    const bmaxz = sz > ez ? sz : ez;

    const brushes = this.brushes;
    for (let bi = 0; bi < brushes.length; bi++) {
      const b = brushes[bi];
      if ((b.contents & mask) === 0) continue;
      if (bminx > b.maxX || bmaxx < b.minX || bminy > b.maxY || bmaxy < b.minY || bminz > b.maxZ || bmaxz < b.minZ) {
        continue;
      }
      let enter = -1;
      let leave = 1;
      let getout = false;
      let startout = false;
      let miss = false;
      const planes = b.planes;
      for (let i = 0; i < planes.length; i++) {
        const p = planes[i];
        const d1 = sx * p.nx + sy * p.ny + sz * p.nz - p.d;
        const d2 = ex * p.nx + ey * p.ny + ez * p.nz - p.d;
        if (d2 > 0) getout = true;
        if (d1 > 0) startout = true;
        // Entirely in front of this face: cannot touch the brush.
        if (d1 > 0 && d2 > 0) {
          miss = true;
          break;
        }
        if (d1 <= 0 && d2 <= 0) continue;
        const f = d1 / (d1 - d2);
        if (d1 > d2) {
          if (f > enter) enter = f;
        } else if (f < leave) {
          leave = f;
        }
      }
      if (miss) continue;
      if (!startout) {
        if (!getout) return true;
        continue;
      }
      if (enter < leave && enter > -1) return true;
    }
    return this.terrain !== null && this.terrain.rayBlocked(sx, sy, sz, ex, ey, ez);
  }

  /** Is the point strictly inside a brush (by more than `tolerance`)? */
  pointInSolid(x: number, y: number, z: number, mask: number, tolerance = 0): boolean {
    if (this.terrain && y < this.terrain.height(x, z) - tolerance) return true;
    const brushes = this.brushes;
    for (let bi = 0; bi < brushes.length; bi++) {
      const b = brushes[bi];
      if ((b.contents & mask) === 0) continue;
      if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY || z < b.minZ || z > b.maxZ) continue;
      const planes = b.planes;
      let inside = true;
      for (let i = 0; i < planes.length; i++) {
        const p = planes[i];
        if (x * p.nx + y * p.ny + z * p.nz - p.d > -tolerance) {
          inside = false;
          break;
        }
      }
      if (inside) return true;
    }
    return false;
  }
}

/**
 * Earliest intersection of the segment start→end with a sphere, as a fraction
 * 0..1 of the segment, or -1 for no hit. A segment starting inside the sphere
 * hits at 0.
 */
export function segmentSphere(
  sx: number,
  sy: number,
  sz: number,
  ex: number,
  ey: number,
  ez: number,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
): number {
  const dx = ex - sx;
  const dy = ey - sy;
  const dz = ez - sz;
  const mx = sx - cx;
  const my = sy - cy;
  const mz = sz - cz;
  const c = mx * mx + my * my + mz * mz - radius * radius;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy + dz * dz;
  if (a < 1e-12) return -1;
  const b = mx * dx + my * dy + mz * dz;
  if (b >= 0) return -1; // moving away
  const disc = b * b - a * c;
  if (disc < 0) return -1;
  const t = (-b - Math.sqrt(disc)) / a;
  return t <= 1 ? t : -1;
}
