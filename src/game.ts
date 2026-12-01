// Ties everything together: runs the simulation at a fixed tick rate, turns
// its events into sights and sounds, and renders an interpolated view of it
// every display frame.

import * as THREE from 'three';
import { Sfx } from './audio/sfx';
import { Input, type LockResult } from './input/input';
import { Dust } from './render/dust';
import { Effects } from './render/effects';
import { Gfx, quakeFovToVertical } from './render/gfx';
import { ProjectileViews } from './render/projectileViews';
import { Sky } from './render/sky';
import { TargetViews } from './render/targetViews';
import { buildBeacons, buildTerrainMesh, createTerrainUniforms } from './render/terrainMesh';
import { createGlowTexture, createWorldTextures } from './render/textures';
import { ViewModel } from './render/viewmodel';
import { buildWorldMesh, createWorldUniforms } from './render/worldMesh';
import {
  ENERGY_MAX,
  EYE_HEIGHT,
  EYE_HEIGHT_DUCKED,
  GLIDE_HOVER,
  MUZZLE_FORWARD,
  TICK_DT,
  TUNING_AIR_CONTROL,
  TUNING_CLASSIC,
  U,
} from './sim/constants';
import { buildDuneSea } from './sim/maps/duneSea';
import { buildTrainingArena } from './sim/maps/trainingArena';
import { type GameEvent, W_ORB, W_ROCKET, emptyCmd } from './sim/types';
import { angleVectors, vec3 } from './sim/vec';
import { WEAPONS } from './sim/weapons';
import { World } from './sim/world';
import { Hud } from './ui/hud';
import { Menu } from './ui/menu';
import { type ArenaId, loadSettings, saveSettings } from './ui/settings';

type State = 'loading' | 'menu' | 'playing';

const DEG = Math.PI / 180;
/** Fraction of the camera's step-up offset that remains after each tick. */
const STEP_SMOOTH_DECAY = Math.exp(-TICK_DT * 14);
const MAX_TICKS_PER_FRAME = 16;
/** How long after the pointer lock is released browsers refuse to grant it again. */
const RELOCK_COOLDOWN_MS = 1500;

const fwd = vec3();
const rightV = vec3();
const upV = vec3();
const muzzle = new THREE.Vector3();
const camFwd = new THREE.Vector3();

/** Which arena to load: a #dunes or #yard link wins, otherwise the last one chosen. */
function chooseArena(saved: ArenaId): ArenaId {
  const hash = location.hash.replace('#', '');
  return hash === 'dunes' || hash === 'yard' ? hash : saved;
}

/** Sand kicked up by skiing glows this colour; boosters burn this one. */
const SPRAY: readonly [number, number, number] = [1.0, 0.8, 0.55];
const EXHAUST: readonly [number, number, number] = [0.55, 0.88, 1.0];

export class Game {
  readonly settings = loadSettings();
  readonly arena: ArenaId;
  readonly gfx: Gfx;
  readonly world: World;
  readonly input: Input;
  readonly sfx = new Sfx();
  readonly hud: Hud;
  readonly menu: Menu;
  /** True on maps where you ski and boost rather than run and jump. */
  private readonly glide: boolean;

  private effects!: Effects;
  private projectiles!: ProjectileViews;
  private targets!: TargetViews;
  private viewmodel!: ViewModel;
  private sky!: Sky;
  private dust: Dust | null = null;
  private terrainCam: THREE.Vector3 | null = null;

  private state: State = 'loading';
  /** Until the first Play, the arena runs in the background behind the menu. */
  private attract = true;
  /** Mouse capture is unavailable (e.g. a sandboxed frame): play with a free cursor. */
  private freeLook = false;
  private lockFailures = 0;
  private lastUnlock = -1e9;
  private relockTimer = 0;

  /** When set, the frame loop idles and time only advances through step(). Used by automated checks. */
  manualStepping = false;

