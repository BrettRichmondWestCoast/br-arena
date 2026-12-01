// Heads-up display, built from DOM elements layered over the canvas.

import * as THREE from 'three';
import { BURST_COOLDOWN, ENERGY_MAX, TEAM_MAX_LIVES } from '../sim/constants';
import type { WeaponId } from '../sim/types';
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

/** An arc beside the crosshair pointing at where a shot that hurt you came from. */
interface HurtArc {
  node: HTMLDivElement;
  life: number;
  from: THREE.Vector3;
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
const HURT_ARC_LIFE = 1.4;
const POP_TIME = 0.16;
/** How long a line stays in the list of who got whom. */
const FEED_LIFE_MS = 7000;
const tmp = new THREE.Vector3();

/** A heart, for a life in hand; chevrons, for the booster; a bolt, for the burst. */
const ICON_HEART = '<svg viewBox="0 0 24 24"><path d="M12 20.5l-1.3-1.2C5.6 14.7 3 12.3 3 9.2 3 6.8 4.9 5 7.2 5c1.4 0 2.7.6 3.6 1.7L12 8l1.2-1.3C14.1 5.6 15.4 5 16.8 5 19.1 5 21 6.8 21 9.2c0 3.1-2.6 5.5-7.7 10.1L12 20.5z" fill="currentColor"/></svg>';
const ICON_BOOST = '<svg viewBox="0 0 24 24"><path d="M5 13l7-7 7 7M5 19l7-7 7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_PULSE = '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2.2" fill="currentColor"/><circle cx="12" cy="12" r="2.8" fill="currentColor"/><circle cx="19.5" cy="12" r="3.4" fill="currentColor"/></svg>';
const ICON_BURST = '<svg viewBox="0 0 24 24"><path d="M13.5 2L5 13.5h5.5L9.5 22 19 10h-6l.5-8z" fill="currentColor"/></svg>';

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
  private readonly heatFill: HTMLDivElement;
  // What each gauge says beside its bar (a percentage, seconds to go, READY), and the gauge itself, to light up.
  private readonly energyStatus: HTMLSpanElement;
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
  private readonly burstFill: HTMLDivElement;
  private lastBurst = -1;
  private lastEnergy = -1;
  private readonly fps: HTMLDivElement;
  private readonly vignette: HTMLDivElement;
  private readonly toastNode: HTMLDivElement;
  private readonly damageLayer: HTMLDivElement;
  private readonly numbers: DamageNumber[] = [];
  /** What each thing fallen from the sky is, written over it. */
  private readonly tags: HTMLDivElement[] = [];
  private readonly hurtArcs: HurtArc[] = [];
  // Battle royale: who is left, lives in hand, what the edge is doing; who got whom; how it ended.
  private readonly royale: HTMLDivElement;
  private readonly aliveValue: HTMLSpanElement;
  private readonly aliveLabel: HTMLSpanElement;
  private readonly lifePips: HTMLElement[] = [];
  private readonly lives: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly feed: HTMLDivElement;
  private readonly banner: HTMLDivElement;
  private readonly bannerTitle: HTMLDivElement;
  private readonly bannerSub: HTMLDivElement;
  private lastAlive = -1;
  private lastLives = -1;
  private lastCap = -1;

  private lastHealth = -1;
  private lastMax = -1;
  private toastTimer = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  /** Script time per frame (smoothed) and the fraction of full resolution in use, for the FPS readout. */
  frameMs = 0;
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
    this.status.append(this.royale, this.mates);

    // Along the bottom, in the middle: the booster's tank, the burst's recovery and the repeater's heat, a sign and a bar each.
    const gauges = el('div', 'gauges');
    const gauge = (icon: string, key: string, fill: string): [HTMLDivElement, HTMLSpanElement, HTMLDivElement] => {
      const box = el('div', 'gauge');
      const head = el('div', 'gauge-head');
      const sign = el('span', 'gauge-icon');
      sign.innerHTML = icon;
      const status = el('span', 'gauge-status');
      head.append(sign, el('span', 'gauge-key', key), status);
      const track = el('div', 'bar');
      const inner = el('div', `bar-fill ${fill}`);
      track.append(inner);
      box.append(head, track);
      gauges.append(box);
      return [inner, status, box];
    };
    [this.energyFill, this.energyStatus, this.energyBox] = gauge(ICON_BOOST, 'SPACE', 'energy-fill');
    [this.burstFill, this.burstStatus, this.burstBox] = gauge(ICON_BURST, 'SHIFT', 'burst-fill');
    [this.heatFill, this.heatStatus, this.heatBox] = gauge(ICON_PULSE, 'RMB', 'heat-fill');

    this.fps = el('div', 'fps');
    this.vignette = el('div', 'vignette');
    for (let i = 0; i < 4; i++) {
      const node = el('div', 'hurt-arc');
      this.hurtArcs.push({ node, life: 0, from: new THREE.Vector3() });
    }
    this.toastNode = el('div', 'toast');
    this.damageLayer = el('div', 'damage-layer');

    // Top right: who got whom.
    this.feed = el('div', 'feed');

    this.banner = el('div', 'banner hidden');
    this.bannerTitle = el('div', 'banner-title');
    this.bannerSub = el('div', 'banner-sub');
    this.banner.append(this.bannerTitle, this.bannerSub, el('div', 'banner-hint', 'Enter — new match   ·   Esc — menu'));

