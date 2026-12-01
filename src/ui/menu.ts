// Start / pause menu with the settings panel.

import { el } from './hud';
import {
  type CrosshairStyle,
  DEFAULT_SETTINGS,
  DEFAULT_TUNING,
  SETTING_RANGE,
  type Settings,
  TUNING_RANGE,
  type Tuning,
  saveSettings,
} from './settings';

export interface MenuCallbacks {
  onPlay(): void;
  /** A setting changed; apply it live. */
  onChange(): void;
  onResetStats(): void;
  onRespawn(): void;
  /** A setting that only takes effect at start-up changed: start again. */
  onRestart(): void;
}

const CONTROLS: [string, string][] = [
  ['W A S D', 'Steer'],
  ['Mouse', 'Look'],
  ['Space', 'Ski — hold to slide with no friction'],
  ['Shift / E', 'Boost — burns energy to climb and fly'],
  ['Left click', 'Fire'],
  ['Right click / Z', 'Zoom'],
  ['1  2  3', 'Blast / Pulse / Lance'],
  ['Wheel / Q', 'Cycle / last weapon'],
  ['K', 'Respawn'],
  ['Esc', 'Menu'],
];

const TIPS: string[] = [
  'Hold Space going downhill and let the slope do the work. Let go and you brake.',
  'Boost as you start up the next rise, not at the bottom: it keeps the speed you built instead of spending it on the climb.',
  'Landing is where speed is won or lost. Come down on a slope that falls away in the direction you are travelling and you keep it all; land flat or into a rise and you lose what was aimed at the ground.',
  'Shots carry half of your own velocity, so lead less when chasing and more when crossing. The blast orb also throws you: fire at your feet to jump.',
  'The pink orbs are bots, and they shoot back: the nearest three come after you. Their shots are red, and a red arc by the crosshair shows where a hit came from. They aim at where you will be if you carry on as you are, so do not. The Tuning tab sets how good they are, or turns them off.',
  'The pillars of light mark the centre and the rim. The wall is a ramp: ski up it to turn round.',
];

const SUBTITLE = 'Dune Sea · ski, boost and shoot across a vast pit of sand';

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
    this.subtitle = el('div', 'menu-sub', SUBTITLE);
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
    const numeric = (label: string, key: keyof typeof SETTING_RANGE, format: (v: number) => string): void => {
      const [min, max, step] = SETTING_RANGE[key];
      this.slider(form, label, () => s[key], (v) => (s[key] = v), min, max, step, format);
    };
    const percent = (v: number): string => `${Math.round(v * 100)}%`;
    numeric('Mouse sensitivity', 'sensitivity', (v) => v.toFixed(2));
    numeric('Field of view', 'fov', (v) => `${v}`);
    numeric('Zoom field of view', 'zoomFov', (v) => `${v}`);
    numeric('Volume', 'volume', percent);
    numeric('Resolution', 'renderScale', percent);
    this.toggle(form, 'Auto resolution (hold frame rate)', 'autoScale');
    this.toggle(form, 'Smooth edges (reloads)', 'antialias');
    numeric('Crosshair size', 'crosshairSize', (v) => v.toFixed(1));
    this.choice(form, 'Crosshair', 'crosshairStyle', [
      ['cross', 'Cross'],
      ['dot', 'Dot'],
      ['circle', 'Circle'],
    ]);
    this.color(form, 'Crosshair colour', 'crosshairColor');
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
      // Tuning has its own reset.
      const { tuning, antialias } = this.settings;
      Object.assign(this.settings, DEFAULT_SETTINGS);
      this.settings.tuning = tuning;
      if (this.settings.antialias !== antialias) {
        this.refresh();
        this.changed();
        this.cb.onRestart();
        return;
      }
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

  /** A labelled row in a form, at the end or (with `first`) at the top. */
  private row(form: HTMLElement, label: string, first = false): HTMLDivElement {
    const row = el('label', 'setting');
    row.append(el('span', 'setting-label', label));
    const control = el('div', 'setting-control');
    row.append(control);
    if (first) form.prepend(row);
    else form.append(row);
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
        'Change how the game plays, live. Speeds are in metres per second (10 m/s is 36 km/h), distances in metres.',
      ),
    );
    const units = (v: number): string => `${Math.round(v)}`;
    const one = (v: number): string => v.toFixed(1);
    const secs = (v: number): string => `${v.toFixed(2)}s`;
    const times = (v: number): string => `×${v.toFixed(2)}`;
    const percent = (v: number): string => `${Math.round(v * 100)}%`;

    /** One titled group of sliders. Returns the form, for anything else that belongs in it. */
    const group = (title: string, rows: [string, keyof Tuning, (v: number) => string][]): HTMLDivElement => {
      panel.append(el('h3', '', title));
      const form = el('div', 'settings');
      for (const [label, key, format] of rows) {
        const [min, max, step] = TUNING_RANGE[key];
        this.slider(
          form,
          label,
          () => this.settings.tuning[key],
          (v) => (this.settings.tuning[key] = v),
          min,
          max,
          step,
          format,
        );
      }
      panel.append(form);
      return form;
    };

    group('Movement', [
      ['Gravity', 'gravity', units],
      ['Boost power', 'boostPower', units],
      ['Boost time (full tank)', 'boostTime', secs],
      ['Refill time', 'refillTime', secs],
      ['Carving', 'carve', units],
      ['Hover-walk speed', 'runSpeed', one],
      ['Knockback', 'knockback', times],
    ]);
    group('Blast Orb', [
      ['Orb speed', 'blastSpeed', units],
      ['Time between shots', 'blastRefire', secs],
      ['Splash radius', 'blastSplash', one],
    ]);
    group('Pulse Repeater', [
      ['Orb speed', 'pulseSpeed', units],
      ['Time between shots', 'pulseRefire', secs],
    ]);
    group('Light Lance', [
      ['Bolt speed', 'lanceSpeed', units],
      ['Time between shots', 'lanceRefire', secs],
    ]);
    group('Shots and targets', [
      ['Velocity carried by shots', 'inherit', percent],
      ['Target speed', 'targetSpeed', times],
    ]);
    const bots = group('Bots', [
      ['Aim', 'botAim', percent],
      ['Damage', 'botDamage', times],
    ]);
    this.toggle(bots, 'Shoot back', 'botsShoot', true);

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
      this.settings.botsShoot = DEFAULT_SETTINGS.botsShoot;
      this.refresh();
      this.changed();
    });
    buttons.append(copy, resetTuning);
    panel.append(out, buttons);
    return panel;
  }

  private toggle(
    form: HTMLElement,
    label: string,
    key: 'viewBob' | 'invertY' | 'showFps' | 'botsShoot' | 'autoScale' | 'antialias',
    first = false,
  ): void {
    const control = this.row(form, label, first);
    const input = el('input');
    input.type = 'checkbox';
    const refresh = (): void => {
      input.checked = this.settings[key];
    };
    input.addEventListener('change', () => {
      this.settings[key] = input.checked;
      this.changed();
      // The canvas is created with or without smoothing, once.
      if (key === 'antialias') this.cb.onRestart();
    });
    control.append(input);
    this.refreshers.push(refresh);
    refresh();
  }

  private choice(form: HTMLElement, label: string, key: 'crosshairStyle', options: [CrosshairStyle, string][]): void {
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
        this.settings[key] = value;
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
