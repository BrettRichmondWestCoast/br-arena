import { describe, expect, it } from 'vitest';
import { GLIDE_HOVER, PLAYER_MAX_HEALTH, TICK_RATE } from '../src/sim/constants';
import type { MapData } from '../src/sim/mapdef';
import type { TargetDef } from '../src/sim/targets';
import { Heightfield } from '../src/sim/terrain';
import { type UserCmd, W_LASER, W_ORB, W_ROCKET, emptyCmd } from '../src/sim/types';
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
      const cmd = emptyCmd();
      cmd.weapon = def.id;
      cmd.pitch = 0.5; // into the sky
      run(w, cmd, TICK_RATE); // let the switch finish
      cmd.attack = true;
      const seconds = 6;
      run(w, cmd, TICK_RATE * seconds);
      const shots = w.stats[def.id].shots;
      const expected = seconds / def.refire;
      expect(shots, def.name).toBeGreaterThanOrEqual(Math.floor(expected));
      expect(shots, def.name).toBeLessThanOrEqual(Math.ceil(expected) + 1);
    }
  });

  it('shares the cooldown across a weapon switch', () => {
    const w = new World(testMap());
    const cmd = emptyCmd();
    cmd.pitch = 0.5;
    cmd.weapon = W_LASER;
    run(w, cmd, TICK_RATE);
    cmd.attack = true;
    run(w, cmd, 2);
    expect(w.stats[W_LASER].shots).toBe(1);
    // Switch straight to the repeater: it must wait out the lance's cooldown.
    cmd.weapon = W_ORB;
    run(w, cmd, Math.round(TICK_RATE * 1.0));
    expect(w.stats[W_ORB].shots).toBe(0);
    run(w, cmd, Math.round(TICK_RATE * 1.0));
    expect(w.stats[W_ORB].shots).toBeGreaterThan(2);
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

  it('kills a target with a direct lance hit, counts the accuracy, and the target comes back', () => {
    const w = new World(testMap([{ kind: 'sentry', radius: 0.5, health: 100, pos: vec3(0, GLIDE_HOVER, -60), bob: 0 }]));
    const cmd = emptyCmd();
    cmd.weapon = W_LASER;
    run(w, cmd, TICK_RATE);
    cmd.attack = true;
    run(w, cmd, 1);
    cmd.attack = false;
    run(w, cmd, TICK_RATE);
    expect(w.stats[W_LASER].shots).toBe(1);
    expect(w.stats[W_LASER].hits).toBe(1);
    expect(w.stats[W_LASER].kills).toBe(1);
    expect(w.targets[0].alive).toBe(false);
    const hit = w.events.find((e) => e.type === 'hit');
    expect(hit && hit.type === 'hit' && hit.killed).toBe(true);
    run(w, cmd, TICK_RATE * 3);
    expect(w.targets[0].alive).toBe(true);
    expect(w.targets[0].health).toBe(100);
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
    const cmd = emptyCmd();
    cmd.weapon = W_ORB;
    run(w, cmd, TICK_RATE);
    cmd.attack = true;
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
