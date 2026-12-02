import { describe, expect, it } from 'vitest';
import { type Human, Room } from '../server/room';
import { NetClient } from '../src/net/client';
import type { ClientMsg, NetMode, ServerMsg } from '../src/net/protocol';
import { applyTuning, netMap } from '../src/net/setup';
import { GLIDE_HOVER, TICK_DT } from '../src/sim/constants';
import { TEAMS_SCALE, buildTerrain } from '../src/sim/maps/duneSea';
import type { Heightfield } from '../src/sim/terrain';
import { type GameEvent, PLAYER, type UserCmd, emptyCmd } from '../src/sim/types';
import { World } from '../src/sim/world';
import { DEFAULT_TUNING } from '../src/ui/settings';

const terrains: Partial<Record<NetMode, Heightfield>> = {};
function terrainFor(mode: NetMode): Heightfield {
  return (terrains[mode] ??= buildTerrain(mode === 'teams' || mode === 'duos' ? TEAMS_SCALE : 1));
}

/** One player's machine, as far as the game goes: a world, the client, what they are holding down, and what they have been shown. */
export class Seat {
  world: World | null = null;
  slot = PLAYER;
  readonly cmd: UserCmd = { ...emptyCmd(), ski: true };
  readonly seen: GameEvent[] = [];
  readonly net: NetClient;
  waiting = 0;
  constructor(
    readonly mode: NetMode,
    send: (m: ClientMsg) => void,
    now: () => number,
  ) {
    this.net = new NetClient({ send }, now);
  }
  receive(msg: ServerMsg): void {
    if (msg.t === 'wait') this.waiting = msg.n;
    else if (msg.t === 'who') this.net.setWho(msg.who);
    else if (msg.t === 'start') {
      this.world = new World(netMap(msg.mode, terrainFor(msg.mode), msg.bots, msg.fill), msg.seed);
      applyTuning(this.world, DEFAULT_TUNING);
      this.world.events.length = 0;
      this.slot = msg.slot;
      this.net.attach(this.world, msg.slot, msg.who);
    } else this.net.receive(msg);
  }
  drain(): void {
    const w = this.world;
    if (!w) return;
    this.seen.push(...w.events);
    w.events.length = 0;
  }
  count(type: GameEvent['type']): number {
    return this.seen.filter((e) => e.type === type).length;
  }
}

/** A server and two players, with `lag` seconds between them each way, all on one made-up clock. */
export class Table {
  time = 0;
  readonly room: Room;
  readonly seats: Seat[] = [];
  private readonly post: { at: number; run: () => void }[] = [];
  private ticks = 0;

  private readonly humans = new Map<Seat, Human>();

  constructor(
    readonly mode: NetMode,
    private readonly lag: number,
    seed = 4242,
    bots = 0,
    count = 2,
    gather = 0,
  ) {
    this.room = new Room(mode, terrainFor(mode), undefined, () => seed, () => this.time);
    this.room.gather = gather;
    if (bots) this.room.fill = false;
    for (let i = 0; i < count; i++) this.sit();
  }

  /** Somebody else arrives. */
  sit(hard = false, name = ''): Seat {
    const lag = this.lag;
    // (Each machine's clock is its own: nothing may depend on their agreeing.)
    const skew = this.seats.length * 1234.5;
    const seat: Seat = new Seat(this.mode, (m) => this.later(lag, () => this.room.receive(human, JSON.parse(JSON.stringify(m)) as ClientMsg)), () => this.time + skew);
    const human = this.room.join({ send: (m) => this.later(lag, () => seat.receive(JSON.parse(JSON.stringify(m)) as ServerMsg)) }, hard, name);
    this.seats.push(seat);
    this.humans.set(seat, human);
    return seat;
  }

  /** Somebody goes. */
  leave(seat: Seat): void {
    this.room.leave(this.humans.get(seat)!);
    this.seats.splice(this.seats.indexOf(seat), 1);
  }

  private later(lag: number, run: () => void): void {
    this.post.push({ at: this.time + lag, run });
  }

