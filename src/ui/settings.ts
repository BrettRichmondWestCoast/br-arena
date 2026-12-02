// Player-adjustable options, persisted in localStorage.

import { cleanName } from '../net/protocol';
import type { GameMode } from '../sim/types';

export type CrosshairStyle = 'cross' | 'dot' | 'circle';

/**
 * Gameplay numbers that can be adjusted live from the menu. Speeds are in
 * metres per second, distances in metres, times in seconds.
 */
export interface Tuning {
  gravity: number;
  /** Upward acceleration of the booster (m/s^2). It must exceed gravity to lift you. */
  boostPower: number;
  /** Seconds of continuous boost in a full tank. */
  boostTime: number;
  /** Seconds to refill an empty tank. */
  refillTime: number;
  /** Hover-walk speed when not skiing. */
  runSpeed: number;
  /** How hard you can carve while skiing (m/s^2 of sideways acceleration). */
  carve: number;
  /** How hard air strafing pushes (m/s^2): how sharply you can turn in the air. */
  airStrafe: number;
  /** Multiplier on knockback you receive (blast jumps). */
  knockback: number;
  blastSpeed: number;
  blastRefire: number;
  blastSplash: number;
  /** How fast the blast orb falls as it flies (m/s^2). */
  blastDrop: number;
  pulseSpeed: number;
  pulseRefire: number;
  /** How fast the repeater's orbs fall as they fly (m/s^2). */
  pulseDrop: number;
  /** Seconds of continuous fire before the repeater overheats, and seconds it then takes to cool. */
  pulseHeat: number;
  pulseCool: number;
  /** Fraction of your own velocity that blast and pulse shots carry. */
  inherit: number;
  /** Multiplier on how fast the training targets move. */
  targetSpeed: number;
  /** 0..1: how well the bots aim. */
  botAim: number;
  /** Multiplier on the damage their shots do to you. */
  botDamage: number;
  /** Each weapon does its full damage out to this distance, and less beyond it. */
  blastRange: number;
  pulseRange: number;
  /** Health everyone regains, points per second. */
  healthRegen: number;
  /** Fraction of the damage you do to other players that is added to your maximum health. */
  healthGain: number;
  /** Battle royale: how many bots you are up against, and how fast the ground goes. */
  royaleBots: number;
  zonePace: number;
}

export const DEFAULT_TUNING: Tuning = {
  gravity: 28,
  boostPower: 47,
  boostTime: 3,
  refillTime: 6.5,
  runSpeed: 22.5,
  carve: 32,
  airStrafe: 110,
  knockback: 1,
  blastSpeed: 150,
  blastRefire: 1,
  blastSplash: 10,
  blastDrop: 18,
  pulseSpeed: 200,
  pulseRefire: 0.1,
  pulseDrop: 40,
  pulseHeat: 3,
  pulseCool: 4,
  inherit: 0.5,
  targetSpeed: 1,
  botAim: 0.5,
  botDamage: 0.4,
  blastRange: 140,
  pulseRange: 60,
  healthRegen: 1,
  healthGain: 0.05,
  royaleBots: 9,
  zonePace: 1,
};

type Range = readonly [min: number, max: number, step: number];

/** Allowed range and slider step for each tuning value. */
export const TUNING_RANGE: Record<keyof Tuning, Range> = {
  gravity: [6, 50, 1],
  boostPower: [10, 90, 1],
  boostTime: [0.5, 10, 0.25],
  refillTime: [1, 20, 0.5],
  runSpeed: [4, 30, 0.5],
  carve: [2, 60, 1],
  airStrafe: [0, 200, 5],
  knockback: [0.5, 3, 0.05],
  blastSpeed: [30, 200, 5],
  blastRefire: [0.3, 2, 0.05],
  blastSplash: [2, 16, 0.5],
  blastDrop: [0, 40, 1],
  pulseSpeed: [60, 400, 10],
  pulseRefire: [0.04, 0.3, 0.01],
  pulseDrop: [0, 80, 1],
  pulseHeat: [0.5, 10, 0.25],
  pulseCool: [0.5, 10, 0.25],
  inherit: [0, 1, 0.05],
  targetSpeed: [0.25, 2.5, 0.05],
  botAim: [0, 1, 0.05],
  botDamage: [0.1, 1.5, 0.05],
  blastRange: [20, 600, 10],
  pulseRange: [10, 400, 5],
  healthRegen: [0, 10, 0.25],
  healthGain: [0, 0.5, 0.01],
  royaleBots: [1, 15, 1],
  zonePace: [0.5, 3, 0.1],
};

/** Allowed range and slider step for the numeric settings. */
export const SETTING_RANGE = {
  sensitivity: [0.2, 8, 0.05],
  fov: [70, 130, 1],
  volume: [0, 1, 0.01],
  renderScale: [0.5, 1, 0.05],
  crosshairSize: [0.5, 2.5, 0.1],
} as const satisfies Record<string, Range>;

