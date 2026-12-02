// A player's own end of an online match.
//
// The server decides everything, and word of it arrives late: a tenth of a
// second, say. Three things hide that.
//
// Your own movement is not waited for. Each tick, what you are holding down
// is sent off and also acted on here at once, by the same code the server
// will run (World.predict). When the server's account comes back it says
// which of your commands it had got to; you are put where it says you were
// then, and the commands it had not yet seen are run again from there. If
// the two ends agree, which is nearly always, nothing visibly happens. If
// they do not (you were thrown by a blast you had not heard of), the
// difference is taken up over a few frames rather than in a jump.
//
// Everyone else is drawn a little in the past: a tenth of a second behind
// the latest word, moving smoothly between the last two accounts of where
// they were. What happens to them is shown when that clock gets to it.
//
// Your own shots are shown the moment you fire. The server, when it hears,
// starts the real one as far along as it would by then have been.

import { Trace } from '../sim/collision';
import { GLIDE_HOVER, TICK_DT } from '../sim/constants';
import { type GameEvent, NOBODY, PLAYER, type UserCmd, W_ROCKET } from '../sim/types';
import { type Vec3, vcopy, vec3, vclone, vset } from '../sim/vec';
import type { Projectile, World } from '../sim/world';
import { ZONE_START, advanceZone } from '../sim/zone';
import { type ClientMsg, E_BOOSTING, E_GROUND, E_OUT, E_SKIING, E_UP, S_BOUNDS, S_DOWN, S_GROUND, S_HOT, S_IN, S_JOLTED, type ServerMsg,
  type Who, type Snapshot, INTERP_DELAY, mapId, packCmd } from './protocol';

/** How far behind the latest word everyone else is drawn, in seconds. */
export { INTERP_DELAY };
/** With no newer word, others are carried on as they were going for this long, and then held. */
const EXTRAPOLATE = 0.1;
/** A disagreement about where you are bigger than this is a jump (a respawn, say), not something to smooth. */
const SNAP_DISTANCE = 6;
/** How quickly a smoothed disagreement is taken up: the time for it to fall to about a third. */
const SMOOTH_TIME = 0.08;
/** Shots fired here are numbered from this, clear of the server's own numbers. */
const LOCAL_SHOTS = 1_000_000_000;
/** Those knocked out watch from this far above the sand (as in World.spectate). */
const SPECTATOR_HEIGHT = 55;

/** The way out: something that takes messages for the server. */
export interface Link {
  send(msg: ClientMsg): void;
}

const tr = new Trace();
const end = vec3();

export class NetClient {
  world: World | null = null;
  /** Who you are on the server, and which number player. */
  slot = PLAYER;
  /** Which of the server's teams this machine's player is on (it is the first, here). */
  private side = 0;
  num = 1;
  /** The other people, as this machine names them (the id of a target here), and which number player each is. */
  readonly others = new Map<number, number>();
  /** What each person calls themselves, by who they are here (PLAYER for yourself); only those who have said. */
  readonly names = new Map<number, string>();

  /** The first of the other people, or NOBODY. */
  get rival(): number {
    for (const id of this.others.keys()) return id;
    return NOBODY;
  }
  /** Seconds for word to get to the server and back. */
  rtt = 0;
  /** Add this to where the player is drawn: what is left of a disagreement being smoothed away. */
  readonly offset = vec3();
  /** How far out the last correction was, in metres, and the most since the match began: for the tests, and the curious. */
  lastError = 0;
  worstError = 0;

  private seq = 0;
  private pending: { seq: number; cmd: UserCmd; time: number }[] = [];
  private out: number[][] = [];
  private inbox: { snap: Snapshot; at: number }[] = [];
  private snaps: Snapshot[] = [];
  /** Server time minus this machine's clock. */
  private clock: number | null = null;
  private later: { due: number; e: GameEvent }[] = [];
  /** The server's number for each of your shots that was shown before the server knew of it. */
  private bound = new Map<number, number>();
  private unbound: { id: number; weapon: number; born: number }[] = [];
  /** Shots that have, as far as this machine can tell, landed: waiting to hear that they did. */
  private stuck = new Map<number, number>();
  /** Those you have just seen off are not drawn again until the past catches up with it. */
  private hide = new Map<number, number>();
  private first = true;
  private watching = false;

