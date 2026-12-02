// CPU-simulated, GPU-instanced billboard particles.
//
// Everything lives in flat typed arrays and is drawn in one call per blend
// mode, so thousands of particles cost very little and nothing is allocated
// while playing.

import * as THREE from 'three';

/** The polygons poly() can draw, in the order it numbers them. */
export const SHAPES = ['triangle', 'square', 'diamond', 'pentagon', 'hexagon', 'octagon'] as const;

export interface ParticleSpawn {
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
  life: number;
  size0: number;
  size1?: number;
  /** Start and end colour (rgb 0..1 plus alpha). End defaults to the start colour at zero alpha. */
  color0: readonly [number, number, number, number];
  color1?: readonly [number, number, number, number];
  gravity?: number;
  /** Fraction of velocity lost per second. */
  drag?: number;
}

const VERT = /* glsl */ `
attribute vec3 offset;
attribute float psize;
attribute vec4 pcolor;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = position.xy * 2.0;
  vColor = pcolor;
  vec4 mv = viewMatrix * vec4(offset, 1.0);
  mv.xy += position.xy * psize;
  gl_Position = projectionMatrix * mv;
}
`;

// Two shapes from one shader. A glow fades smoothly from its centre to
// nothing at its edge. A disc (asked for with an alpha above 1) is solid
// nearly to its edge: a ball of light with a definite size, white-hot in the
// middle and its own colour towards the rim.
const FRAG = /* glsl */ `
varying vec2 vUv;
varying vec4 vColor;
void main() {
  float d = length(vUv);
  if (vColor.a > 9.0) {
    // A solid polygon (asked for with an alpha above 10, which also says which): white-hot in the
    // middle, its own colour towards the rim, like a disc with corners.
    float kind = floor((vColor.a - 10.0) * 0.5);
    float sides = kind < 0.5 ? 3.0 : kind < 2.5 ? 4.0 : kind < 3.5 ? 5.0 : kind < 4.5 ? 6.0 : 8.0;
    float seg = 6.2831853 / sides;
    // (A corner points straight up, except on the square, which sits flat.)
    float ang = atan(vUv.x, vUv.y) + (kind > 0.5 && kind < 1.5 ? 0.7853982 : 0.0);
    float q = d * cos(mod(ang, seg) - seg * 0.5) / cos(seg * 0.5);
    gl_FragColor = vec4(mix(vec3(1.0), vColor.rgb, 0.78 + 0.22 * q), (vColor.a - 10.0 - kind * 2.0) * (1.0 - smoothstep(0.84, 0.97, q)));
  } else if (vColor.a > 3.0) {
    // A thin ring (asked for with an alpha above 3): a band of colour near the rim and nothing inside it.
    float band = smoothstep(0.74, 0.84, d) * (1.0 - smoothstep(0.9, 1.0, d));
    gl_FragColor = vec4(vColor.rgb, (vColor.a - 3.0) * band);
  } else if (vColor.a > 1.0) {
    float edge = 1.0 - smoothstep(0.8, 1.0, d);
    gl_FragColor = vec4(mix(vec3(1.0), vColor.rgb, 0.5 + 0.5 * d * d), (vColor.a - 1.0) * edge);
  } else {
    float a = 1.0 - smoothstep(0.0, 1.0, d);
    gl_FragColor = vec4(vColor.rgb, vColor.a * a * a);
  }
}
`;

const STRIDE = 20;
// Per-particle layout in `data`:
// 0-2 pos, 3-5 vel, 6 life, 7 maxLife, 8 size0, 9 size1,
// 10-13 colour0, 14-17 colour1, 18 gravity, 19 drag

export class ParticleSystem {
  readonly mesh: THREE.Mesh;
  private readonly max: number;
  private readonly data: Float32Array;
  private count = 0;
  /** Sprites to draw this frame only: x, y, z, size, r, g, b, a. */
  private readonly frame: number[] = [];
  private readonly offsets: THREE.InstancedBufferAttribute;
  private readonly sizes: THREE.InstancedBufferAttribute;
  private readonly colors: THREE.InstancedBufferAttribute;
  private readonly geometry: THREE.InstancedBufferGeometry;

  constructor(max: number, additive: boolean) {
    this.max = max;
    this.data = new Float32Array(max * STRIDE);

    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.getAttribute('position'));
    this.offsets = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.sizes = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
    this.colors = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    this.offsets.setUsage(THREE.DynamicDrawUsage);
    this.sizes.setUsage(THREE.DynamicDrawUsage);
    this.colors.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('offset', this.offsets);
    geo.setAttribute('psize', this.sizes);
    geo.setAttribute('pcolor', this.colors);
    geo.instanceCount = 0;
    this.geometry = geo;

