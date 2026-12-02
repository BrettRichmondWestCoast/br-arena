// Ties everything together: runs the simulation at a fixed tick rate, turns
// its events into sights and sounds, and renders an interpolated view of it
// every display frame.

import * as THREE from 'three';
import { Sfx } from './audio/sfx';
import { Input, type LockResult } from './input/input';
import { AutoScale } from './render/autoScale';
import { Dust } from './render/dust';
import { Effects } from './render/effects';
import { Gfx, quakeFovToVertical } from './render/gfx';
import { SHAPES } from './render/particles';
import { ProjectileViews } from './render/projectileViews';
import { Sky } from './render/sky';
import { TargetViews } from './render/targetViews';
import {
  type Ground,
  NO_COLLAPSE,
  type TerrainUniforms,
  type TerrainSet,
  bakeTerrainSet,
  buildBeacons,
  buildTerrainMesh,
  useTerrainSet,
  buildVeil,
  createTerrainUniforms,
} from './render/terrainMesh';
import { createGlowTexture } from './render/textures';
import { NetClient, playerLabel } from './net/client';
import { type ClientMsg, type GameList, LIST_PATH, NET_PATH, type ServerMsg, type Who } from './net/protocol';
import { applyTuning, netMap } from './net/setup';
import { GLIDE_HOVER, GLIDE_RADIUS, MUZZLE_FORWARD, TICK_DT } from './sim/constants';
import type { MapData } from './sim/mapdef';
import { buildDuneSea } from './sim/maps/duneSea';
import { type GameEvent, type GameMode, NOBODY, PLAYER, W_ORB, W_ROCKET, emptyCmd, teamGame } from './sim/types';
import { angleVectors, vec3 } from './sim/vec';
import { World } from './sim/world';
import { Hud, type MatchStats } from './ui/hud';
import { Menu } from './ui/menu';
import { DEFAULT_TUNING, loadSettings } from './ui/settings';

type State = 'loading' | 'menu' | 'playing';

const DEG = Math.PI / 180;
const MAX_TICKS_PER_FRAME = 16;
/** How long after the pointer lock is released browsers refuse to grant it again. */
const RELOCK_COOLDOWN_MS = 1500;
/** How often the server's list of games is fetched again while the menu is up. */
const GAMES_REFRESH_MS = 2000;

const fwd = vec3();
const rightV = vec3();
const upV = vec3();
const muzzle = new THREE.Vector3();
const camFwd = new THREE.Vector3();

const WHITE: readonly [number, number, number] = [1, 1, 1];
/** You, and anyone on your side: always this orange, which nobody else comes near. */
const OURS = 0xff7a2a;
const OURS_RGB: [number, number, number] = [1, 0x7a / 255, 0x2a / 255];

/** What to call a colour, by its hue in degrees: each name covers hues up to the number beside it. */
const HUE_NAMES: [number, string][] = [
  [95, 'lime'],
  [150, 'green'],
  [195, 'teal'],
  [225, 'sky'],
  [260, 'blue'],
  [290, 'violet'],
  [325, 'pink'],
  [361, 'red'],
];

/** What the bots are called, in the order they join a battle royale. */
const BOT_NAMES = ['Vega', 'Orion', 'Lyra', 'Rigel', 'Altair', 'Sirius', 'Deneb', 'Mira', 'Atlas', 'Nova', 'Zenith', 'Halo', 'Ember', 'Quill', 'Onyx'];

/** Online: what to call the people among them, by who they are here. */
const people = new Map<number, string>();

function botName(id: number): string {
  return people.get(id) ?? BOT_NAMES[id % BOT_NAMES.length];
}

/** 1st, 2nd, 3rd, 4th... */
function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

/** Sand kicked up by skiing glows this colour; boosters burn this one. */
const SPRAY: readonly [number, number, number] = [1.0, 0.8, 0.55];
const EXHAUST: readonly [number, number, number] = [0.55, 0.88, 1.0];

export class Game {
  readonly settings = loadSettings();
  readonly gfx: Gfx;
  /** The match in progress. A new one replaces it. */
  world: World;
  readonly input: Input;
  readonly sfx = new Sfx();
  readonly hud: Hud;
  readonly menu: Menu;

  private effects!: Effects;
  private projectiles!: ProjectileViews;
  private targets!: TargetViews;
  private dust!: Dust;
  /** The ground, and its shader's inputs: both are told where the eye is every frame. */
  private ground!: Ground;
  private groundUniforms!: TerrainUniforms;
  private glow!: THREE.Texture;
  /** Everyone's own colour, by who they are (PLAYER or a target id): what their shots are drawn in. */
  private readonly colors = new Map<number, [number, number, number]>();
  /** Team mode: each other team's hue, in degrees, for naming it. */
  private readonly hues = new Map<number, number>();
  /** And their shape (an index into SHAPES); the practice targets, which are round, have none. */
  private readonly shapes = new Map<number, number>();
  /** Battle royale: the lit dust over the edge of the ground. */
  private veil!: THREE.Mesh;
  /** The deathmatch map. Its ground is the ground of every match, whatever the mode. */
  private readonly baseMap: MapData;
  /** The bigger bowl the team game is played on, and what each ground needs to be drawn: its textures and its landmarks. */
  private teamsMap!: MapData;
  private baseSet!: TerrainSet;
  private teamsSet!: TerrainSet;
  private baseBeacons!: THREE.Group;
  private teamsBeacons!: THREE.Group;
  /** Play was asked for by way of "New match": start over rather than carry on. */
  private wantNewMatch = false;

  private state: State = 'loading';
  /** Until the first Play, the arena runs in the background behind the menu. */
  private attract = true;
  /** Mouse capture is unavailable (e.g. a sandboxed frame): play with a free cursor. */
  private freeLook = false;
  private lockFailures = 0;
  private lastUnlock = -1e9;
  private relockTimer = 0;

  /** When set, the frame loop idles and time only advances through step(). Used by automated checks. */
  manualStepping = false;
  /** When set, every battle royale is this one, rather than a new one each time. Used by automated checks. */
  matchSeed: number | null = null;

  /** Online: this machine's end of the match, the line to the server, and how far along joining one is. */
  private net: NetClient | null = null;
  private socket: WebSocket | null = null;
  private online: 'off' | 'connecting' | 'waiting' | 'playing' = 'off';
  /** Online: bots make up the numbers in the match being played. */
  private netFill = true;

  private readonly cmd = emptyCmd();
  private acc = 0;
  private last = 0;

