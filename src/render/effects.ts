// Visual effects. Everything here is made of light: bursts, rings, motes
// and the dynamic lights that let shots illuminate the ground they pass over.
// There is no smoke, fire or scorching anywhere.

import * as THREE from 'three';
import type { Vec3 } from '../sim/vec';
import { ParticleSystem } from './particles';

/** Dynamic point lights, as consumed by the ground shader. */
export interface LightUniforms {
  dlPos: { value: THREE.Vector4[] };
  dlColor: { value: THREE.Vector3[] };
  lightCount: { value: number };
}

/** Rings of light drawn by the terrain shader, so they follow the dunes exactly. */
export interface RingUniforms {
  ringPos: { value: THREE.Vector4[] };
  ringCol: { value: THREE.Vector4[] };
  ringCount: { value: number };
}

interface TimedLight {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  radius: number;
  life: number;
  maxLife: number;
}

interface Shell {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  life: number;
  r0: number;
  r1: number;
  opacity: number;
  active: boolean;
}

interface GroundRing {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  age: number;
  life: number;
  r0: number;
  r1: number;
  width: number;
}

const tmpC = new THREE.Color();
const dirOut = { x: 0, y: 0, z: 0 };

/** Random unit vector in the hemisphere around a normal, biased by `spread` (1 = full hemisphere). */
function hemi(nx: number, ny: number, nz: number, spread = 1): void {
  let x: number;
  let y: number;
  let z: number;
  let l: number;
  do {
    x = Math.random() * 2 - 1;
    y = Math.random() * 2 - 1;
    z = Math.random() * 2 - 1;
    l = x * x + y * y + z * z;
  } while (l > 1 || l < 1e-4);
  l = Math.sqrt(l);
  x /= l;
  y /= l;
  z /= l;
  if (x * nx + y * ny + z * nz < 0) {
    x = -x;
    y = -y;
    z = -z;
  }
  // Blend towards the normal to narrow the cone.
  x = nx + (x - nx) * spread;
  y = ny + (y - ny) * spread;
  z = nz + (z - nz) * spread;
  l = Math.hypot(x, y, z) || 1;
  dirOut.x = x / l;
  dirOut.y = y / l;
  dirOut.z = z / l;
}

const rand = (a: number, b: number): number => a + Math.random() * (b - a);

type RGBA = readonly [number, number, number, number];

/** A colour to recast an effect in (display rgb, 0..1), or null to leave it as designed. */
export type Tint = readonly [number, number, number] | null;

let tr = 1;
let tg = 1;
let tb = 1;
/**
 * The same light in somebody's own colour. Saturated colours go to theirs;
 * whites stay white, so cores still read as bright.
 */
function recast(c: RGBA): RGBA {
  const max = Math.max(c[0], c[1], c[2]);
  const min = Math.min(c[0], c[1], c[2]);
  const k = max > 0 ? Math.sqrt((max - min) / max) : 0;
  return [c[0] + (max * tr - c[0]) * k, c[1] + (max * tg - c[1]) * k, c[2] + (max * tb - c[2]) * k, c[3]];
}
const asIs = (c: RGBA): RGBA => c;
/** The function that recasts colours in `color` (until the next call), or leaves them alone. */
function tintWith(color: Tint): (c: RGBA) => RGBA {
  if (!color) return asIs;
  const m = Math.max(color[0], color[1], color[2], 1e-3);
  tr = color[0] / m;
  tg = color[1] / m;
  tb = color[2] / m;
  return recast;
}
/** `color` as a hex number, or the fallback if there is none. */
function hexOf(color: Tint, fallback: number): number {
  if (!color) return fallback;
  return (Math.round(color[0] * 255) << 16) | (Math.round(color[1] * 255) << 8) | Math.round(color[2] * 255);
}
/** Ring and shell colour for hostile bursts. */

export class Effects {
  readonly additive = new ParticleSystem(4000, true);
  /** Players' bodies: drawn solid, so that each keeps its colour whatever is behind it. */
  readonly solid = new ParticleSystem(256, false);

