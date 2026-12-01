// Start / pause menu with the settings panel.

import { el } from './hud';
import { type CrosshairStyle, DEFAULT_SETTINGS, DEFAULT_TUNING, type Settings, type Tuning, saveSettings } from './settings';

export interface MenuCallbacks {
  onPlay(): void;
  /** A setting changed; apply it live. */
  onChange(): void;
  onResetStats(): void;
  onRespawn(): void;
}

const CONTROLS: [string, string][] = [
  ['W A S D', 'Move'],
  ['Mouse', 'Look'],
  ['Space', 'Jump — hold to keep hopping'],
  ['Shift / C', 'Crouch'],
  ['Left click', 'Fire'],
  ['Right click', 'Zoom'],
  ['1  2  3', 'Rocket / Orb / Laser'],
  ['Wheel / Q', 'Cycle / last weapon'],
  ['K', 'Respawn'],
  ['Esc', 'Menu'],
];

const TIPS: string[] = [
  'Strafe-jump: hold forward and a strafe key, keep jumping, and turn smoothly towards the strafe side. Watch the speed meter climb past 320.',
  'Rocket-jump: look at your feet, jump and fire. The yard floor to the gallery is one jump; the perches take practice.',
  'Rockets are slow: aim at the ground where a target is going to be. The blast ring shows the splash radius.',
  'The laser is a projectile too — at long range, lead moving targets by about half a body width.',
];

export class Menu {
  readonly root: HTMLDivElement;
  private readonly settings: Settings;
  private readonly cb: MenuCallbacks;
  private readonly playButton: HTMLButtonElement;
  private readonly subtitle: HTMLDivElement;
  private readonly note: HTMLDivElement;
  private readonly sessionButtons: HTMLDivElement;
  private readonly refreshers: (() => void)[] = [];
  private onTuningChange?: () => void;
  private ready = false;
  private paused = false;