  /** Run everything for `seconds`. */
  run(seconds: number, each?: () => void): void {
    const n = Math.round(seconds / TICK_DT);
    for (let i = 0; i < n; i++) {
      this.time += TICK_DT;
      this.ticks++;
      // (The list grows as it is gone through: what is posted with no lag at all is run in the same pass.)
      for (let j = 0; j < this.post.length; j++) {
        if (this.post[j].at <= this.time + 1e-9) {
          const [m] = this.post.splice(j--, 1);
          m.run();
        }
      }
      each?.();
      for (const s of this.seats) {
        s.net.tick(s.cmd);
        s.drain();
        // A frame every other tick: sixty a second.
        if (this.ticks % 2 === 0) {
          s.net.flush();
          s.net.frame(2 * TICK_DT);
          s.drain();
        }
      }
      this.room.beat();
      this.room.tick();
    }
  }
}

/** Point `from` at `to` (both centres of orbs), with no allowance for anything. */
/** What the plain sum of distance over speed leaves out, for someone going across at this range: found by trying, with no network at all. */
const LEAD_EXTRA = 0.05;

export function aim(cmd: UserCmd, from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  cmd.yaw = Math.atan2(-dx, -dz);
  cmd.pitch = Math.asin(dy / (Math.hypot(dx, dy, dz) || 1));
}

/** Stand the two people a little way apart on flat-ish ground near the middle, on the server, and keep the bots out of it. */
export function faceOff(table: Table, gap = 24): void {
  const w = table.room.world!;
  w.botsShoot = false;
  const guest = w.targets[table.seats[1].slot];
  const p = w.player;
  const y = (x: number, z: number): number => w.terrain.height(x, z);
  p.origin.x = 0;
  p.origin.z = 0;
  p.origin.y = y(0, 0);
  p.velocity.x = p.velocity.y = p.velocity.z = 0;
  const b = guest.body!;
  b.origin.x = gap;
  b.origin.z = 0;
  b.origin.y = y(gap, 0);
  b.velocity.x = b.velocity.y = b.velocity.z = 0;
  guest.pos.x = gap;
  guest.pos.y = b.origin.y + GLIDE_HOVER;
  guest.pos.z = 0;
  // Everyone else well away.
  w.targets.forEach((t, i) => {
    if (t === guest || !t.body) return;
    const a = (i / w.targets.length) * Math.PI * 2;
    t.body.origin.x = Math.cos(a) * 600;
    t.body.origin.z = Math.sin(a) * 600;
    t.body.origin.y = y(t.body.origin.x, t.body.origin.z);
  });
}

