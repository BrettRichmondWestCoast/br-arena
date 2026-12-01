// Heads-up display, built from DOM elements layered over the canvas.

import * as THREE from 'three';
import { ENERGY_MAX, PLAYER_MAX_HEALTH } from '../sim/constants';
import { WEAPON_COUNT, WS_READY, W_ORB, type WeaponId } from '../sim/types';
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

const WEAPON_ICONS: string[] = [
  // blast: a heavy orb with a burst around it
  '<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="7.5" fill="currentColor"/><path d="M16 2v5M16 25v5M2 16h5M25 16h5M6 6l3.5 3.5M22.5 22.5L26 26M26 6l-3.5 3.5M9.5 22.5L6 26" stroke="currentColor" stroke-width="2.2" fill="none"/></svg>',
  // orb
  '<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="6" fill="currentColor"/><circle cx="16" cy="16" r="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-dasharray="5 4"/></svg>',
  // laser
  '<svg viewBox="0 0 32 32"><path d="M3 16h26" stroke="currentColor" stroke-width="3.2"/><path d="M22 9l7 7-7 7" stroke="currentColor" stroke-width="2.4" fill="none"/><path d="M6 11v10" stroke="currentColor" stroke-width="2.4"/></svg>',
];

const WEAPON_SHORT = ['BLAST', 'PULSE', 'LANCE'];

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
/** Speed at which the HUD's speed bar is full. */
const SPEED_BAR_KMH = 360;
const POP_TIME = 0.16;
const tmp = new THREE.Vector3();

export class Hud {
  readonly root: HTMLDivElement;
  private readonly settings: Settings;
  private readonly crosshair: HTMLDivElement;
  private readonly hitmarker: HTMLDivElement;
  private readonly cooldown: HTMLDivElement;
  private readonly cooldownFill: HTMLDivElement;
  private readonly healthValue: HTMLSpanElement;
  private readonly healthFill: HTMLDivElement;
  private readonly speedValue: HTMLSpanElement;
  private readonly speedFill: HTMLDivElement;
  private readonly speedTop: HTMLSpanElement;
  private readonly energyValue: HTMLSpanElement;
  private readonly energyFill: HTMLDivElement;
  private lastEnergy = -1;
  private readonly weaponRows: HTMLDivElement[] = [];
  private readonly statCells: HTMLSpanElement[][] = [];
  private readonly statTotals: HTMLDivElement;
  private readonly fps: HTMLDivElement;
  private readonly vignette: HTMLDivElement;
  private readonly toastNode: HTMLDivElement;
  private readonly damageLayer: HTMLDivElement;
  private readonly numbers: DamageNumber[] = [];
  private readonly hurtArcs: HurtArc[] = [];

  private statTimer = 0;
  private lastHealth = -1;
  private lastSpeed = -1;
  private lastTop = -1;
  private lastWeapon = -1;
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
    this.cooldown = el('div', 'cooldown');
    this.cooldownFill = el('div', 'cooldown-fill');
    this.cooldown.append(this.cooldownFill);

    // Bottom left: health and speed.
    const vitals = el('div', 'panel vitals');
    const health = el('div', 'vital');
    health.append(el('span', 'label', 'HEALTH'));
    this.healthValue = el('span', 'value', '100');
    health.append(this.healthValue);
    const healthBar = el('div', 'bar');
    this.healthFill = el('div', 'bar-fill health-fill');
    healthBar.append(this.healthFill);
    health.append(healthBar);

    const speed = el('div', 'vital');
    speed.append(el('span', 'label', 'KM/H'));
    this.speedValue = el('span', 'value', '0');
    speed.append(this.speedValue);
    const speedBar = el('div', 'bar');
    this.speedFill = el('div', 'bar-fill speed-fill');
    speedBar.append(this.speedFill);
    speed.append(speedBar);
    this.speedTop = el('span', 'sub', 'top 0');
    speed.append(this.speedTop);

    const energy = el('div', 'vital');
    energy.append(el('span', 'label', 'ENERGY'));
    this.energyValue = el('span', 'value', '100');
    energy.append(this.energyValue);
    const energyBar = el('div', 'bar');
    this.energyFill = el('div', 'bar-fill energy-fill');
    energyBar.append(this.energyFill);
    energy.append(energyBar, el('span', 'sub', 'shift to boost'));

    vitals.append(health, speed, energy);

    // Bottom right: weapons.
    const weapons = el('div', 'weapons');
    for (let i = 0; i < WEAPON_COUNT; i++) {
      const row = el('div', 'weapon');
      row.style.setProperty('--wcolor', cssColor(WEAPONS[i].color));
      const key = el('span', 'weapon-key', String(i + 1));
      const icon = el('span', 'weapon-icon');
      icon.innerHTML = WEAPON_ICONS[i];
      const name = el('span', 'weapon-name', WEAPONS[i].name);
      row.append(key, icon, name);
      weapons.append(row);
      this.weaponRows.push(row);
    }