  // Camera smoothing state.
  private fovV: number;
  private nextSpawn = 1;
  private idleTime = 0;
  /** Chooses the resolution that keeps the frame rate up, from the frame rate measured here. */
  private readonly auto = new AutoScale();
  private rateTime = 0;
  private rateFrames = 0;
  private reportedEventError = false;
  /** View yaw of the spawn point last used, restored when attract mode ends. */
  private spawnYaw = 0;
  private sprayDebt = 0;
  private warnedBounds = false;

  constructor(canvas: HTMLCanvasElement, ui: HTMLElement) {
    this.gfx = new Gfx(canvas, this.settings.antialias, this.settings.lowLatency);
    this.fovV = quakeFovToVertical(this.settings.fov);
    this.baseMap = buildDuneSea();
    // Behind the start menu it is always the open arena, with nobody shooting.
    this.world = new World(this.baseMap);
    this.input = new Input(canvas, this.settings);
    this.hud = new Hud(ui, this.settings);
    this.hud.nameOf = botName;
    this.hud.setVisible(false);
    this.menu = new Menu(ui, this.settings, {
      onPlay: () => void this.play(),
      onChange: () => this.applySettings(),
      onRespawn: () => {
        if (this.world.royale) return;
        this.world.respawnPlayer(this.nextSpawn++);
        this.drainEvents();
        this.menu.setNote('Moved to a spawn point.');
      },
      onNewMatch: () => {
        if (this.online === 'playing') this.net?.again();
        else this.wantNewMatch = true;
        void this.play();
      },
      onHostGame: (game, mode, bots, hard) => this.goOnline({ t: 'host', game, mode, bots, hard, name: this.settings.name }, game),
      onJoinGame: (game) => this.goOnline({ t: 'join', id: game.id, name: this.settings.name }, game.name),
      onBeginOnline: () => this.sendOnline({ t: 'begin' }),
      onLeaveOnline: () => this.leaveOnline(''),
      onLeave: () => {
        // The match behind the menu is over with: the next Play starts a fresh one.
        this.wantNewMatch = true;
        this.menu.show(false);
      },
      onRestart: () => {
        this.menu.setNote('Restarting…');
        try {
          location.reload();
        } catch {
          // Fall through to the note below.
        }
        window.setTimeout(() => this.menu.setNote('Reload the page for that to take effect.'), 2500);
      },
    });

    this.input.onLockChange = (locked) => {
      if (locked) {
        // Capture works (again): leave the free-cursor fallback behind.
        this.lockFailures = 0;
        this.freeLook = false;
        this.enterPlaying();
      } else {
        this.lastUnlock = performance.now();
        if (this.state === 'playing' && !this.freeLook) this.pause();
      }
    };
    this.input.onLockError = () => this.lockFailed('failed');
    this.input.onAction = (action) => {
      if (action === 'pause') {
        // With a lock held, releasing it pauses us via pointerlockchange.
        // Without one there is nothing to release, so pause directly.
        if (this.freeLook || !this.input.pointerLocked) this.pause();
        else this.input.releaseLock();
      } else if (this.state !== 'playing') {
        // Nothing else means anything behind the menu.
      } else if (action === 'respawn') {
        // Step through the spawn points in turn, so the key always takes you somewhere new.
        if (this.world.royale) this.hud.toast('No respawning in a battle royale: lives are what bring you back', 2.5);
        else this.world.respawnPlayer(this.nextSpawn++);
      } else if (action === 'restart') {
        // Once a battle royale is decided for you, Enter starts the next.
        const w = this.world;
        if (this.online === 'playing') this.net?.again();
        else if (w.over || (w.royale && !w.player.alive)) this.beginMatch(w.mode, false);
      }
    };
    window.addEventListener('blur', () => {
      if (this.state === 'playing' && this.freeLook) this.pause();
    });
    window.addEventListener('resize', () => {
      if (this.gfx.resize(this.renderScale())) this.redraw();
    });
  }

