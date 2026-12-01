// Training targets: orbs that move in a few player-like ways.
//
//   strafer  - dodges back and forth along a lane with sudden reversals
//   floater  - glides around a closed path (through the air, or hugging terrain)
//   hopper   - bounces around like a bunny-hopping player (and can be juggled)
//   sentry   - small and nearly still: a precision target
//   skier    - a bot that skis and boosts over terrain with the same movement
//              code as the player, so it moves the way an opponent would

import { type CollisionWorld, MASK_SHOT, Trace } from './collision';
import { ENERGY_MAX, GLIDE_HOVER, KNOCKBACK_PER_POINT } from './constants';
import { type GlideBody, type GlideEnv, type GlideInput, glideMove, placeOnTerrain } from './glide';
import type { Rng } from './rng';
import { type Vec3, vcopy, vdot, vec3, vma, vset } from './vec';

export type TargetKind = 'strafer' | 'floater' | 'hopper' | 'sentry' | 'skier';

export interface TargetDef {
  kind: TargetKind;
  radius: number;
  health: number;
  /** strafer: lane ends. */
  a?: Vec3;
  b?: Vec3;
  /** strafer / floater / hopper travel speed (m/s). */
  speed?: number;
  /** floater: control points of a closed loop. */
  path?: Vec3[];
  /** hopper: start position and roaming area. skier: where it first appears. */
  home?: Vec3;
  region?: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** hopper: take-off speed. */
  jump?: number;
  /** sentry: rest position and bob height. */
  pos?: Vec3;
  bob?: number;
}

/** What a target needs to know about the world to move for one tick. */
export interface TargetCtx {
  dt: number;
  time: number;
  col: CollisionWorld;
  rng: Rng;
  killY: number;
  gravity: number;
  /** Multiplier on how fast targets travel. */
  speedScale: number;
  /** Terrain movement, on maps that have it. */
  glide: GlideEnv | null;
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
  lastHitTime: number;
  pos: Vec3;
  /** Position at the previous tick, for render interpolation. */
  prev: Vec3;
  vel: Vec3;

  // --- behaviour state ---
  /** strafer: distance along the lane. floater: distance along the path. */
  s: number;
  /** strafer: signed speed along the lane. */
  v1: number;
  /** strafer: desired direction (+1/-1). */
  want: number;
  nextChange: number;
  /** strafer: lane length and unit direction. */
  laneLen: number;
  laneDir: Vec3;
  /** floater: sampled path. */
  pathPts: Vec3[];
  pathCum: number[];
  pathLen: number;
  pathIdx: number;
  /** hopper / skier: where it is currently heading. */
  wander: Vec3;
  hopsLeft: number;
  phase: number;
  /** skier: its physical body, and what its "fingers" are doing. */
  body: GlideBody | null;
  input: GlideInput;
  retargetAt: number;
}

export const TARGET_RESPAWN_DELAY = 1.6;
/** Skier bots stop adding speed of their own beyond this (scaled by the target-speed setting). */
const SKIER_CRUISE_SPEED = 46;
const STRAFE_ACCEL = 45;
const PATH_SAMPLES_PER_SEGMENT = 24;

const tr = new Trace();
const end = vec3();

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

function pickWander(t: Target, rng: Rng): void {
  const r = t.def.region!;
  t.wander.x = rng.range(r.minX, r.maxX);
  t.wander.z = rng.range(r.minZ, r.maxZ);
  t.hopsLeft = 2 + rng.int(4);
}

export function createTarget(id: number, def: TargetDef, rng: Rng, glide: GlideEnv | null = null): Target {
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
    pos: vec3(),
    prev: vec3(),
    vel: vec3(),
    s: 0,
    v1: 0,
    want: 1,
    nextChange: 0,
    laneLen: 0,
    laneDir: vec3(),
    pathPts: [],
    pathCum: [],
    pathLen: 0,
    pathIdx: 0,
    wander: vec3(),
    hopsLeft: 0,
    phase: rng.range(0, Math.PI * 2),
    body: null,
    input: { forward: 1, right: 0, yaw: 0, jump: true, duck: false },
    retargetAt: 0,
  };
  if (def.kind === 'strafer') {
    const a = def.a!;
    const b = def.b!;
    t.laneLen = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    vset(t.laneDir, (b.x - a.x) / t.laneLen, (b.y - a.y) / t.laneLen, (b.z - a.z) / t.laneLen);
  } else if (def.kind === 'floater') {
    const p = samplePath(def.path!);
    t.pathPts = p.pts;
    t.pathCum = p.cum;
    t.pathLen = p.len;
  } else if (def.kind === 'skier') {
    if (!glide) throw new Error('skier targets need terrain');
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
    };
  }
  placeTarget(t, rng, 0, glide);
  return t;
}

