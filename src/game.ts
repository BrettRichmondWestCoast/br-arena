// Ties everything together: runs the simulation at a fixed tick rate, turns
// its events into sights and sounds, and renders an interpolated view of it
// every display frame.

import * as THREE from 'three';
import { Sfx } from './audio/sfx';
import { Input, type LockResult } from './input/input';
import { Effects } from './render/effects';
import { Gfx, quakeFovToVertical } from './render/gfx';
import { ProjectileViews } from './render/projectileViews';
import { Sky } from './render/sky';
import { TargetViews } from './render/targetViews';
import { createGlowTexture, createGunTexture, createScorchTexture, createWorldTextures } from './render/textures';
import { ViewModel } from './render/viewmodel';
import { buildWorldMesh, createWorldUniforms } from './render/worldMesh';
import {
  EYE_HEIGHT,
  EYE_HEIGHT_DUCKED,
  MUZZLE_FORWARD,
  TICK_DT,
  TUNING_AIR_CONTROL,
  TUNING_CLASSIC,
  U,
} from './sim/constants';
import { buildTrainingArena } from './sim/maps/trainingArena';
import { type GameEvent, W_ORB, W_ROCKET, emptyCmd } from './sim/types';
import { angleVectors, vec3 } from './sim/vec';
import { WEAPONS } from './sim/weapons';
import { World } from './sim/world';
import { Hud } from './ui/hud';
import { Menu } from './ui/menu';
import { loadSettings } from './ui/settings';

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

export class Game {
  readonly settings = loadSettings();
  readonly gfx: Gfx;
  readonly world: World;
  readonly input: Input;
  readonly sfx = new Sfx();
  readonly hud: Hud;
  readonly menu: Menu;

  private effects!: Effects;
  private projectiles!: ProjectileViews;
  private targets!: TargetViews;
  private viewmodel!: ViewModel;
  private sky!: Sky;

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

