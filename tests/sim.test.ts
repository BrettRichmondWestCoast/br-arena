import { describe, expect, it } from 'vitest';
import { box, ramp } from '../src/sim/brushes';
import { CollisionWorld, MASK_PLAYER, MASK_SHOT, Trace } from '../src/sim/collision';
import {
  GRAVITY,
  JUMP_VELOCITY,
  MOVE_SPEED,
  PLAYER_HALF_WIDTH,
  PLAYER_HEIGHT,
  TICK_DT,
  TICK_RATE,
  TUNING_AIR_CONTROL,
  TUNING_CLASSIC,
} from '../src/sim/constants';
import type { MapData } from '../src/sim/mapdef';
import { buildTrainingArena } from '../src/sim/maps/trainingArena';
import { type UserCmd, W_LASER, W_ORB, W_ROCKET, emptyCmd } from '../src/sim/types';
import { vec3 } from '../src/sim/vec';
import { WEAPONS } from '../src/sim/weapons';
import { World } from '../src/sim/world';

/** A big flat floor with nothing on it. */
function flatMap(extra: MapData['brushes'] = []): MapData {
  return {
    id: 'flat',
    name: 'flat',
    movement: 'arena',
    brushes: [box(-500, -1, -500, 500, 0, 500, 'floor'), ...extra],
    terrain: null,
    playRadius: 0,
    jumpPads: [],
    spawns: [{ pos: vec3(0, 0.01, 0), yaw: 0 }],
    targets: [],
    weapons: [],
    killY: -50,
    boundsMin: vec3(-600, -100, -600),
    boundsMax: vec3(600, 600, 600),
    lights: [],
    sunDir: vec3(0, 1, 0),
    sunColor: [1, 1, 1],
    skyColor: [1, 1, 1],
    ambientColor: [0, 0, 0],
    sky: 'day',
    beacons: [],
  };
}

function run(world: World, cmd: UserCmd, ticks: number, each?: (i: number) => void): void {
  for (let i = 0; i < ticks; i++) {
    each?.(i);
    world.step(cmd);
  }
}

function hspeed(world: World): number {
  return Math.hypot(world.player.velocity.x, world.player.velocity.z);
}

describe('collision', () => {
  it('stops a box sweep at a wall, an epsilon in front of it', () => {
    const col = new CollisionWorld([box(5, 0, -5, 6, 5, 5)]);
    const tr = new Trace();
    const mins = vec3(-0.5, 0, -0.5);
    const maxs = vec3(0.5, 2, 0.5);
    col.traceBox(tr, vec3(0, 0, 0), vec3(10, 0, 0), mins, maxs, MASK_PLAYER);
    expect(tr.fraction).toBeLessThan(1);
    expect(tr.endpos.x).toBeLessThan(4.5);
    expect(tr.endpos.x).toBeGreaterThan(4.49);
    expect(tr.normal.x).toBe(-1);
  });

  it('never tunnels, however fast the move', () => {
    const col = new CollisionWorld([box(5, 0, -5, 5.05, 5, 5)]);
    const tr = new Trace();
    col.traceRay(tr, vec3(0, 1, 0), vec3(100000, 1, 0), MASK_SHOT);
    expect(tr.fraction).toBeLessThan(1);
    expect(tr.endpos.x).toBeLessThan(5);
  });

  it('reports a start inside solid', () => {
    const col = new CollisionWorld([box(-1, -1, -1, 1, 1, 1)]);
    const tr = new Trace();
    col.traceRay(tr, vec3(0, 0, 0), vec3(0, 0, 0), MASK_SHOT);
    expect(tr.startSolid).toBe(true);
    expect(col.pointInSolid(0, 0, 0, MASK_SHOT)).toBe(true);
    expect(col.pointInSolid(2, 0, 0, MASK_SHOT)).toBe(false);
  });

  it('lets a box walk off the top of a ramp without snagging on its extended slope plane', () => {
    // Ramp rising towards +x, reaching y=2 at x=4, next to a platform at y=2.
    const col = new CollisionWorld([ramp(0, 0, -2, 4, 2, 2, '+x'), box(4, 0, -2, 10, 2, 2)]);
    const tr = new Trace();
    const mins = vec3(-0.5, 0, -0.5);
    const maxs = vec3(0.5, 2, 0.5);
    // Standing on the platform, moving back towards (and over) the ramp top.
    col.traceBox(tr, vec3(6, 2.01, 0), vec3(4.2, 2.01, 0), mins, maxs, MASK_PLAYER);
    expect(tr.fraction).toBe(1);
  });

  it('answers line-of-sight queries', () => {
    const col = new CollisionWorld([box(5, 0, -5, 6, 5, 5)]);
    expect(col.rayBlocked(0, 1, 0, 10, 1, 0, MASK_SHOT)).toBe(true);
    expect(col.rayBlocked(0, 1, 0, 4, 1, 0, MASK_SHOT)).toBe(false);
    expect(col.rayBlocked(0, 6, 0, 10, 6, 0, MASK_SHOT)).toBe(false);
  });
});

