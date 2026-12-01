// Motes of dust hanging in the air around the camera.
//
// Smooth, untextured sand gives the eye nothing to judge speed by, so this
// puts a sparse field of faint streaks in the air: still, they drift on the
// wind; at speed they stretch and rush past. The field is a fixed set of
// points wrapped around the camera entirely in the vertex shader, so it costs
// one tiny draw call and no per-frame work.

import * as THREE from 'three';

const VERT = /* glsl */ `
attribute vec3 seed;
attribute float tail;
uniform vec3 camPos;
uniform vec3 drift;
uniform vec3 streak;
uniform float box;
varying float vAlpha;
void main() {
  // Wrap each mote into a box centred on the camera.
  vec3 p = (fract(seed - (camPos - drift) / box) - 0.5) * box;
  float d = length(p);
  // Fade out towards the edge of the box (so wrapping is never seen) and right at the lens.
  vAlpha = (1.0 - smoothstep(box * 0.3, box * 0.5, d)) * smoothstep(1.0, 5.0, d) * (1.0 - tail * 0.9);
  gl_Position = projectionMatrix * viewMatrix * vec4(camPos + p - streak * tail, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform vec3 color;
uniform float strength;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(color, vAlpha * strength);
}
`;

const WIND = new THREE.Vector3(2.4, 0.15, 1.3);

export class Dust {
  readonly lines: THREE.LineSegments;
  private readonly material: THREE.ShaderMaterial;
  private readonly drift = new THREE.Vector3();

  constructor(count = 520, box = 80) {
    const seeds = new Float32Array(count * 2 * 3);
    const tails = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const x = Math.random();
      const y = Math.random();
      const z = Math.random();
      for (let k = 0; k < 2; k++) {
        seeds[(i * 2 + k) * 3] = x;
        seeds[(i * 2 + k) * 3 + 1] = y;
        seeds[(i * 2 + k) * 3 + 2] = z;
        tails[i * 2 + k] = k;
      }
    }
    const geo = new THREE.BufferGeometry();
    // Positions are computed in the shader; three still wants the attribute to exist.
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 2 * 3), 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(seeds, 3));
    geo.setAttribute('tail', new THREE.BufferAttribute(tails, 1));
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        camPos: { value: new THREE.Vector3() },
        drift: { value: this.drift },
        streak: { value: new THREE.Vector3() },
        box: { value: box },
        color: { value: new THREE.Vector3(1.0, 0.86, 0.7) },
        strength: { value: 0.3 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.lines = new THREE.LineSegments(geo, this.material);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 8;
    this.lines.name = 'dust';
  }

  /** `velocity` is the camera's own velocity; streaks trail opposite to it. */
  update(dt: number, camPos: THREE.Vector3, velocity: { x: number; y: number; z: number }): void {
    const u = this.material.uniforms;
    this.drift.addScaledVector(WIND, dt);
    (u.camPos.value as THREE.Vector3).copy(camPos);
    // Apparent motion of the air past us, held for about a thirtieth of a second.
    const hold = 0.03;
    const sx = (velocity.x - WIND.x) * hold;
    const sy = (velocity.y - WIND.y) * hold;
    const sz = (velocity.z - WIND.z) * hold;
    (u.streak.value as THREE.Vector3).set(sx, sy, sz);
    const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
    u.strength.value = 0.22 + Math.min(0.4, speed / 150);
  }
}
