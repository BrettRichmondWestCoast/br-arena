// The small pieces of collision that are not the ground itself: the record a
// sweep reports into, and a moving point against a sphere. The ground is the
// heightfield in terrain.ts, which does its own sweeps.

import { type Vec3, vec3 } from './vec';

export class Trace {
  /** 0..1 — how far along the move we got before hitting something. */
  fraction = 1;
  readonly endpos: Vec3 = vec3();
  /** Surface normal at the impact point (only valid when fraction < 1). */
  readonly normal: Vec3 = vec3();
  /** The move began under the surface. */
  startSolid = false;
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
