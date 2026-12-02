import { describe, expect, it } from 'vitest';
import { leadTarget } from '../src/sim/aim';
import {
  GLIDE_HOVER,
  GLIDE_RADIUS,
  KILL_HEAL,
  MAX_HEALTH_BONUS,
  MAX_HEALTH_GAIN,
  MAX_HEALTH_LOSS,
  PICKUP_DAMAGE_TIME,
  PICKUP_HEALTH,
  PLAYERS_PER_DROP,
  PLAYER_MAX_HEALTH,
  RESPAWN_DELAY,
  ROYALE_MAX_LIVES,
  ROYALE_START_LIVES,
  TEAM_MAX_LIVES,
  TEAM_SIZE,
  TEAM_START_LIVES,
  TICK_RATE,
} from '../src/sim/constants';
import { ROYALE_BOTS, buildDuneSea } from '../src/sim/maps/duneSea';
import type { MapData } from '../src/sim/mapdef';
import type { Target, TargetDef } from '../src/sim/targets';
import { Heightfield } from '../src/sim/terrain';
import { type GameEvent, NOBODY, PLAYER, type UserCmd, W_ORB, W_ROCKET, type WeaponId, emptyCmd } from '../src/sim/types';
import { vec3 } from '../src/sim/vec';
import { FALLOFF_SPAN, WEAPONS, damageAt } from '../src/sim/weapons';
import { World } from '../src/sim/world';
import { ZONE_CLOSE, ZONE_GRACE, ZONE_RIM, ZONE_START, ZONE_SWEEP, ZONE_TOTAL, advanceZone, createZone } from '../src/sim/zone';

/** A flat test world of the given half-width, optionally a battle royale with everyone on a ring. */
function testMap(targets: TargetDef[], half = 400, ring = 0, teamSize = 1): MapData {
  const cellSize = 4;
  const cells = (half * 2) / cellSize;
  const n = cells + 1;
  return {
    name: 'test',
    terrain: new Heightfield(cells, cellSize, new Float32Array(n * n)),
    playRadius: half - 20,
    ceiling: 400,
    spawns: [{ pos: vec3(0, 0, 0), yaw: 0 }],
    targets,
    boundsMin: vec3(-half, -400, -half),
    boundsMax: vec3(half, 600, half),
    royale: ring > 0 ? { ring, teamSize } : undefined,
    sunDir: vec3(0, 1, 0),
    sunColor: [1, 1, 1],
    skyColor: [1, 1, 1],
    ambientColor: [0, 0, 0],
    beacons: [],
  };
}

const bot = (x = 0, z = 0): TargetDef => ({ kind: 'skier', radius: GLIDE_RADIUS, health: PLAYER_MAX_HEALTH, home: vec3(x, 0, z) });
const sentry = (z: number, radius = 1, health = 1000): TargetDef => ({ kind: 'sentry', radius, health, pos: vec3(0, GLIDE_HOVER, z), bob: 0 });

/** Step the world, collecting everything that happened. */
function run(w: World, cmd: UserCmd, seconds: number, each?: () => void): GameEvent[] {
  const all: GameEvent[] = [];
  for (let i = 0; i < Math.round(seconds * TICK_RATE); i++) {
    each?.();
    w.step(cmd);
    all.push(...w.events);
    w.events.length = 0;
  }
  return all;
}

/** Hold or release the button a weapon is on. */
function press(cmd: UserCmd, weapon: WeaponId, down: boolean): void {
  if (weapon === W_ROCKET) cmd.attack = down;
  else cmd.pulse = down;
}

/** One shot of a weapon straight down -z, and whatever it did in the next few seconds. */
function shoot(w: World, weapon: WeaponId, seconds = 3): GameEvent[] {
  // (Flying straight, for these: the arcs are tested elsewhere.)
  for (const def of w.weapons) def.drop = 0;
  const cmd = emptyCmd();
  press(cmd, weapon, true);
  const events = run(w, cmd, 1 / TICK_RATE);
  press(cmd, weapon, false);
  events.push(...run(w, cmd, seconds));
  return events;
}

const hits = (events: GameEvent[]): Extract<GameEvent, { type: 'hit' }>[] => events.filter((e) => e.type === 'hit');

/** Point a command at where a target will be when a shot from the repeater gets there. */
function aim(w: World, cmd: UserCmd, t: Target): void {
  const o = w.player.origin;
  const eye = vec3(o.x, o.y + GLIDE_HOVER, o.z);
  const at = vec3();
  const flight = leadTarget(eye, t.pos, t.vel, w.weapons[W_ORB].speed, 0, at);
  // (Over it, by as much as the shot will fall on the way.)
  at.y += 0.5 * w.weapons[W_ORB].drop * flight * flight;
  const dx = at.x - eye.x;
  const dy = at.y - eye.y;
  const dz = at.z - eye.z;
  cmd.yaw = Math.atan2(-dx, -dz);
  cmd.pitch = Math.asin(dy / Math.hypot(dx, dy, dz));
}

/**
 * Shoot a target down with the repeater, however many tries that takes: it
 * is left with a single point of health before each. Returns what happened.
 */
function shootDown(w: World, t: Target): GameEvent[] {
  const cmd = emptyCmd();
  const all: GameEvent[] = [];
  for (let attempt = 0; attempt < 40 && t.alive; attempt++) {
    t.health = 1;
    cmd.pulse = true;
    all.push(...run(w, cmd, 0.5, () => t.alive && aim(w, cmd, t)));
    cmd.pulse = false;
  }
  return all;
}

/** Put someone where the ground used to be, a long way down. */
function drop(w: World, o: { x: number; y: number; z: number }): void {
  const r = w.zone.radius + w.terrain.collapseWidth + 20;
  o.x = r;
  o.z = 0;
  o.y = w.terrain.built(r, 0) - 100;
}

