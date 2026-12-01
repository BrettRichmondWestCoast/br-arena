// The first-person weapon. Purely cosmetic: built from a few primitives,
// drawn in its own scene with a fixed field of view, and animated with bob,
// sway, recoil and a quick drop/raise on weapon switches.

import * as THREE from 'three';
import { WEAPON_DROP_TIME, WEAPON_RAISE_TIME } from '../sim/constants';
import { type PlayerState, WS_DROPPING, WS_RAISING, W_ORB, W_ROCKET, type WeaponId } from '../sim/types';

interface Gun {
  group: THREE.Group;
  /** Muzzle position in the gun's local space. */
  muzzle: THREE.Vector3;
  /** Parts that glow, dimmed while the weapon is recharging. */
  glow: THREE.MeshBasicMaterial[];
  kickBack: number;
  kickUp: number;
  recover: number;
  flashColor: number;
  flashSize: number;
}

const REST = new THREE.Vector3(0.2, -0.195, -0.43);

function box(w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

/** Cylinder lying along the gun's barrel axis (Z). */
function tube(r0: number, r1: number, len: number, x: number, y: number, z: number, mat: THREE.Material, seg = 12): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, len, seg).rotateX(Math.PI / 2), mat);
  m.position.set(x, y, z);
  return m;
}

export class ViewModel {
  /** Muzzle position in view-model camera space, for lining up projectile visuals. */
  readonly muzzleView = new THREE.Vector3();

  private readonly root = new THREE.Group();
  private readonly guns: Gun[] = [];
  private readonly flash: THREE.Sprite;
  private readonly flashLight: THREE.PointLight;
  private current: WeaponId = W_ROCKET;
  private kick = 0;
  private flashTime = 0;
  private flashLife = 0.06;
  private swayX = 0;
  private swayY = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private landDip = 0;
  private landVel = 0;
  private bobPhase = 0;
  private bobAmount = 0;

