// The other orbs in the world.
//
//   floater  - glides around a closed path (through the air, or hugging terrain)
//   sentry   - small and nearly still: a precision target
//   skier    - a bot that skis and boosts over terrain with the same movement
//              code as the player, so it moves the way an opponent would. It
//              is a player in every way that matters: it has a player's
//              health, it goes after whoever the world tells it to (its
//              `prey`), and in a battle royale it has lives to lose.

import { ENERGY_MAX, GLIDE_HOVER, KNOCKBACK_PER_POINT } from './constants';
import { type GlideBody, type GlideEnv, type GlideInput, glideMove, placeOnTerrain } from './glide';
import type { Rng } from './rng';
import { NOBODY, type UserCmd, W_ROCKET, type WeaponId } from './types';
import { type Vec3, vcopy, vec3, vma, vset } from './vec';

export type TargetKind = 'floater' | 'sentry' | 'skier';

export interface TargetDef {
  kind: TargetKind;
  radius: number;
  health: number;
  /** floater: travel speed (m/s). */
  speed?: number;
  /** floater: control points of a closed loop. */
  path?: Vec3[];
  /** skier: where it first appears. */
  home?: Vec3;
  /** sentry: rest position and bob height. */
  pos?: Vec3;
  bob?: number;
}

/** What a target needs to know about the world to move for one tick. */
export interface TargetCtx {
  dt: number;
  time: number;
  rng: Rng;
  /** Multiplier on how fast targets travel. */
  speedScale: number;
  glide: GlideEnv;
  /**
   * Skiers keep within this distance of the centre of the map: the play
   * area, or in a battle royale the ground that is not about to fall away.
   */
  safeRadius: number;
}

export interface Target {
  id: number;
  def: TargetDef;
  kind: TargetKind;
  radius: number;
  maxHealth: number;
  health: number;
  alive: boolean;
  /** Simulation time at which a dead target comes back. */
  respawnAt: number;
  /** Simulation time it last (re)spawned, for the spawn-in effect. */
  spawnTime: number;
  /** When it was last hurt, who by (PLAYER, a target id, or NOBODY) and what with. */
  lastHitTime: number;
  lastHitBy: number;
  lastHitWeapon: WeaponId;
  /** Battle royale: extra lives in hand, and whether it has been knocked out for good. */
  lives: number;
  out: boolean;
  /** Simulation time until which its shots do double damage (a pickup). */
  damageUntil: number;
  /** skier: something worth going out of its way for, and where. */
  seek: boolean;
  seekX: number;
  seekZ: number;
  pos: Vec3;
  /** Position at the previous tick, for render interpolation. */
  prev: Vec3;
  vel: Vec3;

  // --- behaviour state ---
  /** floater: distance along the path. */
  s: number;
  /** floater: sampled path. */
  pathPts: Vec3[];
  pathCum: number[];
  pathLen: number;
  pathIdx: number;
  /** skier: where it is currently heading. */
  wander: Vec3;
  phase: number;
  /** skier: its physical body, and what its "fingers" are doing. */
  body: GlideBody | null;
  input: GlideInput;
  retargetAt: number;

  // --- skier: fighting (the world decides who and when; see World.updateBotFire) ---
  /** Who it is after: PLAYER, another target's id, or NOBODY. */
  prey: number;
  /** Where they are, kept up to date by the world while it is after someone. */
  preyX: number;
  preyZ: number;
  /** Closing in on its prey rather than wandering. */
  hunting: boolean;
  /** Had a clear line to its prey the last time it looked, and when it will look again. */
  sees: boolean;
  nextLook: number;
  /** Seconds it has had its prey in sight without a break. */
  sight: number;
  nextShot: number;
  /** Shots left in the current pulse burst. */
  burst: number;
  /** How hot its repeater is (0 to 1), and whether it has overheated and is cooling off: as for the player. */
  heat: number;
  overheated: boolean;

  // --- a person at the controls instead of a bot (see World.setHuman) ---
  human: boolean;
  /** What they are holding down, as of the latest word from them. */
  cmd: UserCmd | null;
  /** As for the player: time until each weapon may fire again, and when the burst is back. */
  refire: [number, number];
  burstAt: number;
}