describe('damage over distance', () => {
  it('is full out to a weapon\'s range and falls away to a floor beyond it', () => {
    for (const def of WEAPONS) {
      expect(damageAt(def, 0)).toBe(1);
      expect(damageAt(def, def.range)).toBe(1);
      expect(damageAt(def, def.range * FALLOFF_SPAN)).toBeCloseTo(def.minDamage, 9);
      expect(damageAt(def, def.range * 20)).toBe(def.minDamage);
      const mid = damageAt(def, def.range * ((1 + FALLOFF_SPAN) / 2));
      expect(mid).toBeCloseTo((1 + def.minDamage) / 2, 9);
      // Never more for having gone further.
      let last = 1;
      for (let d = 0; d < def.range * 4; d += def.range / 7) {
        const k = damageAt(def, d);
        expect(k).toBeLessThanOrEqual(last);
        last = k;
      }
    }
  });

  it('lets the blast reach further than the repeater', () => {
    expect(WEAPONS[W_ROCKET].range).toBeGreaterThan(WEAPONS[W_ORB].range);
  });

  it('applies to what a shot does when it lands', () => {
    const pulse = WEAPONS[W_ORB];
    const closeUp = new World(testMap([sentry(-pulse.range * 0.5, 2)], 800));
    expect(hits(shoot(closeUp, W_ORB)).map((e) => e.damage)).toEqual([pulse.damage]);
    const longShot = new World(testMap([sentry(-pulse.range * FALLOFF_SPAN - 20, 2)], 800));
    expect(hits(shoot(longShot, W_ORB)).map((e) => e.damage)).toEqual([Math.round(pulse.damage * pulse.minDamage)]);

    // Part of the way out, part of the sting.
    const w = new World(testMap([sentry(-100, 2)], 800));
    const [hit] = hits(shoot(w, W_ORB));
    expect(hit.damage).toBe(Math.round(pulse.damage * damageAt(pulse, 100 - 2 - pulse.hitRadius)));
    expect(hit.damage).toBeLessThan(pulse.damage);
    expect(hit.damage).toBeGreaterThan(pulse.damage * pulse.minDamage);
  });

  it('weakens a distant blast\'s splash too', () => {
    const blast = WEAPONS[W_ROCKET];
    const at = (z: number): number => {
      // The orb lands on a rise just behind the target, which catches the splash.
      const map = testMap([{ kind: 'sentry', radius: 1, health: 1000, pos: vec3(0, 3, z + 3), bob: 0 }], 800);
      const w = new World(map);
      // (Flying straight, for this: the arc is tested elsewhere.)
      w.weapons[W_ROCKET].drop = 0;
      const cmd = emptyCmd();
      // Aim at the ground beside it.
      cmd.pitch = Math.atan2(-GLIDE_HOVER, -z);
      run(w, cmd, 0.3);
      cmd.attack = true;
      const events = run(w, cmd, 1 / TICK_RATE);
      cmd.attack = false;
      events.push(...run(w, cmd, 8));
      return hits(events).reduce((sum, e) => sum + e.damage, 0);
    };
    const close = at(-blast.range * 0.5);
    const distant = at(-blast.range * FALLOFF_SPAN - 30);
    expect(close).toBeGreaterThan(20);
    expect(distant).toBeGreaterThan(0);
    expect(distant / close).toBeCloseTo(blast.minDamage, 1);
  });
});

describe('health', () => {
  it('starts at two hundred and comes back very slowly', () => {
    const w = new World(testMap([]));
    const p = w.player;
    expect(p.health).toBe(200);
    expect(p.maxHealth).toBe(200);
    p.health = 100;
    run(w, emptyCmd(), 10);
    expect(p.health).toBeGreaterThan(100 + 9);
    expect(p.health).toBeLessThan(100 + 11);
    // ...and never past the maximum.
    p.health = 199.5;
    run(w, emptyCmd(), 5);
    expect(p.health).toBe(200);
  });

  it('raises your maximum a little for the damage you do to another player', () => {
    const w = new World(testMap([bot(0, -40)]));
    w.botsShoot = false;
    const p = w.player;
    const cmd = emptyCmd();
    cmd.pulse = true;
    const events = run(w, cmd, 0.5, () => aim(w, cmd, w.targets[0]));
    cmd.pulse = false;
    const dealt = hits(events).reduce((sum, e) => sum + e.damage, 0);
    expect(dealt).toBeGreaterThanOrEqual(20);
    expect(p.maxHealth).toBeCloseTo(PLAYER_MAX_HEALTH + dealt * MAX_HEALTH_GAIN, 9);
    // The health itself has to grow into the room.
    expect(p.health).toBeLessThan(PLAYER_MAX_HEALTH + 0.6);
    run(w, cmd, 3);
    expect(p.health).toBeGreaterThan(PLAYER_MAX_HEALTH + 0.9);
    expect(p.health).toBeLessThanOrEqual(p.maxHealth);
  });

  it('gives nothing for shooting practice targets', () => {
    const w = new World(testMap([sentry(-40, 2)]));
    expect(hits(shoot(w, W_ORB)).length).toBe(1);
    expect(w.player.maxHealth).toBe(PLAYER_MAX_HEALTH);
  });

  it('never raises it past the cap', () => {
    const w = new World(testMap([{ ...bot(0, -30), health: 100000 }]));
    w.botsShoot = false;
    w.healthGain = 1;
    const cmd = emptyCmd();
    cmd.pulse = true;
    run(w, cmd, 6, () => aim(w, cmd, w.targets[0]));
    expect(w.player.maxHealth).toBe(PLAYER_MAX_HEALTH + MAX_HEALTH_BONUS);
  });

  it('takes the extra back when you are hurt, down to the usual maximum and no further', () => {
    const w = new World(testMap([]));
    const p = w.player;
    p.maxHealth = PLAYER_MAX_HEALTH + 10;
    p.health = p.maxHealth;
    // A blast at your own feet.
    const cmd = emptyCmd();
    cmd.pitch = -Math.PI / 2;
    cmd.attack = true;
    const first = run(w, cmd, 0.1).find((e) => e.type === 'playerDamage');
    cmd.attack = false;
    expect(first && first.type === 'playerDamage' && first.damage).toBeGreaterThan(20);
    const taken = first && first.type === 'playerDamage' ? first.damage : 0;
    expect(p.maxHealth).toBeCloseTo(Math.max(PLAYER_MAX_HEALTH, PLAYER_MAX_HEALTH + 10 - taken * MAX_HEALTH_LOSS), 9);
    expect(p.health).toBeLessThanOrEqual(p.maxHealth);
    // Enough of it and the extra is all gone, but the maximum never drops below where it started.
    for (let i = 0; i < 2; i++) {
      run(w, cmd, 1.2);
      cmd.attack = true;
      run(w, cmd, 0.05);
      cmd.attack = false;
    }
    expect(p.maxHealth).toBe(PLAYER_MAX_HEALTH);
  });

  it('works the same way for the bots', () => {
    const w = new World(testMap([bot(0, -60)]));
    w.botDamage = 1;
    const t = w.targets[0];
    expect(t.health).toBe(PLAYER_MAX_HEALTH);
    const events = run(w, emptyCmd(), 12);
    const taken = events.reduce((sum, e) => sum + (e.type === 'playerDamage' ? e.damage : 0), 0);
    expect(taken).toBeGreaterThan(0);
    expect(t.maxHealth).toBeGreaterThan(PLAYER_MAX_HEALTH);
    expect(t.maxHealth).toBeLessThanOrEqual(PLAYER_MAX_HEALTH + taken * MAX_HEALTH_GAIN + 1e-9);
  });
});

