// What projectiles look like. The simulation's projectiles always travel the
// exact line from the eye through the crosshair; here the player's own are
// drawn starting at the weapon mote and eased onto that true line over the
// first few metres, so shots look like they leave the weapon but land on the
// crosshair.
//
// Every shot is a ball of light: a halo and a white-hot core in the shared
// sprite batch, a light on the sand beneath it, and a wake. The lance bolt is
// fast enough to need a comet tail as well, drawn as a camera-facing ribbon;
// all the tails on screen are one instanced draw call. Shots fired at you are
// the same shapes in red.

import * as THREE from 'three';
import { W_LASER, W_ORB, W_ROCKET, type WeaponId } from '../sim/types';
import type { Projectile, World } from '../sim/world';
import type { Effects } from './effects';

type RGB = readonly [number, number, number];

interface Look {
  halo: RGB;
  haloAlpha: number;
  /** Halo and core diameters in metres, and the smallest they may appear (as a fraction of distance). */
  haloSize: number;
  haloMin: number;
  core: RGB;
  coreSize: number;
  coreMin: number;
  /** Light thrown on the ground. */
  light: RGB;
  lightRadius: number;
  /** Distance over which a shot of yours eases from the mote onto its true path. */
  blend: number;
  /** Wake: metres between motes. */
  wake: number;
  /** Comet tail length in seconds of flight (0 for none), and its colour. */
  tail: number;
}

const LOOKS: Record<number, Look> = {
  [W_ROCKET]: {
    halo: [1.0, 0.6, 0.22],
    haloAlpha: 0.85,
    haloSize: 3.0,
    haloMin: 0.014,
    core: [1.0, 0.95, 0.8],
    coreSize: 1.15,
    coreMin: 0.006,
    light: [1.7, 1.0, 0.42],
    lightRadius: 11,
    blend: 12,
    wake: 0.5,
    tail: 0,
  },
  [W_ORB]: {
    halo: [0.2, 0.85, 1.0],
    haloAlpha: 0.9,
    haloSize: 1.3,
    haloMin: 0.009,
    core: [0.9, 1.0, 1.0],
    coreSize: 0.5,
    coreMin: 0.004,
    light: [0.16, 0.55, 0.7],
    lightRadius: 3.5,
    blend: 16,
    wake: 0.9,
    tail: 0,
  },
  [W_LASER]: {
    halo: [1.0, 0.24, 0.92],
    haloAlpha: 0.95,
    haloSize: 2.2,
    haloMin: 0.014,
    core: [1.0, 0.92, 1.0],
    coreSize: 0.85,
    coreMin: 0.006,
    light: [1.4, 0.36, 1.25],
    lightRadius: 9,
    blend: 30,
    wake: 1.6,
    tail: 0.05,
  },
};

/** Shots fired at you: one hot red, whatever the weapon. */
const HOSTILE = { halo: [1.0, 0.16, 0.28] as RGB, core: [1.0, 0.86, 0.84] as RGB, light: [1.6, 0.3, 0.4] as RGB };
/** The most wake motes one shot may leave in one frame. */
const WAKE_PER_FRAME = 12;

interface View {
  active: boolean;
  weapon: WeaponId;
  hostile: boolean;
  proj: Projectile | null;
  projId: number;
  /** Visual offset from the true path at launch (world space). */
  ox: number;
  oy: number;
  oz: number;
  /** Where the projectile started, to measure distance travelled. */
  sx: number;
  sy: number;
  sz: number;
  /** Last wake emission point. */
  tx: number;
  ty: number;
  tz: number;
  spin: number;
}

/** Half-width of a comet tail at its head, in metres. */
const TAIL_WIDTH = 0.16;
const MAX_TAILS = 24;
const TAIL_SEGMENTS = 6;

const TAIL_VERT = /* glsl */ `
attribute vec3 iStart;
attribute vec3 iEnd;
attribute vec3 iColor;
uniform float minAngle;
uniform float maxAngle;
uniform float halfWidth;
varying float vOffset;
varying float vHalf;
varying float vAlong;
varying vec3 vColor;
void main() {
  float along = position.y + 0.5;
  vec3 a = (viewMatrix * vec4(iStart, 1.0)).xyz;
  vec3 b = (viewMatrix * vec4(iEnd, 1.0)).xyz;
  vec3 p = mix(a, b, along);
  // Perpendicular to the tail and to the line of sight: the ribbon always faces the eye.
  vec3 side = cross(b - a, a);
  float len = length(side);
  side = len > 1e-6 ? side / len : vec3(1.0, 0.0, 0.0);
  // On screen it is never thinner than a few pixels (however far away) nor a
  // fat slab (however close). It narrows to a point at the tail end.
  float dist = length(p);
  float w = clamp(halfWidth, dist * minAngle, dist * maxAngle) * (0.25 + 0.75 * along);
  p += side * (w * position.x);
  // Offset and half-width are both linear across a segment, so their ratio
  // in the fragment shader is the exact position across the ribbon.
  vOffset = w * position.x;
  vHalf = w;
  vAlong = along;
  vColor = iColor;
  gl_Position = projectionMatrix * vec4(p, 1.0);
}
`;

