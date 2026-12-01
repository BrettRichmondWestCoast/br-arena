# BR Arena

A browser first-person shooter, built towards a multiplayer battle royale. So far it is about the fundamentals:
how moving and shooting feel. There are two arenas, each a test bed for a different kind of movement, with the
same three projectile weapons and targets to use them on.

![Skiing through the Dune Sea at 109 km/h as a lance shot lands](docs/dune-sea.jpg)

Built with [three.js](https://threejs.org/), TypeScript and Vite. No art or audio assets: everything you see is
generated at load time and every sound is synthesised.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

Other scripts: `npm run build` (type-check and bundle to `dist/`), `npm run preview` (serve the build),
`npm test` (simulation unit tests), `npm run typecheck`.

A desktop browser with a keyboard and mouse is required. Pick the arena in the menu, or open it directly with
`#dunes` or `#yard` on the end of the address.

## Dune Sea: skiing and boosting

A pit of rolling sand 1.6 km from rim to rim. The floor is a field of dunes (typically 20 to 80 m from trough to
crest) and the edge is a wall 170 m high, so the whole arena is one enormous half-pipe that hands your speed
back. It is dusk; the only bright things are lights.

| Input | Action |
| --- | --- |
| `W A S D` | Steer |
| Mouse | Look |
| `Space` | Ski: hold to slide with no friction |
| `Shift` | Boost: burns energy to climb and fly |
| Left click / right click | Fire / zoom |
| `1` `2` `3` | Blast Orb / Pulse Repeater / Light Lance |
| Mouse wheel, `Q` | Cycle weapons, last weapon |
| `K` | Respawn |
| `Esc` | Menu and settings |

**Movement.** You are an orb of light hovering just above the sand. Hold `Space` and friction is gone: gravity
pulls you down every slope and you keep whatever speed you gain, so the dunes become the engine. Steering while
skiing carves, turning your velocity without costing speed, and steering against your direction of travel
brakes. Let go of `Space` and you are back to an ordinary hover-walk that stops when you stop.

`Shift` fires the booster: mostly upward thrust, with a push in the direction you are steering. It drains a tank
that lasts three seconds and only refills while the booster is off. Use it to carry speed over the next crest
rather than to climb from a standstill.

While you stay on the surface your speed is conserved through dips and over crests, apart from a little air
drag. It is lost on landing: whatever part of your velocity points into the ground when you touch down is gone,
so coming down on a slope that falls away under you keeps everything and landing flat does not. A simple
autopilot that just skis and boosts over rises averages around 190 km/h here and touches 285 off the wall.

**Weapons** are the same three as below, re-tuned for the distances: Blast Orb 75 m/s with a 6.5 m splash, Pulse
Repeater 150 m/s, Light Lance 900 m/s. The two orb weapons carry half of your own velocity, so you do not outrun
your shots; the lance goes exactly where the crosshair is.

**Targets** are orbs of light too, coloured by how they move: drifters circling low over the sand, soarers
arcing high overhead, still sentries from close to very far, one big slow orb for sustained fire, and six
skiers, which are bots moving by exactly the rules you do. Each casts a pool of light on the ground beneath it,
which is also how you judge its height.

## Vertex Yard: running and jumping

![A lance shot destroying a target on the bridge of Vertex Yard](docs/vertex-yard.jpg)

An open yard ringed by a raised gallery, crossed by a bridge and overlooked by two high perches, linked by
ramps, stairs and jump pads.

Controls are as above, except `W A S D` moves, `Space` jumps (hold to keep hopping) and `Shift` or `C` crouches.

**Movement** is the classic arena-shooter model: ground friction plus acceleration towards a wish direction, the
same rule in the air (which is what makes strafe-jumping and bunny-hopping work), step climbing, slopes, jump
pads and blast jumps. Two air-physics tunings are selectable in the menu: *Air control* (steerable jumps,
snappier ground movement) and *Classic* (strafe-jumping only). The speed meter reads in Quake units per second,
where 320 is run speed.

**Targets** here also include strafers that dodge along lanes and hoppers that bounce like bunny-hopping players
(and can be juggled with splash).

## Weapons

All three are projectiles made of light, fired from the eye so they land exactly on the crosshair.

| Weapon | Damage | Refire | Yard speed | Dune speed | Notes |
| --- | --- | --- | --- | --- | --- |
| Blast Orb | 100 direct, up to 100 splash | 0.8 s (1.0 s in the dunes) | 31 m/s | 75 m/s | Big splash, and knockback you can jump with |
| Pulse Repeater | 20 (+15 splash) | 0.1 s | 75 m/s | 150 m/s | Rapid stream for tracking |
| Light Lance | 100 | 1.5 s | 281 m/s | 900 m/s | Near-instant beam; still needs a small lead at range |

The refire cooldown is shared across weapons, and switching (0.15 s) runs alongside it. Targets respawn shortly
after being destroyed, and the HUD tracks accuracy per weapon.

## How the code is organised

```
src/
  sim/        The game simulation. No DOM, no three.js, no wall-clock time.
    collision.ts   Convex-brush world: swept box / sphere / ray traces
    terrain.ts     Heightfield: smooth sampling, normals, ray casts
    pmove.ts       Player movement in the yard (run, jump, strafe)
    glide.ts       Player movement in the dunes (ski, boost)
    world.ts       Weapons, projectiles, damage; advances everything one tick
    targets.ts     Target behaviours, including the skier bots
    maps/          Level definitions: trainingArena.ts (Vertex Yard), duneSea.ts
  render/     three.js presentation: terrain and brush meshes with baked lighting, sky, effects, weapon motes
  audio/      Synthesised sound effects and the wind / ski / booster layers
  input/      Keyboard and mouse -> per-tick commands
  ui/         HUD, menu, settings
  game.ts     Fixed-tick loop, interpolation, and turning sim events into sights and sounds
tests/        Simulation tests (movement, terrain, collision, weapons, randomised stress tests)
```

A few decisions that matter for where this is going:

- **The simulation is deterministic and input-driven.** It advances in fixed 120 Hz ticks from a `UserCmd`
  (movement keys, buttons, view angles) and reports what happened as events. Rendering interpolates between
  ticks, and mouse look is applied the moment the mouse moves rather than once per tick. This is the shape
  client-side prediction and an authoritative server need, so the same `sim/` code can run in both places. The
  dunes are generated from seeded noise, so every machine builds the identical ground from the code alone.
- **Collision is exact and cheap rather than a physics engine.** The yard is Quake-style convex brushes; the
  dunes are a heightfield sampled bicubically, so the surface and its normals are smooth and the skiing code can
  treat contact analytically (which is what lets it conserve speed). A full simulation tick costs a few
  microseconds in the yard and under twenty in the dunes.
- **Lighting is baked at load.** In the yard, by ray casting against the level's brushes (sun with soft shadows
  and one bounce, sky light, ambient occlusion, coloured point lights). In the dunes, per vertex from the low sun
  with soft shadows marched across the heightfield. A handful of dynamic lights are added in the shader for
  shots and explosions.
