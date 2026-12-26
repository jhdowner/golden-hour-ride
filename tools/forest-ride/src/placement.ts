// The canopy cover map the ground shading and the grass read, and what the renderer calls the plants (made in src/world.ts).
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { COVER, type Square } from './world.ts';

export const MAX_ALTITUDE = 9000;
/**
 * Canopy cover (0..1, red) of the ground on a grid over the square; the fallen leaves under it (src/ground/floor.ts): green
 * their amount, blue their autumn level / 2; alpha where no grass grows (town, water). `centre`: the grid's middle.
 */
export interface CoverMap { texture: THREE.DataTexture; extent: number; centre: THREE.UniformNode<'vec2', THREE.Vector2> }

export function createCoverMap(s: Square): CoverMap {
  const tex = new THREE.DataTexture(s.cover, COVER.res, COVER.res);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return { texture: tex, extent: COVER.extent, centre: uniform(new THREE.Vector2(s.cx, s.cz)) };
}
export function updateCoverMap(map: CoverMap, s: Square): void {
  (map.texture.image.data as Uint8Array).set(s.cover);
  map.texture.needsUpdate = true;
  map.centre.value.set(s.cx, s.cz);
}

/** Per tree: `a` = (x, y, z, scale), `b` = (cos, sin of the rotation, type, wind phase + autumn: src/autumn.ts). */
export interface TreeInstances {
  a: Float32Array;
  b: Float32Array;
  radius: number;
  trees: number; // the first `trees` instances are trees, then the bushes
  statues: number;
  modelImpostors: boolean;
}