  constructor(
    private readonly link: Link,
    /** This machine's clock, in seconds. */
    private readonly now: () => number,
  ) {}

  /** A match is starting, in `world`: built here from what the server said it was made of. */
  attach(world: World, slot: number, who: Who): void {
    this.world = world;
    this.slot = slot;
    this.side = world.adopt(slot);
    this.setWho(who);
    world.projectileIdsFrom(LOCAL_SHOTS);
    this.seq = 0;
    this.pending = [];
    this.out = [];
    this.inbox = [];
    this.snaps = [];
    this.clock = null;
    this.later = [];
    this.bound.clear();
    this.unbound = [];
    this.stuck.clear();
    this.hide.clear();
    this.first = true;
    this.watching = false;
    this.worstError = 0;
    vset(this.offset, 0, 0, 0);
  }

  detach(): void {
    this.world = null;
  }

  /** Something from the server. (Accounts of the world are kept for the next frame; a ping is answered now.) */
  receive(msg: ServerMsg): void {
    if (msg.t === 'ping') this.link.send({ t: 'pong', s: msg.s });
    else if (msg.t === 'snap' && this.world) this.inbox.push({ snap: msg, at: this.now() });
  }

  /** The server's clock, as near as can be told. */
  /** The server time everybody else was last drawn at: what is on the screen while the next commands are made. */
  private shown: number | null = null;

  /** The server's name for one of the teams here, or the other way about: yours and its first change places. */
  private teamId(i: number): number {
    return i === 0 ? this.side : i === this.side ? 0 : i;
  }

  /** Who all the people are now: where each is on the server, and which number player. */
  setWho(who: Who): void {
    this.others.clear();
    this.names.clear();
    for (const [id, num, name] of who) {
      const here = mapId(id, this.slot);
      if (name) this.names.set(here, name);
      if (id === this.slot) this.num = num;
      else this.others.set(here, num);
    }
  }

  private serverNow(): number {
    return this.now() + (this.clock ?? 0);
  }

  // --- every tick ------------------------------------------------------------------

  /** One tick of your own: act on `cmd` here and now, and send it. */
  tick(cmd: UserCmd): void {
    const w = this.world;
    if (!w) return;
    const before = w.time;
    const n = w.events.length;
    // The edge is on a timetable: it need not wait for word from the server to move.
    if (w.royale && !w.over && this.clock !== null) {
      advanceZone(w.zone, TICK_DT * w.zonePace);
      w.terrain.collapseRadius = w.zone.radius;
    }
    w.predict(cmd);
    const v = w.player.velocity;
    w.topSpeed = Math.max(w.topSpeed, Math.hypot(v.x, v.y, v.z));
    for (let i = n; i < w.events.length; i++) {
      const e = w.events[i];
      if (e.type === 'fire' && e.owner === PLAYER) this.unbound.push({ id: e.projId, weapon: e.weapon, born: w.time });
    }
    this.seq++;
    this.pending.push({ seq: this.seq, cmd: { ...cmd }, time: before });
    // (Two seconds without a word: there is no going back over more than that.)
    if (this.pending.length > 240) this.pending.shift();
    this.out.push(packCmd(this.seq, cmd));
    this.coast(w, TICK_DT);
  }

  /** Carry every shot in flight on by a tick. Whether it hits anybody is not this machine's to say. */
  private coast(w: World, dt: number): void {
    for (const pr of w.projectiles) {
      if (!pr.active) continue;
      vcopy(pr.prev, pr.pos);
      const since = this.stuck.get(pr.id);
      if (since !== undefined) {
        // It has reached the ground here; the server has not yet said so. Give it a moment.
        if (w.time - since > 0.6) this.drop(w, pr);
        continue;
      }
      const def = w.weapons[pr.weapon];
      pr.age += dt;
      if (pr.age > def.lifetime + 1) {
        this.drop(w, pr);
        continue;
      }
      if (def.drop > 0) pr.vel.y -= def.drop * dt;
      vset(end, pr.pos.x + pr.vel.x * dt, pr.pos.y + pr.vel.y * dt, pr.pos.z + pr.vel.z * dt);
      w.terrain.traceRay(tr, pr.pos, end);
      if (tr.fraction < 1) {
        vcopy(pr.pos, tr.endpos);
        this.stuck.set(pr.id, w.time);
      } else {
        vcopy(pr.pos, end);
      }
    }
  }

