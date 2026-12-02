// What a match is made of, said once, so that the two ends of an online
// match (and the single-player game) all build exactly the same one.

import { ENERGY_MAX } from '../sim/constants';
import type { World } from '../sim/world';
import type { Tuning } from '../ui/settings';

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
  world.zonePace = t.zonePace;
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
