// What projectiles look like. The simulation's projectiles always travel the
// exact line from the eye through the crosshair; here they are drawn starting
// at the gun's muzzle and eased onto that true line over the first few
// metres, so shots look like they leave the weapon but land on the crosshair.

import * as THREE from 'three';
import { W_LASER, W_ORB, W_ROCKET, type WeaponId } from '../sim/types';
import type { Vec3 } from '../sim/vec';
import type { Projectile, World } from '../sim/world';
import type { Effects } from './effects';

interface View {
  active: boolean;
  weapon: WeaponId;
  proj: Projectile | null;
  projId: number;
  object: THREE.Object3D;
  /** Visual offset from the true path at launch (world space). */
  ox: number;
  oy: number;
  oz: number;
  /** Where the projectile started, to measure distance travelled. */
  sx: number;
  sy: number;
  sz: number;
  /** Last trail emission point. */
  tx: number;
  ty: number;
  tz: number;
  spin: number;
}

interface Beam {
  active: boolean;
  projId: number;
  proj: Projectile | null;
  glow: THREE.Mesh;
  core: THREE.Mesh;
  head: THREE.Sprite;
  glowMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
  /** Beam start (the muzzle) and current end. */
  sx: number;
  sy: number;
  sz: number;
  ex: number;
  ey: number;
  ez: number;
  /** < 0 while the bolt is still flying; counts up once it has ended. */
  fade: number;
}

const BLEND_DISTANCE: Record<number, number> = { [W_ROCKET]: 12, [W_ORB]: 16, [W_LASER]: 1 };
const BEAM_FADE = 0.45;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();

