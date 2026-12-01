// Procedural sky dome, in two looks: a late-afternoon sky with slow streaky
// clouds, and a bare dusk gradient with a few stars.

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

const FRAG = /* glsl */ `
uniform vec3 sunDir;
uniform float time;
varying vec3 vDir;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(17.0, 9.0);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;

  vec3 zenith = vec3(0.13, 0.27, 0.56);
  vec3 mid = vec3(0.36, 0.52, 0.78);
  vec3 horizon = vec3(0.93, 0.74, 0.56);
  vec3 below = vec3(0.16, 0.15, 0.2);

  float up = clamp(h, 0.0, 1.0);
  vec3 col = mix(horizon, mid, smoothstep(0.0, 0.28, up));
  col = mix(col, zenith, smoothstep(0.2, 0.95, up));

  // Warm the sky around the sun, plus the disc itself.
  float sd = max(dot(d, sunDir), 0.0);
  col += vec3(1.0, 0.62, 0.3) * pow(sd, 6.0) * 0.32;
  col += vec3(1.0, 0.86, 0.62) * pow(sd, 48.0) * 0.5;
  col += vec3(1.0, 0.96, 0.86) * smoothstep(0.9992, 0.9997, sd) * 2.0;

  // Clouds on a plane overhead, stretched along the wind.
  vec2 uv = d.xz / (h + 0.18);
  uv = vec2(uv.x * 0.55 + time * 0.006, uv.y * 1.3);
  float c = fbm(uv * 1.3) * 0.65 + fbm(uv * 3.7 + 4.0) * 0.35;
  float cloud = smoothstep(0.5, 0.78, c) * smoothstep(0.0, 0.22, h);
  vec3 cloudCol = mix(vec3(1.0, 0.82, 0.68), vec3(1.0, 0.97, 0.93), smoothstep(0.1, 0.6, h));
  cloudCol += vec3(1.0, 0.7, 0.4) * pow(sd, 4.0) * 0.35;
  col = mix(col, cloudCol, cloud * 0.75);

  // Haze below the horizon: the arena floats above it.
  col = mix(col, below, smoothstep(0.02, -0.35, h));
  col = mix(col, horizon * 0.9, smoothstep(0.1, 0.0, abs(h)) * 0.5);

  gl_FragColor = vec4(col, 1.0);
}
`;

// Dusk over the desert: a plain gradient, warm where the sun has just gone
// down and cool opposite, with a few stars overhead. No clouds: the point is
// for it to be almost nothing. The horizon colours are the same ones the
// terrain hazes towards, so sand and sky meet without a seam.
const FRAG_DUSK = /* glsl */ `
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

  // The sun itself, low and large, and the glow around it.
  float sd = max(dot(d, normalize(sunDir)), 0.0);
  col += vec3(1.0, 0.5, 0.22) * pow(sd, 6.0) * 0.3;
  col += vec3(1.0, 0.66, 0.36) * pow(sd, 60.0) * 0.5;
  col += vec3(1.0, 0.86, 0.6) * smoothstep(0.99962, 0.99985, sd);

  // A scattering of stars high up.
  if (h > 0.12) {
    vec2 g = d.xz / (h + 0.35) * 46.0;
    vec2 cell = floor(g);
    float r = hash(cell);
    if (r > 0.965) {
      vec2 c = fract(g) - 0.5 - (vec2(hash(cell + 3.1), hash(cell + 7.7)) - 0.5) * 0.6;
      float star = smoothstep(0.09, 0.0, length(c)) * (r - 0.965) * 28.0;
      col += vec3(0.85, 0.9, 1.0) * star * smoothstep(0.12, 0.5, h);
    }
  }

  // Below the horizon there is only haze.
  col = mix(col, horizon * 0.92, smoothstep(0.0, -0.12, h));
  gl_FragColor = vec4(col, 1.0);
}
`;

export class Sky {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;

  constructor(sunDir: Vec3, style: 'day' | 'dusk' = 'day') {
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: style === 'dusk' ? FRAG_DUSK : FRAG,
      uniforms: {
        sunDir: { value: new THREE.Vector3(sunDir.x, sunDir.y, sunDir.z) },
        time: { value: 0 },
        horizonWarm: { value: new THREE.Vector3(...DUSK.horizonWarm) },
        horizonCool: { value: new THREE.Vector3(...DUSK.horizonCool) },
        midColor: { value: new THREE.Vector3(...DUSK.mid) },
        zenithColor: { value: new THREE.Vector3(...DUSK.zenith) },
      },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), this.material);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
  }

  update(time: number): void {
    this.material.uniforms.time.value = time;
  }
}
