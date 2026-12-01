// Brush construction helpers: turn simple shape descriptions (boxes, ramps,
// prisms) into convex brushes with face polygons for rendering and bevel
// planes for collision.

import { type Brush, type BrushFace, type BrushPlane, CONTENTS_SOLID } from './collision';
import { type Vec3, vec3 } from './vec';

export interface PlaneDef {
  nx: number;
  ny: number;
  nz: number;
  d: number;
  mat: string;
}

export interface BrushOpts {
  contents?: number;
  visible?: boolean;
  castShadow?: boolean;
}

/** Either one material for every face, or per-face overrides. */
export type FaceMats =
  | string
  | {
      all?: string;
      top?: string;
      bottom?: string;
      /** All four vertical faces. */
      sides?: string;
      px?: string;
      nx?: string;
      pz?: string;
      nz?: string;
      /** The sloped face of a ramp (defaults to `top`). */
      slope?: string;
    };

type FaceKey = 'top' | 'bottom' | 'px' | 'nx' | 'pz' | 'nz' | 'slope';

export const DEFAULT_MAT = 'wall';

function matFor(m: FaceMats, key: FaceKey): string {
  if (typeof m === 'string') return m;
  if (key === 'slope') return m.slope ?? m.top ?? m.all ?? DEFAULT_MAT;
  if (key === 'top' || key === 'bottom') return m[key] ?? m.all ?? DEFAULT_MAT;
  return m[key] ?? m.sides ?? m.all ?? DEFAULT_MAT;
}

let nextBrushId = 1;

const WINDING_SIZE = 16384;
const ON_EPSILON = 1e-6;

function baseWinding(p: PlaneDef): Vec3[] {
  // Pick the world axis least aligned with the normal as a provisional "up".
  const ax = Math.abs(p.nx);
  const ay = Math.abs(p.ny);
  const az = Math.abs(p.nz);
  let ux = 0;
  let uy = 0;
  let uz = 0;
  if (ay >= ax && ay >= az) ux = 1;
  else uy = 1;
  // Make it perpendicular to the normal.
  const dot = ux * p.nx + uy * p.ny + uz * p.nz;
  ux -= p.nx * dot;
  uy -= p.ny * dot;
  uz -= p.nz * dot;
  const ul = Math.hypot(ux, uy, uz);
  ux /= ul;
  uy /= ul;
  uz /= ul;
  // right = up x normal
  const rx = uy * p.nz - uz * p.ny;
  const ry = uz * p.nx - ux * p.nz;
  const rz = ux * p.ny - uy * p.nx;

  const ox = p.nx * p.d;
  const oy = p.ny * p.d;
  const oz = p.nz * p.d;
  const s = WINDING_SIZE;
  return [
    vec3(ox - rx * s + ux * s, oy - ry * s + uy * s, oz - rz * s + uz * s),
    vec3(ox + rx * s + ux * s, oy + ry * s + uy * s, oz + rz * s + uz * s),
    vec3(ox + rx * s - ux * s, oy + ry * s - uy * s, oz + rz * s - uz * s),
    vec3(ox - rx * s - ux * s, oy - ry * s - uy * s, oz - rz * s - uz * s),
  ];
}

/** Keep the part of the polygon behind the plane (Sutherland–Hodgman). */
function clipWinding(w: Vec3[], p: PlaneDef): Vec3[] {
  const out: Vec3[] = [];
  const n = w.length;
  for (let i = 0; i < n; i++) {
    const a = w[i];
    const b = w[(i + 1) % n];
    const da = a.x * p.nx + a.y * p.ny + a.z * p.nz - p.d;
    const db = b.x * p.nx + b.y * p.ny + b.z * p.nz - p.d;
    if (da <= ON_EPSILON) out.push(a);
    if ((da > ON_EPSILON && db < -ON_EPSILON) || (da < -ON_EPSILON && db > ON_EPSILON)) {
      const t = da / (da - db);
      out.push(vec3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t));
    }
  }
  return out;
}

function cleanWinding(w: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const v of w) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.x - v.x) < 1e-5 && Math.abs(prev.y - v.y) < 1e-5 && Math.abs(prev.z - v.z) < 1e-5) {
      continue;
    }
    out.push(v);
  }
  if (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.abs(a.x - b.x) < 1e-5 && Math.abs(a.y - b.y) < 1e-5 && Math.abs(a.z - b.z) < 1e-5) out.pop();
  }
  // Snap away floating point fuzz so shared edges line up exactly.
  for (const v of out) {
    v.x = Math.round(v.x * 1e5) / 1e5;
    v.y = Math.round(v.y * 1e5) / 1e5;
    v.z = Math.round(v.z * 1e5) / 1e5;
  }
  return out;
}

