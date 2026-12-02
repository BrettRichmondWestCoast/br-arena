import { describe, expect, it } from 'vitest';
import { Trace } from '../src/sim/collision';
import { BURST_COOLDOWN, BURST_SPEED, ENERGY_MAX, GLIDE_HOVER, type GlideTuning, TICK_DT, TICK_RATE, TUNING_GLIDE } from '../src/sim/constants';
import { type GlideBody, type GlideEnv, type GlideInput, glideMove, placeOnTerrain } from '../src/sim/glide';
import { buildDuneSea } from '../src/sim/maps/duneSea';
import { Rng } from '../src/sim/rng';
import { Heightfield } from '../src/sim/terrain';
import { type GameEvent, W_ORB, W_ROCKET, emptyCmd } from '../src/sim/types';
import { vec3 } from '../src/sim/vec';
import { World } from '../src/sim/world';

/** Sample a height function onto a grid. */
function field(fn: (x: number, z: number) => number, cells = 300, cellSize = 4): Heightfield {
  const n = cells + 1;
  const heights = new Float32Array(n * n);
  const origin = (-cells * cellSize) / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = fn(origin + i * cellSize, origin + j * cellSize);
  return new Heightfield(cells, cellSize, heights);
}

function newBody(): GlideBody {
  return {
    origin: vec3(),
    velocity: vec3(),
    onGround: false,
    groundNormal: vec3(0, 1, 0),
    energy: ENERGY_MAX,
    energyDelay: 0,
    boosting: false,
    skiing: false,
    outOfBounds: false,
    jolted: false,
  };
}

function setup(fn: (x: number, z: number) => number, tuning: Partial<GlideTuning> = {}) {
  const terrain = field(fn);
  const events: GameEvent[] = [];
  const env: GlideEnv = { terrain, tuning: { ...TUNING_GLIDE, ...tuning }, playRadius: 500, ceiling: 2000, emit: (e) => events.push(e) };
  const body = newBody();
  placeOnTerrain(body, terrain, 0, 0);
  const input: GlideInput = { forward: 0, right: 0, yaw: 0, ski: false, boost: false };
  const run = (seconds: number, each?: (i: number) => void): void => {
    const ticks = Math.round(seconds * TICK_RATE);
    for (let i = 0; i < ticks; i++) {
      each?.(i);
      glideMove(body, input, TICK_DT, env);
    }
  };
  return { terrain, env, body, input, events, run };
}

const speedOf = (b: GlideBody): number => Math.hypot(b.velocity.x, b.velocity.y, b.velocity.z);
const SLOPE = Math.tan((20 * Math.PI) / 180);
const G = TUNING_GLIDE.gravity;

describe('terrain', () => {
  it('reproduces a plane exactly, heights and normals', () => {
    const t = field((x, z) => 3 + 0.25 * x - 0.5 * z);
    const s = { y: 0, nx: 0, ny: 0, nz: 0 };
    for (const [x, z] of [
      [0, 0],
      [1.3, -2.7],
      [101.1, 55.5],
      [-377.2, 240.9],
    ]) {
      expect(t.height(x, z)).toBeCloseTo(3 + 0.25 * x - 0.5 * z, 3);
      t.sample(x, z, s);
      expect(s.y).toBeCloseTo(3 + 0.25 * x - 0.5 * z, 3);
      const l = Math.hypot(0.25, 1, 0.5);
      expect(s.nx).toBeCloseTo(-0.25 / l, 4);
      expect(s.ny).toBeCloseTo(1 / l, 4);
      expect(s.nz).toBeCloseTo(0.5 / l, 4);
    }
  });

  it('passes through its samples and has no creases between cells', () => {
    const fn = (x: number, z: number): number => 12 * Math.sin(x / 40) * Math.cos(z / 55);
    const t = field(fn);
    expect(t.height(40, -80)).toBeCloseTo(fn(40, -80), 4);
    // The slope just either side of a cell boundary must agree.
    const a = { y: 0, nx: 0, ny: 0, nz: 0 };
    const b = { y: 0, nx: 0, ny: 0, nz: 0 };
    for (const z of [3.1, 10.7, -21.9]) {
      t.sample(40 - 1e-4, z, a);
      t.sample(40 + 1e-4, z, b);
      expect(Math.abs(a.nx - b.nx)).toBeLessThan(1e-4);
      expect(Math.abs(a.nz - b.nz)).toBeLessThan(1e-4);
    }
    // And between samples it stays close to the function it was sampled from.
    expect(Math.abs(t.height(41.7, -77.3) - fn(41.7, -77.3))).toBeLessThan(0.05);
  });

  it('stops rays at the surface and answers line of sight', () => {
    const hill = (x: number, z: number): number => 30 * Math.exp(-(x * x + z * z) / (60 * 60));
    const t = field(hill);
    const tr = new Trace();
    // Straight down onto the hilltop.
    t.traceRay(tr, vec3(0, 100, 0), vec3(0, -100, 0));
    expect(tr.fraction).toBeLessThan(1);
    expect(tr.endpos.y).toBeGreaterThan(29.9);
    expect(tr.endpos.y).toBeLessThan(30.1);
    expect(tr.normal.y).toBeGreaterThan(0.99);
    // A fast, shallow shot across the map still hits the hill rather than skipping it.
    t.traceRay(tr, vec3(-400, 15, 0), vec3(400, 15, 0));
    expect(tr.fraction).toBeLessThan(0.5);
    expect(Math.abs(tr.endpos.y - hill(tr.endpos.x, 0))).toBeLessThan(0.05);
    // A shot that clears everything reports a clean run to its end point.
    t.traceRay(tr, vec3(-400, 80, 0), vec3(400, 60, 0));
    expect(tr.fraction).toBe(1);
    expect(tr.endpos.x).toBe(400);
    expect(tr.endpos.y).toBe(60);
    // One that starts under the ground says so.
    t.traceRay(tr, vec3(0, 10, 0), vec3(0, 50, 0));
    expect(tr.fraction).toBe(0);
    expect(tr.startSolid).toBe(true);
    // The hill hides what is behind it, but not what is above it.
    expect(t.rayBlocked(-200, 5, 0, 200, 5, 0)).toBe(true);
    expect(t.rayBlocked(-200, 40, 0, 200, 40, 0)).toBe(false);
  });
});