  /** Build the level and everything that draws it, then start the frame loop. */
  async init(): Promise<void> {
    const { gfx, world } = this;
    gfx.resize(this.renderScale());
    this.applySettings();

    const map = world.map;
    const glow = createGlowTexture();
    this.glow = glow;
    // Open terrain: a long view, so push the far plane right out.
    gfx.camera.near = 0.1;
    gfx.camera.far = 6000;
    gfx.camera.updateProjectionMatrix();
    const uniforms = createTerrainUniforms(map);
    this.groundUniforms = uniforms;
    const terrain = await buildTerrainMesh(map, uniforms, (f) => this.menu.setLoading(f * 0.4));
    this.baseSet = terrain.set;
    // The team game's bigger bowl: built and lit now, so that starting a match later is instant.
    this.teamsMap = buildDuneSea('teams');
    this.teamsSet = await bakeTerrainSet(this.teamsMap, (f) => this.menu.setLoading(0.4 + f * 0.6));
    this.menu.setLoading(1);
    this.ground = terrain.ground;
    gfx.terrainDepth = this.ground.depthMaterial;
    this.veil = buildVeil(uniforms);
    this.baseBeacons = buildBeacons(map, uniforms);
    this.teamsBeacons = buildBeacons(this.teamsMap, uniforms);
    this.teamsBeacons.visible = false;
    gfx.scene.add(this.ground.group, this.baseBeacons, this.teamsBeacons, this.veil, new Sky(map.sunDir).mesh);
    this.dust = new Dust();
    gfx.scene.add(this.dust.lines);
    this.effects = new Effects(gfx.scene, uniforms);
    this.targets = new TargetViews(gfx.scene, world, glow, this.effects.additive, this.effects.solid, 1 / uniforms.fogDensity.value, this.assignLooks());
    this.projectiles = new ProjectileViews(gfx.scene, this.effects);

    // Compile every shader up front so the first burst of effects doesn't hitch.
    gfx.renderer.compile(gfx.scene, gfx.camera);

    this.drainEvents();
    this.input.setView(world.player.yaw, 0);
    this.state = 'menu';
    this.menu.setLoading(null);
    this.menu.show(false);
    void this.probeOnline();
    console.info(`[arena] ${map.name}: ground mesh of ${this.ground.triangles} triangles, built in ${Math.round(terrain.bakeMs)} ms`);

    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  // --- state changes -----------------------------------------------------------------

  private applySettings(): void {
    const s = this.settings;
    this.applyTuning();
    this.sfx.setVolume(s.volume);
    this.hud.applySettings();
    this.gfx.resize(this.renderScale());
    this.redraw();
  }

  /** Hand the current match the numbers from the Tuning tab. */
  private applyTuning(): void {
    const s = this.settings;
    const t = s.tuning;
    const world = this.world;
    if (this.online === 'playing') {
      // Online, the numbers are the server's, and the same for everybody.
      applyTuning(world, DEFAULT_TUNING);
      world.botsShoot = true;
      world.botHard = false;
      return;
    }
    applyTuning(world, t);
    // Nobody shoots at the view behind the start menu. In a battle royale
    // everybody shoots, whatever the deathmatch's practice setting says.
    world.botsShoot = (s.botsShoot || world.royale) && !this.attract;
    world.botHard = s.hardBots;
  }

  /** The fraction of full resolution to draw at right now. */
  private renderScale(): number {
    const s = this.settings;
    const scale = s.autoScale ? s.renderScale * this.auto.scale : s.renderScale;
    this.hud.renderScale = scale;
    return scale;
  }

  /**
   * Draw a frame right now without advancing time. Resizing clears the
   * canvas, and while paused the frame loop only redraws occasionally, so
   * anything that changes what should be on screen calls this.
   */
  private redraw(): void {
    if (this.state !== 'loading' && !this.manualStepping) this.step(0);
  }

  private async play(): Promise<void> {
    this.sfx.unlock();
    this.menu.setNote('');
    // Always ask for the mouse, even after falling back to a free cursor
    // earlier: whatever blocked capture then may have been temporary.
    const result = await this.input.requestLock();
    if (result !== 'ok') this.lockFailed(result);
    // On success, pointerlockchange takes it from here.
  }

  /**
   * An online match has started while the menu was up: go straight into it. The mouse can only be
   * taken on a click or a key, and the one that joined the match may be too long ago to count; then
   * the next one anywhere will do.
   */
  private async autoPlay(): Promise<void> {
    this.sfx.unlock();
    const result = this.freeLook ? 'blocked' : await this.input.requestLock();
    if (result === 'ok' || this.state !== 'menu' || this.online !== 'playing') return;
    if (this.freeLook || result === 'unsupported' || result === 'blocked') {
      this.lockFailed(result);
      return;
    }
    this.menu.show(true, this.world.mode, false);
    this.menu.setNote('The match has started  ·  click anywhere or press any key to go in');
    const go = (ev: Event): void => {
      if (ev instanceof KeyboardEvent && ev.key === 'Escape') return;
      // (A click on something on the menu is for that thing.)
      if (ev.target instanceof Element && ev.target.closest('button, input, select, a, label')) return;
      window.removeEventListener('pointerdown', go, true);
      window.removeEventListener('keydown', go, true);
      if (this.state === 'menu' && this.online === 'playing') void this.play();
    };
    window.addEventListener('pointerdown', go, true);
    window.addEventListener('keydown', go, true);
  }

  private lockFailed(result: LockResult): void {
    if (this.state !== 'menu') return;
    if (this.freeLook) {
      // Capture is still unavailable: carry on without it, as before.
      this.enterPlaying();
    } else if (result === 'unsupported' || result === 'blocked') {
      this.startFreeLook();
    } else if (performance.now() - this.lastUnlock < RELOCK_COOLDOWN_MS) {
      // Browsers refuse to re-capture the mouse for a moment after Esc. The
      // click that got us here stays valid for a few seconds, so just wait
      // out the cooldown and ask again.
      if (this.relockTimer === 0) {
        const wait = RELOCK_COOLDOWN_MS - (performance.now() - this.lastUnlock) + 60;
        this.menu.setNote('Resuming…');
        this.relockTimer = window.setTimeout(() => {
          this.relockTimer = 0;
          if (this.state === 'menu') void this.play();
        }, wait);
      }
    } else if (++this.lockFailures >= 2) {
      this.startFreeLook();
    } else {
      this.menu.setNote('Could not capture the mouse. Click Play again.');
    }
  }

  private startFreeLook(): void {
    this.freeLook = true;
    this.enterPlaying();
    this.hud.toast('Mouse capture unavailable here — look with the mouse, Esc or P for the menu', 6);
  }

  /** Start playing without mouse capture (automated tests, restricted frames). */
  startWithoutCapture(): void {
    this.freeLook = true;
    this.enterPlaying();
  }

  private enterPlaying(): void {
    if (this.state === 'loading') return;
    const mode = this.settings.mode;
    const w = this.world;
    // Carry on with the match behind the menu, unless there is none yet, it
    // is over, or a different game (or a fresh one) has been asked for.
    if (this.online === 'playing') {
      // An online match goes on whether you are looking or not: there is nothing to start.
    } else if (this.attract || this.wantNewMatch || mode !== w.mode || w.over || (w.royale && !w.player.alive)) {
      this.beginMatch(mode, this.attract);
    }
    this.state = 'playing';
    this.input.active = true;
    this.input.releaseAll();
    this.menu.setNote('');
    this.menu.hide();
    this.hud.setVisible(true);
    this.sfx.resume();
    document.body.classList.toggle('free-look', this.freeLook);
    this.last = performance.now();
  }

  /**
   * Throw away the match in progress and start another: a new world, and
   * new views of everything in it. The ground itself, and what draws it,
   * is the same for every match.
   */
  private beginMatch(mode: GameMode, first: boolean, net?: { seed: number; bots: number; fill: boolean; hard?: boolean; slot: number; who: Who }): void {
    this.attract = false;
    this.wantNewMatch = false;
    const royale = mode !== 'deathmatch';
    const big = teamGame(mode);
    const map = net ? netMap(mode, (big ? this.teamsMap : this.baseMap).terrain, net.bots, net.fill) : royale ? buildDuneSea(mode, this.baseMap.terrain, this.settings.tuning.royaleBots) : this.baseMap;
    // Draw the ground this match is on.
    useTerrainSet(this.groundUniforms, big ? this.teamsSet : this.baseSet);
    this.baseBeacons.visible = !big;
    this.teamsBeacons.visible = big;
    // Every battle royale is a different one; the practice arena is always the same.
    this.world = new World(map, net ? net.seed : royale ? (this.matchSeed ?? Math.floor(Math.random() * 0x7fffffff)) : undefined);
    people.clear();
    if (net && this.net) {
      this.net.attach(this.world, net.slot, net.who);
      this.netFill = net.fill;
      this.namePeople();
    }
    this.targets.dispose();
    this.targets = new TargetViews(this.gfx.scene, this.world, this.glow, this.effects.additive, this.effects.solid, 1 / this.groundUniforms.fogDensity.value, this.assignLooks());
    this.projectiles.clear();
    this.applyTuning();
    this.hud.newMatch(
      this.world,
      (this.world.teams[0]?.members ?? []).filter((id) => id !== PLAYER).map(botName),
    );
    this.acc = 0;
    this.nextSpawn = 1;
    this.warnedBounds = false;
    // The world announced where the player starts: face the way that says.
    this.drainEvents();
    this.input.setView(this.spawnYaw, 0);
    if (net) {
      const game = mode === 'deathmatch' ? 'deathmatch' : mode === 'teams' ? 'team royale' : mode === 'duos' ? 'duos' : 'solo royale';
      const mates = (this.world.teams[0]?.members ?? []).filter((id) => people.has(id)).map(botName);
      const side = teamGame(mode) ? `  ·  ${mates.length ? `with ${mates.join(' and ')}` : 'the rest of your team are bots'}` : '';
      this.hud.toast(`Online  ·  ${game}  ·  ${net.fill ? (net.hard ? 'people and hard bots' : 'people and bots') : 'no bots'}${side}  ·  you are ${this.myName()}`, 7);
    } else if (royale) {
      this.hud.toast(
        teamGame(mode)
          ? `${mode === 'duos' ? 'Duos  ·  teams of two' : 'Team royale  ·  teams of three'}  ·  you cannot hurt your own side  ·  last team standing wins`
          : 'Solo royale  ·  the ground falls away from the outside in  ·  last one standing wins',
        7,
      );
    } else if (!first) {
      this.hud.toast('Deathmatch  ·  the open arena', 3);
    } else if (!this.freeLook) {
      this.hud.toast('You ski by yourself  ·  hold Space to boost up the next rise  ·  left click blast, right click pulse', 7);
    }
  }

  // --- online ---------------------------------------------------------------------------------

  /** Fetch the server's list of games: null if there is none to be had. */
  private async fetchGames(): Promise<GameList | null> {
    try {
      const res = await fetch(LIST_PATH.slice(1), { cache: 'no-store' });
      if (!res.ok) return null;
      const body = (await res.json()) as Partial<GameList>;
      return body.online === true && Array.isArray(body.games) ? (body as GameList) : null;
    } catch {
      return null;
    }
  }

  /**
   * Is this page being served by something that runs online matches? If so, offer them, and keep the
   * list of games up to date while there is anyone to see it.
   */
  private async probeOnline(): Promise<void> {
    const list = await this.fetchGames();
    // (Not that kind of server: the game is as it always was.)
    if (!list) return;
    if (this.online === 'off') this.menu.setOnline('idle');
    this.menu.setGames(list);
    window.setInterval(() => void this.refreshGames(), GAMES_REFRESH_MS);
  }

  private refreshing = false;

  /** The list again, if the menu is up for choosing a game (and the page is being looked at). */
  private async refreshGames(): Promise<void> {
    if (this.refreshing || this.online !== 'off' || !this.menu.visible || document.hidden) return;
    this.refreshing = true;
    try {
      const list = await this.fetchGames();
      // (Gone off to a game meanwhile: the list is for when that is over.)
      if (list && this.online === 'off') this.menu.setGames(list);
    } finally {
      this.refreshing = false;
    }
  }

  /** Say something to the server about the game you are in. */
  private sendOnline(msg: ClientMsg): void {
    const socket = this.socket;
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  }

  /** Make a game on the server, or join one from its list (`first` says which), and wait in its lobby. */
  private goOnline(first: Extract<ClientMsg, { t: 'host' | 'join' }>, game: string): void {
    if (this.online !== 'off') return;
    this.sfx.unlock();
    const url = new URL(NET_PATH.slice(1), location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.menu.setNote('Could not reach the server.');
      return;
    }
    this.socket = socket;
    this.online = 'connecting';
    this.menu.setNote('');
    this.menu.setOnline('connecting', game);
    const net = new NetClient(
      {
        send: (m) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m));
        },
      },
      () => performance.now() / 1000,
    );
    this.net = net;
    socket.onopen = () => socket.send(JSON.stringify(first));
    socket.onmessage = (ev) => {
      if (this.socket !== socket) return;
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMsg;
      } catch {
        return;
      }
      if (msg.t === 'wait') {
        // (Still looking at a match that has ended for you? It stays up until the next one.)
        if (this.online !== 'playing' || !msg.busy) this.online = 'waiting';
        if (this.online === 'waiting') this.menu.setOnline('waiting', msg.game, msg);
      } else if (msg.t === 'who') {
        const before = net.others.size;
        net.setWho(msg.who);
        this.namePeople();
        if (net.others.size !== before) this.hud.toast(net.others.size > before ? 'A player has joined' : 'A player has left', 3);
      } else if (msg.t === 'start') {
        this.online = 'playing';
        this.menu.setOnline('playing', msg.game);
        this.beginMatch(msg.mode, false, msg);
        this.sfx.life();
        if (this.state === 'menu') void this.autoPlay();
      } else if (msg.t === 'gone') {
        // The match is over for want of anyone to play it with: back to waiting.
        net.detach();
        this.hud.toast('The other player has left', 4);
        this.menu.setNote('The other player has left. Waiting for someone else…');
        this.backToMenu();
      } else {
        net.receive(msg);
      }
    };
    socket.onclose = (ev) => {
      if (this.socket === socket) this.leaveOnline(ev.reason || 'The connection to the server was lost.');
    };
  }

  /** Deathmatch: the five with the most kills (and you, wherever you are), for the corner of the screen. */
  private showScores(): void {
    const w = this.world;
    const net = this.net?.world === w ? this.net : null;
    const all: { id: number; score: number }[] = [{ id: PLAYER, score: w.scores.get(PLAYER) ?? 0 }];
    for (const t of w.targets) {
      if (!t.body) continue;
      // (With no bots, a seat nobody is in is nobody.)
      if (net && !this.netFill && !net.others.has(t.id)) continue;
      all.push({ id: t.id, score: w.scores.get(t.id) ?? 0 });
    }
    all.sort((a, b) => b.score - a.score || a.id - b.id);
    const rows = all.map((r, i) => ({ place: i + 1, name: r.id === PLAYER ? (net ? `${this.myName()} (you)` : 'You') : botName(r.id), score: r.score, me: r.id === PLAYER }));
    const top = rows.slice(0, 5);
    const mine = rows.find((r) => r.me)!;
    if (!top.includes(mine)) top[4] = mine;
    this.hud.setScores(w.scoreLimit, top);
  }

  /** How the match has gone for you, for the screen at the end of it. */
  private matchStats(): MatchStats {
    const w = this.world;
    const pct = (hits: number, shots: number): string => (shots > 0 ? `${Math.round((Math.min(hits, shots) / shots) * 100)}%` : '–');
    let shots = 0;
    let hits = 0;
    let damage = 0;
    let kills = 0;
    const rows: string[][] = [];
    w.stats.forEach((st, i) => {
      shots += st.shots;
      hits += st.hits;
      damage += st.damage;
      kills += st.kills;
      rows.push([w.weapons[i].name, String(st.shots), String(st.hits), pct(st.hits, st.shots), String(Math.round(st.damage)), String(st.kills)]);
    });
    return {
      tiles: [
        ['Kills', String(kills)],
        ['Damage', String(Math.round(damage))],
        ['Accuracy', pct(hits, shots)],
        ['Deaths', String(w.deaths)],
        ['Top speed', `${Math.round(w.topSpeed * 3.6)} km/h`],
      ],
      columns: ['', 'Shots', 'Hits', 'Accuracy', 'Damage', 'Kills'],
      rows,
    };
  }

  /** Online: call the people by their numbers, and everyone else by a bot's name. */
  /** What you are called online. */
  private myName(): string {
    return this.settings.name || playerLabel(this.net?.num ?? 1);
  }

  private namePeople(): void {
    people.clear();
    if (!this.net) return;
    for (const [id, num] of this.net.others) people.set(id, this.net.names.get(id) ?? playerLabel(num));
  }

  /** Stop playing online (or stop waiting to), and say why if there is a reason. */
  private leaveOnline(note: string): void {
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
    const was = this.online;
    this.net = null;
    this.online = 'off';
    this.hud.pingMs = -1;
    people.clear();
    this.menu.setOnline('idle');
    // What is on screen is a match that is no more: the next Play starts a fresh one here.
    if (was === 'playing') this.wantNewMatch = true;
    this.backToMenu();
    if (this.state === 'menu') this.menu.show(false);
    this.menu.setNote(note);
    // (Back to choosing: the list as it is now, not as it was when you went.)
    void this.refreshGames();
  }

  /** Put the menu up, giving the mouse back if it is held. */
  private backToMenu(): void {
    if (this.state !== 'playing') return;
    if (this.input.pointerLocked) this.input.releaseLock();
    else this.pause();
  }

  private pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'menu';
    this.input.active = false;
    this.input.releaseAll();
    this.sfx.setAmbience(0, false, false);
    const w = this.world;
    // (Unless what was being played has just been left: then it is back to choosing.)
    if (this.online === 'off' && this.wantNewMatch) this.menu.show(false);
    else this.menu.show(true, w.mode, w.over || (w.royale && !w.player.alive));
    document.body.classList.remove('free-look');
  }

  // --- simulation events -> presentation ------------------------------------------------

  /**
   * Where one of your own shots appears to come from, for an eye at (x, y, z)
   * with the given view: low and to one side (the blast from the left, the
   * repeater from the right), from where it eases onto the line it is really
   * travelling. Result in `muzzle`.
   */
  private muzzleFrom(x: number, y: number, z: number, yaw: number, pitch: number, side: number): void {
    angleVectors(yaw, pitch, fwd, rightV, upV);
    const across = 0.42 * side;
    const down = -0.34;
    const depth = 0.8;
    muzzle.set(
      x + rightV.x * across + upV.x * down + fwd.x * depth,
      y + rightV.y * across + upV.y * down + fwd.y * depth,
      z + rightV.z * across + upV.z * down + fwd.z * depth,
    );
  }

  /**
   * Give everyone in the match a colour and a shape of their own: the bots,
   * which wear theirs, and you, whose shots are yours. Colours are spread
   * evenly round the wheel so that no two are close; who gets which, and
   * which polygon, is chance. Returns the bots' looks by target id.
   */
  private assignLooks(): Map<number, { color: number; shape: number }> {
    const world = this.world;
    const bots = world.targets.filter((t) => t.body);
    // Who gets a look of their own: every player, or in team mode every team (and no two teams the same shape).
    const groups: number[][] = world.teams.length ? world.teams.map((team) => team.members) : [[PLAYER], ...bots.map((t) => [t.id])];
    // Everyone else's colours, spread round the wheel. (Yours is not among them: see below.)
    const n = groups.length - 1;
    const turn = Math.random();
    const shuffled = (count: number): number[] => {
      const order = Array.from({ length: count }, (_, i) => i);
      for (let i = count - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      return order;
    };
    const order = shuffled(Math.max(1, n));
    const shapes = shuffled(SHAPES.length);
    const tone = new THREE.Color();
    const looks = new Map<number, { color: number; shape: number }>();
    this.colors.clear();
    this.shapes.clear();
    groups.forEach((members, i) => {
      if (i === 0) {
        // You, and anyone on your side, are always orange circles: nobody else is orange, and nobody else is round.
        for (const id of members) {
          this.colors.set(id, OURS_RGB);
          if (id !== PLAYER) looks.set(id, { color: OURS, shape: -1 });
        }
        return;
      }
      // (Display values: everything that glows here is written straight to the screen.)
      // (From green round to magenta: reds and yellows are left out with orange, being too like it. Neighbours on the
      // wheel take turns being deep and pale, so that close hues still tell apart.)
      const hue = 95 + ((turn + order[i - 1] / Math.max(1, n)) % 1) * 225;
      tone.setHSL(hue / 360, 0.95, order[i - 1] % 2 ? 0.7 : 0.5, THREE.SRGBColorSpace);
      const hex = tone.getHex(THREE.SRGBColorSpace);
      this.hues.set(i, hue);
      const rgb: [number, number, number] = [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
      const shape = world.teams.length ? shapes[(i - 1) % shapes.length] : Math.floor(Math.random() * SHAPES.length);
      for (const id of members) {
        this.colors.set(id, rgb);
        this.shapes.set(id, shape);
        if (id !== PLAYER) looks.set(id, { color: hex, shape });
      }
    });
    return looks;
  }

  /** What a team is called: by its shape, which no other team has. The player's own is "your team". */
  private teamName(id: number): string {
    if (id === 0) return 'your team';
    const shape = this.shapes.get(this.world.teams[id]?.members[0] ?? -99);
    if (shape === undefined) return 'another team';
    // With many teams the shapes come round again, so the colour is part of the name.
    const hue = this.hues.get(id) ?? 0;
    const colour = HUE_NAMES.find(([upTo]) => hue < upTo)?.[1] ?? 'red';
    return `the ${colour} ${SHAPES[shape]}s`;
  }

  /** The colour of whoever fired a shot: PLAYER, or a target's id. */
  private colorOf(owner: number): readonly [number, number, number] {
    return this.colors.get(owner) ?? WHITE;
  }

  private drainEvents(): void {
    const events = this.world.events;
    for (let i = 0; i < events.length; i++) {
      // Effects and sound lean on browser APIs that vary; a failure in one
      // must never leave events queued or stall the simulation.
      try {
        this.handle(events[i]);
      } catch (err) {
        if (!this.reportedEventError) {
          this.reportedEventError = true;
          console.error('[arena] failed to present event', events[i].type, err);
        }
      }
    }
    events.length = 0;
  }

  private handle(e: GameEvent): void {
    const { world, sfx, effects, hud } = this;
    switch (e.type) {
      case 'land':
        sfx.land(e.speed);
        break;
      case 'fire': {
        if (e.owner !== PLAYER) {
          // Someone else's shot: it starts where the simulation says, in their colour.
          const c = this.colorOf(e.owner);
          sfx.fire(e.weapon, e.pos);
          this.projectiles.spawn(world, e.projId, e.weapon, null, c);
          effects.addLight(e.pos.x, e.pos.y, e.pos.z, c[0] * 1.3, c[1] * 1.3, c[2] * 1.3, e.weapon === W_ORB ? 4 : 7, 0.1);
          break;
        }
        if (e.weapon === W_ROCKET) this.input.consumeAttack();
        sfx.fire(e.weapon);
        this.muzzleFrom(
          e.pos.x - e.dir.x * MUZZLE_FORWARD,
          e.pos.y - e.dir.y * MUZZLE_FORWARD,
          e.pos.z - e.dir.z * MUZZLE_FORWARD,
          this.cmd.yaw,
          this.cmd.pitch,
          e.weapon === W_ROCKET ? -1 : 1,
        );
        const c = this.colorOf(PLAYER);
        this.projectiles.spawn(world, e.projId, e.weapon, muzzle, c);
        effects.addLight(muzzle.x, muzzle.y, muzzle.z, c[0] * 0.8, c[1] * 0.8, c[2] * 0.8, e.weapon === W_ORB ? 3 : 4.5, e.weapon === W_ORB ? 0.06 : 0.1);
        break;
      }
      case 'impact': {
        this.projectiles.end(e.projId);
        const def = world.weapons[e.weapon];
        const hostile = this.colorOf(e.owner);
        if (e.weapon === W_ROCKET) {
          effects.blast(e.pos, e.normal, !e.direct, def.splashRadius, hostile);
        } else {
          effects.pulseImpact(e.pos, e.normal, !e.direct, def.splashRadius, hostile);
        }
        sfx.impact(e.weapon, e.pos);
        break;
      }
      case 'projectileExpired':
        this.projectiles.end(e.projId);
        break;
      case 'hit': {
        const t = world.targets[e.targetId];
        this.targets.onHit(e.targetId);
        // Marks, numbers and the sound of a hit are for your own shots; bots fighting each other get none.
        if (e.attacker === PLAYER) {
          hud.hit(e.killed);
          hud.damage(e.targetId, t.pos, e.damage, e.weapon, e.killed);
          sfx.hit(e.damage);
          if (e.killed) sfx.kill();
        }
        if (e.killed) {
          sfx.targetPop(t.pos);
          // A player goes out like a star; a practice target just pops.
          if (t.body) effects.starBurst(t.pos, this.targets.colorOf(e.targetId), t.radius);
          else effects.targetBurst(t.pos, this.targets.colorOf(e.targetId), t.radius);
        }
        break;
      }
      case 'targetSpawn': {
        const t = world.targets[e.targetId];
        effects.targetSpawn(t.pos, this.targets.colorOf(e.targetId), t.radius);
        break;
      }
      case 'playerDamage':
        hud.hurt(e.damage);
        sfx.pain();
        break;
      case 'playerDeath': {
        if (this.state === 'playing') sfx.down();
        if (e.eliminated) {
          // The banner says it; unless, in teams, your side is still in it, when there is no banner yet.
          if (world.teams.length && !world.teams[0].out) hud.toast('You are out  ·  your team fights on', 6);
          break;
        }
        const how = e.fell ? 'OVER THE EDGE' : e.attacker === PLAYER ? 'YOUR OWN BLAST' : 'SHOT DOWN';
        let sub = e.fell || e.attacker < 0 ? '' : `by ${world.royale || people.has(e.attacker) ? botName(e.attacker) : 'a bot'}`;
        if (world.royale) {
          const left = world.player.lives;
          sub += `${sub ? '  ·  ' : ''}${left === 0 ? 'no spare lives left' : left === 1 ? '1 spare life left' : `${left} spare lives left`}`;
        }
        hud.setDeath(how, sub);
        break;
      }
      case 'burst':
        if (this.state === 'playing') sfx.rush();
        break;
      case 'teamDown': {
        const tail = e.eliminated ? '  ·  out' : '';
        const who = this.teamName(e.team);
        const text = e.by < 0 ? `${who} ${e.fell ? 'went over the edge' : 'went down'}${tail}` : `${this.teamName(e.by)} ▸ ${who}${tail}`;
        hud.feedLine(text.charAt(0).toUpperCase() + text.slice(1), e.by === 0 ? 'you' : e.team === 0 ? 'me' : e.eliminated ? 'out' : '');
        if (e.by === 0 && this.state === 'playing') {
          const lives = world.player.lives;
          if (e.eliminated) {
            sfx.squad();
            const left = world.teams.filter((t) => !t.out).length;
            hud.announce('SQUAD ELIMINATED', `${who.charAt(0).toUpperCase() + who.slice(1)}  ·  a bonus life  ·  ${left} ${left === 1 ? 'team' : 'teams'} left`);
          } else {
            sfx.life();
            hud.toast(`Knocked out ${who}  ·  a bonus life  ·  ${lives} spare ${lives === 1 ? 'life' : 'lives'}`, 4);
          }
        }
        break;
      }
      case 'drop': {
        if (this.state !== 'playing') break;
        const parts: string[] = [];
        if (e.health > 0) parts.push(e.health === 1 ? '1 health' : `${e.health} health`);
        if (e.damage > 0) parts.push(e.damage === 1 ? '1 double damage' : `${e.damage} double damage`);
        hud.toast(`Incoming from the sky  ·  ${parts.join(', ')}  ·  look for the lights`, 6);
        sfx.life();
        break;
      }
      case 'pickup': {
        const gold = e.kind === 'damage';
        effects.addLight(e.pos.x, e.pos.y, e.pos.z, gold ? 1.6 : 0.5, gold ? 1.2 : 1.6, gold ? 0.3 : 0.6, 16, 0.4);
        if (e.who === PLAYER) {
          if (this.state === 'playing') sfx.life();
          hud.toast(gold ? 'Double damage for 15 seconds' : '+100 health, and room for it', 3.5);
        } else if (world.royale) {
          hud.feedLine(`${botName(e.who)} took ${gold ? 'double damage' : 'health'}`);
        }
        break;
      }
      case 'kill': {
        const victim = e.victim === PLAYER ? 'You' : botName(e.victim);
        const tail = e.eliminated ? '  ·  out' : '';
        if (e.killer === PLAYER && e.victim !== PLAYER) {
          hud.feedLine(`You ▸ ${victim}${e.fell ? ' (over the edge)' : ''}${tail}`, 'you');
          if (this.state === 'playing') {
            sfx.life();
            const lives = world.player.lives;
            hud.toast(world.royale ? `${e.eliminated ? 'Knocked out' : 'Shot down'} ${victim}  ·  ${lives} spare ${lives === 1 ? 'life' : 'lives'} banked` : `Shot down ${victim}`, 3);
          }
        } else if (e.killer === NOBODY || e.killer === e.victim) {
          hud.feedLine(`${victim} ${e.fell ? 'went over the edge' : 'blew up'}${tail}`, e.victim === PLAYER ? 'me' : e.eliminated ? 'out' : '');
        } else {
          hud.feedLine(`${botName(e.killer)} ▸ ${victim}${e.fell ? ' (over the edge)' : ''}${tail}`, e.victim === PLAYER ? 'me' : e.eliminated ? 'out' : '');
        }
        break;
      }
      case 'zone':
        if (this.state !== 'playing') break;
        sfx.collapse();
        if (world.player.alive) hud.toast('The ground is falling away  ·  it will not stop', 4);
        break;
      case 'lifeCap':
        if (this.state === 'playing' && world.player.alive) {
          hud.toast(e.cap === 1 ? 'From here on, nobody holds more than 1 spare life' : `From here on, nobody holds more than ${e.cap} spare lives`, 4);
        }
        break;
      case 'royaleOver': {
        let kills = 0;
        for (const st of world.stats) kills += st.kills;
        const tally = `${kills} ${kills === 1 ? 'kill' : 'kills'}`;
        const stats = this.matchStats();
        if (!world.royale) {
          // A deathmatch: somebody has got to the score.
          hud.showBanner(e.won ? 'VICTORY' : 'MATCH OVER', `${e.won ? `First to ${world.scoreLimit}` : `${ordinal(e.place)} of ${e.of}  ·  ${world.scores.get(PLAYER) ?? 0} of ${world.scoreLimit}`}`, e.won, stats);
          if (e.won && this.state === 'playing') sfx.victory();
        } else if (e.won) {
          hud.showBanner('VICTORY', `Last one standing of ${e.of}  ·  ${tally}`, true, stats);
          if (this.state === 'playing') sfx.victory();
        } else {
          hud.showBanner('KNOCKED OUT', `${ordinal(e.place)} of ${e.of}  ·  ${tally}`, false, stats);
          hud.setSpectating(true);
        }
        break;
      }
      case 'respawn':
        this.input.setView(e.yaw, 0);
        this.spawnYaw = e.yaw;
        if (this.state === 'playing') sfx.respawn();
        break;
    }
  }

  // --- frame loop -------------------------------------------------------------------------

  private readonly frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (!(dt > 0)) dt = 0;
    /** The true time since the last frame: what the frame rate is measured from. */
    const elapsed = dt;
    if (dt > 0.1) dt = 0.1; // tab was in the background, or a long hitch
    if (this.manualStepping) return;
    if (this.state === 'menu' && !this.attract && !this.net?.world) {
      // Paused: nothing is moving, so redraw only a few times a second
      // (enough to follow setting changes and resizes) and spare the GPU.
      this.idleTime += dt;
      this.rateTime = 0;
      this.rateFrames = 0;
      if (this.idleTime < 0.12) return;
      this.idleTime = 0;
      this.step(dt);
      return;
    }
    const before = performance.now();
    this.step(dt);
    // What a frame costs in script, smoothed, for the FPS readout.
    this.hud.frameMs += (performance.now() - before - this.hud.frameMs) * 0.05;
    this.measureRate(elapsed);
  };

  /**
   * Keep count of the frame rate actually achieved, half a second at a time,
   * and let the resolution follow it if that is switched on.
   */
  private measureRate(dt: number): void {
    if (dt > 0.5 || dt <= 0) {
      // The tab was away, or something stalled: not a measurement of anything.
      // (A machine that is merely slow still counts: it needs this most.)
      this.rateTime = 0;
      this.rateFrames = 0;
      return;
    }
    this.rateTime += dt;
    this.rateFrames++;
    if (this.rateTime < 0.5) return;
    const fps = this.rateFrames / this.rateTime;
    this.rateTime = 0;
    this.rateFrames = 0;
    if (this.settings.autoScale && this.auto.update(fps)) {
      // Changing the canvas size wipes it, so draw this frame again at the new size.
      if (this.gfx.resize(this.renderScale())) this.redraw();
    }
  }

  /** Advance by `dt` seconds of real time and draw. */
  step(dt: number): void {
    const { world, input } = this;
    // Online, the match carries on whatever this machine is doing: there is always something to draw.
    const net = this.net?.world === world ? this.net : null;
    const running = net !== null || this.state === 'playing' || (this.state === 'menu' && this.attract);

    if (net) {
      net.frame(dt);
      this.drainEvents();
      this.acc += dt;
      let ticks = 0;
      while (this.acc >= TICK_DT && ticks < MAX_TICKS_PER_FRAME) {
        if (this.state === 'playing') {
          input.buildCmd(this.cmd, TICK_DT);
        } else {
          // Behind the menu: let go of everything, and keep looking where you were.
          Object.assign(this.cmd, emptyCmd(), { ski: true, yaw: input.yaw, pitch: input.pitch });
        }
        net.tick(this.cmd);
        this.drainEvents();
        this.acc -= TICK_DT;
        ticks++;
      }
      if (ticks === MAX_TICKS_PER_FRAME) this.acc = 0;
      net.flush();
      this.hud.pingMs = net.rtt * 1000;
    } else if (running) {
      this.acc += dt;
      let ticks = 0;
      while (this.acc >= TICK_DT && ticks < MAX_TICKS_PER_FRAME) {
        if (this.state === 'playing') {
          input.buildCmd(this.cmd, TICK_DT);
        } else {
          // Behind the start menu: stand still and look slowly around.
          input.yaw += TICK_DT * 0.045;
          this.cmd.forward = 0;
          this.cmd.right = 0;
          this.cmd.ski = false;
          this.cmd.boost = false;
          this.cmd.attack = false;
          this.cmd.burst = false;
          this.cmd.yaw = input.yaw;
          this.cmd.pitch = input.pitch;
        }
        world.step(this.cmd);
        this.drainEvents();
        this.acc -= TICK_DT;
        ticks++;
      }
      if (ticks === MAX_TICKS_PER_FRAME) this.acc = 0; // can't keep up: drop the backlog
    }

    const fxDt = running ? dt : 0;
    const alpha = Math.min(1, this.acc / TICK_DT);
    this.updateView(fxDt, alpha);

    const cam = this.gfx.camera;

    this.presentGlide(fxDt, running);

    this.targets.update(world, alpha, fxDt, cam);
    // What has fallen from the sky: an orb of its colour under a tall streak of light, to be seen from afar.
    const glows = this.effects.additive;
    for (const pk of world.pickups) {
      if (!pk.active) continue;
      const x = pk.pos.x;
      const y = pk.prev.y + (pk.pos.y - pk.prev.y) * alpha;
      const z = pk.pos.z;
      const gold = pk.kind === 'damage';
      const r = gold ? 1.0 : 0.3;
      const g = gold ? 0.8 : 1.0;
      const b = gold ? 0.2 : 0.45;
      const dist = Math.hypot(x - cam.position.x, y - cam.position.y, z - cam.position.z);
      const pulse = 1 + Math.sin(world.time * 5 + pk.id) * 0.12;
      glows.sprite(x, y, z, Math.max(9, dist * 0.03) * pulse, r, g, b, 0.55);
      glows.disc(x, y, z, Math.max(2.4, dist * 0.008), r, g, b, 1);
      glows.ring(x, y, z, Math.max(5, dist * 0.016) * pulse, r, g, b, 0.9);
      // A pillar of light standing over it, to be found by from anywhere in the arena.
      const wide = Math.max(5, dist * 0.014);
      for (let k = 1; k <= 26; k++) glows.sprite(x, y + k * 15, z, wide, r, g, b, 0.6 * (1 - k / 27));
      this.effects.frameLight(x, y, z, r * 0.8, g * 0.8, b * 0.8, 14);
    }
    this.projectiles.update(alpha, fxDt, cam.position);
    this.effects.update(fxDt, cam.position);
    if (this.state === 'playing') {
      this.hud.update(dt, world, cam, this.gfx.width, this.gfx.height);
      if (!world.royale) this.showScores();
    }

    cam.getWorldDirection(camFwd);
    this.sfx.setListener(cam.position, camFwd);
    this.gfx.render();
  }

  /** Sights and sounds of skiing and boosting: spray, exhaust, light pools, wind. */
  private presentGlide(dt: number, running: boolean): void {
    const { world, effects } = this;
    const p = world.player;
    const terrain = world.terrain;
    const cam = this.gfx.camera;
    const playing = this.state === 'playing';
    const speed = Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z);

    // You are an orb of light too: it pools on the sand under you and fades as you climb.
    const ground = terrain.height(cam.position.x, cam.position.z);
    const altitude = Math.max(0, cam.position.y - GLIDE_HOVER - ground);
    const pool = Math.max(0, 1 - altitude / 16);
    if (pool > 0) {
      effects.frameLight(cam.position.x, ground + GLIDE_HOVER * 0.9, cam.position.z, 0.22 * pool, 0.2 * pool, 0.16 * pool, 8.5 + altitude * 0.6);
    }

    if (running && dt > 0) {
      // Spray thrown up by skis, in proportion to distance covered.
      if (p.skiing && speed > 6) {
        this.sprayDebt += speed * dt * 0.55;
        while (this.sprayDebt >= 1) {
          this.sprayDebt -= 1;
          effects.skiSpray(cam.position.x, ground, cam.position.z, p.velocity.x, p.velocity.y, p.velocity.z, SPRAY[0], SPRAY[1], SPRAY[2]);
        }
      }
      if (p.boosting) {
        effects.boostExhaust(cam.position.x, cam.position.y - GLIDE_RADIUS, cam.position.z, p.velocity.x, p.velocity.y, p.velocity.z, EXHAUST[0], EXHAUST[1], EXHAUST[2]);
      }
      // The bots leave the same traces, which is how you read what they are doing from afar.
      for (let i = 0; i < world.targets.length; i++) {
        const t = world.targets[i];
        const b = t.body;
        if (!b || !t.alive) continue;
        const d = Math.hypot(t.pos.x - cam.position.x, t.pos.z - cam.position.z);
        if (d > 450) continue;
        const c = this.targets.colorOf(t.id);
        const v = b.velocity;
        if (b.skiing && Math.random() < dt * 40) effects.skiSpray(b.origin.x, b.origin.y, b.origin.z, v.x, v.y, v.z, c.r, c.g, c.b);
        if (b.boosting && Math.random() < dt * 50) effects.boostExhaust(t.pos.x, t.pos.y - t.radius * 0.8, t.pos.z, v.x, v.y, v.z, c.r, c.g, c.b);
      }
    }

    this.dust.update(dt, cam.position, p.velocity);
    this.sfx.setAmbience(playing ? speed : 0, playing && p.skiing, playing && p.boosting);

    if (playing && p.outOfBounds && !this.warnedBounds) this.hud.toast('Edge of the arena — turning you back', 2.5);
    this.warnedBounds = p.outOfBounds;
  }

  private updateView(dt: number, alpha: number): void {
    const { world, input, gfx } = this;
    const p = world.player;
    const prev = world.prevOrigin;

    const cam = gfx.camera;
    // The eye is the orb, floating a fixed height over the contact point.
    cam.position.set(
      prev.x + (p.origin.x - prev.x) * alpha,
      prev.y + (p.origin.y - prev.y) * alpha + GLIDE_HOVER,
      prev.z + (p.origin.z - prev.z) * alpha,
    );
    // (Online: whatever is left of a correction to where you are, being eased away.)
    const net = this.net;
    if (net && net.world === world) cam.position.set(cam.position.x + net.offset.x, cam.position.y + net.offset.y, cam.position.z + net.offset.z);
    this.groundUniforms.camPos.value.copy(cam.position);
    // What is left of the ground, in a battle royale.
    const fallen = this.groundUniforms.collapse.value;
    if (world.royale) {
      fallen.x = world.zone.radius;
    } else {
      fallen.x = NO_COLLAPSE;
    }
    this.veil.visible = fallen.x < NO_COLLAPSE && fallen.x > 0;
    this.groundUniforms.time.value += dt;
    // The ground mesh is centred on the eye, in whole steps so its vertices never slide over the heights.
    const snap = this.ground.snap;
    this.groundUniforms.clipCentre.value.set(Math.round(cam.position.x / snap) * snap, Math.round(cam.position.z / snap) * snap);
    // View angles come straight from the mouse: no interpolation, no added
    // latency, and nothing else ever turns, tilts or shakes the view. It
    // used to lean into turns and rock when hit, and in a close fight, with
    // the mouse going everywhere, that read as the view not being steady.
    cam.rotation.set(input.pitch, input.yaw, 0);

    // The field of view follows the setting.
    this.fovV = quakeFovToVertical(this.settings.fov);
    gfx.setVerticalFov(this.fovV);
    // Only the part of the ground the view can take in is drawn.
    this.ground.aim(input.yaw, input.pitch, this.fovV * DEG, cam.aspect);

    cam.updateMatrixWorld();
  }
}
