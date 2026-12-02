import { describe, expect, it } from 'vitest';
import { leadTarget } from '../src/sim/aim';
import { GLIDE_HOVER, PLAYER_MAX_HEALTH, TICK_RATE } from '../src/sim/constants';
import { buildDuneSea } from '../src/sim/maps/duneSea';
import type { MapData } from '../src/sim/mapdef';
import type { TargetDef } from '../src/sim/targets';
import { Heightfield } from '../src/sim/terrain';
import { type GameEvent, PLAYER, type UserCmd, W_ORB, emptyCmd } from '../src/sim/types';
import { vec3 } from '../src/sim/vec';
import { World } from '../src/sim/world';

/** A small test world: flat unless told otherwise. */
function testMap(targets: TargetDef[], fn: (x: number, z: number) => number = () => 0): MapData {
  const cells = 200;
  const cellSize = 4;
  const n = cells + 1;
  const heights = new Float32Array(n * n);
  const origin = (-cells * cellSize) / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = fn(origin + i * cellSize, origin + j * cellSize);
  const half = (cells * cellSize) / 2;
  return {
    name: 'test',
    terrain: new Heightfield(cells, cellSize, heights),
    playRadius: half - 20,
    ceiling: 400,
    spawns: [
      { pos: vec3(0, 0, 0), yaw: 0 },
      { pos: vec3(0, 0, 200), yaw: 0 },
    ],
    targets,
    boundsMin: vec3(-half, -50, -half),
    boundsMax: vec3(half, 600, half),
    sunDir: vec3(0, 1, 0),
    sunColor: [1, 1, 1],
    skyColor: [1, 1, 1],
    ambientColor: [0, 0, 0],
    beacons: [],
  };
}

const bot = (x: number, z: number): TargetDef => ({ kind: 'skier', radius: 0.7, health: 100, home: vec3(x, 0, z) });

/** Step the world, collecting everything that happened. */
function run(w: World, cmd: UserCmd, seconds: number, each?: (events: GameEvent[]) => void): GameEvent[] {
  const all: GameEvent[] = [];
  for (let i = 0; i < Math.round(seconds * TICK_RATE); i++) {
    w.step(cmd);
    each?.(w.events);
    all.push(...w.events);
    w.events.length = 0;
  }
  return all;
}

const botShots = (events: GameEvent[]): GameEvent[] => events.filter((e) => e.type === 'fire' && e.owner !== PLAYER);

describe('aiming', () => {
  it('aims straight at something standing still', () => {
    const out = vec3();
    const t = leadTarget(vec3(0, 0, 0), vec3(100, 0, 0), vec3(0, 0, 0), 50, 0, out);
    expect(out.x).toBe(100);
    expect(out.z).toBe(0);
    expect(t).toBeCloseTo(2, 6);
  });

  it('leads a moving target so the shot and the target arrive together', () => {
    const from = vec3(0, 0, 0);
    const at = vec3(120, 10, -40);
    const vel = vec3(-8, 3, 25);
    const out = vec3();
    const t = leadTarget(from, at, vel, 75, 0, out);
    // Where the target really is at that time...
    const px = at.x + vel.x * t;
    const py = at.y + vel.y * t;
    const pz = at.z + vel.z * t;
    expect(Math.hypot(out.x - px, out.y - py, out.z - pz)).toBeLessThan(0.05);
    // ...is exactly as far as the shot has flown.
    expect(Math.hypot(px, py, pz)).toBeCloseTo(75 * t, 1);
  });

  it('allows for a target that is falling', () => {
    const out = vec3();
    const t = leadTarget(vec3(0, 0, 0), vec3(90, 60, 0), vec3(0, 0, 0), 150, 18, out);
    expect(out.y).toBeCloseTo(60 - 0.5 * 18 * t * t, 4);
    expect(out.y).toBeLessThan(58);
  });
});

