# The Pit

A browser first-person shooter about momentum, built towards a multiplayer battle royale. You are an orb of light
skiing and boosting across a vast pit of sand mountains at dusk, firing balls of light at bots that fire back.
There are three ways to play it: an open **deathmatch** arena to practise in, a **solo royale** against bots
in which the ground itself falls away until one player is left, and a **team royale** and **duos**, the same in teams of three and of two.

![A battle royale mid-match: the glowing line on the far dunes is the edge of what is left](docs/battle-royale.jpg)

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

### Frame rate

The game is built to run as fast as the display can show. A browser never draws more frames than the display
refreshes, so 200 frames a second needs a display of 200 Hz or more; on anything slower the ceiling is the
display's own rate. Turn on *Show FPS* in the settings to see the rate, the time the game's own code spends on
each frame, and the resolution in use.

- **Auto resolution** (on by default) lowers the rendering resolution when that is what it takes to hold the
  best frame rate the display can show, up to 200, and raises it again when there is room. It works by trying:
  you may see the picture soften for a moment in the first seconds while it finds out what the machine can do.
- **Smooth edges** (off by default) is multisample anti-aliasing. It is the most expensive thing on offer, and
  the page reloads when you change it.
- **Resolution** caps the resolution by hand.

## Controls

| Input | Action |
| --- | --- |
| `W A S D` | Steer |
| Mouse | Look |
| `Space` | Boost: burns energy to climb and fly |
| `Shift` | Burst: a shove the way you are steering; 15 s to recover |
| Left click | Blast Orb |
| Right click (hold) | Pulse Repeater |
| `K` | Respawn (deathmatch) |
| `Enter` | New match, once a battle royale is over for you |
| `Esc`, `P` | Menu, mode, settings and tuning |

## The arena

The Dune Sea is a bowl 1.8 km from rim to rim. Its floor is sand mountains: within a couple of hundred metres
the ground typically rises and falls 75 m, and as much as 170 m, with faces commonly 15 to 35 degrees and up to
the limit of what you can stand on. The wall around it stands another hundred metres clear above the highest of
them, so the whole arena is one enormous half-pipe that hands your speed back. Pillars of light mark the rim. Beyond the rim the desert runs level to the horizon.

It looks like almost nothing on purpose: smooth sand with no texture beyond a faint ripple near your feet, a
plain dusk sky, long shadows. The only bright things are lights, and everything that matters is one.

## Movement

You are an orb 3.2 m across, hovering just above the sand, and you are always skiing: there is no friction, so
gravity pulls you down every slope and you keep whatever speed you gain. The hills are the engine. Steering
carves, turning your velocity without costing speed, and steering against your direction of travel brakes.
There is one movement key.

`Space` fires the booster: upward thrust, with a push in the direction you are steering. It is for climbing,
not for flying. It gives its full lift only within a few metres of the ground, where it carries your speed up
a slope and over the crest; the higher above the sand you are the weaker it gets, and by 14 m up it can no
longer hold you there. A whole tank from a standstill lifts you about 20 m. The tank lasts three seconds and
only refills while the booster is off.

**The burst** (`Shift`) throws away any speed you had the other way and then gives a shove of 32 m/s, all at once, in whatever direction your movement keys point
(straight ahead with none held), on the ground or in the air. It takes fifteen seconds to recover, and comes straight back
when you get a kill or respawn.

**In the air you strafe, as in Quake.** Holding `W` along your direction of travel does nothing up there. Hold
`A` or `D` and turn the mouse the same way, and your path bends round with the view, picking up a little speed
as it goes. Strafing without turning the view only nudges you.

While you stay on the surface your speed is conserved through dips and over crests, apart from a little air
drag. It is lost on landing: whatever part of your velocity points into the ground when you touch down is gone,
so coming down on a slope that falls away under you keeps everything and landing flat does not.

## Weapons

There are two, both balls of light, and both are always to hand: the blast on the left mouse button and the
repeater on the right. Each has its own cooldown, so they can be fired together. There is nothing to switch
and nothing to zoom.

| Weapon | Button | Speed | Damage | Refire | Full damage to | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Blast Orb | Left | 150 m/s | 66 direct; splash from 66 at the centre to 13 at its edge | 1.0 s | 140 m | Falls as it flies; 10 m splash, and knockback you can jump with |
| Pulse Repeater | Right | 200 m/s | 10, direct hits only | 0.1 s | 60 m | Falls away fast, no splash; a rapid stream for tracking up close |

