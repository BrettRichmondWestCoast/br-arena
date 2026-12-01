// Start / pause menu with the settings panel.

import { el } from './hud';
import { type CrosshairStyle, DEFAULT_SETTINGS, type Settings, saveSettings } from './settings';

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

    // --- right: settings ---
    const right = el('div', 'menu-col');
    right.append(el('h2', '', 'Settings'));
    const form = el('div', 'settings');
    this.slider(form, 'Mouse sensitivity', 'sensitivity', 0.2, 8, 0.05, (v) => v.toFixed(2));
    this.slider(form, 'Field of view', 'fov', 70, 130, 1, (v) => `${v}`);
    this.slider(form, 'Zoom field of view', 'zoomFov', 15, 70, 1, (v) => `${v}`);
    this.slider(form, 'Volume', 'volume', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`);
    this.slider(form, 'Render scale', 'renderScale', 0.5, 1, 0.05, (v) => `${Math.round(v * 100)}%`);
    this.slider(form, 'Crosshair size', 'crosshairSize', 0.5, 2.5, 0.1, (v) => v.toFixed(1));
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
    right.append(form);

    this.sessionButtons = el('div', 'menu-buttons');
    const reset = el('button', 'ghost session-only', 'Reset stats');
    reset.addEventListener('click', () => this.cb.onResetStats());
    const respawn = el('button', 'ghost session-only', 'Respawn');
    respawn.addEventListener('click', () => this.cb.onRespawn());
    const defaults = el('button', 'ghost', 'Default settings');
    defaults.addEventListener('click', () => {
      Object.assign(this.settings, DEFAULT_SETTINGS);
      saveSettings(this.settings);
      this.refreshers.forEach((f) => f());
      this.cb.onChange();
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
    right.append(this.sessionButtons);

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

  private slider(
    form: HTMLElement,
    label: string,
    key: 'sensitivity' | 'fov' | 'zoomFov' | 'volume' | 'renderScale' | 'crosshairSize',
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
      input.value = String(this.settings[key]);
      value.textContent = format(this.settings[key]);
    };
    input.addEventListener('input', () => {
      this.settings[key] = Number(input.value);
      value.textContent = format(this.settings[key]);
      this.changed();
    });
    control.append(input, value);
    this.refreshers.push(refresh);
    refresh();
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