  constructor(canvas: HTMLCanvasElement, ui: HTMLElement) {
    this.gfx = new Gfx(canvas);
    this.fovV = quakeFovToVertical(this.settings.fov);
    this.world = new World(buildTrainingArena());
    this.input = new Input(canvas, this.settings);
    this.hud = new Hud(ui, this.settings);
    this.hud.setVisible(false);
    this.menu = new Menu(ui, this.settings, {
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
    });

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
    const textures = createWorldTextures(gfx.renderer.capabilities.getMaxAnisotropy());
    const uniforms = createWorldUniforms();
    const mesh = await buildWorldMesh(map, textures, uniforms, (f) => this.menu.setLoading(f));
    gfx.scene.add(mesh.group);

    this.sky = new Sky(map.sunDir);
    gfx.scene.add(this.sky.mesh);

    // Lights for the few objects that use standard materials (targets, rockets).
    gfx.scene.add(new THREE.HemisphereLight(0xdbe8ff, 0x7a6a58, 1.9));
    const sun = new THREE.DirectionalLight(0xfff1dc, 1.7);
    sun.position.set(map.sunDir.x, map.sunDir.y, map.sunDir.z);
    gfx.scene.add(sun);

    const glow = createGlowTexture();
    const scorch = createScorchTexture();
    this.effects = new Effects(gfx.scene, uniforms, glow, scorch);
    this.projectiles = new ProjectileViews(gfx.scene, this.effects, glow);
    this.targets = new TargetViews(gfx.scene, world, glow);

    this.viewmodel = new ViewModel(gfx.vmScene, glow, createGunTexture());

    // Compile every shader up front so the first explosion doesn't hitch.
    gfx.renderer.compile(gfx.scene, gfx.camera);
    gfx.renderer.compile(gfx.vmScene, gfx.vmCamera);

    this.drainEvents();
    this.input.setView(world.player.yaw, 0);
    this.state = 'menu';
    this.menu.setLoading(null);
    this.menu.show(false);
    console.info(`[arena] ${mesh.triangles} triangles, lighting baked in ${Math.round(mesh.bakeMs)} ms`);

    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  // --- state changes -----------------------------------------------------------------

  private applySettings(): void {
    const s = this.settings;
    const world = this.world;
    const t = s.tuning;
    world.applyTuning({
      ...(s.airControl ? TUNING_AIR_CONTROL : TUNING_CLASSIC),
      gravity: t.gravity * U,
      moveSpeed: t.runSpeed * U,
      jumpVelocity: t.jumpSpeed * U,
    });
    world.knockbackScale = t.knockback;
    world.targetSpeed = t.targetSpeed;
    const [rocket, orb, laser] = world.weapons;
    rocket.speed = t.rocketSpeed * U;
    rocket.refire = t.rocketRefire;
    rocket.splashRadius = t.rocketSplash * U;
    orb.speed = t.orbSpeed * U;
    orb.refire = t.orbRefire;
    laser.speed = t.laserSpeed * U;
    laser.refire = t.laserRefire;
    world.autoHop = s.autoHop;
    this.sfx.setVolume(s.volume);
    this.hud.applySettings();
    this.gfx.resize(s.renderScale);
    this.redraw();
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
      if (!this.freeLook) this.hud.toast('1  2  3 switch weapons  ·  right click zooms  ·  Esc for settings and tuning', 6);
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
    this.menu.show(true);
    document.body.classList.remove('free-look');
  }

  // --- simulation events -> presentation ------------------------------------------------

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
        this.landVel -= Math.min(e.speed, 18) * 0.03;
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
        this.viewmodel.fire(e.weapon);
        // Where the gun's muzzle appears, expressed in world space. The gun is
        // drawn with a narrower field of view than the world, so its sideways
        // offset is scaled to land on the same spot on screen.
        angleVectors(this.cmd.yaw, this.cmd.pitch, fwd, rightV, upV);
        const m = this.viewmodel.muzzleView;
        const ratio = Math.tan((this.fovV * DEG) / 2) / Math.tan((this.gfx.vmCamera.fov * DEG) / 2);
        const depth = -m.z;
        const ex = e.pos.x - e.dir.x * MUZZLE_FORWARD;
        const ey = e.pos.y - e.dir.y * MUZZLE_FORWARD;
        const ez = e.pos.z - e.dir.z * MUZZLE_FORWARD;
        muzzle.set(
          ex + rightV.x * m.x * ratio + upV.x * m.y * ratio + fwd.x * depth,
          ey + rightV.y * m.x * ratio + upV.y * m.y * ratio + fwd.y * depth,
          ez + rightV.z * m.x * ratio + upV.z * m.y * ratio + fwd.z * depth,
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
          effects.explosion(e.pos, e.normal, !e.direct, def.splashRadius);
          // Nearby blasts rattle the view a little.
          const cam = this.gfx.camera.position;
          const d = Math.hypot(e.pos.x - cam.x, e.pos.y - cam.y, e.pos.z - cam.z);
          const k = Math.max(0, 1 - d / 14);
          this.kickRoll += k * 0.03 * (Math.random() < 0.5 ? -1 : 1);
        } else if (e.weapon === W_ORB) {
          effects.orbImpact(e.pos, e.normal, !e.direct, def.splashRadius);
        } else {
          effects.laserImpact(e.pos, e.normal, !e.direct);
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

    if (this.state === 'playing' && p.onGround && speed > 2.5) {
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
    this.projectiles.update(alpha, fxDt);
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

  private updateView(dt: number, alpha: number): void {
    const { world, input, gfx } = this;
    const p = world.player;
    const prev = world.prevOrigin;

    // Crouching eases the eye down rather than snapping.
    const eyeTarget = p.ducked ? EYE_HEIGHT_DUCKED : EYE_HEIGHT;
    this.eyeHeight += (eyeTarget - this.eyeHeight) * (1 - Math.exp(-dt * 16));

    // Landing dip: a damped spring kicked by the land event.
    this.landVel += -this.landDip * 200 * dt;
    this.landVel *= Math.exp(-dt * 15);
    this.landDip += this.landVel * dt;
    if (this.landDip < -0.3) this.landDip = -0.3;

    this.kickRoll *= Math.exp(-dt * 9);

    // Stairs: the hull pops up a step in one tick; the eye glides up instead.
    const step = this.stepPrev + (this.stepCur - this.stepPrev) * alpha;

    const cam = gfx.camera;
    cam.position.set(
      prev.x + (p.origin.x - prev.x) * alpha,
      prev.y + (p.origin.y - prev.y) * alpha + this.eyeHeight - step + this.landDip,
      prev.z + (p.origin.z - prev.z) * alpha,
    );
    // View angles come straight from the mouse: no interpolation, no added
    // latency. Shake only ever rolls the view about its own axis, so the
    // centre of the screen is always exactly where shots will go.
    cam.rotation.set(input.pitch, input.yaw, this.kickRoll);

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
