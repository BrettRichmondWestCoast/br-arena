// Renders a heightfield as smooth, untextured sand.
//
// Built for frame rate. The ground is ONE mesh: a set of square rings centred
// on the camera, each twice as coarse as the one inside it, whose vertices
// read their heights from a texture as they are drawn. It moves with the
// camera in steps of the coarsest ring's spacing, so every vertex always
// lands on the same height samples: nothing swims, and the finest ring is
// the simulation's own grid. That makes all the ground, out to the horizon,
// two draw calls: depth first, then colour, so each pixel is shaded once
// however many hills lie behind one another.
//
// Lighting (low sun with soft shadows, sky light, beacon glow) is baked at
// load into one texture laid over the whole map. The fragment shader looks
// that up, adds whichever dynamic lights are on and a faint ripple near the
// camera so speed is readable, and fades to haze worked out per vertex.
//
// In a battle royale the ground beyond a shrinking circle has fallen away.
// The vertex shader lowers it by the same formula the simulation uses, and
// the fragment shader draws the break: dark below, a hot line along the lip.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MapData, RGB } from '../sim/mapdef';
import type { Heightfield } from '../sim/terrain';

export const TERRAIN_DLIGHTS = 6;
export const TERRAIN_RINGS = 3;
/**
 * The ground is also on this layer, so the renderer can draw it on its own
 * first, depth only: after that each of its pixels is shaded exactly once,
 * however many hills lie behind one another.
 */
export const TERRAIN_LAYER = 1;

/** Horizon colours for the dusk look, shared with the sky so haze and sky meet seamlessly. */
export const DUSK = {
  horizonWarm: [0.99, 0.56, 0.33] as RGB,
  horizonCool: [0.47, 0.36, 0.56] as RGB,
  mid: [0.24, 0.2, 0.44] as RGB,
  zenith: [0.045, 0.06, 0.17] as RGB,
};

const SAND_LIGHT: RGB = [0.9, 0.77, 0.6];
const SAND_DARK: RGB = [0.8, 0.64, 0.5];
/** Fallen ground, and the glow along the break. */
const ABYSS: RGB = [0.05, 0.03, 0.1];
const EDGE_GLOW: RGB = [1.0, 0.4, 0.1];
/** In place of a radius: nothing has collapsed. */
export const NO_COLLAPSE = 1e9;
/** A veil of lit dust hangs over the break, this high, so the edge can be seen from below and from afar. */
const VEIL_HEIGHT = 45;
const VEIL_SEGMENTS = 768;

/** Cells along one side of each ring of the ground mesh, and how many rings there are. */
const RING_CELLS = 128;
const RING_LEVELS = 5;
/**
 * The ground mesh is cut like a cake into this many wedges about its centre,
 * so that only the ones in front of the camera need drawing. Everything
 * within CORE_RADIUS of the centre is always drawn, because the camera is
 * somewhere in there and can see the ground around it in any direction.
 */
const WEDGES = 16;
const CORE_RADIUS = 160;
/** Brightness down the middle of a beacon pillar seen from afar (over 1 burns out to white). */
const BEACON_STRENGTH = 1.7;

export interface TerrainUniforms {
  /** The heights themselves, one texel per sample, read by the vertex shader. */
  heightTex: { value: THREE.Texture | null };
  /** World (x, z) of height sample (0, 0), samples per metre, and samples per side. */
  mapOrigin: { value: number };
  mapInvCell: { value: number };
  mapSize: { value: number };
  /** Where the ground mesh is centred this frame: the camera, snapped to the coarsest ring's spacing. */
  clipCentre: { value: THREE.Vector2 };
  /**
   * Battle royale: how far from the centre the ground now ends, one over the
   * width of the drop beyond that, and its depth (the last component is
   * unused). The radius is NO_COLLAPSE when nothing has fallen.
   */
  collapse: { value: THREE.Vector4 };
  /** Seconds of play, for the few things here that move by themselves. */
  time: { value: number };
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
  /** How many of the lights are in use this frame: the shader stops there. */
  lightCount: { value: number };
  /** Expanding rings of light on the ground: xyz centre, w current radius. */
  ringPos: { value: THREE.Vector4[] };
  /** rgb colour (premultiplied by strength), w band width. */
  ringCol: { value: THREE.Vector4[] };
  ringCount: { value: number };
}

