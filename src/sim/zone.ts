// Battle royale: the edge of the world, and its timetable.
//
// The ground ends at a circle about the centre of the map. The circle holds
// still for a while, then closes in to a smaller one, and so on until there
// is nothing left to stand on. Everything outside it has fallen away (see
// Heightfield.collapseRadius, which the world keeps equal to `radius`).

export interface ZonePhase {
  /** Seconds the edge stays where it is... */
  hold: number;
  /** ...then seconds it takes to close in... */
  shrink: number;
  /** ...to this distance from the centre. */
  to: number;
}

/** Further out than anything that can be seen: at the start, nothing has fallen. */
export const ZONE_START = 4500;

export const ZONE_PHASES: readonly ZonePhase[] = [
  // First the open desert goes, in a rush, right up to the rim of the bowl...
  { hold: 20, shrink: 24, to: 880 },
  // ...then the bowl itself, a ring at a time, each slower than the last.
  { hold: 20, shrink: 45, to: 640 },
  { hold: 25, shrink: 40, to: 460 },
  { hold: 20, shrink: 35, to: 310 },
  { hold: 20, shrink: 30, to: 190 },
  { hold: 15, shrink: 25, to: 100 },
  { hold: 15, shrink: 25, to: 40 },
  { hold: 10, shrink: 20, to: 0 },
];

export interface Zone {
  /** Distance from the centre at which the ground now ends. */
  radius: number;
  /** Where the edge was when the current phase began, and where the phase takes it. */
  from: number;
  to: number;
  phase: number;
  /** The edge is moving (as opposed to waiting to). */
  shrinking: boolean;
  /** Seconds until the edge starts moving, or until it stops. */
  timeLeft: number;
  /** The last phase has run: there is no ground left. */
  done: boolean;
}

export function createZone(): Zone {
  return { radius: ZONE_START, from: ZONE_START, to: ZONE_PHASES[0].to, phase: 0, shrinking: false, timeLeft: ZONE_PHASES[0].hold, done: false };
}

/**
 * Advance the edge by `dt` seconds. Returns 'shrink' on the tick it starts to
 * move and 'hold' on the tick it comes to rest, otherwise null.
 */
export function advanceZone(z: Zone, dt: number): 'shrink' | 'hold' | null {
  if (z.done) return null;
  z.timeLeft -= dt;
  if (!z.shrinking) {
    if (z.timeLeft > 0) return null;
    z.shrinking = true;
    z.timeLeft += ZONE_PHASES[z.phase].shrink;
    return 'shrink';
  }
  if (z.timeLeft > 0) {
    z.radius = z.to + (z.from - z.to) * (z.timeLeft / ZONE_PHASES[z.phase].shrink);
    return null;
  }
  z.radius = z.to;
  z.from = z.to;
  z.shrinking = false;
  if (z.phase + 1 >= ZONE_PHASES.length) {
    z.done = true;
    z.timeLeft = 0;
    return 'hold';
  }
  z.phase++;
  z.to = ZONE_PHASES[z.phase].to;
  z.timeLeft += ZONE_PHASES[z.phase].hold;
  return 'hold';
}
