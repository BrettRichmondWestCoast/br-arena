// What projectiles look like. The simulation's projectiles always travel the
// exact line from the eye through the crosshair; here they are drawn starting
// at the weapon mote and eased onto that true line over the first few metres,
// so shots look like they leave the weapon but land on the crosshair.
//
// Everything is light: orbs are glows in the shared sprite batch, and beams
// are camera-facing ribbons drawn in one instanced call.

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
  /** Beam start (the mote) and current end. */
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
const BEAM_FADE = 0.55;
/** The beam fades in over this many metres from the mote, so it seems to grow out of it. */
const BEAM_TAPER = 1.6;
/** Half-width of a fresh beam, in metres. */
const BEAM_WIDTH = 0.11;
const MAX_BEAMS = 6;
const BEAM_SEGMENTS = 12;

const BEAM_VERT = /* glsl */ `
attribute vec3 iStart;
attribute vec3 iEnd;
attribute vec3 iParams; // half-width, opacity, taper
uniform float minAngle;
uniform float maxAngle;
varying float vOffset;
varying float vHalf;
varying float vAlong;
varying float vOpacity;
varying float vTaper;
void main() {
  // Segments bunch up towards the start, where the width on screen changes fastest.
  float along = position.y + 0.5;
  along *= along;
  vec3 a = (viewMatrix * vec4(iStart, 1.0)).xyz;
  vec3 b = (viewMatrix * vec4(iEnd, 1.0)).xyz;
  vec3 p = mix(a, b, along);
  // Perpendicular to the beam and to the line of sight: the ribbon always faces the eye.
  vec3 side = cross(b - a, a);
  float len = length(side);
  side = len > 1e-6 ? side / len : vec3(1.0, 0.0, 0.0);
  // A beam has a real width, but on screen it is never thinner than a few
  // pixels (however far away) nor a fat slab (however close).
  float dist = length(p);
  float w = clamp(iParams.x, dist * minAngle, dist * maxAngle);
  p += side * (w * position.x);
  // Offset and half-width are both linear across a segment, so their ratio
  // in the fragment shader is the exact position across the beam.
  vOffset = w * position.x;
  vHalf = w;
  vAlong = along;
  vOpacity = iParams.y;
  vTaper = iParams.z;
  gl_Position = projectionMatrix * vec4(p, 1.0);
}
`;

const BEAM_FRAG = /* glsl */ `
uniform vec3 glowColor;
uniform vec3 coreColor;
varying float vOffset;
varying float vHalf;
varying float vAlong;
varying float vOpacity;
varying float vTaper;
void main() {
  float x = abs(vOffset / vHalf);
  float glow = pow(1.0 - x, 1.5);
  float core = smoothstep(0.45, 0.15, x);
  float fade = vOpacity * smoothstep(0.0, vTaper, vAlong);
  gl_FragColor = vec4(glowColor * glow * 0.9 + coreColor * core, fade);
}
`;

/** Every beam on screen, drawn as ribbons in a single call. */
class BeamBatch {
  readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly starts: THREE.InstancedBufferAttribute;
  private readonly ends: THREE.InstancedBufferAttribute;
  private readonly params: THREE.InstancedBufferAttribute;
  private count = 0;

  constructor(max: number) {
    const strip = new THREE.PlaneGeometry(2, 1, 1, BEAM_SEGMENTS);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = strip.index;
    geo.setAttribute('position', strip.getAttribute('position'));
    this.starts = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.ends = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.params = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    for (const a of [this.starts, this.ends, this.params]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iStart', this.starts);
    geo.setAttribute('iEnd', this.ends);
    geo.setAttribute('iParams', this.params);
    geo.instanceCount = 0;
    this.geometry = geo;

    this.mesh = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        uniforms: {
          glowColor: { value: new THREE.Vector3(1.0, 0.18, 0.9) },
          coreColor: { value: new THREE.Vector3(1.0, 0.9, 1.0) },
          minAngle: { value: 0.003 },
          maxAngle: { value: 0.011 },
        },
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 18;
    this.mesh.visible = false;
    this.mesh.name = 'beams';
  }

  begin(): void {
    this.count = 0;
  }

  add(b: Beam, width: number, opacity: number, taper: number): void {
    const i = this.count++ * 3;
    const s = this.starts.array as Float32Array;
    const e = this.ends.array as Float32Array;
    const p = this.params.array as Float32Array;
    s[i] = b.sx;
    s[i + 1] = b.sy;
    s[i + 2] = b.sz;
    e[i] = b.ex;
    e[i + 1] = b.ey;
    e[i + 2] = b.ez;
    p[i] = width;
    p[i + 1] = opacity;
    p[i + 2] = taper;
  }

  end(): void {
    this.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.starts.needsUpdate = true;
      this.ends.needsUpdate = true;
      this.params.needsUpdate = true;
    }
  }
}

