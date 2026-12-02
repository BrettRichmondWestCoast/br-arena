// Start / pause menu with the settings panel.

import { GAME_NAME_MAX, type GameInfo, type GameList, NAME_MAX, NET_MODES, NET_PLAYERS, type NetMode, type ServerMsg, cleanGameName, cleanName } from '../net/protocol';
import type { GameMode } from '../sim/types';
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
  onRespawn(): void;
  /** Start again from scratch in the chosen mode, and play. */
  onNewMatch(): void;
  /** A setting that only takes effect at start-up changed: start again. */
  onRestart(): void;
  /** Make a game of your own on the server, called `game`, for other people to join from the list. */
  onHostGame(game: string, mode: NetMode, bots: boolean, hard: boolean): void;
  /** Join a game from the server's list. */
  onJoinGame(game: GameInfo): void;
  /** Whoever runs the game: start the match, with everyone in the lobby. */
  onBeginOnline(): void;
  /** Stop playing online, or stop waiting to. */
  onLeaveOnline(): void;
  /** Give up the single-player match in progress, and go back to choosing one. */
  onLeave(): void;
}

const CONTROLS: [string, string][] = [
  ['W A S D', 'Steer'],
  ['Mouse', 'Look'],
  ['Space', 'Boost — burns energy to climb and fly'],
  ['Shift', 'Burst — a shove the way you are steering; 15 s to recover'],
  ['Left click', 'Blast Orb'],
  ['Right click', 'Pulse Repeater — hold'],
  ['K', 'Respawn (deathmatch)'],
  ['Enter', 'New match, once a battle royale is over'],
  ['Esc', 'Menu'],
];

const MODES: [GameMode, string, string][] = [
  ['deathmatch', 'Deathmatch', 'The open arena: practice targets, and bots that shoot back. Shot down, you are back in five seconds.'],
  [
    'royale',
    'Solo Royale',
    'Everyone for themselves. The ground falls away from the outside in. One spare life, another for each kill. Last one standing wins.',
  ],
  [
    'duos',
    'Duos',
    'Battle royale in teams of two on a bigger bowl, each pair sharing one stock of lives. You and yours are the orange circles. Last team standing wins.',
  ],
  [
    'teams',
    'Team Royale',
    'Battle royale in teams of three on a bigger bowl, each team sharing one stock of lives. You and yours are the orange circles. Last team standing wins.',
  ],
];

const MODE_NAMES: Record<GameMode, string> = { deathmatch: 'deathmatch', royale: 'solo royale', teams: 'team royale', duos: 'duos' };

/** The online games, as the list and the lobby call them. */
const NET_MODE_NAMES: Record<NetMode, string> = { deathmatch: 'Deathmatch', royale: 'Solo Royale', teams: 'Team Royale', duos: 'Duos' };
const NET_MODE_SHORT: Record<NetMode, string> = { deathmatch: 'Deathmatch', royale: 'Solo', duos: 'Duos', teams: 'Teams' };

