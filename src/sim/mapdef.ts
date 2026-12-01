import type { Brush } from './collision';
import type { TargetDef } from './targets';
import type { JumpPad, PointLight, SpawnPoint } from './types';
import type { Vec3 } from './vec';

export type RGB = [number, number, number];

export interface MapData {
  name: string;
  brushes: Brush[];
  jumpPads: JumpPad[];
  spawns: SpawnPoint[];
  targets: TargetDef[];
  /** Falling below this height respawns you. */
  killY: number;
  /** Projectiles leaving this box are removed. */
  boundsMin: Vec3;
  boundsMax: Vec3;

  // --- lighting (consumed by the renderer's bake; the simulation ignores it) ---
  lights: PointLight[];
  /** Unit vector pointing towards the sun. */
  sunDir: Vec3;
  sunColor: RGB;
  /** Light arriving from the open sky. */
  skyColor: RGB;
  /** Floor of light everywhere, standing in for bounced light. */
  ambientColor: RGB;
}