  /** A shot nothing more will be heard of. */
  private drop(w: World, pr: Projectile): void {
    pr.active = false;
    this.stuck.delete(pr.id);
    w.events.push({ type: 'projectileExpired', projId: pr.id });
  }

  // --- every frame -----------------------------------------------------------------

  /** Take in what has arrived, and put everyone else where they should be drawn. Call before the frame's ticks. */
  frame(dt: number): void {
    const w = this.world;
    if (!w) return;
    for (const { snap, at } of this.inbox) this.take(w, snap, at);
    this.inbox.length = 0;
    const k = Math.exp(-dt / SMOOTH_TIME);
    this.offset.x *= k;
    this.offset.y *= k;
    this.offset.z *= k;

    const rt = this.serverNow() - INTERP_DELAY;
    this.place(w, rt);
    this.shown = rt;
    while (this.later.length && this.later[0].due <= rt) {
      const { due, e } = this.later.shift()!;
      this.apply(w, e, due);
    }
    // A shot of yours that the server never spoke of (you were down by the time it heard) fades out.
    while (this.unbound.length && w.time - this.unbound[0].born > 1) {
      const u = this.unbound.shift()!;
      const pr = w.projectiles.find((x) => x.active && x.id === u.id);
      if (pr) this.drop(w, pr);
    }
  }

  /** Send off the commands of the ticks just run. Call after them, each frame. */
  flush(): void {
    if (!this.out.length) return;
    // (With it, when the picture of everybody else on this screen is from: shots are judged against that.)
    const msg: ClientMsg = { t: 'cmd', c: this.out };
    if (this.shown !== null) msg.v = Math.round((this.shown / TICK_DT) * 10) / 10;
    this.link.send(msg);
    this.out = [];
  }

  /** The match is decided: ask for another. */
  again(): void {
    this.link.send({ t: 'again' });
  }

  // --- an account of the world arrives ------------------------------------------------

  private take(w: World, snap: Snapshot, at: number): void {
    // What the server's clock said, against ours when we heard: the difference is
    // the two clocks' offset plus the trip. Followed gently, so that one late
    // arrival does not shift everything; taken outright if it is far out.
    const sample = snap.k * TICK_DT - at;
    if (this.clock === null || Math.abs(sample - this.clock) > 0.3) this.clock = sample;
    else this.clock += (sample - this.clock) * 0.1;
    this.snaps.push(snap);
    if (this.snaps.length > 16) this.snaps.shift();
    this.rtt = snap.rtt;

    this.reconcile(w, snap);

    // The edge, lives, what is lying about: as they are now.
    w.zone.radius = snap.z[0];
    w.zone.progress = snap.z[1];
    w.zone.elapsed = snap.z[2];
    w.zone.moving = snap.z[0] < ZONE_START;
    // (And on to where it will be when the server acts on what you are doing now: you are that far ahead of it.)
    if (w.royale && !w.over) for (let i = this.pending.filter((c) => c.seq > snap.ack).length; i > 0; i--) advanceZone(w.zone, TICK_DT * w.zonePace);
    w.terrain.collapseRadius = w.zone.radius;
    w.lifeCap = snap.cap;
    w.over = snap.over;
    if (snap.s) snap.s.forEach((n, i) => w.scores.set(mapId(i - 1, this.slot), n));
    w.teams.forEach((team, i) => {
      const lives = snap.l[this.teamId(i)] ?? 0;
      team.out = lives < 0;
      team.lives = Math.max(0, lives);
    });
    for (const pk of w.pickups) pk.active = false;
    for (const [id, kind, x, y, z, falling] of snap.p) {
      let pk = w.pickups.find((q) => q.id === id);
      if (!pk) {
        pk = { id, kind: 'health', active: false, pos: vec3(), prev: vec3(), falling: true };
        w.pickups.push(pk);
      }
      pk.kind = kind ? 'damage' : 'health';
      pk.active = true;
      pk.falling = !!falling;
      vset(pk.pos, x, y, z);
      vcopy(pk.prev, pk.pos);
    }

    if (this.first) {
      // Wherever you have been put, you start facing the middle.
      this.first = false;
      const o = w.player.origin;
      w.events.push({ type: 'respawn', yaw: Math.atan2(o.x, o.z) });
    }
    const evs = snap.ev;
    for (let i = 0; i < evs.length; i++) {
      const [tick, e] = evs[i];
      // (The server's player being shot down is told as the hurt and then the fall: see translate.)
      const fatal = e.type === 'playerDamage' && evs.slice(i + 1).some(([k2, x]) => k2 === tick && x.type === 'playerDeath' && !x.fell);
      for (const local of this.translate(w, e, tick, fatal)) {
        if (this.own(local)) this.apply(w, local, tick * TICK_DT);
        else this.later.push({ due: tick * TICK_DT, e: local });
      }
    }
  }

