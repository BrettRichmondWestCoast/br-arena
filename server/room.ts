// One online match, and the people in it. This is all of the server that
// knows anything about the game; it knows nothing about sockets (see
// main.ts), which is what lets the tests run a whole match in memory.

import {
  type ClientMsg,
  E_BOOSTING,
  E_GROUND,
  E_OUT,
  E_SKIING,
  E_UP,
  NET_PLAYERS,
  type NetMode,
  S_BOUNDS,
  S_DOWN,
  S_GROUND,
  S_HOT,
  S_IN,
  S_JOLTED,
  SNAP_TICKS,
  type ServerMsg,
  type Snapshot,
  r2,
  unpackCmd,
} from '../src/net/protocol';
import { applyTuning, netMap } from '../src/net/setup';
import { GLIDE_HOVER } from '../src/sim/constants';
import type { GlideBody } from '../src/sim/glide';
import type { Heightfield } from '../src/sim/terrain';
import { type GameEvent, PLAYER, type UserCmd, emptyCmd } from '../src/sim/types';
import { World } from '../src/sim/world';
import { DEFAULT_TUNING } from '../src/ui/settings';

/** Commands waiting to be acted on, per player: more than this and the oldest are let go. */
const MAX_QUEUE = 8;
/** Ticks without a command before a player's keys are let go for them: a quarter of a second. */
const STARVED = 30;
/** How far apart two people with no bots between them start, metres. */
const DUEL_GAP = 300;
/** A finished match is followed by another this long after, if nobody asks sooner. */
const REMATCH_AFTER = 15;

/** The other end of somebody's connection. */
export interface Peer {
  send(msg: ServerMsg): void;
}

export class Human {
  /** Who they are in the world: PLAYER, or the id of a target. */
  id = PLAYER;
  /** What they were last known to be holding down. */
  readonly cmd: UserCmd = { ...emptyCmd(), ski: true };
  readonly queue: { seq: number; cmd: UserCmd; view: number | null }[] = [];
  ack = 0;
  /** Seconds for word to reach them and come back. */
  rtt = 0;
  events: [number, GameEvent][] = [];
  /** The ping they have yet to answer, and when it was sent. */
  pingId = 0;
  pingAt = 0;
  /** Ticks since a command of theirs was last to hand. */
  starved = 0;
  /** The server tick they were being shown everybody else at, as of their latest command; null if they have not said. */
  view: number | null = null;
  constructor(readonly peer: Peer) {}
}

export class Room {
  readonly humans: Human[] = [];
  world: World | null = null;
  /** When the match in progress was decided (on the world's clock), or -1. */
  private overAt = -1;
  private readonly scratch = emptyCmd();

  constructor(
    readonly mode: NetMode,
    private readonly terrain: Heightfield,
    /** How many people a match waits for (the tests play alone). */
    private readonly need = NET_PLAYERS,
    private readonly seed: () => number = () => Math.floor(Math.random() * 0x7fffffff),
    /** The time, in seconds: for telling how long word takes to reach each player and come back. */
    private readonly clock: () => number = () => performance.now() / 1000,
  ) {}

  /** How many bots a match is filled out with. One is the least: the second player takes its place. */
  bots = DEFAULT_TUNING.royaleBots;

  private pings = 0;
  private beats = 0;

  /**
   * Ask everyone to answer, about once a second, and time how long they take: half of that is how
   * old their news of the world is, and all of it how far ahead their shots are started. Call this
   * as often as tick().
   */
  beat(): void {
    if (this.beats++ % 120 !== 0) return;
    const now = this.clock();
    for (const h of this.humans) {
      h.pingId = ++this.pings;
      h.pingAt = now;
      h.peer.send({ t: 'ping', s: h.pingId });
    }
  }

  get full(): boolean {
    return this.humans.length >= this.need;
  }

/** Judge a player's shots against the world as it was on their screen (see World.view). Off only for testing. */
  rewind = true;

  join(peer: Peer): Human {
    const h = new Human(peer);
    this.humans.push(h);
    if (this.full) this.start();
    else for (const x of this.humans) x.peer.send({ t: 'wait', mode: this.mode, n: this.humans.length });
    return h;
  }

  /** Somebody has gone. The match, if there is one, is over for everyone: the other is told, and waits. */
  leave(h: Human): void {
    const i = this.humans.indexOf(h);
    if (i < 0) return;
    this.humans.splice(i, 1);
    this.world = null;
    for (const x of this.humans) {
      x.peer.send({ t: 'gone' });
      x.peer.send({ t: 'wait', mode: this.mode, n: this.humans.length });
    }
  }