Both carry half of your own velocity, so you do not outrun your shots but must allow for your own motion.

**The repeater overheats.** Held down, it fires for three seconds and then shuts off until it has cooled
right down, which takes four. It cools whenever you are not firing, so short bursts never get there. Its bar
at the bottom of the screen shows what it has left, and turns red while it is locked out.

**Both are lobbed.** A shot leaves along the crosshair and then falls away from it, so at range you have to
aim over the target. The blast orb falls at 18 m/s² (as you do): about eight metres low at 140 m. The repeater
falls more than twice as fast, at 40 m/s²: under two metres low at its 60 m range, but seven at 120 m and
twenty at 200 m, so it is a close-range weapon.

**Damage falls off with distance.** A shot does its full damage out to the range in the table, measured from
where it was fired. Beyond that it loses damage steadily with every metre, down to a floor at three times that
range (40% for the blast, 30% for the repeater), where it stays. Splash is scaled the same way.

## Health

Everyone, you and the bots alike, has 200 health.

- It comes back by itself, all the time, but only at one point a second. A blast jump costs about thirty
  health and you will be a while getting it back.
- Hurting another player raises your **maximum** health: by 5% of the damage you do, up to 100 over the usual
  200. Your health does not jump with it; it has to grow into the room at the usual trickle. The HUD shows the
  current maximum beside the health figure while it is raised.
- Being hurt takes that extra back, a quarter of a point for every point of damage taken, down to the usual 200
  and no further.

- Shooting another player down gives you 75 health back at once, never past your maximum.

Shooting the practice targets earns nothing: only the bots count as players.

**Being shot down costs five seconds.** A screen says what got you and counts down, and then you are back: at
a spawn point in a deathmatch, on lasting ground in a battle royale (if you had a life to spend).

**You are orange.** You, your shots, and in teams your team mates are always the same orange, and your team
mates are circles. Nobody else is ever orange (or anywhere near it), and nobody else is ever round.

**A player who is shot down goes out like a star**: a blinding flash, a swelling ball of their own colour,
streaks flung out in every direction and a ring racing across the sand. There is no missing it.

**Every other player has a colour and a shape of their own.** Each bot is a glowing polygon (a triangle, square,
diamond, pentagon, hexagon or octagon) in its own colour, dealt out afresh each match and spread round the
colour wheel so that no two are alike. Everyone's shots, wakes and blasts are in their colour too, yours
included, so you can tell at a glance whose fire it is. The practice targets in a deathmatch stay round.

**Their glow is their health.** Nothing has a health bar, and nobody fades. Each player's body is always solid
and bright; around it is a soft glow of their colour that reaches far out at full health and draws in close as
they are hurt. A maximum raised past the usual makes the glow reach further still.

## Drops from the sky

Every minute and a half to two minutes a few pickups fall from the sky, in either mode: one for every four
players still in it (at least one), so there are never enough to go round. A message at the top of the screen
says they are coming, and a pillar of light stands over each from the moment it appears until it is taken
(the only pillars inside the bowl; the ones round the rim are landmarks).
Whoever gets within five metres first has it. The bots go out of their way for them too.

- **Health** (green, marked `+100`): 100 more maximum health, and 100 health with it.
- **Double damage** (gold, marked `2x`): your shots do twice the damage to other people for 15 seconds. Anyone carrying it
  wears a gold ring around their body, and your own shows as a timer above the bars.

## Deathmatch: targets, and bots that shoot back

Everything to shoot at is an orb of light, coloured by how it moves, with a pool of its light on the sand
beneath it (which is how you judge its height): drifters circling low over the dunes, soarers arcing high
overhead, still sentries from close to very far, one big slow orb for sustained fire. They respawn shortly after
being destroyed.

The six polygons are the other players: bots the same size as you, which ski and boost by exactly the
rules you do, and fight:

- The nearest three come after you, circling in; the rest wander.
- A bot fires only with a clear line of sight inside 280 m, and only after having had you in view for a moment.
- It blasts the ground under you, the more readily the closer you are, and otherwise fires pulse orbs in
  bursts. It allows for the blast orb's fall.
- It aims at where you will be if you carry on as you are, and then misses by an amount that depends on its aim
  setting. Changing course is the defence.
- Its shots do 40% of normal damage to you by default.

The home page has a **Bots** switch: *Regular* is all of the above; on *Hard* they open fire in half the time,
fire about twice as much, and miss by about a third as much (in a two-minute test against a player standing
still they landed three times as many hits). Their repeaters overheat just as yours does.

