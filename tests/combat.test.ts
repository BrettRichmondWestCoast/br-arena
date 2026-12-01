import { describe, expect, it } from 'vitest';
import { GLIDE_HOVER, PLAYER_MAX_HEALTH, PULSE_COOL_TIME, PULSE_HEAT_TIME, TICK_RATE } from '../src/sim/constants';
import type { MapData } from '../src/sim/mapdef';
import type { TargetDef } from '../src/sim/targets';
import { Heightfield } from '../src/sim/terrain';
import { type UserCmd, W_ORB, W_ROCKET, emptyCmd } from '../src/sim/types';
import { vec3 } from '../src/sim/vec';
import { WEAPONS } from '../src/sim/weapons';
import { World } from '../src/sim/world';

/** A small test world: flat unless told otherwise, with whatever targets are asked for. */
function testMap(targets: TargetDef[] = [], fn: (x: number, z: number) => number = () => 0, cellSize = 2): MapData {
  const cells = 200;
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
    spawns: [{ pos: vec3(0, 0, 0), yaw: 0 }],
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

function run(world: World, cmd: UserCmd, ticks: number, each?: (i: number) => void): void {
  for (let i = 0; i < ticks; i++) {
    each?.(i);
    world.step(cmd);
  }
}

describe('weapons', () => {
  it('fires each weapon at its configured rate', () => {
    for (const def of WEAPONS) {
      const w = new World(testMap());
      w.pulseHeatTime = Infinity; // (never mind the heat: this is about something else)
      const cmd = emptyCmd();
      cmd.pitch = 0.5; // into the sky
      if (def.id === W_ROCKET) cmd.attack = true;
      else cmd.pulse = true;
      const seconds = 6;
      run(w, cmd, TICK_RATE * seconds);
      const shots = w.stats[def.id].shots;
      const expected = seconds / def.refire;
      expect(shots, def.name).toBeGreaterThanOrEqual(Math.floor(expected));
      expect(shots, def.name).toBeLessThanOrEqual(Math.ceil(expected) + 1);
    }
  });

  it('has both weapons to hand at once, each on its own button and its own cooldown', () => {
    const w = new World(testMap());
    w.pulseHeatTime = Infinity; // (never mind the heat: this is about something else)
    const cmd = emptyCmd();
    cmd.pitch = 0.5;
    // Neither button, nothing fired.
    run(w, cmd, TICK_RATE);
    expect(w.stats[W_ROCKET].shots + w.stats[W_ORB].shots).toBe(0);
    // The right button alone is the repeater alone.
    cmd.pulse = true;
    run(w, cmd, TICK_RATE);
    expect(w.stats[W_ROCKET].shots).toBe(0);
    expect(w.stats[W_ORB].shots).toBeGreaterThanOrEqual(10);
    // Both held: the blast fires at its own rate without holding the repeater up.
    w.resetStats();
    cmd.attack = true;
    run(w, cmd, TICK_RATE * 3);
    expect(w.stats[W_ROCKET].shots).toBeGreaterThanOrEqual(3);
    expect(w.stats[W_ROCKET].shots).toBeLessThanOrEqual(4);
    expect(w.stats[W_ORB].shots).toBeGreaterThanOrEqual(29);
  });

  it('overheats the repeater after three seconds of fire, and makes it cool right down before it fires again', () => {
    const w = new World(testMap());
    const p = w.player;
    const cmd = emptyCmd();
    cmd.pitch = 0.5;
    cmd.pulse = true;
    expect(PULSE_HEAT_TIME).toBe(3);
    expect(PULSE_COOL_TIME).toBeGreaterThanOrEqual(3);
    expect(PULSE_COOL_TIME).toBeLessThanOrEqual(5);
    run(w, cmd, TICK_RATE * 2.5);
    expect(p.overheated).toBe(false);
    expect(p.heat).toBeGreaterThan(0.75);
    run(w, cmd, TICK_RATE);
    expect(p.overheated).toBe(true);
    const fired = w.stats[W_ORB].shots;
    expect(Math.abs(fired - PULSE_HEAT_TIME / WEAPONS[W_ORB].refire)).toBeLessThanOrEqual(1);
    // Still holding the button: nothing, until it is stone cold.
    run(w, cmd, Math.round(TICK_RATE * (PULSE_COOL_TIME - 1)));
    expect(w.stats[W_ORB].shots).toBe(fired);
    expect(p.overheated).toBe(true);
    run(w, cmd, TICK_RATE * 1.5);
    expect(w.stats[W_ORB].shots).toBeGreaterThan(fired);

    // Short bursts with rests between them never get there, and the blast is none of its business.
    const w2 = new World(testMap());
    const c2 = emptyCmd();
    c2.pitch = 0.5;
    c2.attack = true;
    for (let i = 0; i < 12; i++) {
      c2.pulse = true;
      run(w2, c2, TICK_RATE);
      c2.pulse = false;
      run(w2, c2, TICK_RATE * 2);
      expect(w2.player.overheated).toBe(false);
    }
    expect(w2.stats[W_ROCKET].shots).toBeGreaterThanOrEqual(35);
  });

  it('lobs both weapons in an arc, the repeater the steeper', () => {
    const w = new World(testMap());
    const cmd = emptyCmd();
    cmd.pitch = 0.3;
    cmd.attack = true;
    cmd.pulse = true;
    run(w, cmd, 1);
    cmd.attack = false;
    cmd.pulse = false;
    run(w, cmd, TICK_RATE / 2);
    const blast = w.projectiles.find((p) => p.active && p.weapon === W_ROCKET)!;
    const pulse = w.projectiles.find((p) => p.active && p.weapon === W_ORB)!;
    const drop = WEAPONS[W_ROCKET].drop;
    expect(drop).toBeGreaterThan(0);
    // After a time t the orb is half of drop x t squared below the line it was fired along.
    const below = (blast.pos.z - blast.from.z) * -Math.tan(0.3) + blast.from.y - blast.pos.y;
    expect(below).toBeCloseTo(0.5 * drop * blast.age * blast.age, 0);
    const fall = WEAPONS[W_ORB].drop;
    expect(fall).toBeGreaterThan(drop);
    expect((pulse.pos.z - pulse.from.z) * -Math.tan(0.3) + pulse.from.y - pulse.pos.y).toBeCloseTo(0.5 * fall * pulse.age * pulse.age, 0);
    // At its own good range the repeater is still more or less on line; by twice that it is well under it.
    const under = (metres: number): number => 0.5 * fall * (metres / WEAPONS[W_ORB].speed) ** 2;
    expect(under(WEAPONS[W_ORB].range)).toBeLessThan(2.5);
    expect(under(WEAPONS[W_ORB].range * 2.5)).toBeGreaterThan(8);
    // Fired level over flat ground it comes down long before it would have run out of time.
    const flat = new World(testMap());
    const level = emptyCmd();
    level.attack = true;
    run(flat, level, 1);
    level.attack = false;
    let landed = -1;
    run(flat, level, TICK_RATE * 2, () => {
      const hit = flat.events.find((e) => e.type === 'impact');
      if (hit && hit.type === 'impact' && landed < 0) landed = -hit.pos.z;
    });
    expect(landed).toBeGreaterThan(40);
    expect(landed).toBeLessThan(WEAPONS[W_ROCKET].speed * Math.sqrt((2 * GLIDE_HOVER) / drop) * 1.1);
  });

  it('keeps its own copy of the weapon numbers', () => {
    const w = new World(testMap());
    w.weapons[W_ROCKET].refire = 0.25;
    const cmd = emptyCmd();
    cmd.pitch = 0.5;
    cmd.attack = true;
    run(w, cmd, TICK_RATE * 2);
    expect(w.stats[W_ROCKET].shots).toBeGreaterThanOrEqual(8);
    expect(WEAPONS[W_ROCKET].refire).not.toBe(0.25);
  });

  it('kills a target with a direct hit, counts the accuracy, and the target comes back', () => {
    const w = new World(testMap([{ kind: 'sentry', radius: 0.5, health: WEAPONS[W_ORB].damage, pos: vec3(0, GLIDE_HOVER, -12), bob: 0 }]));
    const cmd = emptyCmd();
    cmd.pulse = true;
    run(w, cmd, 1);
    cmd.pulse = false;
    run(w, cmd, TICK_RATE);
    expect(w.stats[W_ORB].shots).toBe(1);
    expect(w.stats[W_ORB].hits).toBe(1);
    expect(w.stats[W_ORB].kills).toBe(1);
    expect(w.targets[0].alive).toBe(false);
    const hit = w.events.find((e) => e.type === 'hit');
    expect(hit && hit.type === 'hit' && hit.killed).toBe(true);
    run(w, cmd, TICK_RATE * 3);
    expect(w.targets[0].alive).toBe(true);
    expect(w.targets[0].health).toBe(WEAPONS[W_ORB].damage);
  });

  it('splashes targets near a blast, less with distance, and not through a ridge', () => {
    // A knife-edge ridge running away from the player, just right of the line of fire.
    const ridge = (x: number): number => 5 * Math.exp(-(((x - 2.5) / 0.7) ** 2));
    const map = testMap(
      [
        { kind: 'sentry', radius: 0.5, health: 500, pos: vec3(-1.6, 1, -30), bob: 0 },
        { kind: 'sentry', radius: 0.5, health: 500, pos: vec3(-4.2, 1, -30), bob: 0 },
        // The same distance as the second, but behind the ridge.
        { kind: 'sentry', radius: 0.5, health: 500, pos: vec3(5, 1, -30), bob: 0 },
      ],
      ridge,
      0.5,
    );
    const w = new World(map);
    const cmd = emptyCmd();
    // Aim at the ground 30 m ahead.
    cmd.pitch = Math.atan2(-GLIDE_HOVER, 30);
    cmd.attack = true;
    run(w, cmd, 1);
    cmd.attack = false;
    run(w, cmd, TICK_RATE * 2);
    const impact = w.events.find((e) => e.type === 'impact');
    expect(impact && impact.type === 'impact' && !impact.direct).toBe(true);
    const [near, far, hidden] = w.targets;
    expect(near.health).toBeLessThan(500);
    expect(far.health).toBeLessThan(500);
    expect(500 - near.health).toBeGreaterThan(500 - far.health);
    expect(hidden.health).toBe(500);
    expect(w.stats[W_ROCKET].hits).toBe(1);
    // The player, 30 m away, is untouched.
    expect(w.player.health).toBe(PLAYER_MAX_HEALTH);
  });

  it('pulse orbs hit a moving target when led, and miss when not', () => {
    // A target circling the player at eye height, 20 m out, at a steady 14 m/s.
    const path = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      path.push(vec3(Math.cos(a) * 20, GLIDE_HOVER, Math.sin(a) * 20));
    }
    const w = new World(testMap([{ kind: 'floater', radius: 0.65, health: 100000, speed: 14, path }]));
    w.pulseHeatTime = Infinity; // (never mind the heat: this is about something else)
    const cmd = emptyCmd();
    cmd.pulse = true;
    const speed = w.weapons[W_ORB].speed;
    const aim = (lead: boolean): void => {
      const t = w.targets[0];
      const dist = Math.hypot(t.pos.x - w.player.origin.x, t.pos.z - w.player.origin.z);
      const time = lead ? dist / speed : 0;
      const ax = t.pos.x + t.vel.x * time - w.player.origin.x;
      const az = t.pos.z + t.vel.z * time - w.player.origin.z;
      cmd.yaw = Math.atan2(-ax, -az);
      cmd.pitch = 0;
    };
    run(w, cmd, TICK_RATE * 5, () => aim(true));
    const s = w.stats[W_ORB];
    expect(s.shots).toBeGreaterThan(40);
    expect(s.hits / s.shots).toBeGreaterThan(0.9);

    w.resetStats();
    run(w, cmd, TICK_RATE * 5, () => aim(false));
    expect(s.hits / s.shots).toBeLessThan(0.2);
  });
});