export const TARGET_RESPAWN_DELAY = 1.6;
/** Skier bots hold themselves to about this speed (scaled by the target-speed setting). */
const SKIER_CRUISE_SPEED = 32;
/** How hard a bot can slow itself on the ground by feathering its skis (m/s^2). */
const SKIER_FEATHER = 14;
const PATH_SAMPLES_PER_SEGMENT = 24;

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function samplePath(ctrl: Vec3[]): { pts: Vec3[]; cum: number[]; len: number } {
  const n = ctrl.length;
  const pts: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n];
    const p1 = ctrl[i];
    const p2 = ctrl[(i + 1) % n];
    const p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < PATH_SAMPLES_PER_SEGMENT; k++) {
      const t = k / PATH_SAMPLES_PER_SEGMENT;
      pts.push(
        vec3(
          catmullRom(p0.x, p1.x, p2.x, p3.x, t),
          catmullRom(p0.y, p1.y, p2.y, p3.y, t),
          catmullRom(p0.z, p1.z, p2.z, p3.z, t),
        ),
      );
    }
  }
  const cum: number[] = [0];
  let len = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    len += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    cum.push(len);
  }
  return { pts, cum, len };
}

function pathPosition(t: Target, out: Vec3): void {
  const { pathPts: pts, pathCum: cum } = t;
  const n = pts.length;
  let i = t.pathIdx;
  // The index only ever moves forwards a little each tick.
  while (t.s >= cum[i + 1]) i++;
  while (t.s < cum[i]) i--;
  t.pathIdx = i;
  const a = pts[i];
  const b = pts[(i + 1) % n];
  const seg = cum[i + 1] - cum[i];
  const f = seg > 1e-9 ? (t.s - cum[i]) / seg : 0;
  out.x = a.x + (b.x - a.x) * f;
  out.y = a.y + (b.y - a.y) * f;
  out.z = a.z + (b.z - a.z) * f;
}

export function createTarget(id: number, def: TargetDef, rng: Rng, glide: GlideEnv): Target {
  const t: Target = {
    id,
    def,
    kind: def.kind,
    radius: def.radius,
    maxHealth: def.health,
    health: def.health,
    alive: true,
    respawnAt: 0,
    spawnTime: 0,
    lastHitTime: -100,
    lastHitBy: NOBODY,
    lastHitWeapon: W_ROCKET,
    lives: 0,
    out: false,
    damageUntil: -1,
    seek: false,
    seekX: 0,
    seekZ: 0,
    pos: vec3(),
    prev: vec3(),
    vel: vec3(),
    s: 0,
    pathPts: [],
    pathCum: [],
    pathLen: 0,
    pathIdx: 0,
    wander: vec3(),
    phase: rng.range(0, Math.PI * 2),
    body: null,
    input: { forward: 1, right: 0, yaw: 0, ski: true, boost: false },
    retargetAt: 0,
    prey: NOBODY,
    preyX: 0,
    preyZ: 0,
    hunting: false,
    sees: false,
    nextLook: 0,
    sight: 0,
    nextShot: 0,
    burst: 0,
    heat: 0,
    overheated: false,
    human: false,
    cmd: null,
    refire: [0, 0],
    burstAt: 0,
  };
  if (def.kind === 'floater') {
    const p = samplePath(def.path!);
    t.pathPts = p.pts;
    t.pathCum = p.cum;
    t.pathLen = p.len;
  } else if (def.kind === 'skier') {
    t.body = {
      origin: vec3(),
      velocity: vec3(),
      onGround: false,
      groundNormal: vec3(0, 1, 0),
      energy: ENERGY_MAX,
      energyDelay: 0,
      boosting: false,
      skiing: false,
      outOfBounds: false,
      jolted: false,
    };
  }
  placeTarget(t, rng, 0, glide);
  return t;
}

/**
 * Pick somewhere new for a skier to head for, and when to think again: a
 * point near its prey if it is hunting, otherwise anywhere at all.
 */
