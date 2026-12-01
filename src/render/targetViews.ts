// Targets are orbs of light: a bright core, a coloured halo, and a pool of
// their own light on the ground beneath them (which is also what tells you
// how high one is). The colour says how it moves. This is the look other
// players will have, too.

import * as THREE from 'three';
import { MASK_SHOT, Trace } from '../sim/collision';
import type { Target } from '../sim/targets';
import { vec3 } from '../sim/vec';
import type { World } from '../sim/world';

const KIND_COLORS: Record<string, number> = {
  strafer: 0xff5a48,
  floater: 0xffc234,
  hopper: 0x62e268,
  sentry: 0x4fa8ff,
  heavy: 0xb980ff,
  skier: 0xff3d78,
};

interface TView {
  root: THREE.Group;
  core: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  halo: THREE.Sprite;
  haloMat: THREE.SpriteMaterial;
  aura: THREE.Sprite;
  auraMat: THREE.SpriteMaterial;
  pool: THREE.Mesh;
  poolMat: THREE.MeshBasicMaterial;
  barBack: THREE.Sprite;
  barFill: THREE.Sprite;
  color: THREE.Color;
  coreColor: THREE.Color;
  /** 1 right after a hit, decaying to 0. */
  flash: number;
  phase: number;
}

const tr = new Trace();
const from = vec3();
const to = vec3();
const right = new THREE.Vector3();
const camPos = new THREE.Vector3();
const normal = new THREE.Vector3();
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const white = new THREE.Color(0xffffff);

function styleOf(t: Target): string {
  return t.kind === 'floater' && t.radius > 1 ? 'heavy' : t.kind;
}

export class TargetViews {
  private readonly views: TView[] = [];
  /** Distance over which haze dims far-off orbs; Infinity where the air is clear. */
  private readonly hazeDistance: number;

