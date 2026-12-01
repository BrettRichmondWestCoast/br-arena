// The simulation: one player, their projectiles and the training targets,
// advanced in fixed ticks from UserCmds. Nothing in here touches the DOM,
// three.js or wall-clock time.

import { Trace, segmentSphere } from './collision';
import {
  ENERGY_MAX,
  GLIDE_HOVER,
  GLIDE_RADIUS,
  type GlideTuning,
  HEALTH_REGEN_DELAY,
  HEALTH_REGEN_RATE,
  KNOCKBACK_PER_POINT,
  MUZZLE_FORWARD,
  PLAYER_MAX_HEALTH,
  SELF_DAMAGE_SCALE,
  TICK_DT,
  TUNING_GLIDE,
  WEAPON_DROP_TIME,
  WEAPON_RAISE_TIME,
} from './constants';
import { type GlideEnv, glideMove, placeOnTerrain } from './glide';
import type { MapData } from './mapdef';
import { Rng } from './rng';
import { TARGET_RESPAWN_DELAY, type Target, type TargetCtx, createTarget, knockTarget, updateTarget } from './targets';
import type { Heightfield } from './terrain';
import {
  type GameEvent,
  type PlayerState,
  type UserCmd,
  WEAPON_COUNT,
  WS_DROPPING,
  WS_RAISING,
  WS_READY,
  W_ROCKET,
  type WeaponId,
} from './types';
import { type Vec3, angleVectors, vclone, vcopy, vec3, vma, vnormalize, vset } from './vec';
import { WEAPONS, type WeaponDef } from './weapons';

export interface Projectile {
  id: number;
  weapon: WeaponId;
  active: boolean;
  pos: Vec3;
  /** Position at the previous tick, for render interpolation. */
  prev: Vec3;
  vel: Vec3;
  age: number;
}

export interface WeaponStats {
  shots: number;
  /** Shots that damaged at least one target. */
  hits: number;
  damage: number;
  kills: number;
}

const tr = new Trace();
const eye = vec3();
const fwd = vec3();
const start = vec3();
const end = vec3();
const hitPos = vec3();
const hitNormal = vec3();
const dir = vec3();

export class World {
  readonly map: MapData;
  readonly terrain: Heightfield;
  readonly player: PlayerState;
  /** Player origin at the previous tick, for render interpolation. */
  readonly prevOrigin: Vec3 = vec3();
  readonly projectiles: Projectile[] = [];
  readonly targets: Target[] = [];
  /** Appended to as things happen; the presentation layer drains it. */
  readonly events: GameEvent[] = [];
  readonly stats: WeaponStats[] = [];

  tick = 0;
  time = 0;
  topSpeed = 0;
  deaths = 0;

  /** Movement tuning. Fields may be changed at any time. */
  readonly glide: GlideTuning = { ...TUNING_GLIDE };
  /** This world's weapon definitions; safe to adjust at runtime. */
  readonly weapons: WeaponDef[] = WEAPONS.map((w) => ({ ...w }));
  /** Multiplier on all knockback the player receives. */
  knockbackScale = 1;
  /** Multiplier on how fast the training targets travel. */
  targetSpeed = 1;

  private readonly rng: Rng;
  private readonly glideEnv: GlideEnv;
  private readonly targetCtx: TargetCtx;
  private nextProjectileId = 1;

  constructor(map: MapData, seed = 1337) {
    this.map = map;
    this.terrain = map.terrain;
    this.rng = new Rng(seed);
    this.player = {
      origin: vec3(),
      velocity: vec3(),
      yaw: 0,
      pitch: 0,
      onGround: false,
      groundNormal: vec3(0, 1, 0),
      energy: ENERGY_MAX,
      energyDelay: 0,
      boosting: false,
      skiing: false,
      outOfBounds: false,
      jolted: false,
      weapon: W_ROCKET,
      weaponState: WS_READY,
      pendingWeapon: W_ROCKET,
      switchTime: 0,
      refireTime: 0,
      health: PLAYER_MAX_HEALTH,
      lastDamageTime: -100,
    };
    this.glideEnv = {
      terrain: map.terrain,
      tuning: this.glide,
      playRadius: map.playRadius,
      ceiling: map.ceiling,
      emit: (e) => this.events.push(e),
    };
    // Bots share the terrain and tuning but nobody needs to hear them land.
    const botEnv: GlideEnv = { ...this.glideEnv, emit: undefined };
    this.targetCtx = { dt: TICK_DT, time: 0, rng: this.rng, speedScale: 1, glide: botEnv };
    for (let i = 0; i < WEAPON_COUNT; i++) this.stats.push({ shots: 0, hits: 0, damage: 0, kills: 0 });
    map.targets.forEach((def, i) => this.targets.push(createTarget(i, def, this.rng, botEnv)));
    this.respawnPlayer(0);
  }