  private readonly cmd = emptyCmd();
  private acc = 0;
  private last = 0;
  private clock = 0;

  // Camera smoothing state.
  private stepPrev = 0;
  private stepCur = 0;
  private eyeHeight = EYE_HEIGHT;
  private landDip = 0;
  private landVel = 0;
  private kickRoll = 0;
  private fovV: number;
  /** 0 at normal field of view, 1 fully zoomed. */
  private zoomAmount = 0;
  private nextSpawn = 1;
  private footDist = 0;
  private padTimer = 0;
  private idleTime = 0;
  private reportedEventError = false;
  /** View yaw of the spawn point last used, restored when attract mode ends. */
  private spawnYaw = 0;
  /** Carving banks the view slightly; this is the smoothed roll and the heading it is measured from. */
  private bank = 0;
  private lastHeading = 0;
  private sprayDebt = 0;
  private warnedBounds = false;

  constructor(canvas: HTMLCanvasElement, ui: HTMLElement) {
    this.gfx = new Gfx(canvas);
    this.fovV = quakeFovToVertical(this.settings.fov);
    this.arena = chooseArena(this.settings.arena);
    this.world = new World(this.arena === 'dunes' ? buildDuneSea() : buildTrainingArena());
    this.glide = this.world.map.movement === 'glide';
    this.input = new Input(canvas, this.settings);
    this.hud = new Hud(ui, this.settings, this.glide);
    this.hud.setVisible(false);
    this.menu = new Menu(
      ui,
      this.settings,
      {
        onPlay: () => void this.play(),
        onChange: () => this.applySettings(),
        onResetStats: () => {
          this.world.resetStats();
          this.menu.setNote('Stats reset.');
        },
        onRespawn: () => {
          this.world.respawnPlayer(this.nextSpawn++);
          this.drainEvents();
          this.menu.setNote('Moved to a spawn point.');
        },
        onArena: (id) => this.switchArena(id),
      },
      this.arena,
    );

    this.input.onLockChange = (locked) => {
      if (locked) {
        // Capture works (again): leave the free-cursor fallback behind.
        this.lockFailures = 0;
        this.freeLook = false;
        this.enterPlaying();
      } else {
        this.lastUnlock = performance.now();
        if (this.state === 'playing' && !this.freeLook) this.pause();
      }
    };
    this.input.onLockError = () => this.lockFailed('failed');
    this.input.onAction = (action) => {
      if (action === 'pause') {
        // With a lock held, releasing it pauses us via pointerlockchange.
        // Without one there is nothing to release, so pause directly.
        if (this.freeLook || !this.input.pointerLocked) this.pause();
        else this.input.releaseLock();
      } else if (action === 'respawn' && this.state === 'playing') {
        // Step through the spawn points in turn, so the key always takes you somewhere new.
        this.world.respawnPlayer(this.nextSpawn++);
      }
    };
    window.addEventListener('blur', () => {
      if (this.state === 'playing' && this.freeLook) this.pause();
    });
    window.addEventListener('resize', () => {
      if (this.gfx.resize(this.settings.renderScale)) this.redraw();
    });
  }

