# BR Arena

A browser first-person arena shooter, built towards a multiplayer battle royale. This first milestone is
about the fundamentals: movement, three projectile weapons, and a training arena to feel them out in.

![A laser shot destroying a target on the bridge of the training arena](docs/screenshot.jpg)

Built with [three.js](https://threejs.org/), TypeScript and Vite. No art or audio assets: textures are painted
procedurally at load time and every sound is synthesised.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

Other scripts: `npm run build` (type-check and bundle to `dist/`), `npm run preview` (serve the build),
`npm test` (simulation unit tests), `npm run typecheck`.

A desktop browser with a keyboard and mouse is required.

## Controls

| Input | Action |
| --- | --- |
| `W A S D` | Move |
| Mouse | Look |
| `Space` | Jump (hold to keep hopping) |
| `Shift` / `C` | Crouch |
| Left click | Fire |
| Right click | Zoom |
| `1` `2` `3` | Rocket Launcher / Orb Repeater / Laser Lance |
| Mouse wheel, `Q` | Cycle weapons, last weapon |
| `K` | Respawn |
| `Esc` | Menu and settings |

## What's here

**Movement** is the classic arena-shooter model: ground friction plus acceleration towards a wish direction, the
same rule in the air (which is what makes strafe-jumping and bunny-hopping work), step climbing, slopes, jump pads
and rocket jumps. Two air-physics tunings are selectable in the menu: *Air control* (steerable jumps, snappier
ground movement) and *Classic* (strafe-jumping only). The HUD speed meter reads in Quake units per second, where
320 is run speed.

**Weapons** are all projectiles, fired from the eye so they land exactly on the crosshair:

| Weapon | Speed | Damage | Refire | Notes |
| --- | --- | --- | --- | --- |
| Rocket Launcher | 31 m/s | 100 direct, up to 100 splash | 0.8 s | 3.75 m splash radius, knockback (rocket jumps) |
| Orb Repeater | 75 m/s | 20 (+15 splash) | 0.1 s | Rapid stream for tracking |
| Laser Lance | 281 m/s | 100 | 1.5 s | Near-instant bolt; still needs a small lead at range |

The refire cooldown is shared across weapons, and switching (0.15 s) runs alongside it.

**Targets** are spheres with different movement: strafers that dodge along lanes, floaters on smooth paths,
hoppers that bounce like bunny-hopping players (and can be juggled with splash), small distant sentries, and one
big slow target for sustained fire. They respawn shortly after being destroyed, and the HUD tracks accuracy per
weapon.

**The arena**, *Vertex Yard*, is an open yard ringed by a raised gallery, crossed by a bridge and overlooked by
two high perches, linked by ramps, stairs and jump pads.

## How the code is organised

```
src/
  sim/        The game simulation. No DOM, no three.js, no wall-clock time.
    collision.ts   Convex-brush world: swept box / sphere / ray traces
    brushes.ts     Building brushes from boxes, ramps and prisms
    pmove.ts       Player movement
    world.ts       Weapons, projectiles, damage; advances everything one tick
    targets.ts     Target behaviours
    maps/          Level definitions
  render/     three.js presentation: world mesh and lighting bake, sky, effects, weapon model
  audio/      Synthesised sound effects
  input/      Keyboard and mouse -> per-tick commands
  ui/         HUD, menu, settings
  game.ts     Fixed-tick loop, interpolation, and turning sim events into sights and sounds
tests/        Simulation tests (movement, collision, weapons, a randomised stress test)
```

A few decisions that matter for where this is going:

- **The simulation is deterministic and input-driven.** It advances in fixed 120 Hz ticks from a `UserCmd`
  (movement keys, buttons, view angles) and reports what happened as events. Rendering interpolates between
  ticks, and mouse look is applied the moment the mouse moves rather than once per tick. This is the shape
  client-side prediction and an authoritative server need, so the same `sim/` code can run in both places.
- **Collision is Quake-style brush tracing** rather than a physics engine: exact at any speed, cheap (a full
  simulation tick costs a few microseconds), and easy to reason about.
- **Lighting is baked at load** by ray casting against the level's brushes (sun with soft shadows and one bounce,
  sky light, ambient occlusion, coloured point lights) into per-vertex colours, with a handful of dynamic lights
  added in the shader for rockets and explosions. That gives the smooth lightmapped look of early-2000s arena
  shooters at no runtime cost.

## Tuning

The menu has a **Tuning** tab with live sliders for the numbers that most affect feel: run speed, jump speed,
gravity, knockback, each weapon's projectile speed, fire rate and (for rockets) splash radius, and how fast the
targets move. Changes apply immediately and are remembered by the browser; *Copy values* gives the current set
as text, which is the easy way to hand a set-up that feels right back for it to become the default.

The defaults themselves live in `src/sim/constants.ts` (movement, hull size, knockback, weapon switch times),
`src/sim/weapons.ts` (projectile speeds, damage, splash, refire) and `src/ui/settings.ts` (`DEFAULT_TUNING`, in
Quake units). The arena layout, jump pads, lights and target routes are in `src/sim/maps/trainingArena.ts`.
