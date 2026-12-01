// "Vertex Yard" — the training arena.
//
// An open-air yard ringed by a raised gallery, crossed by a bridge and
// overlooked by two high perches: three height tiers linked by ramps, stairs
// and jump pads, with long sightlines for the laser, floors and walls to
// bounce rocket splash off, and room to build strafe-jump speed.
//
// Coordinates are metres. +X is east, +Z is north, +Y is up; the yard floor
// is y = 0 and the layout is symmetric under a 180 degree turn about the
// vertical axis.

import { type FaceMats, box, prism, ramp, rotatedBox } from '../brushes';
import type { Brush } from '../collision';
import type { MapData, RGB } from '../mapdef';
import { jumpPadVelocity } from '../pmove';
import type { TargetDef } from '../targets';
import type { JumpPad, PointLight, SpawnPoint } from '../types';
import { vec3, vnormalize } from '../vec';

const WARM: RGB = [1.0, 0.6, 0.28];
const COOL: RGB = [0.28, 0.85, 1.0];

export function buildTrainingArena(): MapData {
  const brushes: Brush[] = [];
  const lights: PointLight[] = [];
  const jumpPads: JumpPad[] = [];
  const add = (b: Brush): Brush => {
    brushes.push(b);
    return b;
  };

  /** Visual-only geometry: no collision, no shadow. */
  const DECOR = { contents: 0, castShadow: false } as const;

  const GALLERY_Y = 4;
  const SLAB = 0.5;
  const PERCH_Y = 8;

  // --- ground ---------------------------------------------------------------
  add(box(-28, -2, -20, 28, 0, 20, { top: 'floor', all: 'dark' }));
  add(box(-36, -2, 20, 36, 0, 28, { top: 'floor2', all: 'wall' }));
  add(box(-36, -2, -28, 36, 0, -20, { top: 'floor2', all: 'wall' }));
  add(box(-36, -2, -20, -28, 0, 20, { top: 'floor2', all: 'wall' }));
  add(box(28, -2, -20, 36, 0, 20, { top: 'floor2', all: 'wall' }));

  // --- perimeter walls, built in horizontal bands ---------------------------
  const wallRun = (x0: number, z0: number, x1: number, z1: number): void => {
    add(box(x0, 0, z0, x1, 8, z1, 'wall'));
    add(box(x0, 8, z0, x1, 8.5, z1, 'trim'));
    add(box(x0, 8.5, z0, x1, 14, z1, 'wall2'));
    add(box(x0, 14, z0, x1, 14.5, z1, 'trim'));
  };
  wallRun(-36, -28, -34, 28); // west
  wallRun(34, -28, 36, 28); // east
  wallRun(-34, 26, 34, 28); // north
  wallRun(-34, -28, 34, -26); // south

  // --- gallery ring (y = 4) --------------------------------------------------
  const slabMats: FaceMats = { top: 'plate', bottom: 'ceil', sides: 'trim' };
  const g0 = GALLERY_Y - SLAB;
  add(box(-34, g0, 20, 34, GALLERY_Y, 26, slabMats));
  add(box(-34, g0, -26, 34, GALLERY_Y, -20, slabMats));
  add(box(-34, g0, -20, -28, GALLERY_Y, 20, slabMats));
  add(box(28, g0, -20, 34, GALLERY_Y, 20, slabMats));

  // Warm light strips along the gallery's inner edge.
  add(box(-27.5, 3.62, 19.94, 27.5, 3.8, 20, 'light_warm', DECOR));
  add(box(-27.5, 3.62, -20, 27.5, 3.8, -19.94, 'light_warm', DECOR));
  add(box(-28, 3.62, -19.5, -27.94, 3.8, 19.5, 'light_warm', DECOR));
  add(box(27.94, 3.62, -19.5, 28, 3.8, 19.5, 'light_warm', DECOR));

  /** Thin metal bands around a pillar's foot and head (visual only, so they can't trip anyone). */
  const collars = (x0: number, z0: number, x1: number, z1: number, top: number): void => {
    const e = 0.06;
    add(box(x0 - e, 0, z0 - e, x1 + e, 0.28, z1 + e, 'trim', DECOR));
    add(box(x0 - e, top - 0.24, z0 - e, x1 + e, top, z1 + e, 'trim', DECOR));
  };

  // Arcade pillars under the gallery's inner edge.
  const pillar = (x0: number, z0: number): void => {
    add(box(x0, 0, z0, x0 + 1, g0, z0 + 1, 'pillar'));
    collars(x0, z0, x0 + 1, z0 + 1, g0);
  };
  for (const x of [-20, -12, -4, 4, 12, 20]) {
    pillar(x - 0.5, 20);
    pillar(x - 0.5, -21);
  }
  for (const z of [-12, -4, 4, 12]) {
    pillar(-29, z - 0.5);
    pillar(28, z - 0.5);
  }
  for (const x of [-29, 28]) {
    for (const z of [-21, 20]) pillar(x, z);
  }

  // --- bridge across the yard (north-south, y = 4) ---------------------------
  add(box(-3, g0, -20, 3, GALLERY_Y, 20, { top: 'plate2', bottom: 'ceil', sides: 'trim' }));
  add(prism(0, 9, 1.5, 8, 0, g0, 'pillar'));
  add(prism(0, -9, 1.5, 8, 0, g0, 'pillar'));
  // Light strips along the bridge edges.
  add(box(-3.06, 3.62, -19.5, -3, 3.8, 19.5, 'light_cool', DECOR));
  add(box(3, 3.62, -19.5, 3.06, 3.8, 19.5, 'light_cool', DECOR));

  // --- ramps from the yard up to the gallery ----------------------------------
  const rampMats: FaceMats = { slope: 'plate2', all: 'wall2' };
  add(ramp(6, 0, -20, 16, GALLERY_Y, -17, '+x', rampMats));
  add(box(16, g0, -20, 21, GALLERY_Y, -17, slabMats));
  add(ramp(-16, 0, 17, -6, GALLERY_Y, 20, '-x', rampMats));
  add(box(-21, g0, 17, -16, GALLERY_Y, 20, slabMats));

  // --- plinths (y = 2) ---------------------------------------------------------
  const plinthMats: FaceMats = { top: 'plate', all: 'wall2' };
  const stepMats: FaceMats = { top: 'plate2', all: 'wall2' };
  // West: ramp on the south side, stairs on the north.
  add(box(-21, 0, -6, -11, 2, 6, plinthMats));
  add(ramp(-19, 0, -11, -13, 2, -6, '+z', rampMats));
  add(box(-19, 0, 6, -13, 1.5, 6.75, stepMats));
  add(box(-19, 0, 6.75, -13, 1.0, 7.5, stepMats));
  add(box(-19, 0, 7.5, -13, 0.5, 8.25, stepMats));
  // East: the same, turned 180 degrees.
  add(box(11, 0, -6, 21, 2, 6, plinthMats));
  add(ramp(13, 0, 6, 19, 2, 11, '-z', rampMats));
  add(box(13, 0, -6.75, 19, 1.5, -6, stepMats));
  add(box(13, 0, -7.5, 19, 1.0, -6.75, stepMats));
  add(box(13, 0, -8.25, 19, 0.5, -7.5, stepMats));

  // --- perches (y = 8) ----------------------------------------------------------
  add(box(-34, PERCH_Y - SLAB, -7, -30, PERCH_Y, 7, slabMats));
  add(box(30, PERCH_Y - SLAB, -7, 34, PERCH_Y, 7, slabMats));

  // --- cover ---------------------------------------------------------------------
  const lowWall: FaceMats = { top: 'trim', all: 'wall2' };
  add(box(4.5, 0, 3, 8.5, 1.3, 4, lowWall));
  add(box(-8.5, 0, -4, -4.5, 1.3, -3, lowWall));
  add(box(24, 0, -3, 26, 2, -1, 'crate'));
  add(box(24.3, 0, -1, 25.3, 1, 0, 'crate'));
  add(box(-26, 0, 1, -24, 2, 3, 'crate'));
  add(box(-25.3, 0, 0, -24.3, 1, 1, 'crate'));
  add(rotatedBox(-10, 0, -15.5, 0.75, 1.5, 0.75, 0.5, 'crate'));
  add(rotatedBox(10, 0, 15.5, 0.75, 1.5, 0.75, 0.5, 'crate'));

  // --- wall banners (decor) ----------------------------------------------------------
  for (const [x0, x1, mat] of [
    [-30, -22, 'accent_teal'],
    [-12, -4, 'accent_orange'],
    [4, 12, 'accent_teal'],
    [22, 30, 'accent_orange'],
  ] as const) {
    add(box(x0, 9.2, 25.9, x1, 13.2, 26, mat, DECOR));
    add(box(-x1, 9.2, -26, -x0, 13.2, -25.9, mat, DECOR));
  }
  for (const [z0, z1, mat] of [
    [-20, -12, 'accent_orange'],
    [12, 20, 'accent_teal'],
  ] as const) {
    add(box(-34, 9.2, z0, -33.9, 13.2, z1, mat, DECOR));
    add(box(33.9, 9.2, -z1, 34, 13.2, -z0, mat, DECOR));
  }

  // --- jump pads ---------------------------------------------------------------------
  const pad = (x: number, y: number, z: number, tx: number, ty: number, tz: number, apex: number): void => {
    add(box(x - 1, y, z - 1, x + 1, y + 0.15, z + 1, { top: 'pad', all: 'hazard' }));
    const from = vec3(x, y + 0.15, z);
    const target = vec3(tx, ty, tz);
    jumpPads.push({
      id: jumpPads.length,
      min: vec3(x - 0.8, y + 0.15, z - 0.8),
      max: vec3(x + 0.8, y + 0.75, z + 0.8),
      from,
      target,
      apex,
      velocity: jumpPadVelocity(from, target, apex, vec3()),
    });
    lights.push({ pos: vec3(x, y + 1.3, z), color: COOL, intensity: 0.9, radius: 5.5 });
  };
  // Yard corners up to the gallery corners.
  pad(-23, 0, -15, -30.5, GALLERY_Y, -22.5, 6.8);
  pad(23, 0, 15, 30.5, GALLERY_Y, 22.5, 6.8);
  pad(-23, 0, 15, -30.5, GALLERY_Y, 22.5, 6.8);
  pad(23, 0, -15, 30.5, GALLERY_Y, -22.5, 6.8);
  // Plinth tops up to the perches.
  pad(-18.5, 2, 0, -32, PERCH_Y, 0, 10.2);
  pad(18.5, 2, 0, 32, PERCH_Y, 0, 10.2);
  // Side galleries up to the perches.
  pad(-31, GALLERY_Y, -14, -32, PERCH_Y, -4.5, 10);
  pad(31, GALLERY_Y, 14, 32, PERCH_Y, 4.5, 10);

  // --- lights --------------------------------------------------------------------------
  // Warm lamps along the outer walls under the gallery.
  for (const x of [-24, -8, 8, 24]) {
    add(box(x - 0.6, 2.7, 25.86, x + 0.6, 3.0, 26, 'light_warm', DECOR));
    lights.push({ pos: vec3(x, 2.6, 25.1), color: WARM, intensity: 1.5, radius: 11 });
    add(box(x - 0.6, 2.7, -26, x + 0.6, 3.0, -25.86, 'light_warm', DECOR));
    lights.push({ pos: vec3(x, 2.6, -25.1), color: WARM, intensity: 1.5, radius: 11 });
  }
  for (const z of [-10, 10]) {
    add(box(-34, 2.7, z - 0.6, -33.86, 3.0, z + 0.6, 'light_warm', DECOR));
    lights.push({ pos: vec3(-33.1, 2.6, z), color: WARM, intensity: 1.5, radius: 11 });
    add(box(33.86, 2.7, z - 0.6, 34, 3.0, z + 0.6, 'light_warm', DECOR));
    lights.push({ pos: vec3(33.1, 2.6, z), color: WARM, intensity: 1.5, radius: 11 });
  }
  // Cool lights under the bridge and the perches.
  for (const z of [-15, 0, 15]) {
    add(box(-0.8, g0 - 0.08, z - 0.2, 0.8, g0, z + 0.2, 'light_cool', DECOR));
    lights.push({ pos: vec3(0, 3.0, z), color: COOL, intensity: 1.2, radius: 9 });
  }
  for (const sx of [-1, 1]) {
    add(box(sx * 32 - 0.2, PERCH_Y - SLAB - 0.08, -0.8, sx * 32 + 0.2, PERCH_Y - SLAB, 0.8, 'light_cool', DECOR));
    lights.push({ pos: vec3(sx * 32, 7.0, 0), color: COOL, intensity: 1.3, radius: 9 });
  }
  // A little warmth under the ramp landings.
  lights.push({ pos: vec3(18.5, 2.8, -18.5), color: WARM, intensity: 1.0, radius: 7 });
  lights.push({ pos: vec3(-18.5, 2.8, 18.5), color: WARM, intensity: 1.0, radius: 7 });

  // --- player spawns -------------------------------------------------------------------
  const spawns: SpawnPoint[] = [
    { pos: vec3(0, GALLERY_Y + 0.01, -23), yaw: Math.PI }, // south gallery, looking north along the bridge
    { pos: vec3(0, GALLERY_Y + 0.01, 23), yaw: 0 },
    { pos: vec3(-25, 0.01, -8), yaw: -Math.PI / 2 },
    { pos: vec3(25, 0.01, 8), yaw: Math.PI / 2 },
  ];

  // --- targets ---------------------------------------------------------------------------
  const R = 0.65;
  const yard = { minX: -25, maxX: 25, minZ: -17, maxZ: 17 };
  const targets: TargetDef[] = [
    // Strafers: dodging along lanes on every tier.
    { kind: 'strafer', radius: R, health: 100, speed: 8, a: vec3(-10, 0.85, 13), b: vec3(10, 0.85, 13) },
    { kind: 'strafer', radius: R, health: 100, speed: 8, a: vec3(-10, 0.85, -13), b: vec3(10, 0.85, -13) },
    { kind: 'strafer', radius: R, health: 100, speed: 7, a: vec3(0, 4.85, -15), b: vec3(0, 4.85, 15) },
    { kind: 'strafer', radius: R, health: 100, speed: 8, a: vec3(31, 4.85, -16), b: vec3(31, 4.85, 10) },
    { kind: 'strafer', radius: R, health: 100, speed: 6, a: vec3(-14, 2.85, -4.5), b: vec3(-14, 2.85, 4.5) },
    { kind: 'strafer', radius: R, health: 100, speed: 9, a: vec3(-20, 4.85, 23), b: vec3(20, 4.85, 23) },

    // Floaters: smooth arcs to lead.
    {
      kind: 'floater',
      radius: R,
      health: 100,
      speed: 9,
      path: [
        vec3(-22, 6, -12),
        vec3(0, 8.5, -15),
        vec3(22, 6, -12),
        vec3(25, 5, 0),
        vec3(22, 7, 12),
        vec3(0, 9, 15),
        vec3(-22, 6.5, 12),
        vec3(-25, 5, 0),
      ],
    },
    {
      // Low figure-eight weaving around the bridge columns.
      kind: 'floater',
      radius: R,
      health: 100,
      speed: 7,
      path: [
        vec3(5, 1.8, 9),
        vec3(0, 1.5, 13.5),
        vec3(-5, 1.8, 9),
        vec3(0, 2.0, 0),
        vec3(5, 1.8, -9),
        vec3(0, 1.5, -13.5),
        vec3(-5, 1.8, -9),
        vec3(0, 2.0, 0),
      ],
    },
    {
      // Small and fast, high up around the wall tops.
      kind: 'floater',
      radius: 0.5,
      health: 75,
      speed: 13,
      path: [
        vec3(-28, 12, -20),
        vec3(0, 14, -22),
        vec3(28, 12, -20),
        vec3(30, 13, 0),
        vec3(28, 12, 20),
        vec3(0, 14, 22),
        vec3(-28, 12, 20),
        vec3(-30, 13, 0),
      ],
    },
    {
      // Climbs and dives along the east side.
      kind: 'floater',
      radius: R,
      health: 100,
      speed: 8,
      path: [vec3(24, 2.5, -13), vec3(26, 7, -6), vec3(24, 11, 2), vec3(22, 7, 10), vec3(24, 2.5, 14), vec3(26, 5, 6)],
    },
    {
      // The big slow one: soaks up damage, good for testing sustained fire.
      kind: 'floater',
      radius: 1.1,
      health: 300,
      speed: 4.5,
      path: [
        vec3(9, 8, 0),
        vec3(6.4, 8.6, 6.4),
        vec3(0, 8, 9),
        vec3(-6.4, 7.4, 6.4),
        vec3(-9, 8, 0),
        vec3(-6.4, 8.6, -6.4),
        vec3(0, 8, -9),
        vec3(6.4, 7.4, -6.4),
      ],
    },

    // Hoppers: bounce around the yard like bunny-hopping players.
    { kind: 'hopper', radius: R, health: 100, speed: 7, jump: 8.5, home: vec3(-15, 0.8, 13), region: yard },
    { kind: 'hopper', radius: R, health: 100, speed: 7, jump: 8.5, home: vec3(15, 0.8, -13), region: yard },
    { kind: 'hopper', radius: R, health: 100, speed: 6, jump: 9.5, home: vec3(6, 0.8, 0), region: yard },

    // Sentries: small, distant, nearly still.
    { kind: 'sentry', radius: 0.4, health: 50, pos: vec3(0, 15.4, 27), bob: 0.25 },
    { kind: 'sentry', radius: 0.4, health: 50, pos: vec3(-35, 15.4, 0), bob: 0.25 },
    { kind: 'sentry', radius: 0.4, health: 50, pos: vec3(20, 15.4, -27), bob: 0.25 },
    { kind: 'sentry', radius: 0.4, health: 50, pos: vec3(35, 15.4, -14), bob: 0.25 },
  ];

  const sunDir = vec3(-0.58, 0.57, -0.58);
  vnormalize(sunDir, sunDir);

  return {
    id: 'yard',
    name: 'Vertex Yard',
    movement: 'arena',
    brushes,
    terrain: null,
    playRadius: 0,
    jumpPads,
    spawns,
    targets,
    weapons: [],
    killY: -12,
    boundsMin: vec3(-90, -30, -90),
    boundsMax: vec3(90, 90, 90),
    lights,
    sunDir,
    sunColor: [1.25, 1.06, 0.82],
    skyColor: [0.5, 0.58, 0.78],
    ambientColor: [0.23, 0.23, 0.26],
    sky: 'day',
    beacons: [],
  };
}