  /** Build the level and everything that draws it, then start the frame loop. */
  async init(): Promise<void> {
    const { gfx, world } = this;
    gfx.resize(this.settings.renderScale);
    this.applySettings();

    const map = world.map;
    const glow = createGlowTexture();
    const progress = (f: number): void => this.menu.setLoading(f);
    let summary: string;
    if (map.terrain) {
      // Open terrain: a long view, so push the far plane right out.
      gfx.camera.near = 0.1;
      gfx.camera.far = 6000;
      gfx.camera.updateProjectionMatrix();
      const uniforms = createTerrainUniforms(map);
      this.terrainCam = uniforms.camPos.value;
      const mesh = await buildTerrainMesh(map, uniforms, progress);
      gfx.scene.add(mesh.group, buildBeacons(map));
      this.dust = new Dust();
      gfx.scene.add(this.dust.lines);
      this.effects = new Effects(gfx.scene, uniforms, uniforms, glow);
      this.targets = new TargetViews(gfx.scene, world, glow, this.effects.additive, 1 / uniforms.fogDensity.value);
      summary = `${mesh.chunks} terrain chunks, ${mesh.triangles} triangles at full detail, built in ${Math.round(mesh.bakeMs)} ms`;
    } else {
      const textures = createWorldTextures(gfx.renderer.capabilities.getMaxAnisotropy());
      const uniforms = createWorldUniforms();
      const mesh = await buildWorldMesh(map, textures, uniforms, progress);
      gfx.scene.add(mesh.group);
      this.effects = new Effects(gfx.scene, uniforms, null, glow);
      this.targets = new TargetViews(gfx.scene, world, glow, this.effects.additive);
      summary = `${mesh.triangles} triangles, lighting baked in ${Math.round(mesh.bakeMs)} ms`;
    }

    this.sky = new Sky(map.sunDir, map.sky);
    gfx.scene.add(this.sky.mesh);
    this.projectiles = new ProjectileViews(gfx.scene, this.effects);
    this.viewmodel = new ViewModel(gfx.vmScene, glow);

    // Compile every shader up front so the first burst of effects doesn't hitch.
    gfx.renderer.compile(gfx.scene, gfx.camera);
    gfx.renderer.compile(gfx.vmScene, gfx.vmCamera);

    this.drainEvents();
    this.input.setView(world.player.yaw, 0);
    this.state = 'menu';
    this.menu.setLoading(null);
    this.menu.show(false);
    console.info(`[arena] ${map.name}: ${summary}`);

    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  // --- state changes -----------------------------------------------------------------

  private applySettings(): void {
    const s = this.settings;
    const world = this.world;
    const [blast, pulse, lance] = world.weapons;
    if (this.glide) {
      const t = s.duneTuning;
      const g = world.glide;
      g.gravity = t.gravity;
      g.boostUp = t.boostPower;
      g.boostDrain = ENERGY_MAX / t.boostTime;
      g.energyRegen = ENERGY_MAX / t.refillTime;
      g.runSpeed = t.runSpeed;
      g.skiPushSpeed = t.runSpeed;
      g.skiTurn = t.carve;
      world.knockbackScale = t.knockback;
      world.targetSpeed = t.targetSpeed;
      blast.speed = t.blastSpeed;
      blast.refire = t.blastRefire;
      blast.splashRadius = t.blastSplash;
      blast.inherit = t.inherit;
      pulse.speed = t.pulseSpeed;
      pulse.refire = t.pulseRefire;
      pulse.inherit = t.inherit;
      lance.speed = t.lanceSpeed;
      lance.refire = t.lanceRefire;
    } else {
      const t = s.tuning;
      world.applyTuning({
        ...(s.airControl ? TUNING_AIR_CONTROL : TUNING_CLASSIC),
        gravity: t.gravity * U,
        moveSpeed: t.runSpeed * U,
        jumpVelocity: t.jumpSpeed * U,
      });
      world.knockbackScale = t.knockback;
      world.targetSpeed = t.targetSpeed;
      blast.speed = t.rocketSpeed * U;
      blast.refire = t.rocketRefire;
      blast.splashRadius = t.rocketSplash * U;
      pulse.speed = t.orbSpeed * U;
      pulse.refire = t.orbRefire;
      lance.speed = t.laserSpeed * U;
      lance.refire = t.laserRefire;
    }
    world.autoHop = s.autoHop;
    this.sfx.setVolume(s.volume);
    this.hud.applySettings();
    this.gfx.resize(s.renderScale);
    this.redraw();
  }

  /** Load a different arena. The world is rebuilt from scratch, so this reloads the page. */
  private switchArena(id: ArenaId): void {
    this.settings.arena = id;
    saveSettings(this.settings);
    this.menu.setNote('Loading arena…');
    // Carry the choice in the address as well, in case storage is unavailable.
    try {
      location.hash = id;
      location.reload();
    } catch {
      // Fall through to the note below.
    }
    window.setTimeout(() => this.menu.setNote('Reload the page to switch arena.'), 2500);
  }

  /**
   * Draw a frame right now without advancing time. Resizing clears the
   * canvas, and while paused the frame loop only redraws occasionally, so
   * anything that changes what should be on screen calls this.
   */
  private redraw(): void {
    if (this.state !== 'loading' && !this.manualStepping) this.step(0);
  }

  private async play(): Promise<void> {
    this.sfx.unlock();
    this.menu.setNote('');
    // Always ask for the mouse, even after falling back to a free cursor
    // earlier: whatever blocked capture then may have been temporary.
    const result = await this.input.requestLock();
    if (result !== 'ok') this.lockFailed(result);
    // On success, pointerlockchange takes it from here.
  }

  private lockFailed(result: LockResult): void {
    if (this.state !== 'menu') return;
    if (this.freeLook) {
      // Capture is still unavailable: carry on without it, as before.
      this.enterPlaying();
    } else if (result === 'unsupported' || result === 'blocked') {
      this.startFreeLook();
    } else if (performance.now() - this.lastUnlock < RELOCK_COOLDOWN_MS) {
      // Browsers refuse to re-capture the mouse for a moment after Esc. The
      // click that got us here stays valid for a few seconds, so just wait
      // out the cooldown and ask again.
      if (this.relockTimer === 0) {
        const wait = RELOCK_COOLDOWN_MS - (performance.now() - this.lastUnlock) + 60;
        this.menu.setNote('Resuming…');
        this.relockTimer = window.setTimeout(() => {
          this.relockTimer = 0;
          if (this.state === 'menu') void this.play();
        }, wait);
      }
    } else if (++this.lockFailures >= 2) {
      this.startFreeLook();
    } else {
      this.menu.setNote('Could not capture the mouse. Click Play again.');
    }
  }

  private startFreeLook(): void {
    this.freeLook = true;
    this.enterPlaying();
    this.hud.toast('Mouse capture unavailable here — look with the mouse, Esc or P for the menu', 6);
  }

  /** Start playing without mouse capture (automated tests, restricted frames). */
  startWithoutCapture(): void {
    this.freeLook = true;
    this.enterPlaying();
  }

  private enterPlaying(): void {
    if (this.state === 'loading') return;
    if (this.attract) {
      // First start: begin from a clean slate rather than wherever attract mode left things.
      this.attract = false;
      this.world.resetStats();
      // The view drifted round while the menu was up: face the way the spawn point does.
      this.input.setView(this.spawnYaw, 0);
      if (!this.freeLook) {
        this.hud.toast(
          this.glide
            ? 'Hold Space to ski downhill  ·  hold Shift to boost up the next rise  ·  1  2  3 weapons'
            : '1  2  3 switch weapons  ·  right click zooms  ·  Esc for settings and tuning',
          7,
        );
      }
    }
    this.state = 'playing';
    this.input.active = true;
    this.input.releaseAll();
    this.menu.setNote('');
    this.menu.hide();
    this.hud.setVisible(true);
    this.sfx.resume();
    document.body.classList.toggle('free-look', this.freeLook);
    this.last = performance.now();
  }

  private pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'menu';
    this.input.active = false;
    this.input.releaseAll();
    this.sfx.setAmbience(0, false, false);
    this.menu.show(true);
    document.body.classList.remove('free-look');
  }