describe('the edge of the world', () => {
  it('waits a moment, takes the desert in a rush, then closes steadily and never stops until nothing is left', () => {
    const z = createZone();
    expect(z.radius).toBe(ZONE_START);
    const dt = 1 / 60;
    let began = 0;
    let last = z.radius;
    const speeds: number[] = [];
    for (let time = 0; !z.done && time < 2000; time += dt) {
      if (advanceZone(z, dt)) began++;
      // It only ever closes in.
      expect(z.radius).toBeLessThanOrEqual(last);
      if (z.elapsed < ZONE_GRACE) expect(z.radius).toBe(ZONE_START);
      else if (z.elapsed > ZONE_GRACE + ZONE_SWEEP + 1 && !z.done) speeds.push((last - z.radius) / dt);
      last = z.radius;
    }
    expect(began).toBe(1);
    expect(z.done).toBe(true);
    expect(z.radius).toBe(0);
    expect(z.progress).toBe(1);
    expect(z.elapsed).toBeGreaterThan(ZONE_TOTAL - 0.1);
    expect(z.elapsed).toBeLessThan(ZONE_TOTAL + 0.1);
    // No waves: once it is inside the rim the edge moves at one unhurried pace, without a pause.
    const pace = ZONE_RIM / ZONE_CLOSE;
    for (const v of speeds) expect(v).toBeCloseTo(pace, 6);
    expect(pace).toBeLessThan(4);
  });

  it('lets fewer lives be held as the ground goes: three, then two, then one', () => {
    const w = new World(testMap([bot(), bot()], 600, 200), 3);
    w.botsShoot = false;
    w.zonePace = 30;
    const p = w.player;
    const caps: number[] = [w.lifeCap];
    const events: GameEvent[] = [];
    const cmd = emptyCmd();
    while (w.zone.progress < 0.9) {
      // (Held in the air over the middle, with a full bank, to watch what becomes of it.)
      p.origin.x = 0;
      p.origin.z = 0;
      p.origin.y = 50;
      p.velocity.y = 0;
      if (w.zone.progress === 0) p.lives = 3;
      for (const t of w.targets) if (w.zone.progress === 0) t.lives = 3;
      events.push(...run(w, cmd, 1 / TICK_RATE));
      if (w.lifeCap !== caps[caps.length - 1]) {
        caps.push(w.lifeCap);
        expect(p.lives).toBeLessThanOrEqual(w.lifeCap);
        for (const t of w.targets) expect(t.lives).toBeLessThanOrEqual(w.lifeCap);
      }
    }
    expect(caps).toEqual([3, 2, 1]);
    expect(p.lives).toBe(1);
    expect(events.filter((e) => e.type === 'lifeCap')).toEqual([
      { type: 'lifeCap', cap: 2 },
      { type: 'lifeCap', cap: 1 },
    ]);
    // A kill now banks nothing beyond the one.
    const [a] = w.targets;
    w.zonePace = 0;
    if (a.alive) {
      a.lastHitBy = PLAYER;
      a.lastHitTime = w.time;
      drop(w, a.body!.origin);
      run(w, cmd, 1 / TICK_RATE);
    }
    expect(p.lives).toBe(1);
  });

  it('takes the ground with it', () => {
    const cells = 200;
    const n = cells + 1;
    const heights = new Float32Array(n * n).fill(10);
    const t = new Heightfield(cells, 4, heights);
    expect(t.height(300, 0)).toBeCloseTo(10, 5);
    expect(t.sunk(300, 0)).toBe(0);
    t.collapseRadius = 200;
    // Untouched inside...
    expect(t.height(120, 50)).toBeCloseTo(10, 5);
    expect(t.height(199, 0)).toBeCloseTo(10, 5);
    // ...gone outside, by the full depth a little way past the edge...
    expect(t.height(200 + t.collapseWidth + 1, 0)).toBeCloseTo(10 - t.collapseDepth, 4);
    expect(t.height(0, -390)).toBeCloseTo(10 - t.collapseDepth, 4);
    // ...and sloping down in between, with a normal to match.
    const s = { y: 0, nx: 0, ny: 1, nz: 0 };
    for (const [x, z] of [
      [230, 0],
      [0, 260],
      [-170, 170],
      [150, -200],
    ]) {
      const h = t.height(x, z);
      expect(h).toBeLessThan(10);
      expect(h).toBeGreaterThan(10 - t.collapseDepth);
      t.sample(x, z, s);
      expect(s.y).toBeCloseTo(h, 6);
      const e = 0.01;
      const hx = (t.height(x + e, z) - t.height(x - e, z)) / (2 * e);
      const hz = (t.height(x, z + e) - t.height(x, z - e)) / (2 * e);
      const l = Math.hypot(hx, 1, hz);
      expect(s.nx).toBeCloseTo(-hx / l, 4);
      expect(s.ny).toBeCloseTo(1 / l, 4);
      expect(s.nz).toBeCloseTo(-hz / l, 4);
      // The cliff faces outwards.
      expect(s.nx * x + s.nz * z).toBeGreaterThan(0);
    }
    // What was built is still on record.
    expect(t.built(300, 0)).toBeCloseTo(10, 5);
    // Shots and sight lines go by the ground as it now is.
    expect(t.rayBlocked(250, 5, 0, 390, 5, 0)).toBe(false);
    t.collapseRadius = Infinity;
    expect(t.rayBlocked(250, 5, 0, 390, 5, 0)).toBe(true);
  });

  it('is this match\'s own: another world on the same map keeps its ground', () => {
    const map = buildDuneSea('royale');
    const a = new World(map, 1);
    const b = new World(buildDuneSea('deathmatch', map.terrain), 1);
    a.zonePace = 50;
    run(a, emptyCmd(), 3);
    expect(a.zone.radius).toBeLessThan(900);
    expect(a.terrain.sunk(1000, 0)).toBeGreaterThan(0);
    expect(b.terrain.sunk(1000, 0)).toBe(0);
    expect(map.terrain.sunk(1000, 0)).toBe(0);
    expect(a.terrain.heights).toBe(b.terrain.heights);
  });
});

