// Heads-up display, built from DOM elements layered over the canvas.

import * as THREE from 'three';
import { BURST_COOLDOWN, ENERGY_MAX, TEAM_MAX_LIVES } from '../sim/constants';
import type { WeaponId } from '../sim/types';
import type { Vec3 } from '../sim/vec';
import { WEAPONS } from '../sim/weapons';
import type { World } from '../sim/world';
import { ZONE_GRACE } from '../sim/zone';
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
/** Speed (m/s) at which the HUD's speed column is full. */
const SPEED_FULL = 100;
const POP_TIME = 0.16;
/** How long a line stays in the list of who got whom. */
const FEED_LIFE_MS = 7000;
const tmp = new THREE.Vector3();

/** Seconds as m:ss. */
function clock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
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
  private readonly healthFill: HTMLDivElement;
  /** Teams: your two team mates' health, top left, each a slim bar under their name. No figures. */
  private readonly mateNames: HTMLSpanElement[] = [];
  private readonly mates: HTMLDivElement;
  private readonly mateFills: HTMLDivElement[] = [];
  private readonly lastMates = [-1, -1];
  private readonly speedFill: HTMLDivElement;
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
  private readonly zoneLine: HTMLDivElement;
  private readonly feed: HTMLDivElement;
  private readonly banner: HTMLDivElement;
  private readonly bannerTitle: HTMLDivElement;
  private readonly bannerSub: HTMLDivElement;
  private lastAlive = -1;
  private lastLives = -1;
  private lastCap = -1;
  private lastZone = '';
  private zoneTimer = 0;

  private lastHealth = -1;
  private lastMax = -1;
  private lastSpeed = -1;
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

    // Along the bottom: health, a bar half the width of the screen with its figure, small, at the right-hand end.
    const vitals = el('div', 'vitals');
    const row = el('div', 'meter');
    const bar = el('div', 'bar');
    this.healthFill = el('div', 'bar-fill health-fill');
    bar.append(this.healthFill);
    const text = el('span', 'meter-text');
    this.healthValue = el('span', 'meter-value');
    text.append(this.healthValue, el('span', 'meter-label', 'HEALTH'));
    row.append(bar, text);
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
    vitals.append(row);

    // Beside the energy column: the burst, filling as it recovers and bright when it is ready.
    const burst = el('div', 'column burst');
    this.burstFill = el('div', 'column-fill burst-fill');
    burst.append(this.burstFill);

    // Up the left-hand side: booster energy, as a column that empties from the top. No figure.
    const energy = el('div', 'column energy');
    this.energyFill = el('div', 'column-fill energy-fill');
    energy.append(this.energyFill);

    // Up the right-hand side: speed, as a column that fills from the bottom. No figure.
    const speed = el('div', 'column speed');
    this.speedFill = el('div', 'column-fill speed-fill');
    speed.append(this.speedFill);

    this.fps = el('div', 'fps');
    this.vignette = el('div', 'vignette');
    for (let i = 0; i < 4; i++) {
      const node = el('div', 'hurt-arc');
      this.hurtArcs.push({ node, life: 0, from: new THREE.Vector3() });
    }
    this.toastNode = el('div', 'toast');
    this.damageLayer = el('div', 'damage-layer');

    // Top centre: the state of a battle royale.
    this.royale = el('div', 'panel royale hidden');
    const cells = el('div', 'royale-row');
    const alive = el('div', 'royale-cell');
    this.aliveValue = el('span', 'royale-value', '0');
    this.aliveLabel = el('span', 'label', 'ALIVE');
    alive.append(this.aliveLabel, this.aliveValue);
    const lives = el('div', 'royale-cell');
    const pips = el('span', 'lives');
    for (let i = 0; i < TEAM_MAX_LIVES; i++) {
      const pip = el('i');
      pips.append(pip);
      this.lifePips.push(pip);
    }
    lives.append(el('span', 'label', 'SPARE LIVES'), pips);
    cells.append(alive, lives);
    this.zoneLine = el('div', 'royale-zone');
    this.royale.append(cells, this.zoneLine);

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
      vitals,
      this.mates,
      energy,
      burst,
      speed,
      this.fps,
      this.royale,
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
    this.lastZone = '';
    this.zoneTimer = 0;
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
      this.healthValue.textContent = max > base ? `${hp} / ${max}` : String(hp);
      this.healthValue.classList.toggle('raised', max > base);
      this.healthFill.style.transform = `scaleX(${Math.min(1, hp / max)})`;
      this.healthFill.classList.toggle('low', hp <= world.healthBase * 0.3);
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
    const ready = Math.round(Math.min(1, 1 - (p.burstAt - world.time) / BURST_COOLDOWN) * 100);
    if (ready !== this.lastBurst) {
      this.lastBurst = ready;
      this.burstFill.style.transform = `scaleY(${ready / 100})`;
      this.burstFill.classList.toggle('ready', ready >= 100);
    }
    const energy = Math.round(p.energy);
    if (energy !== this.lastEnergy) {
      this.lastEnergy = energy;
      this.energyFill.style.transform = `scaleY(${p.energy / ENERGY_MAX})`;
      this.energyFill.classList.toggle('low', energy < 15);
    }
    // All of your speed, the way it has always counted here.
    const speed = Math.round(Math.min(1, Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z) / SPEED_FULL) * 200);
    if (speed !== this.lastSpeed) {
      this.lastSpeed = speed;
      this.speedFill.style.transform = `scaleY(${speed / 200})`;
      this.speedFill.classList.toggle('fast', speed > 56);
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

    if (world.royale) this.updateRoyale(dt, world);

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

  private updateRoyale(dt: number, world: World): void {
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

    // What the edge is doing, and where you are in relation to it. A few times a second is plenty.
    this.zoneTimer -= dt;
    if (this.zoneTimer <= 0) {
      this.zoneTimer = 0.2;
      const z = world.zone;
      const r = Math.hypot(p.origin.x, p.origin.z);
      const edge = z.radius - r;
      const left = (ZONE_GRACE - z.elapsed) / Math.max(world.zonePace, 0.01);
      let text: string;
      let alarm = false;
      if (world.over) text = 'Match over';
      else if (!p.alive) text = 'Out — watching the rest';
      else if (z.done) text = 'No ground left';
      else if (!z.moving) text = `The collapse begins in ${clock(left)}`;
      else if (edge > 1500) text = 'The desert is falling away';
      else if (edge < 0) {
        text = 'Over the edge — get back in';
        alarm = true;
      } else {
        text = '';
      }
      this.zoneLine.classList.toggle('hidden', text === '');
      if (text !== this.lastZone) {
        this.lastZone = text;
        this.zoneLine.textContent = text;
      }
      this.zoneLine.classList.toggle('alarm', alarm);
    }
  }
}
