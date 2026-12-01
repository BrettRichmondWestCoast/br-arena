// Renderer, cameras and the two scenes (world, and the first-person weapon
// which is drawn on top with its own fixed field of view).

import * as THREE from 'three';
import { TERRAIN_LAYER } from './terrainMesh';

const DEG = Math.PI / 180;
const MAX_PIXELS = 2560 * 1440;

/** Convert a Quake-style FOV (horizontal degrees at 4:3) to three.js vertical degrees. */
export function quakeFovToVertical(fov: number): number {
  return (2 * Math.atan(Math.tan((fov * DEG) / 2) * 0.75)) / DEG;
}

export class Gfx {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  width = 0;
  height = 0;
  /** Set once the ground exists: it is then drawn depth-only first (see render). */
  terrainDepth: THREE.Material | null = null;
  private pixelRatio = 0;

  constructor(canvas: HTMLCanvasElement, antialias: boolean, lowLatency = false) {
    // Asked for, the canvas goes to the screen without waiting its turn behind the rest of the page, where the
    // browser can manage that: up to a frame less between the mouse and the picture, at the risk of tearing.
    // (three.js does not pass the hint on, so the context is made here and handed over.)
    let context: WebGL2RenderingContext | undefined;
    if (lowLatency) {
      const attrs = { alpha: false, depth: true, stencil: false, antialias, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' as const, desynchronized: true };
      context = (canvas.getContext('webgl2', attrs) as WebGL2RenderingContext | null) ?? undefined;
    }
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      context,
      // Multisampling is the one thing that cannot be changed once the canvas
      // exists. It is off unless asked for: it costs more than anything else here.
      antialias,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0x15161c, 1);

    this.camera = new THREE.PerspectiveCamera(74, 1, 0.05, 600);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
  }

  /** Match the canvas to the window. Returns false if nothing needed to change. */
  resize(renderScale: number): boolean {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    let ratio = Math.min(window.devicePixelRatio || 1, 2);
    // Frame rate matters more than pixel count here: don't shade more than
    // roughly a 1440p frame however dense the display is.
    const budget = MAX_PIXELS / (w * h * ratio * ratio);
    if (budget < 1) ratio *= Math.sqrt(budget);
    ratio *= renderScale;
    // Resizing reallocates and clears the drawing buffer, so only do it for a real change.
    if (w === this.width && h === this.height && Math.abs(ratio - this.pixelRatio) < 1e-4) return false;
    this.width = w;
    this.height = h;
    this.pixelRatio = ratio;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    return true;
  }

  setVerticalFov(deg: number): void {
    if (Math.abs(this.camera.fov - deg) < 1e-4) return;
    this.camera.fov = deg;
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    const r = this.renderer;
    r.clear();
    if (this.terrainDepth) {
      // The ground first, depth only. Hills hide hills several deep here, and
      // the ground's shading is most of what a frame costs, so this pass
      // (which costs almost nothing) is what stops each pixel paying for it
      // more than once.
      this.camera.layers.set(TERRAIN_LAYER);
      this.scene.overrideMaterial = this.terrainDepth;
      r.render(this.scene, this.camera);
      this.scene.overrideMaterial = null;
      this.camera.layers.set(0);
    }
    r.render(this.scene, this.camera);
  }
}
