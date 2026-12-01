// Keyboard and mouse input.
//
// Mouse look is applied the instant a mouse event arrives (not once per
// simulation tick) so the view never lags the hand; everything else is
// sampled into a UserCmd each tick.

import { type UserCmd, WEAPON_COUNT, W_ORB, W_ROCKET, type WeaponId } from '../sim/types';
import type { Settings } from '../ui/settings';

const DEG = Math.PI / 180;
const PITCH_LIMIT = 89 * DEG;
/** Degrees per mouse count at sensitivity 1. */
const M_YAW = 0.022;
/** How long a fire press is remembered if the weapon isn't ready yet. */
const ATTACK_BUFFER = 0.15;

/** Mouse movement is ignored for this long after the pointer lock engages. */
const LOCK_SETTLE_MS = 150;

export type LockResult = 'ok' | 'unsupported' | 'blocked' | 'failed';

export class Input {
  yaw = 0;
  pitch = 0;
  weapon: WeaponId = W_ROCKET;
  /** Multiplier applied to sensitivity (lowered while zoomed). */
  lookScale = 1;
  /** True while the game should respond to input. */
  active = false;
  /** True if we hold a real pointer lock (false in fallback free-mouse mode). */
  pointerLocked = false;

  onLockChange?: (locked: boolean) => void;
  onLockError?: () => void;
  /** Keys that aren't gameplay state. */
  onAction?: (action: 'pause' | 'respawn' | 'restart') => void;

  private readonly canvas: HTMLCanvasElement;
  private readonly settings: Settings;
  private readonly down = new Set<string>();
  /** Order keys were pressed in, for last-pressed-wins on opposing directions. */
  private pressSeq = 0;
  private readonly pressedAt = new Map<string, number>();
  private fireHeld = false;
  private zoomHeldFlag = false;
  private attackBuffer = 0;
  private lastWeapon: WeaponId = W_ORB;
  private lastWheelSwitch = -1e9;
  private ignoreMovesUntil = 0;
  private firstMoveAfterLock = false;
  /** This browser reports pointer-lock failure through the request's promise. */
  private lockUsesPromise = false;