describe('battle royale', () => {
  it('starts everyone on the rim, evenly spaced, facing in, with one life to spare', () => {
    const map = buildDuneSea('royale');
    const w = new World(map, 7);
    expect(w.mode).toBe('royale');
    expect(w.targets.length).toBe(ROYALE_BOTS);
    // Nothing but players: no drifters, no sentries.
    expect(w.targets.every((t) => t.kind === 'skier')).toBe(true);
    expect(w.players).toBe(ROYALE_BOTS + 1);
    expect(w.standing).toBe(ROYALE_BOTS + 1);

    const ring = map.royale!.ring;
    const p = w.player;
    const all = [p.origin, ...w.targets.map((t) => t.body!.origin)];
    const angles = all.map((o) => Math.atan2(o.z, o.x));
    for (const o of all) {
      expect(Math.hypot(o.x, o.z)).toBeCloseTo(ring, 6);
      // Up on the wall of the bowl, far above its floor.
      expect(o.y).toBeGreaterThan(w.terrain.height(0, 0) + 100);
      expect(o.y).toBeCloseTo(w.terrain.height(o.x, o.z), 6);
    }
    const step = (Math.PI * 2) / all.length;
    for (let i = 1; i < angles.length; i++) {
      let d = angles[i] - angles[i - 1];
      d -= Math.floor(d / (Math.PI * 2)) * Math.PI * 2;
      expect(d).toBeCloseTo(step, 6);
    }
    // Looking at the middle of the map.
    expect(-Math.sin(p.yaw)).toBeCloseTo(-p.origin.x / ring, 6);
    expect(-Math.cos(p.yaw)).toBeCloseTo(-p.origin.z / ring, 6);
    expect(p.lives).toBe(ROYALE_START_LIVES);
    expect(ROYALE_START_LIVES).toBe(1);
    for (const t of w.targets) {
      expect(t.lives).toBe(1);
      expect(t.health).toBe(PLAYER_MAX_HEALTH);
    }
    // A different match, a different place on the rim.
    const other = new World(map, 8);
    expect(Math.hypot(other.player.origin.x - p.origin.x, other.player.origin.z - p.origin.z)).toBeGreaterThan(1);
  });

  it('can be played with more or fewer bots', () => {
    const map = buildDuneSea('royale');
    for (const n of [1, 4, 15]) expect(new World(buildDuneSea('royale', map.terrain, n)).players).toBe(n + 1);
  });

  it('leaves the deathmatch as it was: targets of every kind, and no lives', () => {
    const w = new World(buildDuneSea());
    expect(w.mode).toBe('deathmatch');
    const kinds = new Set(w.targets.map((t) => t.kind));
    expect(kinds.has('floater') && kinds.has('sentry') && kinds.has('skier')).toBe(true);
    expect(w.player.lives).toBe(0);
    // Nothing ever falls away.
    run(w, emptyCmd(), 30);
    expect(w.terrain.collapseRadius).toBe(Infinity);
    expect(w.over).toBe(false);
  });

  it('costs a life to go over the edge, and puts you back on solid ground', () => {
    const w = new World(testMap([bot(), bot(), bot()], 600, 200), 3);
    w.botsShoot = false;
    w.zonePace = 200;
    const cmd = emptyCmd();
    // Let the edge come in to where it matters on a map this small.
    while (w.zone.radius > 320) run(w, cmd, 1 / TICK_RATE);
    w.zonePace = 0;
    const p = w.player;
    expect(p.lives).toBe(1);

    drop(w, p.origin);
    let events = run(w, cmd, 1 / TICK_RATE);
    const death = events.find((e) => e.type === 'playerDeath');
    expect(death).toMatchObject({ fell: true, eliminated: false, attacker: NOBODY });
    expect(p.lives).toBe(0);
    expect(p.alive).toBe(true);
    // Down, for five seconds: nothing moves you, you fire nothing, and nobody can hurt you.
    expect(p.down).toBe(true);
    expect(RESPAWN_DELAY).toBe(5);
    const lying = { ...p.origin };
    cmd.forward = 1;
    cmd.attack = true;
    events = run(w, cmd, RESPAWN_DELAY - 0.2);
    expect(p.down).toBe(true);
    expect(p.origin).toEqual(lying);
    expect(events.some((e) => e.type === 'fire' || e.type === 'respawn' || e.type === 'playerDeath')).toBe(false);
    cmd.forward = 0;
    cmd.attack = false;
    // Then back, whole, on ground that is still there.
    events = run(w, cmd, 0.4);
    expect(p.down).toBe(false);
    expect(p.health).toBeGreaterThan(PLAYER_MAX_HEALTH - 1);
    expect(Math.hypot(p.origin.x, p.origin.z)).toBeLessThan(w.zone.radius);
    // ...near the edge, facing in, so that the drop is at your back and nobody else can be.
    expect(Math.hypot(p.origin.x, p.origin.z)).toBeGreaterThan(w.zone.radius - 80);
    const back = events.find((e) => e.type === 'respawn');
    const yaw = back && back.type === 'respawn' ? back.yaw : 0;
    expect(-Math.sin(yaw) * p.origin.x - Math.cos(yaw) * p.origin.z).toBeLessThan(-200);
    expect(w.terrain.sunk(p.origin.x, p.origin.z)).toBe(0);
    expect(events.some((e) => e.type === 'respawn')).toBe(true);
    expect(w.over).toBe(false);

    // The second time there is no life left to spend.
    drop(w, p.origin);
    events = run(w, cmd, 1 / TICK_RATE);
    expect(events.find((e) => e.type === 'playerDeath')).toMatchObject({ fell: true, eliminated: true });
    expect(p.alive).toBe(false);
    expect(w.place).toBe(4);
    expect(events.find((e) => e.type === 'royaleOver')).toMatchObject({ won: false, place: 4, of: 4 });
    expect(w.standing).toBe(3);
    // Out of it: nothing moves you, and nothing you do fires.
    const at = { ...p.origin };
    cmd.forward = 1;
    cmd.attack = true;
    events = run(w, cmd, 1);
    expect(p.origin).toEqual(at);
    expect(events.some((e) => e.type === 'fire' && e.owner === PLAYER)).toBe(false);
  });

  it('is not somewhere you fall from just by standing near it', () => {
    const w = new World(testMap([bot()], 600, 200), 3);
    w.botsShoot = false;
    w.zonePace = 200;
    const cmd = emptyCmd();
    while (w.zone.radius > 320) run(w, cmd, 1 / TICK_RATE);
    w.zonePace = 0;
    const p = w.player;
    // A stride inside the edge: solid.
    p.origin.x = w.zone.radius - 2;
    p.origin.z = 0;
    p.origin.y = 0;
    run(w, cmd, 5);
    expect(p.lives).toBe(1);
    expect(p.origin.y).toBeCloseTo(0, 3);
    // Flying out over the hole is allowed, for as long as you can stay up.
    p.origin.x = w.zone.radius + 150;
    p.origin.y = 30;
    p.velocity.y = 0;
    run(w, cmd, 0.5);
    expect(p.lives).toBe(1);
    // But what goes down far enough does not come back.
    run(w, cmd, 6);
    expect(p.lives).toBe(0);
  });

  it('gives a life for a kill, up to three in the bank', () => {
    const w = new World(testMap([bot(), bot(), bot()], 400, 60), 5);
    w.botsShoot = false;
    w.zonePace = 0;
    const p = w.player;
    const lives: number[] = [];
    for (let i = 0; i < 12 && lives.length < 5; i++) {
      const t = w.targets.find((q) => q.alive);
      if (!t) {
        run(w, emptyCmd(), 0.5);
        continue;
      }
      for (const e of shootDown(w, t)) if (e.type === 'kill' && e.killer === PLAYER) lives.push(p.lives);
    }
    expect(lives).toEqual([2, 3, 3, 3, 3]);
    expect(ROYALE_MAX_LIVES).toBe(3);
    expect(w.stats[W_ORB].kills).toBe(5);
  });

  it('brings a bot back once, then counts it out', () => {
    const w = new World(testMap([bot(), bot()], 400, 60), 5);
    w.botsShoot = false;
    w.zonePace = 0;
    const t = w.targets[0];
    let events = shootDown(w, t);
    expect(events.find((e) => e.type === 'kill')).toMatchObject({ killer: PLAYER, victim: t.id, eliminated: false, fell: false });
    expect(t.out).toBe(false);
    expect(w.standing).toBe(3);
    events.push(...run(w, emptyCmd(), RESPAWN_DELAY + 0.5));
    expect(events.some((e) => e.type === 'targetSpawn' && e.targetId === t.id)).toBe(true);
    expect(t.alive).toBe(true);
    expect(t.lives).toBe(0);
    // It comes back whole, somewhere the ground is going to last.
    expect(t.health).toBeGreaterThan(PLAYER_MAX_HEALTH - 5);

    events = shootDown(w, t);
    expect(events.find((e) => e.type === 'kill')).toMatchObject({ killer: PLAYER, victim: t.id, eliminated: true });
    expect(t.out).toBe(true);
    expect(w.standing).toBe(2);
    run(w, emptyCmd(), 5);
    expect(t.alive).toBe(false);
  });

  it('credits whoever knocked someone over the edge', () => {
    const w = new World(testMap([bot(), bot()], 600, 200), 3);
    w.botsShoot = false;
    w.zonePace = 200;
    const cmd = emptyCmd();
    while (w.zone.radius > 320) run(w, cmd, 1 / TICK_RATE);
    w.zonePace = 0;
    const [a, b] = w.targets;
    // The player hurt one of them a moment ago; nobody touched the other.
    a.lastHitBy = PLAYER;
    a.lastHitTime = w.time;
    drop(w, a.body!.origin);
    drop(w, b.body!.origin);
    const kills = run(w, cmd, 1 / TICK_RATE).filter((e) => e.type === 'kill');
    expect(kills).toEqual([
      { type: 'kill', killer: PLAYER, victim: a.id, fell: true, eliminated: false },
      { type: 'kill', killer: NOBODY, victim: b.id, fell: true, eliminated: false },
    ]);
    expect(w.player.lives).toBe(2);
  });

  it('is won by the last one standing, and then nothing more falls', () => {
    const w = new World(testMap([bot()], 400, 60), 5);
    w.botsShoot = false;
    const t = w.targets[0];
    t.lives = 0;
    const events = shootDown(w, t);
    const cmd = emptyCmd();
    expect(events.find((e) => e.type === 'royaleOver')).toEqual({ type: 'royaleOver', won: true, place: 1, of: 2 });
    expect(w.over).toBe(true);
    expect(w.place).toBe(1);
    const radius = w.zone.radius;
    w.zonePace = 100;
    const later = run(w, cmd, 20);
    expect(w.zone.radius).toBe(radius);
    expect(later.some((e) => e.type === 'royaleOver' || e.type === 'playerDeath')).toBe(false);
    expect(w.player.alive).toBe(true);
  });

  it('has the bots fight each other as well as you', () => {
    const w = new World(testMap([bot(), bot(), bot(), bot(), bot()], 400, 90), 11);
    w.zonePace = 0;
    const events = run(w, emptyCmd(), 40);
    const botOnBot = hits(events).filter((e) => e.attacker !== PLAYER);
    expect(botOnBot.length).toBeGreaterThan(0);
    for (const e of botOnBot) expect(e.attacker).not.toBe(e.targetId);
    // Nobody is credited to the player for it.
    expect(w.stats.reduce((sum, s) => sum + s.damage + s.kills + s.hits, 0)).toBe(0);
  });

  it('plays out to a finish on the real map, the same way every time', () => {
    const play = (): { log: string; w: World } => {
      const w = new World(buildDuneSea('royale', shared), 21);
      w.zonePace = 3;
      const log: string[] = [];
      const cmd = emptyCmd();
      const total = ZONE_TOTAL / w.zonePace;
      for (let i = 0; i < (total + 30) * TICK_RATE && !w.over; i++) {
        w.step(cmd);
        for (const e of w.events) {
          if (e.type === 'kill') log.push(`${w.tick}:${e.killer}>${e.victim}${e.fell ? 'f' : ''}${e.eliminated ? 'x' : ''}`);
          else if (e.type === 'royaleOver') log.push(`${w.tick}:over ${e.place}/${e.of}`);
        }
        w.events.length = 0;
      }
      return { log: log.join(' '), w };
    };
    const shared = buildDuneSea('royale').terrain;
    const a = play();
    expect(a.w.over).toBe(true);
    expect(a.w.standing).toBeLessThanOrEqual(1);
    // You did nothing but stand on the rim: that does not win it.
    expect(a.w.player.alive).toBe(false);
    expect(a.w.place).toBeGreaterThan(1);
    expect(a.log).toContain('over');
    // Everyone who went out went out once.
    const out = a.log.split(' ').filter((s) => s.endsWith('x'));
    expect(new Set(out.map((s) => s.split('>')[1])).size).toBe(out.length);
    expect(play().log).toBe(a.log);
  }, 60000);
});

