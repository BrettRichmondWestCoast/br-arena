// Glide movement: skiing and boosting over terrain.
//
// The feel being chased is the momentum game of the Tribes series. On the
// ground you can hover-walk slowly with friction, or hold the ski key and the
// friction vanishes: the slope does the accelerating, and speed you build on
// the way down carries you up the next rise. The booster burns a limited
// energy tank to push you upwards (and a little sideways), which is how you
// crest hills without paying back all your speed, and how you fly.
//
// A body is a point riding the terrain surface; the visible orb and the eye
// float a fixed height above it. Each tick takes the ballistic step the body
// would make in free flight and then asks one question: did that end up under
// the ground? If so the body is in contact and its velocity is turned along
// the surface; if not it is airborne. Leaving the ground over a crest and
// sticking through a dip both fall out of that single test.

import { ENERGY_MAX, type GlideTuning, MIN_WALK_NORMAL } from './constants';
import type { Heightfield, SurfaceSample } from './terrain';
import type { GameEvent } from './types';
import type { Vec3 } from './vec';

/** The parts of a player (or a bot) that glide movement reads and writes. */
export interface GlideBody {
  /** Contact point: on the surface when grounded. */
  origin: Vec3;
  velocity: Vec3;
  onGround: boolean;
  groundNormal: Vec3;
  energy: number;
  energyDelay: number;
  boosting: boolean;
  skiing: boolean;
  outOfBounds: boolean;
  /**
   * Set by anything outside this module that changes the velocity (an
   * explosion, say). The next tick then treats what the ground takes out of
   * it as an impact rather than as the surface turning a slide.
   */
  jolted: boolean;
}

export interface GlideInput {
  forward: number;
  right: number;
  yaw: number;
  /** Ski key held. */
  ski: boolean;
  /** Booster key held. */
  boost: boolean;
}

export interface GlideEnv {
  terrain: Heightfield;
  tuning: GlideTuning;
  /** The play area is a disc of this radius about the origin, with a soft wall. */
  playRadius: number;
  /** Boosters fade out over the last stretch below this height. */
  ceiling: number;
  /** Receives 'land' events. Omit for bodies nobody needs to hear about. */
  emit?: (e: GameEvent) => void;
}

/** Below this speed, friction brings a walking body to a dead stop. */
const STOP_SPEED = 3;
/** Soft boundary: push per metre past the edge, and its ceiling (m/s^2). */
const BOUNDS_SPRING = 1.4;
const BOUNDS_MAX_PUSH = 70;
/** Fraction of outward speed removed per second while out of bounds. */
const BOUNDS_DAMPING = 2.5;
/** Nothing gets further than this past the edge, whatever it does. */
const BOUNDS_HARD_MARGIN = 60;
/** Booster lift fades to nothing over this many metres below the ceiling. */
const CEILING_FADE = 80;
/** How far momentum can carry a body above the ceiling. */
const CEILING_MARGIN = 100;
/**
 * In continuous contact the surface turns the velocity without taking speed.
 * Past this ratio of into-surface to along-surface speed in a single tick the
 * turn is too sharp to count as sliding and is treated as an impact instead.
 */
const MAX_REDIRECT_RATIO = 0.35;

const surf: SurfaceSample = { y: 0, nx: 0, ny: 1, nz: 0 };

/** Add speed along a unit direction, up to `wishspeed` measured along it. */
function push(v: Vec3, dx: number, dy: number, dz: number, wishspeed: number, accel: number, dt: number): void {
  const add = wishspeed - (v.x * dx + v.y * dy + v.z * dz);
  if (add <= 0) return;
  let a = accel * dt;
  if (a > add) a = add;
  v.x += dx * a;
  v.y += dy * a;
  v.z += dz * a;
}

/** Put a body on the ground at (x, z), at rest. */
export function placeOnTerrain(b: GlideBody, terrain: Heightfield, x: number, z: number): void {
  terrain.sample(x, z, surf);
  b.origin.x = x;
  b.origin.y = surf.y;
  b.origin.z = z;
  b.velocity.x = 0;
  b.velocity.y = 0;
  b.velocity.z = 0;
  b.onGround = true;
  b.groundNormal.x = surf.nx;
  b.groundNormal.y = surf.ny;
  b.groundNormal.z = surf.nz;
  b.boosting = false;
  b.skiing = false;
  b.outOfBounds = false;
  b.jolted = false;
}