describe('glide movement', () => {
  it('stands still, on the flat and on a slope, when not skiing', () => {
    for (const fn of [() => 0, (x: number) => SLOPE * x]) {
      const { body, run } = setup(fn);
      run(4);
      expect(body.onGround).toBe(true);
      expect(Math.hypot(body.origin.x, body.origin.z)).toBeLessThan(0.02);
      expect(speedOf(body)).toBeLessThan(0.2);
    }
  });

  it('hover-walks at run speed and comes to rest when you let go', () => {
    const { body, input, run } = setup(() => 0);
    input.forward = 1;
    run(2);
    expect(speedOf(body)).toBeGreaterThan(TUNING_GLIDE.runSpeed * 0.98);
    expect(speedOf(body)).toBeLessThanOrEqual(TUNING_GLIDE.runSpeed * 1.001);
    expect(body.origin.z).toBeLessThan(-12); // yaw 0 faces -Z
    input.forward = 0;
    run(2);
    expect(speedOf(body)).toBe(0);
  });

  it('skis down a slope with the full pull of gravity and no friction', () => {
    // The surface falls towards -x at 20 degrees.
    const { body, input, run } = setup((x) => SLOPE * x, { drag: 0 });
    input.ski = true;
    const seconds = 3;
    run(seconds);
    const expected = G * Math.sin((20 * Math.PI) / 180) * seconds;
    expect(body.skiing).toBe(true);
    expect(speedOf(body)).toBeGreaterThan(expected * 0.995);
    expect(speedOf(body)).toBeLessThan(expected * 1.005);
    expect(body.velocity.x).toBeLessThan(0);
    // Energy traded exactly: speed gained matches height lost.
    const drop = -body.origin.y;
    expect(Math.abs(0.5 * speedOf(body) ** 2 - G * drop)).toBeLessThan(0.01 * G * drop);
  });

  it('only loses energy in landings: sliding and flying conserve it', () => {
    // Hills 110 m apart and 16 m tall on a gentle overall descent, taken fast
    // enough to launch off the crests and come down on the next rise.
    const fn = (x: number): number => 8 * Math.cos(x / 17.5) - 0.06 * x;
    const { body, input, run, terrain, events } = setup(fn, { drag: 0 });
    placeOnTerrain(body, terrain, -400, 0);
    body.velocity.x = 30;
    input.ski = true;
    const energy = (): number => 0.5 * speedOf(body) ** 2 + G * body.origin.y;
    let prev = energy();
    const e0 = prev;
    let drift = 0;
    let lostInLandings = 0;
    let landings = 0;
    let gained = 0;
    // glideMove runs after this callback, so compare at the start of each tick.
    run(20, () => {
      const e = energy();
      const d = e - prev;
      prev = e;
      if (events.length > 0) {
        landings += events.length;
        lostInLandings -= d;
        events.length = 0;
      } else {
        drift += d;
      }
      if (d > gained) gained = d;
    });
    expect(body.origin.x).toBeGreaterThan(100);
    expect(landings).toBeGreaterThan(2);
    expect(lostInLandings).toBeGreaterThan(0);
    // Away from touchdowns the books balance: over 20 seconds, sliding and
    // flying together drift by well under one percent of the total.
    expect(Math.abs(drift)).toBeLessThan(0.01 * Math.abs(e0));
    // And no single tick ever hands out free energy.
    expect(gained).toBeLessThan(0.05);
  });

  it('keeps speed through a dip without ever leaving the ground', () => {
    // A single smooth valley: down 20 m and back up to the same height.
    const fn = (x: number): number => -20 * Math.exp(-(x * x) / (90 * 90));
    const { body, input, run, terrain } = setup(fn, { drag: 0 });
    placeOnTerrain(body, terrain, -320, 0);
    body.velocity.x = 22;
    input.ski = true;
    let minSpeed = Infinity;
    let maxSpeed = 0;
    let left = false;
    run(30, () => {
      if (body.origin.x > -260 && body.origin.x < 260 && !body.onGround) left = true;
      if (body.origin.x < 300) {
        minSpeed = Math.min(minSpeed, speedOf(body));
        maxSpeed = Math.max(maxSpeed, speedOf(body));
      }
    });
    expect(left).toBe(false);
    // Fastest at the bottom, by exactly what 20 m of drop is worth.
    expect(maxSpeed).toBeCloseTo(Math.sqrt(22 * 22 + 2 * G * 20), 0);
    // And back out the far side at the speed it went in with.
    expect(body.origin.x).toBeGreaterThan(300);
    expect(minSpeed).toBeGreaterThan(21.8);
  });

  it('leaves the ground over a crest when fast, and hugs it when slow', () => {
    const fn = (x: number): number => 10 * Math.exp(-(x * x) / (30 * 30));
    for (const [speed, flies] of [
      [5, false],
      [45, true],
    ] as const) {
      const { body, input, run, terrain } = setup(fn, { drag: 0 });
      placeOnTerrain(body, terrain, -150, 0);
      body.velocity.x = speed;
      input.ski = true;
      input.forward = 1;
      input.yaw = -Math.PI / 2; // steer +x, to keep the slow one moving over the top
      let airborne = false;
      run(speed < 10 ? 40 : 8, () => {
        if (body.origin.x > -40 && body.origin.x < 80 && !body.onGround) airborne = true;
      });
      expect(body.origin.x, `speed ${speed}`).toBeGreaterThan(60);
      expect(airborne, `speed ${speed}`).toBe(flies);
    }
  });

  it('boosts upwards on a limited tank that refills', () => {
    const { body, input, run } = setup(() => 0);
    input.boost = true;
    let peak = 0;
    let emptyAt = -1;
    run(10, (i) => {
      peak = Math.max(peak, body.origin.y);
      if (emptyAt < 0 && body.energy <= 0) emptyAt = i / TICK_RATE;
    });
    expect(emptyAt).toBeGreaterThan(ENERGY_MAX / TUNING_GLIDE.boostDrain - 0.1);
    expect(emptyAt).toBeLessThan(ENERGY_MAX / TUNING_GLIDE.boostDrain + 0.1);
    // It gets you off the ground, but not far: the lift fades with height
    // until it cannot hold you, so a whole tank is a hop, not a flight.
    expect(peak).toBeGreaterThan(TUNING_GLIDE.boostNear + 3);
    expect(peak).toBeLessThan(TUNING_GLIDE.boostFar + 8);
    // (At full lift all the way up, as it used to be, it would have been several times as high.)
    const net = TUNING_GLIDE.boostUp - TUNING_GLIDE.gravity;
    const burn = ENERGY_MAX / TUNING_GLIDE.boostDrain;
    expect(peak).toBeLessThan((0.5 * net * burn * burn + (net * burn) ** 2 / (2 * TUNING_GLIDE.gravity)) / 3);
    // Still holding the key with an empty tank: back on the ground, no thrust.
    expect(body.onGround).toBe(true);
    expect(body.boosting).toBe(false);
    input.boost = false;
    run(ENERGY_MAX / TUNING_GLIDE.energyRegen + 1);
    expect(body.energy).toBe(ENERGY_MAX);
  });

  it('lets the booster carry you up a slope you could not ski up', () => {
    // From rest at the foot of a 20 degree slope rising towards +x.
    const climb = (boost: boolean): number => {
      const { body, input, run } = setup((x) => SLOPE * Math.max(0, x));
      input.ski = true;
      input.forward = 1;
      input.yaw = -Math.PI / 2;
      input.boost = boost;
      run(3);
      return body.origin.y;
    };
    expect(climb(false)).toBeLessThan(1);
    expect(climb(true)).toBeGreaterThan(20);
  });

  it('gets going briskly on the flat when you ski from a standstill', () => {
    const { body, input, run } = setup(() => 0, { drag: 0 });
    input.ski = true;
    input.forward = 1;
    run((TUNING_GLIDE.skiPushSpeed / TUNING_GLIDE.skiStartAccel) * 1.2);
    expect(speedOf(body)).toBeGreaterThan(TUNING_GLIDE.skiPushSpeed * 0.95);
    // ...and no further: on the flat there is nothing else to accelerate you.
    run(3);
    expect(speedOf(body)).toBeLessThan(TUNING_GLIDE.skiPushSpeed * 1.01);
  });

  it('carves: steering while skiing turns you without costing speed', () => {
    const { body, input, run } = setup(() => 0, { drag: 0 });
    body.velocity.x = 40;
    input.ski = true;
    input.forward = 1;
    input.yaw = 0; // steer towards -z while travelling +x
    run(2);
    const heading = Math.atan2(-body.velocity.z, body.velocity.x);
    expect(heading).toBeGreaterThan(0.3);
    expect(heading).toBeLessThan(1.2);
    expect(speedOf(body)).toBeCloseTo(40, 3);
    // Steering against the direction of travel brakes instead.
    const braking = setup(() => 0, { drag: 0 });
    braking.body.velocity.x = 40;
    braking.input.ski = true;
    braking.input.forward = 1;
    braking.input.yaw = Math.PI / 2; // steer -x
    braking.run(2);
    expect(braking.body.velocity.x).toBeLessThan(33);
    expect(braking.body.velocity.x).toBeGreaterThan(20);
  });

  it('loses what was aimed into the ground on landing, and keeps the rest', () => {
    const { body, input, events, run } = setup(() => 0, { drag: 0 });
    body.origin.y = 30;
    body.onGround = false;
    body.velocity.x = 25;
    input.ski = true;
    run(3);
    expect(body.onGround).toBe(true);
    expect(body.velocity.y).toBeCloseTo(0, 5);
    expect(body.velocity.x).toBeCloseTo(25, 3);
    const land = events.find((e) => e.type === 'land');
    expect(land && land.type === 'land' ? land.speed : 0).toBeGreaterThan(30);
  });

  it('keeps nearly all its speed landing on a slope that matches the path', () => {
    // Falling at 20 degrees below horizontal onto a 20 degree downslope.
    const { body, input, run } = setup((x) => -SLOPE * x, { drag: 0 });
    const speed = 40;
    const a = (20 * Math.PI) / 180;
    body.origin.x = 0;
    body.origin.y = 6;
    body.onGround = false;
    body.velocity.x = speed * Math.cos(a);
    body.velocity.y = -speed * Math.sin(a);
    input.ski = true;
    let touched = -1;
    run(2, (i) => {
      if (touched < 0 && body.onGround) touched = i;
    });
    expect(touched).toBeGreaterThan(0);
    // Gravity bent the path a little further down in the air, so a sliver is lost.
    expect(speedOf(body)).toBeGreaterThan(speed);
    const { body: flat, input: flatInput, run: runFlat } = setup(() => 0, { drag: 0 });
    flat.origin.y = 6;
    flat.onGround = false;
    flat.velocity.x = speed * Math.cos(a);
    flat.velocity.y = -speed * Math.sin(a);
    flatInput.ski = true;
    runFlat(2);
    // The same approach onto flat ground throws the downward part away.
    expect(speedOf(flat)).toBeLessThan(speed * Math.cos(a) + 0.01);
  });

  it('never ends a tick under the ground, whatever the speed', () => {
    const fn = (x: number, z: number): number => 25 * Math.sin(x / 31) * Math.cos(z / 27);
    const { body, input, run, terrain } = setup(fn);
    const rng = new Rng(5);
    for (let trial = 0; trial < 40; trial++) {
      placeOnTerrain(body, terrain, rng.range(-300, 300), rng.range(-300, 300));
      body.origin.y += rng.range(0, 40);
      body.onGround = false;
      body.velocity.x = rng.range(-400, 400);
      body.velocity.y = rng.range(-400, 100);
      body.velocity.z = rng.range(-400, 400);
      input.ski = rng.next() < 0.5;
      run(0.5, () => {
        expect(body.origin.y).toBeGreaterThanOrEqual(terrain.height(body.origin.x, body.origin.z) - 1e-6);
      });
    }
  });

  it('turns you back at the edge of the play area', () => {
    const { body, input, run, env } = setup(() => 0, { drag: 0 });
    body.origin.x = env.playRadius + 20;
    body.velocity.x = 45;
    input.ski = true;
    let furthest = 0;
    let warned = false;
    run(8, () => {
      furthest = Math.max(furthest, Math.hypot(body.origin.x, body.origin.z));
      if (body.outOfBounds) warned = true;
    });
    expect(warned).toBe(true);
    expect(furthest).toBeLessThan(env.playRadius + 120);
    expect(Math.hypot(body.origin.x, body.origin.z)).toBeLessThan(env.playRadius + 5);
  });
  it('cannot be left on foot: nothing you steer takes you further out', () => {
    for (const ski of [false, true]) {
      const { body, input, run, env } = setup(() => 0);
      body.origin.x = env.playRadius - 30;
      input.yaw = -Math.PI / 2; // facing +x, straight at the edge
      input.forward = 1;
      input.ski = ski;
      let furthest = 0;
      run(240, () => {
        furthest = Math.max(furthest, Math.hypot(body.origin.x, body.origin.z));
      });
      // Momentum carries you a little past the line; after that you are held at it.
      expect(furthest, ski ? 'skiing' : 'walking').toBeLessThan(env.playRadius + 12);
      expect(Math.hypot(body.origin.x, body.origin.z), ski ? 'skiing' : 'walking').toBeLessThan(env.playRadius + 1);
    }
  });

  it('has a hard stop beyond the soft edge for anything flung at it', () => {
    const { body, run, env } = setup(() => 0, { drag: 0 });
    body.origin.x = env.playRadius - 10;
    body.origin.y = 200;
    body.onGround = false;
    body.velocity.x = 900;
    let furthest = 0;
    run(3, () => {
      furthest = Math.max(furthest, Math.hypot(body.origin.x, body.origin.z));
    });
    expect(furthest).toBeLessThan(env.playRadius + 60.01);
  });

  it('holds still on any slope you can stand on, and slides on steeper ones', () => {
    const slope = (deg: number) => {
      const k = Math.tan((deg * Math.PI) / 180);
      return setup((x) => x * k);
    };
    for (const deg of [10, 25, 35, 44]) {
      const { body, run } = slope(deg);
      run(5);
      expect(Math.hypot(body.origin.x, body.origin.z), `${deg} degrees`).toBeLessThan(0.01);
      expect(speedOf(body), `${deg} degrees`).toBeLessThan(0.01);
    }
    const steep = slope(52);
    steep.run(3);
    expect(steep.body.origin.x).toBeLessThan(-5);
  });

  it('walks up and down a hillside at walking speed', () => {
    const k = Math.tan((30 * Math.PI) / 180);
    for (const dir of [1, -1]) {
      const { body, input, run } = setup((x) => x * k);
      input.yaw = (-dir * Math.PI) / 2; // +x is uphill
      input.forward = 1;
      run(3);
      expect(speedOf(body), dir > 0 ? 'uphill' : 'downhill').toBeGreaterThan(TUNING_GLIDE.runSpeed * 0.9);
      expect(speedOf(body), dir > 0 ? 'uphill' : 'downhill').toBeLessThan(TUNING_GLIDE.runSpeed * 1.05);
    }
  });

  it('gains nothing in the air from steering along your travel, or from weaving with the keys alone', () => {
    for (const v0 of [20, 60]) {
      const { body, input, run } = setup(() => 0, { drag: 0, gravity: 0.001, boostUp: 0 });
      body.origin.y = 300;
      body.onGround = false;
      body.velocity.z = -v0; // travelling "forwards" at yaw 0
      input.forward = 1;
      run(2);
      expect(Math.hypot(body.velocity.x, body.velocity.z), `forwards from ${v0}`).toBeLessThan(v0 + 0.01);
      // Tapping from side to side without turning the view: a nudge each way, no more.
      input.forward = 0;
      let fastest = 0;
      run(3, (i) => {
        input.right = Math.floor(i / 40) % 2 ? 1 : -1;
        fastest = Math.max(fastest, Math.hypot(body.velocity.x, body.velocity.z));
      });
      expect(fastest, `weaving from ${v0}`).toBeLessThan(v0 + 0.2);
    }
  });

  it('air strafes: strafing while turning the view bends your path round with it', () => {
    for (const v0 of [20, 45]) {
      const turned = (strafe: boolean): { heading: number; speed: number } => {
        const { body, input, run } = setup(() => 0, { drag: 0, gravity: 0.001, boostUp: 0 });
        body.origin.y = 300;
        body.onGround = false;
        body.velocity.z = -v0;
        // Turn the view to the left at a steady rate, holding strafe-left (or nothing).
        input.right = strafe ? -1 : 0;
        run(1, (i) => {
          input.yaw = (i / TICK_RATE) * 1.2;
        });
        const v = body.velocity;
        return { heading: Math.atan2(-v.x, -v.z), speed: Math.hypot(v.x, v.z) };
      };
      const with_ = turned(true);
      const without = turned(false);
      // Without the key, turning the view does nothing to where you are going.
      expect(without.heading).toBeCloseTo(0, 6);
      // With it, your travel follows the view most of the way round...
      expect(with_.heading, `from ${v0}`).toBeGreaterThan(0.8);
      expect(with_.heading, `from ${v0}`).toBeLessThan(1.3);
      // ...and you come out of the turn a little faster than you went in, not slower.
      expect(with_.speed, `from ${v0}`).toBeGreaterThan(v0);
      expect(with_.speed, `from ${v0}`).toBeLessThan(v0 * 1.25);
    }
  });

  it('treats a shove into the ground as an impact, not as speed', () => {
    const { body, input, run } = setup(() => 0, { drag: 0 });
    body.velocity.x = 40;
    input.ski = true;
    run(0.5);
    expect(speedOf(body)).toBeCloseTo(40, 3);
    // Something explodes overhead and drives the body downwards.
    body.velocity.y -= 12;
    body.jolted = true;
    run(0.5);
    expect(speedOf(body)).toBeLessThan(40.01);
    expect(speedOf(body)).toBeGreaterThan(39.9);
    expect(body.onGround).toBe(true);
  });

  it('has a roof: the booster gives out below the ceiling', () => {
    const { body, input, run, env } = setup(() => 0, { boostDrain: 0, boostUp: 60, gravity: 6, boostNear: 1e6, boostFar: 2e6 });
    input.boost = true;
    let highest = 0;
    run(120, () => {
      highest = Math.max(highest, body.origin.y);
    });
    expect(highest).toBeGreaterThan(env.ceiling - 100);
    expect(highest).toBeLessThan(env.ceiling + 100.01);
  });
});