const TAIL_FRAG = /* glsl */ `
varying float vOffset;
varying float vHalf;
varying float vAlong;
varying vec3 vColor;
void main() {
  float x = min(abs(vOffset / max(vHalf, 1e-6)), 1.0);
  float glow = (1.0 - x) * sqrt(1.0 - x);
  float core = 1.0 - smoothstep(0.15, 0.45, x);
  // Brightest at the head, gone by the end.
  float fade = vAlong * vAlong;
  gl_FragColor = vec4(vColor * glow * 0.9 + mix(vColor, vec3(1.0), 0.88) * core, fade);
}
`;

/** Every comet tail on screen, drawn as ribbons in a single call. */
class TailBatch {
  readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly starts: THREE.InstancedBufferAttribute;
  private readonly ends: THREE.InstancedBufferAttribute;
  private readonly colors: THREE.InstancedBufferAttribute;
  private readonly max: number;
  private count = 0;

  constructor(max: number) {
    this.max = max;
    const strip = new THREE.PlaneGeometry(2, 1, 1, TAIL_SEGMENTS);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = strip.index;
    geo.setAttribute('position', strip.getAttribute('position'));
    this.starts = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.ends = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.colors = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    for (const a of [this.starts, this.ends, this.colors]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iStart', this.starts);
    geo.setAttribute('iEnd', this.ends);
    geo.setAttribute('iColor', this.colors);
    geo.instanceCount = 0;
    this.geometry = geo;

    this.mesh = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        uniforms: {
          minAngle: { value: 0.003 },
          maxAngle: { value: 0.012 },
          halfWidth: { value: TAIL_WIDTH },
        },
        vertexShader: TAIL_VERT,
        fragmentShader: TAIL_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 18;
    this.mesh.visible = false;
    this.mesh.name = 'tails';
  }

  begin(): void {
    this.count = 0;
  }

  /** A tail from (sx, sy, sz), its faint end, to the bolt at (ex, ey, ez). */
  add(sx: number, sy: number, sz: number, ex: number, ey: number, ez: number, color: RGB): void {
    if (this.count >= this.max) return;
    const i = this.count++ * 3;
    const s = this.starts.array as Float32Array;
    const e = this.ends.array as Float32Array;
    const c = this.colors.array as Float32Array;
    s[i] = sx;
    s[i + 1] = sy;
    s[i + 2] = sz;
    e[i] = ex;
    e[i + 1] = ey;
    e[i + 2] = ez;
    c[i] = color[0];
    c[i + 1] = color[1];
    c[i + 2] = color[2];
  }

  end(): void {
    this.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.starts.needsUpdate = true;
      this.ends.needsUpdate = true;
      this.colors.needsUpdate = true;
    }
  }
}