  constructor(canvas: HTMLCanvasElement, settings: Settings) {
    this.canvas = canvas;
    this.settings = settings;

    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === canvas;
      // Browsers can deliver one bogus, very large movement as the lock
      // engages (the cursor being repositioned). Skip a beat so the view
      // doesn't lurch on start or resume.
      if (this.pointerLocked) {
        this.ignoreMovesUntil = performance.now() + LOCK_SETTLE_MS;
        this.firstMoveAfterLock = true;
      }
      this.onLockChange?.(this.pointerLocked);
    });
    document.addEventListener('pointerlockerror', () => {
      // Browsers that return a promise from requestPointerLock report failure
      // there (and fire this event as well, which must not count twice); on
      // those that don't, this event is the only signal.
      if (!this.lockUsesPromise) this.onLockError?.();
    });

    document.addEventListener('mousemove', (e) => this.onMouseMove(e));
    document.addEventListener('mousedown', (e) => this.onMouseButton(e, true));
    document.addEventListener('mouseup', (e) => this.onMouseButton(e, false));
    document.addEventListener('contextmenu', (e) => {
      if (this.active) e.preventDefault();
    });
    document.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return;
        e.preventDefault();
        // Holding Shift (boost) turns the wheel into a horizontal scroll.
        const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
        if (delta === 0) return;
        // One weapon per notch. Notches arrive as anything from a single
        // 100px event to a 4px one, and trackpads send long streams of tiny
        // deltas, so rate-limit rather than count pixels.
        const pixels = Math.abs(delta) * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);
        const gap = pixels < 15 ? 220 : 70;
        if (e.timeStamp - this.lastWheelSwitch < gap) return;
        this.lastWheelSwitch = e.timeStamp;
        this.cycleWeapon(delta > 0 ? 1 : -1);
      },
      { passive: false },
    );

    document.addEventListener('keydown', (e) => this.onKey(e, true));
    document.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.releaseAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.releaseAll();
    });
  }

  /**
   * Ask the browser to capture the mouse. Must be called from a user gesture.
   * Raw (unaccelerated) input is requested where the browser supports it.
   *
   *   'ok'          - granted, or pending: pointerlockchange will follow
   *   'unsupported' - this browser has no pointer lock
   *   'blocked'     - the page is not allowed to capture (sandboxed frame)
   *   'failed'      - refused for now; worth trying again
   */
  async requestLock(): Promise<LockResult> {
    const el = this.canvas as HTMLCanvasElement & {
      requestPointerLock(options?: { unadjustedMovement?: boolean }): Promise<void> | void;
    };
    if (typeof el.requestPointerLock !== 'function') return 'unsupported';
    try {
      const pending = el.requestPointerLock({ unadjustedMovement: true });
      if (pending && typeof pending.then === 'function') {
        this.lockUsesPromise = true;
        await pending;
      }
      return 'ok';
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      const message = err instanceof Error ? err.message.toLowerCase() : '';
      if (name === 'NotSupportedError') {
        // Raw input unsupported on this platform: fall back to the default mode.
        try {
          await el.requestPointerLock();
          return 'ok';
        } catch {
          return 'failed';
        }
      }
      if (message.includes('sandbox')) return 'blocked';
      return 'failed';
    }
  }

  releaseLock(): void {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  releaseAll(): void {
    this.down.clear();
    this.pressedAt.clear();
    this.fireHeld = false;
    this.zoomHeldFlag = false;
    this.attackBuffer = 0;
  }

  get zoomHeld(): boolean {
    return this.zoomHeldFlag || this.down.has('KeyZ');
  }

  /** Called when a shot actually fires, so a buffered press isn't used twice. */
  consumeAttack(): void {
    this.attackBuffer = 0;
  }

  setView(yaw: number, pitch: number): void {
    this.yaw = yaw;
    this.pitch = pitch;
  }

  selectWeapon(w: WeaponId): void {
    if (w === this.weapon) return;
    this.lastWeapon = this.weapon;
    this.weapon = w;
  }

  private cycleWeapon(dir: number): void {
    this.selectWeapon((((this.weapon + dir) % WEAPON_COUNT) + WEAPON_COUNT) % WEAPON_COUNT as WeaponId);
  }

  /** Sample the current input state into a command for one simulation tick. */
  buildCmd(cmd: UserCmd, dt: number): void {
    cmd.forward = this.axis('KeyW', 'ArrowUp', 'KeyS', 'ArrowDown');
    cmd.right = this.axis('KeyD', 'ArrowRight', 'KeyA', 'ArrowLeft');
    cmd.ski = this.down.has('Space');
    cmd.boost = this.down.has('ShiftLeft') || this.down.has('ShiftRight') || this.down.has('KeyE');
    cmd.attack = this.fireHeld || this.attackBuffer > 0;
    cmd.weapon = this.weapon;
    cmd.yaw = this.yaw;
    cmd.pitch = this.pitch;
    if (this.attackBuffer > 0) this.attackBuffer -= dt;
  }

  /** +1 / -1 / 0 for a pair of opposing directions; the most recent press wins. */
  private axis(posA: string, posB: string, negA: string, negB: string): number {
    const pos = Math.max(this.heldSeq(posA), this.heldSeq(posB));
    const neg = Math.max(this.heldSeq(negA), this.heldSeq(negB));
    if (pos === 0 && neg === 0) return 0;
    return pos > neg ? 1 : -1;
  }

  private heldSeq(code: string): number {
    return this.down.has(code) ? (this.pressedAt.get(code) ?? 0) : 0;
  }

  private onMouseMove(e: MouseEvent): void {
    if (!this.active || performance.now() < this.ignoreMovesUntil) return;
    const dx = e.movementX;
    const dy = e.movementY;
    // Some browsers occasionally report a single absurd delta; drop it.
    if (Math.abs(dx) > 3000 || Math.abs(dy) > 3000) return;
    if (this.firstMoveAfterLock) {
      // Belt and braces for the repositioning jump, should it arrive late:
      // nobody's first motion after clicking Play is a huge single step.
      this.firstMoveAfterLock = false;
      if (Math.abs(dx) + Math.abs(dy) > 300) return;
    }
    const s = this.settings.sensitivity * M_YAW * DEG * this.lookScale;
    this.yaw -= dx * s;
    this.pitch -= dy * s * (this.settings.invertY ? -1 : 1);
    if (this.pitch > PITCH_LIMIT) this.pitch = PITCH_LIMIT;
    else if (this.pitch < -PITCH_LIMIT) this.pitch = -PITCH_LIMIT;
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    else if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;
  }

  private onMouseButton(e: MouseEvent, isDown: boolean): void {
    if (!this.active) {
      if (!isDown) {
        this.fireHeld = false;
        this.zoomHeldFlag = false;
      }
      return;
    }
    if (e.button === 0) {
      this.fireHeld = isDown;
      if (isDown) this.attackBuffer = ATTACK_BUFFER;
    } else if (e.button === 2) {
      this.zoomHeldFlag = isDown;
    }
    e.preventDefault();
  }

  private onKey(e: KeyboardEvent, isDown: boolean): void {
    if (!isDown) {
      this.down.delete(e.code);
      return;
    }
    if (e.code === 'Escape') {
      // Browsers normally release a pointer lock on Escape themselves (and we
      // then hear about it through pointerlockchange), but ask anyway so the
      // key always works, including when there is no lock at all.
      if (this.active) this.onAction?.('pause');
      return;
    }
    if (!this.active) return;
    // Leave browser shortcuts alone.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code.startsWith('F') && e.code.length <= 3 && e.code !== 'F') return;
    e.preventDefault();
    if (e.repeat) return;

    this.down.add(e.code);
    this.pressedAt.set(e.code, ++this.pressSeq);

    switch (e.code) {
      case 'Digit1':
        this.selectWeapon(0);
        break;
      case 'Digit2':
        this.selectWeapon(1);
        break;
      case 'Digit3':
        this.selectWeapon(2);
        break;
      case 'KeyQ':
        this.selectWeapon(this.lastWeapon);
        break;
      case 'KeyK':
        this.onAction?.('respawn');
        break;
      case 'Enter':
      case 'NumpadEnter':
        this.onAction?.('restart');
        break;
      case 'KeyP':
        this.onAction?.('pause');
        break;
    }
  }
}
