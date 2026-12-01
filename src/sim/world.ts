// The simulation: one player, the targets (some of which shoot back), and
// everyone's projectiles, advanced in fixed ticks from UserCmds. Nothing in
// here touches the DOM, three.js or wall-clock time.

import { leadTarget } from './aim';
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
  PLAYER,
  type PlayerState,
  type UserCmd,
  WEAPON_COUNT,
  WS_DROPPING,
  WS_RAISING,
  WS_READY,
  W_LASER,
  W_ORB,
  W_ROCKET,
  type WeaponId,
} from './types';
import { type Vec3, angleVectors, vclone, vcopy, vec3, vma, vnormalize, vset } from './vec';
import { WEAPONS, type WeaponDef } from './weapons';

export interface Projectile {
  id: number;
  weapon: WeaponId;
  /** Who fired it: PLAYER, or the id of a target. */
  owner: number;
  active: boolean;
  /** Where it was fired from. */
  from: Vec3;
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
const aimAt = vec3();
const relVel = vec3();
const botFwd = vec3();

/** How many bots close in on the player at once, and from how far away. */
const BOT_HUNTERS = 3;
const BOT_HUNT_RANGE = 700;
/** Bots open fire inside this distance, given a clear line of sight... */
const BOT_RANGE = 280;
/** ...which they check this often... */
const BOT_LOOK_INTERVAL = 0.12;
/** ...and only after having had the player in view for this long. */
const BOT_REACTION = 0.6;
/** Nobody is shot at for this long after appearing. */
const SPAWN_GRACE = 2.5;
/** Aim error (standard deviation, radians) of a perfect shot and of a hopeless one. */
const BOT_ERROR_BEST = (0.35 * Math.PI) / 180;
const BOT_ERROR_WORST = (4.2 * Math.PI) / 180;
/** The lance's aim error as a fraction of the other weapons'. */
const BOT_LANCE_CARE = 0.22;
const BOT_BURST = 5;
const BOT_BURST_SPACING = 0.13;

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
  /** Skier bots hunt the player and fire at them on sight. */
  botsShoot = true;
  /** 0..1: how well they aim. */
  botAccuracy = 0.5;
  /** Multiplier on the damage (and knockback) of their shots. */
  botDamage = 0.4;

  private readonly rng: Rng;
  private readonly glideEnv: GlideEnv;
  private readonly targetCtx: TargetCtx;
  private nextProjectileId = 1;
  /** When the player last appeared at a spawn point. */
  private playerSpawnTime = 0;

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
    this.targetCtx = { dt: TICK_DT, time: 0, rng: this.rng, speedScale: 1, glide: botEnv, preyX: 0, preyZ: 0 };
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
    this.playerSpawnTime = this.time;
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
    ctx.preyX = p.origin.x;
    ctx.preyZ = p.origin.z;
    if (this.tick % 60 === 0) this.assignHunters();
    for (const t of this.targets) {
      if (updateTarget(t, ctx) === 'spawned') this.events.push({ type: 'targetSpawn', targetId: t.id });
      else if (t.body && t.alive) this.updateBotFire(t, dt);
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

    this.launch(def, PLAYER, start, fwd, p.velocity);
    this.stats[def.id].shots++;
  }

  /** Put a projectile into the world. `velocity` is the shooter's own, part of which the shot may carry. */
  private launch(def: WeaponDef, owner: number, from: Vec3, direction: Vec3, velocity: Vec3): void {
    let pr = this.projectiles.find((x) => !x.active);
    if (!pr) {
      pr = { id: 0, weapon: def.id, owner, active: false, from: vec3(), pos: vec3(), prev: vec3(), vel: vec3(), age: 0 };
      this.projectiles.push(pr);
    }
    pr.id = this.nextProjectileId++;
    pr.weapon = def.id;
    pr.owner = owner;
    pr.active = true;
    pr.age = 0;
    vcopy(pr.from, from);
    vcopy(pr.pos, from);
    vcopy(pr.prev, from);
    // Optionally carry some of the shooter's own velocity (see WeaponDef.inherit).
    const k = def.inherit;
    vset(
      pr.vel,
      direction.x * def.speed + velocity.x * k,
      direction.y * def.speed + velocity.y * k,
      direction.z * def.speed + velocity.z * k,
    );
    this.events.push({ type: 'fire', weapon: def.id, projId: pr.id, owner, pos: vclone(from), dir: vclone(direction) });
  }