/** Area-weighted polygon normal (Newell's method). Its length is twice the area. */
function windingNormal(w: Vec3[]): Vec3 {
  const n = vec3();
  for (let i = 0; i < w.length; i++) {
    const a = w[i];
    const b = w[(i + 1) % w.length];
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  return n;
}

/** Build a convex brush from outward-facing planes. */
export function brushFromPlanes(defs: PlaneDef[], opts: BrushOpts = {}): Brush {
  // Normalise.
  const planes: PlaneDef[] = defs.map((p) => {
    const l = Math.hypot(p.nx, p.ny, p.nz);
    if (l < 1e-9) throw new Error('brush plane with zero normal');
    return { nx: p.nx / l, ny: p.ny / l, nz: p.nz / l, d: p.d / l, mat: p.mat };
  });

  const brushPlanes: BrushPlane[] = [];
  const faces: BrushFace[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < planes.length; i++) {
    const p = planes[i];
    let w = baseWinding(p);
    for (let j = 0; j < planes.length && w.length >= 3; j++) {
      if (j !== i) w = clipWinding(w, planes[j]);
    }
    w = cleanWinding(w);
    const bp: BrushPlane = { nx: p.nx, ny: p.ny, nz: p.nz, d: p.d, mat: p.mat, bevel: false };
    brushPlanes.push(bp);
    if (w.length < 3) continue;
    const wn = windingNormal(w);
    if (Math.hypot(wn.x, wn.y, wn.z) < 1e-6) continue; // zero area
    if (wn.x * p.nx + wn.y * p.ny + wn.z * p.nz < 0) w.reverse();
    faces.push({ plane: bp, verts: w });
    for (const v of w) {
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.z < minZ) minZ = v.z;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
      if (v.z > maxZ) maxZ = v.z;
    }
  }

  if (faces.length < 4 || !Number.isFinite(minX) || maxX - minX > WINDING_SIZE) {
    throw new Error('brush is not a closed convex volume');
  }

  // Axial bevel planes: a swept box must also be tested against the brush's
  // bounding planes, otherwise it snags on the extended planes of sloped faces.
  const axes: [number, number, number, number][] = [
    [1, 0, 0, maxX],
    [-1, 0, 0, -minX],
    [0, 1, 0, maxY],
    [0, -1, 0, -minY],
    [0, 0, 1, maxZ],
    [0, 0, -1, -minZ],
  ];
  for (const [ax, ay, az, d] of axes) {
    let found = false;
    for (const p of brushPlanes) {
      if (p.nx * ax + p.ny * ay + p.nz * az > 0.99999) {
        found = true;
        break;
      }
    }
    if (!found) brushPlanes.push({ nx: ax, ny: ay, nz: az, d, mat: '', bevel: true });
  }

  return {
    id: nextBrushId++,
    contents: opts.contents ?? CONTENTS_SOLID,
    visible: opts.visible ?? true,
    castShadow: opts.castShadow ?? true,
    planes: brushPlanes,
    faces,
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
  };
}

/** Axis-aligned box. */
export function box(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  mats: FaceMats = DEFAULT_MAT,
  opts: BrushOpts = {},
): Brush {
  if (x1 <= x0 || y1 <= y0 || z1 <= z0) throw new Error(`degenerate box ${x0},${y0},${z0} -> ${x1},${y1},${z1}`);
  return brushFromPlanes(
    [
      { nx: 1, ny: 0, nz: 0, d: x1, mat: matFor(mats, 'px') },
      { nx: -1, ny: 0, nz: 0, d: -x0, mat: matFor(mats, 'nx') },
      { nx: 0, ny: 1, nz: 0, d: y1, mat: matFor(mats, 'top') },
      { nx: 0, ny: -1, nz: 0, d: -y0, mat: matFor(mats, 'bottom') },
      { nx: 0, ny: 0, nz: 1, d: z1, mat: matFor(mats, 'pz') },
      { nx: 0, ny: 0, nz: -1, d: -z0, mat: matFor(mats, 'nz') },
    ],
    opts,
  );
}

