// The simulation: the player, the other orbs (practice targets, and bots that
// fight back), and everyone's projectiles, advanced in fixed ticks from
// UserCmds. Nothing in here touches the DOM, three.js or wall-clock time.
//
// There are two ways to play it. In a deathmatch you come back at a spawn
// point whenever you are shot down, and so does everything else. In a battle
// royale everyone starts on the rim with a life to spare, the ground falls
// away from the outside in (see zone.ts), and the last one left wins.

import { leadTarget } from './aim';
import { Trace, segmentSphere } from './collision';
import {
  ENERGY_MAX,
  GLIDE_HOVER,
  GLIDE_RADIUS,
  type GlideTuning,
  HEALTH_REGEN_RATE,
  KILL_HEAL,
  KNOCKBACK_PER_POINT,
  MAX_HEALTH_BONUS,
  MAX_HEALTH_GAIN,
  MAX_HEALTH_LOSS,
  MUZZLE_FORWARD,
  PLAYER_MAX_HEALTH,
  ROYALE_MAX_LIVES,
  PICKUP_DAMAGE_FACTOR,
  PICKUP_DAMAGE_TIME,
  PICKUP_HEALTH,
  PICKUP_REACH,
  PLAYERS_PER_DROP,
  RESPAWN_DELAY,
  DROP_FALL_SPEED,
  DROP_HEIGHT,
  DROP_HOVER,
  DROP_INTERVAL_MAX,
  DROP_INTERVAL_MIN,
  ROYALE_START_LIVES,
  BURST_COOLDOWN,
  DEATHMATCH_SCORE,
  BURST_SPEED,
  PULSE_COOL_TIME,
  PULSE_HEAT_TIME,
  SELF_DAMAGE_SCALE,
  TICK_DT,
  TUNING_GLIDE,
} from './constants';
import { type GlideBody, type GlideEnv, glideMove, placeOnTerrain } from './glide';
import type { MapData } from './mapdef';
import { Rng } from './rng';
import { TARGET_RESPAWN_DELAY, type Target, type TargetCtx, createTarget, knockTarget, placeTarget, updateTarget } from './targets';
import { Heightfield } from './terrain';
import {
  type GameEvent,
  type GameMode,
  NOBODY,
  PLAYER,
  type PickupKind,
  type PlayerState,
  type UserCmd,
  emptyCmd,
  WEAPON_COUNT,
  W_ORB,
  W_ROCKET,
  type WeaponId,
} from './types';
import { type Vec3, angleVectors, vclone, vcopy, vec3, vma, vnormalize, vset } from './vec';
import { WEAPONS, type WeaponDef, damageAt } from './weapons';
import { type Zone, advanceZone, createZone } from './zone';

export interface Projectile {
  /** Ticks into the past at which this shot meets other people: how late its owner sees them. */
  back?: number;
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

/** Something to pick up, fallen (or falling) from the sky. */
export interface Pickup {
  id: number;
  kind: PickupKind;
  active: boolean;
  pos: Vec3;
  /** Position at the previous tick, for render interpolation. */
  prev: Vec3;
  /** Still on its way down. */
  falling: boolean;
}

/**
 * Team mode: a few players on the same side. They cannot hurt one another,
 * and the match is won by the last team with anyone left in it. Each still
 * has their own health and their own lives.
 */
export interface Team {
  id: number;
  /** Who is in it: PLAYER, and target ids. */
  members: number[];
  /** Spare lives, which they hold in common. */
  lives: number;
  /** Every one of them has been knocked out of the match. */
  out: boolean;
}

export interface WeaponStats {
  shots: number;
  /** Shots that damaged at least one target. */
  hits: number;
  damage: number;
  kills: number;
}

/**
 * The burst: a shove, all at once, the way the movement keys point (straight
 * ahead with none held). Whatever speed the body had against it is thrown
 * away first: a burst the other way sends you the other way. Returns whether
 * it went off (it does nothing unless asked for and `ready`).
 */
function burstMove(b: GlideBody, cmd: UserCmd, ready: boolean): boolean {
  if (!cmd.burst || !ready) return false;
  const f = cmd.forward === 0 && cmd.right === 0 ? 1 : cmd.forward;
  const sy = Math.sin(cmd.yaw);
  const cy = Math.cos(cmd.yaw);
  const bx = -sy * f + cy * cmd.right;
  const bz = -cy * f - sy * cmd.right;
  const bl = Math.hypot(bx, bz) || 1;
  const ux = bx / bl;
  const uz = bz / bl;
  const along = b.velocity.x * ux + b.velocity.z * uz;
  if (along < 0) {
    b.velocity.x -= ux * along;
    b.velocity.z -= uz * along;
  }
  b.velocity.x += ux * BURST_SPEED;
  b.velocity.z += uz * BURST_SPEED;
  return true;
}

/** What a person at the controls of a target is taken to be holding before any word has come from them. */
const IDLE: UserCmd = { ...emptyCmd(), ski: true };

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
const spot = vec3();
/** Where someone a bot is looking at is (the centre of their orb) and how they are moving: see World.mark(). */
const markPos = vec3();
const markVel = vec3();

/** How many bots close in on the player at once in a deathmatch, and from how far away anyone is hunted. */
const BOT_HUNTERS = 3;
const BOT_HUNT_RANGE = 700;
/** Bots open fire inside this distance, given a clear line of sight... */
const BOT_RANGE = 280;
/** ...which they check this often... */
const BOT_LOOK_INTERVAL = 0.12;
/** ...and only after having had their prey in view for this long. */
const BOT_REACTION = 0.6;
/** Nobody is shot at for this long after appearing. */
const SPAWN_GRACE = 2.5;
/** Aim error (standard deviation, radians) of a perfect shot and of a hopeless one. */
const BOT_ERROR_BEST = (0.6 * Math.PI) / 180;
const BOT_ERROR_WORST = (7.5 * Math.PI) / 180;
const BOT_BURST = 5;
const BOT_BURST_SPACING = 0.13;
/** A bot in a free-for-all keeps after whoever it has unless someone else is this much closer. */
const BOT_LOYALTY = 1.3;

/** The most a shot is ever started ahead for a far-off player: a tenth of a second. */
const MAX_LEAD_TICKS = 12;
/** How many ticks of where everybody was are kept, for shots from players who see the world late. */
const PAST_TICKS = 48;
/** Kept for each: where, how fast, and whether up at all. */
const PAST_STRIDE = 7;
const sawPos = vec3();
const sawVel = vec3();
const hitAt = vec3();

/** Battle royale: anyone this far below where the sand used to be is gone. */
const VOID_DEPTH = 50;
/** Whoever hurt you within this long of your going over the edge gets the credit for it. */
const FALL_CREDIT_TIME = 8;
/** Nobody comes back once there is less ground than this left to come back to. */
const LAST_GROUND = 30;
/** Those knocked out watch the rest of the match from this far above the sand. */
const SPECTATOR_HEIGHT = 55;

export class World {
  readonly map: MapData;
  readonly mode: GameMode;
  /** A battle royale of either kind: the ground goes, and lives are what bring you back. */
  readonly royale: boolean;
  /** Team mode: the teams (empty otherwise). The player's is the first. */
  readonly teams: Team[] = [];
  /** What a player's health starts at, and settles back to. */
  readonly healthBase = PLAYER_MAX_HEALTH;
  /** The ground. In a battle royale it is this match's own, because it changes as the match goes on. */
  readonly terrain: Heightfield;
  readonly player: PlayerState;
  /** Player origin at the previous tick, for render interpolation. */
  readonly prevOrigin: Vec3 = vec3();
  readonly projectiles: Projectile[] = [];
  readonly targets: Target[] = [];
  /** What has fallen from the sky and not yet been taken. */
  readonly pickups: Pickup[] = [];
  /** When the next batch falls. */
  nextDropAt = 0;
  /** Appended to as things happen; the presentation layer drains it. */
  readonly events: GameEvent[] = [];
  readonly stats: WeaponStats[] = [];
  /** Battle royale: where the edge of the ground is, and what it is doing. */
  readonly zone: Zone;

  tick = 0;
  time = 0;
  topSpeed = 0;
  deaths = 0;
  /** Battle royale: only one player is left (or none). The ground stops falling and nothing more is decided. */
  over = false;
  /** Battle royale: where the player finished (1 for the winner), or 0 while they are still in it. */
  place = 0;
  /** Battle royale: the most spare lives anyone may hold just now. It falls as the ground goes. */
  lifeCap = ROYALE_MAX_LIVES;

