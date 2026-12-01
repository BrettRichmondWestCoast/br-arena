// Player-adjustable options, persisted in localStorage.

export type CrosshairStyle = 'cross' | 'dot' | 'circle';

/**
 * Gameplay numbers that can be adjusted live from the menu. Speeds and
 * distances are in Quake units (320 = classic run speed), times in seconds.
 */
export interface Tuning {
  runSpeed: number;
  jumpSpeed: number;
  gravity: number;
  /** Multiplier on knockback you receive (rocket jumps). */
  knockback: number;
  rocketSpeed: number;
  rocketRefire: number;
  rocketSplash: number;
  orbSpeed: number;
  orbRefire: number;
  laserSpeed: number;
  laserRefire: number;
  /** Multiplier on how fast the training targets move. */
  targetSpeed: number;
}

export const DEFAULT_TUNING: Tuning = {
  runSpeed: 320,
  jumpSpeed: 270,
  gravity: 800,
  knockback: 1,
  rocketSpeed: 1000,
  rocketRefire: 0.8,
  rocketSplash: 120,
  orbSpeed: 2400,
  orbRefire: 0.1,
  laserSpeed: 9000,
  laserRefire: 1.5,
  targetSpeed: 1,
};

type Range = readonly [min: number, max: number, step: number];

/** Allowed range and slider step for each tuning value. */
export const TUNING_RANGE: Record<keyof Tuning, Range> = {
  runSpeed: [200, 500, 10],
  jumpSpeed: [180, 400, 5],
  gravity: [400, 1200, 25],
  knockback: [0.5, 2, 0.05],
  rocketSpeed: [500, 2500, 50],
  rocketRefire: [0.3, 1.5, 0.05],
  rocketSplash: [40, 260, 10],
  orbSpeed: [1000, 6000, 100],
  orbRefire: [0.04, 0.3, 0.01],
  laserSpeed: [2500, 25000, 500],
  laserRefire: [0.4, 3, 0.1],
  targetSpeed: [0.25, 2.5, 0.05],
};

/** Allowed range and slider step for the numeric settings. */
export const SETTING_RANGE = {
  sensitivity: [0.2, 8, 0.05],
  fov: [70, 130, 1],
  zoomFov: [15, 70, 1],
  volume: [0, 1, 0.01],
  renderScale: [0.5, 1, 0.05],
  crosshairSize: [0.5, 2.5, 0.1],
} as const satisfies Record<string, Range>;

export interface Settings {
  /** Quake-style: degrees turned = mouse counts x 0.022 x sensitivity. */
  sensitivity: number;
  invertY: boolean;
  /** Quake-style field of view: horizontal degrees on a 4:3 screen. Wider screens see more. */
  fov: number;
  zoomFov: number;
  /** 0..1 */
  volume: number;
  /** Steerable jumps (true) or classic strafe-jump-only air physics (false). */
  airControl: boolean;
  /** Keep jumping while the jump key is held. */
  autoHop: boolean;
  showFps: boolean;
  viewBob: boolean;
  crosshairStyle: CrosshairStyle;
  crosshairColor: string;
  crosshairSize: number;
  /** Fraction of native resolution to render at. */
  renderScale: number;
  tuning: Tuning;
}

export const DEFAULT_SETTINGS: Settings = {
  sensitivity: 2.2,
  invertY: false,
  fov: 100,
  zoomFov: 40,
  volume: 0.7,
  airControl: true,
  autoHop: true,
  showFps: false,
  viewBob: true,
  crosshairStyle: 'cross',
  crosshairColor: '#7dff8a',
  crosshairSize: 1,
  renderScale: 1,
  tuning: { ...DEFAULT_TUNING },
};

const KEY = 'br-arena.settings.v1';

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
    // Only accept values of the type we expect, so stale data can't break anything.
    if (raw) merge(s as unknown as Record<string, unknown>, JSON.parse(raw));
  } catch {
    // Storage unavailable (private mode, sandboxed frame): defaults are fine.
  }
  // ...and only within the ranges the menu offers: a zero gravity or field of
  // view from a hand-edited or outdated save would break the maths downstream.
  const clamp = (v: number, [min, max]: Range): number => (v < min ? min : v > max ? max : v);
  for (const k of Object.keys(SETTING_RANGE) as (keyof typeof SETTING_RANGE)[]) s[k] = clamp(s[k], SETTING_RANGE[k]);
  for (const k of Object.keys(TUNING_RANGE) as (keyof Tuning)[]) s.tuning[k] = clamp(s.tuning[k], TUNING_RANGE[k]);
  if (!['cross', 'dot', 'circle'].includes(s.crosshairStyle)) s.crosshairStyle = DEFAULT_SETTINGS.crosshairStyle;
  if (!/^#[0-9a-f]{6}$/i.test(s.crosshairColor)) s.crosshairColor = DEFAULT_SETTINGS.crosshairColor;
  return s;
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Not persisted; nothing else to do.
  }
}
