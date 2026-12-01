// Picks the resolution to render at so that the frame rate stays as high as
// the machine and the display allow.
//
// A browser never shows more frames than the display refreshes, so "as high
// as possible" means: reach the display's rate (or TARGET, if that is lower),
// and then spend whatever is left over on resolution. Nothing here can see
// the display's rate or the GPU's load directly. All it gets is the measured
// frame rate, so it finds out by trying: step the resolution down and see
// whether the frame rate rises; step it up and see whether it holds.

/** Resolutions it may choose, as fractions of full. */
const LADDER = [1, 0.9, 0.8, 0.7, 0.6, 0.5];
/** A frame rate above this is plenty: nothing is given up to go beyond it. */
const TARGET = 200;
/** Measurements are compared with this much slack, as frame rates wobble. */
const HOLD = 0.94;
const GAIN = 1.05;
/** Windows to wait between attempts to go back up, doubling each time one fails. */
const UP_WAIT = 8;
const DOWN_WAIT = 12;
const MAX_WAIT = 240;
/** After this many fruitless tries at going lower, the ceiling is taken to be the display's. */
const DOWN_TRIES = 3;

export class AutoScale {
  /** Current choice, as a fraction of full resolution. */
  scale = 1;
  private rung = 0;
  /** Windows still to ignore after a change, while the new size settles in. */
  private settle = 0;
  /** The best frame rate seen lately: the ceiling, as far as anyone can tell. */
  private cap = 0;
  private trial: { kind: 'down' | 'up'; from: number; fps: number } | null = null;
  private upWait = UP_WAIT;
  private nextUp = UP_WAIT;
  private downWait = DOWN_WAIT;
  private nextDown = 0;
  private downFailures = 0;

  /**
   * Take the average frame rate over the last measurement window (half a
   * second or so). Returns true if `scale` changed.
   */
  update(fps: number): boolean {
    if (!(fps > 0)) return false;
    if (this.settle > 0) {
      this.settle--;
      return false;
    }
    this.cap = Math.max(this.cap * 0.995, fps);
    const goal = Math.min(TARGET, this.cap);
    const holding = fps >= goal * HOLD;
    if (this.nextUp > 0) this.nextUp--;
    if (this.nextDown > 0) this.nextDown--;

    const trial = this.trial;
    if (trial) {
      this.trial = null;
      if (trial.kind === 'down') {
        if (fps > trial.fps * GAIN) {
          // Lower resolution bought frames: keep it, and keep going if still short.
          this.downFailures = 0;
          this.downWait = DOWN_WAIT;
          return false;
        }
        // It bought nothing, so resolution is not what limits the frame rate.
        this.downFailures++;
        this.downWait = Math.min(this.downWait * 2, MAX_WAIT);
        this.nextDown = this.downWait;
        return this.go(trial.from);
      }
      if (fps >= trial.fps * HOLD && holding) {
        this.upWait = UP_WAIT;
        this.nextUp = UP_WAIT;
        return false;
      }
      // Going back up cost frames: undo it, and wait longer before trying again.
      this.upWait = Math.min(this.upWait * 2, MAX_WAIT);
      this.nextUp = this.upWait;
      return this.go(trial.from);
    }

    if (!holding) this.downFailures = 0; // something changed: the old verdict no longer stands
    const short = !holding || fps < TARGET * HOLD;
    if (short && this.rung < LADDER.length - 1 && this.nextDown <= 0 && (!holding || this.downFailures < DOWN_TRIES)) {
      this.trial = { kind: 'down', from: this.rung, fps };
      return this.go(this.rung + 1);
    }
    if (holding && this.rung > 0 && this.nextUp <= 0) {
      this.trial = { kind: 'up', from: this.rung, fps };
      return this.go(this.rung - 1);
    }
    return false;
  }

  private go(rung: number): boolean {
    if (rung === this.rung) return false;
    this.rung = rung;
    this.scale = LADDER[rung];
    this.settle = 1;
    return true;
  }
}
