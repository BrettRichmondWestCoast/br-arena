import { describe, expect, it } from 'vitest';
import { AutoScale } from '../src/render/autoScale';

/**
 * Run the controller against a pretend machine for a while. `gpu` is the frame
 * rate the GPU manages at full resolution (it scales with pixel count),
 * `cpu` the rate the rest of the frame allows, and `display` the refresh rate.
 */
function settle(gpu: number, cpu: number, display: number, seconds = 300, noise = 0.02): { scale: number; fps: number; changes: number; lateChanges: number } {
  const a = new AutoScale();
  let seed = 7;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const rate = (): number => Math.min(display, cpu, gpu / (a.scale * a.scale));
  let changes = 0;
  let lateChanges = 0;
  const windows = seconds * 2;
  for (let i = 0; i < windows; i++) {
    if (a.update(rate() * (1 + (rand() - 0.5) * 2 * noise))) {
      changes++;
      if (i > windows / 2) lateChanges++;
    }
  }
  return { scale: a.scale, fps: rate(), changes, lateChanges };
}

describe('automatic resolution', () => {
  it('leaves a fast machine at full resolution', () => {
    const r = settle(900, 2000, 240);
    expect(r.scale).toBe(1);
    expect(r.changes).toBe(0);
  });

  it('gives up resolution to reach 200 on a display that can show it', () => {
    // 130 fps at full resolution, on a 240 Hz display: 200 needs about 0.8 of the resolution.
    const r = settle(130, 2000, 240);
    expect(r.fps).toBeGreaterThanOrEqual(200 * 0.94);
    expect(r.scale).toBeLessThan(1);
    expect(r.scale).toBeGreaterThanOrEqual(0.7);
  });

  it('settles on the display rate when that is all there is, at the best resolution that holds it', () => {
    // 100 fps at full resolution on a 144 Hz display: 0.8 gives 156, capped at 144.
    const r = settle(100, 2000, 144);
    expect(r.fps).toBeGreaterThanOrEqual(144 * 0.94);
    expect(r.scale).toBeGreaterThanOrEqual(0.8);
    expect(r.scale).toBeLessThan(1);
  });

  it('does not throw resolution away when the display is the limit', () => {
    for (const display of [60, 120, 144]) {
      const r = settle(800, 2000, display);
      expect(r.scale, `${display} Hz`).toBe(1);
      // It checks a few times that lower resolution buys nothing, then stops asking.
      expect(r.lateChanges, `${display} Hz`).toBe(0);
    }
  });

  it('does not throw resolution away when the processor is the limit', () => {
    const r = settle(800, 90, 240);
    expect(r.scale).toBe(1);
    expect(r.lateChanges).toBe(0);
  });

  it('goes as low as it is allowed on a machine that cannot keep up, and no lower than it needs', () => {
    // Even a quarter of the pixels does not reach 60 here.
    expect(settle(12, 2000, 60).scale).toBe(0.5);
    // Here 0.6 does (25 / 0.36 = 69), so it stops there.
    expect(settle(25, 2000, 60).scale).toBe(0.6);
  });

  it('comes back up when the load lifts', () => {
    const a = new AutoScale();
    let gpu = 110;
    const rate = (): number => Math.min(240, gpu / (a.scale * a.scale));
    for (let i = 0; i < 200; i++) a.update(rate());
    expect(a.scale).toBeLessThan(1);
    gpu = 900;
    for (let i = 0; i < 1200; i++) a.update(rate());
    expect(a.scale).toBe(1);
  });

  it('does not hunt up and down once it has settled', () => {
    for (const [gpu, display] of [
      [130, 240],
      [100, 144],
      [70, 144],
      [45, 60],
    ]) {
      const r = settle(gpu, 2000, display, 600);
      // A try at going back up every couple of minutes at most, each undone at once if it costs frames.
      expect(r.lateChanges, `${gpu} fps GPU on ${display} Hz`).toBeLessThanOrEqual(8);
    }
  });
});
