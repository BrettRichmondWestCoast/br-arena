// Target spheres: bright, evenly lit and colour-coded by behaviour so they
// read clearly against the level at any distance. Each gets a rolling spin, a
// blob shadow (which is what tells you how high it is), a health bar when
// damaged, and hit / spawn / pop feedback.

import * as THREE from 'three';
import { MASK_SHOT, Trace } from '../sim/collision';
import type { Target } from '../sim/targets';
import { vec3 } from '../sim/vec';
import type { World } from '../sim/world';
import { createTargetTexture } from './textures';

const KIND_COLORS: Record<string, number> = {
  strafer: 0xff5a48,
  floater: 0xffc234,
  hopper: 0x62e268,
  sentry: 0x4fa8ff,
  heavy: 0xb980ff,
};

interface TView {
  root: THREE.Group;
  ball: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
  shadow: THREE.Mesh;
  shadowMat: THREE.MeshBasicMaterial;
  barBack: THREE.Sprite;
  barFill: THREE.Sprite;
  color: THREE.Color;
  /** 1 right after a hit, decaying to 0. */
  flash: number;
  wasAlive: boolean;
}

const tr = new Trace();
const from = vec3();
const to = vec3();
const axis = new THREE.Vector3();
const right = new THREE.Vector3();
const white = new THREE.Color(0xffffff);

function styleOf(t: Target): string {
  return t.kind === 'floater' && t.radius > 1 ? 'heavy' : t.kind;
}

export class TargetViews {
  private readonly views: TView[] = [];

  constructor(scene: THREE.Scene, world: World, glowTex: THREE.Texture) {
    const geo = new THREE.SphereGeometry(1, 28, 18);
    const shadowGeo = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2);
    const skins = new Map<string, THREE.Texture>();

    for (const t of world.targets) {
      const style = styleOf(t);
      const color = new THREE.Color(KIND_COLORS[style]);
      let skin = skins.get(style);
      if (!skin) {
        skin = createTargetTexture(`#${color.getHexString()}`);
        skins.set(style, skin);
      }
      const material = new THREE.MeshLambertMaterial({ map: skin, emissive: 0x000000 });
      const ball = new THREE.Mesh(geo, material);
      ball.scale.setScalar(t.radius);
      const root = new THREE.Group();
      root.add(ball);

      const barBack = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x101216, opacity: 0.75, transparent: true, depthWrite: false }));
      const barFill = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x6dff7a, depthWrite: false, transparent: true }));
      barBack.center.set(0, 0.5);
      barFill.center.set(0, 0.5);
      barBack.renderOrder = 30;
      barFill.renderOrder = 31;
      root.add(barBack, barFill);
      scene.add(root);

      const shadowMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0x000000,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      });
      const shadow = new THREE.Mesh(shadowGeo, shadowMat);
      shadow.renderOrder = 4;
      scene.add(shadow);

      this.views.push({ root, ball, material, shadow, shadowMat, barBack, barFill, color, flash: 0, wasAlive: true });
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
    const time = world.time;

    for (let i = 0; i < world.targets.length; i++) {
      const t = world.targets[i];
      const v = this.views[i];
      if (!t.alive) {
        v.root.visible = false;
        v.shadow.visible = false;
        v.wasAlive = false;
        continue;
      }
      const x = t.prev.x + (t.pos.x - t.prev.x) * alpha;
      const y = t.prev.y + (t.pos.y - t.prev.y) * alpha;
      const z = t.prev.z + (t.pos.z - t.prev.z) * alpha;
      v.root.visible = true;
      v.root.position.set(x, y, z);
      if (!v.wasAlive) {
        v.wasAlive = true;
        v.flash = 0;
      }

      // Pop in with a little overshoot.
      const age = (time - t.spawnTime) / 0.3;
      let s = 1;
      if (age < 1) {
        const k = age - 1;
        s = Math.max(0.01, 1 + 2.2 * k * k * k + 1.2 * k * k);
      }
      // Hit: brief white flash and a squeeze.
      if (v.flash > 0) {
        v.flash = Math.max(0, v.flash - dt * 7);
        s *= 1 - 0.1 * v.flash;
      }
      v.material.emissive.copy(white).multiplyScalar(v.flash * 0.85);
      v.ball.scale.setScalar(t.radius * s);

      // Roll in the direction of travel.
      const hs = Math.hypot(t.vel.x, t.vel.z);
      if (hs > 0.05) {
        axis.set(t.vel.z / hs, 0, -t.vel.x / hs);
        v.ball.rotateOnWorldAxis(axis, (hs * dt) / t.radius);
      } else {
        v.ball.rotateOnWorldAxis(axis.set(0, 1, 0), dt * 0.6);
      }

      // Health bar, only while damaged.
      const frac = t.health / t.maxHealth;
      const showBar = frac < 1;
      v.barBack.visible = showBar;
      v.barFill.visible = showBar;
      if (showBar) {
        const w = Math.max(1.1, t.radius * 2.2);
        const h = 0.13;
        const by = t.radius + 0.38;
        v.barBack.position.set(-right.x * w * 0.5, by, -right.z * w * 0.5);
        v.barBack.scale.set(w, h, 1);
        v.barFill.position.copy(v.barBack.position);
        v.barFill.scale.set(Math.max(0.001, w * frac), h * 0.7, 1);
        (v.barFill.material as THREE.SpriteMaterial).color.setHSL(0.33 * frac, 0.9, 0.55);
      }

      // Blob shadow on whatever is underneath.
      from.x = x;
      from.y = y;
      from.z = z;
      to.x = x;
      to.y = y - 40;
      to.z = z;
      world.col.traceRay(tr, from, to, MASK_SHOT);
      if (tr.fraction < 1 && tr.normal.y > 0.5) {
        const height = y - tr.endpos.y - t.radius;
        const k = Math.max(0, 1 - height / 22);
        v.shadow.visible = k > 0.02;
        v.shadow.position.set(x, tr.endpos.y + 0.03, z);
        v.shadow.scale.setScalar(t.radius * (1.5 + height * 0.06) * s);
        v.shadowMat.opacity = 0.75 * k;
      } else {
        v.shadow.visible = false;
      }
    }
  }
}