/** Pick somewhere new for a skier to head for. */
function pickGoal(t: Target, rng: Rng, glide: GlideEnv): void {
  const a = rng.range(0, Math.PI * 2);
  const r = Math.sqrt(rng.next()) * glide.playRadius * 0.72;
  t.wander.x = Math.cos(a) * r;
  t.wander.z = Math.sin(a) * r;
}

/** Put a target at a fresh starting state (initial spawn and respawn). */
export function placeTarget(t: Target, rng: Rng, time: number, glide: GlideEnv | null = null): void {
  const def = t.def;
  t.health = t.maxHealth;
  t.alive = true;
  t.spawnTime = time;
  vset(t.vel, 0, 0, 0);
  switch (def.kind) {
    case 'strafer':
      t.s = rng.range(0.15, 0.85) * t.laneLen;
      t.v1 = 0;
      t.want = rng.sign();
      t.nextChange = time + rng.range(0.4, 1.2);
      vma(t.pos, def.a!, t.laneDir, t.s);
      break;
    case 'floater':
      t.s = rng.next() * t.pathLen;
      t.pathIdx = 0;
      pathPosition(t, t.pos);
      break;
    case 'hopper':
      vcopy(t.pos, def.home!);
      pickWander(t, rng);
      break;
    case 'sentry':
      vcopy(t.pos, def.pos!);
      break;
    case 'skier': {
      const b = t.body!;
      // First appearance at its home; after that, anywhere in the middle of the map.
      let x = def.home!.x;
      let z = def.home!.z;
      if (time > 0) {
        const a = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * glide!.playRadius * 0.6;
        x = Math.cos(a) * r;
        z = Math.sin(a) * r;
      }
      placeOnTerrain(b, glide!.terrain, x, z);
      b.energy = ENERGY_MAX;
      b.energyDelay = 0;
      pickGoal(t, rng, glide!);
      t.retargetAt = time + rng.range(8, 18);
      t.input.duck = false;
      vset(t.pos, b.origin.x, b.origin.y + GLIDE_HOVER, b.origin.z);
      break;
    }
  }
  vcopy(t.prev, t.pos);
}

/** Shove a target (explosions). Only free-moving targets respond. */
export function knockTarget(t: Target, dir: Vec3, points: number): void {
  if (t.kind === 'hopper') vma(t.vel, t.vel, dir, points * KNOCKBACK_PER_POINT);
  else if (t.body) vma(t.body.velocity, t.body.velocity, dir, points * KNOCKBACK_PER_POINT);
}