  constructor(scene: THREE.Scene, world: World, glowTex: THREE.Texture, hazeDistance = Infinity) {
    this.hazeDistance = hazeDistance;
    const geo = new THREE.SphereGeometry(1, 20, 14);
    const poolGeo = new THREE.PlaneGeometry(1, 1);

    for (const t of world.targets) {
      const color = new THREE.Color(KIND_COLORS[styleOf(t)]);
      const coreColor = color.clone().lerp(white, 0.72);
      const coreMat = new THREE.MeshBasicMaterial({ color: coreColor });
      const core = new THREE.Mesh(geo, coreMat);
      const root = new THREE.Group();
      root.add(core);

      const sprite = (opacity: number, order: number): [THREE.Sprite, THREE.SpriteMaterial] => {
        const mat = new THREE.SpriteMaterial({
          map: glowTex,
          color,
          opacity,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          transparent: true,
        });
        const s = new THREE.Sprite(mat);
        s.renderOrder = order;
        root.add(s);
        return [s, mat];
      };
      const [halo, haloMat] = sprite(0.95, 12);
      const [aura, auraMat] = sprite(0.3, 11);

      const barBack = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x101216, opacity: 0.75, transparent: true, depthWrite: false }));
      const barFill = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x6dff7a, depthWrite: false, transparent: true }));
      barBack.center.set(0, 0.5);
      barFill.center.set(0, 0.5);
      barBack.renderOrder = 30;
      barFill.renderOrder = 31;
      root.add(barBack, barFill);
      scene.add(root);

      const poolMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        color,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      });
      const pool = new THREE.Mesh(poolGeo, poolMat);
      pool.renderOrder = 4;
      scene.add(pool);

      this.views.push({
        root,
        core,
        coreMat,
        halo,
        haloMat,
        aura,
        auraMat,
        pool,
        poolMat,
        barBack,
        barFill,
        color,
        coreColor,
        flash: 0,
        phase: t.id * 1.7,
      });
    }
  }

  colorOf(id: number): THREE.Color {
    return this.views[id].color;
  }

  onHit(id: number): void {
    this.views[id].flash = 1;
  }

  update(world: World, alpha: number, dt: number, camera: THREE.Camera): void {
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    camPos.setFromMatrixPosition(camera.matrixWorld);
    const time = world.time;

    for (let i = 0; i < world.targets.length; i++) {
      const t = world.targets[i];
      const v = this.views[i];
      if (!t.alive) {
        v.root.visible = false;
        v.pool.visible = false;
        v.flash = 0;
        continue;
      }
      const x = t.prev.x + (t.pos.x - t.prev.x) * alpha;
      const y = t.prev.y + (t.pos.y - t.prev.y) * alpha;
      const z = t.prev.z + (t.pos.z - t.prev.z) * alpha;
      v.root.visible = true;
      v.root.position.set(x, y, z);

      // Swell into existence with a little overshoot.
      const age = (time - t.spawnTime) / 0.3;
      let s = 1;
      if (age < 1) {
        const k = age - 1;
        s = Math.max(0.01, 1 + 2.2 * k * k * k + 1.2 * k * k);
      }
      if (v.flash > 0) v.flash = Math.max(0, v.flash - dt * 8);
      const breathe = 1 + Math.sin(time * 3.1 + v.phase) * 0.05;

      // Hit: the core goes white and the halo flares.
      v.coreMat.color.copy(v.coreColor).lerp(white, v.flash);
      v.core.scale.setScalar(t.radius * 0.62 * s * (1 + v.flash * 0.12));

      const dist = Math.hypot(x - camPos.x, y - camPos.y, z - camPos.z);
      // Far-off orbs dim into the haze but never shrink to nothing: they are what you navigate by.
      const haze = Number.isFinite(this.hazeDistance) ? Math.exp(-Math.pow(dist / this.hazeDistance, 1.5)) : 1;
      const haloSize = Math.max(t.radius * 3.6, dist * 0.011) * s * breathe * (1 + v.flash * 0.5);
      v.halo.scale.setScalar(haloSize);
      v.haloMat.opacity = 0.95 * haze;
      v.aura.scale.setScalar(Math.max(t.radius * 8, dist * 0.022) * s * breathe);
      v.auraMat.opacity = (0.28 + v.flash * 0.3) * haze;

      // Health bar, only while damaged.
      const frac = t.health / t.maxHealth;
      const showBar = frac < 1;
      v.barBack.visible = showBar;
      v.barFill.visible = showBar;
      if (showBar) {
        const w = Math.max(1.1, t.radius * 2.2, dist * 0.02);
        const h = w * 0.11;
        const by = t.radius + Math.max(0.45, dist * 0.008);
        v.barBack.position.set(-right.x * w * 0.5, by, -right.z * w * 0.5);
        v.barBack.scale.set(w, h, 1);
        v.barFill.position.copy(v.barBack.position);
        v.barFill.scale.set(Math.max(0.001, w * frac), h * 0.7, 1);
        (v.barFill.material as THREE.SpriteMaterial).color.setHSL(0.33 * frac, 0.9, 0.55);
      }

      // Pool of light on whatever is underneath.
      from.x = x;
      from.y = y;
      from.z = z;
      to.x = x;
      to.y = y - 60;
      to.z = z;
      world.col.traceRay(tr, from, to, MASK_SHOT);
      if (tr.fraction < 1 && tr.normal.y > 0.3) {
        const height = y - tr.endpos.y - t.radius;
        const k = Math.max(0, 1 - height / 26);
        v.pool.visible = k > 0.02;
        v.pool.position.set(
          tr.endpos.x + tr.normal.x * 0.12,
          tr.endpos.y + tr.normal.y * 0.12,
          tr.endpos.z + tr.normal.z * 0.12,
        );
        v.pool.quaternion.setFromUnitVectors(Z_AXIS, normal.set(tr.normal.x, tr.normal.y, tr.normal.z));
        v.pool.scale.setScalar(t.radius * (5 + height * 0.45) * s);
        v.poolMat.opacity = (0.5 * k * k + v.flash * 0.25) * haze;
      } else {
        v.pool.visible = false;
      }
    }
  }
}
