// Visual effects. Everything here is made of light: bursts, rings, motes
// and the dynamic lights that let shots illuminate the ground they pass over.
// There is no smoke, fire or scorching anywhere.

import * as THREE from 'three';
import type { Vec3 } from '../sim/vec';
import { ParticleSystem } from './particles';

/** Dynamic point lights, as consumed by whichever ground shader is in use. */
export interface LightUniforms {
  dlPos: { value: THREE.Vector4[] };
  dlColor: { value: THREE.Vector3[] };
}

/** Rings of light drawn by the terrain shader, so they follow the dunes exactly. */
export interface RingUniforms {
  ringPos: { value: THREE.Vector4[] };
  ringCol: { value: THREE.Vector4[] };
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

interface Decal {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  life: number;
  fade: number;
  opacity: number;
}

interface Ring {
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

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const UP: Vec3 = { x: 0, y: 1, z: 0 };
const tmpV = new THREE.Vector3();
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

export class Effects {
  readonly additive = new ParticleSystem(4000, true);

  private readonly lightUniforms: LightUniforms;
  private readonly ringUniforms: RingUniforms | null;
  private readonly maxLights: number;
  private readonly lights: TimedLight[] = [];
  /** Lights submitted for just this frame (projectile glows): x,y,z,r,g,b,radius. */
  private readonly frameLights: number[] = [];
  private readonly glows: Decal[] = [];
  private glowIdx = 0;
  private readonly rings: Ring[] = [];
  private readonly shells: Ring[] = [];
  private readonly groundRings: GroundRing[] = [];
  private readonly sortScratch: { score: number; x: number; y: number; z: number; r: number; g: number; b: number; radius: number }[] = [];