describe('dune sea', () => {
  const map = buildDuneSea();

  it('is a pit: low in the middle, walled at the edge, and big', () => {
    const t = map.terrain;
    expect(t.extent).toBeGreaterThan(1000);
    let centre = 0;
    let rim = 0;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      centre += t.height(Math.cos(a) * 150, Math.sin(a) * 150) / 16;
      rim += t.height(Math.cos(a) * 900, Math.sin(a) * 900) / 16;
    }
    expect(rim - centre).toBeGreaterThan(180);
    // The wall stands clear above everything inside it.
    let floorTop = -Infinity;
    for (let x = -500; x <= 500; x += 10) {
      for (let z = -500; z <= 500; z += 10) {
        if (Math.hypot(x, z) < 500) floorTop = Math.max(floorTop, t.height(x, z));
      }
    }
    expect(rim - floorTop).toBeGreaterThan(80);
    expect(map.playRadius).toBeGreaterThan(800);
    for (let i = 0; i < t.heights.length; i += 97) expect(Number.isFinite(t.heights[i])).toBe(true);
  });

  it('has a floor of big, steep, but skiable hills', () => {
    const t = map.terrain;
    let lo = Infinity;
    let hi = -Infinity;
    let steep = 0;
    let tooSteep = 0;
    let count = 0;
    for (let x = -480; x <= 480; x += 8) {
      for (let z = -480; z <= 480; z += 8) {
        if (Math.hypot(x, z) > 480) continue;
        const h = t.height(x, z);
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
        const slope = Math.hypot(t.height(x + 1, z) - t.height(x - 1, z), t.height(x, z + 1) - t.height(x, z - 1)) / 2;
        count++;
        if (slope > Math.tan((25 * Math.PI) / 180)) steep++;
        // Steeper than you can stand on: there should be very little of it.
        if (slope > Math.tan((45.5 * Math.PI) / 180)) tooSteep++;
      }
    }
    expect(hi - lo).toBeGreaterThan(120);
    expect(steep / count).toBeGreaterThan(0.15);
    expect(tooSteep / count).toBeLessThan(0.015);
  });

  it('keeps every drifting target clear of the sand all the way round its path', () => {
    const w = new World(map);
    for (const t of w.targets) {
      if (t.kind !== 'floater') continue;
      for (const p of t.pathPts) {
        expect(p.y - map.terrain.height(p.x, p.z) - t.radius, `target ${t.id}`).toBeGreaterThan(1);
      }
    }
  });

  it('starts the player on a crest, and holding ski alone builds real speed', () => {
    for (let i = 0; i < map.spawns.length; i++) {
      const w = new World(map);
      w.botsShoot = false; // this is about the ground, not about who is shooting
      w.respawnPlayer(i);
      const p = w.player;
      const startY = p.origin.y;
      expect(p.onGround, `spawn ${i}`).toBe(true);
      expect(p.origin.y).toBeCloseTo(map.terrain.height(p.origin.x, p.origin.z), 5);
      const cmd = emptyCmd();
      cmd.yaw = p.yaw;
      cmd.forward = 1;
      cmd.ski = true;
      let top = 0;
      for (let t = 0; t < TICK_RATE * 8; t++) {
        w.step(cmd);
        top = Math.max(top, Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z));
      }
      expect(top, `spawn ${i} top speed`).toBeGreaterThan(18);
      expect(p.origin.y, `spawn ${i} went downhill`).toBeLessThan(startY);
    }
  });

  it('fires from the orb, with shots carrying part of your velocity', () => {
    const w = new World(map);
    const p = w.player;
    p.velocity.x = 30;
    p.velocity.z = -10;
    p.onGround = false;
    p.origin.y += 40;
    const cmd = emptyCmd();
    cmd.attack = true;
    cmd.pitch = 0.4;
    w.step(cmd);
    const fire = w.events.find((e) => e.type === 'fire');
    expect(fire).toBeDefined();
    const pr = w.projectiles.find((x) => x.active)!;
    const def = w.weapons[W_ROCKET];
    expect(def.inherit).toBe(0.5);
    // yaw 0, pitch 0.4: aim is (0, sin, -cos).
    expect(pr.vel.x).toBeCloseTo(p.velocity.x * 0.5, 0);
    expect(pr.vel.y).toBeGreaterThan(def.speed * Math.sin(0.4) - 12);
    expect(pr.vel.z).toBeLessThan(-def.speed * Math.cos(0.4) * 0.9);
    expect(w.eyeHeight()).toBe(GLIDE_HOVER);
  });

  it('bursts shots on the sand, and the blast throws you', () => {
    const w = new World(map);
    const p = w.player;
    const cmd = emptyCmd();
    cmd.yaw = p.yaw;
    cmd.pitch = -1.3; // at the ground just ahead
    cmd.attack = true;
    w.step(cmd);
    cmd.attack = false;
    let impact: GameEvent | undefined;
    let peak = p.origin.y;
    const ground = p.origin.y;
    for (let i = 0; i < TICK_RATE * 3; i++) {
      w.step(cmd);
      impact ??= w.events.find((e) => e.type === 'impact');
      peak = Math.max(peak, p.origin.y);
    }
    expect(impact).toBeDefined();
    if (impact && impact.type === 'impact') {
      expect(impact.normal.y).toBeGreaterThan(0.5);
      expect(Math.abs(impact.pos.y - map.terrain.height(impact.pos.x, impact.pos.z))).toBeLessThan(0.1);
    }
    expect(w.events.some((e) => e.type === 'playerDamage')).toBe(true);
    expect(peak - ground).toBeGreaterThan(3);
  });

  it('hits a distant sentry with the repeater', () => {
    const w = new World(map);
    const p = w.player;
    const target = w.targets.find((t) => t.kind === 'sentry')!;
    // Climb above the dunes for a clear line, then aim straight at it.
    p.origin.y += 60;
    p.onGround = false;
    const cmd = emptyCmd();
    const aim = (): void => {
      const dx = target.pos.x - p.origin.x;
      const dy = target.pos.y - (p.origin.y + w.eyeHeight());
      const dz = target.pos.z - p.origin.z;
      cmd.yaw = Math.atan2(-dx, -dz);
      cmd.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    };
    cmd.boost = true; // hold altitude roughly
    for (let i = 0; i < 40; i++) {
      aim();
      w.step(cmd);
    }
    // (Shots that carry none of the shooter's own drift and do not fall, so that this is a test of the line and nothing else.)
    w.weapons[W_ORB].inherit = 0;
    w.weapons[W_ORB].drop = 0;
    cmd.pulse = true;
    for (let i = 0; i < TICK_RATE * 3 && w.stats[W_ORB].hits === 0; i++) {
      aim();
      w.step(cmd);
    }
    expect(w.stats[W_ORB].hits).toBeGreaterThan(0);
  });

  it('keeps its bots on the sand, in the arena, and on the move', () => {
    const w = new World(map, 3);
    const t = map.terrain;
    const skiers = w.targets.filter((x) => x.kind === 'skier');
    expect(skiers.length).toBeGreaterThan(3);
    const travelled = skiers.map(() => 0);
    const seconds = 120;
    for (let i = 0; i < TICK_RATE * seconds; i++) {
      w.step(emptyCmd());
      w.events.length = 0;
      skiers.forEach((s, k) => {
        travelled[k] += Math.hypot(s.vel.x, s.vel.z) * TICK_DT;
      });
      if (i % 30 !== 0) continue;
      for (const s of w.targets) {
        expect(Number.isFinite(s.pos.x + s.pos.y + s.pos.z), `target ${s.id} finite`).toBe(true);
        expect(s.pos.y, `target ${s.id} (${s.kind}) above ground`).toBeGreaterThan(t.height(s.pos.x, s.pos.z) + 0.3);
        expect(Math.hypot(s.pos.x, s.pos.z), `target ${s.id} in bounds`).toBeLessThan(map.playRadius + 150);
      }
    }
    skiers.forEach((s, k) => {
      expect(travelled[k] / seconds, `skier ${s.id} average speed`).toBeGreaterThan(8);
    });
  });

  it('always respawns you somewhere else', () => {
    const w = new World(map, 5);
    const p = w.player;
    for (let i = 0; i < 40; i++) {
      const x = p.origin.x;
      const z = p.origin.z;
      w.respawnPlayer();
      expect(Math.hypot(p.origin.x - x, p.origin.z - z)).toBeGreaterThan(50);
      // ...and it is a real spawn: on the ground, at rest, with a full tank.
      expect(p.origin.y).toBeCloseTo(map.terrain.height(p.origin.x, p.origin.z), 5);
      expect(Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z)).toBe(0);
      expect(p.energy).toBe(ENERGY_MAX);
    }
  });

  it('is deterministic', () => {
    const play = (w: World): void => {
      const cmd = emptyCmd();
      for (let i = 0; i < TICK_RATE * 20; i++) {
        cmd.forward = 1;
        cmd.right = i % 200 < 100 ? 1 : -1;
        cmd.ski = i % 500 < 440;
        cmd.boost = i % 300 > 180;
        cmd.attack = i % 40 < 20;
        cmd.pulse = Math.floor(i / 400) % 3 === 1;
        cmd.yaw = w.player.yaw + 0.004;
        cmd.pitch = Math.sin(i * 0.01) * 0.5;
        w.step(cmd);
      }
    };
    const a = new World(buildDuneSea(), 9);
    const b = new World(buildDuneSea(), 9);
    play(a);
    play(b);
    expect(a.player.origin).toEqual(b.player.origin);
    expect(a.player.velocity).toEqual(b.player.velocity);
    expect(a.player.energy).toBe(b.player.energy);
    expect(a.targets.map((t) => [t.pos.x, t.pos.y, t.pos.z, t.health])).toEqual(b.targets.map((t) => [t.pos.x, t.pos.y, t.pos.z, t.health]));
  });

  it('survives random play: finite, above ground, inside the arena', () => {
    for (const seed of [1, 2, 3]) {
      const w = new World(map, seed);
      const t = map.terrain;
      const rng = new Rng(seed * 31);
      const cmd = emptyCmd();
      const p = w.player;
      let yawRate = 0;
      for (let i = 0; i < TICK_RATE * 150; i++) {
        if (i % 30 === 0) {
          cmd.forward = rng.next() < 0.7 ? 1 : rng.next() < 0.5 ? -1 : 0;
          cmd.right = rng.next() < 0.3 ? 1 : rng.next() < 0.5 ? -1 : 0;
          cmd.ski = rng.next() < 0.75;
          cmd.boost = rng.next() < 0.4;
          cmd.attack = rng.next() < 0.5;
          cmd.pulse = rng.int(3) === 1;
          cmd.pitch = rng.next() < 0.3 ? -1.4 : (rng.next() - 0.5) * 1.2;
          yawRate = (rng.next() - 0.5) * 3;
        }
        cmd.yaw += yawRate / TICK_RATE;
        w.step(cmd);
        for (const e of w.events) if (e.type === 'respawn') cmd.yaw = e.yaw;
        w.events.length = 0;
        expect(Number.isFinite(p.origin.x + p.origin.y + p.origin.z + p.velocity.x + p.velocity.y + p.velocity.z)).toBe(true);
        expect(p.origin.y).toBeGreaterThanOrEqual(t.height(p.origin.x, p.origin.z) - 1e-6);
        expect(Math.hypot(p.origin.x, p.origin.z)).toBeLessThan(map.playRadius + 160);
        expect(p.energy).toBeGreaterThanOrEqual(0);
        expect(p.energy).toBeLessThanOrEqual(ENERGY_MAX);
      }
    }
  });
});