  /** Movement tuning. Fields may be changed at any time. */
  readonly glide: GlideTuning = { ...TUNING_GLIDE };
  /** This world's weapon definitions; safe to adjust at runtime. */
  readonly weapons: WeaponDef[] = WEAPONS.map((w) => ({ ...w }));
  /** Multiplier on all knockback the player receives. */
  knockbackScale = 1;
  /** Multiplier on how fast the training targets travel. */
  targetSpeed = 1;
  /** Skier bots hunt and fire on sight. */
  botsShoot = true;
  /** 0..1: how well they aim. */
  botAccuracy = 0.5;
  /** Hard bots: quicker to open fire, firing far more, and missing far less. */
  botHard = false;
  /** Multiplier on the damage (and knockback) their shots do to the player. */
  botDamage = 0.4;
  /** Health everyone gets back, per second. */
  healthRegen = HEALTH_REGEN_RATE;
  /** Fraction of the damage done to another player that is added to the attacker's maximum health. */
  healthGain = MAX_HEALTH_GAIN;
  /** How long the repeater fires before it overheats, and how long it then takes to cool. */
  pulseHeatTime = PULSE_HEAT_TIME;
  pulseCoolTime = PULSE_COOL_TIME;
  /** Deathmatch: kills so far, by who made them (PLAYER, or a target's id), and how many win it. */
  readonly scores = new Map<number, number>();
  scoreLimit = DEATHMATCH_SCORE;
  /** Battle royale: how fast the ground's timetable runs. */
  zonePace = 1;

  /**
   * How long word from each far-off player takes to get here and back, in seconds, by who they are
   * (PLAYER or a target id). Their shots are started that far along (see launch).
   */
  readonly lag = new Map<number, number>();
  /**
   * Online, on the server: for each far-off player, the tick at which they were being shown everybody
   * else when they sent the command now being acted on. Their shots are judged against the world as it
   * was then, so that what was under the crosshair is what is hit.
   */
  readonly view = new Map<number, number>();
  /** Where everybody was over the last few ticks: the player first, then each target. */
  private past: Float64Array | null = null;
  /** While a late shot is being caught up, how many ticks short of the present it still is. */
  private catching = 0;

  private readonly rng: Rng;
  private readonly glideEnv: GlideEnv;
  private readonly botEnv: GlideEnv;
  private readonly targetCtx: TargetCtx;
  private nextProjectileId = 1;
  private readonly teamSize: number;
  /** Team mode: which team each player (PLAYER or a target id) is on. */
  private readonly teamOf = new Map<number, Team>();
  /** When the player last appeared at a spawn point. */
  private playerSpawnTime = 0;
  /** Who last hurt the player (other than themselves), and when. */
  private playerHitBy = NOBODY;
  private playerHitTime = -100;
  /** Filled in by mark(): whether the one just looked up is on the ground, and when they appeared. */
  private markGrounded = false;
  private markSpawnTime = 0;

  constructor(map: MapData, seed = 1337) {
    this.map = map;
    this.zone = createZone(map.royale?.rim, map.royale?.close, map.royale?.curve);
    const size = map.royale?.teamSize ?? 1;
    this.mode = !map.royale ? 'deathmatch' : size === 2 ? 'duos' : size > 1 ? 'teams' : 'royale';
    this.royale = !!map.royale;
    this.teamSize = size;
    const t = map.terrain;
    this.terrain = map.royale ? new Heightfield(t.cells, t.cellSize, t.heights) : t;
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
      refire: [0, 0],
      health: PLAYER_MAX_HEALTH,
      maxHealth: PLAYER_MAX_HEALTH,
      lastDamageTime: -100,
      alive: true,
      down: false,
      respawnAt: 0,
      damageUntil: -1,
      lives: 0,
      burstAt: 0,
      heat: 0,
      overheated: false,
    };
    this.glideEnv = {
      terrain: this.terrain,
      tuning: this.glide,
      playRadius: map.playRadius,
      ceiling: map.ceiling,
      emit: (e) => this.events.push(e),
    };
    // Bots share the terrain and tuning but nobody needs to hear them land.
    this.botEnv = { ...this.glideEnv, emit: undefined };
    this.targetCtx = { dt: TICK_DT, time: 0, rng: this.rng, speedScale: 1, glide: this.botEnv, safeRadius: map.playRadius };
    for (let i = 0; i < WEAPON_COUNT; i++) this.stats.push({ shots: 0, hits: 0, damage: 0, kills: 0 });
    map.targets.forEach((def, i) => this.targets.push(createTarget(i, def, this.rng, this.botEnv)));
    this.nextDropAt = this.rng.range(DROP_INTERVAL_MIN, DROP_INTERVAL_MAX);
    if (map.royale) this.lineUp(map.royale.ring);
    else this.respawnPlayer(0);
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

  /** How many players (you and the skier bots) there are in all; in team mode, how many teams. */
  get players(): number {
    if (this.teams.length) return this.teams.length;
    let n = 1;
    for (const t of this.targets) if (t.body) n++;
    return n;
  }

  /** The player is in the world and on their feet: not knocked out, and not waiting to come back. */
  private get playerUp(): boolean {
    return this.player.alive && !this.player.down;
  }

  /** Battle royale: how many of them (players, or teams) have not been knocked out of the match. */
  get standing(): number {
    if (this.teams.length) return this.teams.reduce((n, team) => n + (team.out ? 0 : 1), 0);
    let n = this.player.alive ? 1 : 0;
    for (const t of this.targets) if (t.body && !t.out) n++;
    return n;
  }

  /** Battle royale: everyone evenly spaced round the rim, facing in, with a life in hand. */
  private lineUp(ring: number): void {
    const bots = this.targets.filter((t) => t.body);
    const n = bots.length + 1;
    const turn = this.rng.range(0, Math.PI * 2);
    this.terrain.collapseRadius = this.zone.radius;
    const size = this.teamSize;
    const groups = n / size;
    for (let i = 0; i < n; i++) {
      // Teams start together: each team has its own stretch of the rim, its members a short way apart.
      const g = Math.floor(i / size);
      const a = size > 1 ? turn + (g / groups) * Math.PI * 2 + ((i % size) - (size - 1) / 2) * (22 / ring) : turn + (i / n) * Math.PI * 2;
      const x = Math.cos(a) * ring;
      const z = Math.sin(a) * ring;
      if (i === 0) {
        this.placePlayer(x, z, Math.atan2(x, z));
      } else {
        const t = bots[i - 1];
        placeTarget(t, this.rng, 0, this.botEnv, x, z);
        t.lives = ROYALE_START_LIVES;
      }
      if (size > 1) {
        let team = this.teams[g];
        if (!team) {
          team = { id: g, members: [], lives: size, out: false };
          this.teams.push(team);
        }
        const id = i === 0 ? PLAYER : bots[i - 1].id;
        team.members.push(id);
        this.teamOf.set(id, team);
      }
    }
    this.player.lives = ROYALE_START_LIVES;
    if (size > 1) this.lifeCap = size + 2;
    this.shareLives();
  }

  /** Are these two (PLAYER or target ids) on the same team? Never, when there are no teams. */
  private allies(a: number, b: number): boolean {
    const team = this.teamOf.get(a);
    return team !== undefined && team === this.teamOf.get(b);
  }

  /** Teams: show every member the team's stock of lives as their own, which is what everything else reads. */
  private shareLives(): void {
    for (const team of this.teams) {
      for (const id of team.members) (id === PLAYER ? this.player : this.targets[id]).lives = team.lives;
    }
  }

  /** Stand the player on the ground at (x, z), good as new. */
  private placePlayer(x: number, z: number, yaw: number): void {
    const p = this.player;
    // The position only says where; the ground says how high.
    placeOnTerrain(p, this.terrain, x, z);
    vcopy(this.prevOrigin, p.origin);
    p.energy = ENERGY_MAX;
    p.energyDelay = 0;
    p.yaw = yaw;
    p.pitch = 0;
    p.maxHealth = PLAYER_MAX_HEALTH;
    p.health = p.maxHealth;
    p.lastDamageTime = -100;
    p.alive = true;
    p.down = false;
    p.damageUntil = -1;
    p.heat = 0;
    p.overheated = false;
    this.playerSpawnTime = this.time;
    this.playerHitBy = NOBODY;
    this.events.push({ type: 'respawn', yaw });
  }

  /**
   * Move the player to a spawn point (a specific one, or a random one). Not
   * in a battle royale, where lives are what bring you back.
   */
  respawnPlayer(index = -1): void {
    if (this.royale) return;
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
    this.placePlayer(sp.pos.x, sp.pos.z, sp.yaw);
  }

  /** Height of the eye (and of the muzzle) above the player's origin. */
  eyeHeight(): number {
    return GLIDE_HOVER;
  }