export function createTerrainUniforms(map: MapData): TerrainUniforms {
  const az = new THREE.Vector2(map.sunDir.x, map.sunDir.z).normalize();
  const t = map.terrain;
  const n = t.cells + 1;
  return {
    heightTex: { value: null },
    mapOrigin: { value: t.origin },
    mapInvCell: { value: 1 / t.cellSize },
    mapSize: { value: n },
    clipCentre: { value: new THREE.Vector2() },
    collapse: { value: new THREE.Vector4(NO_COLLAPSE, 1 / t.collapseWidth, t.collapseDepth, 0) },
    time: { value: 0 },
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
    lightCount: { value: 0 },
    ringPos: { value: Array.from({ length: TERRAIN_RINGS }, () => new THREE.Vector4(0, -1e4, 0, 0)) },
    ringCol: { value: Array.from({ length: TERRAIN_RINGS }, () => new THREE.Vector4(0, 0, 0, 1)) },
    ringCount: { value: 0 },
  };
}

/**
 * Where a vertex of the ground mesh is in the world. `position` holds its
 * offset from the mesh's centre in x and z, and in y how far a skirt vertex
 * hangs below the surface (0 for the surface itself). Beyond the edge of the
 * map the outermost samples carry on for ever, and those are level. Beyond
 * the edge of what is left of the ground, it has sunk: the same smooth step
 * down as Heightfield.sunk(), so what is drawn is what is stood on.
 *
 * Shared by the depth and colour passes, which must agree to the last bit.
 */
const GROUND_POSITION = /* glsl */ `
uniform sampler2D heightTex;
uniform float mapOrigin;
uniform float mapInvCell;
uniform float mapSize;
uniform vec2 clipCentre;
uniform vec4 collapse;
vec4 groundPosition() {
  vec2 xz = position.xz + clipCentre;
  ivec2 cell = ivec2(clamp(floor((xz - mapOrigin) * mapInvCell + 0.5), 0.0, mapSize - 1.0));
  float k = clamp((length(xz) - collapse.x) * collapse.y, 0.0, 1.0);
  float h = texelFetch(heightTex, cell, 0).r - collapse.z * k * k * (3.0 - 2.0 * k);
  return vec4(xz.x, h - position.y, xz.y, 1.0);
}
`;