Their shots are in their own colours. Being shot down puts you at
another spawn point, five seconds later. Nobody is fired on for the first moments after appearing. The **Tuning** tab has a switch
to turn the shooting off, and sliders for the bots' aim and damage.

## Battle royale

Pick **Solo Royale** on the home page. There are no drifters or sentries here: only you and nine bots
(the number is a tuning slider), all of whom start evenly spaced round the rim of the bowl, facing in.

- **The ground falls away from the outside in, and never stops.** After a few seconds the open desert beyond
  the rim goes, in a rush. From then on the edge creeps in at a steady 2.5 m/s, without a pause, until six
  minutes later there is no ground left at all.
- **The edge is a drop, not a wall.** Past it the sand has sunk three hundred metres. You can fly out over the
  hole for as long as your booster lasts, and if the ground goes from under you there is a moment in which to
  boost back. Anyone who gets fifty metres below where the sand used to be is gone.
- **Lives.** Everyone starts with one spare life. Being shot down or going over the edge spends one, and puts
  you back, five seconds later, just inside the edge and facing in (so that nobody can easily be behind you), with full health. With none left you are out, and watch
  the rest from above. Shooting someone down banks you another life; so does knocking them over the edge, if
  you hurt them in the eight seconds before they fell.
- **Fewer lives can be held as the match goes on.** The most spare lives anyone may bank is three while the
  first third of the bowl goes, two for the second, and one for the last. Lives held over the limit are lost
  when it drops.