  /**
   * The player's own movement for one tick: the burst, and the glide. This
   * is all of a tick that a far-off player's own machine works out ahead of
   * being told (see net/client.ts), so it is kept apart, and can be run
   * `quiet`, saying nothing of what happened, when it is being gone over again.
   */
  movePlayer(cmd: UserCmd, time: number, quiet: boolean): void {
    const p = this.player;
    if (burstMove(p, cmd, time >= p.burstAt)) {
      p.burstAt = time + BURST_COOLDOWN;
      if (!quiet) this.events.push({ type: 'burst' });
    }
    glideMove(p, cmd, TICK_DT, quiet ? this.botEnv : this.glideEnv);
  }

  /**
   * A far-off player's own machine, getting ahead of the news: their own
   * movement and their own triggers for one tick, and the clock. Everything
   * else in the world is as it was last told.
   */
  predict(cmd: UserCmd): void {
    const p = this.player;
    vcopy(this.prevOrigin, p.origin);
    p.yaw = cmd.yaw;
    p.pitch = cmd.pitch;
    if (this.playerUp) {
      this.movePlayer(cmd, this.time, false);
      this.updateGun(p, cmd, TICK_DT, PLAYER);
    }
    this.tick++;
    this.time = this.tick * TICK_DT;
  }

  /** Put a person at the controls of a target (a skier), in place of the bot. Their inputs go in its `cmd`. */
  setHuman(id: number, on = true): void {
    const t = this.targets[id];
    if (!t || !t.body) throw new Error(`target ${id} cannot be played`);
    t.human = on;
    t.cmd = null;
    t.prey = NOBODY;
    t.hunting = false;
  }

  /**
   * Online, deathmatch: nobody is in this seat (PLAYER, or a target's id). Whoever was is gone from
   * the world, and does not come back until someone takes the seat (see occupy).
   */
  vacate(id: number): void {
    if (id === PLAYER) {
      const p = this.player;
      p.down = true;
      p.health = 0;
      p.respawnAt = Infinity;
      vset(p.velocity, 0, 0, 0);
      return;
    }
    const t = this.targets[id];
    this.setHuman(id, false);
    t.alive = false;
    t.health = 0;
    t.respawnAt = Infinity;
  }

  /** Online, deathmatch: a person takes a seat: an empty one, which comes to life, or (a target's) a bot's. */
  occupy(id: number): void {
    if (id === PLAYER) {
      this.player.respawnAt = this.time;
      this.scores.set(PLAYER, 0);
      return;
    }
    const t = this.targets[id];
    this.setHuman(id);
    this.scores.set(id, 0);
    if (!t.alive) t.respawnAt = Math.min(t.respawnAt, this.time);
  }

  /**
   * Online, battle royale: the person in this seat has left, and nobody is taking it over. They are
   * out of the match, quietly: no kill for anyone, and no lives lost by their team.
   */
  drop(id: number): void {
    if (id === PLAYER) {
      const p = this.player;
      if (!p.alive) return;
      p.alive = false;
      p.down = false;
      p.health = 0;
    } else {
      const t = this.targets[id];
      t.human = false;
      t.cmd = null;
      if (t.out) return;
      t.alive = false;
      t.out = true;
      t.health = 0;
      t.respawnAt = Infinity;
    }
    this.memberOut(id, NOBODY);
    this.checkOver();
  }

  /** Number the shots fired from here on from `n` (so that two numberings need never meet). */
  projectileIdsFrom(n: number): void {
    this.nextProjectileId = n;
  }

  /** One tick of a target with a person at its controls: what the player's own tick is, with their inputs. */
  private updateHuman(t: Target, dt: number): void {
    const cmd = t.cmd ?? IDLE;
    const b = t.body!;
    if (burstMove(b, cmd, this.time >= t.burstAt)) t.burstAt = this.time + BURST_COOLDOWN;
    glideMove(b, cmd, dt, this.botEnv);
    vset(t.pos, b.origin.x, b.origin.y + GLIDE_HOVER, b.origin.z);
    vcopy(t.vel, b.velocity);
    this.updateGun(t, cmd, dt, t.id);
  }

  /** Bots do less than full damage to people (`botDamage`); people do all of theirs to one another. */
  private soften(attacker: number): number {
    return attacker >= 0 && !this.targets[attacker].human ? this.botDamage : 1;
  }

  /** Advance the whole simulation by one fixed tick. */
  step(cmd: UserCmd): void {
    const dt = TICK_DT;
    const p = this.player;
    const royale = this.royale;

    // Remember where everything was, for interpolated rendering.
    vcopy(this.prevOrigin, p.origin);
    for (const pr of this.projectiles) if (pr.active) vcopy(pr.prev, pr.pos);
    for (const t of this.targets) vcopy(t.prev, t.pos);

    p.yaw = cmd.yaw;
    p.pitch = cmd.pitch;
    if (p.down && p.alive && this.time >= p.respawnAt) this.revivePlayer();
    if (this.playerUp) {
      this.movePlayer(cmd, this.time, false);
      // When you are flying, all of your speed counts.
      const speed = Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z);
      if (speed > this.topSpeed) this.topSpeed = speed;
      this.updateGun(p, cmd, dt, PLAYER);
    }
    if (this.view.size > 0) this.remember();
    this.updateProjectiles(dt);

    if (royale && !this.over) {
      if (advanceZone(this.zone, dt * this.zonePace)) this.events.push({ type: 'zone' });
      this.terrain.collapseRadius = this.zone.radius;
      // Fewer lives can be held as the match goes on: three, then two, then one.
      // (For a team's shared stock: five, then three, then one.)
      const third = Math.min(2, Math.floor(this.zone.progress * 3));
      const cap = this.teams.length ? Math.max(1, this.teamSize + 2 - third * 2) : ROYALE_MAX_LIVES - third;
      if (cap < this.lifeCap) {
        this.lifeCap = cap;
        if (p.lives > cap) p.lives = cap;
        for (const t of this.targets) if (t.lives > cap) t.lives = cap;
        for (const team of this.teams) if (team.lives > cap) team.lives = cap;
        this.events.push({ type: 'lifeCap', cap });
      }
    }

    const ctx = this.targetCtx;
    ctx.time = this.time;
    ctx.speedScale = this.targetSpeed;
    ctx.safeRadius = this.safeRadius();
    if (this.tick % 60 === 0) {
      if (royale) this.choosePrey();
      else this.assignHunters();
    }
    for (const t of this.targets) {
      if (!t.alive) {
        if (this.time >= t.respawnAt) this.reviveTarget(t);
        continue;
      }
      if (t.human) {
        this.updateHuman(t, dt);
        continue;
      }
      if (t.body && t.prey !== NOBODY) this.followPrey(t);
      updateTarget(t, ctx);
      if (t.body) this.updateBotFire(t, dt);
    }

    if (royale && !this.over) this.updateFalls();
    this.updatePickups(dt);

    // Health comes back by itself, slowly, for every player.
    const heal = this.healthRegen * dt;
    if (heal > 0) {
      if (this.playerUp && p.health < p.maxHealth) p.health = Math.min(p.maxHealth, p.health + heal);
      for (const t of this.targets) {
        if (t.body && t.alive && t.health < t.maxHealth) t.health = Math.min(t.maxHealth, t.health + heal);
      }
    }

    this.shareLives();
    this.tick++;
    this.time = this.tick * dt;
  }

  // --- weapons -------------------------------------------------------------

  /**
   * Both weapons are always to hand, each with its own cooldown: the blast
   * on one button, the repeater on the other. The repeater also runs hot:
   * every shot heats it, it cools whenever it is not firing, and if it gets
   * all the way hot it shuts off until it is stone cold again.
   */
  private updateGun(p: { refire: [number, number]; heat: number; overheated: boolean }, cmd: UserCmd, dt: number, owner: number): void {
    const refire = p.refire;
    let pulsed = false;
    for (let i = 0; i < WEAPON_COUNT; i++) {
      if (refire[i] > 0) refire[i] -= dt;
      const held = i === W_ROCKET ? cmd.attack : cmd.pulse && !p.overheated;
      if (!held) {
        // No banking of unused time: only carry the remainder between
        // consecutive shots so sustained fire holds its exact rate.
        if (refire[i] < 0) refire[i] = 0;
      } else if (refire[i] <= 0) {
        const def = this.weapons[i];
        this.fire(def, cmd, owner);
        refire[i] += def.refire;
        if (i === W_ORB) {
          pulsed = true;
          p.heat += def.refire / this.pulseHeatTime;
          if (p.heat >= 1) {
            p.heat = 1;
            p.overheated = true;
          }
        }
      } else if (i === W_ORB) {
        pulsed = true; // between shots of a burst: still firing, not cooling
      }
    }
    if (!pulsed && p.heat > 0) {
      p.heat -= dt / this.pulseCoolTime;
      if (p.heat <= 0) {
        p.heat = 0;
        p.overheated = false;
      }
    }
  }