  // --- simulation events -> presentation ------------------------------------------------

  /** World position at which the weapon mote appears for an eye at (x, y, z) with the given view. Result in `muzzle`. */
  private muzzleFrom(x: number, y: number, z: number, yaw: number, pitch: number): void {
    angleVectors(yaw, pitch, fwd, rightV, upV);
    const m = this.viewmodel.muzzleView;
    const ratio = Math.tan((this.fovV * DEG) / 2) / Math.tan((this.gfx.vmCamera.fov * DEG) / 2);
    const depth = -m.z;
    muzzle.set(
      x + rightV.x * m.x * ratio + upV.x * m.y * ratio + fwd.x * depth,
      y + rightV.y * m.x * ratio + upV.y * m.y * ratio + fwd.y * depth,
      z + rightV.z * m.x * ratio + upV.z * m.y * ratio + fwd.z * depth,
    );
  }

  private drainEvents(): void {
    const events = this.world.events;
    for (let i = 0; i < events.length; i++) {
      // Effects and sound lean on browser APIs that vary; a failure in one
      // must never leave events queued or stall the simulation.
      try {
        this.handle(events[i]);
      } catch (err) {
        if (!this.reportedEventError) {
          this.reportedEventError = true;
          console.error('[arena] failed to present event', events[i].type, err);
        }
      }
    }
    events.length = 0;
  }

