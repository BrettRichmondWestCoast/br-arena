// Renders a heightfield as smooth, untextured sand.
//
// Built for frame rate. Lighting (low sun with soft shadows, sky light) is
// computed once per grid vertex at load and stored as vertex colour, so the
// fragment shader has almost nothing to do: add a few dynamic lights, a faint
// ripple near the camera so speed is readable, and distance haze. The ground
// is split into chunks that are frustum-culled and drawn at one of three
// levels of detail by distance, which keeps a two-and-a-half kilometre
// landscape to a few tens of thousands of triangles on screen.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MapData, RGB } from '../sim/mapdef';
import type { Heightfield } from '../sim/terrain';

export const TERRAIN_DLIGHTS = 6;
export const TERRAIN_RINGS = 3;

/** Horizon colours for the dusk look, shared with the sky so haze and sky meet seamlessly. */
export const DUSK = {
  horizonWarm: [0.99, 0.56, 0.33] as RGB,
  horizonCool: [0.47, 0.36, 0.56] as RGB,
  mid: [0.24, 0.2, 0.44] as RGB,
  zenith: [0.045, 0.06, 0.17] as RGB,
};

const SAND_LIGHT: RGB = [0.9, 0.77, 0.6];
const SAND_DARK: RGB = [0.8, 0.64, 0.5];

export interface TerrainUniforms {
  /**
   * Baked light for the whole terrain, one texel per height sample: surface
   * normal (x, z), how much sun reaches it, and how strongly a beacon lights it.
   */
  lightTex: { value: THREE.Texture | null };
  /** A coarse map of which beacon's colour applies where. */
  poolTex: { value: THREE.Texture | null };
  /** World (x, z) to texture coordinates: uv = xz * scale + offset. */
  texScale: { value: number };
  texOffset: { value: number };
  sunDir: { value: THREE.Vector3 };
  sunColor: { value: THREE.Vector3 };
  skyColor: { value: THREE.Vector3 };
  ambientColor: { value: THREE.Vector3 };
  camPos: { value: THREE.Vector3 };
  /** Horizontal direction of the sun, for the warm side of the haze. */
  sunAz: { value: THREE.Vector2 };
  fogWarm: { value: THREE.Vector3 };
  fogCool: { value: THREE.Vector3 };
  fogDensity: { value: number };
  dlPos: { value: THREE.Vector4[] };
  dlColor: { value: THREE.Vector3[] };
  /** Expanding rings of light on the ground: xyz centre, w current radius. */
  ringPos: { value: THREE.Vector4[] };
  /** rgb colour (premultiplied by strength), w band width. */
  ringCol: { value: THREE.Vector4[] };
}

export function createTerrainUniforms(map: MapData): TerrainUniforms {
  const az = new THREE.Vector2(map.sunDir.x, map.sunDir.z).normalize();
  const t = map.terrain;
  const n = t.cells + 1;
  return {
    lightTex: { value: null },
    poolTex: { value: null },
    // Texel centres sit exactly on the height samples.
    texScale: { value: 1 / (n * t.cellSize) },
    texOffset: { value: (0.5 - t.origin / t.cellSize) / n },
    sunDir: { value: new THREE.Vector3(map.sunDir.x, map.sunDir.y, map.sunDir.z) },
    sunColor: { value: new THREE.Vector3(...map.sunColor) },
    skyColor: { value: new THREE.Vector3(...map.skyColor) },
    ambientColor: { value: new THREE.Vector3(...map.ambientColor) },
    camPos: { value: new THREE.Vector3() },
    sunAz: { value: az },
    fogWarm: { value: new THREE.Vector3(...DUSK.horizonWarm) },
    fogCool: { value: new THREE.Vector3(...DUSK.horizonCool) },
    fogDensity: { value: 1 / 1500 },
    dlPos: { value: Array.from({ length: TERRAIN_DLIGHTS }, () => new THREE.Vector4(0, -1e4, 0, 1)) },
    dlColor: { value: Array.from({ length: TERRAIN_DLIGHTS }, () => new THREE.Vector3()) },
    ringPos: { value: Array.from({ length: TERRAIN_RINGS }, () => new THREE.Vector4(0, -1e4, 0, 0)) },
    ringCol: { value: Array.from({ length: TERRAIN_RINGS }, () => new THREE.Vector4(0, 0, 0, 1)) },
  };
}

const VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// All of the shading comes from two textures laid over the whole terrain, so
// it is the same whatever level of detail the geometry underneath is at, and
// a shadow's edge is a smooth line rather than a row of triangle teeth.
const FRAG = /* glsl */ `
uniform sampler2D lightTex;
uniform sampler2D poolTex;
uniform float texScale;
uniform float texOffset;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform vec3 skyColor;
uniform vec3 ambientColor;
uniform vec3 camPos;
uniform vec2 sunAz;
uniform vec3 fogWarm;
uniform vec3 fogCool;
uniform float fogDensity;
uniform vec4 dlPos[${TERRAIN_DLIGHTS}];
uniform vec3 dlColor[${TERRAIN_DLIGHTS}];
uniform vec4 ringPos[${TERRAIN_RINGS}];
uniform vec4 ringCol[${TERRAIN_RINGS}];
varying vec3 vWorld;
void main() {
  vec2 uv = vWorld.xz * texScale + texOffset;
  vec4 baked = texture2D(lightTex, uv);
  vec2 nxz = baked.rg * 2.0 - 1.0;
  vec3 n = vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y);

  // Low sun with its baked soft shadow, sky light from above, a little from everywhere.
  vec3 light = sunColor * (baked.b * max(dot(n, sunDir), 0.0)) + skyColor * (0.55 + 0.45 * n.y) + ambientColor;
  // Beacons throw a pool of their own colour on the sand around them. Almost
  // no pixel is near one, so almost none pays for the second lookup.
  if (baked.a > 0.004) light += textureLod(poolTex, uv, 0.0).rgb * baked.a;
  // Sand: one colour, drifting very slightly lighter on crests and darker on steep faces.
  vec3 sand = mix(vec3(${SAND_DARK.join(', ')}), vec3(${SAND_LIGHT.join(', ')}), clamp(0.5 + (n.y - 0.92) * 4.0, 0.0, 1.0));
  vec3 c = sand * light;
  vec3 toFrag = vWorld - camPos;
  float dist = length(toFrag);

  // Wind ripples: barely there, and only close by. Without something on the
  // sand to slide past, there is no sense of how fast you are going.
  float near = clamp(1.0 - dist / 75.0, 0.0, 1.0);
  if (near > 0.0) {
    vec2 p = vWorld.xz;
    float r = sin(dot(p, vec2(1.9, 1.1)) + sin(dot(p, vec2(-0.16, 0.27))) * 1.7);
    c *= 1.0 + r * 0.04 * near * near;
  }

  // Dynamic lights: shots and orbs light the sand as they pass.
  vec3 l = vec3(0.0);
  for (int i = 0; i < ${TERRAIN_DLIGHTS}; i++) {
    vec3 d = dlPos[i].xyz - vWorld;
    float dl = length(d);
    float a = max(0.0, 1.0 - dl / dlPos[i].w);
    float ndl = max(dot(n, d / max(dl, 0.001)), 0.0) * 0.7 + 0.3;
    l += dlColor[i] * (a * a * ndl);
  }
  for (int i = 0; i < ${TERRAIN_RINGS}; i++) {
    float dr = (distance(vWorld, ringPos[i].xyz) - ringPos[i].w) / ringCol[i].w;
    l += ringCol[i].rgb * exp(-dr * dr);
  }
  c += l * 0.85;
  float m = max(c.r, max(c.g, c.b));
  if (m > 1.0) c = mix(c / m, vec3(1.0), min((m - 1.0) * 0.4, 0.7));

  // Haze towards the horizon, warm on the sunward side.
  float f = 1.0 - exp(-pow(dist * fogDensity, 1.5));
  float s = dot(normalize(toFrag.xz + vec2(1e-5)), sunAz) * 0.5 + 0.5;
  c = mix(c, mix(fogCool, fogWarm, s * s), f);
  gl_FragColor = vec4(c, 1.0);
}
`;