function pickGoal(t: Target, ctx: Pick<TargetCtx, 'rng' | 'safeRadius' | 'time'>): void {
  const { rng } = ctx;
  const a = rng.range(0, Math.PI * 2);
  if (t.hunting) {
    // Not straight at them: somewhere on a ring around them, to pass by and come round again.
    const r = rng.range(45, 120);
    let x = t.preyX + Math.cos(a) * r;
    let z = t.preyZ + Math.sin(a) * r;
    const d = Math.hypot(x, z);
    const limit = ctx.safeRadius * 0.9;
    if (d > limit) {
      x *= limit / d;
      z *= limit / d;
    }
    t.wander.x = x;
    t.wander.z = z;
    t.retargetAt = ctx.time + rng.range(3, 6);
  } else {
    const r = Math.sqrt(rng.next()) * ctx.safeRadius * 0.72;
    t.wander.x = Math.cos(a) * r;
    t.wander.z = Math.sin(a) * r;
    t.retargetAt = ctx.time + rng.range(8, 18);
  }
}

/**
 * Put a target at a fresh starting state (initial spawn and respawn). A
 * skier appears at (x, z) if that is given; otherwise at its home the first
 * time and somewhere in the middle of the map after that.
 */
export function placeTarget(t: Target, rng: Rng, time: number, glide: GlideEnv, x?: number, z?: number): void {
  const def = t.def;
  t.maxHealth = def.health;
  t.health = t.maxHealth;
  t.alive = true;
  t.spawnTime = time;
  t.lastHitBy = NOBODY;
  t.damageUntil = -1;
  t.seek = false;
  vset(t.vel, 0, 0, 0);
  switch (def.kind) {
    case 'floater':
      t.s = rng.next() * t.pathLen;
      t.pathIdx = 0;
      pathPosition(t, t.pos);
      break;
    case 'sentry':
      vcopy(t.pos, def.pos!);
      break;
    case 'skier': {
      const b = t.body!;
      let sx = def.home!.x;
      let sz = def.home!.z;
      if (x !== undefined && z !== undefined) {
        sx = x;
        sz = z;
      } else if (time > 0) {
        const a = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * glide.playRadius * 0.6;
        sx = Math.cos(a) * r;
        sz = Math.sin(a) * r;
      }
      placeOnTerrain(b, glide.terrain, sx, sz);
      b.energy = ENERGY_MAX;
      b.energyDelay = 0;
      // It decides where to go on its first tick.
      vset(t.wander, sx, 0, sz);
      t.retargetAt = time;
      t.prey = NOBODY;
      t.hunting = false;
      t.sees = false;
      t.sight = 0;
      t.burst = 0;
      t.heat = 0;
      t.overheated = false;
      t.nextLook = time;
      t.nextShot = time;
      t.input.boost = false;
      vset(t.pos, b.origin.x, b.origin.y + GLIDE_HOVER, b.origin.z);
      break;
    }
  }
  vcopy(t.prev, t.pos);
}

/** Shove a target (explosions). Only free-moving targets respond. */
export function knockTarget(t: Target, dir: Vec3, points: number): void {
  const b = t.body;
  if (!b) return;
  vma(b.velocity, b.velocity, dir, points * KNOCKBACK_PER_POINT);
  b.jolted = true;
}

function updateFloater(t: Target, dt: number, speedScale: number): void {
  const speed = (t.def.speed ?? 8) * speedScale;
  t.s += speed * dt;
  if (t.s >= t.pathLen) {
    t.s -= t.pathLen;
    t.pathIdx = 0;
  }
  const px = t.pos.x;
  const py = t.pos.y;
  const pz = t.pos.z;
  pathPosition(t, t.pos);
  vset(t.vel, (t.pos.x - px) / dt, (t.pos.y - py) / dt, (t.pos.z - pz) / dt);
}

function updateSentry(t: Target, dt: number, time: number): void {
  const base = t.def.pos!;
  const bob = t.def.bob ?? 0.25;
  const px = t.pos.x;
  const py = t.pos.y;
  const pz = t.pos.z;
  t.pos.x = base.x + Math.sin(time * 0.7 + t.phase) * bob * 0.6;
  t.pos.y = base.y + Math.sin(time * 1.3 + t.phase * 2) * bob;
  t.pos.z = base.z + Math.cos(time * 0.9 + t.phase) * bob * 0.6;
  vset(t.vel, (t.pos.x - px) / dt, (t.pos.y - py) / dt, (t.pos.z - pz) / dt);
}

