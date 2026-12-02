import type { Vec3 } from './vec';

// --- Weapons ---------------------------------------------------------------
export const W_ROCKET = 0;
export const W_ORB = 1;
export const WEAPON_COUNT = 2;
export type WeaponId = 0 | 1;

/** In place of a target id: the player fired this shot, or did this damage. */
export const PLAYER = -1;
/** In place of either: nobody did (the ground gave way, say). */
export const NOBODY = -2;

// --- Pickups ---------------------------------------------------------------
/**
 * health - raises maximum health by a hundred, and fills it
 * damage - double damage for a while
 */
export type PickupKind = 'health' | 'damage';

// --- Modes -----------------------------------------------------------------
/**
 * deathmatch - the open arena: practice targets, bots, and you come back whenever you are shot down
 * royale     - everyone starts on the rim, the ground falls away from the outside in, last one standing wins
 * teams      - a battle royale in teams of three, each sharing one pool of health and one stock of lives
 */
export type GameMode = 'deathmatch' | 'royale' | 'teams' | 'duos';

/** The team games: threes ('teams') and twos ('duos'). */
export const teamGame = (mode: GameMode): boolean => mode === 'teams' || mode === 'duos';
/** How many to a team in each kind of game. */
export const teamSizeOf = (mode: GameMode): number => (mode === 'teams' ? 3 : mode === 'duos' ? 2 : 1);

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
  /** Left button: fire the blast orb. */
  attack: boolean;
  /** Right button: fire the pulse repeater. */
  pulse: boolean;
  /** Shift: the burst, a shove in the direction being steered (straight ahead if none). */
  burst: boolean;
  /** View angles in radians. */
  yaw: number;
  pitch: number;
}

export function emptyCmd(): UserCmd {
  return { forward: 0, right: 0, ski: false, boost: false, attack: false, pulse: false, burst: false, yaw: 0, pitch: 0 };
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

  /** Time until each weapon may fire again. Both are always to hand: one on each mouse button. */
  refire: [number, number];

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
  /** Shot down (or fallen) and waiting to come back, which happens at `respawnAt`. */
  down: boolean;
  respawnAt: number;
  /** Simulation time until which their shots do double damage (a pickup). */
  damageUntil: number;
  /** Battle royale: extra lives in hand (in teams, the team's shared stock of them). */
  lives: number;
  /** Simulation time at which the burst is ready again. */
  burstAt: number;
  /** How hot the repeater is, 0 (cold) to 1 (too hot to fire), and whether it has overheated and is cooling off. */
  heat: number;
  overheated: boolean;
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
  | {
      type: 'fire';
      weapon: WeaponId;
      projId: number;
      /** Who fired: PLAYER, or the id of a target. */
      owner: number;
      pos: Vec3;
      dir: Vec3;
      /** How it is moving as it leaves. */
      vel: Vec3;
      /** Seconds of its flight already behind it, when it was started late for a far-off player (see World.lag). */
      lead?: number;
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
  /** The player used their burst. */
  | { type: 'burst' }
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
  /** Things to pick up have started to fall from the sky: how many of each. */
  | { type: 'drop'; health: number; damage: number }
  /** Somebody (PLAYER or a target id) reached one. */
  | { type: 'pickup'; kind: PickupKind; who: number; pos: Vec3 }
  /**
   * Teams: a whole team's shared health ran out. `team` and `by` are team
   * ids (`by` is -1 when nobody did it); the player's team is 0.
   */
  | { type: 'teamDown'; team: number; by: number; fell: boolean; eliminated: boolean }
  /**
   * A player other than the first (a person at the controls of a target: see
   * World.setHuman) has had their match decided, as `royaleOver` says for the first.
   */
  | { type: 'humanOver'; id: number; won: boolean; place: number; of: number }
  /** The ground has started to fall away. */
  | { type: 'zone' }
  /** The most spare lives anyone may hold has dropped (it does as the match goes on). */
  | { type: 'lifeCap'; cap: number }
  | {
      /** The player's match is decided: out, or the last one standing. */
      type: 'royaleOver';
      won: boolean;
      place: number;
      of: number;
    };
