// Tunable simulation constants. Distances are in metres, times in seconds.

/** Fixed simulation rate. Rendering interpolates between ticks. */
export const TICK_RATE = 120;
export const TICK_DT = 1 / TICK_RATE;

// --- Movement: skiing and boosting over terrain ------------------------------
/** Ground flatter than this (normal.y) can be stood on and hover-walked over. */
export const MIN_WALK_NORMAL = 0.7;
/** How far above the ground the centre of a player's orb, and so their eye, floats. */
export const GLIDE_HOVER = 2.0;
/**
 * Radius of a player's orb: what shots have to hit, for you and for the bots
 * alike. Big, because everyone here is moving fast and a long way off.
 */
export const GLIDE_RADIUS = 1.3;
export const ENERGY_MAX = 100;

export interface GlideTuning {
  gravity: number;
  /** Top speed under your own power when not skiing. */
  runSpeed: number;
  /** How quickly hover-walking gets up to speed (m/s^2). */
  groundAccel: number;
  /** Friction when touching the ground without skiing. It is also the brake. */
  groundFriction: number;
  /** While skiing you can push yourself along up to this speed... */
  skiPushSpeed: number;
  /** ...briskly on the flat or downhill (m/s^2)... */
  skiStartAccel: number;
  /** ...but only this hard against a slope: too weak to climb. Speed comes from the hills. */
  skiAccel: number;
  /** Carving: sideways acceleration (m/s^2) that turns you without costing speed. */
  skiTurn: number;
  /** Deceleration (m/s^2) from steering against your direction of travel while skiing. */
  skiBrake: number;
  /** Steering in the air without the booster: up to this speed in the steered direction... */
  airPushSpeed: number;
  /** ...at this acceleration (m/s^2). */
  airAccel: number;
  /** Booster: upward acceleration. It has to beat gravity to lift you. */
  boostUp: number;
  /** Booster: sideways acceleration in the direction you are steering... */
  boostLateral: number;
  /** ...which tapers off as you approach this speed in that direction. */
  boostLateralMaxSpeed: number;
  /** Energy per second the booster burns, out of ENERGY_MAX. */
  boostDrain: number;
  /** Energy per second regained once the booster key is released... */
  energyRegen: number;
  /** ...after this long. */
  energyRegenDelay: number;
  /** Energy needed to light the booster from cold. */
  boostMinEnergy: number;
  /** Quadratic drag coefficient: deceleration = drag * speed^2. */
  drag: number;
}

export const TUNING_GLIDE: GlideTuning = {
  gravity: 18,
  runSpeed: 9,
  groundAccel: 70,
  groundFriction: 3,
  skiPushSpeed: 9,
  skiStartAccel: 30,
  skiAccel: 3.5,
  skiTurn: 13,
  skiBrake: 5,
  airPushSpeed: 8,
  airAccel: 8,
  boostUp: 27,
  boostLateral: 13,
  boostLateralMaxSpeed: 30,
  boostDrain: 33,
  energyRegen: 15,
  energyRegenDelay: 0.35,
  boostMinEnergy: 6,
  drag: 0.00012,
};

// --- Damage ----------------------------------------------------------------
export const PLAYER_MAX_HEALTH = 100;
/** Velocity (m/s) added per point of knockback. */
export const KNOCKBACK_PER_POINT = 0.15625;
export const SELF_DAMAGE_SCALE = 0.5;
/** Seconds without taking damage before health regenerates (training convenience). */
export const HEALTH_REGEN_DELAY = 3;
export const HEALTH_REGEN_RATE = 25;

// --- Weapons ---------------------------------------------------------------
export const WEAPON_DROP_TIME = 0.06;
export const WEAPON_RAISE_TIME = 0.09;
/** Projectiles start this far in front of the eye. */
export const MUZZLE_FORWARD = 0.4375;