function smooth(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

export class ProjectileViews {
  private readonly effects: Effects;
  private readonly rockets: View[] = [];
  private readonly orbs: View[] = [];
  private readonly beams: Beam[] = [];
  private readonly beamBatch = new BeamBatch(MAX_BEAMS);

  constructor(scene: THREE.Scene, effects: Effects) {
    this.effects = effects;
    // None of these own anything in the scene: they are only bookkeeping for
    // what gets drawn through the batches each frame.
    for (let i = 0; i < 12; i++) this.rockets.push(this.makeView(W_ROCKET));
    for (let i = 0; i < 64; i++) this.orbs.push(this.makeView(W_ORB));
    for (let i = 0; i < MAX_BEAMS; i++) {
      this.beams.push({ active: false, projId: 0, proj: null, sx: 0, sy: 0, sz: 0, ex: 0, ey: 0, ez: 0, fade: -1 });
    }
    scene.add(this.beamBatch.mesh);
  }

  private makeView(weapon: WeaponId): View {
    return {
      active: false,
      weapon,
      proj: null,
      projId: 0,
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
   * the weapon mote as it appears on screen.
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
  }

  /** The projectile hit something or timed out. */
  end(projId: number, at: Vec3 | null): void {
    for (const pool of [this.rockets, this.orbs]) {
      for (const v of pool) {
        if (v.active && v.projId === projId) {
          v.active = false;
          v.proj = null;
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
        return;
      }
    }
  }

  /**
   * Submit this frame's shots. `muzzle` is where the weapon mote is right now:
   * beams stay attached to it. Call before Effects.update().
   */
  update(alpha: number, dt: number, muzzle: THREE.Vector3): void {
    const fx = this.effects;
    const glows = fx.additive;

    for (const pool of [this.rockets, this.orbs]) {
      for (const v of pool) {
        if (!v.active) continue;
        const p = v.proj;
        if (!p || !p.active || p.id !== v.projId) {
          v.active = false;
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
        // Far-off shots keep a minimum size on screen, so you can follow them.
        const dist = Math.hypot(vx - muzzle.x, vy - muzzle.y, vz - muzzle.z);
        let spacing: number;
        if (v.weapon === W_ROCKET) {
          // A heavy ball of warm light, with a slow pulse so it feels alive.
          v.spin += dt * 14;
          const pulse = 1 + Math.sin(v.spin) * 0.08;
          glows.sprite(vx, vy, vz, Math.max(3.0, dist * 0.014) * pulse, 1.0, 0.6, 0.22, 0.85);
          glows.sprite(vx, vy, vz, Math.max(1.15, dist * 0.006) * pulse, 1.0, 0.95, 0.8, 1);
          fx.frameLight(vx, vy, vz, 1.7, 1.0, 0.42, 11);
          spacing = 0.5;
        } else {
          glows.sprite(vx, vy, vz, Math.max(1.3, dist * 0.009), 0.2, 0.85, 1.0, 0.9);
          glows.sprite(vx, vy, vz, Math.max(0.5, dist * 0.004), 0.9, 1.0, 1.0, 1);
          fx.frameLight(vx, vy, vz, 0.16, 0.55, 0.7, 3.5);
          spacing = 0.9;
        }
        // Leave a wake of light at even spacing along the path.
        const most = v.weapon === W_ROCKET ? 12 : 6;
        let dx = vx - v.tx;
        let dy = vy - v.ty;
        let dz = vz - v.tz;
        let d = Math.hypot(dx, dy, dz);
        let guard = 0;
        while (d >= spacing && guard++ < most) {
          v.tx += (dx / d) * spacing;
          v.ty += (dy / d) * spacing;
          v.tz += (dz / d) * spacing;
          if (v.weapon === W_ROCKET) fx.blastTrail(v.tx, v.ty, v.tz);
          else fx.orbTrail(v.tx, v.ty, v.tz);
          dx = vx - v.tx;
          dy = vy - v.ty;
          dz = vz - v.tz;
          d = Math.hypot(dx, dy, dz);
        }
      }
    }

    const batch = this.beamBatch;
    batch.begin();
    for (const b of this.beams) {
      if (!b.active) continue;
      let strength = 1;
      // The beam always comes from wherever the mote is now, in flight and
      // while it fades. At these speeds a trail left hanging in the world
      // would be behind you within a few frames, swinging across the view
      // from somewhere over your shoulder. (Other players' beams would start
      // at their orb instead.)
      b.sx = muzzle.x;
      b.sy = muzzle.y;
      b.sz = muzzle.z;
      if (b.fade < 0) {
        const p = b.proj;
        if (!p || !p.active || p.id !== b.projId) {
          b.fade = 0;
          b.proj = null;
        } else {
          b.ex = p.prev.x + (p.pos.x - p.prev.x) * alpha;
          b.ey = p.prev.y + (p.pos.y - p.prev.y) * alpha;
          b.ez = p.prev.z + (p.pos.z - p.prev.z) * alpha;
          // The bolt itself: a bright point at the head of the beam.
          const dist = Math.hypot(b.ex - muzzle.x, b.ey - muzzle.y, b.ez - muzzle.z);
          glows.sprite(b.ex, b.ey, b.ez, Math.max(2.2, dist * 0.012), 1.0, 0.48, 0.95, 1);
          fx.frameLight(b.ex, b.ey, b.ez, 1.3, 0.35, 1.2, 8);
        }
      }
      if (b.fade >= 0) {
        b.fade += dt;
        strength = 1 - b.fade / BEAM_FADE;
        if (strength <= 0) {
          b.active = false;
          continue;
        }
      }
      const len = Math.hypot(b.ex - b.sx, b.ey - b.sy, b.ez - b.sz);
      if (len < 0.05) continue;
      // The trail thins and dims as it fades.
      batch.add(b, BEAM_WIDTH * (0.4 + 0.6 * strength), strength * strength, Math.min(0.6, BEAM_TAPER / len));
    }
    batch.end();
  }
}
