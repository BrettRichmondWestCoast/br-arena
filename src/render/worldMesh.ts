// Turns the map's brushes into renderable geometry with baked lighting.
//
// Every visible brush face is diced on a world-aligned grid and each grid
// node gets a light value computed by ray casting against the brushes: sun
// with soft shadows, light from the open sky, ambient occlusion and coloured
// point lights. The result is stored per vertex and interpolated, which
// gives the smooth, low-frequency look of classic lightmaps and costs nothing
// at runtime. Dynamic lights (rockets, explosions) are added in the shader.

import * as THREE from 'three';
import { type BrushFace, CollisionWorld, MASK_SHOT, Trace } from '../sim/collision';
import type { MapData } from '../sim/mapdef';
import { vec3 } from '../sim/vec';
import type { LoadedMaterial } from './textures';

export const MAX_DLIGHTS = 8;

/** Uniforms shared by every world material so dynamic lights are set once. */
export interface WorldUniforms {
  dlPos: { value: THREE.Vector4[] };
  dlColor: { value: THREE.Vector3[] };
}

export function createWorldUniforms(): WorldUniforms {
  return {
    dlPos: { value: Array.from({ length: MAX_DLIGHTS }, () => new THREE.Vector4(0, -1000, 0, 1)) },
    dlColor: { value: Array.from({ length: MAX_DLIGHTS }, () => new THREE.Vector3()) },
  };
}

const VERT = /* glsl */ `
attribute vec3 light;
varying vec2 vUv;
varying vec3 vLight;
varying vec3 vWorldPos;
varying vec3 vNormal;
void main() {
  vUv = uv;
  vLight = light;
  vWorldPos = position;
  vNormal = normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform sampler2D map;
uniform float emissive;
uniform vec4 dlPos[${MAX_DLIGHTS}];
uniform vec3 dlColor[${MAX_DLIGHTS}];
varying vec2 vUv;
varying vec3 vLight;
varying vec3 vWorldPos;
varying vec3 vNormal;
void main() {
  vec3 albedo = texture2D(map, vUv).rgb;
  vec3 l = vLight;
  if (emissive <= 0.0) {
    for (int i = 0; i < ${MAX_DLIGHTS}; i++) {
      vec3 d = dlPos[i].xyz - vWorldPos;
      float dist = length(d);
      float a = max(0.0, 1.0 - dist / dlPos[i].w);
      float ndl = max(dot(vNormal, d / max(dist, 0.001)), 0.0) * 0.75 + 0.25;
      l += dlColor[i] * (a * a * ndl);
    }
  }
  vec3 c = albedo * l;
  // Over-bright surfaces keep their hue instead of clipping to white.
  float m = max(c.r, max(c.g, c.b));
  if (m > 1.0) c = mix(c / m, vec3(1.0), min((m - 1.0) * 0.35, 0.6));
  gl_FragColor = vec4(c, 1.0);
}
`;

// --- lighting ----------------------------------------------------------------

const SKY_RAYS = 16;
const AO_DIST = 2.5;
const FAR = 90;
const SAMPLE_LIFT = 0.05;
/** Fraction of sunlight a surface reflects in the bounce pass (pushed a little for looks). */
const BOUNCE_ALBEDO = 0.6;

const tr = new Trace();
const rayFrom = vec3();
const rayTo = vec3();

/** Cosine-weighted hemisphere directions (z along the normal), fixed pattern. */
const HEMI: number[] = (() => {
  const out: number[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < SKY_RAYS; i++) {
    const u = (i + 0.5) / SKY_RAYS;
    const r = Math.sqrt(u);
    const a = i * golden;
    out.push(r * Math.cos(a), r * Math.sin(a), Math.sqrt(1 - u));
  }
  return out;
})();

class Lighter {
  private readonly col: CollisionWorld;
  private readonly map: MapData;
  private readonly sunRays: number[] = [];
  readonly rgb: [number, number, number] = [0, 0, 0];