export interface Settings {
  /** Which game the Play button starts. */
  mode: GameMode;
  /** Quake-style: degrees turned = mouse counts x 0.022 x sensitivity. */
  sensitivity: number;
  invertY: boolean;
  /** Quake-style field of view: horizontal degrees on a 4:3 screen. Wider screens see more. */
  fov: number;
  /** 0..1 */
  volume: number;
  showFps: boolean;
  /** The skier bots hunt you and fire at you. */
  botsShoot: boolean;
  /** Hard bots: they shoot a lot more and hit a lot more. Off is the regular game. */
  hardBots: boolean;
  /** What other people see you called online ('' for Player 1, 2...). */
  name: string;
  crosshairStyle: CrosshairStyle;
  crosshairColor: string;
  crosshairSize: number;
  /** Fraction of native resolution to render at (the most, when the resolution is automatic). */
  renderScale: number;
  /** Lower the resolution as needed to hold the best frame rate the display can show. */
  autoScale: boolean;
  /** Smooth jagged edges, at some cost in frame rate. Fixed when the page loads. */
  antialias: boolean;
  /** Ask the browser to put frames on screen sooner, where it can. Needs a reload. */
  lowLatency: boolean;
  tuning: Tuning;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'deathmatch',
  sensitivity: 2.2,
  invertY: false,
  fov: 100,
  volume: 0.7,
  showFps: false,
  botsShoot: true,
  hardBots: false,
  name: '',
  crosshairStyle: 'cross',
  crosshairColor: '#7dff8a',
  crosshairSize: 1,
  renderScale: 1,
  autoScale: true,
  antialias: false,
  lowLatency: false,
  tuning: { ...DEFAULT_TUNING },
};

const KEY = 'br-arena.settings.v2';
/**
 * Saves from before the game settled on one arena. Their look-and-feel
 * options still mean the same thing and are carried over; their gameplay
 * tuning was for different rules and is not.
 */
const OLD_KEY = 'br-arena.settings.v1';

/** Copy over saved values that are present and of the expected primitive type. */
function merge(target: Record<string, unknown>, saved: unknown): void {
  if (!saved || typeof saved !== 'object') return;
  const from = saved as Record<string, unknown>;
  for (const k of Object.keys(target)) {
    const current = target[k];
    const value = from[k];
    if (current !== null && typeof current === 'object') merge(current as Record<string, unknown>, value);
    else if (typeof value === typeof current && (typeof value !== 'number' || Number.isFinite(value))) target[k] = value;
  }
}

export function loadSettings(): Settings {
  const s: Settings = { ...DEFAULT_SETTINGS, tuning: { ...DEFAULT_TUNING } };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      // Only accept values of the type we expect, so stale data can't break anything.
      merge(s as unknown as Record<string, unknown>, JSON.parse(raw));
    } else {
      const old = localStorage.getItem(OLD_KEY);
      if (old) {
        const parsed = JSON.parse(old) as Record<string, unknown> | null;
        if (parsed && typeof parsed === 'object') {
          delete parsed.tuning;
          merge(s as unknown as Record<string, unknown>, parsed);
        }
      }
    }
  } catch {
    // Storage unavailable (private mode, sandboxed frame): defaults are fine.
  }
  // ...and only within the ranges the menu offers: a zero gravity or field of
  // view from a hand-edited or outdated save would break the maths downstream.
  const clamp = (v: number, [min, max]: Range): number => (v < min ? min : v > max ? max : v);
  for (const k of Object.keys(SETTING_RANGE) as (keyof typeof SETTING_RANGE)[]) s[k] = clamp(s[k], SETTING_RANGE[k]);
  for (const k of Object.keys(TUNING_RANGE) as (keyof Tuning)[]) s.tuning[k] = clamp(s.tuning[k], TUNING_RANGE[k]);
  if (!['cross', 'dot', 'circle'].includes(s.crosshairStyle)) s.crosshairStyle = DEFAULT_SETTINGS.crosshairStyle;
  if (s.mode !== 'deathmatch' && s.mode !== 'royale' && s.mode !== 'teams' && s.mode !== 'duos') s.mode = DEFAULT_SETTINGS.mode;
  s.tuning.royaleBots = Math.round(s.tuning.royaleBots);
  s.name = cleanName(s.name);
  if (!/^#[0-9a-f]{6}$/i.test(s.crosshairColor)) s.crosshairColor = DEFAULT_SETTINGS.crosshairColor;
  return s;
}

export function saveSettings(s: Settings): void {
  // Tuning is stored as the differences from the defaults, so that a default
  // which changes in a later version reaches everyone who never touched it.
  const changed: Partial<Tuning> = {};
  for (const k of Object.keys(DEFAULT_TUNING) as (keyof Tuning)[]) {
    if (s.tuning[k] !== DEFAULT_TUNING[k]) changed[k] = s.tuning[k];
  }
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...s, tuning: changed }));
  } catch {
    // Not persisted; nothing else to do.
  }
}
