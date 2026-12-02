// What a match is made of, said once, so that the two ends of an online
// match (and the single-player game) all build exactly the same one.

import { ENERGY_MAX } from '../sim/constants';
import type { MapData } from '../sim/mapdef';
import { buildDuneSea } from '../sim/maps/duneSea';
import type { Heightfield } from '../sim/terrain';
import { type GameMode, teamGame } from '../sim/types';
import type { World } from '../sim/world';
import type { Tuning } from '../ui/settings';

/** How much faster than the solo game's the team game's ground falls away. */
export const TEAMS_PACE = 1.6;

/** Hand a world the numbers that are the Tuning tab's to give. */
export function applyTuning(world: World, t: Tuning): void {
  const [blast, pulse] = world.weapons;
  const g = world.glide;
  g.gravity = t.gravity;
  g.boostUp = t.boostPower;
  g.boostDrain = ENERGY_MAX / t.boostTime;
  g.energyRegen = ENERGY_MAX / t.refillTime;
  g.runSpeed = t.runSpeed;
  g.skiPushSpeed = t.runSpeed;
  g.skiTurn = t.carve;
  g.airStrafeAccel = t.airStrafe;
  world.knockbackScale = t.knockback;
  world.targetSpeed = t.targetSpeed;
  world.botAccuracy = t.botAim;
  world.botDamage = t.botDamage;
  world.healthRegen = t.healthRegen;
  world.healthGain = t.healthGain;
  // (The team game's pit is half as big again, and would otherwise take that much longer to close.)
  world.zonePace = t.zonePace * (teamGame(world.mode) ? TEAMS_PACE : 1);
  blast.speed = t.blastSpeed;
  blast.refire = t.blastRefire;
  blast.splashRadius = t.blastSplash;
  blast.inherit = t.inherit;
  blast.range = t.blastRange;
  blast.drop = t.blastDrop;
  pulse.speed = t.pulseSpeed;
  pulse.refire = t.pulseRefire;
  pulse.inherit = t.inherit;
  pulse.range = t.pulseRange;
  pulse.drop = t.pulseDrop;
  world.pulseHeatTime = t.pulseHeat;
  world.pulseCoolTime = t.pulseCool;
}

/**
 * The map an online match is played on: this kind of game, on this ground, with this many skiers
 * besides the first player. `fill`: they are bots until a person takes one over; otherwise they
 * are seats for people and nothing else is about.
 */
export function netMap(mode: GameMode, terrain: Heightfield, bots: number, fill: boolean): MapData {
  if (mode !== 'deathmatch') {
    const map = buildDuneSea(mode, terrain, bots);
    // (A team game with nobody but the people: a seat for each of them, in whole teams, and no more.)
    return fill || !teamGame(mode) ? map : { ...map, targets: map.targets.slice(0, bots) };
  }
  const map = buildDuneSea('deathmatch', terrain);
  if (fill) return map;
  // Just the people: no bots, and nothing drifting about to shoot at either.
  return { ...map, targets: map.targets.filter((t) => t.kind === 'skier').slice(0, bots) };
}