    const material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 20 : 10;
    this.mesh.name = additive ? 'particles:add' : 'particles:alpha';
  }

  spawn(p: ParticleSpawn): void {
    if (this.count >= this.max) return;
    const d = this.data;
    const k = this.count * STRIDE;
    d[k] = p.x;
    d[k + 1] = p.y;
    d[k + 2] = p.z;
    d[k + 3] = p.vx ?? 0;
    d[k + 4] = p.vy ?? 0;
    d[k + 5] = p.vz ?? 0;
    d[k + 6] = p.life;
    d[k + 7] = p.life;
    d[k + 8] = p.size0;
    d[k + 9] = p.size1 ?? p.size0;
    const c0 = p.color0;
    d[k + 10] = c0[0];
    d[k + 11] = c0[1];
    d[k + 12] = c0[2];
    d[k + 13] = c0[3];
    const c1 = p.color1;
    d[k + 14] = c1 ? c1[0] : c0[0];
    d[k + 15] = c1 ? c1[1] : c0[1];
    d[k + 16] = c1 ? c1[2] : c0[2];
    d[k + 17] = c1 ? c1[3] : 0;
    d[k + 18] = p.gravity ?? 0;
    d[k + 19] = p.drag ?? 0;
    this.count++;
  }

  /**
   * Draw one glow this frame, in the same draw call as the particles. This is
   * how everything that is simply "a light" gets on screen (orbs, halos,
   * shots), however many of them there are. Call before update().
   */
  sprite(x: number, y: number, z: number, size: number, r: number, g: number, b: number, a: number): void {
    this.frame.push(x, y, z, size, r, g, b, a > 1 ? 1 : a);
  }

  /**
   * Draw one solid ball of light this frame, `size` across: bright white in
   * the middle, the given colour at its rim, with a definite edge. `a` is 0..1.
   */
  /**
   * Draw one solid polygon of light this frame, `size` from corner to
   * opposite corner. `shape` is one of SHAPES, by index.
   */
  poly(x: number, y: number, z: number, size: number, r: number, g: number, b: number, a: number, shape: number): void {
    this.frame.push(x, y, z, size, r, g, b, 10 + shape * 2 + (a > 0.999 ? 0.999 : a));
  }

  /** A thin ring of colour, for this frame only. */
  ring(x: number, y: number, z: number, size: number, r: number, g: number, b: number, a: number): void {
    this.frame.push(x, y, z, size, r, g, b, 3 + (a > 1 ? 1 : a));
  }

  disc(x: number, y: number, z: number, size: number, r: number, g: number, b: number, a: number): void {
    this.frame.push(x, y, z, size, r, g, b, 1 + (a > 1 ? 1 : a));
  }

  update(dt: number): void {
    const d = this.data;
    const off = this.offsets.array as Float32Array;
    const siz = this.sizes.array as Float32Array;
    const col = this.colors.array as Float32Array;
    let n = this.count;
    for (let i = 0; i < n; ) {
      const k = i * STRIDE;
      const life = d[k + 6] - dt;
      if (life <= 0) {
        // Remove by moving the last particle into this slot.
        n--;
        if (i !== n) d.copyWithin(k, n * STRIDE, n * STRIDE + STRIDE);
        continue;
      }
      d[k + 6] = life;
      const damp = Math.max(0, 1 - d[k + 19] * dt);
      d[k + 3] *= damp;
      d[k + 4] = d[k + 4] * damp - d[k + 18] * dt;
      d[k + 5] *= damp;
      d[k] += d[k + 3] * dt;
      d[k + 1] += d[k + 4] * dt;
      d[k + 2] += d[k + 5] * dt;

      const t = 1 - life / d[k + 7];
      off[i * 3] = d[k];
      off[i * 3 + 1] = d[k + 1];
      off[i * 3 + 2] = d[k + 2];
      siz[i] = d[k + 8] + (d[k + 9] - d[k + 8]) * t;
      col[i * 4] = d[k + 10] + (d[k + 14] - d[k + 10]) * t;
      col[i * 4 + 1] = d[k + 11] + (d[k + 15] - d[k + 11]) * t;
      col[i * 4 + 2] = d[k + 12] + (d[k + 16] - d[k + 12]) * t;
      col[i * 4 + 3] = d[k + 13] + (d[k + 17] - d[k + 13]) * t;
      i++;
    }
    this.count = n;
    // This frame's sprites go after the live particles.
    const f = this.frame;
    for (let k = 0; k + 7 < f.length && n < this.max; k += 8, n++) {
      off[n * 3] = f[k];
      off[n * 3 + 1] = f[k + 1];
      off[n * 3 + 2] = f[k + 2];
      siz[n] = f[k + 3];
      col[n * 4] = f[k + 4];
      col[n * 4 + 1] = f[k + 5];
      col[n * 4 + 2] = f[k + 6];
      col[n * 4 + 3] = f[k + 7];
    }
    f.length = 0;
    this.geometry.instanceCount = n;
    if (n > 0) {
      this.offsets.clearUpdateRanges();
      this.offsets.addUpdateRange(0, n * 3);
      this.offsets.needsUpdate = true;
      this.sizes.clearUpdateRanges();
      this.sizes.addUpdateRange(0, n);
      this.sizes.needsUpdate = true;
      this.colors.clearUpdateRanges();
      this.colors.addUpdateRange(0, n * 4);
      this.colors.needsUpdate = true;
    }
    this.mesh.visible = n > 0;
  }

  get activeCount(): number {
    return this.count;
  }
}