  receive(h: Human, msg: ClientMsg): void {
    if (msg.t === 'cmd') {
      if (!Array.isArray(msg.c)) return;
      const list = msg.c.slice(-MAX_QUEUE * 2);
      const view = typeof msg.v === 'number' && Number.isFinite(msg.v) ? msg.v : null;
      list.forEach((packed, i) => {
        const cmd = emptyCmd();
        const seq = unpackCmd(packed, cmd);
        // (Each was made a tick after the one before, and so was looking at a tick later.)
        if (seq > h.ack && (h.queue.length === 0 || seq > h.queue[h.queue.length - 1].seq)) h.queue.push({ seq, cmd, view: view === null ? null : view - (list.length - 1 - i) });
      });
    } else if (msg.t === 'pong') {
      if (msg.s !== h.pingId) return;
      h.pingId = 0;
      const took = Math.max(0, this.clock() - h.pingAt);
      // (Followed loosely: one slow answer is not a slow line.)
      h.rtt = h.rtt === 0 ? took : h.rtt + (took - h.rtt) * 0.3;
    } else if (msg.t === 'again') {
      if (this.world && this.decided() && this.full) this.start();
    }
  }

  /** Build a match and tell everyone what it is made of. */
  private start(): void {
    const bots = this.bots;
    const seed = this.seed();
    const world = new World(netMap(this.mode, this.terrain, bots), seed);
    applyTuning(world, DEFAULT_TUNING);
    world.botsShoot = true;
    // The first to arrive is the world's own player. Anyone else takes over a
    // bot: a team mate in the team game, and otherwise the one who starts
    // furthest round the rim.
    const skiers = world.targets.filter((t) => t.body);
    const seats = this.mode === 'teams' ? skiers : [skiers[Math.floor(skiers.length / 2)], ...skiers];
    this.humans.forEach((h, i) => {
      h.id = i === 0 ? PLAYER : seats[i - 1].id;
      if (i > 0) world.setHuman(h.id);
      h.queue.length = 0;
      h.ack = 0;
      h.events = [];
      Object.assign(h.cmd, emptyCmd(), { ski: true });
    });
    if (skiers.length === 1) {
      // Just the two of them: started within sight of each other, either side of the middle, and not
      // at opposite ends of a pit made for dozens.
      const y = (x: number): number => world.terrain.height(x, 0);
      const p = world.player;
      p.origin.x = -DUEL_GAP / 2;
      p.origin.z = 0;
      p.origin.y = y(p.origin.x);
      p.velocity.x = p.velocity.y = p.velocity.z = 0;
      const t = skiers[0];
      const b = t.body!;
      b.origin.x = DUEL_GAP / 2;
      b.origin.z = 0;
      b.origin.y = y(b.origin.x);
      b.velocity.x = b.velocity.y = b.velocity.z = 0;
      t.pos.x = b.origin.x;
      t.pos.y = b.origin.y + GLIDE_HOVER;
      t.pos.z = 0;
    }
    this.world = world;
    this.overAt = -1;
    const humans = this.humans.map((h) => h.id);
    for (const h of this.humans) h.peer.send({ t: 'start', mode: this.mode, seed, bots, slot: h.id, humans });
  }

  /** Is it over for everyone who is playing: one left standing, or all of them knocked out? */
  private decided(): boolean {
    const w = this.world;
    if (!w) return false;
    if (w.over) return true;
    return this.humans.every((h) => (h.id === PLAYER ? !w.player.alive : w.targets[h.id].out));
  }

  /** One tick of the match, if there is one. Call this 120 times a second. */
  tick(): void {
    const w = this.world;
    if (!w) return;
    let mine: UserCmd = this.scratch;
    Object.assign(this.scratch, emptyCmd(), { ski: true });
    for (const h of this.humans) {
      // Fallen behind (a stall at their end, then everything at once): let the oldest go.
      while (h.queue.length > MAX_QUEUE) h.queue.shift();
      const next = h.queue.shift();
      if (next) {
        Object.assign(h.cmd, next.cmd);
        h.ack = next.seq;
        h.starved = 0;
        h.view = next.view;
      } else if (++h.starved === STARVED) {
        // Nothing from them for a while (their window is hidden, or their line has dropped):
        // let go of whatever they were holding, rather than hold it for them.
        Object.assign(h.cmd, emptyCmd(), { ski: true, yaw: h.cmd.yaw, pitch: h.cmd.pitch });
      }
      w.lag.set(h.id, h.rtt);
      // What they were looking at when they pressed: shots are judged against that (see World.view).
      if (this.rewind && h.view !== null) w.view.set(h.id, h.view);
      else w.view.delete(h.id);
      if (h.id === PLAYER) mine = h.cmd;
      else w.targets[h.id].cmd = h.cmd;
    }
    w.step(mine);

    if (w.events.length) {
      for (const e of w.events) for (const h of this.humans) h.events.push([w.tick, e]);
      w.events.length = 0;
    }
    if (w.tick % SNAP_TICKS === 0) this.report(w);

    if (this.overAt < 0 && this.decided()) this.overAt = w.time;
    if (this.overAt >= 0 && w.time - this.overAt > REMATCH_AFTER && this.full) this.start();
  }

