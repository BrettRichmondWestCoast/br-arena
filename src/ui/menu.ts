// Start / pause menu with the settings panel.

import { el } from './hud';
import {
  type ArenaId,
  type CrosshairStyle,
  DEFAULT_DUNE_TUNING,
  DEFAULT_SETTINGS,
  DEFAULT_TUNING,
  DUNE_TUNING_RANGE,
  type DuneTuning,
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
  /** The player picked a different arena. */
  onArena(id: ArenaId): void;
}

const ARENAS: { id: ArenaId; name: string; blurb: string }[] = [
  { id: 'dunes', name: 'Dune Sea', blurb: 'A vast pit of rolling sand · ski and boost' },
  { id: 'yard', name: 'Vertex Yard', blurb: 'A walled arena · run, jump and strafe' },
];

const WEAPON_CONTROLS: [string, string][] = [
  ['Left click', 'Fire'],
  ['Right click', 'Zoom'],
  ['1  2  3', 'Blast / Pulse / Lance'],
  ['Wheel / Q', 'Cycle / last weapon'],
  ['K', 'Respawn'],
  ['Esc', 'Menu'],
];

const CONTROLS: Record<ArenaId, [string, string][]> = {
  dunes: [
    ['W A S D', 'Steer'],
    ['Mouse', 'Look'],
    ['Space', 'Ski — hold to slide with no friction'],
    ['Shift', 'Boost — burns energy to climb and fly'],
    ...WEAPON_CONTROLS,
  ],
  yard: [
    ['W A S D', 'Move'],
    ['Mouse', 'Look'],
    ['Space', 'Jump — hold to keep hopping'],
    ['Shift / C', 'Crouch'],
    ...WEAPON_CONTROLS,
  ],
};