describe('the burst', () => {
  it('shoves you the way the movement keys point, then takes fifteen seconds to come back', () => {
    const w = new World(buildDuneSea());
    w.botsShoot = false;
    const p = w.player;
    const cmd = emptyCmd();
    cmd.yaw = 0.7;
    // Straight ahead with no key held.
    cmd.burst = true;
    w.step(cmd);
    const speed = Math.hypot(p.velocity.x, p.velocity.z);
    expect(speed).toBeGreaterThan(BURST_SPEED * 0.9);
    expect(p.velocity.x / speed).toBeCloseTo(-Math.sin(0.7), 1);
    expect(p.velocity.z / speed).toBeCloseTo(-Math.cos(0.7), 1);
    expect(w.events.some((e) => e.type === 'burst')).toBe(true);
    expect(BURST_COOLDOWN).toBe(15);
    // Held down, it does nothing more until it has recovered.
    w.events.length = 0;
    for (let i = 0; i < TICK_RATE * (BURST_COOLDOWN - 0.5); i++) w.step(cmd);
    expect(w.events.some((e) => e.type === 'burst')).toBe(false);
    for (let i = 0; i < TICK_RATE; i++) w.step(cmd);
    expect(w.events.filter((e) => e.type === 'burst').length).toBe(1);

    // To the left with the left key held.
    const w2 = new World(buildDuneSea());
    const c2 = emptyCmd();
    c2.right = -1;
    c2.burst = true;
    w2.step(c2);
    const v = w2.player.velocity;
    expect(v.x).toBeLessThan(-BURST_SPEED * 0.8);
    expect(Math.abs(v.z)).toBeLessThan(BURST_SPEED * 0.4);
  });

  it('throws away the speed you had against it', () => {
    const w = new World(buildDuneSea());
    w.botsShoot = false;
    const p = w.player;
    // Going fast to the right; burst to the left.
    p.velocity.x = 50;
    p.velocity.z = 0;
    const cmd = emptyCmd();
    cmd.right = -1;
    cmd.burst = true;
    w.step(cmd);
    expect(p.velocity.x).toBeLessThan(-BURST_SPEED * 0.8);
    // Going the same way, it still adds to what you have.
    const w2 = new World(buildDuneSea());
    w2.botsShoot = false;
    w2.player.velocity.x = -20;
    w2.step(cmd);
    expect(w2.player.velocity.x).toBeLessThan(-(20 + BURST_SPEED) * 0.9);
  });
});
