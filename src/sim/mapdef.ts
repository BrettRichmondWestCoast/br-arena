import type { TargetDef } from './targets';
import type { Heightfield } from './terrain';
import type { SpawnPoint } from './types';
import type { Vec3 } from './vec';

export type RGB = [number, number, number];

/** A pillar of light used as a landmark (visual only). */
export interface Beacon {
  x: number;
  z: number;
  color: RGB;
  height: number;
  radius: number;
}

export interface MapData {
  name: string;
  /** The ground. */
  terrain: Heightfield;
  /** Radius of the play area about the origin. */
  playRadius: number;
  /** Boosters fade out as you approach this height: the roof of the arena. */
  ceiling: number;
  spawns: SpawnPoint[];
  targets: TargetDef[];
  /** Projectiles leaving this box are removed. */
  boundsMin: Vec3;
  boundsMax: Vec3;
  /**
   * Present on a battle royale map: everyone (the player and every skier in
   * `targets`) starts evenly spaced round a circle of this radius, facing in.
   * In teams the player and the first skiers are one team, the next few the next, and so on.
   */
  royale?: {
    ring: number;
    /** Players per team (1, or left out, for every player for themselves). */
    teamSize?: number;
    /** Where the bowl's rim is, from which the edge closes steadily, and how many seconds that takes (the usual, if left out). */
    rim?: number;
    close?: number;
    /** How front-loaded the closing is (see Zone.curve; steady, if left out). */
    curve?: number;
  };

  // --- lighting and look (consumed by the renderer; the simulation ignores these) ---
  /** Unit vector pointing towards the sun. */
  sunDir: Vec3;
  sunColor: RGB;
  /** Light arriving from the open sky. */
  skyColor: RGB;
  /** Floor of light everywhere, standing in for bounced light. */
  ambientColor: RGB;
  beacons: Beacon[];
}
