// What you hold is not a gun but a mote of light, floating at the edge of
// your view: you are an orb, and your shots are pieces of you. Each weapon
// has its own mote (a heavy warm orb, a cluster of quick sparks, a bright
// sliver) that swells back as it recharges and flares when it fires.

import * as THREE from 'three';
import { WEAPON_DROP_TIME, WEAPON_RAISE_TIME } from '../sim/constants';
import { type PlayerState, WS_DROPPING, WS_RAISING, W_ORB, W_ROCKET, type WeaponId } from '../sim/types';

interface Mote {
  group: THREE.Group;
  halo: THREE.Sprite;
  haloMat: THREE.SpriteMaterial;
  haloSize: number;
  /** Small lights circling the core. */
  satellites: THREE.Mesh[];
  orbit: number;
  kickBack: number;
  recover: number;
}

const REST = new THREE.Vector3(0.21, -0.165, -0.46);

export class ViewModel {
  /** Where shots appear to come from, in view-model camera space. */
  readonly muzzleView = new THREE.Vector3();

  private readonly root = new THREE.Group();
  private readonly motes: Mote[] = [];
  private current: WeaponId = W_ROCKET;
  private kick = 0;
  private swayX = 0;
  private swayY = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private landDip = 0;
  private landVel = 0;
  private bobPhase = 0;
  private bobAmount = 0;
  private spin = 0;
  private clock = 0;

  /** Show or hide the weapon altogether (a spectator has none). */
  setVisible(v: boolean): void {
    this.root.visible = v;
  }

  constructor(scene: THREE.Scene, glowTex: THREE.Texture) {
    scene.add(this.root);
    const ball = new THREE.SphereGeometry(1, 16, 12);

    const sprite = (color: number, size: number, opacity: number, order: number): [THREE.Sprite, THREE.SpriteMaterial] => {
      const mat = new THREE.SpriteMaterial({
        map: glowTex,
        color,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        transparent: true,
      });
      const sp = new THREE.Sprite(mat);
      sp.scale.setScalar(size);
      sp.renderOrder = order;
      return [sp, mat];
    };

    const make = (
      coreColor: number,
      haloColor: number,
      /** A sprite core stays round at the edge of a wide view; a sliver has to be a mesh. */
      coreSize: number | [number, number, number],
      haloSize: number,
      satellites: number,
      orbit: number,
      kickBack: number,
      recover: number,
    ): Mote => {
      const group = new THREE.Group();
      let core: THREE.Object3D;
      if (typeof coreSize === 'number') {
        core = sprite(coreColor, coreSize, 1, 3)[0];
      } else {
        core = new THREE.Mesh(ball, new THREE.MeshBasicMaterial({ color: coreColor }));
        core.scale.set(...coreSize);
      }
      const [halo, haloMat] = sprite(haloColor, haloSize, 0.6, 2);
      group.add(halo, core);
      const sats: THREE.Mesh[] = [];
      const satMat = new THREE.MeshBasicMaterial({ color: coreColor });
      for (let i = 0; i < satellites; i++) {
        const sat = new THREE.Mesh(ball, satMat);
        sat.scale.setScalar(0.0032);
        group.add(sat);
        sats.push(sat);
      }
      group.visible = false;
      this.root.add(group);
      return { group, halo, haloMat, haloSize, satellites: sats, orbit, kickBack, recover };
    };

    // Blast: one heavy, warm orb with a single companion.
    this.motes.push(make(0xfff1d2, 0xff9a30, 0.075, 0.19, 1, 0.05, 0.07, 8));
    // Pulse: a small core with three sparks racing round it.
    this.motes.push(make(0xe6ffff, 0x35dfff, 0.045, 0.13, 3, 0.036, 0.018, 26));
    // Lance: a sliver of light.
    this.motes.push(make(0xffe9ff, 0xff4bf0, [0.006, 0.006, 0.09], 0.1, 0, 0, 0.06, 6));

    this.motes[this.current].group.visible = true;
    this.muzzleView.copy(REST);
  }

  /** A shot was fired: flare and recoil. */
  fire(): void {
    this.kick = 1;
  }