  constructor(scene: THREE.Scene, glowTex: THREE.Texture, metalTex: THREE.Texture) {
    scene.add(this.root);
    scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x8a7868, 2.0));
    const key = new THREE.DirectionalLight(0xfff0dc, 2.4);
    key.position.set(-0.6, 1, 0.5);
    scene.add(key);

    const steel = new THREE.MeshLambertMaterial({ color: 0xc9cfda, map: metalTex });
    const dark = new THREE.MeshLambertMaterial({ color: 0x737a8a, map: metalTex });
    const black = new THREE.MeshLambertMaterial({ color: 0x3a3d46 });
    const glowMat = (color: number): THREE.MeshBasicMaterial => new THREE.MeshBasicMaterial({ color });

    // --- Rocket launcher: a fat tube with an orange muzzle ring ---
    {
      const g = new THREE.Group();
      const orange = new THREE.MeshLambertMaterial({ color: 0xe0762c });
      const lamp = glowMat(0xffa24a);
      g.add(
        tube(0.05, 0.05, 0.56, 0, 0, -0.16, steel),
        tube(0.066, 0.058, 0.07, 0, 0, -0.44, orange),
        tube(0.042, 0.042, 0.02, 0, 0, -0.478, black),
        tube(0.058, 0.058, 0.06, 0, 0, 0.13, dark),
        box(0.07, 0.07, 0.26, 0, -0.068, -0.03, dark),
        box(0.036, 0.1, 0.05, 0, -0.14, 0.04, black),
        box(0.022, 0.03, 0.09, 0, 0.062, -0.1, orange),
        box(0.106, 0.014, 0.16, 0, 0.012, -0.24, orange),
        box(0.012, 0.012, 0.06, 0, 0.082, -0.1, lamp),
      );
      this.guns.push({
        group: g,
        muzzle: new THREE.Vector3(0, 0, -0.5),
        glow: [lamp],
        kickBack: 0.075,
        kickUp: 0.11,
        recover: 9,
        flashColor: 0xffa040,
        flashSize: 0.5,
      });
    }

    // --- Orb repeater: compact body with a caged energy core ---
    {
      const g = new THREE.Group();
      const core = glowMat(0x7df3ff);
      const cell = glowMat(0x35d6f5);
      g.add(
        box(0.076, 0.1, 0.3, 0, -0.01, -0.07, dark),
        box(0.03, 0.022, 0.24, 0, 0.05, -0.07, steel),
        box(0.036, 0.1, 0.05, 0, -0.105, 0.04, black),
        tube(0.05, 0.044, 0.05, 0, 0, -0.235, steel),
        tube(0.015, 0.015, 0.13, 0.046, 0.0, -0.05, cell, 8),
        tube(0.015, 0.015, 0.13, -0.046, 0.0, -0.05, cell, 8),
      );
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + Math.PI / 2;
        g.add(box(0.012, 0.012, 0.14, Math.cos(a) * 0.04, Math.sin(a) * 0.04, -0.31, steel));
      }
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 8), core);
      ball.position.set(0, 0, -0.32);
      g.add(ball);
      this.guns.push({
        group: g,
        muzzle: new THREE.Vector3(0, 0, -0.39),
        glow: [core, cell],
        kickBack: 0.016,
        kickUp: 0.012,
        recover: 28,
        flashColor: 0x50e6ff,
        flashSize: 0.3,
      });
    }

    // --- Laser lance: long, thin, with a scope and a charge strip ---
    {
      const g = new THREE.Group();
      const strip = glowMat(0xff4bf0);
      const lens = glowMat(0xff9af7);
      g.add(
        box(0.03, 0.046, 0.62, 0, 0, -0.27, dark),
        box(0.046, 0.062, 0.12, 0, 0, -0.5, steel),
        tube(0.012, 0.02, 0.06, 0, 0, -0.6, lens, 8),
        box(0.056, 0.086, 0.24, 0, -0.012, 0.03, dark),
        box(0.036, 0.1, 0.05, 0, -0.105, 0.06, black),
        tube(0.021, 0.021, 0.2, 0, 0.058, -0.1, black),
        tube(0.017, 0.017, 0.012, 0, 0.058, -0.205, lens, 10),
        box(0.034, 0.009, 0.42, 0, 0.0, -0.25, strip),
        box(0.012, 0.03, 0.03, 0, 0.034, -0.02, steel),
      );
      this.guns.push({
        group: g,
        muzzle: new THREE.Vector3(0, 0, -0.64),
        glow: [strip, lens],
        kickBack: 0.06,
        kickUp: 0.06,
        recover: 6.5,
        flashColor: 0xff5af2,
        flashSize: 0.55,
      });
    }

    for (const gun of this.guns) {
      gun.group.visible = false;
      this.root.add(gun.group);
      gun.glow.forEach((m) => m.userData.base = m.color.clone());
    }
    this.guns[this.current].group.visible = true;

    this.flash = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        transparent: true,
      }),
    );
    this.flash.visible = false;
    this.flash.renderOrder = 10;
    this.root.add(this.flash);

    this.flashLight = new THREE.PointLight(0xffffff, 0, 2);
    this.root.add(this.flashLight);

    this.updateMuzzle();
  }

  /** A shot was fired: kick the gun and show the muzzle flash. */
  fire(weapon: WeaponId): void {
    const gun = this.guns[weapon];
    this.kick = 1;
    this.flashLife = weapon === W_ORB ? 0.045 : 0.08;
    this.flashTime = this.flashLife;
    const mat = this.flash.material;
    mat.color.setHex(gun.flashColor);
    mat.rotation = Math.random() * Math.PI * 2;
    this.flash.scale.setScalar(gun.flashSize * (0.85 + Math.random() * 0.3));
    this.flashLight.color.setHex(gun.flashColor);
  }

  land(speed: number): void {
    this.landVel -= Math.min(speed, 16) * 0.012;
  }

  private updateMuzzle(): void {
    this.root.updateMatrixWorld(true);
    const gun = this.guns[this.current];
    this.muzzleView.copy(gun.muzzle).applyMatrix4(gun.group.matrixWorld);
  }

  /**
   * `zoom` is 0..1: how far the view is zoomed in, which tucks the gun out of
   * the way. `refire` is the held weapon's cooldown length, for the charge glow.
   */
  update(
    dt: number,
    ps: PlayerState,
    speed: number,
    yaw: number,
    pitch: number,
    bob: boolean,
    zoom: number,
    refire: number,
  ): void {
    // Show whichever weapon the simulation says is in hand.
    if (ps.weapon !== this.current) {
      this.guns[this.current].group.visible = false;
      this.current = ps.weapon;
      this.guns[this.current].group.visible = true;
      this.kick = 0;
    }
    const gun = this.guns[this.current];

    // Drop / raise during a switch.
    let lower = 0;
    if (ps.weaponState === WS_DROPPING) lower = 1 - Math.max(0, ps.switchTime) / WEAPON_DROP_TIME;
    else if (ps.weaponState === WS_RAISING) lower = Math.max(0, ps.switchTime) / WEAPON_RAISE_TIME;
    lower = lower * lower * (3 - 2 * lower);

    // Recoil springs back at a per-weapon rate.
    this.kick *= Math.exp(-dt * gun.recover);
    if (this.kick < 0.001) this.kick = 0;

    // Sway: the gun trails the view slightly when turning.
    let dyaw = yaw - this.lastYaw;
    if (dyaw > Math.PI) dyaw -= Math.PI * 2;
    else if (dyaw < -Math.PI) dyaw += Math.PI * 2;
    const dpitch = pitch - this.lastPitch;
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    const follow = 1 - Math.exp(-dt * 14);
    this.swayX += (THREE.MathUtils.clamp(dyaw * 0.9, -0.05, 0.05) - this.swayX) * follow;
    this.swayY += (THREE.MathUtils.clamp(-dpitch * 0.9, -0.04, 0.04) - this.swayY) * follow;

    // Bob with ground speed.
    const moving = ps.onGround ? Math.min(1, speed / 10) : 0;
    this.bobAmount += (moving - this.bobAmount) * (1 - Math.exp(-dt * 8));
    this.bobPhase += dt * (6 + speed * 0.55) * (ps.onGround ? 1 : 0.2);
    const amt = bob ? this.bobAmount : 0;
    const bobX = Math.sin(this.bobPhase) * 0.0055 * amt;
    const bobY = -Math.abs(Math.cos(this.bobPhase)) * 0.006 * amt;

    // Landing dip: a damped spring.
    this.landVel += -this.landDip * 220 * dt;
    this.landVel *= Math.exp(-dt * 16);
    this.landDip += this.landVel * dt;

    // Rising and falling tilts the gun a touch.
    const fall = THREE.MathUtils.clamp(ps.velocity.y * 0.0016, -0.03, 0.03);

    this.root.position.set(
      REST.x + this.swayX + bobX + zoom * 0.05,
      REST.y + this.swayY + bobY + this.landDip - fall - lower * 0.26 - zoom * 0.11,
      REST.z + this.kick * gun.kickBack,
    );
    this.root.rotation.set(this.kick * gun.kickUp + lower * 0.5 - fall * 1.2, this.swayX * 0.9, -this.swayX * 0.6);

    // Glowing parts dim after a shot and brighten as the weapon recharges.
    const charge = this.current === W_ORB ? 1 : 1 - Math.min(1, Math.max(0, ps.refireTime) / refire);
    const level = 0.25 + 0.75 * charge * charge;
    for (const m of gun.glow) m.color.copy(m.userData.base as THREE.Color).multiplyScalar(level);

    this.updateMuzzle();

    // Muzzle flash.
    if (this.flashTime > 0) {
      this.flashTime -= dt;
      const k = Math.max(0, this.flashTime / this.flashLife);
      this.flash.visible = k > 0;
      this.flash.position.copy(gun.muzzle).applyMatrix4(gun.group.matrix);
      this.flash.material.opacity = k;
      this.flashLight.position.copy(this.flash.position);
      this.flashLight.intensity = k * (this.current === W_ROCKET ? 3 : 1.8);
    } else {
      this.flash.visible = false;
      this.flashLight.intensity = 0;
    }
  }
}