  constructor(map: MapData) {
    this.map = map;
    this.col = new CollisionWorld(map.brushes.filter((b) => b.castShadow));
    // A small bundle of rays around the sun direction for soft shadow edges.
    const s = map.sunDir;
    const ux = Math.abs(s.y) < 0.9 ? 0 : 1;
    const uy = Math.abs(s.y) < 0.9 ? 1 : 0;
    // t = normalize(up x s), b = s x t
    let tx = uy * s.z - 0 * s.y;
    let ty = 0 * s.x - ux * s.z;
    let tz = ux * s.y - uy * s.x;
    const tl = Math.hypot(tx, ty, tz);
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const bx = s.y * tz - s.z * ty;
    const by = s.z * tx - s.x * tz;
    const bz = s.x * ty - s.y * tx;
    const spread = 0.035;
    for (const [a, b] of [
      [0, 0],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const dx = s.x + (tx * a + bx * b) * spread;
      const dy = s.y + (ty * a + by * b) * spread;
      const dz = s.z + (tz * a + bz * b) * spread;
      const l = Math.hypot(dx, dy, dz);
      this.sunRays.push(dx / l, dy / l, dz / l);
    }
  }

  /** Is this sample point buried inside geometry? */
  inSolid(x: number, y: number, z: number): boolean {
    return this.col.pointInSolid(x, y, z, MASK_SHOT, 0.01);
  }

  /** Light arriving at a surface point with the given normal. Result in `rgb`. */
  lightAt(px: number, py: number, pz: number, nx: number, ny: number, nz: number): void {
    const col = this.col;
    const map = this.map;

    // Orthonormal tangent frame for the hemisphere samples: t = normalize(a x n)
    // for whichever of the Y and X axes is less aligned with the normal.
    let tx: number;
    let ty: number;
    let tz: number;
    if (Math.abs(ny) < 0.9) {
      tx = nz;
      ty = 0;
      tz = -nx;
    } else {
      tx = 0;
      ty = -nz;
      tz = ny;
    }
    const tl = Math.hypot(tx, ty, tz);
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;

    let sky = 0;
    let occluded = 0;
    let bounce = 0;
    const s = map.sunDir;
    for (let i = 0; i < SKY_RAYS; i++) {
      const lx = HEMI[i * 3];
      const ly = HEMI[i * 3 + 1];
      const lz = HEMI[i * 3 + 2];
      const dx = tx * lx + bx * ly + nx * lz;
      const dy = ty * lx + by * ly + ny * lz;
      const dz = tz * lx + bz * ly + nz * lz;
      rayFrom.x = px;
      rayFrom.y = py;
      rayFrom.z = pz;
      rayTo.x = px + dx * FAR;
      rayTo.y = py + dy * FAR;
      rayTo.z = pz + dz * FAR;
      col.traceRay(tr, rayFrom, rayTo, MASK_SHOT);
      if (tr.fraction === 1) {
        // Reached open sky. Rays towards the horizon and below carry less light.
        const w = dy * 1.5 + 0.35;
        sky += 0.25 + 0.75 * (w < 0 ? 0 : w > 1 ? 1 : w);
        continue;
      }
      if (tr.fraction * FAR < AO_DIST) occluded++;
      // One bounce of sunlight: if the surface this ray landed on is in the
      // sun, it reflects some of that back at us. This is what stops shaded
      // walls beside a sunlit floor from going black.
      const hn = tr.normal;
      const facing = hn.x * s.x + hn.y * s.y + hn.z * s.z;
      if (facing > 0) {
        const hx = tr.endpos.x + hn.x * 0.03;
        const hy = tr.endpos.y + hn.y * 0.03;
        const hz = tr.endpos.z + hn.z * 0.03;
        if (!col.rayBlocked(hx, hy, hz, hx + s.x * FAR, hy + s.y * FAR, hz + s.z * FAR, MASK_SHOT)) bounce += facing;
      }
    }
    sky /= SKY_RAYS;
    bounce = (bounce / SKY_RAYS) * BOUNCE_ALBEDO;
    const ao = 1 - 0.7 * (occluded / SKY_RAYS);

    let r = map.ambientColor[0] * ao + map.skyColor[0] * sky + map.sunColor[0] * bounce;
    let g = map.ambientColor[1] * ao + map.skyColor[1] * sky + map.sunColor[1] * bounce * 0.94;
    let b = map.ambientColor[2] * ao + map.skyColor[2] * sky + map.sunColor[2] * bounce * 0.86;

    // Sun.
    const ndl = nx * s.x + ny * s.y + nz * s.z;
    if (ndl > 0) {
      const rays = this.sunRays;
      let lit = 0;
      const n = rays.length / 3;
      for (let i = 0; i < n; i++) {
        if (
          !col.rayBlocked(px, py, pz, px + rays[i * 3] * FAR, py + rays[i * 3 + 1] * FAR, pz + rays[i * 3 + 2] * FAR, MASK_SHOT)
        ) {
          lit++;
        }
      }
      const k = (ndl * lit) / n;
      r += map.sunColor[0] * k;
      g += map.sunColor[1] * k;
      b += map.sunColor[2] * k;
    }

    // Point lights.
    for (const l of map.lights) {
      const dx = l.pos.x - px;
      const dy = l.pos.y - py;
      const dz = l.pos.z - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= l.radius * l.radius) continue;
      const d = Math.sqrt(d2);
      // Wrapped diffuse so surfaces beside a lamp still catch some light.
      const lambert = ((nx * dx + ny * dy + nz * dz) / (d || 1) + 0.3) / 1.3;
      if (lambert <= 0) continue;
      if (col.rayBlocked(px, py, pz, l.pos.x, l.pos.y, l.pos.z, MASK_SHOT)) continue;
      const fall = 1 - d / l.radius;
      const k = fall * fall * lambert * l.intensity;
      r += l.color[0] * k;
      g += l.color[1] * k;
      b += l.color[2] * k;
    }

    this.rgb[0] = r;
    this.rgb[1] = g;
    this.rgb[2] = b;
  }
}