function smooth(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

export class ProjectileViews {
  private readonly effects: Effects;
  /** Bookkeeping for each shot being drawn. Nothing here owns anything in the scene. */
  private readonly views: View[] = [];
  private readonly tails = new TailBatch(MAX_TAILS);

  constructor(scene: THREE.Scene, effects: Effects) {
    this.effects = effects;
    scene.add(this.tails.mesh);
  }

  /**
   * Start drawing a newly fired projectile. For the player's own shots `from`
   * is where the weapon mote is on screen, in world space; anyone else's start
   * exactly where the simulation says (pass null).
   */
  spawn(world: World, projId: number, weapon: WeaponId, from: THREE.Vector3 | null, hostile: boolean): void {
    // A point-blank shot can already have hit by the time we hear about it.
    const proj = world.projectiles.find((p) => p.active && p.id === projId);
    if (!proj) return;
    let v = this.views.find((q) => !q.active);
    if (!v) {
      v = { active: false, weapon, hostile, proj: null, projId: 0, ox: 0, oy: 0, oz: 0, sx: 0, sy: 0, sz: 0, tx: 0, ty: 0, tz: 0, spin: 0 };
      this.views.push(v);
    }
    const start = proj.prev;
    v.active = true;
    v.weapon = weapon;
    v.hostile = hostile;
    v.proj = proj;
    v.projId = projId;
    v.ox = from ? from.x - start.x : 0;
    v.oy = from ? from.y - start.y : 0;
    v.oz = from ? from.z - start.z : 0;
    v.sx = start.x;
    v.sy = start.y;
    v.sz = start.z;
    v.tx = start.x + v.ox;
    v.ty = start.y + v.oy;
    v.tz = start.z + v.oz;
    v.spin = 0;
  }

  /** Forget every shot being drawn (the world they belonged to is gone). */
  clear(): void {
    for (const v of this.views) {
      v.active = false;
      v.proj = null;
    }
  }

  /** The projectile hit something or timed out. */
  end(projId: number): void {
    for (const v of this.views) {
      if (v.active && v.projId === projId) {
        v.active = false;
        v.proj = null;
        return;
      }
    }
  }

  /** Submit this frame's shots. `eye` is the camera position. Call before Effects.update(). */
  update(alpha: number, dt: number, eye: THREE.Vector3): void {
    const fx = this.effects;
    const glows = fx.additive;
    const tails = this.tails;
    tails.begin();

    for (const v of this.views) {
      if (!v.active) continue;
      const p = v.proj;
      if (!p || !p.active || p.id !== v.projId) {
        v.active = false;
        continue;
      }
      const look = LOOKS[v.weapon];
      const halo = v.hostile ? HOSTILE.halo : look.halo;
      const core = v.hostile ? HOSTILE.core : look.core;
      const light = v.hostile ? HOSTILE.light : look.light;

      // True position this frame, eased over from where it appeared to leave.
      const x = p.prev.x + (p.pos.x - p.prev.x) * alpha;
      const y = p.prev.y + (p.pos.y - p.prev.y) * alpha;
      const z = p.prev.z + (p.pos.z - p.prev.z) * alpha;
      const travelled = Math.hypot(x - v.sx, y - v.sy, z - v.sz);
      const k = 1 - smooth(travelled / look.blend);
      const vx = x + v.ox * k;
      const vy = y + v.oy * k;
      const vz = z + v.oz * k;

      // The orb. Far-off shots keep a minimum size on screen, so you can follow them.
      const dist = Math.hypot(vx - eye.x, vy - eye.y, vz - eye.z);
      let pulse = 1;
      if (v.weapon === W_ROCKET) {
        // A slow throb, so the heavy orb feels alive.
        v.spin += dt * 14;
        pulse = 1 + Math.sin(v.spin) * 0.08;
      }
      glows.sprite(vx, vy, vz, Math.max(look.haloSize, dist * look.haloMin) * pulse, halo[0], halo[1], halo[2], look.haloAlpha);
      glows.sprite(vx, vy, vz, Math.max(look.coreSize, dist * look.coreMin) * pulse, core[0], core[1], core[2], 1);
      fx.frameLight(vx, vy, vz, light[0], light[1], light[2], look.lightRadius);

      // Comet tail, streaming back along the way it came.
      if (look.tail > 0) {
        const speed = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        const len = Math.min(travelled, speed * look.tail);
        if (len > 0.5 && speed > 1) {
          const s = len / speed;
          tails.add(vx - p.vel.x * s, vy - p.vel.y * s, vz - p.vel.z * s, vx, vy, vz, halo);
        }
      }

      // Wake: motes at even spacing along the path. A shot that outruns its
      // allowance for the frame drops the part of the wake furthest behind
      // rather than letting it fall further back every frame.
      const spacing = look.wake;
      let dx = vx - v.tx;
      let dy = vy - v.ty;
      let dz = vz - v.tz;
      let d = Math.hypot(dx, dy, dz);
      const reach = spacing * WAKE_PER_FRAME;
      if (d > reach) {
        const skip = (d - reach) / d;
        v.tx += dx * skip;
        v.ty += dy * skip;
        v.tz += dz * skip;
        dx = vx - v.tx;
        dy = vy - v.ty;
        dz = vz - v.tz;
        d = reach;
      }
      while (d >= spacing) {
        v.tx += (dx / d) * spacing;
        v.ty += (dy / d) * spacing;
        v.tz += (dz / d) * spacing;
        if (v.weapon === W_ROCKET) fx.blastTrail(v.tx, v.ty, v.tz, v.hostile);
        else if (v.weapon === W_ORB) fx.orbTrail(v.tx, v.ty, v.tz, v.hostile);
        else fx.lanceTrail(v.tx, v.ty, v.tz, v.hostile);
        dx = vx - v.tx;
        dy = vy - v.ty;
        dz = vz - v.tz;
        d = Math.hypot(dx, dy, dz);
      }
    }
    tails.end();
  }
}
