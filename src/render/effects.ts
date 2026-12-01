// Visual effects: explosions, impacts, decals, blast rings and the dynamic
// lights that make shots light up the level.

import * as THREE from 'three';
import type { Vec3 } from '../sim/vec';
import { ParticleSystem } from './particles';
import { MAX_DLIGHTS, type WorldUniforms } from './worldMesh';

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

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const tmpV = new THREE.Vector3();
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
  readonly additive = new ParticleSystem(3000, true);
  readonly smoke = new ParticleSystem(1200, false);

  private readonly uniforms: WorldUniforms;
  private readonly lights: TimedLight[] = [];
  /** Lights submitted for just this frame (projectile glows): x,y,z,r,g,b,radius. */
  private readonly frameLights: number[] = [];
  private readonly scorch: Decal[] = [];
  private readonly glows: Decal[] = [];
  private scorchIdx = 0;
  private glowIdx = 0;
  private readonly rings: Ring[] = [];
  private readonly shells: Ring[] = [];
  private readonly sortScratch: { score: number; x: number; y: number; z: number; r: number; g: number; b: number; radius: number }[] = [];

  constructor(scene: THREE.Scene, uniforms: WorldUniforms, glowTex: THREE.Texture, scorchTex: THREE.Texture) {
    this.uniforms = uniforms;
    scene.add(this.additive.mesh, this.smoke.mesh);

    const plane = new THREE.PlaneGeometry(1, 1);
    const makeDecal = (tex: THREE.Texture, additive: boolean): Decal => {
      const material = new THREE.MeshBasicMaterial({
        map: tex,
        color: additive ? 0xffffff : 0x000000,
        transparent: true,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      });
      const mesh = new THREE.Mesh(plane, material);
      mesh.visible = false;
      mesh.renderOrder = additive ? 6 : 5;
      scene.add(mesh);
      return { mesh, material, life: 0, fade: 1, opacity: 1 };
    };
    for (let i = 0; i < 40; i++) this.scorch.push(makeDecal(scorchTex, false));
    for (let i = 0; i < 24; i++) this.glows.push(makeDecal(glowTex, true));

    const ringGeo = new THREE.RingGeometry(0.8, 1, 48);
    const shellGeo = new THREE.SphereGeometry(1, 24, 14);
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
    for (let i = 0; i < 16; i++) this.rings.push(makeRing(ringGeo));
    for (let i = 0; i < 8; i++) this.shells.push(makeRing(shellGeo));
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

    if (n > MAX_DLIGHTS) {
      // Partial selection sort: only the top few matter.
      for (let i = 0; i < MAX_DLIGHTS; i++) {
        let best = i;
        for (let j = i + 1; j < n; j++) if (list[j].score > list[best].score) best = j;
        if (best !== i) {
          const t = list[i];
          list[i] = list[best];
          list[best] = t;
        }
      }
    }
    const pos = this.uniforms.dlPos.value;
    const col = this.uniforms.dlColor.value;
    for (let i = 0; i < MAX_DLIGHTS; i++) {
      if (i < n) {
        const e = list[i];
        pos[i].set(e.x, e.y, e.z, e.radius);
        col[i].set(e.r, e.g, e.b);
      } else {
        pos[i].set(0, -1000, 0, 1);
        col[i].set(0, 0, 0);
      }
    }
  }

  // --- decals, rings -----------------------------------------------------------

  private placeDecal(d: Decal, pos: Vec3, normal: Vec3, size: number, life: number, fade: number, opacity: number): void {
    d.mesh.position.set(pos.x + normal.x * 0.02, pos.y + normal.y * 0.02, pos.z + normal.z * 0.02);
    d.mesh.quaternion.setFromUnitVectors(Z_AXIS, tmpV.set(normal.x, normal.y, normal.z));
    d.mesh.rotateZ(Math.random() * Math.PI * 2);
    d.mesh.scale.set(size, size, 1);
    d.mesh.visible = true;
    d.life = life;
    d.fade = fade;
    d.opacity = opacity;
    d.material.opacity = opacity;
  }

  private scorchMark(pos: Vec3, normal: Vec3, size: number, opacity = 0.85): void {
    this.placeDecal(this.scorch[this.scorchIdx], pos, normal, size, 14, 4, opacity);
    this.scorchIdx = (this.scorchIdx + 1) % this.scorch.length;
  }

  private glowMark(pos: Vec3, normal: Vec3, size: number, color: number, life: number): void {
    const d = this.glows[this.glowIdx];
    d.material.color.setHex(color);
    this.placeDecal(d, pos, normal, size, life, life, 1);
    this.glowIdx = (this.glowIdx + 1) % this.glows.length;
  }

  private ring(
    pool: Ring[],
    pos: Vec3,
    normal: Vec3 | null,
    r0: number,
    r1: number,
    life: number,
    color: number,
    opacity: number,
  ): void {
    const r = pool.find((q) => !q.active) ?? pool[0];
    r.active = true;
    r.age = 0;
    r.life = life;
    r.r0 = r0;
    r.r1 = r1;
    r.opacity = opacity;
    r.material.color.setHex(color);
    r.material.opacity = opacity;
    if (normal) {
      r.mesh.position.set(pos.x + normal.x * 0.04, pos.y + normal.y * 0.04, pos.z + normal.z * 0.04);
      r.mesh.quaternion.setFromUnitVectors(Z_AXIS, tmpV.set(normal.x, normal.y, normal.z));
    } else {
      r.mesh.position.set(pos.x, pos.y, pos.z);
      r.mesh.quaternion.identity();
    }
    r.mesh.scale.setScalar(r0);
    r.mesh.visible = true;
  }

  // --- the effects themselves ----------------------------------------------------

  /** Rocket explosion. `splashRadius` sizes the blast ring so the damage area is readable. */
  explosion(pos: Vec3, normal: Vec3, onSurface: boolean, splashRadius: number): void {
    const { x, y, z } = pos;
    const nx = normal.x;
    const ny = normal.y;
    const nz = normal.z;
    // Lift the fireball off the surface a little.
    const cx = x + nx * 0.25;
    const cy = y + ny * 0.25;
    const cz = z + nz * 0.25;

    this.addLight(cx, cy, cz, 2.6, 1.5, 0.6, 15, 0.5);

    // Core flash.
    this.additive.spawn({ x: cx, y: cy, z: cz, life: 0.12, size0: 3.2, size1: 6, color0: [1, 0.95, 0.8, 1] });
    // Fireball.
    for (let i = 0; i < 16; i++) {
      hemi(nx, ny, nz, 1);
      const s = rand(1.5, 6.5);
      this.additive.spawn({
        x: cx + dirOut.x * 0.2,
        y: cy + dirOut.y * 0.2,
        z: cz + dirOut.z * 0.2,
        vx: dirOut.x * s,
        vy: dirOut.y * s + 0.8,
        vz: dirOut.z * s,
        life: rand(0.22, 0.5),
        size0: rand(1.0, 1.7),
        size1: rand(2.2, 3.4),
        color0: [1, 0.72, 0.3, 0.9],
        color1: [0.75, 0.16, 0.03, 0],
        drag: 3.2,
      });
    }
    // Sparks.
    for (let i = 0; i < 26; i++) {
      hemi(nx, ny, nz, 1);
      const s = rand(7, 22);
      this.additive.spawn({
        x: cx,
        y: cy,
        z: cz,
        vx: dirOut.x * s,
        vy: dirOut.y * s + 2,
        vz: dirOut.z * s,
        life: rand(0.35, 0.95),
        size0: rand(0.1, 0.2),
        size1: 0.03,
        color0: [1, 0.85, 0.5, 1],
        color1: [1, 0.3, 0.05, 0],
        gravity: 20,
        drag: 1.2,
      });
    }
    // Smoke.
    for (let i = 0; i < 9; i++) {
      hemi(nx, ny, nz, 1);
      const s = rand(0.6, 2.6);
      this.smoke.spawn({
        x: cx + dirOut.x * 0.4,
        y: cy + dirOut.y * 0.4,
        z: cz + dirOut.z * 0.4,
        vx: dirOut.x * s,
        vy: dirOut.y * s + rand(0.8, 1.8),
        vz: dirOut.z * s,
        life: rand(0.9, 1.7),
        size0: rand(0.9, 1.5),
        size1: rand(2.8, 4.2),
        color0: [0.2, 0.19, 0.18, 0.5],
        color1: [0.12, 0.12, 0.12, 0],
        drag: 1.6,
      });
    }

    this.ring(this.shells, { x: cx, y: cy, z: cz }, null, splashRadius * 0.25, splashRadius, 0.28, 0xff8a3a, 0.2);
    if (onSurface) {
      this.ring(this.rings, pos, normal, 0.4, splashRadius, 0.32, 0xffa050, 0.7);
      this.scorchMark(pos, normal, rand(2.6, 3.4));
      this.glowMark(pos, normal, 1.8, 0xff6a20, 0.9);
    }
  }

  orbImpact(pos: Vec3, normal: Vec3, onSurface: boolean, splashRadius: number): void {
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
      this.ring(this.rings, pos, normal, 0.12, splashRadius, 0.16, 0x58e8ff, 0.8);
      this.scorchMark(pos, normal, rand(0.5, 0.7), 0.55);
      this.glowMark(pos, normal, 0.7, 0x2fd0ff, 0.5);
    }
  }

  laserImpact(pos: Vec3, normal: Vec3, onSurface: boolean): void {
    const { x, y, z } = pos;
    this.addLight(x + normal.x * 0.2, y + normal.y * 0.2, z + normal.z * 0.2, 1.6, 0.4, 1.5, 7, 0.25);
    this.additive.spawn({ x, y, z, life: 0.12, size0: 1.2, size1: 2.6, color0: [1, 0.8, 1, 1] });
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
        gravity: 12,
        drag: 2,
      });
    }
    if (onSurface) {
      this.scorchMark(pos, normal, rand(0.55, 0.75), 0.8);
      this.glowMark(pos, normal, 0.9, 0xff40e0, 1.4);
      this.ring(this.rings, pos, normal, 0.1, 0.8, 0.2, 0xff60f0, 0.8);
    }
  }

  /** A target popping. */
  targetBurst(pos: Vec3, color: THREE.Color, radius: number): void {
    const { x, y, z } = pos;
    this.addLight(x, y, z, color.r * 1.6 + 0.4, color.g * 1.6 + 0.4, color.b * 1.6 + 0.4, 9, 0.35);
    this.additive.spawn({ x, y, z, life: 0.14, size0: radius * 2, size1: radius * 5, color0: [1, 1, 1, 0.9] });
    for (let i = 0; i < 22; i++) {
      hemi(0, 1, 0, 1);
      if (Math.random() < 0.5) dirOut.y = -dirOut.y;
      const s = rand(3, 13);
      this.additive.spawn({
        x: x + dirOut.x * radius * 0.6,
        y: y + dirOut.y * radius * 0.6,
        z: z + dirOut.z * radius * 0.6,
        vx: dirOut.x * s,
        vy: dirOut.y * s + 2,
        vz: dirOut.z * s,
        life: rand(0.3, 0.8),
        size0: rand(0.18, 0.4),
        size1: 0.04,
        color0: [color.r * 0.8 + 0.2, color.g * 0.8 + 0.2, color.b * 0.8 + 0.2, 1],
        color1: [color.r, color.g, color.b, 0],
        gravity: 14,
        drag: 1.5,
      });
    }
    this.ring(this.shells, pos, null, radius, radius * 3.2, 0.25, color.getHex(), 0.35);
  }

  targetSpawn(pos: Vec3, color: THREE.Color, radius: number): void {
    this.ring(this.shells, pos, null, radius * 2.6, radius, 0.3, color.getHex(), 0.3);
  }

  padLaunch(pos: Vec3): void {
    this.addLight(pos.x, pos.y + 0.6, pos.z, 0.3, 1.2, 1.5, 7, 0.4);
    this.ring(this.rings, pos, { x: 0, y: 1, z: 0 }, 0.3, 2.2, 0.35, 0x5fe8ff, 0.8);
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

  /** One puff of rocket exhaust; called along the rocket's path. */
  rocketTrail(x: number, y: number, z: number): void {
    this.smoke.spawn({
      x: x + rand(-0.04, 0.04),
      y: y + rand(-0.04, 0.04),
      z: z + rand(-0.04, 0.04),
      vy: rand(0.1, 0.5),
      life: rand(0.5, 0.9),
      size0: 0.22,
      size1: rand(0.7, 1.1),
      color0: [0.62, 0.6, 0.58, 0.34],
      color1: [0.4, 0.4, 0.4, 0],
      drag: 1,
    });
    this.additive.spawn({
      x,
      y,
      z,
      life: 0.13,
      size0: 0.42,
      size1: 0.12,
      color0: [1, 0.6, 0.2, 0.75],
      color1: [0.8, 0.15, 0.02, 0],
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

  update(dt: number, cameraPos: THREE.Vector3): void {
    this.additive.update(dt);
    this.smoke.update(dt);

    for (const l of this.lights) if (l.life > 0) l.life -= dt;
    this.uploadLights(cameraPos);

    for (const pool of [this.scorch, this.glows]) {
      for (const d of pool) {
        if (!d.mesh.visible) continue;
        d.life -= dt;
        if (d.life <= 0) {
          d.mesh.visible = false;
          continue;
        }
        d.material.opacity = d.opacity * Math.min(1, d.life / d.fade);
      }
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
  }
}
