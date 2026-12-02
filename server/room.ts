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
  type GameInfo,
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
  type Who,
  cleanName,
  playerLabel,
  r2,
  unpackCmd,
} from '../src/net/protocol';
import { applyTuning, netMap } from '../src/net/setup';
import { GLIDE_HOVER } from '../src/sim/constants';
import type { GlideBody } from '../src/sim/glide';
import type { Heightfield } from '../src/sim/terrain';
import { type GameEvent, NOBODY, PLAYER, type UserCmd, emptyCmd, teamGame, teamSizeOf } from '../src/sim/types';
import { vset } from '../src/sim/vec';
import { World } from '../src/sim/world';
import { DEFAULT_TUNING } from '../src/ui/settings';

/** Commands waiting to be acted on, per player: more than this and the oldest are let go. */
const MAX_QUEUE = 8;
/** Ticks without a command before a player's keys are let go for them: a quarter of a second. */
const STARVED = 30;
/** How far from the middle people with no bots among them start, metres. */
const ALONE_RADIUS = 150;
/** Once there are enough people for a match, how long anyone else has to arrive before it starts, seconds. */
const GATHER = 8;
/** A finished match is followed by another this long after, if nobody asks sooner. */
const REMATCH_AFTER = 15;

/** The other end of somebody's connection. */
export interface Peer {
  send(msg: ServerMsg): void;
}

