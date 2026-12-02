// "Dune Sea" — a vast pit of sand mountains.
//
// A bowl a mile across whose floor is anything but flat: dunes the size of
// hills, with long crests to launch from, broad faces to ski down and deep
// troughs between them, over slower swells that lift whole regions into
// massifs or sink them into basins. The bowl wall rises well above all of it
// at the edge, so the arena is one enormous half-pipe that always hands your
// speed back.
//
// The ground is generated from deterministic noise, so every client and a
// future server build the identical surface from this code alone.
//
// The same ground serves both modes. A deathmatch fills it with practice
// targets and a few bots; a battle royale has nothing in it but players,
// who all start on the rim.

import { GLIDE_RADIUS, PLAYER_MAX_HEALTH } from '../constants';
import type { Beacon, MapData } from '../mapdef';
import type { TargetDef } from '../targets';
import { Heightfield, fbm2, noise2 } from '../terrain';
import { type GameMode, type SpawnPoint, teamGame, teamSizeOf } from '../types';
import { vec3, vnormalize } from '../vec';

const BASE_CELLS = 640;
const CELL_SIZE = 4;
const SEED = 20;

/** Where the dune floor gives way to the bowl wall, and where the wall crests. */
const PIT_RADIUS = 520;
const RIM_RADIUS = 900;
const RIM_HEIGHT = 230;
/** Players are turned back here, most of the way up the wall. */
const PLAY_RADIUS = 850;
/** Between these distances from the centre the ground levels out, to this height, for good. */
const OUTER_FLAT_START = 1150;
const OUTER_FLAT_END = 1250;
const OUTER_LEVEL = 24 + RIM_HEIGHT - 110;
/** Skier bots begin at least this far from the first spawn point. */
const BOT_START_DISTANCE = 300;
/** Battle royale: everyone starts on a circle this far out, just under the crest of the rim. */
const ROYALE_RING = 835;
/**
 * The solo game is played on less of the bowl: the ground ends this far out once the desert has gone,
 * everyone starts just inside that, and the edge closes in this many seconds, most of it early.
 */
const SOLO_RIM = 700;
const SOLO_RING = 650;
const SOLO_CLOSE = 240;
const SOLO_CURVE = 2;
/** ...and this many bots start there with you, unless told otherwise. */
export const ROYALE_BOTS = 9;

