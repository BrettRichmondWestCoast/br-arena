// Targets are orbs of light: a bright core, a coloured halo, and a pool of
// their own light on the ground beneath them (which is also what tells you
// how high one is). The colour says how it moves. This is the look other
// players will have, too.
//
// Every glow goes through the shared sprite batch and every pool through one
// instanced mesh, so thirty orbs cost two draw calls, not a hundred.

import * as THREE from 'three';
import { MASK_SHOT, Trace } from '../sim/collision';
import type { Target } from '../sim/targets';
import { vec3 } from '../sim/vec';
import type { World } from '../sim/world';
import type { ParticleSystem } from './particles';

const KIND_COLORS: Record<string, number> = {
  strafer: 0xff5a48,
  floater: 0xffc234,
  hopper: 0x62e268,
  sentry: 0x4fa8ff,
  heavy: 0xb980ff,
  skier: 0xff3d78,
};

interface TView {
  color: THREE.Color;
  /** The colour as plain display-space components, for the sprite batch. */
  r: number;
  g: number;
  b: number;
  barBack: THREE.Sprite;
  barFill: THREE.Sprite;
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
const position = new THREE.Vector3();
const scale = new THREE.Vector3();
const quat = new THREE.Quaternion();
const matrix = new THREE.Matrix4();
const tint = new THREE.Color();
const Z_AXIS = new THREE.Vector3(0, 0, 1);

function styleOf(t: Target): string {
  return t.kind === 'floater' && t.radius > 1 ? 'heavy' : t.kind;
}

export class TargetViews {
  private readonly views: TView[] = [];
  private readonly glows: ParticleSystem;
  private readonly pools: THREE.InstancedMesh;
  /** Distance over which haze dims far-off orbs; Infinity where the air is clear. */
  private readonly hazeDistance: number;

  constructor(scene: THREE.Scene, world: World, glowTex: THREE.Texture, glows: ParticleSystem, hazeDistance = Infinity) {
    this.glows = glows;
    this.hazeDistance = hazeDistance;

    for (const t of world.targets) {
      const hex = KIND_COLORS[styleOf(t)];
      const barBack = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x101216, opacity: 0.75, transparent: true, depthWrite: false }));
      const barFill = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x6dff7a, depthWrite: false, transparent: true }));
      barBack.center.set(0, 0.5);
      barFill.center.set(0, 0.5);
      barBack.renderOrder = 30;
      barFill.renderOrder = 31;
      barBack.visible = false;
      barFill.visible = false;
      scene.add(barBack, barFill);
      this.views.push({
        color: new THREE.Color(hex),
        r: ((hex >> 16) & 255) / 255,
        g: ((hex >> 8) & 255) / 255,
        b: (hex & 255) / 255,
        barBack,
        barFill,
        flash: 0,
        phase: t.id * 1.7,
      });
    }

    this.pools = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: glowTex,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      }),
      Math.max(1, world.targets.length),
    );
    this.pools.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pools.setColorAt(0, tint.set(0x000000)); // allocates the per-instance colours
    this.pools.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.pools.count = 0;
    this.pools.frustumCulled = false;
    this.pools.renderOrder = 4;
    scene.add(this.pools);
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
    const glows = this.glows;
    let pools = 0;

    for (let i = 0; i < world.targets.length; i++) {
      const t = world.targets[i];
      const v = this.views[i];
      if (!t.alive) {
        v.barBack.visible = false;
        v.barFill.visible = false;
        v.flash = 0;
        continue;
      }
      const x = t.prev.x + (t.pos.x - t.prev.x) * alpha;
      const y = t.prev.y + (t.pos.y - t.prev.y) * alpha;
      const z = t.prev.z + (t.pos.z - t.prev.z) * alpha;

      // Swell into existence with a little overshoot.
      const age = (time - t.spawnTime) / 0.3;
      let s = 1;
      if (age < 1) {
        const k = age - 1;
        s = Math.max(0.01, 1 + 2.2 * k * k * k + 1.2 * k * k);
      }
      if (v.flash > 0) v.flash = Math.max(0, v.flash - dt * 8);
      const f = v.flash;
      const breathe = 1 + Math.sin(time * 3.1 + v.phase) * 0.05;

      const dist = Math.hypot(x - camPos.x, y - camPos.y, z - camPos.z);
      // Far-off orbs dim into the haze but never shrink to nothing: they are what you navigate by.
      const haze = Number.isFinite(this.hazeDistance) ? Math.exp(-Math.pow(dist / this.hazeDistance, 1.5)) : 1;
      const R = t.radius * s;
      // Aura, halo, then a near-white core that flares on a hit.
      glows.sprite(x, y, z, Math.max(R * 9, dist * 0.024) * breathe, v.r, v.g, v.b, (0.26 + f * 0.3) * haze);
      glows.sprite(x, y, z, Math.max(R * 4.6, dist * 0.012) * breathe * (1 + f * 0.5), v.r, v.g, v.b, 0.95 * haze);
      const w = 0.72 + 0.28 * f;
      glows.sprite(x, y, z, Math.max(R * 2.5, dist * 0.006) * (1 + f * 0.15), v.r + (1 - v.r) * w, v.g + (1 - v.g) * w, v.b + (1 - v.b) * w, haze);

      // Health bar, only while damaged.
      const frac = t.health / t.maxHealth;
      const showBar = frac < 1;
      v.barBack.visible = showBar;
      v.barFill.visible = showBar;
      if (showBar) {
        const bw = Math.max(1.1, t.radius * 2.2, dist * 0.02);
        const bh = bw * 0.11;
        const by = t.radius + Math.max(0.45, dist * 0.008);
        v.barBack.position.set(x - right.x * bw * 0.5, y + by, z - right.z * bw * 0.5);
        v.barBack.scale.set(bw, bh, 1);
        v.barFill.position.copy(v.barBack.position);
        v.barFill.scale.set(Math.max(0.001, bw * frac), bh * 0.7, 1);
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
        const strength = (0.5 * k * k + f * 0.25) * haze;
        if (strength > 0.01) {
          position.set(tr.endpos.x + tr.normal.x * 0.12, tr.endpos.y + tr.normal.y * 0.12, tr.endpos.z + tr.normal.z * 0.12);
          quat.setFromUnitVectors(Z_AXIS, normal.set(tr.normal.x, tr.normal.y, tr.normal.z));
          const size = t.radius * (5 + height * 0.45) * s;
          scale.set(size, size, 1);
          this.pools.setMatrixAt(pools, matrix.compose(position, quat, scale));
          // Additive, so dimming the colour is the same as lowering opacity.
          this.pools.setColorAt(pools, tint.copy(v.color).multiplyScalar(strength));
          pools++;
        }
      }
    }

    this.pools.count = pools;
    this.pools.instanceMatrix.needsUpdate = true;
    this.pools.instanceColor!.needsUpdate = true;
  }
}