describe('an online match', () => {
  it('starts when the second player arrives, each told who they are', () => {
    const table = new Table('royale', 0.04);
    table.run(0.2);
    const [a, b] = table.seats;
    expect(a.world && b.world).toBeTruthy();
    expect(a.slot).toBe(PLAYER);
    expect(b.slot).toBeGreaterThanOrEqual(0);
    expect(table.room.world!.targets[b.slot].human).toBe(true);
    // Each has the other as one of their targets.
    expect(a.net.rival).toBe(b.slot);
    expect(b.net.rival).toBe(b.slot);
  });

  it('keeps your own movement ahead of the news, and agrees with the server about it', () => {
    for (const lag of [0.02, 0.09]) {
      const table = new Table('royale', lag);
      const [a, b] = table.seats;
      let n = 0;
      const drive = (): void => {
        n++;
        // Wander about: steer, boost in spells, a burst now and then.
        a.cmd.forward = 1;
        a.cmd.yaw = Math.sin(n / 300) * 1.5;
        a.cmd.boost = n % 400 < 150;
        a.cmd.burst = n % 900 === 5;
        b.cmd.forward = n % 600 < 300 ? 1 : -1;
        b.cmd.right = 1;
        b.cmd.yaw = 2 + n / 500;
        b.cmd.boost = n % 500 < 120;
        b.cmd.burst = n % 1100 === 7;
      };
      // (Nobody shooting: being knocked about is news from the server, and this is about what is not.)
      table.room.world!.botsShoot = false;
      table.run(1.5, drive);
      for (const s of table.seats) s.net.worstError = 0;
      const start = { x: a.world!.player.origin.x, z: a.world!.player.origin.z };
      table.run(6, drive);
      const w = table.room.world!;
      for (const s of table.seats) {
        // The two ends run the same code on the same inputs: there is nothing to correct.
        expect(s.net.worstError).toBeLessThan(0.02);
      }
      // They have really been somewhere...
      expect(Math.hypot(a.world!.player.origin.x - start.x, a.world!.player.origin.z - start.z)).toBeGreaterThan(20);
      // ...and are ahead of the server by about the round trip, not level with it.
      const ahead = Math.hypot(a.world!.player.origin.x - w.player.origin.x, a.world!.player.origin.z - w.player.origin.z);
      const speed = Math.hypot(w.player.velocity.x, w.player.velocity.z);
      expect(ahead).toBeLessThan(speed * (lag * 2 + 0.08) + 0.5);
      const guest = w.targets[b.slot].body!;
      expect(Math.hypot(b.world!.player.origin.x - guest.origin.x, b.world!.player.origin.z - guest.origin.z)).toBeLessThan(Math.hypot(guest.velocity.x, guest.velocity.z) * (lag * 2 + 0.08) + 0.5);
    }
  });

  it('shows each player the other, a little in the past', () => {
    const table = new Table('royale', 0.05);
    const [a, b] = table.seats;
    a.cmd.forward = 1;
    b.cmd.forward = 1;
    b.cmd.yaw = 1;
    table.run(4);
    const w = table.room.world!;
    const guest = w.targets[b.slot];
    // The host's picture of the guest, and the guest's picture of the host: near where the server has them, and behind.
    const seenGuest = a.world!.targets[a.net.rival];
    const dg = Math.hypot(seenGuest.pos.x - guest.pos.x, seenGuest.pos.y - guest.pos.y, seenGuest.pos.z - guest.pos.z);
    const sg = Math.hypot(guest.vel.x, guest.vel.y, guest.vel.z);
    expect(dg).toBeLessThan(sg * 0.25 + 0.5);
    expect(dg).toBeGreaterThan(sg * 0.08);
    const seenHost = b.world!.targets[b.net.rival];
    const dh = Math.hypot(seenHost.pos.x - w.player.origin.x, seenHost.pos.y - w.player.origin.y - GLIDE_HOVER, seenHost.pos.z - w.player.origin.z);
    expect(dh).toBeLessThan(Math.hypot(w.player.velocity.x, w.player.velocity.y, w.player.velocity.z) * 0.25 + 0.5);
    // The bots too.
    const bot = w.targets.find((t) => t.body && !t.human)!;
    const seenBot = b.world!.targets[bot.id];
    expect(Math.hypot(seenBot.pos.x - bot.pos.x, seenBot.pos.z - bot.pos.z)).toBeLessThan(Math.hypot(bot.vel.x, bot.vel.z) * 0.25 + 0.5);
    expect(seenBot.alive).toBe(true);
  });

  it('judges a shot against what the shooter saw, so that tracking someone crossing in front of you lands', () => {
    const landed = (rewind: boolean, lag = 0.045): number => {
      const table = new Table('royale', lag);
      table.room.rewind = rewind;
      const [a, b] = table.seats;
      table.run(0.5);
      faceOff(table, 40);
      const w = table.room.world!;
      const guest = w.targets[b.slot];
      // The guest goes across in front of the host, at speed; the host holds the repeater on what they see.
      guest.body!.velocity.z = 32;
      b.cmd.ski = true;
      b.cmd.yaw = Math.PI;
      b.cmd.forward = 1;
      const speed = w.weapons[1].speed;
      const before = guest.health;
      let hits = 0;
      table.run(1.2, () => {
        const seen = a.world!.targets[a.net.rival];
        const me = a.world!.player.origin;
        const eye = { x: me.x, y: me.y + GLIDE_HOVER, z: me.z };
        // Lead by the flight time, as anyone would, from where they appear to be.
        const t = Math.hypot(seen.pos.x - eye.x, seen.pos.y - eye.y, seen.pos.z - eye.z) / speed + LEAD_EXTRA;
        aim(a.cmd, eye, { x: seen.pos.x + seen.vel.x * t, y: seen.pos.y + seen.vel.y * t, z: seen.pos.z + seen.vel.z * t });
        a.cmd.pulse = table.time > 0.9;
      });
      a.cmd.pulse = false;
      table.run(0.4);
      hits = Math.round((before - guest.health) / w.weapons[1].damage);
      return hits;
    };
    // However far off the shooter is, most of what they fire lands; judged against the present, hardly any would.
    for (const lag of [0.01, 0.045, 0.09]) expect(landed(true, lag)).toBeGreaterThanOrEqual(5);
    expect(landed(false)).toBeLessThanOrEqual(2);
  });

  it('can be just the two of them, with no bots at all', () => {
    const table = new Table('royale', 0.03, 4242, 1);
    table.run(0.5);
    const [a, b] = table.seats;
    const w = table.room.world!;
    expect(w.targets.filter((t) => t.body).length).toBe(1);
    expect(w.targets[b.slot].human).toBe(true);
    expect(a.world!.targets.filter((t) => t.body).length).toBe(1);
    // They start within sight of each other, not a whole pit apart.
    expect(Math.hypot(w.player.origin.x - w.targets[b.slot].pos.x, w.player.origin.z - w.targets[b.slot].pos.z)).toBeLessThan(400);
    expect(Math.hypot(a.world!.player.origin.x - w.player.origin.x, a.world!.player.origin.z - w.player.origin.z)).toBeLessThan(5);
    // One of them going down for good ends it, and both are told how they did.
    w.player.lives = 0;
    w.player.health = 1;
    faceOff(table);
    const guest = w.targets[b.slot];
    aim(b.cmd, guest.pos, { x: w.player.origin.x, y: w.player.origin.y + GLIDE_HOVER, z: w.player.origin.z });
    b.cmd.pulse = true;
    table.run(1.5);
    expect(w.over).toBe(true);
    expect(b.seen.some((e) => e.type === 'royaleOver' && e.won)).toBe(true);
  });

  it('plays a deathmatch too: people against each other and the bots, coming back each time', () => {
    const table = new Table('deathmatch', 0.03);
    const [a, b] = table.seats;
    table.run(0.5);
    const w = table.room.world!;
    expect(w.mode).toBe('deathmatch');
    expect(a.world!.mode).toBe('deathmatch');
    const guest = w.targets[b.slot];
    expect(guest.human).toBe(true);
    faceOff(table);
    // A bot stood in front of the guest takes the guest's fire, as it would the host's.
    const bot = w.targets.find((t) => t.body && !t.human)!;
    bot.body!.origin.x = guest.pos.x + 14;
    bot.body!.origin.z = 30;
    bot.body!.origin.y = w.terrain.height(bot.body!.origin.x, 30);
    bot.body!.velocity.x = bot.body!.velocity.y = bot.body!.velocity.z = 0;
    table.run(0.1);
    const was = bot.health;
    b.cmd.pulse = true;
    table.run(1.0, () => aim(b.cmd, guest.pos, bot.pos));
    b.cmd.pulse = false;
    expect(bot.health).toBeLessThan(was);
    // The host shoots the guest down: the guest is told, and is back in a few seconds.
    faceOff(table);
    guest.health = 5;
    a.seen.length = 0;
    b.seen.length = 0;
    a.cmd.pulse = true;
    table.run(1.0, () => aim(a.cmd, { x: w.player.origin.x, y: w.player.origin.y + GLIDE_HOVER, z: w.player.origin.z }, guest.pos));
    a.cmd.pulse = false;
    expect(b.seen.some((e) => e.type === 'playerDeath' && e.attacker === b.net.rival && !e.eliminated)).toBe(true);
    expect(a.seen.some((e) => e.type === 'kill' && e.killer === PLAYER && e.victim === a.net.rival)).toBe(true);
    table.run(6);
    expect(guest.alive).toBe(true);
    expect(b.world!.player.down).toBe(false);
    // And the other way about.
    faceOff(table);
    w.player.health = 5;
    a.seen.length = 0;
    b.seen.length = 0;
    b.cmd.pulse = true;
    table.run(1.0, () => aim(b.cmd, guest.pos, { x: w.player.origin.x, y: w.player.origin.y + GLIDE_HOVER, z: w.player.origin.z }));
    b.cmd.pulse = false;
    expect(a.seen.some((e) => e.type === 'playerDeath' && e.attacker === a.net.rival)).toBe(true);
    expect(b.seen.some((e) => e.type === 'kill' && e.killer === PLAYER && e.victim === b.net.rival)).toBe(true);
    expect(w.over).toBe(false);

    // With no bots, there is nothing in it but the two of them.
    const alone = new Table('deathmatch', 0.03, 4242, 1);
    alone.run(0.3);
    const aw = alone.room.world!;
    expect(aw.targets.every((t) => t.body)).toBe(true);
    expect(aw.targets.filter((t) => t.alive).length).toBe(1);
    expect(alone.seats[0].world!.targets.filter((t) => t.alive).length).toBe(1);
    expect(aw.targets[alone.seats[1].slot].human).toBe(true);
  });

  it('lets them shoot each other, each seeing their own side of it', () => {
    const table = new Table('royale', 0.05);
    const [a, b] = table.seats;
    table.run(0.5);
    faceOff(table);
    table.run(0.5);
    const w = table.room.world!;
    const guest = w.targets[b.slot];
    a.seen.length = 0;
    b.seen.length = 0;

    // The guest opens up on the host with the repeater.
    const hostEye = { x: w.player.origin.x, y: w.player.origin.y + GLIDE_HOVER, z: w.player.origin.z };
    aim(b.cmd, guest.pos, hostEye);
    b.cmd.pulse = true;
    const before = w.player.health;
    table.run(1.2);
    b.cmd.pulse = false;
    table.run(0.5);
    expect(w.player.health).toBeLessThan(before);
    // The guest saw their shots leave at once, and nothing twice: one shot shown per shot fired.
    const fired = b.seen.filter((e) => e.type === 'fire' && e.owner === PLAYER).length;
    expect(fired).toBeGreaterThan(5);
    expect(b.world!.projectiles.filter((p) => p.active).length).toBe(0);
    // They were told of their hits; the host of being hit, by the guest.
    expect(b.seen.some((e) => e.type === 'hit' && e.attacker === PLAYER && e.targetId === b.net.rival)).toBe(true);
    expect(a.seen.some((e) => e.type === 'playerDamage' && e.attacker === a.net.rival)).toBe(true);
    expect(a.world!.player.health).toBeLessThan(before);
    // And the host saw the shots coming, from where the guest is.
    expect(a.seen.filter((e) => e.type === 'fire' && e.owner === a.net.rival).length).toBe(fired);
    // The server knows how long word takes, and started each of the guest's shots that far along.
    expect(table.room.humans[1].rtt).toBeGreaterThan(0.08);
    expect(table.room.humans[1].rtt).toBeLessThan(0.14);
    const leads = a.seen.filter((e) => e.type === 'fire' && e.owner === a.net.rival).map((e) => (e.type === 'fire' ? (e.lead ?? 0) : 0));
    expect(Math.min(...leads)).toBeGreaterThan(0.07);
    expect(Math.max(...leads)).toBeLessThanOrEqual(0.1 + 1e-9);
    // People do each other full damage (bots do less).
    const dealt = a.seen.filter((e) => e.type === 'playerDamage').map((e) => (e.type === 'playerDamage' ? e.damage : 0));
    expect(Math.max(...dealt)).toBe(Math.round(w.weapons[1].damage));

    // Now the host fires back, with the blast, until the guest is down.
    faceOff(table);
    table.run(0.3);
    a.seen.length = 0;
    b.seen.length = 0;
    guest.health = 30;
    aim(a.cmd, { x: w.player.origin.x, y: w.player.origin.y + GLIDE_HOVER, z: w.player.origin.z }, guest.pos);
    a.cmd.attack = true;
    table.run(1);
    a.cmd.attack = false;
    table.run(0.4);
    expect(guest.alive).toBe(false);
    expect(a.seen.some((e) => e.type === 'hit' && e.attacker === PLAYER && e.killed)).toBe(true);
    expect(a.seen.some((e) => e.type === 'kill' && e.killer === PLAYER && e.victim === a.net.rival)).toBe(true);
    expect(b.seen.some((e) => e.type === 'playerDamage')).toBe(true);
    expect(b.seen.some((e) => e.type === 'playerDeath' && e.attacker === b.net.rival && !e.eliminated)).toBe(true);
    expect(b.world!.player.down).toBe(true);
    expect(a.world!.targets[a.net.rival].alive).toBe(false);
    // Five seconds on, the guest is back, and told so.
    table.run(5.5);
    expect(guest.alive).toBe(true);
    expect(b.world!.player.down).toBe(false);
    expect(b.seen.some((e) => e.type === 'respawn')).toBe(true);
    expect(a.world!.targets[a.net.rival].alive).toBe(true);
    const o = b.world!.player.origin;
    expect(Math.hypot(o.x - guest.body!.origin.x, o.z - guest.body!.origin.z)).toBeLessThan(3);
  });

  it('throws a person with their own blast, wherever they are sitting', () => {
    const table = new Table('royale', 0.03);
    const [a, b] = table.seats;
    table.run(0.5);
    faceOff(table, 200);
    table.run(0.3);
    const w = table.room.world!;
    const guest = w.targets[b.slot];
    // Both fire straight down at their own feet.
    a.cmd.pitch = -1.5;
    b.cmd.pitch = -1.5;
    a.cmd.attack = true;
    b.cmd.attack = true;
    const hp = [w.player.health, guest.health];
    table.run(0.15);
    a.cmd.attack = false;
    b.cmd.attack = false;
    table.run(0.4);
    expect(w.player.health).toBeLessThan(hp[0]);
    expect(guest.health).toBeLessThan(hp[1]);
    // Much the same for each: thrown up, and hurt by half.
    expect(Math.abs(w.player.health - guest.health)).toBeLessThan(6);
    expect(guest.body!.origin.y - w.terrain.height(guest.body!.origin.x, guest.body!.origin.z)).toBeGreaterThan(1);
    expect(b.seen.some((e) => e.type === 'playerDamage' && e.attacker === PLAYER)).toBe(true);
  });

  it('plays the team game with the two of you on one side', () => {
    const table = new Table('teams', 0.05);
    const [a, b] = table.seats;
    table.run(1);
    const w = table.room.world!;
    expect(w.teams[0].members).toContain(PLAYER);
    expect(w.teams[0].members).toContain(b.slot);
    // Each machine has the same three on its own team: itself, the other, and a bot.
    expect([...a.world!.teams[0].members].sort()).toEqual([...b.world!.teams[0].members].sort());
    expect(b.world!.teams[0].members).toContain(b.net.rival);
    expect(a.world!.player.lives).toBe(w.teams[0].lives);
    expect(b.world!.player.lives).toBe(w.teams[0].lives);
  });

  it('tells each of them how their own match ended', () => {
    const table = new Table('royale', 0.04);
    const [a, b] = table.seats;
    table.run(0.5);
    const w = table.room.world!;
    w.botsShoot = false;
    const guest = w.targets[b.slot];
    // Everyone but the two of them goes out; then the guest does.
    const down = (w as unknown as { downTarget(t: unknown, killer: number, fell: boolean): void }).downTarget.bind(w);
    for (const t of w.targets) {
      if (t === guest || !t.body) continue;
      t.lives = 0;
      down(t, -2, true);
    }
    table.run(0.3);
    expect(a.count('royaleOver')).toBe(0);
    expect(b.count('royaleOver')).toBe(0);
    guest.lives = 0;
    down(guest, PLAYER, false);
    table.run(0.5);
    const over = (s: Seat): GameEvent | undefined => s.seen.find((e) => e.type === 'royaleOver');
    expect(over(a)).toMatchObject({ won: true, place: 1 });
    expect(over(b)).toMatchObject({ won: false, place: 2 });
    expect(b.world!.player.alive).toBe(false);
    expect(a.world!.over).toBe(true);
  });
});
