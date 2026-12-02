// Battle royale: the edge of the world.
//
// The ground ends at a circle about the centre of the map, and the circle
// never stops closing. After a few seconds' grace the open desert beyond the
// rim goes in a rush; from then on the edge creeps in at a steady pace until
// there is nothing left to stand on. Everything outside it has fallen away
// (see Heightfield.collapseRadius, which the world keeps equal to `radius`).

/** Further out than anything that can be seen: at the start, nothing has fallen. */
export const ZONE_START = 4500;
/** Seconds before anything happens, then seconds for the desert outside the bowl to go... */
export const ZONE_GRACE = 8;
export const ZONE_SWEEP = 14;
/** ...up to this distance from the centre (the rim), from where the edge closes steadily to nothing in this long. */
export const ZONE_RIM = 900;
export const ZONE_CLOSE = 360;
/** All of it, start to finish. */
export const ZONE_TOTAL = ZONE_GRACE + ZONE_SWEEP + ZONE_CLOSE;

export interface Zone {
  /** Distance from the centre at which the ground now ends. */
  radius: number;
  /** Seconds the match has run, by the zone's own clock. */
  elapsed: number;
  /** The edge has started to move. */
  moving: boolean;
  /** How much of the bowl has gone: 0 until the edge reaches the rim, 1 when nothing is left. */
  progress: number;
  /** There is no ground left. */
  done: boolean;
  /** Where the steady closing starts from (the rim of this map's bowl), and how long it takes. */
  rim: number;
  close: number;
  /** How much of the closing is done early: 1 for a steady pace; more, and the edge comes in fast at first and slows. */
  curve: number;
}

export function createZone(rim = ZONE_RIM, close = ZONE_CLOSE, curve = 1): Zone {
  return { radius: ZONE_START, elapsed: 0, moving: false, progress: 0, done: false, rim, close, curve };
}

/** Advance the edge by `dt` seconds. Returns 'begin' on the tick it starts to move, otherwise null. */
export function advanceZone(z: Zone, dt: number): 'begin' | null {
  if (z.done) return null;
  z.elapsed += dt;
  const t = z.elapsed - ZONE_GRACE;
  if (t <= 0) return null;
  const began = !z.moving;
  z.moving = true;
  if (t < ZONE_SWEEP) {
    z.radius = ZONE_START + (z.rim - ZONE_START) * (t / ZONE_SWEEP);
  } else {
    z.progress = Math.min(1, (t - ZONE_SWEEP) / z.close);
    z.radius = z.rim * Math.pow(1 - z.progress, z.curve);
    if (z.progress >= 1) z.done = true;
  }
  return began ? 'begin' : null;
}
