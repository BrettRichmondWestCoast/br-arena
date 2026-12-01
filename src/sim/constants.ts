// Tunable simulation constants.
//
// Movement numbers are the classic arena-shooter values, authored in "Quake
// units" (roughly 1 unit = 1 inch, 32 units = 1 metre) and converted to
// metres here, so they can be compared directly against familiar references
// while the world itself is built in metres.

/** Metres per Quake unit. */
export const U = 1 / 32;

/** Fixed simulation rate. Rendering interpolates between ticks. */
export const TICK_RATE = 120;
export const TICK_DT = 1 / TICK_RATE;

// --- Player hull -----------------------------------------------------------
export const PLAYER_HALF_WIDTH = 15 * U;
export const PLAYER_HEIGHT = 56 * U;
export const PLAYER_DUCK_HEIGHT = 40 * U;
export const EYE_HEIGHT = 50 * U;
export const EYE_HEIGHT_DUCKED = 36 * U;

// --- Movement --------------------------------------------------------------
export const GRAVITY = 800 * U;
export const MOVE_SPEED = 320 * U;
export const JUMP_VELOCITY = 270 * U;
export const STOP_SPEED = 100 * U;
export const DUCK_SPEED_SCALE = 0.5;
export const STEP_SIZE = 18 * U;
/** Surfaces flatter than this (normal.y) can be walked on. */
export const MIN_WALK_NORMAL = 0.7;
export const OVERCLIP = 1.001;

export interface MoveTuning {
  gravity: number;
  /** Ground run speed, and the wish speed used for air acceleration. */
  moveSpeed: number;
  jumpVelocity: number;
  groundAccel: number;
  groundFriction: number;
  airAccel: number;
  /** 0 disables air control entirely (classic behaviour). */
  airControl: number;
  /** Deceleration when pushing against your air velocity. */
  airStopAccel: number;
  /** Acceleration when holding only a strafe key in the air... */
  airStrafeAccel: number;
  /** ...capped to this wish speed, which is what makes it a sharp turn rather than a speed gain. */
  airStrafeWishSpeed: number;
}

/** Classic: no steering in the air beyond strafe-jump acceleration. */
export const TUNING_CLASSIC: MoveTuning = {
  gravity: GRAVITY,
  moveSpeed: MOVE_SPEED,
  jumpVelocity: JUMP_VELOCITY,
  groundAccel: 10,
  groundFriction: 6,
  airAccel: 1,
  airControl: 0,
  airStopAccel: 1,
  airStrafeAccel: 1,
  airStrafeWishSpeed: Infinity,
};

/** Air-control style: snappier ground movement and steerable jumps. */
export const TUNING_AIR_CONTROL: MoveTuning = {
  gravity: GRAVITY,
  moveSpeed: MOVE_SPEED,
  jumpVelocity: JUMP_VELOCITY,
  groundAccel: 15,
  groundFriction: 8,
  airAccel: 1,
  airControl: 150,
  airStopAccel: 2.5,
  airStrafeAccel: 70,
  airStrafeWishSpeed: 30 * U,
};

// --- Glide movement (skiing and boosting over terrain) -----------------------
/** How far above the ground a gliding player's orb, and so their eye, floats. */
export const GLIDE_HOVER = 1.4;
/** Collision radius of a gliding player's orb. */
export const GLIDE_RADIUS = 0.6;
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
/** Velocity added per point of knockback (Quake: 1000 / mass 200 = 5 units/s). */
export const KNOCKBACK_PER_POINT = 5 * U;
export const SELF_DAMAGE_SCALE = 0.5;
/** Seconds without taking damage before health regenerates (training convenience). */
export const HEALTH_REGEN_DELAY = 3;
export const HEALTH_REGEN_RATE = 25;

// --- Weapons ---------------------------------------------------------------
export const WEAPON_DROP_TIME = 0.06;
export const WEAPON_RAISE_TIME = 0.09;
/** Projectiles start this far in front of the eye. */
export const MUZZLE_FORWARD = 14 * U;