  /**
   * `rings` is given on terrain maps, where the ground shader draws rings and
   * pools of light itself; without it they are drawn as flat meshes laid on
   * whatever surface was hit.
   */
  constructor(scene: THREE.Scene, lights: LightUniforms, rings: RingUniforms | null, glowTex: THREE.Texture) {
    this.lightUniforms = lights;
    this.ringUniforms = rings;
    this.maxLights = lights.dlPos.value.length;
    scene.add(this.additive.mesh);

    const makeRing = (geo: THREE.BufferGeometry): Ring => {
      const material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, material);
      mesh.visible = false;
      mesh.renderOrder = 15;
      scene.add(mesh);
      return { mesh, material, age: 0, life: 1, r0: 0, r1: 1, opacity: 1, active: false };
    };
    // Blast shells are bubbles: nearly clear face-on, bright at the rim.
    const shellGeo = new THREE.SphereGeometry(1, 40, 24);
    for (let i = 0; i < 8; i++) {
      const ring = makeRing(shellGeo);
      ring.material.onBeforeCompile = (shader) => {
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
      this.shells.push(ring);
    }

    if (!rings) {
      const plane = new THREE.PlaneGeometry(1, 1);
      for (let i = 0; i < 28; i++) {
        const material = new THREE.MeshBasicMaterial({
          map: glowTex,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -4,
        });
        const mesh = new THREE.Mesh(plane, material);
        mesh.visible = false;
        mesh.renderOrder = 6;
        scene.add(mesh);
        this.glows.push({ mesh, material, life: 0, fade: 1, opacity: 1 });
      }
      const ringGeo = new THREE.RingGeometry(0.8, 1, 48);
      for (let i = 0; i < 16; i++) this.rings.push(makeRing(ringGeo));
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

  // --- glows, rings -------------------------------------------------------------

  /** A pool of light left on a surface, fading out. Brush-world maps only. */
  private glowMark(pos: Vec3, normal: Vec3, size: number, color: number, life: number): void {
    if (this.glows.length === 0) return;
    const d = this.glows[this.glowIdx];
    this.glowIdx = (this.glowIdx + 1) % this.glows.length;
    d.material.color.setHex(color);
    d.mesh.position.set(pos.x + normal.x * 0.02, pos.y + normal.y * 0.02, pos.z + normal.z * 0.02);
    d.mesh.quaternion.setFromUnitVectors(Z_AXIS, tmpV.set(normal.x, normal.y, normal.z));
    d.mesh.scale.set(size, size, 1);
    d.mesh.visible = true;
    d.life = life;
    d.fade = life;
    d.opacity = 1;
    d.material.opacity = 1;
  }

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

  /** A ring of light racing outwards across the ground from a point. */
  private groundRing(pos: Vec3, normal: Vec3, r0: number, r1: number, life: number, color: number, strength: number): void {
    if (this.ringUniforms) {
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
      return;
    }
    const r = this.rings.find((q) => !q.active) ?? this.rings[0];
    r.active = true;
    r.age = 0;
    r.life = life;
    r.r0 = r0;
    r.r1 = r1;
    r.opacity = Math.min(1, strength);
    r.material.color.setHex(color);
    r.material.opacity = r.opacity;
    r.mesh.position.set(pos.x + normal.x * 0.04, pos.y + normal.y * 0.04, pos.z + normal.z * 0.04);
    r.mesh.quaternion.setFromUnitVectors(Z_AXIS, tmpV.set(normal.x, normal.y, normal.z));
    r.mesh.scale.setScalar(r0);
    r.mesh.visible = true;
  }

  // --- the effects themselves ----------------------------------------------------

  /** Blast orb bursting. `splashRadius` sizes the ring and shell so the damage area is readable. */
  blast(pos: Vec3, normal: Vec3, onSurface: boolean, splashRadius: number): void {
    const { x, y, z } = pos;
    const nx = normal.x;
    const ny = normal.y;
    const nz = normal.z;
    // Lift the burst off the surface a little.
    const cx = x + nx * 0.3;
    const cy = y + ny * 0.3;
    const cz = z + nz * 0.3;
    const scale = Math.max(1, splashRadius / 3.75);

    this.addLight(cx, cy, cz, 2.6, 1.7, 0.8, 14 * scale, 0.55);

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
        color0: [1, 0.78, 0.4, 0.8],
        color1: [1, 0.45, 0.12, 0],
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
        color0: [1, 0.9, 0.6, 1],
        color1: [1, 0.5, 0.15, 0],
        gravity: 9,
        drag: 1.4,
      });
    }

    this.shell({ x: cx, y: cy, z: cz }, splashRadius * 0.25, splashRadius, 0.32, 0xffb060, 0.55);
    if (onSurface) {
      this.groundRing(pos, normal, 0.4, splashRadius, 0.36, 0xffb868, 0.9);
      this.glowMark(pos, normal, 2.2 * scale, 0xff9a40, 1.1);
    }
  }