const TIPS: Record<ArenaId, string[]> = {
  dunes: [
    'Hold Space going downhill and let the slope do the work. Let go and you brake.',
    'Boost as you start up the next rise, not at the bottom: it keeps the speed you built instead of spending it on the climb.',
    'Landing is where speed is won or lost. Come down on a slope that falls away in the direction you are travelling and you keep it all; land flat or into a rise and you lose what was aimed at the ground.',
    'Shots carry half of your own velocity, so lead less when chasing and more when crossing. The blast orb also throws you: fire at your feet to jump.',
    'The pillars of light mark the centre and the rim. The wall is a ramp: ski up it to turn round.',
  ],
  yard: [
    'Strafe-jump: hold forward and a strafe key, keep jumping, and turn smoothly towards the strafe side. Watch the speed meter climb past 320.',
    'Blast-jump: look at your feet, jump and fire. The yard floor to the gallery is one jump; the perches take practice.',
    'Blast orbs are slow: aim at the ground where a target is going to be. The ring shows the splash radius.',
    'The lance is a projectile too — at long range, lead moving targets by about half a body width.',
  ],
};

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
  private readonly arena: ArenaId;

  constructor(parent: HTMLElement, settings: Settings, cb: MenuCallbacks, arena: ArenaId) {
    this.settings = settings;
    this.cb = cb;
    this.arena = arena;
    this.root = el('div', 'menu');
    const card = el('div', 'menu-card');

    const header = el('div', 'menu-header');
    const titles = el('div');
    titles.append(el('h1', '', 'BR ARENA'));
    this.subtitle = el('div', 'menu-sub', ARENAS.find((a) => a.id === arena)!.blurb);
    titles.append(this.subtitle);
    // Arena picker. Changing arena rebuilds the world, so it goes through the game.
    const picker = el('div', 'tabs arena-picker');
    for (const a of ARENAS) {
      const b = el('button', a.id === arena ? 'on' : '', a.name);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (a.id !== this.arena) this.cb.onArena(a.id);
      });
      picker.append(b);
    }
    titles.append(picker);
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
    for (const [key, what] of CONTROLS[arena]) {
      table.append(el('span', 'key', key), el('span', '', what));
    }
    left.append(table);
    left.append(el('h2', '', 'Things to try'));
    const tips = el('ul', 'tips');
    for (const t of TIPS[arena]) tips.append(el('li', '', t));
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
    numeric('Render scale', 'renderScale', percent);
    numeric('Crosshair size', 'crosshairSize', (v) => v.toFixed(1));
    this.choice(form, 'Crosshair', 'crosshairStyle', [
      ['cross', 'Cross'],
      ['dot', 'Dot'],
      ['circle', 'Circle'],
    ]);
    this.color(form, 'Crosshair colour', 'crosshairColor');
    if (arena === 'yard') {
      // These only mean something for run-and-jump movement.
      this.choice(form, 'Air movement', 'airControl', [
        ['true', 'Air control'],
        ['false', 'Classic'],
      ]);
      this.toggle(form, 'Auto-hop (hold jump)', 'autoHop');
    }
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
      // Tuning has its own reset, and this is not the place to change arena.
      const { tuning, duneTuning, arena: current } = this.settings;
      Object.assign(this.settings, DEFAULT_SETTINGS);
      this.settings.tuning = tuning;
      this.settings.duneTuning = duneTuning;
      this.settings.arena = current;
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
    const dunes = this.arena === 'dunes';
    panel.append(
      el(
        'p',
        'tuning-intro',
        dunes
          ? 'Change how the Dune Sea plays, live. Speeds are in metres per second (10 m/s is 36 km/h), distances in metres.'
          : 'Change how Vertex Yard plays, live. Speeds and distances are in Quake units (320 is the stock run speed; 32 units is about a metre).',
      ),
    );
    const units = (v: number): string => `${Math.round(v)}`;
    const one = (v: number): string => v.toFixed(1);
    const secs = (v: number): string => `${v.toFixed(2)}s`;
    const times = (v: number): string => `×${v.toFixed(2)}`;
    const percent = (v: number): string => `${Math.round(v * 100)}%`;

    /** One titled group of sliders bound to a tuning object. */
    const group = <T extends { [K in keyof T]: number }>(
      title: string,
      values: () => T,
      ranges: Record<keyof T, readonly [number, number, number]>,
      rows: [string, keyof T, (v: number) => string][],
    ): void => {
      panel.append(el('h3', '', title));
      const form = el('div', 'settings');
      for (const [label, key, format] of rows) {
        const [min, max, step] = ranges[key];
        this.slider(
          form,
          label,
          () => values()[key],
          (v) => ((values() as Record<keyof T, number>)[key] = v),
          min,
          max,
          step,
          format,
        );
      }
      panel.append(form);
    };

    if (dunes) {
      const t = (): DuneTuning => this.settings.duneTuning;
      group('Movement', t, DUNE_TUNING_RANGE, [
        ['Gravity', 'gravity', units],
        ['Boost power', 'boostPower', units],
        ['Boost time (full tank)', 'boostTime', secs],
        ['Refill time', 'refillTime', secs],
        ['Carving', 'carve', units],
        ['Hover-walk speed', 'runSpeed', one],
        ['Knockback', 'knockback', times],
      ]);
      group('Blast Orb', t, DUNE_TUNING_RANGE, [
        ['Orb speed', 'blastSpeed', units],
        ['Time between shots', 'blastRefire', secs],
        ['Splash radius', 'blastSplash', one],
      ]);
      group('Pulse Repeater', t, DUNE_TUNING_RANGE, [
        ['Orb speed', 'pulseSpeed', units],
        ['Time between shots', 'pulseRefire', secs],
      ]);
      group('Light Lance', t, DUNE_TUNING_RANGE, [
        ['Beam speed', 'lanceSpeed', units],
        ['Time between shots', 'lanceRefire', secs],
      ]);
      group('Shots and targets', t, DUNE_TUNING_RANGE, [
        ['Velocity carried by shots', 'inherit', percent],
        ['Target speed', 'targetSpeed', times],
      ]);
    } else {
      const t = (): Tuning => this.settings.tuning;
      group('Movement', t, TUNING_RANGE, [
        ['Run speed', 'runSpeed', units],
        ['Jump speed', 'jumpSpeed', units],
        ['Gravity', 'gravity', units],
        ['Knockback', 'knockback', times],
      ]);
      group('Blast Orb', t, TUNING_RANGE, [
        ['Orb speed', 'rocketSpeed', units],
        ['Time between shots', 'rocketRefire', secs],
        ['Splash radius', 'rocketSplash', units],
      ]);
      group('Pulse Repeater', t, TUNING_RANGE, [
        ['Orb speed', 'orbSpeed', units],
        ['Time between shots', 'orbRefire', secs],
      ]);
      group('Light Lance', t, TUNING_RANGE, [
        ['Beam speed', 'laserSpeed', units],
        ['Time between shots', 'laserRefire', secs],
      ]);
      group('Targets', t, TUNING_RANGE, [['Target speed', 'targetSpeed', times]]);
    }

    // The current values as text, so a set-up that feels right can be shared or made the default.
    const out = el('input', 'tuning-out');
    out.type = 'text';
    out.readOnly = true;
    out.id = 'tuning-values';
    out.setAttribute('aria-label', 'Current tuning values');
    const refreshOut = (): void => {
      out.value = JSON.stringify(dunes ? { arena: 'dunes', ...this.settings.duneTuning } : { arena: 'yard', ...this.settings.tuning });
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
      if (dunes) Object.assign(this.settings.duneTuning, DEFAULT_DUNE_TUNING);
      else Object.assign(this.settings.tuning, DEFAULT_TUNING);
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
