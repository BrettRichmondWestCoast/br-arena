import { describe, expect, it } from 'vitest';
import { MASK_PLAYER, Trace } from '../src/sim/collision';
import { TICK_RATE, TUNING_AIR_CONTROL, TUNING_CLASSIC } from '../src/sim/constants';
import { buildTrainingArena } from '../src/sim/maps/trainingArena';
import { playerMaxs, playerMins } from '../src/sim/pmove';
import { Rng } from '../src/sim/rng';
import { emptyCmd } from '../src/sim/types';
import { World } from '../src/sim/world';

// Throw random input at the real arena for a long time and check the things
// that must never happen: getting embedded in geometry, falling through the
// floor, or the state going non-finite.
describe('movement stress', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`random play, seed ${seed}`, () => {
      const map = buildTrainingArena();
      const world = new World(map, seed);
      world.tuning = seed % 2 ? TUNING_AIR_CONTROL : TUNING_CLASSIC;
      const rng = new Rng(seed * 7919);
      const cmd = emptyCmd();
      const tr = new Trace();
      const p = world.player;
      let stuckTicks = 0;
      let respawns = 0;
      let yawRate = 0;
      let pitchTarget = 0;

      for (let i = 0; i < TICK_RATE * 180; i++) {
        // Change what we're doing every so often.
        if (i % 20 === 0) {
          const r = rng.next();
          cmd.forward = r < 0.6 ? 1 : r < 0.75 ? -1 : 0;
          const s = rng.next();
          cmd.right = s < 0.3 ? 1 : s < 0.6 ? -1 : 0;
          cmd.jump = rng.next() < 0.55;
          cmd.duck = rng.next() < 0.1;
          cmd.attack = rng.next() < 0.5;
          cmd.weapon = rng.int(3) as 0 | 1 | 2;
          yawRate = (rng.next() - 0.5) * 6;
          // Often look at the floor so rockets and orbs throw us around.
          pitchTarget = rng.next() < 0.4 ? -1.2 - rng.next() * 0.35 : (rng.next() - 0.5) * 1.6;
        }
        cmd.yaw += yawRate / TICK_RATE;
        cmd.pitch += (pitchTarget - cmd.pitch) * 0.05;

        world.step(cmd);
        for (const e of world.events) {
          if (e.type === 'respawn') {
            respawns++;
            cmd.yaw = e.yaw;
          }
        }
        world.events.length = 0;

        expect(Number.isFinite(p.origin.x + p.origin.y + p.origin.z), `finite position at tick ${i}`).toBe(true);
        expect(Number.isFinite(p.velocity.x + p.velocity.y + p.velocity.z), `finite velocity at tick ${i}`).toBe(true);

        world.col.traceBox(tr, p.origin, p.origin, playerMins(), playerMaxs(p.ducked), MASK_PLAYER);
        if (tr.startSolid) stuckTicks++;

        // Inside the arena walls we must be standing on or above something.
        const inside = Math.abs(p.origin.x) < 33.5 && Math.abs(p.origin.z) < 25.5;
        if (inside) expect(p.origin.y, `fell through the floor at tick ${i} (${p.origin.x}, ${p.origin.z})`).toBeGreaterThan(-0.01);
      }

      expect(stuckTicks, 'ticks spent embedded in geometry').toBe(0);
      // Blowing yourself up now and then is expected; constant respawning is not.
      expect(respawns).toBeLessThan(120);
    });
  }
});