  private fire(def: WeaponDef, cmd: UserCmd, owner: number): void {
    const t = owner === PLAYER ? null : this.targets[owner];
    const p = this.player;
    // The eye is the centre of the orb, whoever's it is.
    if (t) vcopy(eye, t.pos);
    else vset(eye, p.origin.x, p.origin.y + this.eyeHeight(), p.origin.z);
    angleVectors(cmd.yaw, cmd.pitch, fwd);

    // Shots come from the eye so they land exactly on the crosshair. They
    // start a little way out, unless the ground is closer than that.
    vma(start, eye, fwd, MUZZLE_FORWARD);
    this.terrain.traceRay(tr, eye, start);
    if (tr.fraction < 1) vcopy(start, tr.endpos);

    this.launch(def, owner, start, fwd, t ? t.body!.velocity : p.velocity, this.lag.get(owner) ?? 0);
    if (!t) this.stats[def.id].shots++;
  }

  /** Put a projectile into the world. `velocity` is the shooter's own, part of which the shot may carry. */
  private launch(def: WeaponDef, owner: number, from: Vec3, direction: Vec3, velocity: Vec3, lag = 0): void {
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
    // A far-off player pressed the trigger a moment before the word of it got here: the shot is put
    // where it would by now have been, so that it is where they see it.
    const ticks = Math.min(MAX_LEAD_TICKS, Math.max(0, Math.round(lag / TICK_DT)));
    // And it meets people where its owner saw them: as long ago as their picture was old, less what has
    // just been made up.
    const view = this.view.get(owner);
    pr.back = view === undefined ? 0 : Math.max(0, Math.min(PAST_TICKS - 1, Math.round(this.tick + 1 - view) - ticks));
    const e: GameEvent = { type: 'fire', weapon: def.id, projId: pr.id, owner, pos: vclone(from), dir: vclone(direction), vel: vclone(pr.vel) };
    if (ticks > 0) e.lead = ticks * TICK_DT;
    this.events.push(e);
    for (let i = 0; i < ticks && pr.active; i++) {
      this.catching = ticks - i;
      this.advanceProjectile(pr, TICK_DT);
    }
    this.catching = 0;
  }

  /** Note where everybody is this tick. */
  private remember(): void {
    const n = this.targets.length + 1;
    if (!this.past || this.past.length !== n * PAST_TICKS * PAST_STRIDE) this.past = new Float64Array(n * PAST_TICKS * PAST_STRIDE);
    const a = this.past;
    let o = (this.tick % PAST_TICKS) * n * PAST_STRIDE;
    const p = this.player;
    a[o] = p.origin.x;
    a[o + 1] = p.origin.y + GLIDE_HOVER;
    a[o + 2] = p.origin.z;
    a[o + 3] = p.velocity.x;
    a[o + 4] = p.velocity.y;
    a[o + 5] = p.velocity.z;
    a[o + 6] = this.playerUp ? 1 : 0;
    for (const t of this.targets) {
      o += PAST_STRIDE;
      a[o] = t.pos.x;
      a[o + 1] = t.pos.y;
      a[o + 2] = t.pos.z;
      a[o + 3] = t.vel.x;
      a[o + 4] = t.vel.y;
      a[o + 5] = t.vel.z;
      a[o + 6] = t.alive ? 1 : 0;
    }
  }

  /**
   * Where somebody (-1 the player, else a target's place in the list) was, and how fast, `back` ticks
   * ago: into `sawPos` and `sawVel`. False if they were not up then, or it is too long ago to say.
   */
  private saw(index: number, back: number): boolean {
    const a = this.past;
    if (!a || back >= PAST_TICKS || back > this.tick) return false;
    const n = this.targets.length + 1;
    const o = ((this.tick - back) % PAST_TICKS) * n * PAST_STRIDE + (index + 1) * PAST_STRIDE;
    if (a[o + 6] === 0) return false;
    vset(sawPos, a[o], a[o + 1], a[o + 2]);
    vset(sawVel, a[o + 3], a[o + 4], a[o + 5]);
    return true;
  }

  // --- bots ----------------------------------------------------------------

  /** Is this player (PLAYER, or a target's id) in the world right now? */
  /** Deathmatch: whichever person (the player, or anyone else who is one) is up and nearest to this bot. */
  private nearestPerson(t: Target): number {
    let who = NOBODY;
    let best = Infinity;
    if (this.playerUp) {
      const p = this.player.origin;
      best = Math.hypot(p.x - t.pos.x, p.y + GLIDE_HOVER - t.pos.y, p.z - t.pos.z);
      who = PLAYER;
    }
    for (const o of this.targets) {
      if (!o.human || !o.alive) continue;
      const d = Math.hypot(o.pos.x - t.pos.x, o.pos.y - t.pos.y, o.pos.z - t.pos.z);
      if (d < best) {
        best = d;
        who = o.id;
      }
    }
    return who;
  }

  private living(id: number): boolean {
    if (id === PLAYER) return this.playerUp;
    const t = this.targets[id];
    return t !== undefined && t.alive;
  }

  /**
   * Look someone up for a bot that is after them: where the centre of their
   * orb is and how it is moving go into `markPos` and `markVel`, the rest
   * into the fields beside them.
   */
  private mark(id: number): void {
    if (id === PLAYER) {
      const p = this.player;
      vset(markPos, p.origin.x, p.origin.y + GLIDE_HOVER, p.origin.z);
      vcopy(markVel, p.velocity);
      this.markGrounded = p.onGround;
      this.markSpawnTime = this.playerSpawnTime;
    } else {
      const t = this.targets[id];
      vcopy(markPos, t.pos);
      vcopy(markVel, t.vel);
      this.markGrounded = t.body ? t.body.onGround : false;
      this.markSpawnTime = t.spawnTime;
    }
  }

  /** Give a bot someone new to go after (or nobody), and have it think again about where it is heading. */
  private setPrey(t: Target, prey: number): void {
    if (t.prey === prey) return;
    t.prey = prey;
    t.hunting = prey !== NOBODY;
    t.sees = false;
    t.sight = 0;
    t.burst = 0;
    t.retargetAt = this.time;
  }

  /** Keep a hunting bot's idea of where its prey is up to date, and call it off if they are gone. */
  private followPrey(t: Target): void {
    if (!this.living(t.prey)) {
      this.setPrey(t, NOBODY);
    } else if (t.prey === PLAYER) {
      t.preyX = this.player.origin.x;
      t.preyZ = this.player.origin.z;
    } else {
      const q = this.targets[t.prey];
      t.preyX = q.pos.x;
      t.preyZ = q.pos.z;
    }
  }

  /** Deathmatch: the nearest few skier bots close in on the player; the rest go about their business. */
  private assignHunters(): void {
    const p = this.player;
    const o = p.origin;
    const near: { t: Target; d: number }[] = [];
    for (const t of this.targets) {
      if (!t.body) continue;
      const d = t.alive && this.playerUp && this.botsShoot ? Math.hypot(t.pos.x - o.x, t.pos.z - o.z) : Infinity;
      if (d < BOT_HUNT_RANGE) near.push({ t, d });
      else this.setPrey(t, NOBODY);
    }
    near.sort((a, b) => a.d - b.d || a.t.id - b.t.id);
    near.forEach(({ t }, i) => this.setPrey(t, i < BOT_HUNTERS ? PLAYER : NOBODY));
  }

  /** Battle royale: every bot goes after whoever is nearest to it, the player or another bot. */
  private choosePrey(): void {
    const p = this.player;
    for (const t of this.targets) {
      if (!t.body || !t.alive || t.human) continue;
      if (!this.botsShoot) {
        this.setPrey(t, NOBODY);
        continue;
      }
      let best = NOBODY;
      let bestD = BOT_HUNT_RANGE;
      let current = Infinity;
      if (this.playerUp && !this.allies(t.id, PLAYER)) {
        const d = Math.hypot(p.origin.x - t.pos.x, p.origin.z - t.pos.z);
        if (t.prey === PLAYER) current = d;
        if (d < bestD) {
          bestD = d;
          best = PLAYER;
        }
      }
      for (const q of this.targets) {
        if (q === t || !q.body || !q.alive || this.allies(t.id, q.id)) continue;
        const d = Math.hypot(q.pos.x - t.pos.x, q.pos.z - t.pos.z);
        if (q.id === t.prey) current = d;
        if (d < bestD) {
          bestD = d;
          best = q.id;
        }
      }
      // Not forever changing its mind between two who are about as far away.
      if (current < BOT_HUNT_RANGE && current < bestD * BOT_LOYALTY) best = t.prey;
      this.setPrey(t, best);
    }
  }