// --- geometry ------------------------------------------------------------------

class Buffers {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  lights: number[] = [];
  indices: number[] = [];
  count = 0;
}

type P2 = [number, number];

/** Clip a 2D polygon to the half-plane coord >= lo (or <= hi) on one axis. */
function clipAxis(poly: P2[], axis: 0 | 1, limit: number, keepGreater: boolean): P2[] {
  const out: P2[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const da = keepGreater ? a[axis] - limit : limit - a[axis];
    const db = keepGreater ? b[axis] - limit : limit - b[axis];
    if (da >= 0) out.push(a);
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      const p: P2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      p[axis] = limit; // exact, so neighbouring cells share vertices
      out.push(p);
    }
  }
  return out;
}

function polyArea(poly: P2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

/** Dice one face, light it, and append it to the buffers. Returns false if the face is hidden. */
function emitFace(face: BrushFace, mat: LoadedMaterial, lighter: Lighter, out: Buffers): boolean {
  const pl = face.plane;
  const n = [pl.nx, pl.ny, pl.nz];
  const ax = Math.abs(pl.nx);
  const ay = Math.abs(pl.ny);
  const az = Math.abs(pl.nz);

  // Project along the dominant axis `w`, leaving 2D coordinates (u, v).
  let u: 0 | 1 | 2;
  let v: 0 | 1 | 2;
  let w: 0 | 1 | 2;
  if (ay >= ax && ay >= az) {
    u = 0;
    v = 2;
    w = 1;
  } else if (ax >= az) {
    u = 2;
    v = 1;
    w = 0;
  } else {
    u = 0;
    v = 1;
    w = 2;
  }

  const poly: P2[] = face.verts.map((p) => {
    const c = [p.x, p.y, p.z];
    return [c[u], c[v]] as P2;
  });
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const p of poly) {
    if (p[0] < uMin) uMin = p[0];
    if (p[0] > uMax) uMax = p[0];
    if (p[1] < vMin) vMin = p[1];
    if (p[1] > vMax) vMax = p[1];
  }

  // Does counter-clockwise in (u, v) face along the normal? If not, flip triangles.
  // (u x v) points along +w for the (x,y)->z case and its cyclic equivalents.
  const uvCross = u === 0 && v === 1 ? 1 : u === 2 && v === 1 ? -1 : -1; // sign of (e_u x e_v) . e_w
  const facing = uvCross * n[w] * polyArea(poly);
  const flip = facing < 0;

  const def = mat.def;
  const fixedLight = def.emissive ?? def.flatLight;

  // Floors get a finer grid: that's where shadows land and where you look most.
  let step = pl.ny > 0.5 ? 0.5 : 1;
  while ((uMax - uMin) / step > 180 || (vMax - vMin) / step > 180) step *= 2;
  if (fixedLight !== undefined) step = Math.max(uMax - uMin, vMax - vMin) + 1;

  const gu0 = Math.floor(uMin / step + 1e-6) * step;
  const gv0 = Math.floor(vMin / step + 1e-6) * step;
  const nu = Math.max(1, Math.ceil((uMax - gu0) / step - 1e-6));
  const nv = Math.max(1, Math.ceil((vMax - gv0) / step - 1e-6));

  const pos3 = (pu: number, pv: number, o: number[]): void => {
    o[u] = pu;
    o[v] = pv;
    o[w] = (pl.d - n[u] * pu - n[v] * pv) / n[w];
  };

  // --- light grid ---
  const cols = nu + 1;
  const rows = nv + 1;
  const grid = new Float32Array(cols * rows * 3);
  const valid = new Uint8Array(cols * rows);
  let anyValid = false;
  const p = [0, 0, 0];
  if (fixedLight !== undefined) {
    grid.fill(fixedLight);
    valid.fill(1);
    anyValid = true;
  } else {
    // Sample slightly inside the face so edge nodes don't sit in neighbouring walls.
    const inset = 0.04;
    const uLo = Math.min(uMin + inset, (uMin + uMax) / 2);
    const uHi = Math.max(uMax - inset, (uMin + uMax) / 2);
    const vLo = Math.min(vMin + inset, (vMin + vMax) / 2);
    const vHi = Math.max(vMax - inset, (vMin + vMax) / 2);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        let su = gu0 + i * step;
        let sv = gv0 + j * step;
        su = su < uLo ? uLo : su > uHi ? uHi : su;
        sv = sv < vLo ? vLo : sv > vHi ? vHi : sv;
        pos3(su, sv, p);
        const x = p[0] + pl.nx * SAMPLE_LIFT;
        const y = p[1] + pl.ny * SAMPLE_LIFT;
        const z = p[2] + pl.nz * SAMPLE_LIFT;
        if (lighter.inSolid(x, y, z)) continue;
        lighter.lightAt(x, y, z, pl.nx, pl.ny, pl.nz);
        const k = (j * cols + i) * 3;
        grid[k] = lighter.rgb[0];
        grid[k + 1] = lighter.rgb[1];
        grid[k + 2] = lighter.rgb[2];
        valid[j * cols + i] = 1;
        anyValid = true;
      }
    }
    // Every sample buried: the face is covered by another brush. Don't draw it.
    if (!anyValid) return false;

    // Fill buried samples from their lit neighbours so darkness doesn't bleed
    // out from under walls.
    for (let pass = 0; pass < 8; pass++) {
      let changed = false;
      const next = valid.slice();
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          if (valid[j * cols + i]) continue;
          let r = 0;
          let g = 0;
          let b = 0;
          let c = 0;
          for (let dj = -1; dj <= 1; dj++) {
            for (let di = -1; di <= 1; di++) {
              const ii = i + di;
              const jj = j + dj;
              if (ii < 0 || jj < 0 || ii >= cols || jj >= rows || !valid[jj * cols + ii]) continue;
              const k = (jj * cols + ii) * 3;
              r += grid[k];
              g += grid[k + 1];
              b += grid[k + 2];
              c++;
            }
          }
          if (c > 0) {
            const k = (j * cols + i) * 3;
            grid[k] = r / c;
            grid[k + 1] = g / c;
            grid[k + 2] = b / c;
            next[j * cols + i] = 1;
            changed = true;
          }
        }
      }
      valid.set(next);
      if (!changed) break;
    }
  }

  // --- dice into grid cells ---
  const uSpan = uMax - uMin || 1;
  const vSpan = vMax - vMin || 1;
  for (let i = 0; i < nu; i++) {
    const a = gu0 + i * step;
    const b = a + step;
    if (b <= uMin || a >= uMax) continue;
    let strip = poly;
    if (a > uMin) strip = clipAxis(strip, 0, a, true);
    if (b < uMax) strip = clipAxis(strip, 0, b, false);
    if (strip.length < 3) continue;
    for (let j = 0; j < nv; j++) {
      const c = gv0 + j * step;
      const d = c + step;
      if (d <= vMin || c >= vMax) continue;
      let cell = strip;
      if (c > vMin) cell = clipAxis(cell, 1, c, true);
      if (d < vMax) cell = clipAxis(cell, 1, d, false);
      if (cell.length < 3 || Math.abs(polyArea(cell)) < 1e-9) continue;

      const base = out.count;
      for (const q of cell) {
        pos3(q[0], q[1], p);
        out.positions.push(p[0], p[1], p[2]);
        out.normals.push(pl.nx, pl.ny, pl.nz);
        if (def.fit) out.uvs.push((q[0] - uMin) / uSpan, (q[1] - vMin) / vSpan);
        else out.uvs.push(q[0] / def.scale, q[1] / def.scale);

        // Bilinear lookup in the light grid.
        let fu = (q[0] - gu0) / step;
        let fv = (q[1] - gv0) / step;
        fu = fu < 0 ? 0 : fu > nu ? nu : fu;
        fv = fv < 0 ? 0 : fv > nv ? nv : fv;
        const i0 = Math.min(nu - 1, Math.floor(fu));
        const j0 = Math.min(nv - 1, Math.floor(fv));
        const tu = fu - i0;
        const tv = fv - j0;
        const k00 = (j0 * cols + i0) * 3;
        const k10 = k00 + 3;
        const k01 = k00 + cols * 3;
        const k11 = k01 + 3;
        for (let ch = 0; ch < 3; ch++) {
          const top = grid[k00 + ch] + (grid[k10 + ch] - grid[k00 + ch]) * tu;
          const bot = grid[k01 + ch] + (grid[k11 + ch] - grid[k01 + ch]) * tu;
          out.lights.push(top + (bot - top) * tv);
        }
      }
      out.count += cell.length;
      for (let k = 1; k < cell.length - 1; k++) {
        if (flip) out.indices.push(base, base + k + 1, base + k);
        else out.indices.push(base, base + k, base + k + 1);
      }
    }
  }
  return true;
}

