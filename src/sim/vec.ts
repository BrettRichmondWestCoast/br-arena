// Minimal mutable 3D vector helpers.
//
// The simulation deliberately has no dependency on three.js or the DOM so the
// exact same code can later run on an authoritative game server. World space is
// Y-up and right-handed (matching three.js); 1 unit = 1 metre.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function vclone(a: Vec3): Vec3 {
  return { x: a.x, y: a.y, z: a.z };
}

export function vset(o: Vec3, x: number, y: number, z: number): Vec3 {
  o.x = x;
  o.y = y;
  o.z = z;
  return o;
}

export function vcopy(o: Vec3, a: Vec3): Vec3 {
  o.x = a.x;
  o.y = a.y;
  o.z = a.z;
  return o;
}

export function vadd(o: Vec3, a: Vec3, b: Vec3): Vec3 {
  o.x = a.x + b.x;
  o.y = a.y + b.y;
  o.z = a.z + b.z;
  return o;
}

export function vsub(o: Vec3, a: Vec3, b: Vec3): Vec3 {
  o.x = a.x - b.x;
  o.y = a.y - b.y;
  o.z = a.z - b.z;
  return o;
}

export function vscale(o: Vec3, a: Vec3, s: number): Vec3 {
  o.x = a.x * s;
  o.y = a.y * s;
  o.z = a.z * s;
  return o;
}

/** o = a + b * s */
export function vma(o: Vec3, a: Vec3, b: Vec3, s: number): Vec3 {
  o.x = a.x + b.x * s;
  o.y = a.y + b.y * s;
  o.z = a.z + b.z * s;
  return o;
}

export function vdot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vcross(o: Vec3, a: Vec3, b: Vec3): Vec3 {
  const x = a.y * b.z - a.z * b.y;
  const y = a.z * b.x - a.x * b.z;
  const z = a.x * b.y - a.y * b.x;
  o.x = x;
  o.y = y;
  o.z = z;
  return o;
}

export function vlen(a: Vec3): number {
  return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
}

export function vlenSq(a: Vec3): number {
  return a.x * a.x + a.y * a.y + a.z * a.z;
}

export function vdist(a: Vec3, b: Vec3): number {
  const x = a.x - b.x;
  const y = a.y - b.y;
  const z = a.z - b.z;
  return Math.sqrt(x * x + y * y + z * z);
}

/** Normalises `a` into `o` and returns the original length. */
export function vnormalize(o: Vec3, a: Vec3): number {
  const l = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
  if (l > 1e-12) {
    const inv = 1 / l;
    o.x = a.x * inv;
    o.y = a.y * inv;
    o.z = a.z * inv;
  } else {
    o.x = 0;
    o.y = 0;
    o.z = 0;
  }
  return l;
}

export function vlerp(o: Vec3, a: Vec3, b: Vec3, t: number): Vec3 {
  o.x = a.x + (b.x - a.x) * t;
  o.y = a.y + (b.y - a.y) * t;
  o.z = a.z + (b.z - a.z) * t;
  return o;
}

/**
 * View basis from yaw/pitch (radians). Yaw 0 looks down -Z, positive yaw turns
 * left (counter-clockwise seen from above), positive pitch looks up. This is
 * the same convention as a three.js camera with rotation order 'YXZ'.
 */
export function angleVectors(yaw: number, pitch: number, forward?: Vec3, right?: Vec3, up?: Vec3): void {
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  const sp = Math.sin(pitch);
  const cp = Math.cos(pitch);
  if (forward) {
    forward.x = -sy * cp;
    forward.y = sp;
    forward.z = -cy * cp;
  }
  if (right) {
    right.x = cy;
    right.y = 0;
    right.z = -sy;
  }
  if (up) {
    up.x = sy * sp;
    up.y = cp;
    up.z = cy * sp;
  }
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