/** Scale the horizontal part of a velocity back to `limit` if it has grown past it. */
function capHorizontal(v: Vec3, limit: number): void {
  const h = Math.hypot(v.x, v.z);
  if (h > limit && h > 1e-9) {
    const k = limit / h;
    v.x *= k;
    v.z *= k;
  }
}

/** Advance one body by one tick. */
export function glideMove(b: GlideBody, cmd: GlideInput, dt: number, env: GlideEnv): void {
  const T = env.tuning;
  const o = b.origin;
  const v = b.velocity;

  // Horizontal steering direction from the view yaw and movement keys.
  const sy = Math.sin(cmd.yaw);
  const cy = Math.cos(cmd.yaw);
  let wx = -sy * cmd.forward + cy * cmd.right;
  let wz = -cy * cmd.forward - sy * cmd.right;
  const wl = Math.hypot(wx, wz);
  let wish = Math.hypot(cmd.forward, cmd.right);
  if (wish > 1) wish = 1;
  if (wl > 1e-6) {
    wx /= wl;
    wz /= wl;
  } else {
    wish = 0;
  }

  // Past the edge of the play area nothing you do can take you further out:
  // only the part of your steering that points along the edge or back in counts.
  const r = Math.hypot(o.x, o.z);
  b.outOfBounds = r > env.playRadius;
  let ux = 0;
  let uz = 0;
  if (b.outOfBounds) {
    ux = o.x / r;
    uz = o.z / r;
    const out = wx * ux + wz * uz;
    if (out > 0 && wish > 0) {
      wx -= ux * out;
      wz -= uz * out;
      const l = Math.hypot(wx, wz);
      if (l > 1e-6) {
        wish *= l;
        wx /= l;
        wz /= l;
      } else {
        wish = 0;
      }
    }
  }

  // --- booster and its energy tank ---
  const boosting = cmd.boost && b.energy > (b.boosting ? 0 : T.boostMinEnergy);
  if (boosting) {
    b.energy -= T.boostDrain * dt;
    if (b.energy < 0) b.energy = 0;
    b.energyDelay = T.energyRegenDelay;
  } else if (cmd.boost) {
    // Key held on an empty tank: nothing comes back until you let go, so the
    // booster can't sputter on and off as it refills.
  } else if (b.energyDelay > 0) {
    b.energyDelay -= dt;
  } else if (b.energy < ENERGY_MAX) {
    b.energy += T.energyRegen * dt;
    if (b.energy > ENERGY_MAX) b.energy = ENERGY_MAX;
  }
  b.boosting = boosting;

  // --- forces that act through the ground: friction, walking, ski steering ---
  const wasGround = b.onGround;
  const jolted = b.jolted;
  b.jolted = false;
  b.skiing = false;
  /** Hover-walking on ground you can stand on: the hover holds you against the slope. */
  let holding = false;
  if (wasGround) {
    const n = b.groundNormal;
    // Steering direction laid onto the slope.
    let tx = 0;
    let ty = 0;
    let tz = 0;
    if (wish > 0) {
      const d = wx * n.x + wz * n.z;
      tx = wx - n.x * d;
      ty = -n.y * d;
      tz = wz - n.z * d;
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
    }
    if (cmd.ski) {
      // Skiing: no friction at all.
      b.skiing = true;
      if (wish > 0) {
        const sp = Math.hypot(v.x, v.y, v.z);
        if (sp > 0.5) {
          const vx = v.x / sp;
          const vy = v.y / sp;
          const vz = v.z / sp;
          // How much of the steering direction lies along our travel, and across it.
          const along = tx * vx + ty * vy + tz * vz;
          const lx = tx - vx * along;
          const ly = ty - vy * along;
          const lz = tz - vz * along;
          const across = Math.hypot(lx, ly, lz);
          if (across > 1e-4) {
            // Carve: swing the velocity towards where we are steering without
            // changing its size, like an edge biting. The faster you go, the
            // wider the arc.
            let turn = (T.skiTurn * across * wish * dt) / Math.max(sp, T.skiPushSpeed);
            const want = Math.atan2(across, along);
            if (turn > want) turn = want;
            const c = Math.cos(turn);
            const k = (Math.sin(turn) * sp) / across;
            v.x = v.x * c + lx * k;
            v.y = v.y * c + ly * k;
            v.z = v.z * c + lz * k;
          }
          if (along < -0.2) {
            // Steering against the direction of travel: scrub speed.
            let k = 1 - (T.skiBrake * -along * wish * dt) / sp;
            if (k < 0) k = 0;
            v.x *= k;
            v.y *= k;
            v.z *= k;
          }
        }
        // A push to get you moving: brisk on the flat or downhill, but fading
        // to almost nothing against a slope, so climbing takes momentum or
        // the booster. It stops helping once you are up to speed, so weaving
        // from side to side is never a way to manufacture momentum.
        if (sp < T.skiPushSpeed) {
          const uphill = ty < 0.02 ? 0 : ty > 0.14 ? 1 : (ty - 0.02) / 0.12;
          const accel = T.skiStartAccel + (T.skiAccel - T.skiStartAccel) * uphill * uphill * (3 - 2 * uphill);
          push(v, tx, ty, tz, T.skiPushSpeed * wish, accel, dt);
        }
      }
    } else if (n.y >= MIN_WALK_NORMAL) {
      // Hover-walking: friction, which is also what stops you when you let go of ski.
      holding = true;
      const speed = Math.hypot(v.x, v.y, v.z);
      if (speed > 0) {
        const control = speed < STOP_SPEED ? STOP_SPEED : speed;
        let k = speed - control * T.groundFriction * dt;
        if (k < 0) k = 0;
        k /= speed;
        v.x *= k;
        v.y *= k;
        v.z *= k;
      }
      if (wish > 0) push(v, tx, ty, tz, T.runSpeed * wish, T.groundAccel, dt);
    } else if (wish > 0) {
      // Too steep to stand on: you slide, with only a little say in where.
      const before = Math.hypot(v.x, v.y, v.z);
      push(v, tx, ty, tz, T.airPushSpeed * wish, T.airAccel, dt);
      const after = Math.hypot(v.x, v.y, v.z);
      const limit = Math.max(before, T.airPushSpeed);
      if (after > limit) {
        const k = limit / after;
        v.x *= k;
        v.y *= k;
        v.z *= k;
      }
    }
  } else if (wish > 0) {
    if (!boosting) {
      // Steering in the air turns you a little and can slow you, and gets
      // you moving from a standstill, without adding to speed you already have.
      const before = Math.hypot(v.x, v.z);
      const a = T.airAccel * wish * dt;
      v.x += wx * a;
      v.z += wz * a;
      capHorizontal(v, Math.max(before, T.airPushSpeed));
    }
    // Air strafing, as in Quake. You are pushed towards where you are
    // steering whenever you have next to no speed that way: nothing
    // happens steering along your travel, but steer across it while turning
    // the view the same way and the push keeps landing, so your path bends
    // round with the mouse, and picks up a little speed as it goes.
    push(v, wx, 0, wz, T.airStrafeSpeed * wish, T.airStrafeAccel, dt);
  }

  // --- accelerations for the ballistic step ---
  let ax = 0;
  let ay = -T.gravity;
  let az = 0;
  // A change of velocity that is not also a change of path this tick.
  let hx = 0;
  let hy = 0;
  let hz = 0;
  if (holding) {
    // The hover cancels the part of gravity that pulls along the slope, so
    // standing still on a hillside means staying put. Skiing is what lets
    // gravity in. (Gravity still presses the body onto the ground.)
    const n = b.groundNormal;
    const g = T.gravity;
    hx = -g * n.y * n.x;
    hy = g * (1 - n.y * n.y);
    hz = -g * n.y * n.z;
  }
  if (boosting) {
    // Lift, fading out below the roof of the arena.
    const headroom = (env.ceiling - o.y) / CEILING_FADE;
    // Full lift close to the ground, where it carries you up a slope; less
    // and less the higher above it you are, until it cannot hold you up.
    const high = T.boostHigh * T.gravity;
    let lift = T.boostUp;
    if (lift > high) {
      const up = (o.y - env.terrain.height(o.x, o.z) - T.boostNear) / (T.boostFar - T.boostNear);
      if (up > 0) lift = up >= 1 ? high : lift + (high - lift) * up;
    }
    ay += lift * (headroom >= 1 ? 1 : headroom > 0 ? headroom : 0);
    if (wish > 0) {
      // Sideways thrust turns you and brakes you at any speed, and gets you
      // moving when you are slow, but never takes you past the speed you
      // already had: the booster is not an engine.
      const lat = T.boostLateral * wish * dt;
      let nx = v.x + wx * lat;
      let nz = v.z + wz * lat;
      const limit = Math.max(Math.hypot(v.x, v.z), T.boostLateralMaxSpeed);
      const h = Math.hypot(nx, nz);
      if (h > limit) {
        nx *= limit / h;
        nz *= limit / h;
      }
      ax += (nx - v.x) / dt;
      az += (nz - v.z) / dt;
    }
  }
  const speed = Math.hypot(v.x, v.y, v.z);
  if (speed > 1e-6) {
    const d = T.drag * speed;
    ax -= v.x * d;
    ay -= v.y * d;
    az -= v.z * d;
  }

  // Soft wall around the play area.
  if (b.outOfBounds) {
    let p = (r - env.playRadius) * BOUNDS_SPRING;
    if (p > BOUNDS_MAX_PUSH) p = BOUNDS_MAX_PUSH;
    ax -= ux * p;
    az -= uz * p;
    const outward = v.x * ux + v.z * uz;
    if (outward > 0) {
      let k = BOUNDS_DAMPING * dt;
      if (k > 1) k = 1;
      v.x -= ux * outward * k;
      v.z -= uz * outward * k;
    }
  }

  // --- the ballistic step (exact for constant acceleration) ---
  const half = 0.5 * dt * dt;
  let px = o.x + v.x * dt + ax * half;
  let py = o.y + v.y * dt + ay * half;
  let pz = o.z + v.z * dt + az * half;
  ax += hx;
  ay += hy;
  az += hz;
  v.x += ax * dt;
  v.y += ay * dt;
  v.z += az * dt;

  // The roof: momentum can carry you a little past where the booster gives out, and no further.
  const roof = env.ceiling + CEILING_MARGIN;
  if (py > roof) {
    py = roof;
    if (v.y > 0) v.y = 0;
  }

  // ...and a hard stop a little way beyond the soft wall, for anything it could not turn.
  const hard = env.playRadius + BOUNDS_HARD_MARGIN;
  const pr = Math.hypot(px, pz);
  if (pr > hard) {
    const nx = px / pr;
    const nz = pz / pr;
    px = nx * hard;
    pz = nz * hard;
    const outward = v.x * nx + v.z * nz;
    if (outward > 0) {
      v.x -= nx * outward;
      v.z -= nz * outward;
    }
  }

  env.terrain.sample(px, pz, surf);
  o.x = px;
  o.z = pz;
  if (py > surf.y) {
    // Clear of the ground.
    o.y = py;
    b.onGround = false;
    return;
  }

  // In contact: sit on the surface and take out the velocity going into it.
  o.y = surf.y;
  const nx = surf.nx;
  const ny = surf.ny;
  const nz = surf.nz;
  const vn = v.x * nx + v.y * ny + v.z * nz;
  if (vn < 0) {
    v.x -= nx * vn;
    v.y -= ny * vn;
    v.z -= nz * vn;
    if (wasGround && !jolted) {
      // Sliding. Part of `vn` is just this tick's gravity pressing into the
      // slope, which the ground rightly cancels. The rest is there because
      // the surface curved under us since the last tick (up into our path in
      // a dip, away from it over a rise). A frictionless surface turns that
      // momentum; it does not absorb it. So give that part back as speed.
      const turned = vn - (ax * nx + ay * ny + az * nz) * dt;
      const along2 = v.x * v.x + v.y * v.y + v.z * v.z;
      if (along2 > 1e-8 && turned * turned < MAX_REDIRECT_RATIO * MAX_REDIRECT_RATIO * along2) {
        const k = Math.sqrt(1 + (turned * turned) / along2);
        v.x *= k;
        v.y *= k;
        v.z *= k;
      }
    } else if (!wasGround && env.emit) {
      // Touchdown: whatever was aimed into the ground is gone. Landing on a
      // slope that matches your path is how you keep your speed.
      env.emit({ type: 'land', speed: -vn });
    }
  }
  b.onGround = true;
  b.groundNormal.x = nx;
  b.groundNormal.y = ny;
  b.groundNormal.z = nz;
}