  resetStats(): void {
    for (const s of this.stats) {
      s.shots = 0;
      s.hits = 0;
      s.damage = 0;
      s.kills = 0;
    }
    this.topSpeed = 0;
    this.deaths = 0;
  }

  /** Move the player to a spawn point (a specific one, or a random one). */
  respawnPlayer(index = -1): void {
    const spawns = this.map.spawns;
    const p = this.player;
    let pick = index >= 0 ? index % spawns.length : this.rng.int(spawns.length);
    if (index < 0 && spawns.length > 1) {
      // Never the spawn nearest to where you are now: respawning should
      // always take you somewhere else, not put you back where you stand.
      let nearest = 0;
      let best = Infinity;
      for (let i = 0; i < spawns.length; i++) {
        const s = spawns[i].pos;
        const d = (s.x - p.origin.x) ** 2 + (s.y - p.origin.y) ** 2 + (s.z - p.origin.z) ** 2;
        if (d < best) {
          best = d;
          nearest = i;
        }
      }
      if (pick === nearest) pick = (pick + 1 + this.rng.int(spawns.length - 1)) % spawns.length;
    }
    const sp = spawns[pick];
    // Spawn points only say where; the ground says how high.
    placeOnTerrain(p, this.terrain, sp.pos.x, sp.pos.z);
    vcopy(this.prevOrigin, p.origin);
    p.energy = ENERGY_MAX;
    p.energyDelay = 0;
    p.yaw = sp.yaw;
    p.pitch = 0;
    p.health = PLAYER_MAX_HEALTH;
    p.lastDamageTime = -100;
    this.events.push({ type: 'respawn', yaw: sp.yaw });
  }

  /** Height of the eye (and of the muzzle) above the player's origin. */
  eyeHeight(): number {
    return GLIDE_HOVER;
  }

  /** Advance the whole simulation by one fixed tick. */
  step(cmd: UserCmd): void {
    const dt = TICK_DT;
    const p = this.player;

    // Remember where everything was, for interpolated rendering.
    vcopy(this.prevOrigin, p.origin);
    for (const pr of this.projectiles) if (pr.active) vcopy(pr.prev, pr.pos);
    for (const t of this.targets) vcopy(t.prev, t.pos);

    p.yaw = cmd.yaw;
    p.pitch = cmd.pitch;
    glideMove(p, cmd, dt, this.glideEnv);
    // When you are flying, all of your speed counts.
    const speed = Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z);
    if (speed > this.topSpeed) this.topSpeed = speed;

    this.updateWeapon(cmd, dt);
    this.updateProjectiles(dt);

    const ctx = this.targetCtx;
    ctx.time = this.time;
    ctx.speedScale = this.targetSpeed;
    for (const t of this.targets) {
      if (updateTarget(t, ctx) === 'spawned') this.events.push({ type: 'targetSpawn', targetId: t.id });
    }

    if (p.health < PLAYER_MAX_HEALTH && this.time - p.lastDamageTime > HEALTH_REGEN_DELAY) {
      p.health = Math.min(PLAYER_MAX_HEALTH, p.health + HEALTH_REGEN_RATE * dt);
    }