  /**
   * A skier bot's trigger finger. It fires when it has had a clear view of
   * its prey for a moment, choosing a weapon for the range, aiming where they
   * will be if they carry on as they are, and missing by an amount that
   * depends on how good it is.
   */
  private updateBotFire(t: Target, dt: number): void {
    const time = this.time;
    // Its repeater cools whenever it is not in the middle of a burst, as yours does when you let go.
    if (t.burst <= 0 && t.heat > 0) {
      t.heat -= dt / this.pulseCoolTime;
      if (t.heat <= 0) {
        t.heat = 0;
        t.overheated = false;
      }
    }
    const hard = this.botHard;
    // In a deathmatch any bot that can see the player has a go, whether or not it is one of the hunters.
    // (Any person, that is: the nearest of them.)
    const prey = this.royale ? t.prey : this.nearestPerson(t);
    if (!this.botsShoot || this.over || prey === NOBODY || !this.living(prey)) {
      t.sees = false;
      t.sight = 0;
      t.burst = 0;
      return;
    }
    this.mark(prey);
    if (time - this.markSpawnTime < SPAWN_GRACE || time - t.spawnTime < SPAWN_GRACE) {
      t.sees = false;
      t.sight = 0;
      t.burst = 0;
      return;
    }
    const px = markPos.x;
    const py = markPos.y;
    const pz = markPos.z;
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
    if (t.sight < (hard ? BOT_REACTION * 0.5 : BOT_REACTION) || time < t.nextShot) return;

    const rng = this.rng;
    const dist = Math.hypot(px - t.pos.x, py - t.pos.y, pz - t.pos.z);
    const altitude = py - GLIDE_HOVER - this.terrain.height(px, pz);
    // Blast at someone near the ground, where a miss still splashes, and the
    // more readily the closer they are; the repeater otherwise, in bursts.
    let weapon: WeaponId;
    if (t.burst > 0) weapon = W_ORB;
    else if (altitude < 5) weapon = rng.next() < (dist < 100 ? 0.65 : dist < 170 ? 0.4 : 0.25) ? W_ROCKET : W_ORB;
    else weapon = rng.next() < 0.12 ? W_ROCKET : W_ORB;
    // An overheated repeater is no use: the blast has to do until it has cooled.
    if (weapon === W_ORB && t.overheated) {
      weapon = W_ROCKET;
      t.burst = 0;
    }
    const def = this.weapons[weapon];

    // Where they will be when the shot arrives, if they carry on as they are.
    const body = t.body!;
    vset(relVel, markVel.x - body.velocity.x * def.inherit, markVel.y - body.velocity.y * def.inherit, markVel.z - body.velocity.z * def.inherit);
    vset(end, px, py, pz);
    const flight = leadTarget(t.pos, end, relVel, def.speed, this.markGrounded ? 0 : this.glide.gravity, aimAt);
    // Nobody ends up under the sand.
    const ground = this.terrain.height(aimAt.x, aimAt.z);
    if (aimAt.y < ground + GLIDE_HOVER) aimAt.y = ground + GLIDE_HOVER;
    // The blast is aimed at the ground under them rather than at them.
    if (weapon === W_ROCKET && aimAt.y - ground < 5) aimAt.y = ground + 0.3;
    // ...and high enough to allow for how far the shot will fall on the way.
    aimAt.y += 0.5 * def.drop * flight * flight;

    let dx = aimAt.x - t.pos.x;
    let dy = aimAt.y - t.pos.y;
    let dz = aimAt.z - t.pos.z;
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    // Miss by a little or a lot. The longer the shot takes to arrive, the
    // more the guess about where they will be is worth doubting.
    const sigma = (BOT_ERROR_BEST + (BOT_ERROR_WORST - BOT_ERROR_BEST) * (1 - this.botAccuracy)) * (1 + flight * 0.5) * (hard ? 0.35 : 1);
    const yaw = Math.atan2(-dx, -dz) + (rng.next() + rng.next() - 1) * sigma;
    const pitch = Math.asin(dy < -1 ? -1 : dy > 1 ? 1 : dy) + (rng.next() + rng.next() - 1) * sigma;
    angleVectors(yaw, pitch, botFwd);

    vma(start, t.pos, botFwd, t.radius + 0.4);
    this.launch(def, t.id, start, botFwd, body.velocity);

    if (weapon === W_ORB) {
      if (t.burst <= 0) t.burst = hard ? BOT_BURST * 2 : BOT_BURST;
      t.burst--;
      t.heat += def.refire / this.pulseHeatTime;
      if (t.heat >= 1) {
        t.heat = 1;
        t.overheated = true;
        t.burst = 0;
      }
      t.nextShot = time + (t.burst > 0 ? BOT_BURST_SPACING : rng.range(1.3, 2.2) * (hard ? 0.35 : 1));
    } else {
      t.nextShot = time + rng.range(1.6, 2.6) * (hard ? 0.55 : 1);
    }
  }

  /** Bring a dead target back: where it belongs, or in a battle royale somewhere there is still ground. */
  private reviveTarget(t: Target): void {
    if (t.body && this.royale) {
      this.safeSpot(t.id);
      placeTarget(t, this.rng, this.time, this.botEnv, spot.x, spot.z);
    } else {
      placeTarget(t, this.rng, this.time, this.botEnv);
    }
    if (t.human) {
      t.burstAt = 0;
      t.refire[0] = 0;
      t.refire[1] = 0;
    }
    this.events.push({ type: 'targetSpawn', targetId: t.id });
  }

  // --- projectiles -----------------------------------------------------------

  private updateProjectiles(dt: number): void {
    for (const pr of this.projectiles) if (pr.active) this.advanceProjectile(pr, dt);
  }

