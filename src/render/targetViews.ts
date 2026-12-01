// Targets are orbs of light: a bright core, a coloured halo, and a pool of
// their own light on the ground beneath them (which is also what tells you
// how high one is). The colour says how it moves. This is the look other
// players will have, too.
//
// Every glow goes through the shared sprite batch, every pool through one
// instanced mesh and every health bar through another, so thirty orbs cost
// three draw calls, not a hundred.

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
}

const BAR_VERT = /* glsl */ `
attribute vec3 iCentre;
attribute vec3 iSize; // width, height, and how far the rectangle is shifted sideways
attribute vec4 iColor;
varying vec4 vColor;
void main() {
  vColor = iColor;
  vec4 mv = viewMatrix * vec4(iCentre, 1.0);
  mv.xy += position.xy * iSize.xy + vec2(iSize.z, 0.0);
  gl_Position = projectionMatrix * mv;
}
`;

const BAR_FRAG = /* glsl */ `
varying vec4 vColor;
void main() {
  gl_FragColor = vColor;
}
`;

/** Flat rectangles facing the camera, all in one draw call: the health bars. */
class BarBatch {
  readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly centres: THREE.InstancedBufferAttribute;
  private readonly sizes: THREE.InstancedBufferAttribute;
  private readonly colors: THREE.InstancedBufferAttribute;
  private readonly max: number;
  private count = 0;

  constructor(max: number) {
    this.max = max;
    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.getAttribute('position'));
    this.centres = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.sizes = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.colors = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    for (const a of [this.centres, this.sizes, this.colors]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iCentre', this.centres);
    geo.setAttribute('iSize', this.sizes);
    geo.setAttribute('iColor', this.colors);
    geo.instanceCount = 0;
    this.geometry = geo;
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({ vertexShader: BAR_VERT, fragmentShader: BAR_FRAG, transparent: true, depthWrite: false }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 30;
    this.mesh.visible = false;
    this.mesh.name = 'bars';
  }

  begin(): void {
    this.count = 0;
  }

  add(x: number, y: number, z: number, width: number, height: number, shift: number, r: number, g: number, b: number, a: number): void {
    if (this.count >= this.max) return;
    const i = this.count++;
    const c = this.centres.array as Float32Array;
    const s = this.sizes.array as Float32Array;
    const col = this.colors.array as Float32Array;
    c[i * 3] = x;
    c[i * 3 + 1] = y;
    c[i * 3 + 2] = z;
    s[i * 3] = width;
    s[i * 3 + 1] = height;
    s[i * 3 + 2] = shift;
    col[i * 4] = r;
    col[i * 4 + 1] = g;
    col[i * 4 + 2] = b;
    col[i * 4 + 3] = a;
  }

  dispose(): void {
    this.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }

  end(): void {
    this.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.centres.needsUpdate = true;
      this.sizes.needsUpdate = true;
      this.colors.needsUpdate = true;
    }
  }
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
  private readonly bars: BarBatch;
  /** Distance over which haze dims far-off orbs. */
  private readonly hazeDistance: number;

  constructor(scene: THREE.Scene, world: World, glowTex: THREE.Texture, glows: ParticleSystem, hazeDistance: number) {
    this.scene = scene;
    this.glows = glows;
    this.hazeDistance = hazeDistance;

    for (const t of world.targets) {
      const hex = KIND_COLORS[styleOf(t)];
      this.views.push({
        color: new THREE.Color(hex),
        r: ((hex >> 16) & 255) / 255,
        g: ((hex >> 8) & 255) / 255,
        b: (hex & 255) / 255,
        flash: 0,
        phase: t.id * 1.7,
      });
    }
    // A backing and a fill for each target, should they all be hurt at once.
    this.bars = new BarBatch(Math.max(2, world.targets.length * 2));
    scene.add(this.bars.mesh);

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
    this.scene.remove(this.bars.mesh, this.pools);
    this.bars.dispose();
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
    const bars = this.bars;
    bars.begin();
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
      // A soft aura and halo of its colour, and in the middle the orb itself:
      // a solid ball exactly the size of what a shot has to hit, which flares white when one does.
      glows.sprite(x, y, z, Math.max(R * 7, dist * 0.024) * breathe, v.r, v.g, v.b, (0.26 + f * 0.3) * haze);
      glows.sprite(x, y, z, Math.max(R * 4.4, dist * 0.012) * breathe * (1 + f * 0.5), v.r, v.g, v.b, 0.9 * haze);
      glows.disc(x, y, z, Math.max(R * 2, dist * 0.006) * (1 + f * 0.15), v.r + (1 - v.r) * f, v.g + (1 - v.g) * f, v.b + (1 - v.b) * f, haze);

      // Health bar, only while damaged: a dark backing, and a fill that
      // shrinks towards its left end and turns from green to red. (A bot
      // whose maximum has grown, but which nobody has touched, is not damaged.)
      const frac = t.health / t.maxHealth;
      if (frac < 0.995 && t.lastHitTime >= t.spawnTime) {
        const bw = Math.max(1.1, t.radius * 2.2, dist * 0.02);
        const bh = bw * 0.11;
        const by = y + t.radius + Math.max(0.45, dist * 0.008);
        bars.add(x, by, z, bw, bh, 0, 0.063, 0.071, 0.086, 0.75);
        // (The batch writes colours straight to the screen, so it is given display values.)
        tint.setHSL(0.33 * frac, 0.9, 0.55).convertLinearToSRGB();
        bars.add(x, by, z, bw * frac, bh * 0.7, -bw * (1 - frac) * 0.5, tint.r, tint.g, tint.b, 1);
      }

      // Pool of light on the sand underneath.
      world.terrain.sample(x, z, surf);
      const height = y - surf.y - t.radius;
      if (height < 26 && surf.ny > 0.3) {
        const k = Math.max(0, 1 - height / 26);
        const strength = (0.5 * k * k + f * 0.25) * haze;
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

    bars.end();
    this.pools.count = pools;
    this.pools.instanceMatrix.needsUpdate = true;
    this.pools.instanceColor!.needsUpdate = true;
  }
}
