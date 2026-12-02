import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildDuneSea } from '../src/sim/maps/duneSea';
import { Ground, createTerrainUniforms, wedgeOf } from '../src/render/terrainMesh';

describe('ground mesh', () => {
  const map = buildDuneSea();
  const ground = new Ground(map.terrain.cellSize, createTerrainUniforms(map));

  it('never culls ground the camera can see', () => {
    let seed = 99;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const camera = new THREE.PerspectiveCamera();
    camera.rotation.order = 'YXZ';
    const frustum = new THREE.Frustum();
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    let checked = 0;
    let drawn = 0;
    const views = 3000;
    for (let v = 0; v < views; v++) {
      // The camera is always within half a step of the mesh's centre, at any height and attitude.
      const half = ground.snap / 2;
      camera.position.set((rand() - 0.5) * 2 * half, 2 + rand() * rand() * 500, (rand() - 0.5) * 2 * half);
      const yaw = rand() * Math.PI * 2;
      const pitch = (rand() - 0.5) * 2 * (rand() < 0.3 ? 1.55 : 0.7);
      const roll = (rand() - 0.5) * 0.25;
      camera.fov = rand() < 0.2 ? 20 + rand() * 30 : 60 + rand() * 40;
      camera.aspect = 1 + rand() * 2.6; // from square to very wide
      camera.near = 0.1;
      camera.far = 6000;
      camera.rotation.set(pitch, yaw, roll);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      ground.aim(yaw, pitch, (camera.fov * Math.PI) / 180, camera.aspect);
      drawn += ground.wedgeCount;

      // Points of ground all round, at any height the terrain reaches relative to the eye.
      for (let k = 0; k < 150; k++) {
        const a = rand() * Math.PI * 2;
        const d = 160 + rand() * rand() * 5000;
        p.set(Math.cos(a) * d, camera.position.y - 2 - rand() * 600 + (rand() < 0.3 ? rand() * 400 : 0), Math.sin(a) * d);
        if (!frustum.containsPoint(p)) continue;
        const w = wedgeOf(p.x, p.z);
        if (w < 0) continue; // the core is always drawn
        const offset = (w - ground.firstWedge + 16) % 16;
        checked++;
        if (offset >= ground.wedgeCount) {
          throw new Error(`visible ground culled: yaw ${yaw}, pitch ${pitch}, fov ${camera.fov}, aspect ${camera.aspect}, point ${p.x},${p.y},${p.z}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(20000);
    // ...while leaving out a good part of it on average.
    expect(drawn / (views * 16)).toBeLessThan(0.75);
  });

  it('draws about half the wedges for a level view', () => {
    ground.aim(0.7, 0, (74 * Math.PI) / 180, 16 / 9);
    expect(ground.wedgeCount).toBeGreaterThanOrEqual(6);
    expect(ground.wedgeCount).toBeLessThanOrEqual(9);
  });

  it('is one mesh of a sensible size, re-centred in whole steps of its coarsest ring', () => {
    expect(ground.snap).toBe(64);
    expect(ground.triangles).toBeGreaterThan(100000);
    expect(ground.triangles).toBeLessThan(160000);
    expect(ground.group.children.length).toBe(2);
  });
});
