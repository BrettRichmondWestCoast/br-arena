import { U } from './constants';
import { W_LASER, W_ORB, W_ROCKET, type WeaponId } from './types';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  /** Seconds between shots. */
  refire: number;
  /** Projectile speed, m/s. */
  speed: number;
  /** Damage on a direct hit. */
  damage: number;
  /** Maximum splash damage, falling off linearly to zero at splashRadius. */
  splashDamage: number;
  splashRadius: number;
  /**
   * Projectile radius when testing against targets. World collision always
   * uses a point so shots never snag on corners you are peeking around.
   */
  hitRadius: number;
  /** Seconds before an unexploded projectile is removed. */
  lifetime: number;
  /**
   * Fraction of the shooter's velocity added to the projectile. Zero keeps
   * shots exactly on the crosshair; at skiing speeds some inheritance is what
   * stops you outrunning your own shots.
   */
  inherit: number;
  /** Signature colour for effects and UI. */
  color: number;
}

/**
 * Stock weapon definitions. Each World takes its own copy (so they can be
 * re-tuned per match); use `world.weapons` for anything gameplay-related.
 */
export const WEAPONS: readonly Readonly<WeaponDef>[] = [
  {
    // A slow, heavy ball of light that bursts with a big splash. Aim at the
    // ground where targets are going to be.
    id: W_ROCKET,
    name: 'Blast Orb',
    refire: 0.8,
    speed: 1000 * U,
    damage: 100,
    splashDamage: 100,
    splashRadius: 120 * U,
    hitRadius: 0.1,
    lifetime: 10,
    inherit: 0,
    color: 0xff7a2a,
  },
  {
    // Rapid stream of small, quick orbs: rewards tracking.
    id: W_ORB,
    name: 'Pulse Repeater',
    refire: 0.1,
    speed: 2400 * U,
    damage: 20,
    splashDamage: 15,
    splashRadius: 20 * U,
    hitRadius: 0.15,
    lifetime: 4,
    inherit: 0,
    color: 0x3fe8ff,
  },
  {
    // Near-instant beam with a long cooldown: the precision weapon.
    id: W_LASER,
    name: 'Light Lance',
    refire: 1.5,
    speed: 9000 * U,
    damage: 100,
    splashDamage: 0,
    splashRadius: 0,
    hitRadius: 0.05,
    lifetime: 2,
    inherit: 0,
    color: 0xff3df2,
  },
];