/**
 * A skier bot: head for a wandering goal with the ski key held, and spend
 * booster energy on climbs and whenever it has lost its speed. Crude, but it
 * produces the long arcs over crests that make these worth practising on.
 */
function updateSkier(t: Target, ctx: TargetCtx): void {
  const glide = ctx.glide;
  const b = t.body!;
  const o = b.origin;
  const v = b.velocity;
  const input = t.input;

  let gx = t.wander.x - o.x;
  let gz = t.wander.z - o.z;
  let gd = Math.hypot(gx, gz);
  // (The last test only ever passes in a battle royale: where it was heading is about to fall away.)
  const safe = ctx.safeRadius;
  if (gd < (t.hunting ? 25 : 50) || ctx.time >= t.retargetAt || t.wander.x * t.wander.x + t.wander.z * t.wander.z > safe * safe) {
    pickGoal(t, ctx);
    gx = t.wander.x - o.x;
    gz = t.wander.z - o.z;
    gd = Math.hypot(gx, gz) || 1;
  }
  if (t.seek) {
    // Something has fallen from the sky nearby: straight for it, whatever else was planned.
    gx = t.seekX - o.x;
    gz = t.seekZ - o.z;
    gd = Math.hypot(gx, gz) || 1;
  }
  gx /= gd;
  gz /= gd;

  const speed = Math.hypot(v.x, v.z);
  // With little ground left there is no room for a long run-up.
  const cruise = SKIER_CRUISE_SPEED * ctx.speedScale * Math.min(1, Math.max(0.3, safe / 90));
  // The ground under it has given way: nothing matters but getting back over solid sand.
  const falling = glide.terrain.sunk(o.x, o.z) > 0;
  // Is the ground ahead rising? Look a second or so down the line of travel.
  const look = Math.max(20, speed * 0.9);
  const hx = speed > 2 ? v.x / speed : gx;
  const hz = speed > 2 ? v.z / speed : gz;
  const uphill = glide.terrain.height(o.x + hx * look, o.z + hz * look) - glide.terrain.height(o.x, o.z) > look * 0.12;

  if (falling) {
    input.boost = b.energy > 0;
  } else if (input.boost) {
    // Burning: stop when nearly dry, or once over the top and coasting.
    if (b.energy < 8 || (!uphill && v.y > 5) || speed > cruise) input.boost = false;
  } else if (b.energy > 65 && speed < cruise && (uphill || speed < 10)) {
    input.boost = true;
  }
  if (speed > cruise * 1.15 && !falling) {
    // Going too fast for its brief: steer against its own travel, which
    // brakes, and on the ground feather the skis (a player does that by
    // letting go of the ski key for an instant, which bites much harder).
    input.yaw = Math.atan2(-hx, -hz);
    input.forward = -1;
    if (b.onGround) {
      const sp = Math.hypot(v.x, v.y, v.z);
      const k = Math.max(0, 1 - (SKIER_FEATHER * ctx.dt) / sp);
      v.x *= k;
      v.y *= k;
      v.z *= k;
    }
  } else {
    // Otherwise carve towards the goal, pushing only while below cruising speed.
    input.yaw = Math.atan2(-gx, -gz);
    input.forward = 1;
  }

  glideMove(b, input, ctx.dt, glide);
  vset(t.pos, o.x, o.y + GLIDE_HOVER, o.z);
  vcopy(t.vel, v);
}

/** Advance one living target by a tick. (Bringing the dead back is the world's business.) */
export function updateTarget(t: Target, ctx: TargetCtx): void {
  switch (t.kind) {
    case 'floater':
      updateFloater(t, ctx.dt, ctx.speedScale);
      break;
    case 'sentry':
      updateSentry(t, ctx.dt, ctx.time);
      break;
    case 'skier':
      updateSkier(t, ctx);
      break;
  }
}