  private handle(e: GameEvent): void {
    const { world, sfx, effects, hud } = this;
    switch (e.type) {
      case 'jump':
        sfx.jump();
        break;
      case 'land':
        sfx.land(e.speed);
        this.landVel -= Math.min(e.speed, this.glide ? 26 : 18) * 0.03;
        this.viewmodel.land(e.speed);
        break;
      case 'step':
        this.stepCur += e.height;
        break;
      case 'jumppad': {
        const pad = world.map.jumpPads[e.padId];
        sfx.jumpPad();
        effects.padLaunch({ x: (pad.min.x + pad.max.x) / 2, y: pad.min.y, z: (pad.min.z + pad.max.z) / 2 });
        break;
      }
      case 'weaponSwitch':
        sfx.weaponSwitch();
        break;
      case 'fire': {
        this.input.consumeAttack();
        sfx.fire(e.weapon);
        this.viewmodel.fire();
        // Where the weapon mote appears, expressed in world space. It is drawn
        // with a narrower field of view than the world, so its sideways offset
        // is scaled to land on the same spot on screen.
        this.muzzleFrom(
          e.pos.x - e.dir.x * MUZZLE_FORWARD,
          e.pos.y - e.dir.y * MUZZLE_FORWARD,
          e.pos.z - e.dir.z * MUZZLE_FORWARD,
          this.cmd.yaw,
          this.cmd.pitch,
        );
        this.projectiles.spawn(world, e.projId, e.weapon, muzzle);
        const c = WEAPONS[e.weapon].color;
        effects.addLight(
          muzzle.x,
          muzzle.y,
          muzzle.z,
          (((c >> 16) & 255) / 255) * 0.8,
          (((c >> 8) & 255) / 255) * 0.8,
          ((c & 255) / 255) * 0.8,
          e.weapon === W_ORB ? 3 : 4.5,
          e.weapon === W_ORB ? 0.06 : 0.1,
        );
        break;
      }
      case 'impact': {
        this.projectiles.end(e.projId, e.pos);
        const def = world.weapons[e.weapon];
        if (e.weapon === W_ROCKET) {
          effects.blast(e.pos, e.normal, !e.direct, def.splashRadius);
          // Nearby blasts rattle the view a little.
          const cam = this.gfx.camera.position;
          const d = Math.hypot(e.pos.x - cam.x, e.pos.y - cam.y, e.pos.z - cam.z);
          const k = Math.max(0, 1 - d / (def.splashRadius * 3.5));
          this.kickRoll += k * 0.03 * (Math.random() < 0.5 ? -1 : 1);
        } else if (e.weapon === W_ORB) {
          effects.pulseImpact(e.pos, e.normal, !e.direct, def.splashRadius);
        } else {
          effects.lanceImpact(e.pos, e.normal, !e.direct);
        }
        sfx.impact(e.weapon, e.pos);
        break;
      }
      case 'projectileExpired':
        this.projectiles.end(e.projId, null);
        break;
      case 'hit': {
        const t = world.targets[e.targetId];
        hud.hit(e.killed);
        hud.damage(e.targetId, t.pos, e.damage, e.weapon, e.killed);
        sfx.hit(e.damage);
        this.targets.onHit(e.targetId);
        if (e.killed) {
          sfx.kill();
          sfx.targetPop(t.pos);
          effects.targetBurst(t.pos, this.targets.colorOf(e.targetId), t.radius);
        }
        break;
      }
      case 'targetSpawn': {
        const t = world.targets[e.targetId];
        effects.targetSpawn(t.pos, this.targets.colorOf(e.targetId), t.radius);
        break;
      }
      case 'selfDamage':
        hud.selfDamage(e.damage);
        sfx.pain();
        this.kickRoll += Math.min(0.05, e.damage * 0.0012) * (Math.random() < 0.5 ? -1 : 1);
        break;
      case 'respawn':
        this.input.setView(e.yaw, 0);
        this.spawnYaw = e.yaw;
        this.bank = 0;
        this.stepPrev = 0;
        this.stepCur = 0;
        this.landDip = 0;
        this.landVel = 0;
        this.eyeHeight = EYE_HEIGHT;
        if (this.state === 'playing') sfx.respawn();
        break;
    }
  }

