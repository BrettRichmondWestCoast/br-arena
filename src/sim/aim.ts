// Aiming a projectile at something that is moving.

import type { Vec3 } from './vec';

/**
 * Where to aim so that a shot of the given speed, fired now from `from`,
 * meets a target that is now at `at` and moving at `vel`. `vel` should be
 * relative to whatever velocity the shot inherits from its shooter. `drop`
 * is the downward acceleration to assume for the target (gravity if it is in
 * the air, zero if it is on the ground).
 *
 * Writes the point to aim at into `out` and returns the time of flight. The
 * prediction is a straight extrapolation: anything that changes course after
 * the shot is fired will not be where this says.
 */
export function leadTarget(from: Vec3, at: Vec3, vel: Vec3, speed: number, drop: number, out: Vec3): number {
  let t = Math.hypot(at.x - from.x, at.y - from.y, at.z - from.z) / speed;
  // The flight time depends on where the target will be, which depends on
  // the flight time: a few rounds of substitution settles it.
  for (let i = 0; i < 5; i++) {
    out.x = at.x + vel.x * t;
    out.y = at.y + vel.y * t - 0.5 * drop * t * t;
    out.z = at.z + vel.z * t;
    t = Math.hypot(out.x - from.x, out.y - from.y, out.z - from.z) / speed;
  }
  return t;
}