  private readonly lightUniforms: LightUniforms;
  private readonly ringUniforms: RingUniforms;
  private readonly maxLights: number;
  private readonly lights: TimedLight[] = [];
  /** Lights submitted for just this frame (projectile glows): x,y,z,r,g,b,radius. */
  private readonly frameLights: number[] = [];
  private readonly shells: Shell[] = [];
  private readonly groundRings: GroundRing[] = [];
  private readonly sortScratch: { score: number; x: number; y: number; z: number; r: number; g: number; b: number; radius: number }[] = [];

  /** `ground` is the terrain shader's uniforms: it draws the dynamic lights and the rings of light itself. */
  constructor(scene: THREE.Scene, ground: LightUniforms & RingUniforms) {
    this.lightUniforms = ground;
    this.ringUniforms = ground;
    this.maxLights = ground.dlPos.value.length;
    scene.add(this.additive.mesh);
    scene.add(this.solid.mesh);

    // Blast shells are bubbles: nearly clear face-on, bright at the rim.
    const shellGeo = new THREE.SphereGeometry(1, 40, 24);
    for (let i = 0; i < 8; i++) {
      const material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying float vRim;')
          .replace(
            '#include <project_vertex>',
            '#include <project_vertex>\n  vRim = 1.0 - abs(dot(normalize(normalMatrix * normal), normalize(-mvPosition.xyz)));',
          );
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vRim;')
          .replace('#include <opaque_fragment>', 'diffuseColor.a *= 0.12 + 0.88 * vRim * vRim * vRim;\n#include <opaque_fragment>');
      };
      const mesh = new THREE.Mesh(shellGeo, material);
      mesh.visible = false;
      mesh.renderOrder = 15;
      scene.add(mesh);
      this.shells.push({ mesh, material, age: 0, life: 1, r0: 0, r1: 1, opacity: 1, active: false });
    }
  }

  // --- lights ----------------------------------------------------------------

  /** A light that fades out over `life` seconds. */
  addLight(x: number, y: number, z: number, r: number, g: number, b: number, radius: number, life: number): void {
    let l = this.lights.find((q) => q.life <= 0);
    if (!l) {
      if (this.lights.length >= 32) return;
      l = { x: 0, y: 0, z: 0, r: 0, g: 0, b: 0, radius: 0, life: 0, maxLife: 1 };
      this.lights.push(l);
    }
    l.x = x;
    l.y = y;
    l.z = z;
    l.r = r;
    l.g = g;
    l.b = b;
    l.radius = radius;
    l.life = life;
    l.maxLife = life;
  }

  /** A light for this frame only; call every frame for moving sources. */
  frameLight(x: number, y: number, z: number, r: number, g: number, b: number, radius: number): void {
    this.frameLights.push(x, y, z, r, g, b, radius);
  }

  private uploadLights(cam: THREE.Vector3): void {
    const list = this.sortScratch;
    const max = this.maxLights;
    let n = 0;
    const push = (x: number, y: number, z: number, r: number, g: number, b: number, radius: number): void => {
      let e = list[n];
      if (!e) {
        e = { score: 0, x: 0, y: 0, z: 0, r: 0, g: 0, b: 0, radius: 0 };
        list[n] = e;
      }
      n++;
      const d = Math.hypot(x - cam.x, y - cam.y, z - cam.z);
      // Prefer lights that are bright, large and near the viewer.
      e.score = ((r + g + b) * radius) / (4 + d);
      e.x = x;
      e.y = y;
      e.z = z;
      e.r = r;
      e.g = g;
      e.b = b;
      e.radius = radius;
    };
    for (const l of this.lights) {
      if (l.life <= 0) continue;
      const k = l.life / l.maxLife;
      const f = k * k;
      push(l.x, l.y, l.z, l.r * f, l.g * f, l.b * f, l.radius * (0.6 + 0.4 * k));
    }
    const fl = this.frameLights;
    for (let i = 0; i < fl.length; i += 7) push(fl[i], fl[i + 1], fl[i + 2], fl[i + 3], fl[i + 4], fl[i + 5], fl[i + 6]);
    fl.length = 0;

    if (n > max) {
      // Partial selection sort: only the top few matter.
      for (let i = 0; i < max; i++) {
        let best = i;
        for (let j = i + 1; j < n; j++) if (list[j].score > list[best].score) best = j;
        if (best !== i) {
          const t = list[i];
          list[i] = list[best];
          list[best] = t;
        }
      }
    }
    const pos = this.lightUniforms.dlPos.value;
    const col = this.lightUniforms.dlColor.value;
    this.lightUniforms.lightCount.value = Math.min(n, max);
    for (let i = 0; i < max; i++) {
      if (i < n) {
        const e = list[i];
        pos[i].set(e.x, e.y, e.z, e.radius);
        col[i].set(e.r, e.g, e.b);
      } else {
        pos[i].set(0, -1e4, 0, 1);
        col[i].set(0, 0, 0);
      }
    }
  }

  // --- shells and rings ---------------------------------------------------------------

  /** An expanding translucent sphere: reads as the volume a blast covers. */
  private shell(pos: Vec3, r0: number, r1: number, life: number, color: number, opacity: number): void {
    const r = this.shells.find((q) => !q.active) ?? this.shells[0];
    r.active = true;
    r.age = 0;
    r.life = life;
    r.r0 = r0;
    r.r1 = r1;
    r.opacity = opacity;
    r.material.color.setHex(color);
    r.material.opacity = opacity;
    r.mesh.position.set(pos.x, pos.y, pos.z);
    r.mesh.scale.setScalar(r0);
    r.mesh.visible = true;
  }

  /** A ring of light racing outwards across the ground from a point; the terrain shader draws it. */
  private groundRing(pos: Vec3, r0: number, r1: number, life: number, color: number, strength: number): void {
    if (this.groundRings.length >= this.ringUniforms.ringPos.value.length) this.groundRings.shift();
    tmpC.setHex(color);
    this.groundRings.push({
      x: pos.x,
      y: pos.y,
      z: pos.z,
      r: tmpC.r * strength,
      g: tmpC.g * strength,
      b: tmpC.b * strength,
      age: 0,
      life,
      r0,
      r1,
      width: Math.max(0.25, r1 * 0.1),
    });
  }

  // --- the effects themselves ----------------------------------------------------

  /**
   * Blast orb bursting. `splashRadius` sizes the ring and shell so the damage
   * area is readable. Every burst and wake takes `hostile`: shots that were
   * fired at you are drawn in red.
   */
  blast(pos: Vec3, normal: Vec3, onSurface: boolean, splashRadius: number, color: Tint = null): void {
    const tint = tintWith(color);
    const { x, y, z } = pos;
    const nx = normal.x;
    const ny = normal.y;
    const nz = normal.z;
    // Lift the burst off the surface a little.
    const cx = x + nx * 0.3;
    const cy = y + ny * 0.3;
    const cz = z + nz * 0.3;
    const scale = Math.max(1, splashRadius / 3.75);

    const glow = tint([2.6, 1.7, 0.8, 1]);
    this.addLight(cx, cy, cz, glow[0], glow[1], glow[2], 14 * scale, 0.55);

    // Core flash.
    this.additive.spawn({ x: cx, y: cy, z: cz, life: 0.13, size0: 3 * scale, size1: 6.5 * scale, color0: [1, 0.96, 0.85, 1] });
    // Blooms of light swelling outwards.
    for (let i = 0; i < 16; i++) {
      hemi(nx, ny, nz, 1);
      const s = rand(1.5, 7) * scale;
      this.additive.spawn({
        x: cx + dirOut.x * 0.2,
        y: cy + dirOut.y * 0.2,
        z: cz + dirOut.z * 0.2,
        vx: dirOut.x * s,
        vy: dirOut.y * s + 0.6,
        vz: dirOut.z * s,
        life: rand(0.22, 0.5),
        size0: rand(0.9, 1.6) * scale,
        size1: rand(2.0, 3.2) * scale,
        color0: tint([1, 0.78, 0.4, 0.8]),
        color1: tint([1, 0.45, 0.12, 0]),
        drag: 3.2,
      });
    }
    // Motes thrown clear, drifting down as they fade.
    for (let i = 0; i < 28; i++) {
      hemi(nx, ny, nz, 1);
      const s = rand(7, 22) * Math.sqrt(scale);
      this.additive.spawn({
        x: cx,
        y: cy,
        z: cz,
        vx: dirOut.x * s,
        vy: dirOut.y * s + 2,
        vz: dirOut.z * s,
        life: rand(0.4, 1.1),
        size0: rand(0.12, 0.24),
        size1: 0.03,
        color0: tint([1, 0.9, 0.6, 1]),
        color1: tint([1, 0.5, 0.15, 0]),
        gravity: 9,
        drag: 1.4,
      });
    }

    this.shell({ x: cx, y: cy, z: cz }, splashRadius * 0.25, splashRadius, 0.32, hexOf(color, 0xffb060), 0.55);
    if (onSurface) this.groundRing(pos, 0.4, splashRadius, 0.36, hexOf(color, 0xffb868), 0.9);
  }

  pulseImpact(pos: Vec3, normal: Vec3, onSurface: boolean, splashRadius: number, color: Tint = null): void {
    const tint = tintWith(color);
    const { x, y, z } = pos;
    const glow = tint([0.35, 1.1, 1.3, 1]);
    this.addLight(x + normal.x * 0.2, y + normal.y * 0.2, z + normal.z * 0.2, glow[0], glow[1], glow[2], 5, 0.18);
    this.additive.spawn({ x, y, z, life: 0.1, size0: 0.7, size1: 1.5, color0: tint([0.7, 1, 1, 1]) });
    for (let i = 0; i < 7; i++) {
      hemi(normal.x, normal.y, normal.z, 1);
      const s = rand(2, 7);
      this.additive.spawn({
        x,
        y,
        z,
        vx: dirOut.x * s,
        vy: dirOut.y * s,
        vz: dirOut.z * s,
        life: rand(0.12, 0.3),
        size0: rand(0.16, 0.3),
        size1: 0.04,
        color0: tint([0.4, 0.95, 1, 1]),
        color1: tint([0.1, 0.4, 1, 0]),
        drag: 4,
      });
    }
    if (onSurface) this.groundRing(pos, 0.12, Math.max(splashRadius, 0.7), 0.18, hexOf(color, 0x58e8ff), 0.8);
  }

  /**
   * A player going out, like a star: a blinding flash, a ball of their own
   * light swelling and fading, long streaks thrown out in every direction,
   * two shells racing outwards, and embers that hang and fall. Not to be missed.
   */
  starBurst(pos: Vec3, color: THREE.Color, radius: number): void {
    const { x, y, z } = pos;
    const { r, g, b } = color;
    this.addLight(x, y, z, r * 2.4 + 1.2, g * 2.4 + 1.2, b * 2.4 + 1.2, 46, 0.9);
    // The flash, and the ball of light behind it.
    this.additive.spawn({ x, y, z, life: 0.22, size0: radius * 5, size1: radius * 26, color0: [1, 1, 1, 1] });
    this.additive.spawn({ x, y, z, life: 0.7, size0: radius * 6, size1: radius * 20, color0: [r * 0.6 + 0.4, g * 0.6 + 0.4, b * 0.6 + 0.4, 0.9], color1: [r, g, b, 0] });
    this.additive.spawn({ x, y, z, life: 1.3, size0: radius * 10, size1: radius * 30, color0: [r, g, b, 0.35], color1: [r, g, b, 0] });
    // Streaks: each a string of motes flung out along one line, the furthest the fastest.
    for (let ray = 0; ray < 14; ray++) {
      hemi(0, 1, 0, 1);
      if (Math.random() < 0.5) dirOut.y = -dirOut.y;
      const dx = dirOut.x;
      const dy = dirOut.y;
      const dz = dirOut.z;
      const reach = rand(26, 60);
      for (let k = 1; k <= 9; k++) {
        const s = (reach * k) / 9;
        this.additive.spawn({
          x,
          y,
          z,
          vx: dx * s,
          vy: dy * s,
          vz: dz * s,
          life: rand(0.5, 0.8),
          size0: 1.1 - k * 0.07,
          size1: 0.1,
          color0: [r * 0.5 + 0.5, g * 0.5 + 0.5, b * 0.5 + 0.5, 1],
          color1: [r, g, b, 0],
          drag: 2.2,
        });
      }
    }
    // Embers.
    for (let i = 0; i < 70; i++) {
      hemi(0, 1, 0, 1);
      if (Math.random() < 0.5) dirOut.y = -dirOut.y;
      const s = rand(6, 30);
      this.additive.spawn({
        x: x + dirOut.x * radius,
        y: y + dirOut.y * radius,
        z: z + dirOut.z * radius,
        vx: dirOut.x * s,
        vy: dirOut.y * s + 4,
        vz: dirOut.z * s,
        life: rand(0.8, 2.2),
        size0: rand(0.3, 0.7),
        size1: 0.05,
        color0: [r * 0.7 + 0.3, g * 0.7 + 0.3, b * 0.7 + 0.3, 1],
        color1: [r, g, b, 0],
        gravity: 9,
        drag: 1.1,
      });
    }
    this.shell(pos, radius, radius * 9, 0.4, 0xffffff, 0.8);
    this.shell(pos, radius * 2, radius * 16, 0.75, color.getHex(), 0.6);
    this.groundRing(pos, 1, 30, 0.7, color.getHex(), 1.1);
  }

  /** A target going out: a burst of its own light. */
  targetBurst(pos: Vec3, color: THREE.Color, radius: number): void {
    const { x, y, z } = pos;
    this.addLight(x, y, z, color.r * 1.6 + 0.4, color.g * 1.6 + 0.4, color.b * 1.6 + 0.4, 12, 0.4);
    this.additive.spawn({ x, y, z, life: 0.15, size0: radius * 2.4, size1: radius * 6, color0: [1, 1, 1, 0.9] });
    for (let i = 0; i < 24; i++) {
      hemi(0, 1, 0, 1);
      if (Math.random() < 0.5) dirOut.y = -dirOut.y;
      const s = rand(3, 14);
      this.additive.spawn({
        x: x + dirOut.x * radius * 0.6,
        y: y + dirOut.y * radius * 0.6,
        z: z + dirOut.z * radius * 0.6,
        vx: dirOut.x * s,
        vy: dirOut.y * s + 2,
        vz: dirOut.z * s,
        life: rand(0.3, 0.9),
        size0: rand(0.2, 0.45),
        size1: 0.04,
        color0: [color.r * 0.7 + 0.3, color.g * 0.7 + 0.3, color.b * 0.7 + 0.3, 1],
        color1: [color.r, color.g, color.b, 0],
        gravity: 8,
        drag: 1.5,
      });
    }
    this.shell(pos, radius, radius * 3.4, 0.28, color.getHex(), 0.7);
  }

  targetSpawn(pos: Vec3, color: THREE.Color, radius: number): void {
    this.shell(pos, radius * 2.8, radius, 0.32, color.getHex(), 0.6);
  }

  /** The wake a blast orb leaves; called at even spacing along its path. */
  blastTrail(x: number, y: number, z: number, color: Tint = null): void {
    const tint = tintWith(color);
    this.additive.spawn({
      x: x + rand(-0.05, 0.05),
      y: y + rand(-0.05, 0.05),
      z: z + rand(-0.05, 0.05),
      life: rand(0.22, 0.4),
      size0: 0.55,
      size1: 0.08,
      color0: tint([1, 0.72, 0.32, 0.55]),
      color1: tint([1, 0.35, 0.08, 0]),
    });
  }

  orbTrail(x: number, y: number, z: number, color: Tint = null): void {
    const tint = tintWith(color);
    this.additive.spawn({
      x,
      y,
      z,
      life: 0.1,
      size0: 0.3,
      size1: 0.08,
      color0: tint([0.25, 0.85, 1, 0.5]),
      color1: tint([0.05, 0.3, 1, 0]),
    });
  }

  /** Sand lit up and thrown aside by something skiing: (x, y, z) is the contact point. */
  skiSpray(x: number, y: number, z: number, vx: number, vy: number, vz: number, r: number, g: number, b: number): void {
    const speed = Math.hypot(vx, vy, vz);
    const side = (Math.random() < 0.5 ? -1 : 1) * rand(0.15, 0.5);
    // Thrown sideways and a little up, carried along at a fraction of our speed.
    const sx = (-vz / (speed || 1)) * side;
    const sz = (vx / (speed || 1)) * side;
    this.additive.spawn({
      x: x + sx * 0.6,
      y: y + 0.08,
      z: z + sz * 0.6,
      vx: vx * 0.35 + sx * speed * 0.25,
      vy: vy * 0.35 + rand(0.6, 2.4),
      vz: vz * 0.35 + sz * speed * 0.25,
      life: rand(0.25, 0.6),
      size0: rand(0.12, 0.26),
      size1: 0.03,
      color0: [r, g, b, 0.75],
      color1: [r * 0.6, g * 0.6, b * 0.6, 0],
      gravity: 5,
      drag: 1.2,
    });
  }

  /** Light pouring out of a booster, straight down from (x, y, z). */
  boostExhaust(x: number, y: number, z: number, vx: number, vy: number, vz: number, r: number, g: number, b: number): void {
    this.additive.spawn({
      x: x + rand(-0.15, 0.15),
      y,
      z: z + rand(-0.15, 0.15),
      vx: vx * 0.5 + rand(-1, 1),
      vy: vy * 0.5 - rand(7, 12),
      vz: vz * 0.5 + rand(-1, 1),
      life: rand(0.18, 0.4),
      size0: rand(0.35, 0.6),
      size1: 0.06,
      color0: [r, g, b, 0.7],
      color1: [r * 0.5, g * 0.5, b * 0.5, 0],
      drag: 1.5,
    });
  }

  update(dt: number, cameraPos: THREE.Vector3): void {
    this.additive.update(dt);
    this.solid.update(dt);

    for (const l of this.lights) if (l.life > 0) l.life -= dt;
    this.uploadLights(cameraPos);

    for (const r of this.shells) {
      if (!r.active) continue;
      r.age += dt;
      const t = r.age / r.life;
      if (t >= 1) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      // Fast out, slow in.
      const e = 1 - (1 - t) * (1 - t) * (1 - t);
      r.mesh.scale.setScalar(r.r0 + (r.r1 - r.r0) * e);
      r.material.opacity = r.opacity * (1 - t) * (1 - t);
    }

    const pos = this.ringUniforms.ringPos.value;
    const col = this.ringUniforms.ringCol.value;
    const list = this.groundRings;
    for (let i = list.length - 1; i >= 0; i--) {
      list[i].age += dt;
      if (list[i].age >= list[i].life) list.splice(i, 1);
    }
    this.ringUniforms.ringCount.value = Math.min(list.length, pos.length);
    for (let i = 0; i < pos.length; i++) {
      const g = list[i];
      if (!g) {
        pos[i].set(0, -1e4, 0, 0);
        col[i].set(0, 0, 0, 1);
        continue;
      }
      const t = g.age / g.life;
      const e = 1 - (1 - t) * (1 - t) * (1 - t);
      const fade = (1 - t) * (1 - t);
      pos[i].set(g.x, g.y, g.z, g.r0 + (g.r1 - g.r0) * e);
      col[i].set(g.r * fade, g.g * fade, g.b * fade, g.width);
    }
  }
}