    this.root.append(
      this.vignette,
      ...this.hurtArcs.map((a) => a.node),
      this.damageLayer,
      this.crosshair,
      this.hitmarker,
      this.buff,
      this.death,
      self,
      this.status,
      gauges,
      this.fps,
      this.feed,
      this.toastNode,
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

  /** Show which way a shot that hit you came from. */
  hurtFrom(from: Vec3, color: readonly [number, number, number]): void {
    // Reuse the stalest arc.
    let arc = this.hurtArcs[0];
    for (const a of this.hurtArcs) if (a.life < arc.life) arc = a;
    arc.life = HURT_ARC_LIFE;
    arc.from.set(from.x, from.y, from.z);
    // In the colour of whoever did it, and faint: it is a hint, not something to look at.
    const rgb = `${Math.round(color[0] * 255)}, ${Math.round(color[1] * 255)}, ${Math.round(color[2] * 255)}`;
    arc.node.style.borderTopColor = `rgba(${rgb}, 0.8)`;
    arc.node.style.filter = `drop-shadow(0 0 5px rgba(${rgb}, 0.6))`;
  }

  /** A new match has begun: show what its mode calls for, and forget the last one. */
  newMatch(world: World, mates: string[] = []): void {
    this.mateNames.forEach((n, i) => (n.textContent = mates[i] ?? ''));
    const royale = world.royale;
    this.royale.classList.toggle('hidden', !royale);
    this.lives.classList.toggle('hidden', !royale);
    this.aliveLabel.textContent = world.teams.length ? 'TEAMS' : 'ALIVE';
    this.mates.classList.toggle('hidden', world.teams.length === 0);
    this.lastMates.fill(-1);
    this.feed.replaceChildren();
    this.banner.classList.add('hidden');
    this.root.classList.remove('spectating');
    for (const n of this.numbers) {
      n.life = 0;
      n.node.style.opacity = '0';
    }
    for (const a of this.hurtArcs) {
      a.life = 0;
      a.node.style.opacity = '0';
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
  showBanner(title: string, sub: string, won: boolean): void {
    // (Whatever was being said a moment ago, this is the last word.)
    this.toastTimer = 0;
    this.toastNode.classList.remove('show');
    this.bannerTitle.textContent = title;
    this.bannerSub.textContent = sub;
    this.banner.classList.toggle('won', won);
    this.banner.classList.remove('hidden');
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

  toast(text: string, seconds = 1.2): void {
    this.toastNode.textContent = text;
    this.toastNode.classList.add('show');
    this.toastTimer = seconds;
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
    if (ready !== this.lastBurst) {
      this.lastBurst = ready;
      this.burstFill.style.transform = `scaleX(${ready / 200})`;
      this.burstBox.classList.toggle('ready', wait <= 0);
      this.burstStatus.textContent = wait <= 0 ? 'READY' : `${Math.ceil(wait)}s`;
    }
    // The repeater: how much firing it has left, as a percentage; when it has overheated, the seconds until it is back.
    const heat = Math.round((1 - p.heat) * 200) + (p.overheated ? 1000 : 0);
    if (heat !== this.lastHeat) {
      this.lastHeat = heat;
      this.heatFill.style.transform = `scaleX(${1 - p.heat})`;
      this.heatBox.classList.toggle('over', p.overheated);
      this.heatBox.classList.toggle('ready', p.heat <= 0);
      this.heatStatus.textContent = p.overheated ? `OVERHEATED ${(p.heat * world.pulseCoolTime).toFixed(1)}s` : `${Math.round((1 - p.heat) * 100)}%`;
    }
    const energy = Math.round(p.energy);
    if (energy !== this.lastEnergy) {
      this.lastEnergy = energy;
      this.energyFill.style.transform = `scaleX(${p.energy / ENERGY_MAX})`;
      this.energyBox.classList.toggle('low', energy < 15);
      this.energyBox.classList.toggle('ready', energy >= ENERGY_MAX);
      this.energyStatus.textContent = `${energy}%`;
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

    // --- where the last few hits came from ---
    for (const a of this.hurtArcs) {
      if (a.life <= 0) continue;
      a.life -= dt;
      if (a.life <= 0) {
        a.node.style.opacity = '0';
        continue;
      }
      // Bearing of the shooter in the view: 0 is dead ahead, positive to the right.
      tmp.copy(a.from).applyMatrix4(camera.matrixWorldInverse);
      const bearing = Math.atan2(tmp.x, -tmp.z);
      a.node.style.transform = `translate(-50%, -50%) rotate(${bearing.toFixed(3)}rad)`;
      a.node.style.opacity = String(0.5 * Math.min(1, a.life / 0.5));
    }

    // --- fps ---
    // Frames per second as displayed, the time the game itself spends on a
    // frame (so there is something to read when the display is the limit),
    // and the resolution when it has been lowered to keep up.
    if (this.settings.showFps) {
      this.fpsAccum += dt;
      this.fpsFrames++;
      if (this.fpsAccum >= 0.5) {
        const scale = this.renderScale < 0.995 ? `  ·  ${Math.round(this.renderScale * 100)}% res` : '';
        this.fps.textContent = `${Math.round(this.fpsFrames / this.fpsAccum)} fps  ·  ${this.frameMs.toFixed(1)} ms${scale}`;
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
