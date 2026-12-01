// Procedural sky dome: a bare dusk gradient with a few stars.

import * as THREE from 'three';
import type { Vec3 } from '../sim/vec';
import { DUSK } from './terrainMesh';

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  // Keep the dome centred on the camera and pinned to the far plane.
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = p.xyww;
}
`;

// Dusk over the desert: a plain gradient, warm where the sun has just gone
// down and cool opposite, with a few stars overhead. No clouds: the point is
// for it to be almost nothing. The horizon colours are the same ones the
// terrain hazes towards, so sand and sky meet without a seam.
const FRAG = /* glsl */ `
uniform vec3 sunDir;
uniform vec3 horizonWarm;
uniform vec3 horizonCool;
uniform vec3 midColor;
uniform vec3 zenithColor;
varying vec3 vDir;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec2 az = normalize(sunDir.xz);
  float s = dot(normalize(d.xz + vec2(1e-5)), az) * 0.5 + 0.5;
  vec3 horizon = mix(horizonCool, horizonWarm, s * s);

  float up = clamp(h, 0.0, 1.0);
  vec3 col = mix(horizon, midColor, smoothstep(0.0, 0.3, up));
  col = mix(col, zenithColor, smoothstep(0.18, 0.85, up));

  // The sun itself, low and large, and the glow around it. (Powers by
  // repeated squaring: sd^6 and sd^64.)
  float sd = max(dot(d, sunDir), 0.0);
  float sd2 = sd * sd;
  float sd4 = sd2 * sd2;
  float sd16 = sd4 * sd4;
  sd16 *= sd16;
  col += vec3(1.0, 0.5, 0.22) * (sd4 * sd2 * 0.3);
  col += vec3(1.0, 0.66, 0.36) * (sd16 * sd16 * sd16 * sd16 * 0.5);
  col += vec3(1.0, 0.86, 0.6) * smoothstep(0.99962, 0.99985, sd);

  // A scattering of stars high up.
  if (h > 0.12) {
    vec2 g = d.xz / (h + 0.35) * 46.0;
    vec2 cell = floor(g);
    float r = hash(cell);
    if (r > 0.965) {
      vec2 c = fract(g) - 0.5 - (vec2(hash(cell + 3.1), hash(cell + 7.7)) - 0.5) * 0.6;
      float star = (1.0 - smoothstep(0.0, 0.09, length(c))) * (r - 0.965) * 28.0;
      col += vec3(0.85, 0.9, 1.0) * star * smoothstep(0.12, 0.5, h);
    }
  }

  // Below the horizon there is only haze.
  col = mix(col, horizon * 0.92, 1.0 - smoothstep(-0.12, 0.0, h));
  gl_FragColor = vec4(col, 1.0);
}
`;

export class Sky {
  readonly mesh: THREE.Mesh;

  constructor(sunDir: Vec3) {
    const material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        sunDir: { value: new THREE.Vector3(sunDir.x, sunDir.y, sunDir.z) },
        horizonWarm: { value: new THREE.Vector3(...DUSK.horizonWarm) },
        horizonCool: { value: new THREE.Vector3(...DUSK.horizonCool) },
        midColor: { value: new THREE.Vector3(...DUSK.mid) },
        zenithColor: { value: new THREE.Vector3(...DUSK.zenith) },
      },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), material);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
    // After the ground, at the far plane: only the pixels where sky actually shows are shaded.
    this.mesh.renderOrder = 1000;
  }

}
