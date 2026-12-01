// Player-adjustable options, persisted in localStorage.

export type CrosshairStyle = 'cross' | 'dot' | 'circle';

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
};

const KEY = 'br-arena.settings.v1';

export function loadSettings(): Settings {
  const s: Settings = { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Record<string, unknown>;
      const target = s as unknown as Record<string, unknown>;
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        // Only accept values of the type we expect, so stale data can't break anything.
        if (typeof saved[k] === typeof target[k]) target[k] = saved[k];
      }
    }
  } catch {
    // Storage unavailable (private mode, sandboxed frame): defaults are fine.
  }
  return s;
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Not persisted; nothing else to do.
  }
}