export type RampDir = '+x' | '-x' | '+z' | '-z';

/**
 * A box whose top is a slope rising towards `dir`: from height `yLow`
 * (default: the bottom, i.e. a full wedge) at the low end up to `y1` at the
 * high end.
 */
export function ramp(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  dir: RampDir,
  mats: FaceMats = DEFAULT_MAT,
  opts: BrushOpts & { yLow?: number } = {},
): Brush {
  if (x1 <= x0 || y1 <= y0 || z1 <= z0) throw new Error('degenerate ramp');
  const yLow = opts.yLow ?? y0;
  const rise = y1 - yLow;
  let slope: PlaneDef;
  const mat = matFor(mats, 'slope');
  if (dir === '+x') {
    const run = x1 - x0;
    slope = { nx: -rise, ny: run, nz: 0, d: -rise * x0 + run * yLow, mat };
  } else if (dir === '-x') {
    const run = x1 - x0;
    slope = { nx: rise, ny: run, nz: 0, d: rise * x1 + run * yLow, mat };
  } else if (dir === '+z') {
    const run = z1 - z0;
    slope = { nx: 0, ny: run, nz: -rise, d: -rise * z0 + run * yLow, mat };
  } else {
    const run = z1 - z0;
    slope = { nx: 0, ny: run, nz: rise, d: rise * z1 + run * yLow, mat };
  }
  return brushFromPlanes(
    [
      { nx: 1, ny: 0, nz: 0, d: x1, mat: matFor(mats, 'px') },
      { nx: -1, ny: 0, nz: 0, d: -x0, mat: matFor(mats, 'nx') },
      { nx: 0, ny: -1, nz: 0, d: -y0, mat: matFor(mats, 'bottom') },
      { nx: 0, ny: 0, nz: 1, d: z1, mat: matFor(mats, 'pz') },
      { nx: 0, ny: 0, nz: -1, d: -z0, mat: matFor(mats, 'nz') },
      slope,
    ],
    opts,
  );
}

/**
 * Upright regular prism (a pillar). `apothem` is the distance from the axis
 * to each side face; with `rotation` 0 the first face points along +X, so
 * 4 sides gives an axis-aligned box and 8 an octagon with flats on the axes.
 */
export function prism(
  cx: number,
  cz: number,
  apothem: number,
  sides: number,
  y0: number,
  y1: number,
  mats: FaceMats = DEFAULT_MAT,
  rotation = 0,
  opts: BrushOpts = {},
): Brush {
  const planes: PlaneDef[] = [
    { nx: 0, ny: 1, nz: 0, d: y1, mat: matFor(mats, 'top') },
    { nx: 0, ny: -1, nz: 0, d: -y0, mat: matFor(mats, 'bottom') },
  ];
  const sideMat = matFor(mats, 'px');
  for (let i = 0; i < sides; i++) {
    const a = rotation + (i * Math.PI * 2) / sides;
    const nx = Math.cos(a);
    const nz = Math.sin(a);
    planes.push({ nx, ny: 0, nz, d: nx * cx + nz * cz + apothem, mat: sideMat });
  }
  return brushFromPlanes(planes, opts);
}

/** Box rotated about the vertical axis by `yaw` radians. */
export function rotatedBox(
  cx: number,
  y0: number,
  cz: number,
  halfX: number,
  y1: number,
  halfZ: number,
  yaw: number,
  mats: FaceMats = DEFAULT_MAT,
  opts: BrushOpts = {},
): Brush {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // Local +X and +Z axes in world space.
  const ax = c;
  const az = -s;
  const bx = s;
  const bz = c;
  const sideMat = matFor(mats, 'px');
  return brushFromPlanes(
    [
      { nx: 0, ny: 1, nz: 0, d: y1, mat: matFor(mats, 'top') },
      { nx: 0, ny: -1, nz: 0, d: -y0, mat: matFor(mats, 'bottom') },
      { nx: ax, ny: 0, nz: az, d: ax * cx + az * cz + halfX, mat: sideMat },
      { nx: -ax, ny: 0, nz: -az, d: -(ax * cx + az * cz) + halfX, mat: sideMat },
      { nx: bx, ny: 0, nz: bz, d: bx * cx + bz * cz + halfZ, mat: sideMat },
      { nx: -bx, ny: 0, nz: -bz, d: -(bx * cx + bz * cz) + halfZ, mat: sideMat },
    ],
    opts,
  );
}
