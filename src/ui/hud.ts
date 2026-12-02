// Heads-up display, built from DOM elements layered over the canvas.

import * as THREE from 'three';
import { BURST_COOLDOWN, ENERGY_MAX, TEAM_MAX_LIVES } from '../sim/constants';
import { NOBODY, type WeaponId } from '../sim/types';
import type { Vec3 } from '../sim/vec';
import { WEAPONS } from '../sim/weapons';
import type { World } from '../sim/world';
import type { Settings } from './settings';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}


function cssColor(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

interface DamageNumber {
  node: HTMLDivElement;
  key: number;
  total: number;
  life: number;
  rise: number;
  /** Extra size right after a hit, shrinking back to nothing over POP_TIME. */
  pop: number;
  popAge: number;
  world: THREE.Vector3;
}

const DAMAGE_LIFE = 0.9;
const POP_TIME = 0.16;
/** How long a line stays in the list of who got whom. */
const FEED_LIFE_MS = 7000;
const tmp = new THREE.Vector3();
const look = new THREE.Vector3();
/** How far off someone's name can be read, metres; and how near the middle of the screen they must be (as a slope, with a few metres' grace up close). */
const NAME_RANGE = 220;
const NAME_CONE = 0.09;
const NAME_NEAR = 3;

/** A heart, for a life in hand; chevrons, for the booster; a bolt, for the burst. */
const ICON_HEART = '<svg viewBox="0 0 24 24"><path d="M12 20.5l-1.3-1.2C5.6 14.7 3 12.3 3 9.2 3 6.8 4.9 5 7.2 5c1.4 0 2.7.6 3.6 1.7L12 8l1.2-1.3C14.1 5.6 15.4 5 16.8 5 19.1 5 21 6.8 21 9.2c0 3.1-2.6 5.5-7.7 10.1L12 20.5z" fill="currentColor"/></svg>';
const ICON_PULSE = '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2.2" fill="currentColor"/><circle cx="12" cy="12" r="2.8" fill="currentColor"/><circle cx="19.5" cy="12" r="3.4" fill="currentColor"/></svg>';
const ICON_BURST = '<svg viewBox="0 0 24 24"><path d="M13.5 2L5 13.5h5.5L9.5 22 19 10h-6l.5-8z" fill="currentColor"/></svg>';

/** How a match went, for the screen at the end of it: the headline numbers, and a table by weapon. */
export interface MatchStats {
  tiles: [label: string, value: string][];
  columns: string[];
  rows: string[][];
}

export class Hud {
  readonly root: HTMLDivElement;
  private readonly settings: Settings;
  private readonly crosshair: HTMLDivElement;
  private readonly hitmarker: HTMLDivElement;
  private readonly death: HTMLDivElement;
  private readonly deathTitle: HTMLDivElement;
  private readonly deathSub: HTMLDivElement;
  private readonly deathCount: HTMLDivElement;
  private readonly buff: HTMLDivElement;
  private lastBuff = -1;
  private lastCount = -1;
  private readonly healthValue: HTMLSpanElement;
  // The two tiles: the number in the middle of each, and the tile itself, to sweep and light up.
  private readonly burstStatus: HTMLSpanElement;
  private readonly heatStatus: HTMLSpanElement;
  private readonly energyBox: HTMLDivElement;
  private readonly burstBox: HTMLDivElement;
  private readonly heatBox: HTMLDivElement;
  private lastHeat = -1;
  /** Teams: your two team mates' health, top left, each a slim bar under their name. No figures. */
  private readonly mateNames: HTMLSpanElement[] = [];
  private readonly mates: HTMLDivElement;
  private readonly mateFills: HTMLDivElement[] = [];
  private readonly lastMates = [-1, -1];
  private readonly energyFill: HTMLDivElement;
  private readonly healthBar: HTMLDivElement;
  private readonly healthFill: HTMLDivElement;
  private lastBurst = -1;
  private lastEnergy = -1;
  private readonly fps: HTMLDivElement;
  private readonly vignette: HTMLDivElement;
  private readonly toastNode: HTMLDivElement;
  private readonly announceNode: HTMLDivElement;
  private readonly damageLayer: HTMLDivElement;
  private readonly numbers: DamageNumber[] = [];
  /** What each thing fallen from the sky is, written over it. */
  private readonly tags: HTMLDivElement[] = [];
  /** Teams: a pin over each team mate, wherever they are, with their name. */
  private readonly pins: HTMLDivElement[] = [];
  // Battle royale: who is left, lives in hand, what the edge is doing; who got whom; how it ended.
  private readonly royale: HTMLDivElement;
  private readonly scores: HTMLDivElement;
  private scoresKey = '';
  private readonly aliveValue: HTMLSpanElement;
  private readonly aliveLabel: HTMLSpanElement;
  private readonly lifePips: HTMLElement[] = [];
  private readonly lives: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly feed: HTMLDivElement;
  private readonly banner: HTMLDivElement;
  private readonly bannerTitle: HTMLDivElement;
  private readonly bannerSub: HTMLDivElement;
  private readonly bannerStats: HTMLDivElement;
  private lastAlive = -1;
  private lastLives = -1;
  private lastCap = -1;

  private lastHealth = -1;
  private lastMax = -1;
  private toastTimer = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  /** The longest gap between two frames since the readout last changed: a hitch shows here and nowhere else. */
  private fpsWorst = 0;
  /** Script time per frame (smoothed) and the fraction of full resolution in use, for the FPS readout. */
  frameMs = 0;
  /** Online: milliseconds for word to reach the server and come back, or -1 when not online. */
  pingMs = -1;
  renderScale = 1;

  constructor(parent: HTMLElement, settings: Settings) {
    this.settings = settings;
    this.root = el('div', 'hud');

    this.crosshair = el('div', 'crosshair');
    this.hitmarker = el('div', 'hitmarker');
    for (let i = 0; i < 4; i++) this.hitmarker.append(el('i'));
    // Shot down: what happened, and how long until you are back.
    this.death = el('div', 'death hidden');
    this.deathTitle = el('div', 'death-title');
    this.deathSub = el('div', 'death-sub');
    this.deathCount = el('div', 'death-count');
    this.death.append(this.deathTitle, this.deathSub, this.deathCount);
    // Above the bars: what you are carrying.
    this.buff = el('div', 'buff hidden');

    // Bottom left: your health as a figure, and above it (in a battle royale) the spare lives, a heart in a ring for each.
    const self = el('div', 'self');
    this.lives = el('div', 'lives hidden');
    for (let i = 0; i < TEAM_MAX_LIVES; i++) {
      const pip = el('i');
      pip.innerHTML = ICON_HEART;
      this.lives.append(pip);
      this.lifePips.push(pip);
    }
    const health = el('div', 'self-health');
    this.healthValue = el('span', 'self-value');
    health.append(this.healthValue, el('span', 'self-label', 'HEALTH'));
    self.append(this.lives, health);

    // Top left: how many are left in it, and under that your team mates.
    this.status = el('div', 'status');
    this.royale = el('div', 'count hidden');
    this.aliveLabel = el('span', 'count-label', 'ALIVE');
    this.aliveValue = el('span', 'count-value', '0');
    this.royale.append(this.aliveLabel, this.aliveValue);
    this.mates = el('div', 'mates hidden');
    for (let i = 0; i < 2; i++) {
      const mate = el('div', 'mate');
      const name = el('span', 'mate-name');
      const bar = el('div', 'bar');
      const fill = el('div', 'bar-fill health-fill');
      bar.append(fill);
      mate.append(name, bar);
      this.mates.append(mate);
      this.mateFills.push(fill);
      this.mateNames.push(name);
    }
    // (In a deathmatch: who is winning, and how far there is to go.)
    this.scores = el('div', 'scores hidden');
    this.status.append(this.royale, this.mates, this.scores);

    // Down the left side: the booster's tank. Along the bottom, in the middle: your health, and above it a tile each for the burst and the repeater.
    this.energyBox = el('div', 'boost');
    this.energyFill = el('div', 'boost-fill');
    this.energyBox.append(this.energyFill);
    this.healthBar = el('div', 'hp');
    this.healthFill = el('div', 'hp-fill');
    this.healthBar.append(this.healthFill);
    const gauges = el('div', 'tiles');
    const tile = (icon: string, key: string): [HTMLSpanElement, HTMLDivElement] => {
      const slot = el('div', 'tile-slot');
      const box = el('div', 'tile');
      const sign = el('span', 'tile-icon');
      sign.innerHTML = icon;
      const status = el('span', 'tile-num');
      box.append(sign, el('div', 'tile-sweep'), status);
      slot.append(box, el('span', 'tile-key', key));
      gauges.append(slot);
      return [status, box];
    };
    [this.burstStatus, this.burstBox] = tile(ICON_BURST, 'SHIFT');
    [this.heatStatus, this.heatBox] = tile(ICON_PULSE, 'RMB');

    this.fps = el('div', 'fps');
    this.vignette = el('div', 'vignette');
    this.toastNode = el('div', 'toast');
    this.announceNode = el('div', 'announce');
    this.damageLayer = el('div', 'damage-layer');

    // Top right: who got whom.
    this.feed = el('div', 'feed');

    this.banner = el('div', 'banner hidden');
    this.bannerTitle = el('div', 'banner-title');
    this.bannerSub = el('div', 'banner-sub');
    this.bannerStats = el('div', 'banner-stats');
    this.banner.append(this.bannerTitle, this.bannerSub, this.bannerStats, el('div', 'banner-hint', 'Enter — new match   ·   Esc — menu'));

    this.root.append(
      this.vignette,
      this.damageLayer,
      this.crosshair,
      this.hitmarker,
      this.buff,
      this.death,
      self,
      this.status,
      this.energyBox,
      this.healthBar,
      gauges,
      this.fps,
      this.feed,
      this.toastNode,
      this.announceNode,
      this.banner,
    );
    parent.append(this.root);
    this.applySettings();
  }

  setVisible(v: boolean): void {
    this.root.classList.toggle('hidden', !v);
  }

  /** Rebuild the crosshair from the current settings. */
  applySettings(): void {
    const s = this.settings;
    const c = this.crosshair;
    c.replaceChildren();
    c.style.setProperty('--ccolor', s.crosshairColor);
    c.style.setProperty('--cscale', String(s.crosshairSize));
    c.dataset.style = s.crosshairStyle;
    if (s.crosshairStyle === 'cross') {
      for (const dir of ['n', 'e', 's', 'w']) c.append(el('i', `tick ${dir}`));
      c.append(el('i', 'dot'));
    } else if (s.crosshairStyle === 'circle') {
      c.append(el('i', 'ring'), el('i', 'dot'));
    } else {
      c.append(el('i', 'dot big'));
    }
    this.fps.classList.toggle('hidden', !s.showFps);
  }

  /** Flash the hit marker. */
  hit(killed: boolean): void {
    this.hitmarker.classList.toggle('kill', killed);
    this.hitmarker.getAnimations().forEach((a) => a.cancel());
    this.hitmarker.animate(
      [
        { opacity: 1, transform: `translate(-50%, -50%) scale(${killed ? 1.5 : 1.15})` },
        { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.35 },
        { opacity: 0, transform: 'translate(-50%, -50%) scale(0.9)' },
      ],
      { duration: killed ? 420 : 240, easing: 'ease-out' },
    );
  }

  /**
   * Floating damage number. Hits on the same target in quick succession add
   * up into one number rather than spamming the screen.
   */
  damage(key: number, at: Vec3, amount: number, weapon: WeaponId, killed: boolean): void {
    let n = this.numbers.find((q) => q.key === key && q.life > 0.25);
    if (!n) {
      n = this.numbers.find((q) => q.life <= 0);
      if (!n) {
        if (this.numbers.length >= 24) return;
        n = { node: el('div', 'dmg'), key, total: 0, life: 0, rise: 0, pop: 0, popAge: 0, world: new THREE.Vector3() };
        this.damageLayer.append(n.node);
        this.numbers.push(n);
      }
      n.total = 0;
      n.rise = 0;
      n.key = key;
    }
    n.total += amount;
    n.life = DAMAGE_LIFE;
    n.world.set(at.x, at.y, at.z);
    n.node.textContent = String(n.total);
    n.node.style.color = killed ? '#ffe27a' : cssColor(WEAPONS[weapon].color);
    n.node.classList.toggle('kill', killed);
    // The pop is part of the number's own transform (see update), so it
    // swells about its centre rather than about the corner of the screen.
    n.pop = killed ? 0.7 : 0.35;
    n.popAge = 0;
  }

  /** Red flash when you are hurt. */
  hurt(amount: number): void {
    const strength = Math.min(0.75, 0.2 + amount / 60);
    this.vignette.getAnimations().forEach((a) => a.cancel());
    this.vignette.animate([{ opacity: strength }, { opacity: 0 }], { duration: 450, easing: 'ease-out' });
  }

  /** A new match has begun: show what its mode calls for, and forget the last one. */
  newMatch(world: World, mates: string[] = []): void {
    this.mateNames.forEach((n, i) => {
      n.textContent = mates[i] ?? '';
      n.parentElement!.classList.toggle('hidden', i >= mates.length);
    });
    this.pins.forEach((pin, i) => ((pin.firstChild as HTMLElement).textContent = mates[i] ?? ''));
    const royale = world.royale;
    this.royale.classList.toggle('hidden', !royale);
    this.lives.classList.toggle('hidden', !royale);
    this.aliveLabel.textContent = world.teams.length ? 'TEAMS' : 'ALIVE';
    this.scores.classList.toggle('hidden', royale);
    this.scoresKey = '';
    this.mates.classList.toggle('hidden', world.teams.length === 0);
    this.lastMates.fill(-1);
    this.feed.replaceChildren();
    this.banner.classList.add('hidden');
    this.root.classList.remove('spectating');
    for (const n of this.numbers) {
      n.life = 0;
      n.node.style.opacity = '0';
    }
    this.lastAlive = -1;
    this.lastLives = -1;
    this.lastCount = -2;
    this.lastBuff = -1;
    this.lastCap = -1;
  }

  /** Add a line to the list of who got whom. `tone` picks it out: 'you' did it, or it was done to 'me'. */
  feedLine(text: string, tone: '' | 'you' | 'me' | 'out' = ''): void {
    const line = el('div', `feed-line ${tone}`.trim(), text);
    this.feed.append(line);
    while (this.feed.children.length > 5) this.feed.firstElementChild!.remove();
    window.setTimeout(() => line.remove(), FEED_LIFE_MS);
  }

  /** How the match ended for the player, across the middle of the screen until the next one. */
  showBanner(title: string, sub: string, won: boolean, stats?: MatchStats): void {
    this.bannerStats.replaceChildren();
    if (stats) {
      // The headline numbers, and then the same by weapon.
      const tiles = el('div', 'stat-tiles');
      for (const [label, value] of stats.tiles) {
        const tile = el('div', 'stat-tile');
        tile.append(el('b', '', value), el('span', '', label));
        tiles.append(tile);
      }
      const table = el('table', 'stat-table');
      const head = el('tr');
      for (const h of stats.columns) head.append(el('th', '', h));
      table.append(head);
      for (const cells of stats.rows) {
        const tr = el('tr');
        for (const c of cells) tr.append(el('td', '', c));
        table.append(tr);
      }
      this.bannerStats.append(tiles, table);
    }
    // (Whatever was being said a moment ago, this is the last word.)
    this.toastTimer = 0;
    this.toastNode.classList.remove('show');
    this.bannerTitle.textContent = title;
    this.bannerSub.textContent = sub;
    this.banner.classList.toggle('won', won);
    this.banner.classList.remove('hidden');
  }

  /**
   * Deathmatch: the leaders, best first (and you, if you are not among them), under how many kills
   * win it.
   */
  setScores(limit: number, rows: { place: number; name: string; score: number; me: boolean }[]): void {
    const key = `${limit}|${rows.map((r) => `${r.place}:${r.name}:${r.score}:${r.me ? 1 : 0}`).join('|')}`;
    if (key === this.scoresKey) return;
    this.scoresKey = key;
    const parts: HTMLElement[] = [el('div', 'count-label', `FIRST TO ${limit}`)];
    for (const r of rows) {
      const row = el('div', r.me ? 'score me' : 'score');
      row.append(el('span', 'score-place', String(r.place)), el('span', 'score-name', r.name), el('span', 'score-n', String(r.score)));
      parts.push(row);
    }
    this.scores.replaceChildren(...parts);
  }

  /** Say what brought the player down. The screen itself shows for as long as they are down. */
  setDeath(title: string, sub: string): void {
    this.deathTitle.textContent = title;
    this.deathSub.textContent = sub;
  }

  /** Out of the match and watching: no crosshair, no weapons. */
  setSpectating(v: boolean): void {
    this.root.classList.toggle('spectating', v);
  }

  /** Something worth stopping for: big letters across the middle of the upper screen, and a line under them. */
  announce(title: string, sub: string): void {
    this.announceNode.replaceChildren(el('div', 'announce-title', title), el('div', 'announce-sub', sub));
    this.announceNode.getAnimations().forEach((a) => a.cancel());
    this.announceNode.animate(
      [
        { opacity: 0, transform: 'translate(-50%, 0) scale(1.25)' },
        { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: 0.08 },
        { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: 0.8 },
        { opacity: 0, transform: 'translate(-50%, 0) scale(1)' },
      ],
      { duration: 3200, easing: 'ease-out' },
    );
  }

  toast(text: string, seconds = 1.2): void {
    this.toastNode.textContent = text;
    this.toastNode.classList.add('show');
    this.toastTimer = seconds;
  }

  /** What someone is called (PLAYER or a target id). */
  nameOf: (id: number) => string = () => '';
  private nameTag: HTMLElement | null = null;
  private named = NOBODY;

  /**
   * Whoever you are looking at, near enough to make out: their name over their head. (Team mates
   * have a pin already.) Only one at a time: the one nearest the middle of the screen.
   */
  private lookAt(world: World, camera: THREE.PerspectiveCamera, width: number, height: number): void {
    let tag = this.nameTag;
    if (!tag) {
      tag = el('div', 'pin foe');
      tag.append(el('span', 'pin-name'));
      this.damageLayer.append(tag);
      this.nameTag = tag;
    }
    const eye = camera.position;
    camera.getWorldDirection(look);
    const mates = world.teams[0]?.members;
    let best = NOBODY;
    let bestOff = Infinity;
    if (world.player.alive && !world.player.down) {
      for (const t of world.targets) {
        if (!t.body || !t.alive || t.out || mates?.includes(t.id)) continue;
        const dx = t.pos.x - eye.x;
        const dy = t.pos.y - eye.y;
        const dz = t.pos.z - eye.z;
        const along = dx * look.x + dy * look.y + dz * look.z;
        if (along < 1 || along > NAME_RANGE) continue;
        // How far off the line you are looking along they are: a few metres up close, a few degrees further off.
        const off = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along));
        if (off > Math.max(NAME_NEAR, along * NAME_CONE) || off / along >= bestOff) continue;
        if (world.terrain.rayBlocked(eye.x, eye.y, eye.z, t.pos.x, t.pos.y + 1, t.pos.z)) continue;
        best = t.id;
        bestOff = off / along;
      }
    }
    if (best === NOBODY) {
      tag.style.opacity = '0';
      this.named = NOBODY;
      return;
    }
    const t = world.targets[best];
    if (best !== this.named) {
      this.named = best;
      (tag.firstChild as HTMLElement).textContent = this.nameOf(best);
    }
    tmp.set(t.pos.x, t.pos.y + 2.2, t.pos.z).project(camera);
    tag.style.opacity = '1';
    tag.style.transform = `translate(${((tmp.x * 0.5 + 0.5) * width).toFixed(1)}px, ${((-tmp.y * 0.5 + 0.5) * height).toFixed(1)}px) translate(-50%, -100%)`;
  }

  update(dt: number, world: World, camera: THREE.PerspectiveCamera, width: number, height: number): void {
    const p = world.player;

    // --- vitals ---
    // Health is shown against the most it can be just now, which hurting other players raises a little.
    const hp = Math.max(0, Math.ceil(p.health));
    const max = Math.floor(p.maxHealth);
    if (hp !== this.lastHealth || max !== this.lastMax) {
      this.lastHealth = hp;
      this.lastMax = max;
      const base = world.healthBase;
      this.healthValue.textContent = String(hp);
      this.healthValue.classList.toggle('raised', max > base);
      this.healthValue.classList.toggle('low', hp <= world.healthBase * 0.3);
      this.healthFill.style.transform = `scaleX(${Math.min(1, hp / Math.max(1, max))})`;
      this.healthBar.classList.toggle('low', hp <= world.healthBase * 0.3);
    }
    if (world.teams.length) {
      const members = world.teams[0].members;
      for (let i = 0; i < this.mateFills.length; i++) {
        const t = world.targets[members[i + 1]];
        // (An empty bar for one who is down; a dark one for one who is out for good.)
        const shown = !t || t.out ? -2 : t.alive ? Math.round(Math.min(1, t.health / t.maxHealth) * 200) : 0;
        if (shown === this.lastMates[i]) continue;
        this.lastMates[i] = shown;
        this.mateFills[i].style.transform = `scaleX(${Math.max(0, shown) / 200})`;
        this.mateFills[i].classList.toggle('low', shown >= 0 && shown <= 60);
        this.mateFills[i].parentElement!.parentElement!.classList.toggle('gone', shown === -2);
      }
    }
    // The burst: seconds until it is back, then READY, lit up.
    const wait = Math.max(0, p.burstAt - world.time);
    const ready = Math.round((1 - wait / BURST_COOLDOWN) * 200);
    // (Whether it is back is part of what is shown: the last sliver of the wait rounds to the same fraction as none.)
    const burstKey = ready + (wait <= 0 ? 1000 : 0);
    if (burstKey !== this.lastBurst) {
      this.lastBurst = burstKey;
      this.burstBox.style.setProperty('--done', `${(ready / 200) * 360}deg`);
      this.burstBox.classList.toggle('ready', wait <= 0);
      this.burstBox.classList.toggle('busy', wait > 0);
      this.burstStatus.textContent = wait <= 0 ? '' : `${Math.ceil(wait)}`;
    }
    // The repeater: how much firing it has left, as a percentage; when it has overheated, the seconds until it is back.
    const heat = Math.round((1 - p.heat) * 200) + (p.overheated ? 1000 : 0);
    if (heat !== this.lastHeat) {
      this.lastHeat = heat;
      this.heatBox.style.setProperty('--done', `${(1 - p.heat) * 360}deg`);
      this.heatBox.classList.toggle('over', p.overheated);
      this.heatBox.classList.toggle('busy', p.overheated);
      this.heatBox.classList.toggle('ready', !p.overheated);
      this.heatStatus.textContent = p.overheated ? (p.heat * world.pulseCoolTime).toFixed(1) : '';
    }
    const energy = Math.round(p.energy);
    if (energy !== this.lastEnergy) {
      this.lastEnergy = energy;
      this.energyFill.style.transform = `scaleY(${p.energy / ENERGY_MAX})`;
    }
    // --- double damage, while it lasts ---
    const boost = Math.ceil(Math.max(0, p.damageUntil - world.time));
    if (boost !== this.lastBuff) {
      this.lastBuff = boost;
      this.buff.classList.toggle('hidden', boost <= 0);
      this.buff.textContent = `DOUBLE DAMAGE  ${boost}`;
    }

    // --- shot down: count the seconds until you are back ---
    const waiting = p.down && p.alive;
    const count = waiting ? Math.ceil(Math.max(0, p.respawnAt - world.time)) : -1;
    if (count !== this.lastCount) {
      this.lastCount = count;
      this.death.classList.toggle('hidden', !waiting);
      this.root.classList.toggle('spectating', waiting || !p.alive);
      if (waiting) this.deathCount.textContent = `Back in ${count}`;
    }

    if (world.royale) this.updateRoyale(world);

    // --- fps ---
    // Frames per second as displayed, the time the game itself spends on a
    // frame (so there is something to read when the display is the limit),
    // and the resolution when it has been lowered to keep up.
    this.fps.classList.toggle('hidden', !this.settings.showFps && this.pingMs < 0);
    if (this.settings.showFps || this.pingMs >= 0) {
      this.fpsAccum += dt;
      this.fpsFrames++;
      this.fpsWorst = Math.max(this.fpsWorst, dt);
      if (this.fpsAccum >= 0.5) {
        const scale = this.renderScale < 0.995 ? `  ·  ${Math.round(this.renderScale * 100)}% res` : '';
        this.fps.textContent = `${Math.round(this.fpsFrames / this.fpsAccum)} fps  ·  ${this.frameMs.toFixed(1)} ms  ·  worst ${Math.round(this.fpsWorst * 1000)} ms${scale}${this.pingMs >= 0 ? `  ·  ping ${Math.round(this.pingMs)} ms` : ''}`;
        this.fpsWorst = 0;
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }
    }

    // --- toast ---
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastNode.classList.remove('show');
    }

    // --- what each pickup is: "2x" over double damage, "+100" over health ---
    let used = 0;
    for (const pk of world.pickups) {
      if (!pk.active) continue;
      tmp.set(pk.pos.x, pk.pos.y + 3.2, pk.pos.z).project(camera);
      if (tmp.z > 1 || tmp.z < -1) continue;
      let tag = this.tags[used];
      if (!tag) {
        tag = el('div', 'tag');
        this.damageLayer.append(tag);
        this.tags.push(tag);
      }
      used++;
      const gold = pk.kind === 'damage';
      const text = gold ? '2x' : '+100';
      if (tag.textContent !== text) {
        tag.textContent = text;
        tag.classList.toggle('gold', gold);
      }
      tag.style.opacity = '1';
      tag.style.transform = `translate(${((tmp.x * 0.5 + 0.5) * width).toFixed(1)}px, ${((-tmp.y * 0.5 + 0.5) * height).toFixed(1)}px) translate(-50%, -100%)`;
    }
    for (let i = used; i < this.tags.length; i++) this.tags[i].style.opacity = '0';

    // --- a pin over each team mate ---
    for (let i = 0; i < 2; i++) {
      let pin = this.pins[i];
      if (!pin) {
        pin = el('div', 'pin');
        pin.append(el('span', 'pin-name', this.mateNames[i]?.textContent ?? ''), el('i'));
        this.damageLayer.append(pin);
        this.pins.push(pin);
      }
      const t = world.teams.length ? world.targets[world.teams[0].members[i + 1]] : undefined;
      if (!t || !t.alive || t.out) {
        pin.style.opacity = '0';
        continue;
      }
      tmp.set(t.pos.x, t.pos.y + 2.4, t.pos.z).project(camera);
      if (tmp.z > 1 || tmp.z < -1) {
        pin.style.opacity = '0';
        continue;
      }
      pin.style.opacity = '1';
      pin.style.transform = `translate(${((tmp.x * 0.5 + 0.5) * width).toFixed(1)}px, ${((-tmp.y * 0.5 + 0.5) * height).toFixed(1)}px) translate(-50%, -100%)`;
    }

    this.lookAt(world, camera, width, height);

    // --- damage numbers ---
    for (const n of this.numbers) {
      if (n.life <= 0) continue;
      n.life -= dt;
      if (n.life <= 0) {
        n.node.style.opacity = '0';
        continue;
      }
      n.rise += dt * 42;
      tmp.copy(n.world).project(camera);
      if (tmp.z > 1 || tmp.z < -1) {
        n.node.style.opacity = '0';
        continue;
      }
      const x = (tmp.x * 0.5 + 0.5) * width;
      const y = (-tmp.y * 0.5 + 0.5) * height - 24 - n.rise;
      n.popAge += dt;
      const k = Math.max(0, 1 - n.popAge / POP_TIME);
      const scale = 1 + n.pop * k * k;
      n.node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      n.node.style.opacity = String(Math.min(1, n.life / 0.3));
    }
  }

  // --- battle royale -------------------------------------------------------------------

  private updateRoyale(world: World): void {
    const p = world.player;
    const alive = world.standing;
    if (alive !== this.lastAlive) {
      this.lastAlive = alive;
      this.aliveValue.textContent = String(alive);
    }
    if (p.lives !== this.lastLives) {
      this.lastLives = p.lives;
      this.lifePips.forEach((pip, i) => pip.classList.toggle('on', i < p.lives));
    }
    // Fewer can be held as the match goes on: the places that are gone, go.
    if (world.lifeCap !== this.lastCap) {
      this.lastCap = world.lifeCap;
      this.lifePips.forEach((pip, i) => pip.classList.toggle('gone', i >= world.lifeCap));
    }

  }
}