describe('drops from the sky', () => {
  /** Run until the first batch has fallen out of the sky, and return the events. */
  const untilDrop = (w: World): GameEvent[] => {
    const events: GameEvent[] = [];
    while (!events.some((e) => e.type === 'drop') && w.time < 200) events.push(...run(w, emptyCmd(), 0.5));
    return events;
  };

  it('come every minute and a half to two minutes, fewer than there are players', () => {
    const w = new World(testMap([bot(100, 0), bot(-100, 0), bot(0, 100), bot(0, -100), bot(150, 150), bot(-150, 150), bot(150, -150)]));
    w.botsShoot = false;
    expect(w.pickups.filter((p) => p.active).length).toBe(0);
    const first = untilDrop(w);
    expect(w.time).toBeGreaterThanOrEqual(90);
    expect(w.time).toBeLessThanOrEqual(120.5);
    const drop = first.find((e) => e.type === 'drop')!;
    const count = drop.type === 'drop' ? drop.health + drop.damage : 0;
    // Eight players: two of them.
    expect(count).toBe(Math.floor(8 / PLAYERS_PER_DROP));
    expect(count).toBeLessThan(w.players);
    const then = w.time;
    const next = w.nextDropAt - then;
    expect(next).toBeGreaterThan(89);
    expect(next).toBeLessThan(121);
  });

  it('fall to just above the sand and wait there', () => {
    const w = new World(testMap([]));
    untilDrop(w);
    const pk = w.pickups.find((p) => p.active)!;
    expect(pk.falling).toBe(true);
    expect(pk.pos.y).toBeGreaterThan(200);
    const from = pk.pos.y;
    run(w, emptyCmd(), 2);
    expect(pk.pos.y).toBeLessThan(from - 30);
    run(w, emptyCmd(), 15);
    expect(pk.falling).toBe(false);
    expect(pk.pos.y).toBeGreaterThan(0.5);
    expect(pk.pos.y).toBeLessThan(5);
    expect(pk.active).toBe(true);
  });

  it('give whoever reaches one a hundred more health, or double damage for fifteen seconds', () => {
    const w = new World(testMap([sentry(-30, 2, 100000)]));
    untilDrop(w);
    run(w, emptyCmd(), 15);
    const p = w.player;
    const pk = w.pickups.find((q) => q.active)!;
    const stand = (): void => {
      p.origin.x = pk.pos.x;
      p.origin.z = pk.pos.z;
      p.origin.y = 0;
    };

    pk.kind = 'health';
    p.health = 120;
    stand();
    let events = run(w, emptyCmd(), 1 / TICK_RATE);
    expect(events.find((e) => e.type === 'pickup')).toMatchObject({ kind: 'health', who: PLAYER });
    expect(pk.active).toBe(false);
    expect(p.maxHealth).toBe(PLAYER_MAX_HEALTH + PICKUP_HEALTH);
    expect(p.health).toBeCloseTo(120 + PICKUP_HEALTH, 0);

    // Double damage: twice what a hit did before, for fifteen seconds and no longer.
    p.origin.x = 0;
    p.origin.z = 0;
    const before = hits(shoot(w, W_ORB, 1))[0].damage;
    pk.active = true;
    pk.kind = 'damage';
    stand();
    events = run(w, emptyCmd(), 1 / TICK_RATE);
    expect(events.find((e) => e.type === 'pickup')).toMatchObject({ kind: 'damage', who: PLAYER });
    expect(p.damageUntil).toBeCloseTo(w.time + PICKUP_DAMAGE_TIME, 1);
    p.origin.x = 0;
    p.origin.z = 0;
    expect(hits(shoot(w, W_ORB, 1))[0].damage).toBe(before * 2);
    run(w, emptyCmd(), PICKUP_DAMAGE_TIME);
    expect(hits(shoot(w, W_ORB, 1))[0].damage).toBe(before);
  });

  it('are worth a detour to a bot, and work for it the same way', () => {
    const w = new World(testMap([bot(60, 60)]));
    w.botsShoot = false;
    const events = untilDrop(w);
    const t = w.targets[0];
    events.push(...run(w, emptyCmd(), 60));
    const got = events.filter((e) => e.type === 'pickup' && e.who === t.id);
    expect(got.length).toBe(1);
    const e = got[0];
    if (e.type === 'pickup' && e.kind === 'health') expect(t.maxHealth).toBeGreaterThanOrEqual(PLAYER_MAX_HEALTH + PICKUP_HEALTH - 1);
    else expect(t.damageUntil).toBeGreaterThan(0);
  });
});