  /** Put the player where the server says, and go over again what it had not yet heard. */
  private reconcile(w: World, snap: Snapshot): void {
    const me = snap.me;
    const p = w.player;
    while (this.pending.length && this.pending[0].seq <= snap.ack) this.pending.shift();
    const flags = me[6];
    const inMatch = (flags & S_IN) !== 0;
    const down = (flags & S_DOWN) !== 0;
    const wasUp = p.alive && !p.down;
    const px = p.origin.x;
    const py = p.origin.y;
    const pz = p.origin.z;

    const base = w.time - this.pending.length * TICK_DT;
    p.burstAt = base + me[12];
    // Your own trigger finger is believed about how hot the repeater is, unless it is far out.
    const hot = (flags & S_HOT) !== 0;
    if (hot !== p.overheated || Math.abs(p.heat - me[13]) > 0.25) {
      p.heat = me[13];
      p.overheated = hot;
    }
    p.health = me[14];
    p.maxHealth = me[15];
    p.lives = me[16];
    p.respawnAt = w.time + me[17];
    p.damageUntil = w.time + me[18];
    p.alive = inMatch;
    p.down = down;

    if (inMatch && !down) {
      this.watching = false;
      vset(p.origin, me[0], me[1], me[2]);
      vset(p.velocity, me[3], me[4], me[5]);
      p.onGround = (flags & S_GROUND) !== 0;
      p.jolted = (flags & S_JOLTED) !== 0;
      p.outOfBounds = (flags & S_BOUNDS) !== 0;
      vset(p.groundNormal, me[7], me[8], me[9]);
      p.energy = me[10];
      p.energyDelay = me[11];
      vcopy(w.prevOrigin, p.origin);
      for (let i = 0; i < this.pending.length; i++) {
        const c = this.pending[i];
        if (i === this.pending.length - 1) vcopy(w.prevOrigin, p.origin);
        w.movePlayer(c.cmd, c.time, true);
      }
      const ex = px - p.origin.x;
      const ey = py - p.origin.y;
      const ez = pz - p.origin.z;
      const err = Math.hypot(ex, ey, ez);
      if (!wasUp || err > SNAP_DISTANCE) {
        vset(this.offset, 0, 0, 0);
      } else {
        this.lastError = err;
        if (err > this.worstError) this.worstError = err;
        this.offset.x += ex;
        this.offset.y += ey;
        this.offset.z += ez;
      }
      return;
    }

    vset(p.velocity, 0, 0, 0);
    p.boosting = false;
    p.skiing = false;
    vset(this.offset, 0, 0, 0);
    if (!inMatch && !this.watching) {
      // Out of it: up over what is left of the arena, to watch.
      this.watching = true;
      let x = this.slot === PLAYER ? me[0] : p.origin.x;
      let z = this.slot === PLAYER ? me[2] : p.origin.z;
      const r = Math.hypot(x, z);
      const limit = snap.z[0] * 0.7;
      if (r > limit && r > 1e-6) {
        x *= limit / r;
        z *= limit / r;
      }
      vset(p.origin, x, w.terrain.built(x, z) + SPECTATOR_HEIGHT, z);
      p.onGround = false;
    }
    vcopy(w.prevOrigin, p.origin);
  }

  // --- everyone else ----------------------------------------------------------------------