describe('movement', () => {
  it('settles onto the ground and stays put', () => {
    const w = new World(flatMap());
    run(w, emptyCmd(), 30);
    expect(w.player.onGround).toBe(true);
    expect(w.player.origin.y).toBeGreaterThan(0);
    expect(w.player.origin.y).toBeLessThan(0.02);
    expect(hspeed(w)).toBe(0);
  });

  it('runs at the configured speed and stops when keys are released', () => {
    const w = new World(flatMap());
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.forward = 1;
    run(w, cmd, TICK_RATE * 2);
    expect(hspeed(w)).toBeGreaterThan(MOVE_SPEED * 0.98);
    expect(hspeed(w)).toBeLessThanOrEqual(MOVE_SPEED * 1.001);
    // yaw 0 looks down -Z
    expect(w.player.origin.z).toBeLessThan(-15);
    expect(Math.abs(w.player.origin.x)).toBeLessThan(1e-6);
    run(w, emptyCmd(), TICK_RATE);
    expect(hspeed(w)).toBe(0);
  });

  it('does not run faster diagonally', () => {
    const w = new World(flatMap());
    const cmd = emptyCmd();
    cmd.forward = 1;
    cmd.right = 1;
    run(w, cmd, TICK_RATE * 2);
    expect(hspeed(w)).toBeLessThanOrEqual(MOVE_SPEED * 1.001);
    expect(w.player.origin.x).toBeGreaterThan(5);
  });

  it('jumps to the expected height', () => {
    const w = new World(flatMap());
    w.autoHop = false;
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.jump = true;
    let peak = 0;
    run(w, cmd, TICK_RATE, () => {
      peak = Math.max(peak, w.player.origin.y);
    });
    const expected = (JUMP_VELOCITY * JUMP_VELOCITY) / (2 * GRAVITY);
    expect(peak).toBeGreaterThan(expected - 0.03);
    expect(peak).toBeLessThan(expected + 0.03);
    // Held jump without auto-hop: exactly one jump.
    expect(w.events.filter((e) => e.type === 'jump').length).toBe(1);
  });

  it('auto-hops while jump is held', () => {
    const w = new World(flatMap());
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.jump = true;
    run(w, cmd, TICK_RATE * 3);
    expect(w.events.filter((e) => e.type === 'jump').length).toBeGreaterThanOrEqual(4);
  });

  it('gains speed from strafe-jumping (both tunings)', () => {
    for (const tuning of [TUNING_CLASSIC, TUNING_AIR_CONTROL]) {
      const w = new World(flatMap());
      w.tuning = tuning;
      const cmd = emptyCmd();
      cmd.forward = 1;
      run(w, cmd, TICK_RATE);
      // Hold forward + right, keep jumping, and turn the view steadily right
      // so the wish direction stays just ahead of the velocity.
      cmd.right = 1;
      cmd.jump = true;
      run(w, cmd, TICK_RATE * 6, () => {
        const v = w.player.velocity;
        const speed = Math.hypot(v.x, v.z);
        const velYaw = Math.atan2(-v.x, -v.z);
        // Optimal angle between velocity and wish direction for air accel.
        const optimal = Math.acos(Math.min(1, (MOVE_SPEED - tuning.airAccel * MOVE_SPEED * TICK_DT) / Math.max(speed, MOVE_SPEED)));
        // wishdir for forward+right is 45 degrees right of the view.
        cmd.yaw = velYaw - optimal + Math.PI / 4;
      });
      expect(hspeed(w)).toBeGreaterThan(MOVE_SPEED * 1.6);
    }
  });

  it('air control turns the velocity towards the view', () => {
    const w = new World(flatMap());
    w.tuning = TUNING_AIR_CONTROL;
    const cmd = emptyCmd();
    cmd.forward = 1;
    run(w, cmd, TICK_RATE);
    cmd.jump = true;
    run(w, cmd, 2);
    cmd.jump = false;
    const before = hspeed(w);
    // Turn the view 60 degrees while airborne holding only forward.
    cmd.yaw = Math.PI / 3;
    run(w, cmd, 50);
    expect(w.player.onGround).toBe(false);
    const v = w.player.velocity;
    const heading = Math.atan2(-v.x, -v.z);
    expect(heading).toBeGreaterThan(0.5);
    // Turning this way also strafe-accelerates a little; it must not lose speed.
    expect(hspeed(w)).toBeLessThan(before * 1.2);
    expect(hspeed(w)).toBeGreaterThan(before * 0.98);

    // Classic tuning: the same input barely changes heading.
    const c = new World(flatMap());
    c.tuning = TUNING_CLASSIC;
    const ccmd = emptyCmd();
    ccmd.forward = 1;
    run(c, ccmd, TICK_RATE);
    ccmd.jump = true;
    run(c, ccmd, 2);
    ccmd.jump = false;
    ccmd.yaw = Math.PI / 3;
    run(c, ccmd, 50);
    const cv = c.player.velocity;
    expect(Math.atan2(-cv.x, -cv.z)).toBeLessThan(heading * 0.5);
  });

  it('is stopped by walls at any speed', () => {
    const w = new World(flatMap([box(20, 0, -50, 21, 50, 50)]));
    run(w, emptyCmd(), 10);
    w.player.velocity.x = 5000;
    run(w, emptyCmd(), 20);
    expect(w.player.origin.x).toBeLessThan(20 - PLAYER_HALF_WIDTH + 1e-6);
    expect(w.player.origin.x).toBeGreaterThan(19);
  });

  it('climbs stairs and smooths them with step events', () => {
    const steps = [box(2, 0, -2, 3, 0.5, 2), box(3, 0, -2, 4, 1.0, 2), box(4, 0, -2, 20, 1.5, 2)];
    const w = new World(flatMap(steps));
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.forward = 1;
    cmd.yaw = -Math.PI / 2; // face +X
    run(w, cmd, TICK_RATE);
    expect(w.player.origin.x).toBeGreaterThan(5);
    expect(w.player.origin.y).toBeGreaterThan(1.5);
    expect(w.player.origin.y).toBeLessThan(1.52);
    const stepEvents = w.events.filter((e) => e.type === 'step');
    expect(stepEvents.length).toBe(3);
    // The reported heights are what the camera smooths over: they must add up to the climb.
    const climbed = stepEvents.reduce((sum, e) => sum + (e.type === 'step' ? e.height : 0), 0);
    expect(climbed).toBeGreaterThan(1.45);
    expect(climbed).toBeLessThan(1.55);
  });

  it('does not mistake a jump against a wall for a stair step', () => {
    // A jump rises a few centimetres per tick. Brushing a wall on the way up
    // must not report that rise as a step (the camera would lag behind it).
    const w = new World(flatMap([box(1, 0, -20, 2, 20, 20)]));
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.forward = 1;
    cmd.yaw = -Math.PI / 2; // run into the wall at +X
    run(w, cmd, TICK_RATE / 2);
    w.events.length = 0;
    cmd.jump = true;
    let peak = 0;
    run(w, cmd, TICK_RATE, () => {
      peak = Math.max(peak, w.player.origin.y);
    });
    expect(peak).toBeGreaterThan(1.3);
    expect(w.events.filter((e) => e.type === 'jump').length).toBeGreaterThan(0);
    expect(w.events.filter((e) => e.type === 'step')).toEqual([]);
  });

  it('is blocked by a ledge taller than a step', () => {
    const w = new World(flatMap([box(2, 0, -2, 20, 0.8, 2)]));
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.forward = 1;
    cmd.yaw = -Math.PI / 2;
    run(w, cmd, TICK_RATE);
    expect(w.player.origin.x).toBeLessThan(2);
    expect(w.player.origin.y).toBeLessThan(0.02);
  });

  it('walks up a ramp at full speed and stays grounded', () => {
    const w = new World(flatMap([ramp(2, 0, -2, 12, 4, 2, '+x'), box(12, 0, -2, 40, 4, 2)]));
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.forward = 1;
    cmd.yaw = -Math.PI / 2;
    let minSpeedOnRamp = Infinity;
    run(w, cmd, TICK_RATE * 2, () => {
      const p = w.player;
      if (p.origin.x > 4 && p.origin.x < 10) {
        minSpeedOnRamp = Math.min(minSpeedOnRamp, Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z));
        expect(p.onGround).toBe(true);
      }
    });
    expect(minSpeedOnRamp).toBeGreaterThan(MOVE_SPEED * 0.97);
    expect(w.player.origin.y).toBeGreaterThan(4);
    expect(w.player.origin.x).toBeGreaterThan(14);
  });

  it('cannot stand up under a low ceiling', () => {
    const w = new World(flatMap([box(3, 1.4, -2, 8, 3, 2)]));
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.forward = 1;
    cmd.duck = true;
    cmd.yaw = -Math.PI / 2;
    run(w, cmd, TICK_RATE);
    expect(w.player.origin.x).toBeGreaterThan(3.5);
    expect(w.player.origin.x).toBeLessThan(7.5);
    cmd.duck = false;
    cmd.forward = 0;
    run(w, cmd, 10);
    expect(w.player.ducked).toBe(true);
    // Walk out from under it and stand up.
    cmd.forward = 1;
    run(w, cmd, TICK_RATE * 2);
    expect(w.player.ducked).toBe(false);
    expect(PLAYER_HEIGHT).toBeGreaterThan(1.4);
  });

  it('is deterministic', () => {
    const script = (w: World): void => {
      const cmd = emptyCmd();
      for (let i = 0; i < TICK_RATE * 10; i++) {
        cmd.forward = i % 240 < 200 ? 1 : 0;
        cmd.right = i % 90 < 45 ? 1 : -1;
        cmd.jump = i % 70 < 50;
        cmd.attack = i % 30 < 20;
        cmd.weapon = (Math.floor(i / 300) % 3) as 0 | 1 | 2;
        cmd.yaw = Math.sin(i * 0.01) * 2;
        cmd.pitch = Math.cos(i * 0.013) * 0.6;
        w.step(cmd);
      }
    };
    const a = new World(buildTrainingArena(), 42);
    const b = new World(buildTrainingArena(), 42);
    script(a);
    script(b);
    expect(a.player.origin).toEqual(b.player.origin);
    expect(a.player.velocity).toEqual(b.player.velocity);
    expect(a.stats).toEqual(b.stats);
    expect(a.targets.map((t) => [t.pos.x, t.pos.y, t.pos.z, t.health])).toEqual(
      b.targets.map((t) => [t.pos.x, t.pos.y, t.pos.z, t.health]),
    );
  });
});