/** Cells along one side of a chunk. Must divide the terrain size and be divisible by every LOD stride. */
const CHUNK = 64;
/** Brightness down the middle of a beacon pillar seen from afar (over 1 burns out to white). */
const BEACON_STRENGTH = 1.7;
const LOD_STRIDES = [1, 2, 4, 8];
const LOD_DISTANCES = [0, 400, 800, 1500];
/** Skirts hang this far below chunk edges to hide the seams between detail levels. */
const SKIRT = 5;

/** Radius of the pool of light a beacon throws on the sand. */
const POOL_RADIUS = 110;

/**
 * Light for the whole terrain, one RGBA texel per height sample: surface
 * normal x and z, how much of the sun gets through, and how strongly the
 * nearest beacon lights the sand there.
 */
async function bake(t: Heightfield, map: MapData, onProgress?: (f: number) => void): Promise<Uint8Array> {
  const n = t.cells + 1;
  const cs = t.cellSize;
  const H = t.heights;
  const light = new Uint8Array(n * n * 4);
  const sun = map.sunDir;
  const maxY = t.maxY;
  const origin = t.origin;
  const inv = 1 / cs;
  const PENUMBRA = 0.035;
  const byte = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));

  // Bilinear height: plenty for shadow rays, and much cheaper than bicubic.
  const heightAt = (x: number, z: number): number => {
    let gx = (x - origin) * inv;
    let gz = (z - origin) * inv;
    if (gx < 0) gx = 0;
    else if (gx > t.cells - 1e-3) gx = t.cells - 1e-3;
    if (gz < 0) gz = 0;
    else if (gz > t.cells - 1e-3) gz = t.cells - 1e-3;
    const i = gx | 0;
    const j = gz | 0;
    const fx = gx - i;
    const fz = gz - j;
    const k = j * n + i;
    const a = H[k] + (H[k + 1] - H[k]) * fx;
    const b = H[k + n] + (H[k + n + 1] - H[k + n]) * fx;
    return a + (b - a) * fz;
  };

  let slice = performance.now();
  for (let j = 0; j < n; j++) {
    const z = origin + j * cs;
    for (let i = 0; i < n; i++) {
      const x = origin + i * cs;
      const k = j * n + i;
      const h = H[k];
      // Normal from central differences.
      const hx = (H[j * n + Math.min(i + 1, n - 1)] - H[j * n + Math.max(i - 1, 0)]) / ((Math.min(i + 1, n - 1) - Math.max(i - 1, 0)) * cs);
      const hz = (H[Math.min(j + 1, n - 1) * n + i] - H[Math.max(j - 1, 0) * n + i]) / ((Math.min(j + 1, n - 1) - Math.max(j - 1, 0)) * cs);
      const nl = 1 / Math.sqrt(hx * hx + 1 + hz * hz);
      const nx = -hx * nl;
      const ny = nl;
      const nz = -hz * nl;

      // How much sun reaches this point: a soft shadow from marching towards
      // it over the terrain. Faces turned well away from the sun are dark
      // whatever is in the way, so they skip the march.
      let lit = 0;
      if (nx * sun.x + ny * sun.y + nz * sun.z > -0.15) {
        lit = 1;
        let step = cs * 1.5;
        for (let d = step; lit > 0; d += step) {
          const ry = h + 0.4 + sun.y * d;
          if (ry > maxY) break;
          const clearance = (ry - heightAt(x + sun.x * d, z + sun.z * d)) / d;
          const v = clearance / PENUMBRA;
          if (v < lit) lit = v < 0 ? 0 : v;
          step *= 1.09;
        }
      }
      light[k * 4] = byte(nx * 0.5 + 0.5);
      light[k * 4 + 1] = byte(nz * 0.5 + 0.5);
      light[k * 4 + 2] = byte(lit);

      // Landmarks cast a pool of light onto the sand around them.
      let pool = 0;
      for (const bc of map.beacons) {
        const dx = x - bc.x;
        const dz = z - bc.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < POOL_RADIUS * POOL_RADIUS) {
          const f = 1 - Math.sqrt(d2) / POOL_RADIUS;
          pool = Math.max(pool, f * f * 0.9);
        }
      }
      light[k * 4 + 3] = byte(pool);
    }
    if (performance.now() - slice > 14) {
      onProgress?.((j / n) * 0.8);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      slice = performance.now();
    }
  }
  return light;
}