  land(speed: number): void {
    this.landVel -= Math.min(speed, 16) * 0.012;
  }

  /**
   * `zoom` is 0..1: how far the view is zoomed in, which tucks the mote out of
   * the way. `refire` is the held weapon's cooldown length, for the recharge swell.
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
    this.clock += dt;
    if (ps.weapon !== this.current) {
      this.motes[this.current].group.visible = false;
      this.current = ps.weapon;
      this.motes[this.current].group.visible = true;
      this.kick = 0;
    }
    const mote = this.motes[this.current];

    // Shrink away and back during a switch.
    let lower = 0;
    if (ps.weaponState === WS_DROPPING) lower = 1 - Math.max(0, ps.switchTime) / WEAPON_DROP_TIME;
    else if (ps.weaponState === WS_RAISING) lower = Math.max(0, ps.switchTime) / WEAPON_RAISE_TIME;
    lower = lower * lower * (3 - 2 * lower);

    this.kick *= Math.exp(-dt * mote.recover);
    if (this.kick < 0.001) this.kick = 0;

    // Sway: the mote trails the view slightly when turning.
    let dyaw = yaw - this.lastYaw;
    if (dyaw > Math.PI) dyaw -= Math.PI * 2;
    else if (dyaw < -Math.PI) dyaw += Math.PI * 2;
    const dpitch = pitch - this.lastPitch;
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    const follow = 1 - Math.exp(-dt * 12);
    this.swayX += (THREE.MathUtils.clamp(dyaw * 0.9, -0.05, 0.05) - this.swayX) * follow;
    this.swayY += (THREE.MathUtils.clamp(-dpitch * 0.9, -0.04, 0.04) - this.swayY) * follow;

    // A gentle drift of its own, plus a bob with ground speed.
    const moving = ps.onGround ? Math.min(1, speed / 10) : 0;
    this.bobAmount += (moving - this.bobAmount) * (1 - Math.exp(-dt * 8));
    this.bobPhase += dt * (6 + Math.min(speed, 12) * 0.55) * (ps.onGround ? 1 : 0.2);
    const amt = bob ? this.bobAmount : 0;
    const floatX = Math.sin(this.clock * 1.3) * 0.003 + Math.sin(this.bobPhase) * 0.004 * amt;
    const floatY = Math.sin(this.clock * 2.1) * 0.004 - Math.abs(Math.cos(this.bobPhase)) * 0.004 * amt;

    // Landing dip: a damped spring.
    this.landVel += -this.landDip * 220 * dt;
    this.landVel *= Math.exp(-dt * 16);
    this.landDip += this.landVel * dt;

    const fall = THREE.MathUtils.clamp(ps.velocity.y * 0.0012, -0.025, 0.025);
    this.root.position.set(
      REST.x + this.swayX + floatX + zoom * 0.05,
      REST.y + this.swayY + floatY + this.landDip - fall - lower * 0.1 - zoom * 0.1,
      REST.z + this.kick * mote.kickBack,
    );

    // The mote is its own charge gauge: it dims and shrinks after a shot and
    // swells back as the weapon comes ready.
    const charge = this.current === W_ORB ? 1 : 1 - Math.min(1, Math.max(0, ps.refireTime) / refire);
    const size = (0.5 + 0.5 * charge * charge) * (1 - lower);
    mote.group.scale.setScalar(Math.max(0.001, size));
    mote.halo.scale.setScalar(mote.haloSize * (1 + this.kick * 1.8));
    mote.haloMat.opacity = Math.min(1, 0.5 + this.kick * 0.5) * (0.45 + 0.55 * charge);

    // Companions orbit, faster while firing.
    this.spin += dt * (this.current === W_ROCKET ? 2.2 : 7 + this.kick * 40);
    const count = mote.satellites.length;
    for (let i = 0; i < count; i++) {
      const a = this.spin + (i / count) * Math.PI * 2;
      mote.satellites[i].position.set(Math.cos(a) * mote.orbit, Math.sin(a) * mote.orbit, Math.sin(a * 0.5) * mote.orbit * 0.4);
    }

    this.muzzleView.copy(this.root.position);
  }
}