describe('training arena', () => {
  it('builds, and every spawn point is clear and on the ground', () => {
    const map = buildTrainingArena();
    expect(map.brushes.length).toBeGreaterThan(50);
    for (let i = 0; i < map.spawns.length; i++) {
      const w = new World(map);
      w.respawnPlayer(i);
      run(w, emptyCmd(), 30);
      expect(w.player.onGround, `spawn ${i} on ground`).toBe(true);
      expect(Math.abs(w.player.origin.y - map.spawns[i].pos.y), `spawn ${i} height`).toBeLessThan(0.05);
    }
  });

  it('jump pads land the player near their target', () => {
    const map = buildTrainingArena();
    for (const pad of map.jumpPads) {
      const w = new World(map);
      const p = w.player;
      p.origin.x = (pad.min.x + pad.max.x) / 2;
      p.origin.y = pad.min.y + 0.01;
      p.origin.z = (pad.min.z + pad.max.z) / 2;
      w.events.length = 0;
      let launched = false;
      let landed = false;
      for (let i = 0; i < TICK_RATE * 4 && !landed; i++) {
        w.step(emptyCmd());
        if (w.events.some((e) => e.type === 'jumppad')) launched = true;
        if (launched && p.onGround) landed = true;
      }
      expect(launched, `pad ${pad.id} launches`).toBe(true);
      expect(landed, `pad ${pad.id} lands`).toBe(true);
      const miss = Math.hypot(p.origin.x - pad.target.x, p.origin.z - pad.target.z);
      expect(miss, `pad ${pad.id} misses target by ${miss.toFixed(2)}m`).toBeLessThan(1.0);
      expect(Math.abs(p.origin.y - pad.target.y), `pad ${pad.id} landing height`).toBeLessThan(0.1);
    }
  });

  it('can be walked up: yard ramp to the gallery', () => {
    const map = buildTrainingArena();
    const w = new World(map);
    const p = w.player;
    // Foot of the south ramp, which rises towards +x.
    p.origin.x = 4;
    p.origin.y = 0.01;
    p.origin.z = -18.5;
    const cmd = emptyCmd();
    cmd.forward = 1;
    cmd.yaw = -Math.PI / 2;
    // Run up it; you hop slightly off the top of a ramp at full speed, so let
    // go there and wait to come to rest on the landing.
    run(w, cmd, Math.round(TICK_RATE * 1.3));
    cmd.forward = 0;
    run(w, cmd, TICK_RATE);
    expect(p.origin.x).toBeGreaterThan(16);
    expect(p.origin.x).toBeLessThan(21);
    expect(p.origin.y).toBeGreaterThan(3.99);
    expect(p.origin.y).toBeLessThan(4.05);
    expect(p.onGround).toBe(true);
  });

  it('keeps targets inside the arena and out of geometry', () => {
    const map = buildTrainingArena();
    const w = new World(map);
    const col = w.col;
    for (let i = 0; i < TICK_RATE * 60; i++) {
      w.step(emptyCmd());
      if (i % 12 !== 0) continue;
      for (const t of w.targets) {
        expect(Math.abs(t.pos.x), `target ${t.id} x`).toBeLessThan(40);
        expect(Math.abs(t.pos.z), `target ${t.id} z`).toBeLessThan(32);
        expect(t.pos.y, `target ${t.id} y`).toBeGreaterThan(0);
        expect(col.pointInSolid(t.pos.x, t.pos.y, t.pos.z, MASK_SHOT), `target ${t.id} (${t.kind}) in solid at tick ${i}`).toBe(
          false,
        );
      }
    }
  });
});