/** Wrap baked data as a smoothly filtered texture covering the terrain. */
function lightTexture(data: Uint8Array, size: number, anisotropy: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Which beacon's colour lights the sand where: the colour of the nearest one,
 * on a coarse grid. Pools are far smaller than the gaps between beacons, so
 * the grid's blocky edges fall where no pool reaches.
 */
function poolColorTexture(t: Heightfield, map: MapData): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = t.origin + ((i + 0.5) / size) * t.cells * t.cellSize;
      const z = t.origin + ((j + 0.5) / size) * t.cells * t.cellSize;
      let best = Infinity;
      let color: RGB = [0, 0, 0];
      for (const bc of map.beacons) {
        const d = (x - bc.x) ** 2 + (z - bc.z) ** 2;
        if (d < best) {
          best = d;
          color = bc.color;
        }
      }
      const k = (j * size + i) * 4;
      data[k] = Math.round(Math.min(1, color[0]) * 255);
      data[k + 1] = Math.round(Math.min(1, color[1]) * 255);
      data[k + 2] = Math.round(Math.min(1, color[2]) * 255);
      data[k + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Geometry for one chunk at one level of detail, positions relative to (cx, cy, cz). */
function chunkGeometry(t: Heightfield, i0: number, j0: number, stride: number, cx: number, cy: number, cz: number): THREE.BufferGeometry {
  const n = t.cells + 1;
  const m = CHUNK / stride;
  const side = m + 1;
  const count = side * side + side * 4;
  const pos = new Float32Array(count * 3);
  let v = 0;
  const put = (gi: number, gj: number, drop: number): void => {
    pos[v * 3] = t.origin + gi * t.cellSize - cx;
    pos[v * 3 + 1] = t.heights[gj * n + gi] - drop - cy;
    pos[v * 3 + 2] = t.origin + gj * t.cellSize - cz;
    v++;
  };
  for (let b = 0; b <= m; b++) for (let a = 0; a <= m; a++) put(i0 + a * stride, j0 + b * stride, 0);

  const idx: number[] = [];
  for (let b = 0; b < m; b++) {
    for (let a = 0; a < m; a++) {
      const k = b * side + a;
      idx.push(k, k + side, k + 1, k + 1, k + side, k + side + 1);
    }
  }
  // Skirts: a strip hanging down from each edge.
  const edge = (at: (s: number) => [number, number], top: (s: number) => number): void => {
    const base = v;
    for (let s = 0; s <= m; s++) {
      const [gi, gj] = at(s);
      put(gi, gj, SKIRT * stride);
    }
    for (let s = 0; s < m; s++) idx.push(top(s), base + s, top(s + 1), top(s + 1), base + s, base + s + 1);
  };
  edge((s) => [i0 + s * stride, j0], (s) => s);
  edge((s) => [i0 + s * stride, j0 + CHUNK], (s) => m * side + s);
  edge((s) => [i0, j0 + s * stride], (s) => s * side);
  edge((s) => [i0 + CHUNK, j0 + s * stride], (s) => s * side + m);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1));
  geo.computeBoundingSphere();
  return geo;
}

export interface TerrainMesh {
  group: THREE.Group;
  /** Triangles at full detail, and how many chunks there are. */
  triangles: number;
  chunks: number;
  bakeMs: number;
}