  /** Put every other player where they were at server time `rt`. */
  private place(w: World, rt: number): void {
    const snaps = this.snaps;
    if (!snaps.length) return;
    let a = snaps[0];
    let b: Snapshot | null = null;
    for (let i = snaps.length - 1; i >= 0; i--) {
      if (snaps[i].k * TICK_DT <= rt) {
        a = snaps[i];
        b = snaps[i + 1] ?? null;
        break;
      }
    }
    const ta = a.k * TICK_DT;
    const f = b ? Math.min(1, Math.max(0, (rt - ta) / (b.k * TICK_DT - ta))) : 0;
    const coast = b ? 0 : Math.min(EXTRAPOLATE, Math.max(0, rt - ta));
    for (let wi = 0; wi < a.e.length; wi++) {
      const id = mapId(wi - 1, this.slot);
      if (id === PLAYER) continue;
      const t = w.targets[id];
      if (!t) continue;
      const ea = a.e[wi];
      const eb = b ? b.e[wi] : null;
      const up = (ea[8] & E_UP) !== 0;
      let x = ea[0];
      let y = ea[1];
      let z = ea[2];
      if (eb && up && (eb[8] & E_UP) !== 0 && Math.hypot(eb[0] - x, eb[1] - y, eb[2] - z) < 40) {
        // (Further than that in a thirtieth of a second is not travel: they have been put somewhere new.)
        x += (eb[0] - x) * f;
        y += (eb[1] - y) * f;
        z += (eb[2] - z) * f;
      } else if (!eb && up) {
        x += ea[3] * coast;
        y += ea[4] * coast;
        z += ea[5] * coast;
      }
      const hidden = this.hide.get(id);
      if (hidden !== undefined && rt >= hidden) this.hide.delete(id);
      const alive = up && !(hidden !== undefined && rt < hidden);
      if (alive && !t.alive) t.spawnTime = w.time;
      t.alive = alive;
      t.out = (ea[8] & E_OUT) !== 0;
      t.health = ea[6];
      t.maxHealth = ea[7];
      t.lives = ea[9];
      t.damageUntil = w.time + ea[10];
      vset(t.pos, x, y, z);
      vcopy(t.prev, t.pos);
      vset(t.vel, ea[3], ea[4], ea[5]);
      const body = t.body;
      if (body) {
        vset(body.origin, x, y - GLIDE_HOVER, z);
        vcopy(body.velocity, t.vel);
        body.skiing = (ea[8] & E_SKIING) !== 0;
        body.boosting = (ea[8] & E_BOOSTING) !== 0;
        body.onGround = (ea[8] & E_GROUND) !== 0;
      }
    }
  }

  // --- what has happened ---------------------------------------------------------------------

  /**
   * Turn something the server says happened into what it means on this
   * machine, where you are the player and the server's own player (if that
   * is not you) is one of the targets. Usually that is the same thing with
   * the names changed; a few things about "the player" become things about
   * a target, and the other way about.
   */
  private translate(w: World, e: GameEvent, tick: number, fatal: boolean): GameEvent[] {
    const slot = this.slot;
    const host = slot === PLAYER;
    const m = (id: number): number => mapId(id, slot);
    switch (e.type) {
      case 'land':
      case 'burst':
        // Your own are known here before the server says; nobody else's are told.
        return [];
      case 'fire':
      case 'impact':
        return [{ ...e, owner: m(e.owner) }];
      case 'hit': {
        const targetId = m(e.targetId);
        const attacker = m(e.attacker);
        if (targetId === PLAYER) return [{ type: 'playerDamage', damage: e.damage, attacker, weapon: e.weapon, from: e.pos }];
        return [{ ...e, targetId, attacker }];
      }
      case 'playerDamage':
        if (host) return [e];
        return [{ type: 'hit', weapon: e.weapon, targetId: slot, attacker: m(e.attacker), damage: e.damage, pos: vclone(w.targets[slot].pos), killed: fatal, splash: false }];
      case 'playerDeath':
        if (host) return [e];
        // (Shot down: the hit that did it has said so. Over the edge, nothing has.)
        if (!e.fell) return [];
        return [{ type: 'hit', weapon: W_ROCKET, targetId: slot, attacker: NOBODY, damage: 0, pos: vclone(w.targets[slot].pos), killed: true, splash: false }];
      case 'kill': {
        const killer = m(e.killer);
        const victim = m(e.victim);
        const out: GameEvent[] = [{ ...e, killer, victim }];
        if (victim === PLAYER && !host) out.push({ type: 'playerDeath', attacker: killer, fell: e.fell, eliminated: e.eliminated });
        return out;
      }
      case 'targetSpawn': {
        const targetId = m(e.targetId);
        return [targetId === PLAYER ? { type: 'respawn', yaw: 0 } : { ...e, targetId }];
      }
      case 'respawn':
        // (The one at the very start is made here, once it is known where you are.)
        if (tick <= 1) return [];
        return [host ? e : { type: 'targetSpawn', targetId: slot }];
      case 'pickup':
        return [{ ...e, who: m(e.who) }];
      case 'royaleOver':
        return host ? [e] : [];
      case 'teamDown':
        return [{ ...e, team: this.teamId(e.team), by: e.by < 0 ? e.by : this.teamId(e.by) }];
      case 'humanOver':
        return m(e.id) === PLAYER ? [{ type: 'royaleOver', won: e.won, place: e.place, of: e.of }] : [];
      default:
        return [e];
    }
  }