  // --- frame loop -------------------------------------------------------------------------

  private readonly frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (!(dt > 0)) dt = 0;
    if (dt > 0.1) dt = 0.1; // tab was in the background, or a long hitch
    if (this.manualStepping) return;
    if (this.state === 'menu' && !this.attract) {
      // Paused: nothing is moving, so redraw only a few times a second
      // (enough to follow setting changes and resizes) and spare the GPU.
      this.idleTime += dt;
      if (this.idleTime < 0.12) return;
      this.idleTime = 0;
    }
    this.step(dt);
  };

  /** Advance by `dt` seconds of real time and draw. */
  step(dt: number): void {
    const { world, input } = this;
    const running = this.state === 'playing' || (this.state === 'menu' && this.attract);

    if (running) {
      this.acc += dt;
      let ticks = 0;
      while (this.acc >= TICK_DT && ticks < MAX_TICKS_PER_FRAME) {
        if (this.state === 'playing') {
          input.buildCmd(this.cmd, TICK_DT);
        } else {
          // Behind the start menu: stand still and look slowly around.
          input.yaw += TICK_DT * 0.045;
          this.cmd.forward = 0;
          this.cmd.right = 0;
          this.cmd.jump = false;
          this.cmd.duck = false;
          this.cmd.attack = false;
          this.cmd.yaw = input.yaw;
          this.cmd.pitch = input.pitch;
        }
        this.stepPrev = this.stepCur;
        this.stepCur *= STEP_SMOOTH_DECAY;
        world.step(this.cmd);
        this.drainEvents();
        this.acc -= TICK_DT;
        ticks++;
      }
      if (ticks === MAX_TICKS_PER_FRAME) this.acc = 0; // can't keep up: drop the backlog
    }

    const fxDt = running ? dt : 0;
    const alpha = Math.min(1, this.acc / TICK_DT);
    this.clock += fxDt;
    this.updateView(fxDt, alpha);

    const p = world.player;
    const speed = Math.hypot(p.velocity.x, p.velocity.z);
    const cam = this.gfx.camera;

    if (this.glide) {
      this.presentGlide(fxDt, running);
    } else if (this.state === 'playing' && p.onGround && speed > 2.5) {
      this.footDist += speed * fxDt;
      if (this.footDist > 2.5) {
        this.footDist = 0;
        this.sfx.footstep();
      }
    } else if (!p.onGround) {
      this.footDist = 1.5;
    }

    this.padTimer -= fxDt;
    if (this.padTimer <= 0 && running) {
      this.padTimer = 0.07;
      for (const pad of world.map.jumpPads) {
        this.effects.padIdle((pad.min.x + pad.max.x) / 2, pad.min.y + 0.02, (pad.min.z + pad.max.z) / 2);
      }
    }

    this.sky.update(this.clock);
    this.targets.update(world, alpha, fxDt, cam);
    this.muzzleFrom(cam.position.x, cam.position.y, cam.position.z, input.yaw, input.pitch);
    this.projectiles.update(alpha, fxDt, muzzle);
    this.viewmodel.update(
      fxDt,
      p,
      speed,
      input.yaw,
      input.pitch,
      this.settings.viewBob,
      this.zoomAmount,
      world.weapons[p.weapon].refire,
    );
    this.effects.update(fxDt, cam.position);
    if (this.state === 'playing') this.hud.update(dt, world, cam, this.gfx.width, this.gfx.height);

    cam.getWorldDirection(camFwd);
    this.sfx.setListener(cam.position, camFwd);
    this.gfx.render();
  }

  /** Sights and sounds of skiing and boosting: spray, exhaust, light pools, wind. */
  private presentGlide(dt: number, running: boolean): void {
    const { world, effects } = this;
    const p = world.player;
    const terrain = world.map.terrain!;
    const cam = this.gfx.camera;
    const playing = this.state === 'playing';
    const speed = Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z);

    // You are an orb of light too: it pools on the sand under you and fades as you climb.
    const ground = terrain.height(cam.position.x, cam.position.z);
    const altitude = Math.max(0, cam.position.y - GLIDE_HOVER - ground);
    const pool = Math.max(0, 1 - altitude / 16);
    if (pool > 0) {
      effects.frameLight(cam.position.x, ground + 1.6, cam.position.z, 0.2 * pool, 0.18 * pool, 0.15 * pool, 6 + altitude * 0.6);
    }

    if (running && dt > 0) {
      // Spray thrown up by skis, in proportion to distance covered.
      if (p.skiing && speed > 6) {
        this.sprayDebt += speed * dt * 0.55;
        while (this.sprayDebt >= 1) {
          this.sprayDebt -= 1;
          effects.skiSpray(cam.position.x, ground, cam.position.z, p.velocity.x, p.velocity.y, p.velocity.z, SPRAY[0], SPRAY[1], SPRAY[2]);
        }
      }
      if (p.boosting) {
        effects.boostExhaust(cam.position.x, cam.position.y - 0.9, cam.position.z, p.velocity.x, p.velocity.y, p.velocity.z, EXHAUST[0], EXHAUST[1], EXHAUST[2]);
      }
      // The bots leave the same traces, which is how you read what they are doing from afar.
      for (let i = 0; i < world.targets.length; i++) {
        const t = world.targets[i];
        const b = t.body;
        if (!b || !t.alive) continue;
        const d = Math.hypot(t.pos.x - cam.position.x, t.pos.z - cam.position.z);
        if (d > 450) continue;
        const c = this.targets.colorOf(t.id);
        const v = b.velocity;
        if (b.skiing && Math.random() < dt * 40) effects.skiSpray(b.origin.x, b.origin.y, b.origin.z, v.x, v.y, v.z, c.r, c.g, c.b);
        if (b.boosting && Math.random() < dt * 50) effects.boostExhaust(t.pos.x, t.pos.y - 0.6, t.pos.z, v.x, v.y, v.z, c.r, c.g, c.b);
      }
    }

    this.dust?.update(dt, cam.position, p.velocity);
    this.sfx.setAmbience(playing ? speed : 0, playing && p.skiing, playing && p.boosting);

    if (playing && p.outOfBounds && !this.warnedBounds) this.hud.toast('Edge of the arena — turning you back', 2.5);
    this.warnedBounds = p.outOfBounds;
  }

  private updateView(dt: number, alpha: number): void {
    const { world, input, gfx } = this;
    const p = world.player;
    const prev = world.prevOrigin;

    // Landing dip: a damped spring kicked by the land event.
    this.landVel += -this.landDip * 200 * dt;
    this.landVel *= Math.exp(-dt * 15);
    this.landDip += this.landVel * dt;
    if (this.landDip < -0.45) this.landDip = -0.45;

    this.kickRoll *= Math.exp(-dt * 9);

    const cam = gfx.camera;
    let roll = this.kickRoll;
    if (this.glide) {
      // The eye is the orb, floating a fixed height over the contact point.
      // Carving leans the view into the turn a little.
      const hs = Math.hypot(p.velocity.x, p.velocity.z);
      if (dt > 0) {
        let target = 0;
        if (hs > 4) {
          const heading = Math.atan2(-p.velocity.x, -p.velocity.z);
          let d = heading - this.lastHeading;
          if (d > Math.PI) d -= Math.PI * 2;
          else if (d < -Math.PI) d += Math.PI * 2;
          this.lastHeading = heading;
          // Sideways acceleration, turned into a few degrees of lean.
          target = THREE.MathUtils.clamp(((d / dt) * hs) / 260, -0.06, 0.06);
        }
        this.bank += (target - this.bank) * (1 - Math.exp(-dt * 5));
      }
      roll += this.bank;
      cam.position.set(
        prev.x + (p.origin.x - prev.x) * alpha,
        prev.y + (p.origin.y - prev.y) * alpha + GLIDE_HOVER + this.landDip,
        prev.z + (p.origin.z - prev.z) * alpha,
      );
      this.terrainCam?.copy(cam.position);
    } else {
      // Crouching eases the eye down rather than snapping.
      const eyeTarget = p.ducked ? EYE_HEIGHT_DUCKED : EYE_HEIGHT;
      this.eyeHeight += (eyeTarget - this.eyeHeight) * (1 - Math.exp(-dt * 16));
      // Stairs: the hull pops up a step in one tick; the eye glides up instead.
      const step = this.stepPrev + (this.stepCur - this.stepPrev) * alpha;
      cam.position.set(
        prev.x + (p.origin.x - prev.x) * alpha,
        prev.y + (p.origin.y - prev.y) * alpha + this.eyeHeight - step + this.landDip,
        prev.z + (p.origin.z - prev.z) * alpha,
      );
    }
    // View angles come straight from the mouse: no interpolation, no added
    // latency. Shake and lean only ever roll the view about its own axis, so
    // the centre of the screen is always exactly where shots will go.
    cam.rotation.set(input.pitch, input.yaw, roll);

    // Zoom.
    const baseV = quakeFovToVertical(this.settings.fov);
    const zooming = this.state === 'playing' && input.zoomHeld;
    const targetV = zooming ? Math.min(baseV, quakeFovToVertical(this.settings.zoomFov)) : baseV;
    // Ease in and out of zoom while time is running; when paused (dt = 0)
    // follow the setting directly so the menu's FOV slider previews live.
    if (dt > 0) this.fovV += (targetV - this.fovV) * (1 - Math.exp(-dt * 24));
    else this.fovV = targetV;
    if (Math.abs(this.fovV - targetV) < 0.01) this.fovV = targetV;
    gfx.setVerticalFov(this.fovV);
    const zoomV = quakeFovToVertical(this.settings.zoomFov);
    this.zoomAmount = zoomV < baseV ? Math.min(1, Math.max(0, (baseV - this.fovV) / (baseV - zoomV))) : 0;
    // Keep the mouse feeling the same on screen while zoomed.
    input.lookScale = Math.tan((this.fovV * DEG) / 2) / Math.tan((baseV * DEG) / 2);

    cam.updateMatrixWorld();
  }
}