type OnlineState = 'hidden' | 'idle' | 'connecting' | 'waiting' | 'playing';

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
  /** The match that is under way behind the menu, if any: its mode, and whether it is finished. */
  private sessionMode: GameMode | null = null;
  private sessionOver = false;
  /** Playing with someone over the network: shown only where the server offers it. */
  private readonly onlineRow: HTMLDivElement;
  /** Online, making a game: which kind, and with bots making up the numbers (and how good), or just the people. */
  private hostMode: NetMode = 'royale';
  private hostBots = true;
  private hostHard = false;
  /** The parts of the online section: where things stand, making a game, and the list of games. */
  private onlineStatus!: HTMLDivElement;
  private gameNameInput!: HTMLInputElement;
  private createButton!: HTMLButtonElement;
  private createNote!: HTMLSpanElement;
  private readonly createRefreshers: (() => void)[] = [];
  private gamesBox!: HTMLDivElement;
  /** The list as last shown (to leave it be when nothing has changed), and whether the server has room for another game. */
  private gamesShown = '';
  private games: GameList | null = null;
  /** The game being joined or played: its name, and what its lobby last said. */
  private gameLabel = '';
  private lobby: Extract<ServerMsg, { t: 'wait' }> | null = null;
  private card!: HTMLDivElement;
  private title!: HTMLElement;
  private tuningTab: HTMLButtonElement | null = null;
  private againButton!: HTMLButtonElement;
  private respawnButton!: HTMLButtonElement;
  private online: OnlineState = 'hidden';

  constructor(parent: HTMLElement, settings: Settings, cb: MenuCallbacks) {
    this.settings = settings;
    this.cb = cb;
    this.root = el('div', 'menu');
    const card = el('div', 'menu-card');
    this.card = card;

    // --- the home page: the name, the modes, and Play ---
    const header = el('div', 'menu-header');
    const titles = el('div');
    this.title = el('h1', '', 'THE PIT');
    titles.append(this.title);
    titles.classList.add('menu-titles');
    this.subtitle = el('div', 'menu-sub', SUBTITLE);
    titles.append(this.subtitle);
    this.playButton = el('button', 'play', 'Loading…');
    this.playButton.disabled = true;
    this.playButton.addEventListener('click', () => {
      if (this.ready) this.cb.onPlay();
    });
    const actions = el('div', 'menu-actions');
    actions.append(this.playButton);

    this.sessionButtons = el('div', 'menu-buttons');
    const respawn = el('button', 'ghost session-only deathmatch-only', 'Respawn');
    respawn.addEventListener('click', () => this.cb.onRespawn());
    const again = el('button', 'ghost session-only', 'New match');
    again.addEventListener('click', () => {
      if (this.ready) this.cb.onNewMatch();
    });
    // Out of the match, and back to choosing one.
    const leave = el('button', 'ghost session-only', 'Leave match');
    leave.addEventListener('click', () => {
      if (this.online === 'playing') this.cb.onLeaveOnline();
      else this.cb.onLeave();
    });
    this.againButton = again;
    this.respawnButton = respawn;
    this.sessionButtons.append(again, respawn, leave);
    if (document.fullscreenEnabled) {
      const full = el('button', 'ghost', 'Fullscreen');
      full.addEventListener('click', () => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen().catch(() => this.setNote('Fullscreen is not available here.'));
      });
      this.sessionButtons.append(full);
    }
    actions.append(this.sessionButtons);
    header.append(titles, actions);

    // What you are called, where other people can see it. Kept, so it is typed once.
    const nameRow = el('label', 'name-row solo-part');
    const nameInput = el('input', 'name-input') as HTMLInputElement;
    nameInput.type = 'text';
    nameInput.maxLength = NAME_MAX;
    nameInput.placeholder = 'Player';
    nameInput.autocomplete = 'off';
    nameInput.spellcheck = false;
    nameInput.value = this.settings.name;
    nameInput.addEventListener('input', () => {
      this.settings.name = cleanName(nameInput.value);
      this.changed();
    });
    nameInput.addEventListener('blur', () => (nameInput.value = this.settings.name));
    // (Typing here is typing, not playing: keys go no further.)
    for (const type of ['keydown', 'keyup', 'keypress'] as const) nameInput.addEventListener(type, (e) => e.stopPropagation());
    nameRow.append(el('span', 'skill-label', 'Name'), nameInput, el('span', 'online-note', 'Shown to other players online.'));

    // Which game Play starts: one card for each.
    const soloLabel = el('div', 'section-label', 'Single player');
    const modeRow = el('div', 'modes');
    const showMode = (): void => {
      for (const b of modeRow.children) b.classList.toggle('on', (b as HTMLElement).dataset.value === this.settings.mode);
      this.updatePlayLabel();
    };
    for (const [value, name, about] of MODES) {
      const b = el('button', 'mode');
      b.type = 'button';
      b.dataset.value = value;
      // (What each mode is, for anyone who hovers over it.)
      b.title = about;
      b.append(el('span', 'mode-name', name));
      b.addEventListener('click', () => {
        this.settings.mode = value;
        showMode();
        this.changed();
      });
      modeRow.append(b);
    }
    this.refreshers.push(showMode);
    soloLabel.classList.add('solo-part');
    modeRow.classList.add('solo-part');

    // How good the bots are.
    const skillRow = el('div', 'skill-row');
    const skill = el('div', 'segmented');
    const showSkill = (): void => {
      for (const b of skill.children) b.classList.toggle('on', ((b as HTMLElement).dataset.value === 'hard') === this.settings.hardBots);
    };
    for (const [value, name, about] of [
      ['regular', 'Regular', 'The bots as they have always been.'],
      ['hard', 'Hard', 'The bots open fire sooner, shoot a lot more, and hit a lot more of it.'],
    ]) {
      const b = el('button', '', name);
      b.type = 'button';
      b.dataset.value = value;
      b.title = about;
      b.addEventListener('click', () => {
        this.settings.hardBots = value === 'hard';
        showSkill();
        this.changed();
      });
      skill.append(b);
    }
    skillRow.append(el('span', 'skill-label', 'Bots'), skill);
    skillRow.classList.add('solo-part');
    this.refreshers.push(showSkill);
    showSkill();

    this.note = el('div', 'menu-note');

    // --- everything else, on tabs that stay shut until asked for ---
    const controlsPanel = el('div', 'tab-panel');
    const table = el('div', 'controls');
    for (const [key, what] of CONTROLS) {
      table.append(el('span', 'key', key), el('span', '', what));
    }
    controlsPanel.append(table);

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
    numeric('Volume', 'volume', percent);
    numeric('Resolution', 'renderScale', percent);
    this.toggle(form, 'Auto resolution (hold frame rate)', 'autoScale');
    this.toggle(form, 'Smooth edges (reloads)', 'antialias');
    this.toggle(form, 'Low-latency display (reloads)', 'lowLatency');
    numeric('Crosshair size', 'crosshairSize', (v) => v.toFixed(1));
    this.choice(form, 'Crosshair', 'crosshairStyle', [
      ['cross', 'Cross'],
      ['dot', 'Dot'],
      ['circle', 'Circle'],
    ]);
    this.color(form, 'Crosshair colour', 'crosshairColor');
    this.toggle(form, 'Invert mouse Y', 'invertY');
    this.toggle(form, 'Show FPS', 'showFps');
    settingsPanel.append(form);
    const defaults = el('button', 'ghost', 'Default settings');
    defaults.addEventListener('click', () => {
      // Tuning has its own reset, and which game to play is not a setting in this sense.
      const { tuning, antialias, mode, hardBots } = this.settings;
      Object.assign(this.settings, DEFAULT_SETTINGS);
      this.settings.tuning = tuning;
      this.settings.mode = mode;
      this.settings.hardBots = hardBots;
      this.refresh();
      this.changed();
      if (this.settings.antialias !== antialias) this.cb.onRestart();
    });
    const settingsButtons = el('div', 'menu-buttons');
    settingsButtons.append(defaults);
    settingsPanel.append(settingsButtons);

    const tuningPanel = this.buildTuning();

    const tabs = el('div', 'tabs');
    const panels: [string, HTMLDivElement][] = [
      ['Controls', controlsPanel],
      ['Settings', settingsPanel],
      ['Tuning', tuningPanel],
    ];
    const buttons: HTMLButtonElement[] = [];
    /** Open one tab's panel, or (asked for the one already open) shut them all. */
    const showTab = (which: number): void => {
      panels.forEach(([, panel], i) => {
        const open = i === which && panel.classList.contains('hidden');
        panel.classList.toggle('hidden', !open);
        buttons[i].classList.toggle('on', open);
      });
    };
    panels.forEach(([name, panel], i) => {
      const b = el('button', '', name);
      b.type = 'button';
      b.addEventListener('click', () => showTab(i));
      buttons.push(b);
      if (name === 'Tuning') this.tuningTab = b;
      tabs.append(b);
      panel.classList.add('hidden');
    });

    this.onlineRow = this.buildOnline();
    card.append(header, nameRow, soloLabel, modeRow, skillRow, this.onlineRow, this.note, tabs, controlsPanel, settingsPanel, tuningPanel);
    showMode();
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
    const metres = (v: number): string => `${Math.round(v)} m`;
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
      ['Carving (turning on the ground)', 'carve', units],
      ['Air strafing', 'airStrafe', units],
      ['Hover-walk speed', 'runSpeed', one],
      ['Knockback', 'knockback', times],
    ]);
    group('Blast Orb', [
      ['Orb speed', 'blastSpeed', units],
      ['Time between shots', 'blastRefire', secs],
      ['Splash radius', 'blastSplash', one],
      ['Arc (how fast it falls)', 'blastDrop', units],
      ['Full damage out to', 'blastRange', metres],
    ]);
    group('Pulse Repeater', [
      ['Orb speed', 'pulseSpeed', units],
      ['Time between shots', 'pulseRefire', secs],
      ['Arc (how fast it falls)', 'pulseDrop', units],
      ['Overheats after', 'pulseHeat', secs],
      ['Cools down in', 'pulseCool', secs],
      ['Full damage out to', 'pulseRange', metres],
    ]);
    group('Health', [
      ['Regained per second', 'healthRegen', (v) => v.toFixed(2)],
      ['Max health per damage dealt', 'healthGain', percent],
    ]);
    group('Shots and targets', [
      ['Velocity carried by shots', 'inherit', percent],
      ['Target speed', 'targetSpeed', times],
    ]);
    const bots = group('Bots', [
      ['Aim', 'botAim', percent],
      ['Damage', 'botDamage', times],
    ]);
    this.toggle(bots, 'Shoot back (deathmatch)', 'botsShoot', true);
    group('Battle royale', [
      ['Opponents (next match)', 'royaleBots', units],
      ['Pace of the collapse', 'zonePace', times],
    ]);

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
    key: 'invertY' | 'showFps' | 'botsShoot' | 'autoScale' | 'antialias' | 'lowLatency',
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
      if (key === 'antialias' || key === 'lowLatency') this.cb.onRestart();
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
    if (!this.ready) return;
    const mode = this.settings.mode;
    const waiting = this.online === 'connecting' || this.online === 'waiting';
    this.playButton.disabled = waiting;
    if (waiting) {
      this.playButton.textContent = this.online === 'connecting' ? 'Joining…' : 'In the lobby';
      return;
    }
    if (this.online === 'playing') {
      this.playButton.textContent = this.sessionOver ? 'Play again' : this.paused ? 'Resume' : 'Play';
      return;
    }
    let label = 'Play';
    if (this.paused && this.sessionMode !== null) {
      if (mode !== this.sessionMode) label = `Start ${MODE_NAMES[mode]}`;
      else label = this.sessionOver ? 'New match' : 'Resume';
    }
    this.playButton.textContent = label;
  }

  /**
   * The online section, made once: where things stand (while joining a game, or in one), a form for
   * making a game of your own, and the server's list of games, each with a button to join it.
   */
  private buildOnline(): HTMLDivElement {
    const box = el('div', 'online hidden');
    this.onlineStatus = el('div', 'online-status hidden');

    // --- making a game: what it is called, which kind, and the bots ---
    const create = el('div', 'online-create');
    const input = el('input', 'name-input game-name-input') as HTMLInputElement;
    input.type = 'text';
    input.maxLength = GAME_NAME_MAX;
    input.placeholder = 'Name your game';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Name of your game');
    // (Typing here is typing, not playing: keys go no further. Enter makes the game.)
    for (const type of ['keydown', 'keyup', 'keypress'] as const) input.addEventListener(type, (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      // (Not the Enter that finishes composing a word in an input method: the name is not done yet.)
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) this.createButton.click();
    });
    input.addEventListener('blur', () => (input.value = cleanGameName(input.value)));
    this.gameNameInput = input;

    const kinds = el('div', 'segmented');
    for (const mode of NET_MODES) {
      const b = el('button', '', NET_MODE_SHORT[mode]);
      b.type = 'button';
      b.title = MODES.find(([m]) => m === mode)?.[2] ?? '';
      b.addEventListener('click', () => {
        this.hostMode = mode;
        this.refreshCreate();
      });
      this.createRefreshers.push(() => b.classList.toggle('on', this.hostMode === mode));
      kinds.append(b);
    }
    const bots = el('div', 'segmented');
    for (const [name, on, hard, about] of [
      ['Regular', true, false, 'Bots fill out the match: the bots as they have always been.'],
      ['Hard', true, true, 'Bots fill out the match: they open fire sooner, shoot a lot more, and hit a lot more of it.'],
      ['Off', false, false, 'Nobody but the people.'],
    ] as const) {
      const b = el('button', '', name);
      b.type = 'button';
      b.title = about;
      b.addEventListener('click', () => {
        this.hostBots = on;
        this.hostHard = hard;
        this.refreshCreate();
      });
      this.createRefreshers.push(() => b.classList.toggle('on', this.hostBots === on && (!on || this.hostHard === hard)));
      bots.append(b);
    }
    this.createButton = el('button', 'ghost accent', 'Create game');
    this.createButton.type = 'button';
    this.createButton.addEventListener('click', () => {
      if (this.online !== 'idle' || this.createButton.disabled) return;
      const name = cleanGameName(input.value);
      input.value = name;
      this.cb.onHostGame(name, this.hostMode, this.hostBots, this.hostBots && this.hostHard);
    });
    this.createNote = el('span', 'online-note');
    const nameRow = el('div', 'create-row');
    nameRow.append(input, this.createButton, this.createNote);
    const kindRow = el('div', 'create-row');
    kindRow.append(el('span', 'skill-label', 'Game'), kinds, el('span', 'skill-label', 'Bots'), bots);
    create.append(el('div', 'section-label', 'Make a game'), nameRow, kindRow);

    // --- the games there are to join ---
    const head = el('div', 'games-head');
    head.append(el('span', 'section-label', 'Join a game'), el('span', 'online-note', 'Updates by itself'));
    this.gamesBox = el('div', 'games');

    box.append(el('div', 'section-label', 'Online'), this.onlineStatus, create, head, this.gamesBox);
    this.refreshCreate();
    this.showGames();
    return box;
  }

  /** Show which kind of game and which bots are picked, and whether a game can be made just now. */
  private refreshCreate(): void {
    this.createRefreshers.forEach((f) => f());
    const idle = this.online === 'idle';
    const full = this.games?.full === true;
    this.createButton.disabled = !idle || full;
    this.gameNameInput.disabled = !idle;
    const start = this.hostMode === 'deathmatch' ? 'join any time' : this.hostBots ? 'you start it when everyone is in' : 'needs 2 or more, and you start it';
    this.createNote.textContent = full ? 'This server has as many games as it can run. Join one below.' : `Up to ${NET_PLAYERS} players  ·  ${start}`;
  }

  /** The server's list of games has been fetched (or could not be, with null). */
  setGames(list: GameList | null): void {
    this.games = list;
    this.refreshCreate();
    this.showGames();
  }

  private showGames(): void {
    const list = this.games;
    const idle = this.online === 'idle';
    // (Only redrawn when something about it has changed, so that it does not flicker under the mouse.)
    const key = JSON.stringify([list, idle]);
    if (key === this.gamesShown) return;
    this.gamesShown = key;
    if (!list) {
      this.gamesBox.replaceChildren(el('div', 'games-empty', 'Looking for games…'));
      return;
    }
    if (list.games.length === 0) {
      this.gamesBox.replaceChildren(el('div', 'games-empty', 'No games yet. Make one above, and tell everyone to join it.'));
      return;
    }
    this.gamesBox.replaceChildren(
      ...list.games.map((g) => {
        const row = el('div', 'game-row');
        const main = el('div', 'game-main');
        const bots = g.bots ? (g.hard ? 'hard bots' : 'bots') : 'no bots';
        main.append(el('div', 'game-name', g.name), el('div', 'game-sub', `${NET_MODE_NAMES[g.mode]}  ·  ${bots}  ·  run by ${g.host}`));
        const full = g.n >= g.max;
        const state = el('div', `game-state ${g.playing ? 'playing' : 'lobby'}`, g.playing ? 'Playing' : 'In lobby');
        const join = el('button', 'ghost', full ? 'Full' : 'Join');
        join.type = 'button';
        join.disabled = full || !idle;
        if (g.playing && g.mode !== 'deathmatch') join.title = 'A match is being played: you will be in the next one.';
        join.addEventListener('click', () => {
          if (this.online === 'idle') this.cb.onJoinGame(g);
        });
        row.append(main, el('div', 'game-count', `${g.n}/${g.max}`), state, join);
        return row;
      }),
    );
  }

  /**
   * Say where things stand with playing online: not offered, on offer, joining a game, in its lobby,
   * or playing in it. `game` is the name of the game; `lobby`, what its lobby last said.
   */
  setOnline(state: OnlineState, game?: string, lobby?: Extract<ServerMsg, { t: 'wait' }>): void {
    this.online = state;
    if (game !== undefined) this.gameLabel = game;
    if (lobby) this.lobby = lobby;
    if (state === 'idle' || state === 'hidden') {
      this.gameLabel = '';
      this.lobby = null;
    }
    this.onlineRow.classList.toggle('hidden', state === 'hidden');
    const busy = state === 'connecting' || state === 'waiting' || state === 'playing';
    // Once you are joining a game (or in one), nothing else on the menu is to be picked.
    this.card.classList.toggle('locked', busy);
    this.refreshCreate();
    this.showGames();
    this.showStatus(state);
    this.updatePlayLabel();
  }

  /** What is going on, where it cannot be missed, and what there is to do about it. */
  private showStatus(state: OnlineState): void {
    const status = this.onlineStatus;
    const busy = state === 'connecting' || state === 'waiting' || state === 'playing';
    status.className = `online-status ${busy ? state : 'hidden'}`;
    if (!busy) {
      status.replaceChildren();
      return;
    }
    const w = state === 'waiting' ? this.lobby : null;
    const game = w?.game || this.gameLabel || 'a game';
    const text = el('div', 'online-status-text');
    let title: string;
    let sub: string;
    if (state === 'connecting') {
      title = `Joining ${game}`;
      sub = 'Connecting…';
    } else if (state === 'playing') {
      title = `In ${game}`;
      sub = 'Press Play to go in  ·  Leave to play something else';
    } else if (!w) {
      title = game;
      sub = 'Waiting…';
    } else {
      title = game;
      const bots = w.hard === undefined ? 'no bots' : w.hard ? 'hard bots' : 'bots';
      const people = w.max ? `${w.n}/${w.max} players` : `${w.n} ${w.n === 1 ? 'player' : 'players'}`;
      const short = w.need - w.n;
      let what: string;
      if (w.busy) what = 'A match is being played  ·  you are in the next one';
      else if (w.in !== undefined) what = `Starting in ${w.in}…`;
      else if (w.host) what = short > 0 ? `Waiting for ${short} more to join` : 'Start the match when everyone is in';
      else if (w.names?.length) what = `Waiting for ${w.names[0]} to start the match…`;
      else what = short > 0 ? `Waiting for ${short} more…` : 'Waiting…';
      sub = `${NET_MODE_NAMES[w.mode]}  ·  ${bots}  ·  ${people}  ·  ${what}`;
    }
    text.append(el('div', 'online-status-title', title), el('div', 'online-status-sub', sub));
    // Who is in the lobby, whoever runs it first.
    if (w?.names?.length) {
      const names = el('div', 'online-names');
      w.names.forEach((name, i) => names.append(el('span', i === 0 ? 'online-name host' : 'online-name', name)));
      text.append(names);
    }
    const buttons = el('div', 'online-status-buttons');
    if (w?.host && !w.busy && w.in === undefined) {
      const start = el('button', 'play start', 'Start match');
      start.type = 'button';
      start.disabled = w.n < w.need;
      start.addEventListener('click', () => {
        start.disabled = true;
        this.cb.onBeginOnline();
      });
      buttons.append(start);
    }
    const out = el('button', 'ghost', state === 'connecting' ? 'Cancel' : 'Leave');
    out.type = 'button';
    out.addEventListener('click', () => this.cb.onLeaveOnline());
    buttons.append(out);
    status.replaceChildren(text, buttons);
  }

  setNote(text: string): void {
    this.note.textContent = text;
    this.note.classList.toggle('show', text.length > 0);
  }

  /**
   * Put the menu up. `paused` with the mode of the match under way behind it
   * (and whether that match is finished), or neither before the first one.
   */
  show(paused: boolean, sessionMode: GameMode | null = null, sessionOver = false): void {
    this.paused = paused;
    this.sessionMode = sessionMode;
    this.sessionOver = sessionOver;
    this.updatePlayLabel();
    this.sessionButtons.classList.toggle('in-session', paused);
    // In a match, Esc brings up this and no more: carry on, leave, or change a setting. Choosing a
    // game is for when you are not in one.
    this.card.classList.toggle('paused', paused);
    this.card.classList.toggle('net', paused && this.online === 'playing');
    const net = this.online === 'playing';
    // (An online match does not stop for you; and its numbers are the server's, not the Tuning tab's.)
    this.title.textContent = paused ? (sessionOver ? 'MATCH OVER' : net ? 'IN A MATCH' : 'PAUSED') : 'THE PIT';
    if (this.tuningTab) this.tuningTab.hidden = paused && net;
    this.againButton.hidden = net && !sessionOver;
    this.respawnButton.hidden = net;
    this.sessionButtons.classList.toggle('in-royale', sessionMode !== null && sessionMode !== 'deathmatch');
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  get visible(): boolean {
    return !this.root.classList.contains('hidden');
  }
}