describe('bots that shoot back', () => {
  it('opens fire on a player it can see, after a moment, and not before', () => {
    const w = new World(testMap([bot(60, 0)]));
    const cmd = emptyCmd();
    const early = run(w, cmd, 2.4);
    // Everyone gets a breather after appearing.
    expect(botShots(early).length).toBe(0);
    const later = run(w, cmd, 10);
    const shots = botShots(later);
    expect(shots.length).toBeGreaterThan(4);
    for (const e of shots) if (e.type === 'fire') expect(e.owner).toBe(0);
    // They are the bot's shots, not the player's.
    expect(w.stats.reduce((n, s) => n + s.shots, 0)).toBe(0);
  });

  it('hurts the player, tells them who did it, and eventually kills them', () => {
    const w = new World(testMap([bot(50, 0), bot(-50, 20), bot(0, -60)]));
    w.botAccuracy = 1;
    w.botDamage = 1;
    const cmd = emptyCmd();
    const events = run(w, cmd, 30);
    const hurt = events.filter((e) => e.type === 'playerDamage');
    expect(hurt.length).toBeGreaterThan(3);
    for (const e of hurt) {
      if (e.type !== 'playerDamage') continue;
      expect(e.attacker).toBeGreaterThanOrEqual(0);
      expect(e.damage).toBeGreaterThan(0);
      // The shot came from somewhere else.
      expect(Math.hypot(e.from.x - w.player.origin.x, e.from.z - w.player.origin.z)).toBeGreaterThan(1);
    }
    const deaths = events.filter((e) => e.type === 'playerDeath');
    expect(deaths.length).toBeGreaterThan(0);
    expect(w.deaths).toBe(deaths.length);
    // Each death is followed, after a wait, by a fresh start somewhere else (the first respawn is the world starting).
    events.push(...run(w, cmd, 6));
    const again = events.filter((e) => e.type === 'playerDeath').length;
    expect(events.filter((e) => e.type === 'respawn').length).toBeGreaterThanOrEqual(again);
    expect(events.filter((e) => e.type === 'respawn').length).toBeLessThanOrEqual(again + 1);
  });

  it('does scaled-down damage by default: a standing player survives a good while', () => {
    const w = new World(testMap([bot(60, 0)]));
    const cmd = emptyCmd();
    let lowest = PLAYER_MAX_HEALTH;
    run(w, cmd, 12, () => {
      lowest = Math.min(lowest, w.player.health);
    });
    expect(w.deaths).toBe(0);
    expect(lowest).toBeGreaterThan(0);
  });

  it('holds its fire when told to, and stops hunting', () => {
    const w = new World(testMap([bot(60, 0), bot(-70, 30)]));
    w.botsShoot = false;
    const events = run(w, emptyCmd(), 15);
    expect(botShots(events).length).toBe(0);
    expect(w.targets.every((t) => !t.hunting)).toBe(true);
    expect(w.player.health).toBe(PLAYER_MAX_HEALTH);
  });

  it('never hits other targets with its shots', () => {
    // A wall of sentries right around the player: every bot shot has to pass them.
    const ring: TargetDef[] = [];
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      ring.push({ kind: 'sentry', radius: 1.2, health: 50, pos: vec3(Math.cos(a) * 6, GLIDE_HOVER, Math.sin(a) * 6), bob: 0 });
    }
    const w = new World(testMap([bot(60, 0), bot(-60, 10), ...ring]));
    w.botAccuracy = 1;
    const events = run(w, emptyCmd(), 20);
    expect(botShots(events).length).toBeGreaterThan(10);
    expect(events.some((e) => e.type === 'hit')).toBe(false);
    for (const t of w.targets) if (t.kind === 'sentry') expect(t.health).toBe(50);
  });

  it('cannot see through a hill', () => {
    // A ridge 40 m high between the player and where the bot is kept.
    const ridge = (x: number): number => 40 * Math.exp(-(((x - 40) / 14) ** 2));
    const w = new World(testMap([bot(90, 0)], ridge));
    const b = w.targets[0];
    const events = run(w, emptyCmd(), 8, () => {
      // Hold the bot still behind the ridge.
      b.body!.origin.x = 90;
      b.body!.origin.z = 0;
      b.body!.origin.y = 0;
      b.body!.velocity.x = b.body!.velocity.y = b.body!.velocity.z = 0;
    });
    expect(b.sees).toBe(false);
    expect(botShots(events).length).toBe(0);
  });

  it('sends the nearest few after the player and leaves the rest to wander', () => {
    const map = buildDuneSea();
    const w = new World(map, 4);
    // (Their shots do nothing here, so that the player is still standing where they were at the end.)
    w.botDamage = 0;
    const cmd = emptyCmd();
    run(w, cmd, 20);
    const skiers = w.targets.filter((t) => t.kind === 'skier');
    const hunters = skiers.filter((t) => t.hunting);
    expect(hunters.length).toBe(3);
    const p = w.player.origin;
    const dist = (t: (typeof skiers)[number]): number => Math.hypot(t.pos.x - p.x, t.pos.z - p.z);
    // Hunters are the closest ones...
    const furthestHunter = Math.max(...hunters.map(dist));
    for (const t of skiers) if (!t.hunting && t.alive) expect(dist(t)).toBeGreaterThanOrEqual(furthestHunter - 60);
    // ...and they have closed in.
    run(w, cmd, 25);
    const near = skiers.filter((t) => dist(t) < 200).length;
    expect(near).toBeGreaterThanOrEqual(2);
  });

  it('fires only with a clear line to the player on the real map', () => {
    const map = buildDuneSea();
    const w = new World(map, 9);
    const cmd = emptyCmd();
    cmd.forward = 1;
    cmd.ski = true;
    let shots = 0;
    let blind = 0;
    let tick = 0;
    run(w, cmd, 90, (events) => {
      tick++;
      cmd.yaw += 0.002;
      cmd.boost = tick % 700 < 150;
      for (const e of events) {
        if (e.type !== 'fire' || e.owner === PLAYER) continue;
        shots++;
        const p = w.player.origin;
        if (map.terrain.rayBlocked(e.pos.x, e.pos.y, e.pos.z, p.x, p.y + GLIDE_HOVER, p.z)) blind++;
      }
    });
    expect(shots).toBeGreaterThan(20);
    // It looks every eighth of a second, so a few shots go out just after losing sight.
    expect(blind / shots).toBeLessThan(0.12);
  });

  it('fires pulse orbs in bursts and everything else singly', () => {
    const w = new World(testMap([bot(120, 0)]));
    const events = run(w, emptyCmd(), 40);
    const times: number[] = [];
    let t = 0;
    // Rebuild shot times from the event order: one world step per tick.
    const w2 = new World(testMap([bot(120, 0)]));
    for (let i = 0; i < 40 * TICK_RATE; i++) {
      w2.step(emptyCmd());
      for (const e of w2.events) if (e.type === 'fire' && e.owner !== PLAYER && e.weapon === W_ORB) times.push(t);
      w2.events.length = 0;
      t += 1 / TICK_RATE;
    }
    expect(botShots(events).length).toBeGreaterThan(8);
    expect(times.length).toBeGreaterThanOrEqual(5);
    // Within a burst the gaps are short; between bursts they are long. Nothing in between.
    for (let i = 1; i < times.length; i++) {
      const gap = times[i] - times[i - 1];
      expect(gap < 0.2 || gap > 1).toBe(true);
    }
  });

  it('is deterministic with bots fighting', () => {
    const play = (): string => {
      const w = new World(buildDuneSea(), 21);
      const cmd = emptyCmd();
      cmd.forward = 1;
      cmd.ski = true;
      const log: string[] = [];
      for (let i = 0; i < TICK_RATE * 40; i++) {
        cmd.yaw = Math.sin(i / 300) * 2;
        cmd.boost = i % 600 < 120;
        cmd.attack = i % 240 < 30;
        w.step(cmd);
        for (const e of w.events) if (e.type === 'fire' || e.type === 'playerDamage' || e.type === 'hit') log.push(`${i}:${e.type}`);
        w.events.length = 0;
      }
      const p = w.player;
      return `${log.join(',')}|${p.origin.x},${p.origin.y},${p.origin.z},${p.health},${w.deaths}`;
    };
    expect(play()).toBe(play());
  });
});
