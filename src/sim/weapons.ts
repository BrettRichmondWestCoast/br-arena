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
  /**
   * A shot does its full damage out to this distance from where it was
   * fired, then less with every metre...
   */
  range: number;
  /** ...down to this fraction of it at FALLOFF_SPAN times that distance, and beyond. */
  minDamage: number;
  /** Signature colour for effects and UI. */
  color: number;
}

/** Damage has finished falling off at this many times a weapon's full-damage range. */
export const FALLOFF_SPAN = 3;

/** The fraction of its damage a shot still does after travelling `distance` metres. */
export function damageAt(def: Pick<WeaponDef, 'range' | 'minDamage'>, distance: number): number {
  if (distance <= def.range) return 1;
  const k = (distance - def.range) / (def.range * (FALLOFF_SPAN - 1));
  return k >= 1 ? def.minDamage : 1 - (1 - def.minDamage) * k;
}

/**
 * Stock weapon definitions. Each World takes its own copy (so they can be
 * re-tuned per match); use `world.weapons` for anything gameplay-related.
 *
 * Everything here happens fast and far apart, so shots are quick, and the
 * orbs carry half of the shooter's own velocity. Each weapon has a distance
 * it is good out to: the lance furthest, then the blast, then the repeater.
 */
export const WEAPONS: readonly Readonly<WeaponDef>[] = [
  {
    // A slow, heavy ball of light that bursts with a big splash. Aim at the
    // ground where targets are going to be.
    id: W_ROCKET,
    name: 'Blast Orb',
    refire: 1.0,
    speed: 150,
    damage: 100,
    splashDamage: 100,
    splashRadius: 10,
    hitRadius: 0.3,
    lifetime: 8,
    inherit: 0.5,
    range: 140,
    minDamage: 0.4,
    color: 0xff7a2a,
  },
  {
    // Rapid stream of small, quick orbs: rewards tracking.
    id: W_ORB,
    name: 'Pulse Repeater',
    refire: 0.1,
    speed: 200,
    damage: 20,
    splashDamage: 15,
    splashRadius: 0.9,
    hitRadius: 0.25,
    lifetime: 3,
    inherit: 0.5,
    range: 60,
    minDamage: 0.3,
    color: 0x3fe8ff,
  },
  {
    // One very fast bolt with a long cooldown: the precision weapon. It goes
    // exactly where the crosshair is, with none of the shooter's velocity.
    id: W_LASER,
    name: 'Light Lance',
    refire: 1.5,
    speed: 700,
    damage: 100,
    splashDamage: 0,
    splashRadius: 0,
    hitRadius: 0.2,
    lifetime: 2.4,
    inherit: 0,
    range: 350,
    minDamage: 0.4,
    color: 0xff3df2,
  },
];