export interface WorldMesh {
  group: THREE.Group;
  triangles: number;
  bakeMs: number;
}

/**
 * Build the static world. Lighting is baked here, in slices so the page
 * stays responsive; `onProgress` receives 0..1.
 */
export async function buildWorldMesh(
  map: MapData,
  materials: Map<string, LoadedMaterial>,
  uniforms: WorldUniforms,
  onProgress?: (f: number) => void,
): Promise<WorldMesh> {
  const t0 = performance.now();
  const lighter = new Lighter(map);
  const fallback = materials.get('wall')!;
  const buffers = new Map<string, Buffers>();

  const faces: { face: BrushFace; mat: LoadedMaterial }[] = [];
  for (const brush of map.brushes) {
    if (!brush.visible) continue;
    for (const face of brush.faces) {
      faces.push({ face, mat: materials.get(face.plane.mat) ?? fallback });
    }
  }

  let slice = performance.now();
  for (let i = 0; i < faces.length; i++) {
    const { face, mat } = faces[i];
    let buf = buffers.get(mat.def.name);
    if (!buf) {
      buf = new Buffers();
      buffers.set(mat.def.name, buf);
    }
    emitFace(face, mat, lighter, buf);
    if (performance.now() - slice > 14) {
      onProgress?.(i / faces.length);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      slice = performance.now();
    }
  }
  onProgress?.(1);

  const group = new THREE.Group();
  group.name = 'world';
  let triangles = 0;
  for (const [name, buf] of buffers) {
    if (buf.count === 0) continue;
    const mat = materials.get(name)!;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uvs, 2));
    geo.setAttribute('light', new THREE.Float32BufferAttribute(buf.lights, 3));
    geo.setIndex(buf.count > 65535 ? new THREE.Uint32BufferAttribute(buf.indices, 1) : new THREE.Uint16BufferAttribute(buf.indices, 1));
    geo.computeBoundingSphere();
    triangles += buf.indices.length / 3;
    const material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        map: { value: mat.texture },
        emissive: { value: mat.def.emissive ?? 0 },
        dlPos: uniforms.dlPos,
        dlColor: uniforms.dlColor,
      },
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = `world:${name}`;
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    group.add(mesh);
  }

  return { group, triangles, bakeMs: performance.now() - t0 };
}