  pulseImpact(pos: Vec3, normal: Vec3, onSurface: boolean, splashRadius: number): void {
    const { x, y, z } = pos;
    this.addLight(x + normal.x * 0.2, y + normal.y * 0.2, z + normal.z * 0.2, 0.35, 1.1, 1.3, 5, 0.18);
    this.additive.spawn({ x, y, z, life: 0.1, size0: 0.7, size1: 1.5, color0: [0.7, 1, 1, 1] });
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
        color0: [0.4, 0.95, 1, 1],
        color1: [0.1, 0.4, 1, 0],
        drag: 4,
      });
    }
    if (onSurface) {
      this.groundRing(pos, normal, 0.12, Math.max(splashRadius, 0.7), 0.18, 0x58e8ff, 0.8);
      this.glowMark(pos, normal, 0.8, 0x2fd0ff, 0.5);
    }
  }

  lanceImpact(pos: Vec3, normal: Vec3, onSurface: boolean): void {
    const { x, y, z } = pos;
    this.addLight(x + normal.x * 0.2, y + normal.y * 0.2, z + normal.z * 0.2, 1.6, 0.4, 1.5, 8, 0.28);
    this.additive.spawn({ x, y, z, life: 0.12, size0: 1.2, size1: 2.8, color0: [1, 0.8, 1, 1] });
    for (let i = 0; i < 18; i++) {
      hemi(normal.x, normal.y, normal.z, 0.9);
      const s = rand(5, 18);
      this.additive.spawn({
        x,
        y,
        z,
        vx: dirOut.x * s,
        vy: dirOut.y * s,
        vz: dirOut.z * s,
        life: rand(0.2, 0.55),
        size0: rand(0.08, 0.16),
        size1: 0.02,
        color0: [1, 0.7, 1, 1],
        color1: [0.9, 0.1, 0.8, 0],
        gravity: 8,
        drag: 2,
      });
    }
    if (onSurface) {
      this.groundRing(pos, normal, 0.1, 1.4, 0.24, 0xff60f0, 0.9);
      this.glowMark(pos, normal, 1.0, 0xff40e0, 1.4);
    }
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

  padLaunch(pos: Vec3): void {
    this.addLight(pos.x, pos.y + 0.6, pos.z, 0.3, 1.2, 1.5, 7, 0.4);
    this.groundRing(pos, UP, 0.3, 2.2, 0.35, 0x5fe8ff, 0.8);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      this.additive.spawn({
        x: pos.x + Math.cos(a) * 0.7,
        y: pos.y + 0.1,
        z: pos.z + Math.sin(a) * 0.7,
        vx: Math.cos(a) * 1.5,
        vy: rand(4, 9),
        vz: Math.sin(a) * 1.5,
        life: rand(0.3, 0.6),
        size0: 0.22,
        size1: 0.05,
        color0: [0.45, 0.95, 1, 1],
        color1: [0.1, 0.5, 1, 0],
        drag: 1.5,
      });
    }
  }

  /** The wake a blast orb leaves; called at even spacing along its path. */
  blastTrail(x: number, y: number, z: number): void {
    this.additive.spawn({
      x: x + rand(-0.05, 0.05),
      y: y + rand(-0.05, 0.05),
      z: z + rand(-0.05, 0.05),
      life: rand(0.22, 0.4),
      size0: 0.55,
      size1: 0.08,
      color0: [1, 0.72, 0.32, 0.55],
      color1: [1, 0.35, 0.08, 0],
    });
  }

  orbTrail(x: number, y: number, z: number): void {
    this.additive.spawn({
      x,
      y,
      z,
      life: 0.1,
      size0: 0.3,
      size1: 0.08,
      color0: [0.25, 0.85, 1, 0.5],
      color1: [0.05, 0.3, 1, 0],
    });
  }

  /** Idle shimmer rising off a jump pad. */
  padIdle(x: number, y: number, z: number): void {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * 0.7;
    this.additive.spawn({
      x: x + Math.cos(a) * r,
      y,
      z: z + Math.sin(a) * r,
      vy: rand(1.2, 2.6),
      life: rand(0.5, 0.9),
      size0: 0.12,
      size1: 0.03,
      color0: [0.35, 0.9, 1, 0.8],
      color1: [0.1, 0.5, 1, 0],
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

    for (const l of this.lights) if (l.life > 0) l.life -= dt;
    this.uploadLights(cameraPos);

    for (const d of this.glows) {
      if (!d.mesh.visible) continue;
      d.life -= dt;
      if (d.life <= 0) {
        d.mesh.visible = false;
        continue;
      }
      d.material.opacity = d.opacity * Math.min(1, d.life / d.fade);
    }

    for (const pool of [this.rings, this.shells]) {
      for (const r of pool) {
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
    }

    if (this.ringUniforms) {
      const pos = this.ringUniforms.ringPos.value;
      const col = this.ringUniforms.ringCol.value;
      const list = this.groundRings;
      for (let i = list.length - 1; i >= 0; i--) {
        list[i].age += dt;
        if (list[i].age >= list[i].life) list.splice(i, 1);
      }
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
}