  // --- bots ----------------------------------------------------------------

  /** The nearest few skier bots close in on the player; the rest go about their business. */
  private assignHunters(): void {
    const o = this.player.origin;
    const near: { t: Target; d: number }[] = [];
    for (const t of this.targets) {
      if (!t.body) continue;
      const d = t.alive && this.botsShoot ? Math.hypot(t.pos.x - o.x, t.pos.z - o.z) : Infinity;
      if (d < BOT_HUNT_RANGE) near.push({ t, d });
      else if (t.hunting) {
        t.hunting = false;
        t.retargetAt = this.time;
      }
    }
    near.sort((a, b) => a.d - b.d || a.t.id - b.t.id);
    near.forEach(({ t }, i) => {
      const hunt = i < BOT_HUNTERS;
      if (hunt !== t.hunting) {
        t.hunting = hunt;
        t.retargetAt = this.time; // change of plan: pick a new goal now
      }
    });
  }

  /**
   * A skier bot's trigger finger. It fires when it has had a clear view of the
   * player for a moment, choosing a weapon for the range, aiming where the
   * player will be if they carry on as they are, and missing by an amount
   * that depends on how good it is.
   */
  private updateBotFire(t: Target, dt: number): void {
    const p = this.player;
    const time = this.time;
    if (!this.botsShoot || time - this.playerSpawnTime < SPAWN_GRACE || time - t.spawnTime < SPAWN_GRACE) {
      t.sees = false;
      t.sight = 0;
      t.burst = 0;
      return;
    }
    const px = p.origin.x;
    const py = p.origin.y + GLIDE_HOVER;
    const pz = p.origin.z;
    if (time >= t.nextLook) {
      t.nextLook = time + BOT_LOOK_INTERVAL;
      const d = Math.hypot(px - t.pos.x, py - t.pos.y, pz - t.pos.z);
      t.sees = d < BOT_RANGE && !this.terrain.rayBlocked(t.pos.x, t.pos.y, t.pos.z, px, py, pz);
    }
    if (!t.sees) {
      t.sight = 0;
      t.burst = 0;
      return;
    }
    t.sight += dt;
    if (t.sight < BOT_REACTION || time < t.nextShot) return;

    const rng = this.rng;
    const dist = Math.hypot(px - t.pos.x, py - t.pos.y, pz - t.pos.z);
    const altitude = p.origin.y - this.terrain.height(px, pz);
    // Blast up close at someone near the ground, where a miss still splashes;
    // the lance at range; the repeater in between, and as a change of pace.
    let weapon: WeaponId;
    if (t.burst > 0) weapon = W_ORB;
    else if (dist < 100 && altitude < 5) weapon = rng.next() < 0.65 ? W_ROCKET : W_ORB;
    else if (dist < 170) weapon = rng.next() < 0.3 && altitude < 5 ? W_ROCKET : W_ORB;
    else weapon = rng.next() < 0.55 ? W_LASER : W_ORB;
    const def = this.weapons[weapon];

    // Where the player will be when the shot arrives, if they carry on as they are.
    const body = t.body!;
    vset(relVel, p.velocity.x - body.velocity.x * def.inherit, p.velocity.y - body.velocity.y * def.inherit, p.velocity.z - body.velocity.z * def.inherit);
    vset(end, px, py, pz);
    const flight = leadTarget(t.pos, end, relVel, def.speed, p.onGround ? 0 : this.glide.gravity, aimAt);
    // Nobody ends up under the sand.
    const ground = this.terrain.height(aimAt.x, aimAt.z);
    if (aimAt.y < ground + GLIDE_HOVER) aimAt.y = ground + GLIDE_HOVER;
    // The blast is aimed at the ground under them rather than at them.
    if (weapon === W_ROCKET && aimAt.y - ground < 5) aimAt.y = ground + 0.3;

    let dx = aimAt.x - t.pos.x;
    let dy = aimAt.y - t.pos.y;
    let dz = aimAt.z - t.pos.z;
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    // Miss by a little or a lot. The longer the shot takes to arrive, the
    // more the guess about where they will be is worth doubting. The lance
    // is the careful shot: it is aimed several times as well as the rest.
    const sigma =
      (BOT_ERROR_BEST + (BOT_ERROR_WORST - BOT_ERROR_BEST) * (1 - this.botAccuracy)) *
      (1 + flight * 0.5) *
      (weapon === W_LASER ? BOT_LANCE_CARE : 1);
    const yaw = Math.atan2(-dx, -dz) + (rng.next() + rng.next() - 1) * sigma;
    const pitch = Math.asin(dy < -1 ? -1 : dy > 1 ? 1 : dy) + (rng.next() + rng.next() - 1) * sigma;
    angleVectors(yaw, pitch, botFwd);

    vma(start, t.pos, botFwd, t.radius + 0.4);
    this.launch(def, t.id, start, botFwd, body.velocity);

    if (weapon === W_ORB) {
      if (t.burst <= 0) t.burst = BOT_BURST;
      t.burst--;
      t.nextShot = time + (t.burst > 0 ? BOT_BURST_SPACING : rng.range(1.3, 2.2));
    } else {
      t.nextShot = time + (weapon === W_ROCKET ? rng.range(1.6, 2.6) : rng.range(2.2, 3.4));
    }
  }

