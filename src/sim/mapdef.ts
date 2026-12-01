import type { Brush } from './collision';
import type { TargetDef } from './targets';
import type { Heightfield } from './terrain';
import type { JumpPad, PointLight, SpawnPoint } from './types';
import type { Vec3 } from './vec';
import type { WeaponDef } from './weapons';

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
  id: string;
  name: string;
  /**
   * How players move here: 'arena' is run-and-jump inside brush geometry,
   * 'glide' is skiing and boosting over terrain.
   */
  movement: 'arena' | 'glide';
  brushes: Brush[];
  /** Ground surface, for glide maps. */
  terrain: Heightfield | null;
  /** Glide maps: radius of the play area about the origin. */
  playRadius: number;
  jumpPads: JumpPad[];
  spawns: SpawnPoint[];
  targets: TargetDef[];
  /** Per-weapon adjustments to the stock definitions, indexed by weapon id. */
  weapons: Partial<WeaponDef>[];
  /** Falling below this height respawns you. */
  killY: number;
  /** Projectiles leaving this box are removed. */
  boundsMin: Vec3;
  boundsMax: Vec3;

  // --- lighting and look (consumed by the renderer; the simulation ignores these) ---
  lights: PointLight[];
  /** Unit vector pointing towards the sun. */
  sunDir: Vec3;
  sunColor: RGB;
  /** Light arriving from the open sky. */
  skyColor: RGB;
  /** Floor of light everywhere, standing in for bounced light. */
  ambientColor: RGB;
  sky: 'day' | 'dusk';
  beacons: Beacon[];
}
