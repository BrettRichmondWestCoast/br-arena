import type { Vec3 } from './vec';

// --- Weapons ---------------------------------------------------------------
export const W_ROCKET = 0;
export const W_ORB = 1;
export const W_LASER = 2;
export const WEAPON_COUNT = 3;
export type WeaponId = 0 | 1 | 2;

export const WS_READY = 0;
export const WS_DROPPING = 1;
export const WS_RAISING = 2;
export type WeaponState = 0 | 1 | 2;

// --- Input -----------------------------------------------------------------

/**
 * One tick of player input. This is the only thing that drives the player
 * simulation, which is what will let the same code run as client-side
 * prediction and as the server's authoritative step.
 */
export interface UserCmd {
  /** -1..1, positive is forwards. */
  forward: number;
  /** -1..1, positive is to the right. */
  right: number;
  /** Space. Jump in arena movement; ski (slide without friction) when gliding. */
  jump: boolean;
  /** Shift. Crouch in arena movement; fire the booster when gliding. */
  duck: boolean;
  attack: boolean;
  /** The weapon the player wants to be holding. */
  weapon: WeaponId;
  /** View angles in radians. */
  yaw: number;
  pitch: number;
}

export function emptyCmd(): UserCmd {
  return { forward: 0, right: 0, jump: false, duck: false, attack: false, weapon: W_ROCKET, yaw: 0, pitch: 0 };
}

// --- Player ----------------------------------------------------------------

export interface PlayerState {
  /** Position of the feet (bottom centre of the hull). */
  origin: Vec3;
  velocity: Vec3;
  yaw: number;
  pitch: number;
  /** Standing on a walkable surface. */
  onGround: boolean;
  /** Touching a surface below, walkable or not. */
  groundPlane: boolean;
  groundNormal: Vec3;
  ducked: boolean;
  /** Jump was down last tick (only matters with auto-hop off). */
  jumpHeld: boolean;
  /** While > 0, ground friction is suspended so knockback carries. */
  knockbackTime: number;
  /** Jump pad touched last tick, or -1. */
  padId: number;

  weapon: WeaponId;
  weaponState: WeaponState;
  /** Weapon being switched to while dropping. */
  pendingWeapon: WeaponId;
  /** Time left in the current drop/raise phase. */
  switchTime: number;
  /** Time until the next shot is allowed (shared across weapons). */
  refireTime: number;

  health: number;
  /** Simulation time of the last damage taken. */
  lastDamageTime: number;

  // --- glide movement only ---
  /** Booster energy, 0..ENERGY_MAX. */
  energy: number;
  /** Time left before energy starts to come back. */
  energyDelay: number;
  /** The booster is firing this tick. */
  boosting: boolean;
  /** Sliding on the ground with the ski key held. */
  skiing: boolean;
  /** Past the edge of the play area and being pushed back. */
  outOfBounds: boolean;
}

// --- Map entities ------------------------------------------------------------

export interface JumpPad {
  id: number;
  /** Trigger volume. */
  min: Vec3;
  max: Vec3;
  /** Where the launch starts (centre of the pad surface). */
  from: Vec3;
  /** Where an untouched launch lands. */
  target: Vec3;
  /** Height the arc peaks at. */
  apex: number;
  /** Launch velocity, derived from the above and gravity. */
  velocity: Vec3;
}

export interface SpawnPoint {
  pos: Vec3;
  yaw: number;
}

export interface PointLight {
  pos: Vec3;
  color: [number, number, number];
  intensity: number;
  radius: number;
}

// --- Events ----------------------------------------------------------------
// The simulation reports what happened; rendering, audio and the HUD react.

export type GameEvent =
  | { type: 'jump' }
  | { type: 'land'; speed: number }
  | { type: 'step'; height: number }
  | { type: 'jumppad'; padId: number }
  | { type: 'weaponSwitch'; weapon: WeaponId }
  | { type: 'fire'; weapon: WeaponId; projId: number; pos: Vec3; dir: Vec3 }
  | {
      type: 'impact';
      weapon: WeaponId;
      projId: number;
      pos: Vec3;
      normal: Vec3;
      /** Hit a target directly rather than the world. */
      direct: boolean;
      mat: string | null;
    }
  | { type: 'projectileExpired'; projId: number }
  | {
      type: 'hit';
      weapon: WeaponId;
      targetId: number;
      damage: number;
      pos: Vec3;
      killed: boolean;
      splash: boolean;
    }
  | { type: 'targetSpawn'; targetId: number }
  | { type: 'selfDamage'; damage: number; dir: Vec3 }
  | { type: 'respawn'; yaw: number };