  /** Tell everyone how things stand. */
  private report(w: World): void {
    const time = w.time;
    const p = w.player;
    const e: number[][] = [];
    e.push([
      r2(p.origin.x),
      r2(p.origin.y + GLIDE_HOVER),
      r2(p.origin.z),
      r2(p.velocity.x),
      r2(p.velocity.y),
      r2(p.velocity.z),
      Math.round(p.health),
      Math.round(p.maxHealth),
      (p.alive && !p.down ? E_UP : 0) | (p.alive ? 0 : E_OUT) | (p.skiing ? E_SKIING : 0) | (p.boosting ? E_BOOSTING : 0) | (p.onGround ? E_GROUND : 0),
      p.lives,
      r2(Math.max(0, p.damageUntil - time)),
    ]);
    for (const t of w.targets) {
      const b = t.body;
      e.push([
        r2(t.pos.x),
        r2(t.pos.y),
        r2(t.pos.z),
        r2(t.vel.x),
        r2(t.vel.y),
        r2(t.vel.z),
        Math.round(t.health),
        Math.round(t.maxHealth),
        (t.alive ? E_UP : 0) | (t.out ? E_OUT : 0) | (b?.skiing ? E_SKIING : 0) | (b?.boosting ? E_BOOSTING : 0) | (b?.onGround ? E_GROUND : 0),
        t.lives,
        r2(Math.max(0, t.damageUntil - time)),
      ]);
    }
    const pickups: number[][] = [];
    for (const pk of w.pickups) {
      if (pk.active) pickups.push([pk.id, pk.kind === 'damage' ? 1 : 0, r2(pk.pos.x), r2(pk.pos.y), r2(pk.pos.z), pk.falling ? 1 : 0]);
    }
    const lives = w.teams.map((team) => (team.out ? -1 : team.lives));
    for (const h of this.humans) {
      const snap: Snapshot = {
        t: 'snap',
        k: w.tick,
        ack: h.ack,
        rtt: h.rtt,
        me: this.self(w, h),
        z: [r2(w.zone.radius), w.zone.progress],
        cap: w.lifeCap,
        over: w.over,
        e,
        p: pickups,
        l: lives,
        ev: h.events,
      };
      h.peer.send(snap);
      h.events = [];
    }
  }

  /** Somebody's own state, to the last decimal: what their machine carries on from. */
  private self(w: World, h: Human): number[] {
    const time = w.time;
    let b: GlideBody;
    let flags: number;
    let rest: number[];
    if (h.id === PLAYER) {
      const p = w.player;
      b = p;
      flags = (p.overheated ? S_HOT : 0) | (p.alive ? S_IN : 0) | (p.down ? S_DOWN : 0);
      rest = [p.burstAt - time, p.heat, p.health, p.maxHealth, p.lives, p.respawnAt - time, p.damageUntil - time];
    } else {
      const t = w.targets[h.id];
      b = t.body!;
      flags = (t.overheated ? S_HOT : 0) | (t.out ? 0 : S_IN) | (!t.alive && !t.out ? S_DOWN : 0);
      rest = [t.burstAt - time, t.heat, t.health, t.maxHealth, t.lives, t.respawnAt - time, t.damageUntil - time];
    }
    flags |= (b.onGround ? S_GROUND : 0) | (b.jolted ? S_JOLTED : 0) | (b.outOfBounds ? S_BOUNDS : 0);
    const o = b.origin;
    const v = b.velocity;
    const n = b.groundNormal;
    // (JSON has no way to say "never": a time that far off is as good.)
    return [o.x, o.y, o.z, v.x, v.y, v.z, flags, n.x, n.y, n.z, b.energy, b.energyDelay, ...rest.map((x) => (Number.isFinite(x) ? x : 1e9))];
  }
}