// Everything that changes slowly across the ground is worked out per vertex
// (the haze, and how close the ripples are), leaving the per-pixel work as
// one texture lookup, a little lighting arithmetic, and whichever dynamic
// lights happen to be on.
const VERT = /* glsl */ `
${GROUND_POSITION}
uniform vec3 camPos;
uniform vec2 sunAz;
uniform vec3 fogWarm;
uniform vec3 fogCool;
uniform float fogDensity;
varying vec3 vWorld;
varying vec4 vHaze;
varying float vNear;
varying float vDist;
varying float vOut;
void main() {
  vec4 wp = groundPosition();
  vWorld = wp.xyz;
  // How far from the middle of the map: what the edge of the ground is measured by.
  vOut = length(wp.xz);
  // Haze towards the horizon, warm on the sunward side.
  vec3 toVert = wp.xyz - camPos;
  float dist = length(toVert);
  float s = dot(toVert.xz, sunAz) / max(length(toVert.xz), 1e-4) * 0.5 + 0.5;
  vHaze = vec4(mix(fogCool, fogWarm, s * s), 1.0 - exp(-pow(dist * fogDensity, 1.5)));
  vNear = max(1.0 - dist / 75.0, 0.0);
  vDist = dist;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// All of the shading comes from one texture laid over the whole terrain, so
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
uniform vec4 dlPos[${TERRAIN_DLIGHTS}];
uniform vec3 dlColor[${TERRAIN_DLIGHTS}];
uniform int lightCount;
uniform vec4 ringPos[${TERRAIN_RINGS}];
uniform vec4 ringCol[${TERRAIN_RINGS}];
uniform int ringCount;
uniform vec4 collapse;
varying vec3 vWorld;
varying vec4 vHaze;
varying float vNear;
varying float vDist;
varying float vOut;
void main() {
  // Battle royale: how far past the edge of the ground this is (hugely negative when there is no edge).
  float past = vOut - collapse.x;
  if (past * collapse.y > 0.3) {
    // Well down into what has fallen: dark, with faint bands across the
    // face of it to fall past, and the glow of the break dying away from the
    // lip. None of the lighting below applies, so these pixels cost almost nothing.
    vec3 deep = vec3(${ABYSS.join(', ')}) * (0.82 + 0.18 * sin(vWorld.y * 0.55));
    if (past < 90.0) deep += vec3(${EDGE_GLOW.join(', ')}) * (0.64 * exp(-past / (12.9 + vDist * 0.0135)));
    gl_FragColor = vec4(mix(deep, vHaze.rgb, vHaze.a), 1.0);
    return;
  }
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
  vec3 c = mix(vec3(${SAND_DARK.join(', ')}), vec3(${SAND_LIGHT.join(', ')}), clamp(0.5 + (n.y - 0.92) * 4.0, 0.0, 1.0)) * light;

  // Wind ripples: barely there, and only close by. Without something on the
  // sand to slide past, there is no sense of how fast you are going.
  if (vNear > 0.0) {
    vec2 p = vWorld.xz;
    float r = sin(dot(p, vec2(1.9, 1.1)) + sin(dot(p, vec2(-0.16, 0.27))) * 1.7);
    c *= 1.0 + r * 0.04 * vNear * vNear;
  }

  // The break itself. Nearly every pixel is nowhere near it and leaves by the first test.
  vec3 l = vec3(0.0);
  if (collapse.x < ${(NO_COLLAPSE / 10).toExponential(1)}) {
    // Lines keep some width on screen however far off they are.
    float w = 1.3 + vDist * 0.0045;
    if (past > -3.0 * w) {
      if (past > 0.0) {
        // Just over the lip: the sand darkening into the drop (see above), under the glow.
        c = mix(c, vec3(${ABYSS.join(', ')}), smoothstep(0.0, 0.3, past * collapse.y)) * (0.82 + 0.18 * sin(vWorld.y * 0.55));
        l += vec3(${EDGE_GLOW.join(', ')}) * (0.75 * exp(-past / (9.0 + w * 3.0)));
      }
      if (past < 3.0 * w) {
        float e = past / w;
        l += vec3(${EDGE_GLOW.join(', ')}) * (1.7 * exp(-e * e));
      }
    }
  }

  // Dynamic lights: shots and orbs light the sand as they pass. Only the ones
  // in use this frame are looked at, which is usually one or two.
  for (int i = 0; i < ${TERRAIN_DLIGHTS}; i++) {
    if (i >= lightCount) break;
    vec3 d = dlPos[i].xyz - vWorld;
    float dl = length(d);
    float a = max(0.0, 1.0 - dl / dlPos[i].w);
    float ndl = max(dot(n, d / max(dl, 0.001)), 0.0) * 0.7 + 0.3;
    l += dlColor[i] * (a * a * ndl);
  }
  for (int i = 0; i < ${TERRAIN_RINGS}; i++) {
    if (i >= ringCount) break;
    float dr = (distance(vWorld, ringPos[i].xyz) - ringPos[i].w) / ringCol[i].w;
    l += ringCol[i].rgb * exp(-dr * dr);
  }
  c += l * 0.85;
  float m = max(c.r, max(c.g, c.b));
  if (m > 1.0) c = mix(c / m, vec3(1.0), min((m - 1.0) * 0.4, 0.7));

  gl_FragColor = vec4(mix(c, vHaze.rgb, vHaze.a), 1.0);
}
`;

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
      // The outermost samples also stand for everything beyond the map, which is open, sunlit plain.
      if (i < 2 || j < 2 || i > n - 3 || j > n - 3) lit = 1;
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
  // Soften the shadows by a texel each way: a hard edge stored at one sample
  // per four metres would otherwise show as a staircase when seen up close.
  const row = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) row[i] = light[(j * n + i) * 4 + 2];
    for (let i = 1; i < n - 1; i++) light[(j * n + i) * 4 + 2] = (row[i - 1] + 2 * row[i] + row[i + 1]) / 4;
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) row[j] = light[(j * n + i) * 4 + 2];
    for (let j = 1; j < n - 1; j++) light[(j * n + i) * 4 + 2] = (row[j - 1] + 2 * row[j] + row[j + 1]) / 4;
  }
  return light;
}

