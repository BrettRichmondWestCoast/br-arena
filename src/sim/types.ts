import type { Vec3 } from './vec';

// --- Weapons ---------------------------------------------------------------
export const W_ROCKET = 0;
export const W_ORB = 1;
export const W_LASER = 2;
export const WEAPON_COUNT = 3;
export type WeaponId = 0 | 1 | 2;

/** In place of a target id: the player fired this shot, or did this damage. */
export const PLAYER = -1;
/** In place of either: nobody did (the ground gave way, say). */
export const NOBODY = -2;

// --- Modes -----------------------------------------------------------------
/**
 * deathmatch - the open arena: practice targets, bots, and you come back whenever you are shot down
 * royale     - everyone starts on the rim, the ground falls away from the outside in, last one standing wins
 */
export type GameMode = 'deathmatch' | 'royale';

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
  /** Space: slide over the ground with no friction. */
  ski: boolean;
  /** Shift: fire the booster. */
  boost: boolean;
  attack: boolean;
  /** The weapon the player wants to be holding. */
  weapon: WeaponId;
  /** View angles in radians. */
  yaw: number;
  pitch: number;
}

export function emptyCmd(): UserCmd {
  return { forward: 0, right: 0, ski: false, boost: false, attack: false, weapon: W_ROCKET, yaw: 0, pitch: 0 };
}

// --- Player ----------------------------------------------------------------

export interface PlayerState {
  /** Where the player touches (or would touch) the ground. The orb, and the eye, float GLIDE_HOVER above it. */
  origin: Vec3;
  velocity: Vec3;
  yaw: number;
  pitch: number;
  onGround: boolean;
  groundNormal: Vec3;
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
  /** Something outside the movement code shoved this body since its last tick. */
  jolted: boolean;

  weapon: WeaponId;
  weaponState: WeaponState;
  /** Weapon being switched to while dropping. */
  pendingWeapon: WeaponId;
  /** Time left in the current drop/raise phase. */
  switchTime: number;
  /** Time until the next shot is allowed (shared across weapons). */
  refireTime: number;

  health: number;
  /**
   * The most health they can have just now: more than the usual after hurting
   * other players, and back down towards it on being hurt.
   */
  maxHealth: number;
  /** Simulation time of the last damage taken. */
  lastDamageTime: number;
  /** False once knocked out of a battle royale for good: a spectator from then on. */
  alive: boolean;
  /** Battle royale: extra lives in hand. */
  lives: number;
}

// --- Map entities ------------------------------------------------------------

export interface SpawnPoint {
  pos: Vec3;
  yaw: number;
}

// --- Events ----------------------------------------------------------------
// The simulation reports what happened; rendering, audio and the HUD react.

export type GameEvent =
  | { type: 'land'; speed: number }
  | { type: 'weaponSwitch'; weapon: WeaponId }
  | {
      type: 'fire';
      weapon: WeaponId;
      projId: number;
      /** Who fired: PLAYER, or the id of a target. */
      owner: number;
      pos: Vec3;
      dir: Vec3;
    }
  | {
      type: 'impact';
      weapon: WeaponId;
      projId: number;
      owner: number;
      pos: Vec3;
      normal: Vec3;
      /** Hit an orb (a target, or the player) rather than the ground. */
      direct: boolean;
    }
  | { type: 'projectileExpired'; projId: number }
  | {
      type: 'hit';
      weapon: WeaponId;
      targetId: number;
      /** Who did it: PLAYER, or the id of another target. */
      attacker: number;
      damage: number;
      pos: Vec3;
      killed: boolean;
      splash: boolean;
    }
  | { type: 'targetSpawn'; targetId: number }
  | {
      type: 'playerDamage';
      damage: number;
      /** Who did it: PLAYER for your own splash, otherwise the id of a target. */
      attacker: number;
      weapon: WeaponId;
      /** Where the shot was fired from. */
      from: Vec3;
    }
  | {
      type: 'playerDeath';
      /** PLAYER (your own blast), the id of a target, or NOBODY. */
      attacker: number;
      /** Went over the edge rather than being shot down. */
      fell: boolean;
      /** Battle royale: that was the last life. */
      eliminated: boolean;
    }
  | { type: 'respawn'; yaw: number }
  // --- battle royale ---
  | {
      /** Somebody was shot down or fell: `killer` and `victim` are PLAYER or target ids (the killer may be NOBODY). */
      type: 'kill';
      killer: number;
      victim: number;
      fell: boolean;
      /** The victim had no lives left and is out of the match. */
      eliminated: boolean;
    }
  | {
      /** The edge of the ground started moving in, or came to rest. */
      type: 'zone';
      shrinking: boolean;
      phase: number;
      /** Where the edge is headed (while shrinking) or will head next. */
      to: number;
    }
  | {
      /** The player's match is decided: out, or the last one standing. */
      type: 'royaleOver';
      won: boolean;
      place: number;
      of: number;
    };