describe('weapons', () => {
  it('fires each weapon at its configured rate', () => {
    for (const def of WEAPONS) {
      const w = new World(flatMap());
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
    const w = new World(flatMap());
    const cmd = emptyCmd();
    cmd.pitch = 0.5;
    cmd.weapon = W_LASER;
    run(w, cmd, TICK_RATE);
    cmd.attack = true;
    run(w, cmd, 2);
    expect(w.stats[W_LASER].shots).toBe(1);
    // Switch straight to the orb gun: it must wait out the laser's cooldown.
    cmd.weapon = W_ORB;
    run(w, cmd, Math.round(TICK_RATE * 1.0));
    expect(w.stats[W_ORB].shots).toBe(0);
    run(w, cmd, Math.round(TICK_RATE * 1.0));
    expect(w.stats[W_ORB].shots).toBeGreaterThan(2);
  });

  it('rockets explode on walls and the splash knocks the player back', () => {
    const w = new World(flatMap([box(2, 0, -20, 3, 20, 20)]));
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.yaw = -Math.PI / 2; // face the wall at +X
    cmd.attack = true;
    run(w, cmd, 1);
    cmd.attack = false;
    run(w, cmd, TICK_RATE);
    const impact = w.events.find((e) => e.type === 'impact');
    expect(impact).toBeDefined();
    expect(w.events.some((e) => e.type === 'selfDamage')).toBe(true);
    expect(w.player.health).toBeLessThan(100);
    expect(w.player.origin.x).toBeLessThan(-0.5); // shoved away from the wall
  });

  it('rocket jumps go much higher than a normal jump', () => {
    const w = new World(flatMap());
    run(w, emptyCmd(), 10);
    const cmd = emptyCmd();
    cmd.pitch = -Math.PI / 2 + 0.01; // straight down
    cmd.attack = true;
    cmd.jump = true;
    run(w, cmd, 1);
    cmd.attack = false;
    cmd.jump = false;
    let peak = 0;
    run(w, cmd, TICK_RATE * 3, () => {
      peak = Math.max(peak, w.player.origin.y);
    });
    expect(peak).toBeGreaterThan(5);
    expect(w.player.health).toBeGreaterThan(0);
  });

  it('kills a target with a direct laser hit and counts the accuracy', () => {
    const map = flatMap();
    map.targets = [{ kind: 'sentry', radius: 0.5, health: 100, pos: vec3(0, 1.5625, -40), bob: 0 }];
    const w = new World(map);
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
    // ...and it comes back.
    run(w, cmd, TICK_RATE * 3);
    expect(w.targets[0].alive).toBe(true);
    expect(w.targets[0].health).toBe(100);
  });

  it('damages targets with rocket splash, falling off with distance, and not through walls', () => {
    const map = flatMap([box(-10, 0, -31, 10, 6, -30), box(1.5, 0, -30, 1.7, 3, -26)]);
    map.targets = [
      { kind: 'sentry', radius: 0.5, health: 500, pos: vec3(-1.2, 1.5625, -29.4), bob: 0 },
      { kind: 'sentry', radius: 0.5, health: 500, pos: vec3(-2.8, 1.5625, -29.4), bob: 0 },
      // Behind a thin wall, same distance as the first.
      { kind: 'sentry', radius: 0.5, health: 500, pos: vec3(2.4, 1.5625, -29.4), bob: 0 },
    ];
    const w = new World(map);
    const cmd = emptyCmd();
    cmd.attack = true;
    run(w, cmd, 1);
    cmd.attack = false;
    run(w, cmd, TICK_RATE * 2);
    const [near, far, hidden] = w.targets;
    expect(near.health).toBeLessThan(500);
    expect(far.health).toBeLessThan(500);
    expect(500 - near.health).toBeGreaterThan(500 - far.health);
    expect(hidden.health).toBe(500);
    expect(w.stats[W_ROCKET].hits).toBe(1);
  });

  it('orbs hit a moving target when led correctly', () => {
    const map = flatMap();
    // A target circling the player at eye height, 20m out, at a steady 8 m/s.
    const path = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      path.push(vec3(Math.cos(a) * 20, 1.5625, Math.sin(a) * 20));
    }
    map.targets = [{ kind: 'floater', radius: 0.65, health: 100000, speed: 8, path }];
    const w = new World(map);
    const cmd = emptyCmd();
    cmd.weapon = W_ORB;
    run(w, cmd, TICK_RATE);
    cmd.attack = true;
    const speed = WEAPONS[W_ORB].speed;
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

    // Aiming straight at it, without leading, should mostly miss at this range.
    w.resetStats();
    run(w, cmd, TICK_RATE * 5, () => aim(false));
    expect(s.hits / s.shots).toBeLessThan(0.2);
  });

});