  constructor(parent: HTMLElement, settings: Settings, cb: MenuCallbacks) {
    this.settings = settings;
    this.cb = cb;
    this.root = el('div', 'menu');
    const card = el('div', 'menu-card');

    const header = el('div', 'menu-header');
    const titles = el('div');
    titles.append(el('h1', '', 'BR ARENA'));
    this.subtitle = el('div', 'menu-sub', 'Training grounds · Vertex Yard');
    titles.append(this.subtitle);
    this.playButton = el('button', 'play', 'Loading…');
    this.playButton.disabled = true;
    this.playButton.addEventListener('click', () => {
      if (this.ready) this.cb.onPlay();
    });
    header.append(titles, this.playButton);

    this.note = el('div', 'menu-note');

    const columns = el('div', 'menu-columns');

    // --- left: controls and tips ---
    const left = el('div', 'menu-col');
    left.append(el('h2', '', 'Controls'));
    const table = el('div', 'controls');
    for (const [key, what] of CONTROLS) {
      table.append(el('span', 'key', key), el('span', '', what));
    }
    left.append(table);
    left.append(el('h2', '', 'Things to try'));
    const tips = el('ul', 'tips');
    for (const t of TIPS) tips.append(el('li', '', t));
    left.append(tips);

    // --- right: settings and tuning, on two tabs ---
    const right = el('div', 'menu-col');
    const tabs = el('div', 'tabs');
    const settingsTab = el('button', 'on', 'Settings');
    const tuningTab = el('button', '', 'Tuning');
    settingsTab.type = 'button';
    tuningTab.type = 'button';
    tabs.append(settingsTab, tuningTab);
    right.append(tabs);

    const settingsPanel = el('div', 'tab-panel');
    const form = el('div', 'settings');
    const s = this.settings;
    this.slider(form, 'Mouse sensitivity', () => s.sensitivity, (v) => (s.sensitivity = v), 0.2, 8, 0.05, (v) => v.toFixed(2));
    this.slider(form, 'Field of view', () => s.fov, (v) => (s.fov = v), 70, 130, 1, (v) => `${v}`);
    this.slider(form, 'Zoom field of view', () => s.zoomFov, (v) => (s.zoomFov = v), 15, 70, 1, (v) => `${v}`);
    this.slider(form, 'Volume', () => s.volume, (v) => (s.volume = v), 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`);
    this.slider(form, 'Render scale', () => s.renderScale, (v) => (s.renderScale = v), 0.5, 1, 0.05, (v) => `${Math.round(v * 100)}%`);
    this.slider(form, 'Crosshair size', () => s.crosshairSize, (v) => (s.crosshairSize = v), 0.5, 2.5, 0.1, (v) => v.toFixed(1));
    this.choice(form, 'Crosshair', 'crosshairStyle', [
      ['cross', 'Cross'],
      ['dot', 'Dot'],
      ['circle', 'Circle'],
    ]);
    this.color(form, 'Crosshair colour', 'crosshairColor');
    this.choice(form, 'Air movement', 'airControl', [
      ['true', 'Air control'],
      ['false', 'Classic'],
    ]);
    this.toggle(form, 'Auto-hop (hold jump)', 'autoHop');
    this.toggle(form, 'Weapon bob', 'viewBob');
    this.toggle(form, 'Invert mouse Y', 'invertY');
    this.toggle(form, 'Show FPS', 'showFps');
    settingsPanel.append(form);

    this.sessionButtons = el('div', 'menu-buttons');
    const reset = el('button', 'ghost session-only', 'Reset stats');
    reset.addEventListener('click', () => this.cb.onResetStats());
    const respawn = el('button', 'ghost session-only', 'Respawn');
    respawn.addEventListener('click', () => this.cb.onRespawn());
    const defaults = el('button', 'ghost', 'Default settings');
    defaults.addEventListener('click', () => {
      // Tuning has its own reset; leave it alone here.
      const tuning = this.settings.tuning;
      Object.assign(this.settings, DEFAULT_SETTINGS);
      this.settings.tuning = tuning;
      this.refresh();
      this.changed();
    });
    this.sessionButtons.append(reset, respawn, defaults);
    if (document.fullscreenEnabled) {
      const full = el('button', 'ghost', 'Fullscreen');
      full.addEventListener('click', () => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen().catch(() => this.setNote('Fullscreen is not available here.'));
      });
      this.sessionButtons.append(full);
    }
    settingsPanel.append(this.sessionButtons);

    const tuningPanel = this.buildTuning();
    tuningPanel.classList.add('hidden');
    right.append(settingsPanel, tuningPanel);

    const showTab = (tuning: boolean): void => {
      settingsTab.classList.toggle('on', !tuning);
      tuningTab.classList.toggle('on', tuning);
      settingsPanel.classList.toggle('hidden', tuning);
      tuningPanel.classList.toggle('hidden', !tuning);
    };
    settingsTab.addEventListener('click', () => showTab(false));
    tuningTab.addEventListener('click', () => showTab(true));

    columns.append(left, right);
    card.append(header, this.note, columns);
    // Phones and tablets can load the arena but have nothing to play it with.
    if (window.matchMedia?.('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches) {
      this.setNote('This needs a keyboard and mouse — open it on a desktop or laptop to play.');
    }
    this.root.append(card);
    parent.append(this.root);
  }

  private changed(): void {
    saveSettings(this.settings);
    this.onTuningChange?.();
    this.cb.onChange();
  }

  private row(form: HTMLElement, label: string): HTMLDivElement {
    const row = el('label', 'setting');
    row.append(el('span', 'setting-label', label));
    const control = el('div', 'setting-control');
    row.append(control);
    form.append(row);
    return control;
  }

  private refresh(): void {
    this.refreshers.forEach((f) => f());
  }

  private slider(
    form: HTMLElement,
    label: string,
    get: () => number,
    set: (v: number) => void,
    min: number,
    max: number,
    step: number,
    format: (v: number) => string,
  ): void {
    const control = this.row(form, label);
    const input = el('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    const value = el('span', 'setting-value');
    const refresh = (): void => {
      input.value = String(get());
      value.textContent = format(get());
    };
    input.addEventListener('input', () => {
      set(Number(input.value));
      value.textContent = format(get());
      this.changed();
    });
    control.append(input, value);
    this.refreshers.push(refresh);
    refresh();
  }

  /** Live gameplay tuning: the numbers that decide how movement and weapons feel. */
  private buildTuning(): HTMLDivElement {
    const panel = el('div', 'tab-panel');
    panel.append(
      el(
        'p',
        'tuning-intro',
        'Change how the game plays, live. Speeds and distances are in Quake units (320 is the stock run speed; 32 units is about a metre).',
      ),
    );
    const units = (v: number): string => `${Math.round(v)}`;
    const secs = (v: number): string => `${v.toFixed(2)}s`;
    const group = (title: string, rows: [string, keyof Tuning, number, number, number, (v: number) => string][]): void => {
      panel.append(el('h3', '', title));
      const form = el('div', 'settings');
      for (const [label, key, min, max, step, format] of rows) {
        this.slider(form, label, () => this.settings.tuning[key], (v) => (this.settings.tuning[key] = v), min, max, step, format);
      }
      panel.append(form);
    };
    group('Movement', [
      ['Run speed', 'runSpeed', 200, 500, 10, units],
      ['Jump speed', 'jumpSpeed', 180, 400, 5, units],
      ['Gravity', 'gravity', 400, 1200, 25, units],
      ['Knockback', 'knockback', 0.5, 2, 0.05, (v) => `×${v.toFixed(2)}`],
    ]);
    group('Rocket Launcher', [
      ['Rocket speed', 'rocketSpeed', 500, 2500, 50, units],
      ['Time between shots', 'rocketRefire', 0.3, 1.5, 0.05, secs],
      ['Splash radius', 'rocketSplash', 40, 260, 10, units],
    ]);
    group('Orb Repeater', [
      ['Orb speed', 'orbSpeed', 1000, 6000, 100, units],
      ['Time between shots', 'orbRefire', 0.04, 0.3, 0.01, secs],
    ]);
    group('Laser Lance', [
      ['Bolt speed', 'laserSpeed', 2500, 25000, 500, units],
      ['Time between shots', 'laserRefire', 0.4, 3, 0.1, secs],
    ]);
    group('Targets', [['Target speed', 'targetSpeed', 0.25, 2.5, 0.05, (v) => `×${v.toFixed(2)}`]]);

    // The current values as text, so a set-up that feels right can be shared or made the default.
    const out = el('input', 'tuning-out');
    out.type = 'text';
    out.readOnly = true;
    out.id = 'tuning-values';
    out.setAttribute('aria-label', 'Current tuning values');
    const refreshOut = (): void => {
      out.value = JSON.stringify(this.settings.tuning);
    };
    this.refreshers.push(refreshOut);
    this.onTuningChange = refreshOut;
    refreshOut();

    const buttons = el('div', 'menu-buttons');
    const copy = el('button', 'ghost', 'Copy values');
    copy.addEventListener('click', () => {
      const done = (): void => {
        copy.textContent = 'Copied';
        window.setTimeout(() => (copy.textContent = 'Copy values'), 1200);
      };
      const fallback = (): void => {
        // Clipboard access refused: select the text so it can be copied by hand.
        out.focus();
        out.select();
        copy.textContent = 'Selected — press Ctrl+C';
        window.setTimeout(() => (copy.textContent = 'Copy values'), 2500);
      };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(out.value).then(done, fallback);
      else fallback();
    });
    const resetTuning = el('button', 'ghost', 'Reset tuning');
    resetTuning.addEventListener('click', () => {
      Object.assign(this.settings.tuning, DEFAULT_TUNING);
      this.refresh();
      this.changed();
    });
    buttons.append(copy, resetTuning);
    panel.append(out, buttons);
    return panel;
  }

  private toggle(form: HTMLElement, label: string, key: 'autoHop' | 'viewBob' | 'invertY' | 'showFps'): void {
    const control = this.row(form, label);
    const input = el('input');
    input.type = 'checkbox';
    const refresh = (): void => {
      input.checked = this.settings[key];
    };
    input.addEventListener('change', () => {
      this.settings[key] = input.checked;
      this.changed();
    });
    control.append(input);
    this.refreshers.push(refresh);
    refresh();
  }

  private choice(
    form: HTMLElement,
    label: string,
    key: 'crosshairStyle' | 'airControl',
    options: [string, string][],
  ): void {
    const control = this.row(form, label);
    const group = el('div', 'segmented');
    const buttons: HTMLButtonElement[] = [];
    const current = (): string => String(this.settings[key]);
    const refresh = (): void => {
      buttons.forEach((b) => b.classList.toggle('on', b.dataset.value === current()));
    };
    for (const [value, text] of options) {
      const b = el('button', '', text);
      b.type = 'button';
      b.dataset.value = value;
      b.addEventListener('click', (e) => {
        e.preventDefault();
        if (key === 'airControl') this.settings.airControl = value === 'true';
        else this.settings.crosshairStyle = value as CrosshairStyle;
        refresh();
        this.changed();
      });
      buttons.push(b);
      group.append(b);
    }
    control.append(group);
    this.refreshers.push(refresh);
    refresh();
  }

  private color(form: HTMLElement, label: string, key: 'crosshairColor'): void {
    const control = this.row(form, label);
    const input = el('input');
    input.type = 'color';
    const refresh = (): void => {
      input.value = this.settings[key];
    };
    input.addEventListener('input', () => {
      this.settings[key] = input.value;
      this.changed();
    });
    control.append(input);
    this.refreshers.push(refresh);
    refresh();
  }

  /** Loading progress 0..1, or null once the arena is ready. */
  setLoading(fraction: number | null): void {
    if (fraction === null) {
      this.ready = true;
      this.playButton.disabled = false;
      this.updatePlayLabel();
    } else {
      this.playButton.textContent = `Building arena… ${Math.round(fraction * 100)}%`;
    }
  }

  private updatePlayLabel(): void {
    if (this.ready) this.playButton.textContent = this.paused ? 'Resume' : 'Play';
  }

  setNote(text: string): void {
    this.note.textContent = text;
    this.note.classList.toggle('show', text.length > 0);
  }

  show(paused: boolean): void {
    this.paused = paused;
    this.updatePlayLabel();
    this.sessionButtons.classList.toggle('in-session', paused);
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  get visible(): boolean {
    return !this.root.classList.contains('hidden');
  }
}