/** Wrap baked data as a smoothly filtered texture covering the terrain. */
function lightTexture(data: Uint8Array, size: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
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

/** The heights as a texture the vertex shader can read, one sample per texel, unfiltered. */
function heightTexture(t: Heightfield): THREE.DataTexture {
  const n = t.cells + 1;
  // A copy: the texture hands its buffer to the GPU, and the simulation keeps its own.
  const tex = new THREE.DataTexture(new Float32Array(t.heights), n, n, THREE.RedFormat, THREE.FloatType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Which wedge of the ground mesh the point (x, z) from its centre belongs to, or -1 for the core. */
export function wedgeOf(x: number, z: number): number {
  if (x * x + z * z < CORE_RADIUS * CORE_RADIUS) return -1;
  const turn = Math.atan2(z, x) / (Math.PI * 2);
  return Math.floor((turn - Math.floor(turn)) * WEDGES) % WEDGES;
}

/**
 * The ground mesh: square rings about the origin, the first a full grid of
 * `cell`-sized squares and each one after it twice as coarse with the middle
 * left out, where the finer ring is. Where two rings meet, the finer one has
 * twice as many vertices along the join, so the surfaces can part by a
 * little; a skirt hanging from each side of every join fills the gap.
 *
 * Returns the vertices, and the triangles sorted into the core and the wedges
 * around it (see WEDGES).
 */
function ringGeometry(cell: number, cells: number, levels: number): { positions: Float32Array; core: number[]; wedges: number[][] } {
  const half = cells / 2;
  const quarter = cells / 4;
  const positions: number[] = [];
  const core: number[] = [];
  const wedges: number[][] = Array.from({ length: WEDGES }, () => []);
  /** File a triangle under the core or the wedge its centre lies in. */
  const triangle = (a: number, b: number, c: number): void => {
    const x = (positions[a * 3] + positions[b * 3] + positions[c * 3]) / 3;
    const z = (positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2]) / 3;
    const w = wedgeOf(x, z);
    if (w < 0) core.push(a, b, c);
    else wedges[w].push(a, b, c);
  };
  for (let level = 0; level < levels; level++) {
    const s = cell * 2 ** level;
    const ids = new Map<number, number>();
    /** The surface vertex at grid position (i, j) of this ring. */
    const vertex = (i: number, j: number): number => {
      const key = (j + half) * (cells + 1) + (i + half);
      let id = ids.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        positions.push(i * s, 0, j * s);
        ids.set(key, id);
      }
      return id;
    };
    const inHole = (i: number, j: number): boolean => level > 0 && i >= -quarter && i < quarter && j >= -quarter && j < quarter;
    for (let j = -half; j < half; j++) {
      for (let i = -half; i < half; i++) {
        if (inHole(i, j)) continue;
        const a = vertex(i, j);
        const b = vertex(i + 1, j);
        const c = vertex(i, j + 1);
        const d = vertex(i + 1, j + 1);
        triangle(a, c, b);
        triangle(b, c, d);
      }
    }
    /** A strip hanging `drop` below the surface along the edge from (i0, j0) to (i1, j1). */
    const skirt = (i0: number, j0: number, i1: number, j1: number, drop: number): void => {
      const a = vertex(i0, j0);
      const b = vertex(i1, j1);
      const c = positions.length / 3;
      positions.push(i0 * s, drop, j0 * s, i1 * s, drop, j1 * s);
      triangle(a, c, b);
      triangle(b, c, c + 1);
    };
    // Outer edge: this ring is the finer side of the join with the next one out.
    for (let k = -half; k < half; k++) {
      skirt(k, -half, k + 1, -half, s * 2);
      skirt(k, half, k + 1, half, s * 2);
      skirt(-half, k, -half, k + 1, s * 2);
      skirt(half, k, half, k + 1, s * 2);
    }
    // Inner edge: the coarser side of the join with the ring inside.
    if (level > 0) {
      for (let k = -quarter; k < quarter; k++) {
        skirt(k, -quarter, k + 1, -quarter, s);
        skirt(k, quarter, k + 1, quarter, s);
        skirt(-quarter, k, -quarter, k + 1, s);
        skirt(quarter, k, quarter, k + 1, s);
      }
    }
  }
  return { positions: new Float32Array(positions), core, wedges };
}

/**
 * The ground, as two meshes sharing their vertices: the core, which is always
 * drawn, and the wedges, of which `aim` selects the ones the camera can see.
 */
export class Ground {
  readonly group = new THREE.Group();
  /** Draws the same ground, depth only. */
  readonly depthMaterial: THREE.ShaderMaterial;
  /** The mesh is re-centred on the camera in steps of this many metres. */
  readonly snap: number;
  readonly triangles: number;
  /** The wedges chosen by the last call to aim(): this many, starting at this one and going round. */
  firstWedge = 0;
  wedgeCount = WEDGES;
  private readonly arc: THREE.BufferGeometry;
  /** Where each wedge's triangles start in the arc's index list, which holds every wedge twice over. */
  private readonly starts: number[] = [];
  private readonly total: number;

  constructor(cellSize: number, uniforms: TerrainUniforms) {
    const { positions, core, wedges } = ringGeometry(cellSize, RING_CELLS, RING_LEVELS);
    this.snap = cellSize * 2 ** (RING_LEVELS - 1);
    const position = new THREE.BufferAttribute(positions, 3);

    const coreGeometry = new THREE.BufferGeometry();
    coreGeometry.setAttribute('position', position);
    coreGeometry.setIndex(new THREE.BufferAttribute(new Uint32Array(core), 1));

    // Every wedge twice, one lap after another: any run of neighbouring
    // wedges, including one that wraps past the last, is then one unbroken
    // stretch of the list and so one draw call.
    const list: number[] = [];
    for (let lap = 0; lap < 2; lap++) {
      for (const w of wedges) {
        this.starts.push(list.length);
        for (let i = 0; i < w.length; i++) list.push(w[i]);
      }
    }
    this.starts.push(list.length);
    this.total = list.length / 2;
    this.arc = new THREE.BufferGeometry();
    this.arc.setAttribute('position', position);
    this.arc.setIndex(new THREE.BufferAttribute(new Uint32Array(list), 1));
    this.triangles = (core.length + this.total) / 3;

    const shared = uniforms as unknown as Record<string, THREE.IUniform>;
    const material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: shared,
      // Skirts are seen from either side; nothing else is ever seen from below.
      side: THREE.DoubleSide,
    });
    // Depth only, from exactly the same positions, pushed back a hair: the
    // colour pass that follows then always passes the depth test where it is
    // the nearest surface, and fails everywhere it would have been drawn over.
    this.depthMaterial = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        ${GROUND_POSITION}
        void main() {
          gl_Position = projectionMatrix * viewMatrix * groundPosition();
        }
      `,
      fragmentShader: /* glsl */ `
        void main() {
          gl_FragColor = vec4(0.0);
        }
      `,
      uniforms: shared,
      colorWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 2,
    });

    this.group.name = 'terrain';
    for (const geometry of [coreGeometry, this.arc]) {
      const mesh = new THREE.Mesh(geometry, material);
      // It is wherever the camera is: there is nothing to cull or to move.
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.layers.enable(TERRAIN_LAYER);
      // The core is nearest, so it goes first and hides what it can of the rest.
      mesh.renderOrder = geometry === coreGeometry ? -2 : -1;
      this.group.add(mesh);
    }
  }

  /**
   * Choose which wedges to draw for a camera looking along `yaw` and `pitch`
   * (radians, as the game measures them) with the given fields of view.
   * Returns how many triangles of the ground that leaves.
   */
  aim(yaw: number, pitch: number, verticalFov: number, aspect: number): number {
    const tanV = Math.tan(verticalFov / 2);
    const tanH = tanV * aspect;
    // How far to either side of straight ahead the corners of the view reach,
    // measured round the compass. It widens as the view tilts up or down, and
    // once the view takes in the point overhead or underfoot it is everything.
    const ahead = Math.cos(Math.abs(pitch)) - tanV * Math.sin(Math.abs(pitch));
    let first = 0;
    let count = WEDGES;
    if (ahead > 0.12) {
      // Plus a margin, because wedges are measured from the mesh's centre and the camera is only near it.
      const reach = Math.atan2(tanH, ahead) + (24 * Math.PI) / 180;
      if (reach < Math.PI) {
        // The game's yaw 0 looks down -z and turns anticlockwise seen from above.
        const heading = Math.atan2(-Math.cos(yaw), -Math.sin(yaw));
        const size = (Math.PI * 2) / WEDGES;
        const from = Math.floor((heading - reach) / size);
        const to = Math.floor((heading + reach) / size);
        count = Math.min(WEDGES, to - from + 1);
        first = ((from % WEDGES) + WEDGES) % WEDGES;
      }
    }
    this.firstWedge = first;
    this.wedgeCount = count;
    const start = this.starts[first];
    const end = this.starts[first + count];
    this.arc.setDrawRange(start, end - start);
    return (this.group.children[0] as THREE.Mesh).geometry.index!.count / 3 + (end - start) / 3;
  }
}

export interface TerrainMesh {
  ground: Ground;
  set: TerrainSet;
  bakeMs: number;
}

/** Everything the ground's shaders need to know about one terrain: its heights, its baked light, and how it is laid out. */
export interface TerrainSet {
  heightTex: THREE.Texture;
  lightTex: THREE.Texture;
  poolTex: THREE.Texture;
  mapOrigin: number;
  mapSize: number;
  texScale: number;
  texOffset: number;
}

/** Bake a terrain's lighting and wrap it up for the shaders. Takes a moment; reports progress as it goes. */
export async function bakeTerrainSet(map: MapData, onProgress?: (f: number) => void): Promise<TerrainSet> {
  const t = map.terrain;
  const n = t.cells + 1;
  const light = await bake(t, map, onProgress);
  return {
    heightTex: heightTexture(t),
    lightTex: lightTexture(light, n),
    poolTex: poolColorTexture(t, map),
    mapOrigin: t.origin,
    mapSize: n,
    texScale: 1 / (n * t.cellSize),
    texOffset: (0.5 - t.origin / t.cellSize) / n,
  };
}

/** Draw this terrain from now on. (The ground mesh itself is the same for all of them.) */
export function useTerrainSet(uniforms: TerrainUniforms, set: TerrainSet): void {
  uniforms.heightTex.value = set.heightTex;
  uniforms.lightTex.value = set.lightTex;
  uniforms.poolTex.value = set.poolTex;
  uniforms.mapOrigin.value = set.mapOrigin;
  uniforms.mapSize.value = set.mapSize;
  uniforms.texScale.value = set.texScale;
  uniforms.texOffset.value = set.texOffset;
}

export async function buildTerrainMesh(map: MapData, uniforms: TerrainUniforms, onProgress?: (f: number) => void): Promise<TerrainMesh> {
  const t0 = performance.now();
  const set = await bakeTerrainSet(map, onProgress);
  useTerrainSet(uniforms, set);
  const ground = new Ground(map.terrain.cellSize, uniforms);
  onProgress?.(1);
  return { ground, set, bakeMs: performance.now() - t0 };
}

const VEIL_VERT = /* glsl */ `
uniform sampler2D heightTex;
uniform float mapOrigin;
uniform float mapInvCell;
uniform float mapSize;
uniform vec4 collapse;
uniform vec3 camPos;
uniform float fogDensity;
uniform float time;
varying float vUp;
varying float vThick;
varying float vPhase;
varying float vFade;
void main() {
  // A unit circle, scaled out to the edge, standing on the lip of the break.
  vec2 xz = position.xz * collapse.x;
  ivec2 cell = ivec2(clamp(floor((xz - mapOrigin) * mapInvCell + 0.5), 0.0, mapSize - 1.0));
  vec3 wp = vec3(xz.x, texelFetch(heightTex, cell, 0).r - 4.0 + position.y * ${VEIL_HEIGHT.toFixed(1)}, xz.y);
  vUp = position.y;
  // Thicker here, thinner there along the break (in metres round it), and drifting upwards.
  float along = uv.x * collapse.x;
  vThick = 0.4 * sin(along * 0.19 + sin(along * 0.043) * 4.0);
  vPhase = along * 0.07 - time * 1.2;
  vFade = 0.5 * exp(-pow(distance(wp, camPos) * fogDensity, 1.5));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const VEIL_FRAG = /* glsl */ `
varying float vUp;
varying float vThick;
varying float vPhase;
varying float vFade;
void main() {
  float body = (1.0 - vUp) * (1.0 - vUp);
  gl_FragColor = vec4(vec3(${EDGE_GLOW.join(', ')}) * (body * vFade * (0.6 + vThick * sin(vUp * 6.0 + vPhase))), 1.0);
}
`;

/**
 * Battle royale: the veil of dust over the break. One strip round the whole
 * edge, whose vertices find the ground for themselves, so it costs a draw
 * call and almost nothing else. Hidden until something has collapsed.
 */
export function buildVeil(uniforms: TerrainUniforms): THREE.Mesh {
  const positions = new Float32Array((VEIL_SEGMENTS + 1) * 2 * 3);
  const uvs = new Float32Array((VEIL_SEGMENTS + 1) * 2 * 2);
  const index: number[] = [];
  for (let i = 0; i <= VEIL_SEGMENTS; i++) {
    const a = (i / VEIL_SEGMENTS) * Math.PI * 2;
    for (let row = 0; row < 2; row++) {
      const k = i * 2 + row;
      positions[k * 3] = Math.cos(a);
      positions[k * 3 + 1] = row;
      positions[k * 3 + 2] = Math.sin(a);
      uvs[k * 2] = a;
      uvs[k * 2 + 1] = row;
    }
    if (i < VEIL_SEGMENTS) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.ShaderMaterial({
      vertexShader: VEIL_VERT,
      fragmentShader: VEIL_FRAG,
      uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  mesh.name = 'veil';
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.visible = false;
  return mesh;
}

const BEACON_VERT = /* glsl */ `
attribute vec3 color;
uniform vec4 collapse;
varying vec3 vColor;
varying vec3 vNormal;
varying vec3 vView;
varying float vUp;
void main() {
  vUp = uv.y;
  vNormal = normal;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  // A pillar goes out when the ground it stands on goes.
  vColor = color * (1.0 - smoothstep(collapse.x - 6.0, collapse.x + 6.0, length(wp.xz)));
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
export function buildBeacons(map: MapData, uniforms: Pick<TerrainUniforms, 'collapse'>): THREE.Group {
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
      uniforms: { collapse: uniforms.collapse },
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