function smooth(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

export class ProjectileViews {
  private readonly scene: THREE.Scene;
  private readonly effects: Effects;
  private readonly rockets: View[] = [];
  private readonly orbs: View[] = [];
  private readonly beams: Beam[] = [];

  constructor(scene: THREE.Scene, effects: Effects, glowTex: THREE.Texture) {
    this.scene = scene;
    this.effects = effects;

    // --- rockets ---
    const bodyGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.4, 8).rotateX(Math.PI / 2);
    const noseGeo = new THREE.ConeGeometry(0.055, 0.16, 8).rotateX(Math.PI / 2).translate(0, 0, 0.28);
    const finGeo = new THREE.BoxGeometry(0.2, 0.012, 0.12).translate(0, 0, -0.16);
    const bodyMat = new THREE.MeshLambertMaterial({ color: 0xb9bec6 });
    const noseMat = new THREE.MeshLambertMaterial({ color: 0xd9482b });
    const finMat = new THREE.MeshLambertMaterial({ color: 0x3b3f47 });
    const flameMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffa040,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    for (let i = 0; i < 10; i++) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(bodyGeo, bodyMat), new THREE.Mesh(noseGeo, noseMat));
      const fin1 = new THREE.Mesh(finGeo, finMat);
      const fin2 = new THREE.Mesh(finGeo, finMat);
      fin2.rotation.z = Math.PI / 2;
      g.add(fin1, fin2);
      const flame = new THREE.Sprite(flameMat);
      flame.position.z = -0.3;
      flame.scale.setScalar(0.9);
      g.add(flame);
      this.rockets.push(this.makeView(g, W_ROCKET));
    }

    // --- orbs ---
    const orbGeo = new THREE.SphereGeometry(0.1, 12, 8);
    const orbMat = new THREE.MeshBasicMaterial({ color: 0xe6ffff });
    const haloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0x35dfff,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    for (let i = 0; i < 56; i++) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(orbGeo, orbMat));
      const halo = new THREE.Sprite(haloMat);
      halo.scale.setScalar(1.15);
      g.add(halo);
      this.orbs.push(this.makeView(g, W_ORB));
    }

    // --- laser beams ---
    const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
    for (let i = 0; i < 6; i++) {
      const glowMat = new THREE.MeshBasicMaterial({
        color: 0xff2fe6,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffe6ff,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      });
      const glow = new THREE.Mesh(beamGeo, glowMat);
      const core = new THREE.Mesh(beamGeo, coreMat);
      const head = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glowTex,
          color: 0xff7af2,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          transparent: true,
        }),
      );
      head.scale.setScalar(2.2);
      for (const o of [glow, core, head]) {
        o.visible = false;
        o.frustumCulled = false;
        o.renderOrder = 18;
        scene.add(o);
      }
      this.beams.push({
        active: false,
        projId: 0,
        proj: null,
        glow,
        core,
        head,
        glowMat,
        coreMat,
        sx: 0,
        sy: 0,
        sz: 0,
        ex: 0,
        ey: 0,
        ez: 0,
        fade: -1,
      });
    }
  }

  private makeView(object: THREE.Object3D, weapon: WeaponId): View {
    object.visible = false;
    this.scene.add(object);
    return {
      active: false,
      weapon,
      proj: null,
      projId: 0,
      object,
      ox: 0,
      oy: 0,
      oz: 0,
      sx: 0,
      sy: 0,
      sz: 0,
      tx: 0,
      ty: 0,
      tz: 0,
      spin: 0,
    };
  }

  /**
   * Start drawing a newly fired projectile. `muzzle` is the world position of
   * the weapon's muzzle as it appears on screen.
   */
  spawn(world: World, projId: number, weapon: WeaponId, muzzle: THREE.Vector3): void {
    // A point-blank shot can already have hit by the time we hear about it.
    const proj = world.projectiles.find((p) => p.active && p.id === projId) ?? null;

    if (weapon === W_LASER) {
      // The beam is still drawn in that case: end() supplies where it stopped.
      const b = this.beams.find((q) => !q.active) ?? this.beams[0];
      b.active = true;
      b.projId = projId;
      b.proj = proj;
      b.fade = -1;
      b.sx = muzzle.x;
      b.sy = muzzle.y;
      b.sz = muzzle.z;
      b.ex = muzzle.x;
      b.ey = muzzle.y;
      b.ez = muzzle.z;
      return;
    }

    if (!proj) return;
    const start = proj.prev;
    const pool = weapon === W_ROCKET ? this.rockets : this.orbs;
    const v = pool.find((q) => !q.active) ?? pool[0];
    v.active = true;
    v.proj = proj;
    v.projId = projId;
    v.ox = muzzle.x - start.x;
    v.oy = muzzle.y - start.y;
    v.oz = muzzle.z - start.z;
    v.sx = start.x;
    v.sy = start.y;
    v.sz = start.z;
    v.tx = muzzle.x;
    v.ty = muzzle.y;
    v.tz = muzzle.z;
    v.spin = 0;
    v.object.visible = false; // shown on the first update, once positioned
  }

  /** The projectile hit something or timed out. */
  end(projId: number, at: Vec3 | null): void {
    for (const pool of [this.rockets, this.orbs]) {
      for (const v of pool) {
        if (v.active && v.projId === projId) {
          v.active = false;
          v.proj = null;
          v.object.visible = false;
          return;
        }
      }
    }
    for (const b of this.beams) {
      if (b.active && b.projId === projId && b.fade < 0) {
        if (at) {
          b.ex = at.x;
          b.ey = at.y;
          b.ez = at.z;
        }
        b.fade = 0;
        b.proj = null;
        b.head.visible = false;
        return;
      }
    }
  }

  update(alpha: number, dt: number): void {
    const fx = this.effects;

    for (const pool of [this.rockets, this.orbs]) {
      for (const v of pool) {
        if (!v.active) continue;
        const p = v.proj;
        if (!p || !p.active || p.id !== v.projId) {
          v.active = false;
          v.object.visible = false;
          continue;
        }
        // True position this frame.
        const x = p.prev.x + (p.pos.x - p.prev.x) * alpha;
        const y = p.prev.y + (p.pos.y - p.prev.y) * alpha;
        const z = p.prev.z + (p.pos.z - p.prev.z) * alpha;
        const travelled = Math.hypot(x - v.sx, y - v.sy, z - v.sz);
        const k = 1 - smooth(travelled / BLEND_DISTANCE[v.weapon]);
        const vx = x + v.ox * k;
        const vy = y + v.oy * k;
        const vz = z + v.oz * k;
        v.object.position.set(vx, vy, vz);
        v.object.visible = true;

        if (v.weapon === W_ROCKET) {
          v1.set(vx + p.vel.x, vy + p.vel.y, vz + p.vel.z);
          v.object.lookAt(v1);
          v.spin += dt * 9;
          v.object.rotateZ(v.spin);
          fx.frameLight(vx, vy, vz, 1.5, 0.8, 0.3, 8);
          // Leave exhaust puffs at even spacing along the path.
          const spacing = 0.4;
          let dx = vx - v.tx;
          let dy = vy - v.ty;
          let dz = vz - v.tz;
          let d = Math.hypot(dx, dy, dz);
          let guard = 0;
          while (d >= spacing && guard++ < 12) {
            v.tx += (dx / d) * spacing;
            v.ty += (dy / d) * spacing;
            v.tz += (dz / d) * spacing;
            fx.rocketTrail(v.tx, v.ty, v.tz);
            dx = vx - v.tx;
            dy = vy - v.ty;
            dz = vz - v.tz;
            d = Math.hypot(dx, dy, dz);
          }
        } else {
          fx.frameLight(vx, vy, vz, 0.16, 0.55, 0.7, 3.5);
          const spacing = 0.9;
          let dx = vx - v.tx;
          let dy = vy - v.ty;
          let dz = vz - v.tz;
          let d = Math.hypot(dx, dy, dz);
          let guard = 0;
          while (d >= spacing && guard++ < 6) {
            v.tx += (dx / d) * spacing;
            v.ty += (dy / d) * spacing;
            v.tz += (dz / d) * spacing;
            fx.orbTrail(v.tx, v.ty, v.tz);
            dx = vx - v.tx;
            dy = vy - v.ty;
            dz = vz - v.tz;
            d = Math.hypot(dx, dy, dz);
          }
        }
      }
    }

    for (const b of this.beams) {
      if (!b.active) continue;
      let strength = 1;
      if (b.fade < 0) {
        const p = b.proj;
        if (!p || !p.active || p.id !== b.projId) {
          b.fade = 0;
          b.proj = null;
          b.head.visible = false;
        } else {
          b.ex = p.prev.x + (p.pos.x - p.prev.x) * alpha;
          b.ey = p.prev.y + (p.pos.y - p.prev.y) * alpha;
          b.ez = p.prev.z + (p.pos.z - p.prev.z) * alpha;
          b.head.position.set(b.ex, b.ey, b.ez);
          b.head.visible = true;
          fx.frameLight(b.ex, b.ey, b.ez, 1.3, 0.35, 1.2, 8);
        }
      }
      if (b.fade >= 0) {
        b.fade += dt;
        strength = 1 - b.fade / BEAM_FADE;
        if (strength <= 0) {
          b.active = false;
          b.glow.visible = false;
          b.core.visible = false;
          b.head.visible = false;
          continue;
        }
      }
      // Stretch the unit cylinders from start to end.
      v1.set(b.ex - b.sx, b.ey - b.sy, b.ez - b.sz);
      const len = v1.length();
      if (len < 0.05) {
        b.glow.visible = false;
        b.core.visible = false;
        continue;
      }
      v1.multiplyScalar(1 / len);
      v2.set((b.sx + b.ex) / 2, (b.sy + b.ey) / 2, (b.sz + b.ez) / 2);
      for (const m of [b.glow, b.core]) {
        m.position.copy(v2);
        m.quaternion.setFromUnitVectors(Y_AXIS, v1);
        m.visible = true;
      }
      // The trail thins and dims as it fades.
      const s = strength * strength;
      b.glow.scale.set(0.075 * (0.4 + 0.6 * strength), len, 0.075 * (0.4 + 0.6 * strength));
      b.core.scale.set(0.022 * strength, len, 0.022 * strength);
      b.glowMat.opacity = 0.55 * s;
      b.coreMat.opacity = s;
    }
  }
}