  private updateProjectiles(dt: number): void {
    const { boundsMin: bmin, boundsMax: bmax } = this.map;
    const p = this.player;
    for (const pr of this.projectiles) {
      if (!pr.active) continue;
      const def = this.weapons[pr.weapon];
      const mine = pr.owner === PLAYER;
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
      let hitPlayer = false;

      // Orbs are tested in their own frame of reference, so that one moving
      // into a slow projectile registers too.
      if (mine) {
        for (const t of this.targets) {
          if (!t.alive) continue;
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
      } else {
        // A bot's shot passes through other targets: the player is all it can hit.
        const f = segmentSphere(
          pos.x,
          pos.y,
          pos.z,
          end.x - p.velocity.x * dt,
          end.y - p.velocity.y * dt,
          end.z - p.velocity.z * dt,
          p.origin.x,
          p.origin.y + GLIDE_HOVER,
          p.origin.z,
          GLIDE_RADIUS + def.hitRadius,
        );
        if (f >= 0 && f < best) {
          best = f;
          hitPlayer = true;
        }
      }

      if (hitTarget || hitPlayer) {
        vset(hitPos, pos.x + (end.x - pos.x) * best, pos.y + (end.y - pos.y) * best, pos.z + (end.z - pos.z) * best);
        if (hitTarget) vset(hitNormal, hitPos.x - hitTarget.pos.x, hitPos.y - hitTarget.pos.y, hitPos.z - hitTarget.pos.z);
        else vset(hitNormal, hitPos.x - p.origin.x, hitPos.y - p.origin.y - GLIDE_HOVER, hitPos.z - p.origin.z);
        if (vnormalize(hitNormal, hitNormal) === 0) vnormalize(hitNormal, vset(hitNormal, -pr.vel.x, -pr.vel.y, -pr.vel.z));
        vnormalize(dir, pr.vel);
        pr.active = false;
        vcopy(pos, hitPos);
        // Announce the impact first: what follows may kill and move the player.
        this.events.push({
          type: 'impact',
          weapon: def.id,
          projId: pr.id,
          owner: pr.owner,
          pos: vclone(hitPos),
          normal: vclone(hitNormal),
          direct: true,
        });
        if (hitTarget) {
          let damaged = this.damageTarget(hitTarget, def.damage, def.id, hitPos, false, dir);
          if (def.splashRadius > 0) {
            damaged = this.splashTargets(hitPos, def, hitTarget) || damaged;
            this.splashPlayer(hitPos, def, PLAYER, hitPos);
          }
          if (damaged) this.stats[def.id].hits++;
        } else {
          const points = def.damage * this.botDamage;
          this.knockPlayer(dir, points);
          this.damagePlayer(points, pr.owner, def.id, pr.from);
        }
      } else if (tr.fraction < 1) {
        vcopy(hitPos, tr.endpos);
        vcopy(hitNormal, tr.normal);
        pr.active = false;
        vcopy(pos, hitPos);
        this.events.push({
          type: 'impact',
          weapon: def.id,
          projId: pr.id,
          owner: pr.owner,
          pos: vclone(hitPos),
          normal: vclone(hitNormal),
          direct: false,
        });
        if (def.splashRadius > 0) {
          if (mine) {
            if (this.splashTargets(hitPos, def, null)) this.stats[def.id].hits++;
            this.splashPlayer(hitPos, def, PLAYER, hitPos);
          } else {
            this.splashPlayer(hitPos, def, pr.owner, pr.from);
          }
        }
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
   * Splash damage and knockback to the targets around one of the player's
   * explosions. Returns true if any was damaged. `ignore` is the target that
   * took the direct hit.
   */
  private splashTargets(origin: Vec3, def: WeaponDef, ignore: Target | null): boolean {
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
    return hitAny;
  }

  /**
   * Splash damage and knockback to the player from an explosion: their own
   * (which is what blast jumps are made of) or a bot's. The player is an orb
   * floating above their contact point.
   */
  private splashPlayer(origin: Vec3, def: WeaponDef, attacker: number, from: Vec3): void {
    const radius = def.splashRadius;
    const o = this.player.origin;
    const cx = o.x - origin.x;
    const cy = o.y + GLIDE_HOVER - origin.y;
    const cz = o.z - origin.z;
    const centre = Math.hypot(cx, cy, cz);
    const dist = Math.max(0, centre - GLIDE_RADIUS);
    if (dist >= radius || this.terrain.rayBlocked(origin.x, origin.y, origin.z, o.x, o.y + GLIDE_HOVER, o.z)) return;
    const points = def.splashDamage * (1 - dist / radius);
    if (centre > 1e-6) vset(dir, cx / centre, cy / centre, cz / centre);
    else vset(dir, 0, 1, 0);
    if (attacker === PLAYER) {
      // Your own blast throws you at full strength and hurts at half.
      this.knockPlayer(dir, points);
      this.damagePlayer(points * SELF_DAMAGE_SCALE, attacker, def.id, from);
    } else {
      this.knockPlayer(dir, points * this.botDamage);
      this.damagePlayer(points * this.botDamage, attacker, def.id, from);
    }
  }

  private knockPlayer(pushDir: Vec3, points: number): void {
    const p = this.player;
    const knock = Math.min(points, 200);
    vma(p.velocity, p.velocity, pushDir, knock * KNOCKBACK_PER_POINT * this.knockbackScale);
    p.jolted = true;
  }

  private damagePlayer(amount: number, attacker: number, weapon: WeaponId, from: Vec3): void {
    const p = this.player;
    const dmg = Math.round(amount);
    if (dmg <= 0) return;
    p.health -= dmg;
    p.lastDamageTime = this.time;
    this.events.push({ type: 'playerDamage', damage: dmg, attacker, weapon, from: vclone(from) });
    if (p.health <= 0) {
      this.deaths++;
      this.events.push({ type: 'playerDeath', attacker });
      this.respawnPlayer();
    }
  }
}