    this.tick++;
    this.time = this.tick * dt;
  }

  // --- weapons -------------------------------------------------------------

  private updateWeapon(cmd: UserCmd, dt: number): void {
    const p = this.player;
    if (p.refireTime > 0) p.refireTime -= dt;

    // Switching runs alongside the refire cooldown rather than after it, so
    // weapon combos feel immediate while the shared cooldown still stops a
    // quick-switch from beating the slow weapons' fire rate.
    if (p.weaponState === WS_READY) {
      if (cmd.weapon !== p.weapon) {
        p.weaponState = WS_DROPPING;
        p.pendingWeapon = cmd.weapon;
        p.switchTime = WEAPON_DROP_TIME;
      }
    } else if (p.weaponState === WS_DROPPING) {
      p.pendingWeapon = cmd.weapon; // allowed to change your mind mid-drop
      p.switchTime -= dt;
      if (p.switchTime <= 0) {
        if (p.weapon !== p.pendingWeapon) {
          p.weapon = p.pendingWeapon;
          this.events.push({ type: 'weaponSwitch', weapon: p.weapon });
        }
        p.weaponState = WS_RAISING;
        p.switchTime += WEAPON_RAISE_TIME;
      }
    } else {
      p.switchTime -= dt;
      if (cmd.weapon !== p.weapon) {
        p.weaponState = WS_DROPPING;
        p.pendingWeapon = cmd.weapon;
        p.switchTime = WEAPON_DROP_TIME;
      } else if (p.switchTime <= 0) {
        p.weaponState = WS_READY;
        p.switchTime = 0;
      }
    }

    if (p.weaponState !== WS_READY || !cmd.attack) {
      // No banking of unused time: only carry the remainder between
      // consecutive shots so sustained fire holds its exact rate.
      if (p.refireTime < 0) p.refireTime = 0;
      return;
    }
    if (p.refireTime > 0) return;

    const def = this.weapons[p.weapon];
    this.fire(def, cmd);
    p.refireTime += def.refire;
  }

  private fire(def: WeaponDef, cmd: UserCmd): void {
    const p = this.player;
    vset(eye, p.origin.x, p.origin.y + this.eyeHeight(), p.origin.z);
    angleVectors(cmd.yaw, cmd.pitch, fwd);

    // Shots come from the eye so they land exactly on the crosshair. They
    // start a little way out, unless the ground is closer than that.
    vma(start, eye, fwd, MUZZLE_FORWARD);
    this.terrain.traceRay(tr, eye, start);
    if (tr.fraction < 1) vcopy(start, tr.endpos);

    let pr = this.projectiles.find((x) => !x.active);
    if (!pr) {
      pr = { id: 0, weapon: def.id, active: false, pos: vec3(), prev: vec3(), vel: vec3(), age: 0 };
      this.projectiles.push(pr);
    }
    pr.id = this.nextProjectileId++;
    pr.weapon = def.id;
    pr.active = true;
    pr.age = 0;
    vcopy(pr.pos, start);
    vcopy(pr.prev, start);
    // Optionally carry some of the shooter's own velocity (see WeaponDef.inherit).
    const k = def.inherit;
    vset(
      pr.vel,
      fwd.x * def.speed + p.velocity.x * k,
      fwd.y * def.speed + p.velocity.y * k,
      fwd.z * def.speed + p.velocity.z * k,
    );

    this.stats[def.id].shots++;
    this.events.push({ type: 'fire', weapon: def.id, projId: pr.id, pos: vclone(start), dir: vclone(fwd) });
  }

  private updateProjectiles(dt: number): void {
    const { boundsMin: bmin, boundsMax: bmax } = this.map;
    for (const pr of this.projectiles) {
      if (!pr.active) continue;
      const def = this.weapons[pr.weapon];
      pr.age += dt;
      const pos = pr.pos;
      if (
        pr.age > def.lifetime ||
        pos.x < bmin.x ||
        pos.x > bmax.x ||
        pos.y < bmin.y ||
        pos.y > bmax.y ||
        pos.z < bmin.z ||
        pos.z > bmax.z
      ) {
        pr.active = false;
        this.events.push({ type: 'projectileExpired', projId: pr.id });
        continue;
      }

      vma(end, pos, pr.vel, dt);
      this.terrain.traceRay(tr, pos, end);
      let best = tr.fraction;
      let hitTarget: Target | null = null;

      for (const t of this.targets) {
        if (!t.alive) continue;
        // Test in the target's frame of reference so that a target moving
        // into a slow projectile registers too.
        const f = segmentSphere(
          pos.x,
          pos.y,
          pos.z,
          end.x - t.vel.x * dt,
          end.y - t.vel.y * dt,
          end.z - t.vel.z * dt,
          t.pos.x,
          t.pos.y,
          t.pos.z,
          t.radius + def.hitRadius,
        );
        if (f >= 0 && f < best) {
          best = f;
          hitTarget = t;
        }
      }

      if (hitTarget) {
        vset(hitPos, pos.x + (end.x - pos.x) * best, pos.y + (end.y - pos.y) * best, pos.z + (end.z - pos.z) * best);
        vset(hitNormal, hitPos.x - hitTarget.pos.x, hitPos.y - hitTarget.pos.y, hitPos.z - hitTarget.pos.z);
        if (vnormalize(hitNormal, hitNormal) === 0) vnormalize(hitNormal, vset(hitNormal, -pr.vel.x, -pr.vel.y, -pr.vel.z));
        vnormalize(dir, pr.vel);
        let damaged = this.damageTarget(hitTarget, def.damage, def.id, hitPos, false, dir);
        if (def.splashRadius > 0) damaged = this.radiusDamage(hitPos, def, hitTarget) || damaged;
        if (damaged) this.stats[def.id].hits++;
        pr.active = false;
        vcopy(pos, hitPos);
        this.events.push({
          type: 'impact',
          weapon: def.id,
          projId: pr.id,
          pos: vclone(hitPos),
          normal: vclone(hitNormal),
          direct: true,
        });
      } else if (tr.fraction < 1) {
        vcopy(hitPos, tr.endpos);
        vcopy(hitNormal, tr.normal);
        if (def.splashRadius > 0 && this.radiusDamage(hitPos, def, null)) this.stats[def.id].hits++;
        pr.active = false;
        vcopy(pos, hitPos);
        this.events.push({
          type: 'impact',
          weapon: def.id,
          projId: pr.id,
          pos: vclone(hitPos),
          normal: vclone(hitNormal),
          direct: false,
        });
      } else {
        vcopy(pos, end);
      }
    }
  }

  // --- damage --------------------------------------------------------------

  /** Returns true if the target took damage. */
  private damageTarget(t: Target, amount: number, weapon: WeaponId, at: Vec3, splash: boolean, pushDir: Vec3): boolean {
    if (!t.alive) return false;
    const dmg = Math.max(1, Math.round(amount));
    t.health -= dmg;
    t.lastHitTime = this.time;
    knockTarget(t, pushDir, dmg);
    const stats = this.stats[weapon];
    stats.damage += dmg;
    const killed = t.health <= 0;
    if (killed) {
      t.alive = false;
      t.health = 0;
      t.respawnAt = this.time + TARGET_RESPAWN_DELAY;
      stats.kills++;
    }
    this.events.push({ type: 'hit', weapon, targetId: t.id, damage: dmg, pos: vclone(at), killed, splash });
    return true;
  }

  /**
   * Splash damage and knockback around an explosion. Returns true if any
   * target was damaged. `ignore` is the target that took the direct hit.
   */
  private radiusDamage(origin: Vec3, def: WeaponDef, ignore: Target | null): boolean {
    const radius = def.splashRadius;
    let hitAny = false;

    for (const t of this.targets) {
      if (!t.alive || t === ignore) continue;
      const dx = t.pos.x - origin.x;
      const dy = t.pos.y - origin.y;
      const dz = t.pos.z - origin.z;
      const centre = Math.hypot(dx, dy, dz);
      const dist = Math.max(0, centre - t.radius);
      if (dist >= radius) continue;
      if (this.terrain.rayBlocked(origin.x, origin.y, origin.z, t.pos.x, t.pos.y, t.pos.z)) continue;
      const points = def.splashDamage * (1 - dist / radius);
      if (centre > 1e-6) vset(dir, dx / centre, dy / centre, dz / centre);
      else vset(dir, 0, 1, 0);
      if (this.damageTarget(t, points, def.id, t.pos, true, dir)) hitAny = true;
    }

    // The player catches their own splash: this is what blast jumps are made
    // of. They are an orb floating above their contact point.
    const o = this.player.origin;
    const cx = o.x - origin.x;
    const cy = o.y + GLIDE_HOVER - origin.y;
    const cz = o.z - origin.z;
    const centre = Math.hypot(cx, cy, cz);
    const dist = Math.max(0, centre - GLIDE_RADIUS);
    if (dist < radius && !this.terrain.rayBlocked(origin.x, origin.y, origin.z, o.x, o.y + GLIDE_HOVER, o.z)) {
      const points = def.splashDamage * (1 - dist / radius);
      if (centre > 1e-6) vset(dir, cx / centre, cy / centre, cz / centre);
      else vset(dir, 0, 1, 0);
      this.knockPlayer(dir, points);
      this.damagePlayer(points * SELF_DAMAGE_SCALE, dir);
    }
    return hitAny;
  }

  private knockPlayer(pushDir: Vec3, points: number): void {
    const p = this.player;
    const knock = Math.min(points, 200);
    vma(p.velocity, p.velocity, pushDir, knock * KNOCKBACK_PER_POINT * this.knockbackScale);
    p.jolted = true;
  }

  private damagePlayer(amount: number, fromDir: Vec3): void {
    const p = this.player;
    const dmg = Math.round(amount);
    if (dmg <= 0) return;
    p.health -= dmg;
    p.lastDamageTime = this.time;
    this.events.push({ type: 'selfDamage', damage: dmg, dir: vclone(fromDir) });
    if (p.health <= 0) {
      this.deaths++;
      this.respawnPlayer();
    }
  }
}