- **Frame rate comes before detail.** The dune terrain is 100 chunks with four levels of detail, drawing 70 to
  95 thousand triangles of its 426 thousand. Everything else in the dunes is additive light batched into a few
  instanced draw calls: every glow in one, every beam in one, every pool of light under a target in one. A
  frame is 50 to 80 draw calls in total, and the game's own script work per frame is about 0.2 ms (measured
  headless; the GPU's share depends on the machine, and *Show FPS* in the settings will tell you).

## Tuning

The menu has a **Tuning** tab with live sliders for the numbers that most affect feel. In the dunes: gravity,
boost power, how long a tank lasts and how long it takes to refill, carving, hover-walk speed and knockback,
each weapon's speed and fire rate, how much of your velocity shots inherit, and how fast the targets move. In
the yard: run speed, jump speed, gravity and knockback, plus the same weapon and target settings. Changes apply
immediately and are remembered by the browser; *Copy values* gives the current set as text, which is the easy
way to hand a set-up that feels right back for it to become the default.

The defaults themselves live in `src/sim/constants.ts` (movement for both arenas: `TUNING_GLIDE` is the dunes),
`src/sim/weapons.ts` (stock weapon numbers) and `src/ui/settings.ts` (`DEFAULT_TUNING` for the yard in Quake
units, `DEFAULT_DUNE_TUNING` for the dunes in metres). The shape of the dunes, where things spawn and the
weapon overrides for that arena are in `src/sim/maps/duneSea.ts`; the yard's layout, jump pads, lights and
target routes are in `src/sim/maps/trainingArena.ts`.
