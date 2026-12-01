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

import {
  ENERGY_MAX,
  type GlideTuning,
  MIN_WALK_NORMAL,
} from './constants';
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
}

export interface GlideInput {
  forward: number;
  right: number;
  yaw: number;
  /** Ski key held. */
  jump: boolean;
  /** Booster key held. */
  duck: boolean;
}

export interface GlideEnv {
  terrain: Heightfield;
  tuning: GlideTuning;
  /** The play area is a disc of this radius about the origin, with a soft wall. */
  playRadius: number;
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

  // --- booster and its energy tank ---
  const boosting = cmd.duck && b.energy > (b.boosting ? 0 : T.boostMinEnergy);
  if (boosting) {
    b.energy -= T.boostDrain * dt;
    if (b.energy < 0) b.energy = 0;
    b.energyDelay = T.energyRegenDelay;
  } else if (cmd.duck) {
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
  b.skiing = false;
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
    if (cmd.jump) {
      // Skiing: no friction at all.
      b.skiing = true;
      if (wish > 0) {
        const sp = Math.hypot(v.x, v.y, v.z);
        if (sp > 0.5) {
          const ux = v.x / sp;
          const uy = v.y / sp;
          const uz = v.z / sp;
          // How much of the steering direction lies along our travel, and across it.
          const along = tx * ux + ty * uy + tz * uz;
          const lx = tx - ux * along;
          const ly = ty - uy * along;
          const lz = tz - uz * along;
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
      push(v, tx, ty, tz, T.airPushSpeed * wish, T.airAccel, dt);
    }
  } else if (!boosting && wish > 0) {
    push(v, wx, 0, wz, T.airPushSpeed * wish, T.airAccel, dt);
  }

  // --- accelerations for the ballistic step ---
  let ax = 0;
  let ay = -T.gravity;
  let az = 0;
  if (boosting) {
    ay += T.boostUp;
    if (wish > 0) {
      // Sideways thrust fades out as you reach speed in that direction, so
      // the booster steers and brakes at any speed but is not an engine.
      let k = 1 - (v.x * wx + v.z * wz) / T.boostLateralMaxSpeed;
      k = k < 0 ? 0 : k > 1 ? 1 : k;
      ax += wx * T.boostLateral * k * wish;
      az += wz * T.boostLateral * k * wish;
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
  const r = Math.hypot(o.x, o.z);
  b.outOfBounds = r > env.playRadius;
  if (b.outOfBounds) {
    const ux = o.x / r;
    const uz = o.z / r;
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
  const px = o.x + v.x * dt + ax * half;
  const py = o.y + v.y * dt + ay * half;
  const pz = o.z + v.z * dt + az * half;
  v.x += ax * dt;
  v.y += ay * dt;
  v.z += az * dt;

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
    if (wasGround) {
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
    } else if (env.emit) {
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