export class Human {
  /** Who they are in the world: PLAYER, or the id of a target. */
  id = NOBODY;
  /** Which number player they are: 1 for the first to arrive, and so on. */
  num = 1;
  /** What they call themselves, if anything. */
  name = '';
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
    /** How many people a match waits for, if not the usual (see `need`). */
    private readonly needAsked?: number,
    private readonly seed: () => number = () => Math.floor(Math.random() * 0x7fffffff),
    /** The time, in seconds: for telling how long word takes to reach each player and come back. */
    private readonly clock: () => number = () => performance.now() / 1000,
  ) {}

  /**
   * A game somebody made, from the server's list: it has a name, and its first person (whoever has
   * been in it longest) starts each battle royale when they are ready, rather than a countdown
   * starting it once there are two. A deathmatch is under way from the moment it is made, either way.
   */
  hosted = false;
  /** What a game from the list is called. */
  name = '';

  /** The game's name, for telling people as a match starts: only a game from the list has one. */
  private get gameName(): string | undefined {
    return this.hosted ? this.name : undefined;
  }

  /**
   * How many people a match waits for. A deathmatch is there for whoever turns up, and so is a game
   * from the list with bots in it (the one who made it may take on the bots alone); otherwise two.
   */
  get need(): number {
    return this.needAsked ?? (this.dropIn || (this.hosted && this.fill) ? 1 : 2);
  }

  /** Who runs a game from the list: whoever has been in it longest. */
  get host(): Human | null {
    return this.hosted ? (this.humans[0] ?? null) : null;
  }

  /** Bots make up the numbers. Without them there is nobody in a match but the people. */
  fill = true;
  /** The bots are the hard ones. */
  hard = false;
  /** The most people in one match. */
  max = NET_PLAYERS;
  /** How long, once there are enough people for a match, anyone else has to arrive before it starts, seconds. */
  gather = GATHER;
  /** When the match being gathered for starts (on the clock), or -1. */
  private gatherAt = -1;
  private said = -1;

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
      if (h.id === NOBODY) continue;
      h.pingId = ++this.pings;
      h.pingAt = now;
      h.peer.send({ t: 'ping', s: h.pingId });
    }
  }

  /** No room for anyone else. */
  get full(): boolean {
    return this.humans.length >= this.max;
  }

  /** Judge a player's shots against the world as it was on their screen (see World.view). Off only for testing. */
  rewind = true;

  /** The people who are in the match being played (the rest are waiting for the next). */
  private get seated(): Human[] {
    return this.humans.filter((h) => h.id !== NOBODY);
  }

  private get dropIn(): boolean {
    return this.mode === 'deathmatch';
  }

  /** `hard`: they would have the bots hard. It is the first into an empty room whose say that is. */
  join(peer: Peer, hard = false, name: unknown = ''): Human {
    if (this.humans.length === 0) this.hard = hard;
    const h = new Human(peer);
    h.name = cleanName(name);
    // (The lowest number nobody has: the first in is Player 1, and a place given up is taken again.)
    while (this.humans.some((x) => x.num === h.num)) h.num++;
    this.humans.push(h);
    if (this.world && this.dropIn && this.sit(h)) return h;
    if (!this.world) this.gatherOrStart();
    this.announce();
    return h;
  }

  /**
   * Somebody has gone. Their place is a bot's again if there are bots, and otherwise nobody's; the
   * match goes on for as long as anyone is in it.
   */
  leave(h: Human): void {
    const i = this.humans.indexOf(h);
    if (i < 0) return;
    this.humans.splice(i, 1);
    const w = this.world;
    if (w && h.id !== NOBODY) {
      w.lag.delete(h.id);
      w.view.delete(h.id);
      if (this.fill && h.id !== PLAYER) w.setHuman(h.id, false);
      else if (this.dropIn) w.vacate(h.id);
      else w.drop(h.id);
      if (this.seated.length === 0) this.world = null;
      else this.tellWho();
    }
    if (!this.world) {
      if (this.humans.length < this.need) this.gatherAt = -1;
      else this.gatherOrStart();
    }
    // (Anyone waiting is told, match or no match: who is left, and who runs the game now.)
    this.announce();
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
      if (this.world && this.decided() && this.humans.length >= this.need) this.start();
    } else if (msg.t === 'begin') {
      // (Only whoever runs the game, only from its lobby, and only with enough people for a match.)
      if (h === this.host && !this.world && this.humans.length >= this.need) this.start();
    }
  }

  /**
   * Enough people for a match? Then start one: at once, or when anyone else has had a moment to
   * arrive; or, in a game from the list, when whoever runs it says.
   */
  private gatherOrStart(): void {
    if (this.humans.length < this.need) return;
    if (this.dropIn || (!this.hosted && this.gather <= 0)) this.start();
    else if (!this.hosted && this.gatherAt < 0) this.gatherAt = this.clock() + this.gather;
  }

  /** What the server's list says about this game. */
  info(id: number): GameInfo {
    const first = this.humans[0];
    return {
      id,
      name: this.name,
      mode: this.mode,
      bots: this.fill,
      hard: this.fill && this.hard,
      n: this.humans.length,
      max: this.max,
      playing: this.world !== null,
      host: first ? first.name || playerLabel(first.num) : '',
    };
  }

  /** Tell everyone who is not in a match how the wait is going. */
  private announce(): void {
    const n = this.humans.length;
    const names = this.hosted ? this.humans.map((x) => x.name || playerLabel(x.num)) : undefined;
    for (const h of this.humans) {
      if (h.id !== NOBODY) continue;
      const msg: ServerMsg = { t: 'wait', mode: this.mode, n, need: this.need };
      if (this.fill) msg.hard = this.hard;
      if (this.hosted) Object.assign(msg, { game: this.name, max: this.max, names, host: h === this.host });
      if (this.world) msg.busy = true;
      else if (this.gatherAt >= 0) msg.in = Math.max(0, Math.ceil(this.gatherAt - this.clock()));
      h.peer.send(msg);
    }
  }

  private who(): Who {
    return this.seated.map((h) => [h.id, h.num, h.name]);
  }

  private tellWho(): void {
    const who = this.who();
    for (const h of this.seated) h.peer.send({ t: 'who', who });
  }

  /** Put somebody in a seat, with nothing left over from wherever they were before. */
  private seat(h: Human, id: number): void {
    h.id = id;
    h.queue.length = 0;
    h.ack = 0;
    h.events = [];
    h.view = null;
    h.starved = 0;
    Object.assign(h.cmd, emptyCmd(), { ski: true });
  }

  /** What a match in progress was made of, for telling anyone who arrives during it. */
  private made = { seed: 0, bots: 0 };

  /** Deathmatch: someone arriving while it is going on takes an empty seat, or a bot's. False if there is none. */
  private sit(h: Human): boolean {
    const w = this.world!;
    const taken = new Set(this.seated.map((x) => x.id));
    let id = NOBODY;
    if (!taken.has(PLAYER)) id = PLAYER;
    else {
      const free = w.targets.find((t) => t.body && !taken.has(t.id));
      if (free) id = free.id;
    }
    if (id === NOBODY) return false;
    w.occupy(id);
    this.seat(h, id);
    h.peer.send({ t: 'start', mode: this.mode, seed: this.made.seed, bots: this.made.bots, fill: this.fill, hard: this.hard, slot: id, who: this.who(), game: this.gameName });
    for (const x of this.seated) if (x !== h) x.peer.send({ t: 'who', who: this.who() });
    return true;
  }

  /** Build a match and tell everyone what it is made of. */
  private start(): void {
    this.gatherAt = -1;
    const people = this.humans.slice(0, this.max);
    const n = people.length;
    // With bots, people take the place of some of them. Without, there is a seat for each person
    // (and in a deathmatch, where people come and go, for as many as there could be).
    // In a team game people are split between as few teams as will hold them (and, with no bots to
    // play, between two at least), turn and turn about.
    const size = teamSizeOf(this.mode);
    const sides = teamGame(this.mode) ? Math.max(this.fill ? 1 : 2, Math.ceil(n / size)) : 0;
    const bots = this.fill ? DEFAULT_TUNING.royaleBots : this.dropIn ? this.max - 1 : sides ? sides * size - 1 : n - 1;
    const seed = this.seed();
    const world = new World(netMap(this.mode, this.terrain, bots, this.fill), seed);
    applyTuning(world, DEFAULT_TUNING);
    world.botsShoot = true;
    world.botHard = this.hard;
    const skiers = world.targets.filter((t) => t.body);
    // The first to arrive is the world's own player. In the solo game the rest are spread evenly
    // round the rim, bots between them; in a team game their teams are.
    const spread = this.mode === 'royale';
    const teams = world.teams.length;
    people.forEach((h, i) => {
      let id: number;
      if (i === 0) id = PLAYER;
      else if (sides) id = world.teams[Math.floor(((i % sides) * teams) / sides)].members[Math.floor(i / sides)];
      else id = skiers[spread ? Math.floor((i * (skiers.length + 1)) / n) - 1 : i - 1].id;
      if (id !== PLAYER) world.setHuman(id);
      this.seat(h, id);
    });
    for (const h of this.humans) if (!people.includes(h)) h.id = NOBODY;
    if (!this.fill) {
      const taken = new Set(people.map((h) => h.id));
      if (this.dropIn) {
        for (const t of skiers) if (!taken.has(t.id)) world.vacate(t.id);
      } else {
        // Just the people: started within sight of each other round the middle, and not at the
        // far ends of a pit made for dozens.
        // (Teams start side by side, each team across the middle from the others; a seat nobody has is out of it.)
        for (const t of skiers) if (!taken.has(t.id)) world.drop(t.id);
        people.forEach((h, i) => {
          const a = sides ? ((i % sides) / sides) * Math.PI * 2 + (Math.floor(i / sides) - (size - 1) / 2) * (16 / ALONE_RADIUS) : (i / n) * Math.PI * 2;
          const x = -Math.cos(a) * ALONE_RADIUS;
          const z = -Math.sin(a) * ALONE_RADIUS;
          const y = world.terrain.height(x, z);
          if (h.id === PLAYER) {
            const p = world.player;
            vset(p.origin, x, y, z);
            vset(p.velocity, 0, 0, 0);
          } else {
            const t = world.targets[h.id];
            const b = t.body!;
            vset(b.origin, x, y, z);
            vset(b.velocity, 0, 0, 0);
            vset(t.pos, x, y + GLIDE_HOVER, z);
          }
        });
      }
    }
    this.world = world;
    this.made = { seed, bots };
    this.overAt = -1;
    const who = this.who();
    for (const h of people) h.peer.send({ t: 'start', mode: this.mode, seed, bots, fill: this.fill, hard: this.hard, slot: h.id, who, game: this.gameName });
    this.announce();
  }

  /** Is it over for everyone who is playing: one left standing, or all of them knocked out? */
  private decided(): boolean {
    const w = this.world;
    if (!w) return false;
    if (w.over) return true;
    if (this.dropIn) return false;
    return this.seated.every((h) => (h.id === PLAYER ? !w.player.alive : w.targets[h.id].out));
  }

  /** One tick of the match, if there is one. Call this 120 times a second. */
  tick(): void {
    const w = this.world;
    if (!w) {
      // Gathering: say how long is left each second, and start when it is up.
      if (this.gatherAt < 0) return;
      const left = Math.ceil(this.gatherAt - this.clock());
      if (left <= 0) this.start();
      else if (left !== this.said) {
        this.said = left;
        this.announce();
      }
      return;
    }
    const seated = this.seated;
    let mine: UserCmd = this.scratch;
    Object.assign(this.scratch, emptyCmd(), { ski: true });
    for (const h of seated) {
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
      for (const e of w.events) for (const h of seated) h.events.push([w.tick, e]);
      w.events.length = 0;
    }
    if (w.tick % SNAP_TICKS === 0) this.report(w);

    if (this.overAt < 0 && this.decided()) this.overAt = w.time;
    if (this.overAt >= 0 && w.time - this.overAt > REMATCH_AFTER && this.humans.length >= this.need) this.start();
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
    const scores = w.royale ? undefined : [w.scores.get(PLAYER) ?? 0, ...w.targets.map((t) => w.scores.get(t.id) ?? 0)];
    for (const h of this.seated) {
      const snap: Snapshot = {
        t: 'snap',
        k: w.tick,
        ack: h.ack,
        rtt: h.rtt,
        me: this.self(w, h),
        z: [r2(w.zone.radius), w.zone.progress, w.zone.elapsed],
        cap: w.lifeCap,
        over: w.over,
        e,
        p: pickups,
        l: lives,
        ev: h.events,
      };
      if (scores) snap.s = scores;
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