    // Top left: accuracy table.
    const stats = el('div', 'panel stats');
    const head = el('div', 'stat-row stat-head');
    for (const h of ['', 'HIT', 'SHOTS', 'ACC', 'KILLS']) head.append(el('span', '', h));
    stats.append(head);
    for (let i = 0; i < WEAPON_COUNT; i++) {
      const row = el('div', 'stat-row');
      const name = el('span', 'stat-name', WEAPON_SHORT[i]);
      name.style.color = cssColor(WEAPONS[i].color);
      row.append(name);
      const cells: HTMLSpanElement[] = [];
      for (let c = 0; c < 4; c++) {
        const cell = el('span', '', '0');
        cells.push(cell);
        row.append(cell);
      }
      this.statCells.push(cells);
      stats.append(row);
    }
    this.statTotals = el('div', 'stat-total', '');
    stats.append(this.statTotals);

    this.fps = el('div', 'fps');
    this.vignette = el('div', 'vignette');
    for (let i = 0; i < 4; i++) {
      const node = el('div', 'hurt-arc');
      this.hurtArcs.push({ node, life: 0, from: new THREE.Vector3() });
    }
    this.toastNode = el('div', 'toast');
    this.damageLayer = el('div', 'damage-layer');

    this.root.append(
      this.vignette,
      ...this.hurtArcs.map((a) => a.node),
      this.damageLayer,
      this.crosshair,
      this.hitmarker,
      this.cooldown,
      vitals,
      weapons,
      stats,
      this.fps,
      this.toastNode,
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
  hurtFrom(from: Vec3): void {
    // Reuse the stalest arc.
    let arc = this.hurtArcs[0];
    for (const a of this.hurtArcs) if (a.life < arc.life) arc = a;
    arc.life = HURT_ARC_LIFE;
    arc.from.set(from.x, from.y, from.z);
  }

  toast(text: string, seconds = 1.2): void {
    this.toastNode.textContent = text;
    this.toastNode.classList.add('show');
    this.toastTimer = seconds;
  }

  update(dt: number, world: World, camera: THREE.PerspectiveCamera, width: number, height: number): void {
    const p = world.player;

    // --- vitals ---
    const hp = Math.max(0, Math.ceil(p.health));
    if (hp !== this.lastHealth) {
      this.lastHealth = hp;
      this.healthValue.textContent = String(hp);
      this.healthFill.style.transform = `scaleX(${hp / PLAYER_MAX_HEALTH})`;
      this.healthFill.classList.toggle('low', hp <= 35);
    }
    // Total speed in km/h, the way ski-and-boost games have always shown it.
    const kmh = Math.round(Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z) * 3.6);
    if (kmh !== this.lastSpeed) {
      this.lastSpeed = kmh;
      this.speedValue.textContent = String(kmh);
      this.speedFill.style.transform = `scaleX(${Math.min(1, kmh / SPEED_BAR_KMH)})`;
      this.speedFill.classList.toggle('fast', kmh > 100);
    }
    const top = Math.round(world.topSpeed * 3.6);
    if (top !== this.lastTop) {
      this.lastTop = top;
      this.speedTop.textContent = `top ${top}`;
    }
    const energy = Math.round(p.energy);
    if (energy !== this.lastEnergy) {
      this.lastEnergy = energy;
      this.energyValue.textContent = String(energy);
      this.energyFill.style.transform = `scaleX(${p.energy / ENERGY_MAX})`;
      this.energyFill.classList.toggle('low', energy < 15);
    }

    // --- weapons ---
    if (p.weapon !== this.lastWeapon) {
      this.lastWeapon = p.weapon;
      this.weaponRows.forEach((row, i) => row.classList.toggle('active', i === p.weapon));
    }
    const def = world.weapons[p.weapon];
    const showCooldown = p.weapon !== W_ORB && (p.refireTime > 0 || p.weaponState !== WS_READY);
    this.cooldown.classList.toggle('show', showCooldown);
    if (showCooldown) {
      const k = 1 - Math.min(1, Math.max(0, p.refireTime) / def.refire);
      this.cooldownFill.style.transform = `scaleX(${k})`;
      this.cooldown.style.setProperty('--wcolor', cssColor(def.color));
    }

    // --- stats (a few times a second is plenty) ---
    this.statTimer -= dt;
    if (this.statTimer <= 0) {
      this.statTimer = 0.2;
      let kills = 0;
      let dmg = 0;
      for (let i = 0; i < WEAPON_COUNT; i++) {
        const s = world.stats[i];
        const cells = this.statCells[i];
        cells[0].textContent = String(s.hits);
        cells[1].textContent = String(s.shots);
        cells[2].textContent = s.shots > 0 ? `${Math.round((s.hits / s.shots) * 100)}%` : '-';
        cells[3].textContent = String(s.kills);
        kills += s.kills;
        dmg += s.damage;
      }
      const deaths = world.deaths;
      this.statTotals.textContent =
        `${kills} ${kills === 1 ? 'kill' : 'kills'}  ·  ${dmg} damage` + (deaths > 0 ? `  ·  ${deaths} ${deaths === 1 ? 'death' : 'deaths'}` : '');
    }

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
      a.node.style.opacity = String(Math.min(1, a.life / 0.5));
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
}