function smooth(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * The team game is played on a bigger bowl: every radius this many times
 * the usual, with dunes of the same size, so there are simply more of them.
 */
export const TEAMS_SCALE = 1.5;

/**
 * Height of the sand at a world position. `k` scales the bowl (see
 * TEAMS_SCALE): the dunes are measured against a bowl of the usual size.
 */
export function duneHeight(x: number, z: number, k = 1): number {
  const r = Math.hypot(x, z) / k;

  // The pit: a shallow dish, then the wall, then the open desert beyond the rim.
  const dish = 24 * Math.min(r / PIT_RADIUS, 1) ** 2;
  const wall = RIM_HEIGHT * smooth((r - PIT_RADIUS) / (RIM_RADIUS - PIT_RADIUS));
  const beyond = -110 * smooth((r - RIM_RADIUS) / 340);

  // Massifs and basins: whole regions raised or sunk.
  const massif = (noise2(x / 640, z / 640, SEED + 41) - 0.5) * 130;

  // Great dunes: long crests lying across the wind. The coordinates are turned
  // off-axis and bent by a slow warp so no two crests run quite parallel.
  const u = x * 0.8 + z * 0.6 + (noise2(x / 420, z / 420, SEED + 3) - 0.5) * 240;
  const w = -x * 0.6 + z * 0.8 + (noise2(x / 380, z / 380, SEED + 5) - 0.5) * 180;
  const n = noise2(u / 350, w / 225, SEED);
  // Ridged noise gives crests; the constant rounds them off, so they are
  // smooth to ski over and never a knife edge.
  const big = (1 - Math.sqrt((2 * n - 1) ** 2 + 0.08)) * 88;

  // Hills in between, and a gentle swell on top of everything.
  const hills = (fbm2(x / 170, z / 170, SEED + 11, 2) - 0.5) * 54;
  const swell = (noise2(x / 56, z / 56, SEED + 19) - 0.5) * 3;

  // Some regions are towering dune seas, others merely rolling.
  const drama = 0.5 + 0.8 * smooth(noise2(x / 560, z / 560, SEED + 31) * 1.3 - 0.15);
  // The wall itself is smoother, so it works as a ramp.
  const onWall = 1 - 0.85 * smooth((r - PIT_RADIUS + 60) / (RIM_RADIUS - PIT_RADIUS));

  const h = dish + wall + beyond + (massif + (big + hills) * drama + swell) * onWall;
  // Far outside the rim everything settles to one level, and stays there: the
  // map ends on a perfectly flat plain, which the renderer can carry on to the horizon.
  const flat = smooth((r - OUTER_FLAT_START) / (OUTER_FLAT_END - OUTER_FLAT_START));
  return h + (OUTER_LEVEL - h) * flat;
}

export function buildTerrain(k = 1): Heightfield {
  const CELLS = Math.round((BASE_CELLS * k) / 2) * 2;
  const n = CELLS + 1;
  const heights = new Float32Array(n * n);
  const origin = (-CELLS * CELL_SIZE) / 2;
  for (let j = 0; j < n; j++) {
    const z = origin + j * CELL_SIZE;
    for (let i = 0; i < n; i++) heights[j * n + i] = duneHeight(origin + i * CELL_SIZE, z, k);
  }
  return new Heightfield(CELLS, CELL_SIZE, heights);
}

/** The highest grid point within `radius` of (cx, cz). */
function highestNear(t: Heightfield, cx: number, cz: number, radius: number): [number, number] {
  let best = -Infinity;
  let bx = cx;
  let bz = cz;
  for (let z = cz - radius; z <= cz + radius; z += t.cellSize) {
    for (let x = cx - radius; x <= cx + radius; x += t.cellSize) {
      if ((x - cx) ** 2 + (z - cz) ** 2 > radius * radius) continue;
      const h = t.height(x, z);
      if (h > best) {
        best = h;
        bx = x;
        bz = z;
      }
    }
  }
  return [bx, bz];
}

/** Yaw that faces the best run downhill from (x, z). */
function downhillYaw(t: Heightfield, x: number, z: number): number {
  let best = Infinity;
  let yaw = 0;
  for (let k = 0; k < 32; k++) {
    const a = (k / 32) * Math.PI * 2;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    // Favour a long descent over a short drop.
    const h = t.height(x + dx * 60, z + dz * 60) + t.height(x + dx * 140, z + dz * 140);
    if (h < best) {
      best = h;
      yaw = Math.atan2(-dx, -dz);
    }
  }
  return yaw;
}

/**
 * Build the map for a mode. The ground takes a moment to generate, so pass
 * the `terrain` of a map built earlier to share it. `bots` is how many
 * opponents a battle royale has.
 */
export function buildDuneSea(
  mode: GameMode = 'deathmatch',
  terrain: Heightfield = buildTerrain(teamGame(mode) ? TEAMS_SCALE : 1),
  bots = ROYALE_BOTS,
): MapData {
  // How big a bowl this ground is: told from the ground itself, so a shared terrain cannot be mistaken.
  const scale = terrain.cells / BASE_CELLS;
  const polar = (r: number, degrees: number): [number, number] => {
    const a = (degrees * Math.PI) / 180;
    return [Math.cos(a) * r, Math.sin(a) * r];
  };

  // --- spawns: dune crests with a run downhill in front of you ---
  const spawns: SpawnPoint[] = [];
  const addSpawn = (cx: number, cz: number, search: number): void => {
    const [x, z] = highestNear(terrain, cx, cz, search);
    spawns.push({ pos: vec3(x, terrain.height(x, z), z), yaw: downhillYaw(terrain, x, z) });
  };
  addSpawn(0, 0, 200);
  for (const a of [20, 92, 164, 236, 308]) {
    const [x, z] = polar(340, a);
    addSpawn(x, z, 150);
  }
  const home = spawns[0].pos;

  // --- targets ---
  // (A deathmatch is players and nothing else: the orbs that used to drift and hang about it are gone.)
  const targets: TargetDef[] = [];
  // Skiers: bots moving the way players do, and the size players are.
  for (const [r, a] of [
    [150, 60],
    [190, 180],
    [240, 300],
    [330, 20],
    [380, 140],
    [430, 250],
  ] as const) {
    let [x, z] = polar(r, a);
    // Not on top of where the player starts: a fight should take a moment to find you.
    const dx = x - home.x;
    const dz = z - home.z;
    const d = Math.hypot(dx, dz) || 1;
    if (d < BOT_START_DISTANCE) {
      x = home.x + (dx / d) * BOT_START_DISTANCE;
      z = home.z + (dz / d) * BOT_START_DISTANCE;
    }
    targets.push({ kind: 'skier', radius: GLIDE_RADIUS, health: PLAYER_MAX_HEALTH, home: vec3(x, 0, z) });
  }

  // A battle royale has none of that: only players. (The world lines them up round the rim.)
  const royale = mode !== 'deathmatch';
  const teams = teamGame(mode);
  const size = teamSizeOf(mode);
  if (royale) {
    targets.length = 0;
    // In teams: whole teams only, the player among them, as near to the number asked for as that allows.
    // (Four times as many teams as that number of players would make: the bowl is big enough for them.)
    const count = teams ? Math.min(16, Math.max(2, Math.round((bots + 1) / size) * 4)) * size - 1 : bots;
    for (let i = 0; i < count; i++) targets.push({ kind: 'skier', radius: GLIDE_RADIUS, health: PLAYER_MAX_HEALTH, home: vec3(0, 0, 0) });
  }

  // --- landmarks: pillars of light around the rim (the middle is left clear: pillars there mean something has fallen) ---
  const beacons: Beacon[] = [];
  for (let k = 0; k < 6; k++) {
    const [x, z] = polar(RIM_RADIUS * scale, k * 60 + 30);
    beacons.push({ x, z, color: k % 2 ? [1.0, 0.35, 0.85] : [0.35, 0.85, 1.0], height: 420, radius: 4.5 });
  }

  // Low sun: long shadows, and enough dusk for light to read as light.
  const sunDir = vec3(0.8, 0.25, -0.54);
  vnormalize(sunDir, sunDir);

  const extent = terrain.extent + 60;
  return {
    name: 'Dune Sea',
    terrain,
    playRadius: PLAY_RADIUS * scale,
    ceiling: terrain.maxY + 250,
    spawns,
    targets,
    // (Deeper in a battle royale, where the ground can fall away from under a shot.)
    boundsMin: vec3(-extent, terrain.minY - 60 - (royale ? terrain.collapseDepth : 0), -extent),
    boundsMax: vec3(extent, terrain.maxY + 800, extent),
    // (On the bigger bowl the edge has further to come, and comes a little faster: seven and a half minutes of it.)
    royale: !royale
      ? undefined
      : teams
        ? { ring: ROYALE_RING * scale, teamSize: size, rim: RIM_RADIUS * scale, close: scale > 1 ? 450 : undefined }
        : // (Every player for themselves: a smaller circle to start in, and one that comes in fast and then slows.)
          { ring: SOLO_RING * scale, teamSize: 1, rim: SOLO_RIM * scale, close: SOLO_CLOSE, curve: SOLO_CURVE },
    sunDir,
    sunColor: [1.25, 0.62, 0.34],
    skyColor: [0.25, 0.27, 0.48],
    ambientColor: [0.1, 0.09, 0.16],
    beacons,
  };
}
