# BR Arena

A browser first-person shooter about momentum, built towards a multiplayer battle royale. You are an orb of light
skiing and boosting across a vast pit of sand mountains at dusk, firing balls of light at bots that fire back.

![Skiing through the Dune Sea at 139 km/h as a lance bolt reaches its target](docs/dune-sea.jpg)

Built with [three.js](https://threejs.org/), TypeScript and Vite. No art or audio assets: everything you see is
generated at load time and every sound is synthesised.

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
| `W A S D` | Steer |
| Mouse | Look |
| `Space` | Ski: hold to slide with no friction |
| `Shift` (or `E`) | Boost: burns energy to climb and fly |
| Left click | Fire |
| Right click (or `Z`) | Zoom |
| `1` `2` `3` | Blast Orb / Pulse Repeater / Light Lance |
| Mouse wheel, `Q` | Cycle weapons, last weapon |
| `K` | Respawn |
| `Esc`, `P` | Menu, settings and tuning |

## The arena

The Dune Sea is a bowl 1.8 km from rim to rim. Its floor is sand mountains: within a couple of hundred metres
the ground typically rises and falls 75 m, and as much as 170 m, with faces commonly 15 to 35 degrees and up to
the limit of what you can stand on. The wall around it stands another hundred metres clear above the highest of
them, so the whole arena is one enormous half-pipe that hands your speed back. Pillars of light mark the centre
and the rim.

It looks like almost nothing on purpose: smooth sand with no texture beyond a faint ripple near your feet, a
plain dusk sky, long shadows. The only bright things are lights, and everything that matters is one.

## Movement

You hover just above the sand. Hold `Space` and friction is gone: gravity pulls you down every slope and you
keep whatever speed you gain, so the hills become the engine. Steering while skiing carves, turning your
velocity without costing speed, and steering against your direction of travel brakes. Let go of `Space` and you
are back to an ordinary hover-walk, which holds you still on any slope you can stand on.

`Shift` fires the booster: mostly upward thrust, with a push in the direction you are steering. It drains a tank
that lasts three seconds and only refills while the booster is off. Use it to carry speed over the next crest
rather than to climb from a standstill. In the air, steering (with or without the booster) turns you and can
slow you, but never adds to the speed you have.

While you stay on the surface your speed is conserved through dips and over crests, apart from a little air
drag. It is lost on landing: whatever part of your velocity points into the ground when you touch down is gone,
so coming down on a slope that falls away under you keeps everything and landing flat does not. A simple
autopilot that just skis and boosts over rises averages around 155 km/h here and touches 285.

## Weapons

All three are balls of light, fired from the eye so they start exactly on the crosshair.

| Weapon | Speed | Damage | Refire | Notes |
| --- | --- | --- | --- | --- |
| Blast Orb | 75 m/s | 100 direct, up to 100 splash | 1.0 s | 6.5 m splash, and knockback you can jump with |
| Pulse Repeater | 150 m/s | 20 (+15 splash) | 0.1 s | Rapid stream for tracking |
| Light Lance | 450 m/s | 100 | 1.5 s | One very fast bolt; no splash |

The two orb weapons carry half of your own velocity, so you do not outrun your shots but must allow for your
own motion; the lance carries none and goes exactly where the crosshair is. The refire cooldown is shared across
weapons, and switching (0.15 s) runs alongside it.

## Targets, and bots that shoot back

Everything to shoot at is an orb of light, coloured by how it moves, with a pool of its light on the sand
beneath it (which is how you judge its height): drifters circling low over the dunes, soarers arcing high
overhead, still sentries from close to very far, one big slow orb for sustained fire. They respawn shortly after
being destroyed, and the HUD tracks accuracy per weapon.

![Under fire: a red arc shows where the last hit came from](docs/under-fire.jpg)

The six pink ones are bots that ski and boost by exactly the rules you do, and fight:

- The nearest three come after you, circling in; the rest wander.
- A bot fires only with a clear line of sight inside 280 m, and only after having had you in view for a moment.
- It picks a weapon for the range: blast at the ground under you up close, pulse orbs in bursts, the lance from
  far off.
- It aims at where you will be if you carry on as you are, and then misses by an amount that depends on its aim
  setting. Changing course is the defence.
- Its shots do 40% of normal damage by default. Standing still in the open gets you killed about once a minute;
  skiing keeps you alive.

Their shots are red. A red arc beside the crosshair points to where a hit came from. Health comes back after a
few seconds without being hit, and being destroyed puts you at another spawn point. Nobody is fired on for the
first moments after appearing. The **Tuning** tab has a switch to turn the shooting off, and sliders for the
bots' aim and damage.

## How the code is organised

```
src/
  sim/        The game simulation. No DOM, no three.js, no wall-clock time.
    terrain.ts     Heightfield: smooth sampling, normals, ray casts, the noise the dunes are made from
    glide.ts       Movement: skiing, boosting, the arena's edge and roof
    world.ts       Weapons, projectiles, damage, bot fire control; advances everything one tick
    targets.ts     Target behaviours, including how the skier bots ski and hunt
    aim.ts         Leading a moving target
    maps/          duneSea.ts: the shape of the dunes and what is in them
  render/     three.js presentation: terrain mesh and its baked lighting, sky, shots, effects, weapon motes
  audio/      Synthesised sound effects and the wind / ski / booster layers
  input/      Keyboard and mouse -> per-tick commands
  ui/         HUD, menu, settings
  game.ts     Fixed-tick loop, interpolation, and turning sim events into sights and sounds
tests/        Simulation tests (movement, terrain, weapons, bots, randomised stress tests)
```

A few decisions that matter for where this is going:

- **The simulation is deterministic and input-driven.** It advances in fixed 120 Hz ticks from a `UserCmd`
  (movement keys, buttons, view angles) and reports what happened as events. Rendering interpolates between
  ticks, and mouse look is applied the moment the mouse moves rather than once per tick. This is the shape
  client-side prediction and an authoritative server need, so the same `sim/` code can run in both places. The
  dunes are generated from seeded noise, so every machine builds the identical ground from the code alone, and
  the bots draw their randomness from the world's own seeded generator.
- **Bots are players in all but input.** A skier bot is a body moved by the same `glideMove` the player uses,
  fed inputs by a few lines of AI, firing the same projectiles with an owner attached. Replacing one with a
  networked human is a matter of where its inputs come from.
- **Collision is exact and cheap rather than a physics engine.** The ground is a heightfield sampled
  bicubically, so the surface and its normals are smooth and the skiing code can treat contact analytically
  (which is what lets it conserve speed). A full simulation tick, bots and all, costs under twenty microseconds.
- **Frame rate comes before detail.** The terrain is 100 chunks with four levels of detail, drawing about 65 to
  85 thousand triangles of its 557 thousand. Its lighting (low sun with soft shadows marched across the
  heightfield, sky light, beacon glow) is baked at load into one texture laid over the whole map, so the ground
  shader does a single texture lookup per pixel and shading is identical at every level of detail. Everything
  else is additive light batched into a few instanced draw calls: every glow in one, every comet tail in one,
  every pool of light under a target in one. A frame is 45 to 90 draw calls, and the game's own script work per
  frame is about 0.15 ms (measured headless; the GPU's share depends on the machine, and *Show FPS* in the
  settings will tell you).

## Tuning

The menu has a **Tuning** tab with live sliders for the numbers that most affect feel: gravity, boost power,
how long a tank lasts and how long it takes to refill, carving, hover-walk speed and knockback; each weapon's
speed and fire rate; how much of your velocity shots inherit; how fast the targets move; and whether the bots
shoot, how well, and how hard. Changes apply immediately and are remembered by the browser; *Copy values* gives
the current set as text, which is the easy way to hand a set-up that feels right back for it to become the
default.

The defaults themselves live in `src/sim/constants.ts` (`TUNING_GLIDE`), `src/sim/weapons.ts` and
`src/ui/settings.ts` (`DEFAULT_TUNING`). The shape of the dunes and where things start are in
`src/sim/maps/duneSea.ts`; how the bots fight is at the top of `src/sim/world.ts`.
