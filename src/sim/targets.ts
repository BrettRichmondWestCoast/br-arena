// Training targets: spheres that move in a few player-like ways.
//
//   strafer  - dodges back and forth along a lane with sudden reversals
//   floater  - glides around a closed path through the air
//   hopper   - bounces around like a bunny-hopping player (and can be juggled)
//   sentry   - small and nearly still: a precision target

import { type CollisionWorld, MASK_SHOT, Trace } from './collision';
import { GRAVITY, KNOCKBACK_PER_POINT } from './constants';
import type { Rng } from './rng';
import { type Vec3, vclone, vcopy, vdot, vec3, vma, vset } from './vec';

export type TargetKind = 'strafer' | 'floater' | 'hopper' | 'sentry';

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
  /** hopper: start position and roaming area. */
  home?: Vec3;
  region?: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** hopper: take-off speed. */
  jump?: number;
  /** sentry: rest position and bob height. */
  pos?: Vec3;
  bob?: number;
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
  /** hopper: where it is currently heading. */
  wander: Vec3;
  hopsLeft: number;
  phase: number;
}

export const TARGET_RESPAWN_DELAY = 1.6;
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

export function createTarget(id: number, def: TargetDef, rng: Rng): Target {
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
  }
  placeTarget(t, rng, 0);
  return t;
}

/** Put a target at a fresh starting state (initial spawn and respawn). */
export function placeTarget(t: Target, rng: Rng, time: number): void {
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
  }
  vcopy(t.prev, t.pos);
}

/** Shove a target (explosions). Only free-moving targets respond. */
export function knockTarget(t: Target, dir: Vec3, points: number): void {
  if (t.kind !== 'hopper') return;
  vma(t.vel, t.vel, dir, points * KNOCKBACK_PER_POINT);
}

function updateStrafer(t: Target, dt: number, time: number, rng: Rng): void {
  const speed = t.def.speed ?? 8;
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

function updateFloater(t: Target, dt: number): void {
  const speed = t.def.speed ?? 8;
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

function updateHopper(t: Target, dt: number, col: CollisionWorld, rng: Rng, killY: number): boolean {
  const def = t.def;
  const v = t.vel;
  v.y -= GRAVITY * dt;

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
      const speed = (def.speed ?? 7) * rng.range(0.75, 1.15);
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
    t.pos.y < killY ||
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
 * Advance one target by a tick. Returns 'spawned' on the tick it comes back
 * to life so the caller can announce it.
 */
export function updateTarget(
  t: Target,
  dt: number,
  time: number,
  col: CollisionWorld,
  rng: Rng,
  killY: number,
): 'spawned' | null {
  if (!t.alive) {
    if (time >= t.respawnAt) {
      placeTarget(t, rng, time);
      return 'spawned';
    }
    return null;
  }
  switch (t.kind) {
    case 'strafer':
      updateStrafer(t, dt, time, rng);
      break;
    case 'floater':
      updateFloater(t, dt);
      break;
    case 'hopper':
      if (!updateHopper(t, dt, col, rng, killY)) {
        placeTarget(t, rng, time);
        return 'spawned';
      }
      break;
    case 'sentry':
      updateSentry(t, dt, time);
      break;
  }
  return null;
}

export function cloneDef(def: TargetDef): TargetDef {
  return {
    ...def,
    a: def.a && vclone(def.a),
    b: def.b && vclone(def.b),
    path: def.path?.map(vclone),
    home: def.home && vclone(def.home),
    pos: def.pos && vclone(def.pos),
  };
}