- **It is every bot for itself.** Each goes after whoever is nearest, you or another bot, and their shots hurt
  each other at full strength (and you at the bots' damage setting). They keep off ground that is about to go.
- **Last one standing wins.** `Enter` starts the next match once yours is decided.

The break is drawn as a hot orange line along the lip, with a veil of lit dust rising from it so that it can be
seen from below and from across the arena. The HUD shows how many are left, your spare lives, and a running
list of who got whom; it warns you only when you are actually over the edge.

## Teams

Pick **Team Royale** on the home page: a battle royale between teams of three, on a bowl half as wide again as the
usual one (2.7 km from rim to rim, with the same size of dune, so there are simply more of them). There are
twelve teams (36 players) with the usual number of bots; the *Opponents* slider changes that, up to sixteen. You are with two
bots. The edge has further to come here and takes seven and a half minutes over it.

- **Your own health**, exactly as in the solo battle royale. There is no hurting your own side. Your two team
  mates' health shows top left, a slim bar under each name.
- **One stock of lives for the team**: three to start, five at most (then three, then one, as the ground
  goes). A kill by any of you adds one; a death of any of you spends one. With none left, whoever goes down
  next is out.
- **A team is out when the last of its three is.** If you are knocked out first, you watch, and your team can
  still win without you.
- **Knocking a team out** (landing the hit that puts its last member out) wins a bonus life, on top of the
  one for the kill.
- **Last team standing wins.**

Each other team shares a colour and a shape. No two teams have the same colour (with this many, shapes come
round again), so the kill feed calls teams by both ("the teal hexagons").

## Online

Playing over the network: up to six people in one match, with or without bots, in games the players make
and name themselves.

```
npm run online        # builds the game and the server, then serves both on port 8080
```

Everybody opens `http://<that machine>:8080`. The menu has an **Online** section with two parts:

- **Make a game**: give it a name (or leave it blank, and it is called after you), pick the kind of game
  (Deathmatch, Solo, Duos or Teams) and the bots (Regular, Hard or Off), and press **Create game**. You are
  in its lobby, and it is in everyone's list.
- **Join a game**: the server's list of games, which updates by itself every couple of seconds: each with its
  name, the kind of game, the bots, who is running it, how many are in it out of six, and whether it is still
  in its lobby or being played. **Join** puts you in it.

In a game's lobby a panel names the game and everyone in it, says where things stand, and has **Leave** on it;
the rest of the menu is locked until you leave.

- **Battle royales** (Solo, Duos, Teams) wait in the lobby until whoever is running the game presses
  **Start match**: there is no countdown, so nobody has to arrive in the same few seconds. With bots that can be
  as soon as the game is made; with bots off it takes two. If whoever is running it leaves, the game is
  whoever has been in it longest's to start. Anyone who joins while a match is being played is in the next
  one, which follows fifteen seconds after this one is decided (or sooner, if someone presses Enter).
- **Deathmatch** is under way from the moment it is made: anyone can join while it is going on, and anyone
  can leave.
- **Team Royale** (threes) and **Duos** (pairs) split people between as few teams as will hold them, turn and
  turn about in the order they arrived (four in Team Royale are two against two, each with a bot), and bots
  fill the rest. With bots off there are two sides at least, and nobody else in the match.
- **Names**: type one on the home page (it is kept in the browser) and it is what other people see: in the
  lobby, the list, the kill feed, the scoreboard, over a team mate, and over the head of anyone you look at
  within a couple of hundred metres.
- **Bots on**: people take the place of bots, and a bot takes over again from anyone who leaves.
  **Bots off**: nobody but the people, started within sight of each other.
- A game closes when the last person in it leaves. One server runs up to twenty games at once.

`PORT` changes the port. (While developing, `npm run dev` beside `npm run build:server && npm run serve`
works too: the dev server passes online play through.)

How it works, in short:

- **The server runs the match** (`server/`): the same simulation as the game, 120 ticks a second, in Node.
  Browsers send only what their player is pressing; the server sends everybody an account of the world
  30 times a second. Nobody's browser decides who was hit.
- **Your own player answers at once** (`src/net/client.ts`): the browser moves you and fires your weapons
  without waiting, then checks itself against each account from the server and replays whatever the
  server has not yet seen. Corrections are eased in rather than snapped.
- **Everybody else is drawn a tenth of a second in the past**, between two accounts, so they move smoothly.
- **Shots allow for your ping**: the server measures it, and starts your projectile as far along as it
  would be had the shot arrived at once (up to a tenth of a second).
- **Hits are judged against what you saw**: your browser says which moment of the match was on your
  screen, and the server tests your shots against where everybody was then, not where they have got to since.

The top-right readout shows your ping while online. Still to come: accounts, and private games. Tuning is fixed at the defaults online.

A battle royale ends on a screen of how it went for you: kills, damage, accuracy, deaths and top speed,
and shots, hits, damage and kills by weapon. Team Royale's ground falls away 1.6 times as fast as Solo
Royale's (its pit is half as big again).

In a match, Esc brings up a short menu: carry on, leave the match, or change the controls and settings.
Choosing a game is for when you are not in one. An online match is gone into as soon as it starts, with
no button to press (if the browser will not hand over the mouse without one, any click or key does it).

A deathmatch is players and nothing else, and the first to 20 kills wins it; the five in the lead are
listed at the top left as it goes. Solo Royale is played on less of the bowl than it was (the ground
ends 700 m out, not 900), and its edge closes in four minutes, not six, and fastest at the start.

## The HUD

Deliberately little. Bottom left is your health as a large figure (there is no health bar), and in a battle
royale your spare lives above it, a heart in a ring for each. Along the bottom, in the middle and half the
screen wide, is your health as an orange bar (red when low). The booster's tank is a thin blue bar down the left side. Above it, in the middle, are two square tiles: the burst (SHIFT) and the
repeater (RMB). A tile you can use is lit orange; one you cannot is dark. The burst's goes dark and counts the
seconds while a shadow sweeps off it. The repeater's shadow grows as it heats, and when it overheats the tile
goes dark with a red edge and counts the seconds until it is back. Top left is how many players (or teams) are left, and
in teams your team mates' names and health. Speed is not shown, and nothing is said about the edge: watch for
it. There is a crosshair, a hit marker, and damage numbers; nothing points at who hit you. The readout top right is frames per second, the milliseconds the game's own code
spends on a frame, and the longest gap between two frames in the last half second (a hitch shows there). Sounds
out in the world are capped: only so many at once, the near ones first, and none from too far off to matter.
In teams, an orange pin with their name sits over each team mate. Putting a whole team out says so in big letters:
SQUAD ELIMINATED, which team, and how many are left. The **Low-latency display** setting asks
the browser to put frames on screen without waiting behind the rest of the page (less delay where it works, at
the risk of tearing).
Nothing rolls, shakes or dips the
view: where the mouse points is all that moves it. No weapon is drawn and there is nothing to pick.

## How the code is organised

```
src/
  sim/        The game simulation. No DOM, no three.js, no wall-clock time.
    terrain.ts     Heightfield: smooth sampling, normals, ray casts, the noise the dunes are made from
    glide.ts       Movement: skiing, boosting, the arena's edge and roof
    world.ts       Weapons, projectiles, damage, health, lives, bot fire control; advances everything one tick
    zone.ts        Battle royale: how fast the ground falls away
    targets.ts     Target behaviours, including how the skier bots ski, hunt and keep off doomed ground
    aim.ts         Leading a moving target
    maps/          duneSea.ts: the shape of the dunes and what is in them, for either mode
  render/     three.js presentation: the ground mesh and its baked lighting, sky, shots, effects, and the
              controller that picks the resolution
  audio/      Synthesised sound effects and the wind / ski / booster layers
  input/      Keyboard and mouse -> per-tick commands
  ui/         HUD, menu, settings
  game.ts     Fixed-tick loop, interpolation, and turning sim events into sights and sounds
tests/        Tests: movement, terrain, weapons, bots, damage over distance, health, battle royale (including
              whole matches played out), randomised stress tests; ground culling; auto resolution
```

A few decisions that matter for where this is going:

- **The simulation is deterministic and input-driven.** It advances in fixed 120 Hz ticks from a `UserCmd`
  (movement keys, buttons, view angles) and reports what happened as events. Rendering interpolates between
  ticks, and mouse look is applied the moment the mouse moves rather than once per tick. This is the shape
  client-side prediction and an authoritative server need, so the same `sim/` code can run in both places. The
  dunes are generated from seeded noise, so every machine builds the identical ground from the code alone, and
  the bots draw their randomness from the world's own seeded generator.
- **Bots are players in all but input.** A skier bot is a body moved by the same `glideMove` the player uses,
  fed inputs by a few lines of AI, firing the same projectiles with an owner attached, with a player's health
  and, in a battle royale, a player's lives. Replacing one with a networked human is a matter of where its
  inputs come from.
- **The collapse is one formula in two places.** What is left of the ground is a radius. The heightfield lowers
  everything beyond it by a smooth step, so movement, shots and lines of sight all go by the ground as it now
  is; the ground's vertex shader applies the same step to the same heights, so what is drawn is what is stood
  on. Each battle royale works on its own view of the heights, so a match never disturbs the map.
- **Collision is exact and cheap rather than a physics engine.** The ground is a heightfield sampled
  bicubically, so the surface and its normals are smooth and the skiing code can treat contact analytically
  (which is what lets it conserve speed). A full simulation tick, bots and all, costs under twenty microseconds.
- **Frame rate comes before detail.** All of the ground, out to the horizon, is one mesh: square rings centred
  on the camera, each twice as coarse as the one inside it, whose vertices read their heights from a texture as
  they are drawn. It follows the camera in whole steps of its coarsest spacing, so vertices always land on the
  same height samples and nothing swims. Only the wedges of it that the view takes in are drawn, first as depth
  alone and then in colour, so each pixel of ground is shaded exactly once however many hills lie behind one
  another. Its lighting (low sun with soft shadows marched across the heightfield, sky light, beacon glow) is
  baked at load into one texture laid over the whole map, so the shader does a single plain texture lookup per
  pixel; haze is worked out per vertex, and only the dynamic lights actually in use are evaluated. Everything
  else is additive light batched into instanced draw calls: every glow in one, every comet tail in one, every
  pool of light under a target in one. A frame is about ten draw calls and
  typically around 160 thousand triangles, and the game's own script work per frame is about a quarter of a
  millisecond (measured headless; the GPU's share depends on the machine).

## Tuning

The menu has a **Tuning** tab with live sliders for the numbers that most affect feel: gravity, boost power,
how long a tank lasts and how long it takes to refill, carving, hover-walk speed and knockback; each weapon's
speed, fire rate, full-damage range and how fast its shots fall; how much of your velocity shots inherit; how fast health comes back and
how much damage dealt adds to your maximum; how fast the targets move; whether the bots shoot in a deathmatch,
how well, and how hard; and for a battle royale, how many opponents there are and how fast the ground goes.
Changes apply immediately (the number of opponents, from the next match) and are remembered by the browser;
*Copy values* gives the current set as text, which is the easy way to hand a set-up that feels right back for it
to become the default.

The defaults themselves live in `src/sim/constants.ts` (`TUNING_GLIDE`, and the health and lives rules),
`src/sim/weapons.ts` and `src/ui/settings.ts` (`DEFAULT_TUNING`). The shape of the dunes and where things start
are in `src/sim/maps/duneSea.ts`; the pace of the collapse is in `src/sim/zone.ts`; how the bots fight is at the
top of `src/sim/world.ts`.