  /** One shot, one tick: on its way, or into something. */
  private advanceProjectile(pr: Projectile, dt: number): void {
    const { boundsMin: bmin, boundsMax: bmax } = this.map;
    const p = this.player;
    // In a deathmatch a bot's shot passes through everything but the player.
    // In a battle royale it is every bot for itself.
    const freeForAll = this.royale;
    {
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
        return;
      }

      // Heavy shots fall as they go.
      if (def.drop > 0) pr.vel.y -= def.drop * dt;
      vma(end, pos, pr.vel, dt);
      this.terrain.traceRay(tr, pos, end);
      let best = tr.fraction;
      let hitTarget: Target | null = null;
      let hitPlayer = false;

      // Orbs are tested in their own frame of reference, so that one moving
      // into a slow projectile registers too.
      // (A shot from a player who sees the world late meets everybody where that player saw them.)
      const back = pr.back ? Math.min(PAST_TICKS - 1, pr.back + this.catching) : 0;
      // (And a person's shot is a person's shot, whichever of them fired it; a bot's finds any person.)
      const anyone = mine || freeForAll || this.targets[pr.owner]?.human === true;
      {
        for (let i = 0; i < this.targets.length; i++) {
          const t = this.targets[i];
          if (!t.alive || t.id === pr.owner || this.allies(pr.owner, t.id) || !(anyone || t.human)) continue;
          if (back > 0) {
            if (!this.saw(i, back)) continue;
          } else {
            vcopy(sawPos, t.pos);
            vcopy(sawVel, t.vel);
          }
          const f = segmentSphere(
            pos.x,
            pos.y,
            pos.z,
            end.x - sawVel.x * dt,
            end.y - sawVel.y * dt,
            end.z - sawVel.z * dt,
            sawPos.x,
            sawPos.y,
            sawPos.z,
            t.radius + def.hitRadius,
          );
          if (f >= 0 && f < best) {
            best = f;
            hitTarget = t;
            vcopy(hitAt, sawPos);
          }
        }
      }
      if (!mine && this.playerUp && !this.allies(pr.owner, PLAYER)) {
        let there = true;
        if (back > 0) there = this.saw(-1, back);
        else {
          vset(sawPos, p.origin.x, p.origin.y + GLIDE_HOVER, p.origin.z);
          vcopy(sawVel, p.velocity);
        }
        const f = there
          ? segmentSphere(
              pos.x,
              pos.y,
              pos.z,
              end.x - sawVel.x * dt,
              end.y - sawVel.y * dt,
              end.z - sawVel.z * dt,
              sawPos.x,
              sawPos.y,
              sawPos.z,
              GLIDE_RADIUS + def.hitRadius,
            )
          : -1;
        if (f >= 0 && f < best) {
          best = f;
          hitTarget = null;
          hitPlayer = true;
          vcopy(hitAt, sawPos);
        }
      }

      if (hitTarget || hitPlayer) {
        vset(hitPos, pos.x + (end.x - pos.x) * best, pos.y + (end.y - pos.y) * best, pos.z + (end.z - pos.z) * best);
        vset(hitNormal, hitPos.x - hitAt.x, hitPos.y - hitAt.y, hitPos.z - hitAt.z);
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
        // The further a shot has come, the less it does.
        const reach = damageAt(def, Math.hypot(hitPos.x - pr.from.x, hitPos.y - pr.from.y, hitPos.z - pr.from.z));
        let damaged = false;
        if (hitTarget) {
          damaged = this.damageTarget(hitTarget, def.damage * reach * (hitTarget.human ? this.soften(pr.owner) : 1), pr.owner, def.id, hitPos, false, dir);
        } else {
          const points = def.damage * reach * this.soften(pr.owner);
          this.knockPlayer(dir, points * def.knock);
          this.damagePlayer(points, pr.owner, def.id, pr.from);
        }
        if (def.splashRadius > 0) damaged = this.splash(hitPos, def, reach, pr.owner, pr.from, hitTarget, hitPlayer) || damaged;
        if (mine && damaged) this.stats[def.id].hits++;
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
          const reach = damageAt(def, Math.hypot(hitPos.x - pr.from.x, hitPos.y - pr.from.y, hitPos.z - pr.from.z));
          if (this.splash(hitPos, def, reach, pr.owner, pr.from, null, false) && mine) this.stats[def.id].hits++;
        }
      } else {
        vcopy(pos, end);
      }
    }
  }

  // --- damage --------------------------------------------------------------

  /**
   * Hurting another player makes the one who did it a little hardier: their
   * maximum health goes up by a small part of the damage. (Their health does
   * not: it has to grow into the room, at the rate health comes back.)
   */
  private reward(attacker: number, dmg: number): void {
    const gain = dmg * this.healthGain;
    if (gain <= 0) return;
    if (attacker === PLAYER) {
      const p = this.player;
      const cap = PLAYER_MAX_HEALTH + MAX_HEALTH_BONUS;
      if (p.alive && p.maxHealth < cap) p.maxHealth = Math.min(cap, p.maxHealth + gain);
    } else if (attacker >= 0) {
      const t = this.targets[attacker];
      const cap = t.def.health + MAX_HEALTH_BONUS;
      if (t.alive && t.maxHealth < cap) t.maxHealth = Math.min(cap, t.maxHealth + gain);
    }
  }

  /** How many times the usual damage someone's shots do just now (a pickup doubles it for a while). */
  private power(attacker: number): number {
    const until = attacker === PLAYER ? this.player.damageUntil : attacker >= 0 ? this.targets[attacker].damageUntil : -1;
    return this.time < until ? PICKUP_DAMAGE_FACTOR : 1;
  }

  /** Returns true if the target took damage. `attacker` is PLAYER or another target's id. */
  private damageTarget(t: Target, amount: number, attacker: number, weapon: WeaponId, at: Vec3, splash: boolean, pushDir: Vec3): boolean {
    if (!t.alive) return false;
    const dmg = Math.max(1, Math.round(amount * this.power(attacker)));
    t.health -= dmg;
    t.lastHitTime = this.time;
    t.lastHitBy = attacker;
    t.lastHitWeapon = weapon;
    knockTarget(t, pushDir, dmg * this.weapons[weapon].knock);
    if (attacker === PLAYER) this.stats[weapon].damage += dmg;
    if (t.body) {
      // A player, as far as the rules about health go: being hurt wears away
      // whatever extra it had earned, and earns the attacker a little.
      if (t.maxHealth > t.def.health) t.maxHealth = Math.max(t.def.health, t.maxHealth - dmg * MAX_HEALTH_LOSS);
      this.reward(attacker, dmg);
    }
    const killed = t.health <= 0;
    this.events.push({ type: 'hit', weapon, targetId: t.id, attacker, damage: dmg, pos: vclone(at), killed, splash });
    if (killed) this.downTarget(t, attacker, false);
    return true;
  }

  /**
   * Splash damage and knockback to everyone around an explosion: the targets
   * it can hurt, and the player (for whom their own blast is what blast jumps
   * are made of). `reach` is how much of its strength the shot had left when
   * it landed. `struck` and `struckPlayer` say who took the direct hit, and
   * so is left out. Returns true if any target was damaged.
   */
  private splash(origin: Vec3, def: WeaponDef, reach: number, attacker: number, from: Vec3, struck: Target | null, struckPlayer: boolean): boolean {
    const radius = def.splashRadius;
    let hitAny = false;
    const anyone = attacker === PLAYER || this.royale || this.targets[attacker]?.human === true;
    {
      for (const t of this.targets) {
        if (!anyone && !t.human) continue;
        // (A bot's own blast leaves it alone: they are not that careful.)
        // A person's own is another matter: it throws them, as the player's throws the player.
        const own = t.id === attacker;
        if (!t.alive || t === struck || (own ? !t.human : this.allies(attacker, t.id))) continue;
        const dx = t.pos.x - origin.x;
        const dy = t.pos.y - origin.y;
        const dz = t.pos.z - origin.z;
        const centre = Math.hypot(dx, dy, dz);
        const dist = Math.max(0, centre - t.radius);
        if (dist >= radius) continue;
        if (this.terrain.rayBlocked(origin.x, origin.y, origin.z, t.pos.x, t.pos.y, t.pos.z)) continue;
        const points = def.splashDamage * reach * (1 - (1 - def.splashMin) * (dist / radius));
        if (centre > 1e-6) vset(dir, dx / centre, dy / centre, dz / centre);
        else vset(dir, 0, 1, 0);
        if (own) {
          // At full strength for the throw, and half for the hurt.
          knockTarget(t, dir, Math.min(points, 200) * def.knock);
          this.hurtSelf(t, points * SELF_DAMAGE_SCALE, def.id);
          continue;
        }
        if (this.damageTarget(t, t.human ? points * this.soften(attacker) : points, attacker, def.id, t.pos, true, dir)) hitAny = true;
      }
    }

    // The player is an orb floating above their contact point.
    const p = this.player;
    if (struckPlayer || !this.playerUp || (attacker !== PLAYER && this.allies(attacker, PLAYER))) return hitAny;
    const o = p.origin;
    const cx = o.x - origin.x;
    const cy = o.y + GLIDE_HOVER - origin.y;
    const cz = o.z - origin.z;
    const centre = Math.hypot(cx, cy, cz);
    const dist = Math.max(0, centre - GLIDE_RADIUS);
    if (dist >= radius || this.terrain.rayBlocked(origin.x, origin.y, origin.z, o.x, o.y + GLIDE_HOVER, o.z)) return hitAny;
    const points = def.splashDamage * reach * (1 - (1 - def.splashMin) * (dist / radius));
    if (centre > 1e-6) vset(dir, cx / centre, cy / centre, cz / centre);
    else vset(dir, 0, 1, 0);
    if (attacker === PLAYER) {
      // Your own blast throws you at full strength and hurts at half.
      this.knockPlayer(dir, points * def.knock);
      this.damagePlayer(points * SELF_DAMAGE_SCALE, attacker, def.id, from);
    } else {
      const k = this.soften(attacker);
      this.knockPlayer(dir, points * k * def.knock);
      this.damagePlayer(points * k, attacker, def.id, from);
    }
    return hitAny;
  }

  /** A person at the controls of a target, caught in their own blast. */
  private hurtSelf(t: Target, amount: number, weapon: WeaponId): void {
    const dmg = Math.round(amount);
    if (dmg <= 0) return;
    t.health -= dmg;
    if (t.maxHealth > t.def.health) t.maxHealth = Math.max(t.def.health, t.maxHealth - dmg * MAX_HEALTH_LOSS);
    const killed = t.health <= 0;
    this.events.push({ type: 'hit', weapon, targetId: t.id, attacker: t.id, damage: dmg, pos: vclone(t.pos), killed, splash: true });
    if (killed) this.downTarget(t, t.id, false);
  }

  private knockPlayer(pushDir: Vec3, points: number): void {
    const p = this.player;
    const knock = Math.min(points, 200);
    vma(p.velocity, p.velocity, pushDir, knock * KNOCKBACK_PER_POINT * this.knockbackScale);
    p.jolted = true;
  }

  private damagePlayer(amount: number, attacker: number, weapon: WeaponId, from: Vec3): void {
    const p = this.player;
    // (Once a battle royale is decided there is nothing left to lose.)
    if (!this.playerUp || this.over) return;
    // (Double damage is for other people: your own blast under your feet stays what it was.)
    const dmg = Math.round(attacker === PLAYER ? amount : amount * this.power(attacker));
    if (dmg <= 0) return;
    p.health -= dmg;
    p.lastDamageTime = this.time;
    if (p.maxHealth > PLAYER_MAX_HEALTH) p.maxHealth = Math.max(PLAYER_MAX_HEALTH, p.maxHealth - dmg * MAX_HEALTH_LOSS);
    if (attacker !== PLAYER) {
      this.playerHitBy = attacker;
      this.playerHitTime = this.time;
      this.reward(attacker, dmg);
    }
    this.events.push({ type: 'playerDamage', damage: dmg, attacker, weapon, from: vclone(from) });
    if (p.health <= 0) this.downPlayer(attacker, false);
  }

  // --- deaths, lives and the edge of the world -----------------------------------

  /** Battle royale: a kill puts a life in the bank, up to a few. */
  private awardLife(killer: number): void {
    const team = this.teamOf.get(killer);
    if (team) {
      // A team's lives go into what they hold in common.
      if (!team.out && team.lives < this.lifeCap) team.lives++;
      return;
    }
    if (killer === PLAYER) {
      const p = this.player;
      if (p.alive && p.lives < this.lifeCap) p.lives++;
    } else if (killer >= 0) {
      const t = this.targets[killer];
      if (!t.out && t.lives < this.lifeCap) t.lives++;
    }
  }

  /** A target has been shot down, or (battle royale) has gone over the edge. */
  private downTarget(t: Target, killer: number, fell: boolean): void {
    t.alive = false;
    t.health = 0;
    if (killer === PLAYER) this.stats[t.lastHitWeapon].kills++;
    if (t.body && killer !== t.id) this.healKiller(killer);
    if (!this.royale && t.body && killer !== t.id) this.score(killer);
    if (!this.royale || !t.body) {
      t.respawnAt = this.time + (t.human ? RESPAWN_DELAY : TARGET_RESPAWN_DELAY);
      // (A person going down in a deathmatch is news to them, and to whoever did it.)
      if (t.human) this.events.push({ type: 'kill', killer, victim: t.id, fell, eliminated: false });
      return;
    }
    if (killer !== t.id) this.awardLife(killer);
    const team = this.teamOf.get(t.id);
    if (team) t.lives = team.lives;
    if (t.lives > 0 && this.zone.radius > LAST_GROUND) {
      t.lives--;
      if (team) team.lives = t.lives;
      t.respawnAt = this.time + RESPAWN_DELAY;
    } else {
      t.lives = 0;
      t.out = true;
      t.respawnAt = Infinity;
    }
    this.events.push({ type: 'kill', killer, victim: t.id, fell, eliminated: t.out });
    if (t.out) {
      if (t.human && !this.teams.length) this.events.push({ type: 'humanOver', id: t.id, won: false, place: this.standing + 1, of: this.players });
      this.memberOut(t.id, killer);
      this.checkOver();
    }
  }

  /** The player has been shot down, or has gone over the edge. */
  private downPlayer(killer: number, fell: boolean): void {
    const p = this.player;
    this.deaths++;
    vset(p.velocity, 0, 0, 0);
    p.boosting = false;
    p.skiing = false;
    p.damageUntil = -1;
    if (killer !== PLAYER) this.healKiller(killer);
    if (!this.royale) {
      if (killer !== PLAYER) this.score(killer);
      // Down, and back at a spawn point in a few seconds.
      p.down = true;
      p.health = 0;
      p.respawnAt = this.time + RESPAWN_DELAY;
      // (Shot down by another person: that is news to them, too.)
      if (killer >= 0 && this.targets[killer].human) this.events.push({ type: 'kill', killer, victim: PLAYER, fell, eliminated: false });
      this.events.push({ type: 'playerDeath', attacker: killer, fell, eliminated: false });
      return;
    }
    if (killer !== PLAYER) this.awardLife(killer);
    const team = this.teamOf.get(PLAYER);
    if (team) p.lives = team.lives;
    const eliminated = p.lives <= 0 || this.zone.radius <= LAST_GROUND;
    this.events.push({ type: 'kill', killer, victim: PLAYER, fell, eliminated });
    this.events.push({ type: 'playerDeath', attacker: killer, fell, eliminated });
    if (!eliminated) {
      p.lives--;
      if (team) team.lives = p.lives;
      p.down = true;
      p.health = 0;
      p.respawnAt = this.time + RESPAWN_DELAY;
      return;
    }

    p.lives = 0;
    this.spectate(killer);
  }

  /** The player is out of the match: left hanging over what remains of the arena, to watch the rest of it. */
  private spectate(killer: number): void {
    const p = this.player;
    p.alive = false;
    p.down = false;
    p.health = 0;
    let x = p.origin.x;
    let z = p.origin.z;
    const r = Math.hypot(x, z);
    const limit = this.zone.radius * 0.7;
    if (r > limit && r > 1e-6) {
      x *= limit / r;
      z *= limit / r;
    }
    vset(p.origin, x, this.terrain.built(x, z) + SPECTATOR_HEIGHT, z);
    vcopy(this.prevOrigin, p.origin);
    vset(p.velocity, 0, 0, 0);
    p.onGround = false;
    p.boosting = false;
    p.skiing = false;
    p.outOfBounds = false;
    if (this.teams.length) {
      // The team may yet win without you: it is the team's fate that is announced (see memberOut).
      this.memberOut(PLAYER, killer);
    } else {
      this.place = this.standing + 1;
      this.events.push({ type: 'royaleOver', won: false, place: this.place, of: this.players });
    }
    this.checkOver();
  }

  /** Shooting someone down puts a little health back into whoever did it, up to their maximum. */
  private healKiller(killer: number): void {
    if (killer === PLAYER) {
      const p = this.player;
      if (this.playerUp) p.health = Math.min(p.maxHealth, p.health + KILL_HEAL);
      // A kill brings the burst straight back.
      p.burstAt = 0;
    } else if (killer >= 0) {
      const t = this.targets[killer];
      if (t.alive) t.health = Math.min(t.maxHealth, t.health + KILL_HEAL);
      if (t.human) t.burstAt = 0;
    }
  }

  /**
   * Teams: someone has just been knocked out for good. If that was the last
   * of their team, the team is out, and the team that finished it wins a
   * bonus life for its stock.
   */
  private memberOut(id: number, killer: number): void {
    const team = this.teamOf.get(id);
    if (!team || team.out) return;
    for (const m of team.members) if (m === PLAYER ? this.player.alive : !this.targets[m].out) return;
    team.out = true;
    const by = this.teamOf.get(killer);
    const winner = by && by !== team && !by.out ? by : undefined;
    // (A bonus life, on top of the one the last kill brought.)
    if (winner && winner.lives < this.lifeCap) winner.lives++;
    this.events.push({ type: 'teamDown', team: team.id, by: winner ? winner.id : -1, fell: false, eliminated: true });
    const place = this.standing + 1;
    if (team.id === 0) {
      this.place = place;
      this.events.push({ type: 'royaleOver', won: false, place, of: this.players });
    }
    this.tellTeam(team, false, place);
  }

  /** Teams: tell each person on a team (other than the world's own player) how it ended for them. */
  private tellTeam(team: Team, won: boolean, place: number): void {
    for (const m of team.members) if (m !== PLAYER && this.targets[m].human) this.events.push({ type: 'humanOver', id: m, won, place, of: this.players });
  }

  /**
   * Online: on this machine the player is whoever the server calls `slot`, and the server's player
   * is the target with that id. The teams are renamed to suit, and the player's made the first, as
   * everything that draws them expects. Returns which of the server's teams that is.
   */
  adopt(slot: number): number {
    if (slot === PLAYER || !this.teams.length) return 0;
    const swap = (id: number): number => (id === PLAYER ? slot : id === slot ? PLAYER : id);
    for (const team of this.teams) {
      const members = team.members.map(swap).sort((a, b) => (a === PLAYER ? -1 : b === PLAYER ? 1 : 0));
      team.members.length = 0;
      team.members.push(...members);
    }
    const g = this.teams.findIndex((team) => team.members.includes(PLAYER));
    if (g > 0) {
      const mine = this.teams[g];
      this.teams[g] = this.teams[0];
      this.teams[0] = mine;
      this.teams[g].id = g;
      mine.id = 0;
    }
    this.teamOf.clear();
    for (const team of this.teams) for (const id of team.members) this.teamOf.set(id, team);
    return Math.max(0, g);
  }

  /** The wait is over: back on the ground, somewhere it is worth being. */
  private revivePlayer(): void {
    // You come back with the burst ready.
    this.player.burstAt = 0;
    if (!this.royale) {
      this.player.down = false;
      this.respawnPlayer();
    } else if (this.zone.radius <= LAST_GROUND) {
      // Nothing left to come back to: the life in hand is no use now.
      this.player.down = false;
      this.player.lives = 0;
      this.downPlayer(NOBODY, true);
    } else {
      this.safeSpot(PLAYER);
      this.placePlayer(spot.x, spot.z, Math.atan2(spot.x, spot.z));
    }
  }

  // --- pickups ---------------------------------------------------------------

  /** Now and then a few things fall from the sky: fewer than there are players, so they are worth a fight. */
  private updatePickups(dt: number): void {
    const time = this.time;
    const rng = this.rng;
    const p = this.player;
    if (time >= this.nextDropAt && !this.over) {
      this.nextDropAt = time + rng.range(DROP_INTERVAL_MIN, DROP_INTERVAL_MAX);
      const players = (this.royale ? this.standing : this.players) * this.teamSize;
      const count = Math.max(1, Math.floor(players / PLAYERS_PER_DROP));
      const reach = this.safeRadius() * 0.7;
      let health = 0;
      let damage = 0;
      if (reach > 15) {
        for (let i = 0; i < count; i++) {
          const kind: PickupKind = rng.next() < 0.5 ? 'health' : 'damage';
          const a = rng.range(0, Math.PI * 2);
          const r = Math.sqrt(rng.next()) * reach;
          let pk = this.pickups.find((q) => !q.active);
          if (!pk) {
            pk = { id: this.pickups.length, kind, active: false, pos: vec3(), prev: vec3(), falling: true };
            this.pickups.push(pk);
          }
          pk.kind = kind;
          pk.active = true;
          pk.falling = true;
          const x = Math.cos(a) * r;
          const z = Math.sin(a) * r;
          vset(pk.pos, x, this.terrain.height(x, z) + DROP_HEIGHT, z);
          vcopy(pk.prev, pk.pos);
          if (kind === 'health') health++;
          else damage++;
        }
        this.events.push({ type: 'drop', health, damage });
      }
    }

    for (const pk of this.pickups) {
      if (!pk.active) continue;
      vcopy(pk.prev, pk.pos);
      // Down to just above the sand, and then wherever the sand goes.
      const rest = this.terrain.height(pk.pos.x, pk.pos.z) + DROP_HOVER;
      if (pk.falling) {
        pk.pos.y -= DROP_FALL_SPEED * dt;
        if (pk.pos.y <= rest) pk.falling = false;
      }
      if (!pk.falling) pk.pos.y = rest;
      if (this.terrain.sunk(pk.pos.x, pk.pos.z) > VOID_DEPTH) {
        // The ground it was lying on has gone, and it with it.
        pk.active = false;
        continue;
      }
      // Whoever gets to it first has it.
      let who = NOBODY;
      let best = PICKUP_REACH;
      if (this.playerUp) {
        const d = Math.hypot(p.origin.x - pk.pos.x, p.origin.y + GLIDE_HOVER - pk.pos.y, p.origin.z - pk.pos.z);
        if (d < best) {
          best = d;
          who = PLAYER;
        }
      }
      for (const t of this.targets) {
        if (!t.body || !t.alive) continue;
        const d = Math.hypot(t.pos.x - pk.pos.x, t.pos.y - pk.pos.y, t.pos.z - pk.pos.z);
        if (d < best) {
          best = d;
          who = t.id;
        }
      }
      if (who === NOBODY) continue;
      pk.active = false;
      if (who === PLAYER) {
        if (pk.kind === 'health') {
          p.maxHealth += PICKUP_HEALTH;
          p.health += PICKUP_HEALTH;
        } else {
          p.damageUntil = time + PICKUP_DAMAGE_TIME;
        }
      } else {
        const t = this.targets[who];
        if (pk.kind === 'health') {
          t.maxHealth += PICKUP_HEALTH;
          t.health += PICKUP_HEALTH;
        } else {
          t.damageUntil = time + PICKUP_DAMAGE_TIME;
        }
      }
      this.events.push({ type: 'pickup', kind: pk.kind, who, pos: vclone(pk.pos) });
    }

    // Bots go out of their way for one that is close.
    if (this.tick % 30 === 0) {
      for (const t of this.targets) {
        if (!t.body || !t.alive) continue;
        t.seek = false;
        let near = 260;
        for (const pk of this.pickups) {
          if (!pk.active) continue;
          const d = Math.hypot(pk.pos.x - t.pos.x, pk.pos.z - t.pos.z);
          if (d < near) {
            near = d;
            t.seek = true;
            t.seekX = pk.pos.x;
            t.seekZ = pk.pos.z;
          }
        }
      }
    }
  }

  /** Deathmatch: a kill for `id`. The first to the limit ends the match, and everyone is told where they came. */
  private score(id: number): void {
    if (this.over || id === NOBODY) return;
    const n = (this.scores.get(id) ?? 0) + 1;
    this.scores.set(id, n);
    if (n < this.scoreLimit) return;
    this.over = true;
    const of = this.players;
    const place = (who: number): number => {
      const mine = this.scores.get(who) ?? 0;
      let p = 1;
      if (who !== PLAYER && (this.scores.get(PLAYER) ?? 0) > mine) p++;
      for (const t of this.targets) if (t.body && t.id !== who && (this.scores.get(t.id) ?? 0) > mine) p++;
      return p;
    };
    this.place = place(PLAYER);
    this.events.push({ type: 'royaleOver', won: id === PLAYER, place: this.place, of });
    for (const t of this.targets) if (t.human) this.events.push({ type: 'humanOver', id: t.id, won: id === t.id, place: place(t.id), of });
  }

  /** Battle royale: is there only one left? */
  private checkOver(): void {
    if (this.over || this.standing > 1) return;
    this.over = true;
    if (this.teams.length ? !this.teams[0].out : this.player.alive) {
      this.place = 1;
      this.events.push({ type: 'royaleOver', won: true, place: 1, of: this.players });
    }
    if (this.teams.length) {
      const last = this.teams.find((team) => !team.out);
      if (last) this.tellTeam(last, true, 1);
    } else if (!this.player.alive) {
      const last = this.targets.find((t) => t.human && !t.out);
      if (last) this.events.push({ type: 'humanOver', id: last.id, won: true, place: 1, of: this.players });
    }
  }

  /** Has someone whose contact point is at `o` dropped into the hole where the ground used to be? */
  private fallen(o: Vec3): boolean {
    return this.terrain.sunk(o.x, o.z) > VOID_DEPTH && o.y < this.terrain.built(o.x, o.z) - VOID_DEPTH;
  }

  /** Battle royale: anyone who has gone over the edge and far enough down is lost. */
  private updateFalls(): void {
    const p = this.player;
    const time = this.time;
    if (this.playerUp && this.fallen(p.origin)) {
      this.downPlayer(time - this.playerHitTime < FALL_CREDIT_TIME ? this.playerHitBy : NOBODY, true);
    }
    for (const t of this.targets) {
      const b = t.body;
      if (b && t.alive && this.fallen(b.origin)) {
        this.downTarget(t, time - t.lastHitTime < FALL_CREDIT_TIME ? t.lastHitBy : NOBODY, true);
      }
    }
  }

  /**
   * How far from the centre the ground can be trusted: all of the play area
   * in a deathmatch; in a battle royale, what will still be there for a while
   * yet. Bots keep inside it, and it is where anyone reappears.
   */
  private safeRadius(): number {
    const limit = this.map.playRadius;
    if (!this.royale) return limit;
    // The edge never stops coming: keep a margin that is worth a good few seconds of it.
    const r = this.zone.radius;
    return Math.min(limit, Math.max(0, r - 45), r * 0.82);
  }

  /**
   * Battle royale: somewhere to come back to, into `spot`: just inside the
   * edge, and as far from everyone else as a few tries can find.
   */
  private safeSpot(self: number): void {
    const rng = this.rng;
    const p = this.player;
    // Out near the edge, with the drop at your back: nobody can easily be
    // behind you there. (Far enough in that the edge is not on you at once.)
    const outer = Math.min(this.map.playRadius - 20, this.zone.radius);
    let best = -1;
    for (let i = 0; i < 6; i++) {
      const a = rng.range(0, Math.PI * 2);
      const r = Math.max(0, outer - rng.range(45, 75));
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      let nearest = 1e9;
      if (self !== PLAYER && this.playerUp) nearest = Math.hypot(p.origin.x - x, p.origin.z - z);
      for (const t of this.targets) {
        if (!t.alive || !t.body || t.id === self) continue;
        const d = Math.hypot(t.pos.x - x, t.pos.z - z);
        if (d < nearest) nearest = d;
      }
      if (nearest > best) {
        best = nearest;
        spot.x = x;
        spot.z = z;
      }
    }
  }
}