describe('tuning', () => {
  it('re-aims jump pads when gravity changes', () => {
    for (const scale of [0.5, 1.5]) {
      const map = buildTrainingArena();
      const w = new World(map);
      w.applyTuning({ ...TUNING_AIR_CONTROL, gravity: GRAVITY * scale });
      for (const pad of map.jumpPads) {
        w.respawnPlayer(0);
        const p = w.player;
        p.origin.x = pad.from.x;
        p.origin.y = pad.from.y + 0.01;
        p.origin.z = pad.from.z;
        let launched = false;
        let landed = false;
        for (let i = 0; i < TICK_RATE * 6 && !landed; i++) {
          w.step(emptyCmd());
          if (p.velocity.y > 3) launched = true;
          if (launched && p.onGround) landed = true;
        }
        expect(landed, `gravity x${scale}, pad ${pad.id} lands`).toBe(true);
        const miss = Math.hypot(p.origin.x - pad.target.x, p.origin.z - pad.target.z);
        expect(miss, `gravity x${scale}, pad ${pad.id} misses by ${miss.toFixed(2)}m`).toBeLessThan(1.0);
      }
    }
  });

  it('applies run speed, jump speed and per-world weapon changes', () => {
    const w = new World(flatMap());
    w.applyTuning({ ...TUNING_CLASSIC, moveSpeed: MOVE_SPEED * 1.5, jumpVelocity: JUMP_VELOCITY * 2 });
    const cmd = emptyCmd();
    cmd.forward = 1;
    run(w, cmd, TICK_RATE * 2);
    expect(hspeed(w)).toBeGreaterThan(MOVE_SPEED * 1.47);
    expect(hspeed(w)).toBeLessThanOrEqual(MOVE_SPEED * 1.5 * 1.001);
    cmd.forward = 0;
    run(w, cmd, TICK_RATE);
    w.autoHop = false;
    cmd.jump = true;
    let peak = 0;
    run(w, cmd, TICK_RATE * 2, () => {
      peak = Math.max(peak, w.player.origin.y);
    });
    const expected = (JUMP_VELOCITY * 2) ** 2 / (2 * GRAVITY);
    expect(Math.abs(peak - expected)).toBeLessThan(0.06);

    // Weapon numbers belong to the world, not to the shared defaults.
    w.weapons[W_ORB].refire = 0.05;
    const fresh = new World(flatMap());
    expect(fresh.weapons[W_ORB].refire).toBe(WEAPONS[W_ORB].refire);
    const fire = emptyCmd();
    fire.weapon = W_ORB;
    fire.pitch = 0.5;
    run(w, fire, TICK_RATE);
    w.resetStats();
    fire.attack = true;
    run(w, fire, TICK_RATE * 2);
    expect(w.stats[W_ORB].shots).toBeGreaterThanOrEqual(39);
    expect(w.stats[W_ORB].shots).toBeLessThanOrEqual(41);
  });
});
