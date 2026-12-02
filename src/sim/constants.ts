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
export const GLIDE_RADIUS = 1.6;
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
  /**
   * Air strafing, as in Quake: in the air you are pushed towards where you
   * are steering whenever your speed in that direction is under this small
   * amount...
   */
  airStrafeSpeed: number;
  /** ...this hard (m/s^2). Strafe and turn the view together and your path bends round with it. */
  airStrafeAccel: number;
  /** Booster: upward acceleration. It has to beat gravity to lift you. */
  boostUp: number;
  /**
   * The booster is for climbing, not for flying: it gives its full lift only
   * within `boostNear` metres of the ground, and by `boostFar` metres up it
   * is down to `boostHigh` times gravity, which is not enough to stay there.
   */
  boostNear: number;
  boostFar: number;
  boostHigh: number;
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

// (Everything here was made a quarter faster at once: speeds by 1.25, and accelerations by 1.25 squared,
// so that the same slopes and jumps are the same shapes, covered in four fifths of the time.)
export const TUNING_GLIDE: GlideTuning = {
  gravity: 28,
  runSpeed: 22.5,
  groundAccel: 110,
  groundFriction: 3.75,
  skiPushSpeed: 22.5,
  skiStartAccel: 47,
  skiAccel: 4.4,
  skiTurn: 32,
  skiBrake: 6.25,
  airPushSpeed: 10,
  airAccel: 12.5,
  airStrafeSpeed: 1.9,
  airStrafeAccel: 110,
  boostUp: 47,
  boostNear: 3,
  boostFar: 14,
  boostHigh: 0.5,
  boostLateral: 20,
  boostLateralMaxSpeed: 37.5,
  boostDrain: 33,
  energyRegen: 15,
  energyRegenDelay: 0.35,
  boostMinEnergy: 6,
  drag: 0.00012,
};

// --- Damage and health ---------------------------------------------------------
/** What every player starts with, and what their maximum settles back to. */
export const PLAYER_MAX_HEALTH = 200;
/** Velocity (m/s) added per point of knockback. */
export const KNOCKBACK_PER_POINT = 0.1953125;
export const SELF_DAMAGE_SCALE = 0.5;
/** Health comes back all the time, but only at a trickle (points per second). */
export const HEALTH_REGEN_RATE = 1;
/** Hurting another player raises your maximum health by this fraction of the damage done... */
export const MAX_HEALTH_GAIN = 0.05;
/** ...to at most this much over the usual maximum... */
export const MAX_HEALTH_BONUS = 100;
/** ...and being hurt yourself takes it back down, by this fraction of the damage taken. */
export const MAX_HEALTH_LOSS = 0.25;

// --- Battle royale -------------------------------------------------------------
/**
 * Extra lives everyone starts a match with, and the most that can be banked:
 * three to begin with, one fewer as each third of the ground goes.
 */
export const ROYALE_START_LIVES = 1;
export const ROYALE_MAX_LIVES = 3;
/**
 * Teams keep their lives in one pool: this many to start with (one each), and
 * at most this many, a limit that comes down as the ground goes just as the solo one does.
 */
export const TEAM_START_LIVES = 3;
export const TEAM_MAX_LIVES = 5;

// --- The repeater's heat ------------------------------------------------------
/** Held down, the repeater fires for this long before it overheats... */
export const PULSE_HEAT_TIME = 3;
/** ...and then will not fire at all until it has cooled right down, which takes this long. */
export const PULSE_COOL_TIME = 4;

// --- The burst ---------------------------------------------------------------
/** A shove in whatever direction you are steering: this much speed, at once... */
export const BURST_SPEED = 40;
/** ...and then this long before the next. */
export const BURST_COOLDOWN = 15;
/** Deathmatch: the first to this many kills wins. */
export const DEATHMATCH_SCORE = 20;

// --- Weapons ---------------------------------------------------------------
/** Projectiles start this far in front of the eye. */
export const MUZZLE_FORWARD = 0.4375;

// --- Pickups -----------------------------------------------------------------
/** A batch falls from the sky this often (seconds, somewhere between the two)... */
export const DROP_INTERVAL_MIN = 90;
export const DROP_INTERVAL_MAX = 120;
/** ...of one pickup for every this many players still in it (at least one): few enough to be fought over. */
export const PLAYERS_PER_DROP = 4;
/** They appear this far up and come down at this speed, to hang this far above the sand. */
export const DROP_HEIGHT = 320;
export const DROP_FALL_SPEED = 32;
export const DROP_HOVER = 2.5;
/** Getting this close to one takes it. */
export const PICKUP_REACH = 5;
/** What they give: this much more maximum health (and that much health with it)... */
export const PICKUP_HEALTH = 100;
/** ...or shots that do this many times the damage, for this long. */
export const PICKUP_DAMAGE_FACTOR = 2;
export const PICKUP_DAMAGE_TIME = 15;
/** Shooting someone down gives the killer this much health back, up to their maximum. */
export const KILL_HEAL = 75;
/** How many to a team, in the team mode. */
export const TEAM_SIZE = 3;
/** How long anyone shot down waits before coming back. */
export const RESPAWN_DELAY = 5;