function updateStrafer(t: Target, dt: number, time: number, rng: Rng, speedScale: number): void {
  const speed = (t.def.speed ?? 8) * speedScale;
  if (time >= t.nextChange) {
    t.want = -t.want;
    t.nextChange = time + rng.range(0.3, 1.3);
  }
  const margin = 0.6;
  if (t.s <= margin && t.want < 0) t.want = 1;
  else if (t.s >= t.laneLen - margin && t.want > 0) t.want = -1;

  const targetV = t.want * speed;
  const dv = targetV - t.v1;
  const maxDv = STRAFE_ACCEL * dt;
  t.v1 += dv > maxDv ? maxDv : dv < -maxDv ? -maxDv : dv;
  t.s += t.v1 * dt;
  if (t.s < 0) {
    t.s = 0;
    t.v1 = 0;
  } else if (t.s > t.laneLen) {
    t.s = t.laneLen;
    t.v1 = 0;
  }
  vma(t.pos, t.def.a!, t.laneDir, t.s);
  vset(t.vel, t.laneDir.x * t.v1, t.laneDir.y * t.v1, t.laneDir.z * t.v1);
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

function updateHopper(t: Target, ctx: TargetCtx): boolean {
  const { dt, col, rng } = ctx;
  const def = t.def;
  const v = t.vel;
  v.y -= ctx.gravity * dt;

  let timeLeft = dt;
  for (let bump = 0; bump < 3 && timeLeft > 0; bump++) {
    vma(end, t.pos, v, timeLeft);
    col.traceSphere(tr, t.pos, end, t.radius, MASK_SHOT);
    if (tr.allSolid) return false; // wedged inside something: respawn
    vcopy(t.pos, tr.endpos);
    if (tr.fraction === 1) break;
    timeLeft -= timeLeft * tr.fraction;

    const n = tr.normal;
    if (n.y > 0.7) {
      // Touched down: hop again, towards wherever we're wandering to.
      let dx = t.wander.x - t.pos.x;
      let dz = t.wander.z - t.pos.z;
      let d = Math.hypot(dx, dz);
      if (--t.hopsLeft <= 0 || d < 2) {
        pickWander(t, rng);
        dx = t.wander.x - t.pos.x;
        dz = t.wander.z - t.pos.z;
        d = Math.hypot(dx, dz);
      }
      const speed = (def.speed ?? 7) * ctx.speedScale * rng.range(0.75, 1.15);
      if (d > 1e-3) {
        v.x = (dx / d) * speed;
        v.z = (dz / d) * speed;
      }
      v.y = (def.jump ?? 8.5) * rng.range(0.9, 1.1);
    } else {
      // Wall or ceiling: bounce off and head somewhere else.
      const into = vdot(v, n);
      if (into < 0) vma(v, v, n, -1.6 * into);
      pickWander(t, rng);
    }
  }

  const r = def.region!;
  const slack = 12;
  return !(
    t.pos.y < ctx.killY ||
    t.pos.x < r.minX - slack ||
    t.pos.x > r.maxX + slack ||
    t.pos.z < r.minZ - slack ||
    t.pos.z > r.maxZ + slack
  );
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
  const glide = ctx.glide!;
  const b = t.body!;
  const o = b.origin;
  const v = b.velocity;
  const input = t.input;

  let gx = t.wander.x - o.x;
  let gz = t.wander.z - o.z;
  let gd = Math.hypot(gx, gz);
  if (gd < 50 || ctx.time >= t.retargetAt) {
    pickGoal(t, ctx.rng, glide);
    t.retargetAt = ctx.time + ctx.rng.range(8, 18);
    gx = t.wander.x - o.x;
    gz = t.wander.z - o.z;
    gd = Math.hypot(gx, gz) || 1;
  }
  gx /= gd;
  gz /= gd;
  input.yaw = Math.atan2(-gx, -gz);

  const speed = Math.hypot(v.x, v.z);
  const cruise = SKIER_CRUISE_SPEED * ctx.speedScale;
  // Is the ground ahead rising? Look a second or so down the line of travel.
  const look = Math.max(20, speed * 0.9);
  const hx = speed > 2 ? v.x / speed : gx;
  const hz = speed > 2 ? v.z / speed : gz;
  const uphill = glide.terrain.height(o.x + hx * look, o.z + hz * look) - glide.terrain.height(o.x, o.z) > look * 0.12;

  if (input.duck) {
    // Burning: stop when nearly dry, or once over the top and coasting.
    if (b.energy < 8 || (!uphill && v.y > 5) || speed > cruise) input.duck = false;
  } else if (b.energy > 65 && speed < cruise && (uphill || speed < 10)) {
    input.duck = true;
  }
  input.forward = speed < cruise ? 1 : 0;

  glideMove(b, input, ctx.dt, glide);
  vset(t.pos, o.x, o.y + GLIDE_HOVER, o.z);
  vcopy(t.vel, v);
}

/**
 * Advance one target by a tick. Returns 'spawned' on the tick it comes back
 * to life so the caller can announce it.
 */
export function updateTarget(t: Target, ctx: TargetCtx): 'spawned' | null {
  if (!t.alive) {
    if (ctx.time >= t.respawnAt) {
      placeTarget(t, ctx.rng, ctx.time, ctx.glide);
      return 'spawned';
    }
    return null;
  }
  switch (t.kind) {
    case 'strafer':
      updateStrafer(t, ctx.dt, ctx.time, ctx.rng, ctx.speedScale);
      break;
    case 'floater':
      updateFloater(t, ctx.dt, ctx.speedScale);
      break;
    case 'hopper':
      if (!updateHopper(t, ctx)) {
        placeTarget(t, ctx.rng, ctx.time, ctx.glide);
        return 'spawned';
      }
      break;
    case 'sentry':
      updateSentry(t, ctx.dt, ctx.time);
      break;
    case 'skier':
      updateSkier(t, ctx);
      break;
  }
  return null;
}
