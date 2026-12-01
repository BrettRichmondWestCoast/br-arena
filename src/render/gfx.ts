// Renderer, cameras and the two scenes (world, and the first-person weapon
// which is drawn on top with its own fixed field of view).

import * as THREE from 'three';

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
  readonly vmScene = new THREE.Scene();
  readonly vmCamera: THREE.PerspectiveCamera;
  width = 1;
  height = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0x15161c, 1);

    this.camera = new THREE.PerspectiveCamera(74, 1, 0.05, 600);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    this.vmCamera = new THREE.PerspectiveCamera(58, 1, 0.01, 10);
    this.vmScene.add(this.vmCamera);
  }

  resize(renderScale: number): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.width = w;
    this.height = h;
    let ratio = Math.min(window.devicePixelRatio || 1, 2);
    // Frame rate matters more than pixel count here: don't shade more than
    // roughly a 1440p frame however dense the display is.
    const budget = MAX_PIXELS / (w * h * ratio * ratio);
    if (budget < 1) ratio *= Math.sqrt(budget);
    this.renderer.setPixelRatio(ratio * renderScale);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.vmCamera.aspect = w / h;
    this.vmCamera.updateProjectionMatrix();
  }

  setVerticalFov(deg: number): void {
    if (Math.abs(this.camera.fov - deg) < 1e-4) return;
    this.camera.fov = deg;
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    const r = this.renderer;
    r.clear();
    r.render(this.scene, this.camera);
    r.clearDepth();
    r.render(this.vmScene, this.vmCamera);
  }
}