export async function buildTerrainMesh(
  map: MapData,
  uniforms: TerrainUniforms,
  maxAnisotropy: number,
  onProgress?: (f: number) => void,
): Promise<TerrainMesh> {
  const t0 = performance.now();
  const t = map.terrain;
  if (t.cells % CHUNK !== 0) throw new Error('terrain size must be a multiple of the chunk size');
  const light = await bake(t, map, onProgress);
  // A little anisotropic filtering keeps the shading crisp where the ground is seen edge-on.
  uniforms.lightTex.value = lightTexture(light, t.cells + 1, Math.min(4, maxAnisotropy));
  uniforms.poolTex.value = poolColorTexture(t, map);

  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    // Skirts are seen from either side; nothing else is ever seen from below.
    side: THREE.DoubleSide,
  });

  const group = new THREE.Group();
  group.name = 'terrain';
  const perSide = t.cells / CHUNK;
  let triangles = 0;
  let slice = performance.now();
  for (let cj = 0; cj < perSide; cj++) {
    for (let ci = 0; ci < perSide; ci++) {
      const i0 = ci * CHUNK;
      const j0 = cj * CHUNK;
      const cx = t.origin + (i0 + CHUNK / 2) * t.cellSize;
      const cz = t.origin + (j0 + CHUNK / 2) * t.cellSize;
      const cy = t.at(i0 + CHUNK / 2, j0 + CHUNK / 2);
      // Out past the rim nobody ever gets close: only the coarsest level is built.
      const remote = Math.hypot(cx, cz) > map.playRadius + 320;
      const lod = new THREE.LOD();
      lod.position.set(cx, cy, cz);
      for (let level = remote ? LOD_STRIDES.length - 1 : 0; level < LOD_STRIDES.length; level++) {
        const mesh = new THREE.Mesh(chunkGeometry(t, i0, j0, LOD_STRIDES[level], cx, cy, cz), material);
        mesh.matrixAutoUpdate = false;
        lod.addLevel(mesh, remote ? 0 : LOD_DISTANCES[level], 0.06);
        if (level === 0) triangles += (CHUNK * CHUNK * 2) | 0;
      }
      lod.updateMatrix();
      lod.matrixAutoUpdate = false;
      group.add(lod);
    }
    if (performance.now() - slice > 14) {
      onProgress?.(0.8 + (cj / perSide) * 0.2);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      slice = performance.now();
    }
  }
  onProgress?.(1);
  return { group, triangles, chunks: perSide * perSide, bakeMs: performance.now() - t0 };
}

const BEACON_VERT = /* glsl */ `
attribute vec3 color;
varying vec3 vColor;
varying vec3 vNormal;
varying vec3 vView;
varying float vUp;
void main() {
  vColor = color;
  vUp = uv.y;
  vNormal = normal;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vView = cameraPosition - wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const BEACON_FRAG = /* glsl */ `
varying vec3 vColor;
varying vec3 vNormal;
varying vec3 vView;
varying float vUp;
void main() {
  // Brightest down the middle and fading to nothing at the edges, so a
  // pillar reads as a soft column of light rather than a solid tube.
  float facing = max(dot(normalize(vNormal.xz), normalize(vView.xz + vec2(1e-5))), 0.0);
  // Bright where it meets the sand, thinning out with height.
  float lift = max(1.0 - vUp, 0.0);
  float height = lift * sqrt(lift) * (0.55 + 0.45 * exp(-vUp * 25.0));
  // From far away it is a beacon; standing next to it, it must not white out the view.
  float near = mix(0.22, 1.0, smoothstep(40.0, 320.0, length(vView.xz)));
  gl_FragColor = vec4(vColor * (facing * facing * height * near), 1.0);
}
`;

/** Landmark pillars of light. Purely additive and all in one mesh, so they cost almost nothing. */
export function buildBeacons(map: MapData): THREE.Group {
  const group = new THREE.Group();
  group.name = 'beacons';
  if (map.beacons.length === 0) return group;

  const parts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4();
  for (const b of map.beacons) {
    const base = map.terrain.height(b.x, b.z) - 4;
    const geo = new THREE.CylinderGeometry(1, 1, 1, 16, 1, true).translate(0, 0.5, 0);
    m.makeScale(b.radius, b.height, b.radius).setPosition(b.x, base, b.z);
    geo.applyMatrix4(m);
    const count = geo.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = b.color[0] * BEACON_STRENGTH;
      colors[i * 3 + 1] = b.color[1] * BEACON_STRENGTH;
      colors[i * 3 + 2] = b.color[2] * BEACON_STRENGTH;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(geo);
  }
  const mesh = new THREE.Mesh(
    mergeGeometries(parts),
    new THREE.ShaderMaterial({
      vertexShader: BEACON_VERT,
      fragmentShader: BEACON_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  group.add(mesh);
  return group;
}