describe('a kill', () => {
  it('gives the killer seventy-five health back, and never more than their maximum', () => {
    const w = new World(testMap([bot(), bot(), bot()], 400, 60), 5);
    w.botsShoot = false;
    w.zonePace = 0;
    w.healthRegen = 0;
    w.healthGain = 0;
    const p = w.player;
    expect(KILL_HEAL).toBe(75);
    p.health = 60;
    shootDown(w, w.targets[0]);
    expect(p.health).toBe(60 + KILL_HEAL);
    p.health = 180;
    shootDown(w, w.targets[1]);
    expect(p.health).toBe(p.maxHealth);
  });
});

describe('teams', () => {
  /** Three teams of three on a small flat map: you and targets 0 and 1; targets 2 to 4; targets 5 to 7. */
  const match = (): World => {
    const w = new World(testMap([bot(), bot(), bot(), bot(), bot(), bot(), bot(), bot()], 600, 150, TEAM_SIZE), 9);
    w.botsShoot = false;
    w.zonePace = 0;
    w.healthRegen = 0;
    w.healthGain = 0;
    return w;
  };
  /** Fire the repeater at a target until told to stop. */
  const fireAt = (w: World, t: Target, seconds: number, until: () => boolean = () => false): GameEvent[] => {
    const cmd = emptyCmd();
    const all: GameEvent[] = [];
    cmd.pulse = true;
    for (let i = 0; i < seconds * 2 && !until(); i++) all.push(...run(w, cmd, 0.5, () => t.alive && aim(w, cmd, t)));
    return all;
  };

  it('are threes, starting together, each player with their own health, and three spare lives between them', () => {
    const w = match();
    expect(w.mode).toBe('teams');
    expect(TEAM_SIZE).toBe(3);
    expect(w.teams.length).toBe(3);
    expect(w.players).toBe(3);
    expect(w.standing).toBe(3);
    expect(w.teams[0].members).toEqual([PLAYER, 0, 1]);
    expect(w.teams[1].members).toEqual([2, 3, 4]);
    expect(w.player.health).toBe(PLAYER_MAX_HEALTH);
    expect(TEAM_START_LIVES).toBe(3);
    expect(TEAM_MAX_LIVES).toBe(5);
    for (const team of w.teams) expect(team.lives).toBe(3);
    expect(w.player.lives).toBe(3);
    for (const t of w.targets) {
      expect(t.health).toBe(PLAYER_MAX_HEALTH);
      expect(t.lives).toBe(3);
    }
    // Team mates start side by side; other teams are a long way round the rim.
    const d = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);
    expect(d(w.player.origin, w.targets[0].pos)).toBeLessThan(50);
    expect(d(w.targets[2].pos, w.targets[4].pos)).toBeLessThan(50);
    expect(d(w.player.origin, w.targets[3].pos)).toBeGreaterThan(150);
    // The real map makes whole teams of it, too.
    const real = new World(buildDuneSea('teams'), 1);
    expect(real.mode).toBe('teams');
    expect((real.targets.length + 1) % TEAM_SIZE).toBe(0);
    expect(real.teams.every((team) => team.members.length === TEAM_SIZE)).toBe(true);
  });

  it('hurt only the one who is hit', () => {
    const w = match();
    const events = fireAt(w, w.targets[2], 30, () => w.targets[2].health < 170);
    // Each has lost exactly what landed on them (a blast can catch the one beside its mark), and no more.
    const dealt = (id: number): number => hits(events).reduce((sum, e) => sum + (e.targetId === id ? e.damage : 0), 0);
    expect(dealt(2)).toBeGreaterThan(0);
    for (const id of [2, 3, 4]) expect(w.targets[id].health).toBe(PLAYER_MAX_HEALTH - dealt(id));
    expect(dealt(2)).toBeGreaterThan(dealt(3) + dealt(4));
  });

  it('cannot hurt their own', () => {
    const w = match();
    const events = fireAt(w, w.targets[0], 2);
    expect(hits(events).length).toBe(0);
    expect(w.targets[0].health).toBe(PLAYER_MAX_HEALTH);
    // A blast among your team mates hurts none of them.
    w.weapons[W_ROCKET].drop = 0;
    const cmd = emptyCmd();
    aim(w, cmd, w.targets[1]);
    cmd.attack = true;
    expect(hits(run(w, cmd, 2)).length).toBe(0);
  });

  it('keep their lives in one pool: a kill by any of them adds one, a death of any of them spends one', () => {
    const w = match();
    const mine = w.teams[0];
    const theirs = w.teams[1];
    shootDown(w, w.targets[2]);
    // One to you for the kill; one from them for the death. Each comes back while the pool lasts.
    expect(mine.lives).toBe(4);
    expect(w.player.lives).toBe(4);
    expect(w.targets[0].lives).toBe(4);
    expect(theirs.lives).toBe(2);
    expect(w.targets[2].out).toBe(false);
    shootDown(w, w.targets[3]);
    expect(mine.lives).toBe(5);
    shootDown(w, w.targets[4]);
    // Never more than five.
    expect(mine.lives).toBe(5);
    expect(theirs.lives).toBe(0);
    // With the pool empty, the next of them to go down is out.
    run(w, emptyCmd(), RESPAWN_DELAY + 0.5);
    shootDown(w, w.targets[2]);
    expect(w.targets[2].out).toBe(true);
    expect(theirs.out).toBe(false);
  });

  it('win a bonus life for knocking out the last of a team, on top of the one for the kill', () => {
    const w = match();
    const mine = w.teams[0];
    const theirs = w.teams[1];
    theirs.lives = 0;
    mine.lives = 0;
    const events: GameEvent[] = [];
    events.push(...shootDown(w, w.targets[2]));
    expect(mine.lives).toBe(1);
    events.push(...shootDown(w, w.targets[3]));
    expect(mine.lives).toBe(2);
    expect(theirs.out).toBe(false);
    events.push(...shootDown(w, w.targets[4]));
    // The kill, and the bonus.
    expect(mine.lives).toBe(4);
    expect(theirs.out).toBe(true);
    expect(w.standing).toBe(2);
    expect(events.filter((e) => e.type === 'teamDown')).toEqual([{ type: 'teamDown', team: 1, by: 0, fell: false, eliminated: true }]);
    expect(w.over).toBe(false);
  });

  it('are won by the last team standing', () => {
    const w = match();
    for (const k of [1, 2]) {
      w.teams[k].lives = 0;
      for (const id of w.teams[k].members) shootDown(w, w.targets[id]);
    }
    expect(w.standing).toBe(1);
    expect(w.over).toBe(true);
    expect(w.place).toBe(1);
  });

  it('fight on without you when you are out, and can still win', () => {
    const w = match();
    w.zonePace = 200;
    while (w.zone.radius > 320) run(w, emptyCmd(), 1 / TICK_RATE);
    w.zonePace = 0;
    const p = w.player;
    w.teams[0].lives = 0;
    drop(w, p.origin);
    let events = run(w, emptyCmd(), 1 / TICK_RATE);
    expect(p.alive).toBe(false);
    expect(events.find((e) => e.type === 'playerDeath')).toMatchObject({ eliminated: true });
    // Out yourself, but the team is not: nothing is decided yet.
    expect(w.teams[0].out).toBe(false);
    expect(events.some((e) => e.type === 'royaleOver')).toBe(false);
    expect(w.place).toBe(0);
    // The other teams go; yours is the last one left.
    events = [];
    for (const k of [1, 2]) {
      w.teams[k].lives = 0;
      for (const id of w.teams[k].members) {
        const t = w.targets[id];
        drop(w, t.body!.origin);
        events.push(...run(w, emptyCmd(), 1 / TICK_RATE));
      }
    }
    expect(events.find((e) => e.type === 'royaleOver')).toMatchObject({ won: true, place: 1 });
    expect(w.over).toBe(true);
  });

  it('are lost when your team mates follow you out', () => {
    const w = match();
    w.zonePace = 200;
    while (w.zone.radius > 320) run(w, emptyCmd(), 1 / TICK_RATE);
    w.zonePace = 0;
    const events: GameEvent[] = [];
    w.teams[0].lives = 0;
    drop(w, w.player.origin);
    events.push(...run(w, emptyCmd(), 1 / TICK_RATE));
    for (const id of [0, 1]) {
      drop(w, w.targets[id].body!.origin);
      events.push(...run(w, emptyCmd(), 1 / TICK_RATE));
    }
    expect(w.teams[0].out).toBe(true);
    expect(events.filter((e) => e.type === 'royaleOver')).toEqual([{ type: 'royaleOver', won: false, place: 3, of: 3 }]);
  });
});
