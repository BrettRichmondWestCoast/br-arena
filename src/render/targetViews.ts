// Targets are orbs of light: a bright core, a coloured halo, and a pool of
// their own light on the ground beneath them (which is also what tells you
// how high one is). The colour says how it moves. This is the look other
// players will have, too.
//
// How bright one is says how much health it has; there are no health bars.
//
// Every glow goes through the shared sprite batch and every pool through one
// instanced mesh, so thirty orbs cost two draw calls, not a hundred.

import * as THREE from 'three';
import type { Target } from '../sim/targets';
import type { SurfaceSample } from '../sim/terrain';
import type { World } from '../sim/world';
import type { ParticleSystem } from './particles';

const KIND_COLORS: Record<string, number> = {
  floater: 0xffc234,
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
  /** 1 right after a hit, decaying to 0. */
  flash: number;
  phase: number;
  /** Which polygon its body is (see SHAPES), or -1 for a plain round orb. */
  shape: number;
}

const surf: SurfaceSample = { y: 0, nx: 0, ny: 1, nz: 0 };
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
  private readonly scene: THREE.Scene;
  private readonly glows: ParticleSystem;
  private readonly pools: THREE.InstancedMesh;
  /** Distance over which haze dims far-off orbs. */
  private readonly hazeDistance: number;

  /** `looks` gives each player among the targets (by id) their own colour and shape; the rest are coloured by kind. */
  constructor(
    scene: THREE.Scene,
    world: World,
    glowTex: THREE.Texture,
    glows: ParticleSystem,
    hazeDistance: number,
    looks: ReadonlyMap<number, { color: number; shape: number }>,
  ) {
    this.scene = scene;
    this.glows = glows;
    this.hazeDistance = hazeDistance;

    for (const t of world.targets) {
      const look = looks.get(t.id);
      const hex = look ? look.color : KIND_COLORS[styleOf(t)];
      this.views.push({
        color: new THREE.Color(hex),
        r: ((hex >> 16) & 255) / 255,
        g: ((hex >> 8) & 255) / 255,
        b: (hex & 255) / 255,
        flash: 0,
        phase: t.id * 1.7,
        shape: look ? look.shape : -1,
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

  /** Take everything this put in the scene back out (a new match gets views of its own). */
  dispose(): void {
    this.scene.remove(this.pools);
    this.pools.geometry.dispose();
    (this.pools.material as THREE.Material).dispose();
    this.pools.dispose();
  }

  colorOf(id: number): THREE.Color {
    return this.views[id].color;
  }

  onHit(id: number): void {
    this.views[id].flash = 1;
  }

  update(world: World, alpha: number, dt: number, camera: THREE.Camera): void {
    camPos.setFromMatrixPosition(camera.matrixWorld);
    const time = world.time;
    const glows = this.glows;
    let pools = 0;

    for (let i = 0; i < world.targets.length; i++) {
      const t = world.targets[i];
      const v = this.views[i];
      if (!t.alive) {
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
      const haze = Math.exp(-Math.pow(dist / this.hazeDistance, 1.5));
      const R = t.radius * s;
      // How bright an orb is says how much health it has left: a dim one is
      // nearly gone. And one whose maximum has grown past the usual, from
      // the damage it has done, glows further out than the others do.
      const full = t.def.health;
      const hp = Math.min(1, Math.max(0, t.health / full));
      const lit = (0.16 + 0.84 * hp) * haze;
      const reach = 1 + Math.max(0, t.maxHealth / full - 1) * 2;
      // A soft aura and halo of its colour, and in the middle the orb itself:
      // a solid ball exactly the size of what a shot has to hit, which flares white when one does.
      glows.sprite(x, y, z, Math.max(R * 7, dist * 0.024) * breathe * reach, v.r, v.g, v.b, (0.26 * hp + f * 0.3) * haze);
      glows.sprite(x, y, z, Math.max(R * 4.4, dist * 0.012) * breathe * (1 + f * 0.5) * reach, v.r, v.g, v.b, 0.9 * lit);
      const k = 0.35 + 0.65 * hp;
      const br = v.r * k + (1 - v.r * k) * f;
      const bg = v.g * k + (1 - v.g * k) * f;
      const bb = v.b * k + (1 - v.b * k) * f;
      const size = Math.max(R * 2, dist * 0.006) * (1 + f * 0.15);
      // Players are polygons, each their own; everything else is round. (A
      // polygon is drawn a little over size, so that it covers what a shot has to hit.)
      if (v.shape >= 0) glows.poly(x, y, z, size * 1.22, br, bg, bb, haze * (0.45 + 0.55 * hp), v.shape);
      else glows.disc(x, y, z, size, br, bg, bb, haze * (0.45 + 0.55 * hp));

      // Double damage shows: a ring of gold standing off from the orb, turning slowly brighter and dimmer.
      if (t.damageUntil > time) {
        const size = Math.max(R * 3.6, dist * 0.011);
        glows.ring(x, y, z, size, 1.0, 0.82, 0.25, (0.75 + 0.25 * Math.sin(time * 9)) * haze);
      }

      // Pool of light on the sand underneath.
      world.terrain.sample(x, z, surf);
      const height = y - surf.y - t.radius;
      if (height < 26 && surf.ny > 0.3) {
        const k = Math.max(0, 1 - height / 26);
        const strength = (0.5 * k * k * (0.2 + 0.8 * hp) + f * 0.25) * haze;
        if (strength > 0.01) {
          position.set(x + surf.nx * 0.12, surf.y + surf.ny * 0.12, z + surf.nz * 0.12);
          quat.setFromUnitVectors(Z_AXIS, normal.set(surf.nx, surf.ny, surf.nz));
          const size = t.radius * (5 + Math.max(0, height) * 0.45) * s;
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