  /** Is this yours to know at once, rather than when the past everyone else is drawn in gets to it? */
  private own(e: GameEvent): boolean {
    switch (e.type) {
      case 'fire':
      case 'impact':
        return e.owner === PLAYER;
      case 'projectileExpired':
        return this.bound.has(e.projId);
      case 'hit':
        return e.attacker === PLAYER;
      case 'kill':
        return e.killer === PLAYER || e.victim === PLAYER;
      case 'pickup':
        return e.who === PLAYER;
      case 'targetSpawn':
        return false;
      default:
        return true;
    }
  }

  /** Act on something that has happened (at server time `when`), and pass it on to be seen and heard. */
  private apply(w: World, e: GameEvent, when: number): void {
    if (e.type === 'playerDeath') w.deaths++;
    switch (e.type) {
      case 'fire': {
        if (e.owner === PLAYER) {
          // Already in the air here, since you pressed the trigger: this is the server's name for it.
          const i = this.unbound.findIndex((u) => u.weapon === e.weapon);
          if (i >= 0) {
            this.bound.set(e.projId, this.unbound[i].id);
            this.unbound.splice(i, 1);
            return;
          }
        }
        let pr = w.projectiles.find((x) => !x.active);
        if (!pr) {
          pr = { id: 0, weapon: e.weapon, owner: e.owner, active: false, from: vec3(), pos: vec3(), prev: vec3(), vel: vec3(), age: 0 };
          w.projectiles.push(pr);
        }
        // (Started ahead for a far-off player: put it as far along as the server has it.)
        const lead = e.lead ?? 0;
        const drop = w.weapons[e.weapon].drop;
        pr.id = e.projId;
        pr.weapon = e.weapon;
        pr.owner = e.owner;
        pr.active = true;
        pr.age = lead;
        vcopy(pr.from, e.pos);
        vset(pr.pos, e.pos.x + e.vel.x * lead, e.pos.y + e.vel.y * lead - 0.5 * drop * lead * lead, e.pos.z + e.vel.z * lead);
        vcopy(pr.prev, pr.pos);
        vset(pr.vel, e.vel.x, e.vel.y - drop * lead, e.vel.z);
        break;
      }
      case 'impact':
      case 'projectileExpired': {
        const id = this.bound.get(e.projId) ?? e.projId;
        this.bound.delete(e.projId);
        this.stuck.delete(id);
        const pr = w.projectiles.find((x) => x.active && x.id === id);
        if (pr) {
          pr.active = false;
          if (e.type === 'impact') vcopy(pr.pos, e.pos);
        }
        w.events.push({ ...e, projId: id });
        return;
      }
      case 'hit':
        // (The count of what you have done is kept here, as the game keeps it when there is no server.)
        if (e.attacker === PLAYER) {
          w.stats[e.weapon].hits++;
          w.stats[e.weapon].damage += e.damage;
        }
        if (e.killed && e.attacker === PLAYER) {
          const t = w.targets[e.targetId];
          this.hide.set(e.targetId, when + 0.02);
          if (t) t.alive = false;
          if (t?.body) w.stats[e.weapon].kills++;
        }
        break;
      case 'respawn': {
        const o = w.player.origin;
        w.events.push({ type: 'respawn', yaw: Math.atan2(o.x, o.z) });
        return;
      }
      case 'royaleOver':
        w.place = e.place;
        break;
    }
    w.events.push(e);
  }
}

/** For the HUD: what to call the two of you. */
export function playerLabel(num: number): string {
  return `Player ${num}`;
}

export type { Vec3 };
