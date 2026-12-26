import * as THREE from 'three/webgpu';
import { attribute, mix, vec3, vec4, positionWorld, positionLocal, float, mx_noise_float, smoothstep, texture, uniform, cameraViewMatrix } from 'three/tsl';
import type { Float, Vec2, Vec3 } from './types.ts';
import { curve } from './planet.ts';
import { fbm } from './noise.ts';
import { heightAt } from './course.ts';
import { createRoads, updateRoadMap } from './road.ts';
import { biomeOf } from './biome.ts';
import { SEGMENTS, SQUARE, type Square } from './world.ts';
import type { GridData } from './world-worker.ts';

// (the noise and the height live in noise.ts: plain TypeScript, shared with the planting workers)
export { fbm, heightAt };

/** Cells per side of the detailed terrain square (src/grass.ts reads its vertex heights). */
export const TERRAIN_SEGMENTS = SEGMENTS;

/** A grid the workers made (src/world-worker.ts), as a geometry; `fill` puts the next square's in place. */
function terrainGeometry(d: GridData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setIndex(new THREE.BufferAttribute(d.index, 1));
  geo.setAttribute('position', new THREE.BufferAttribute(d.position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3));
  geo.setAttribute('slope', new THREE.BufferAttribute(d.slope, 1));
  geo.setAttribute('land', new THREE.BufferAttribute(d.land, 4, true));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(d.sphere[0], d.sphere[1], d.sphere[2]), d.sphere[3]);
  return geo;
}
function fill(geo: THREE.BufferGeometry, d: GridData): void {
  for (const k of ['position', 'normal', 'slope', 'land'] as const) {
    const attr = geo.attributes[k] as THREE.BufferAttribute;
    attr.array.set(d[k]);
    attr.needsUpdate = true;
  }
  geo.boundingSphere!.set(new THREE.Vector3(d.sphere[0], d.sphere[1], d.sphere[2]), d.sphere[3]);
}

const biome = biomeOf(new URLSearchParams(location.search).get('course') ?? 'patios');
/** The middle of the forest on screen: past its edge the ground takes the canopy's colour. */
export const forestCentre = uniform(new THREE.Vector2());

/**
 * The ground's own colour: grass, dirt on the slopes (src/ground/floor.ts adds the forest floor near the viewer).
 * `slope`: the vertex's (or, on the coarse grids from high up, the detailed grid's, see `detail`).
 */
export function meadowColour(slope: Float = attribute('slope', 'float')) {
  const p = positionWorld.xz, land = attribute<'vec4'>('land', 'vec4');
  const n = mx_noise_float(p.mul(0.012)).mul(0.5).add(0.5), fine = mx_noise_float(p.mul(0.09)).mul(0.5).add(0.5);
  // woodland past the planted trees: a mottled canopy
  const canopy = vec3(...biome.canopy).mul(mix(0.65, 1.35, n)).mul(mix(0.7, 1.3, fine));
  const wooded = land.x.mul(smoothstep(1250, 1750, p.sub(forestCentre).length()));
  const town = mix(vec3(0.16, 0.16, 0.155), vec3(0.22, 0.2, 0.18), fine);
  const field = mix(vec3(0.27, 0.24, 0.12), vec3(0.17, 0.23, 0.08), n);
  let c: Vec3 = meadowColourAt(p, slope);
  c = mix(c, field, land.z.mul(0.7));
  c = mix(c, town, land.y.mul(0.65));
  c = mix(c, canopy, wooded);
  return mix(c, vec3(0.03, 0.055, 0.06), smoothstep(0.4, 0.8, land.w));
}

/** The meadow colour at world xz `p` (also the far grass blades' colour, src/grass-keep.ts). */
export function meadowColourAt(p: Vec2, slope: Float): Vec3 {
  const n1 = mx_noise_float(p.mul(0.05)).mul(0.5).add(0.5);
  const n2 = mx_noise_float(p.mul(0.6)).mul(0.5).add(0.5);
  const grass = mix(vec3(...biome.grassA), vec3(...biome.grassB), n1).mul(float(0.85).add(n2.mul(0.3)));
  return mix(grass, vec3(...biome.dirt), smoothstep(0.2, 0.8, slope.add(n2.mul(0.25).sub(0.1))));
}

function terrainMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
  mat.colorNode = meadowColour();
  mat.positionNode = curve(positionLocal); // meshes sit at the origin: local = world
  return mat;
}

/**
 * From high up the near square is `terrain-high`: coarser grids by the height above the ground (m from, cells a
 * side), with the plain ground (src/ground/floor.ts applyFarFloor: what the floor comes to past 200 m). The 1024-cell
 * grid (~18 m cells) is ~2M triangles, over a pixel each from 9 km on a phone, and the floor's shader ran on all of it:
 * the phone spent 4.3 of 15.5 ms on the terrain and sky there. `?terrainhigh=0` keeps the detailed one everywhere.
 */
const HIGH: [number, number][] = [[350, TERRAIN_SEGMENTS]]; // (the ride stays on the ground: no coarser grids)
const HIGH_ON = new URLSearchParams(location.search).get('terrainhigh') !== '0';
/**
 * The plain ground near the camera too (the lite tier, `?plainground=1`): the high ground's mesh at the detailed grid, shaded
 * as from 350 m up (no litter, relief or cobbles). On the AMD PC at FullHD the floor was ~11 of the spawn's 57 ms.
 */
export const plainGround = { on: new URLSearchParams(location.search).get('plainground') === '1' };

/** The detailed square and a coarse skirt round it, with the road and streets on them. */
export function createTerrain(sq: Square): THREE.Group {
  const group = new THREE.Group();
  const near = new THREE.Mesh(terrainGeometry(sq.near), terrainMaterial());
  near.receiveShadow = true;
  near.name = 'terrain';
  const high = new THREE.Mesh(near.geometry, terrainMaterial());
  high.receiveShadow = true;
  high.name = 'terrain-high';
  high.visible = false;
  const far = new THREE.Mesh(terrainGeometry(sq.far), terrainMaterial());
  far.material.polygonOffset = true; // loses depth ties against the detailed terrain
  far.material.polygonOffsetFactor = 2;
  far.material.polygonOffsetUnits = 8;
  far.name = 'terrain-far';
  const roads = createRoads(sq); // (the asphalt: road.ts)
  group.add(near, high, far, ...roads.meshes);
  group.userData.materials = [near.material, high.material, far.material, ...roads.meshes.map((m) => m.material)];
  group.userData.high = { near, high, levels: [near.geometry], level: -1 };
  const detail = detailMap(sq);
  group.userData.detail = detail.nodes;
  forestCentre.value.set(sq.cx, sq.cz);
  /** The next square's ground: the detailed square and its skirt in one frame, then the road's map. */
  group.userData.show = (s: Square): (() => void)[] => [
    () => { fill(near.geometry, s.near); fill(far.geometry, s.far); detail.update(s); roads.cut(s); },
    () => updateRoadMap(s),
  ];
  return group;
}

/**
 * The detailed grid's normals and slope as a texture over the square (rgb normal, a slope), so the coarse grids from
 * high up shade like it: with their own normals the hills read smoother and the ridges changed (`slope`, `phone9k`).
 */
function detailMap(sq: Square) {
  const side = TERRAIN_SEGMENTS + 1; // (the texels: world-worker.ts)
  const tex = new THREE.DataTexture(sq.near.texels!, side, side); // (row j: z = j cells from the -z edge; texel i: x)
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  const centre = uniform(new THREE.Vector2(sq.cx, sq.cz));
  // (vertex i sits at the centre of texel i)
  const t = texture(tex, positionWorld.xz.sub(centre).div(SQUARE).add(0.5).mul(TERRAIN_SEGMENTS / side).add(0.5 / side));
  const normal = t.xyz.mul(2).sub(1).normalize();
  return {
    nodes: { slope: t.w, normalView: cameraViewMatrix.mul(vec4(normal, 0)).xyz.normalize() },
    update(s: Square): void {
      (tex.image.data as Uint8Array).set(s.near.texels!);
      tex.needsUpdate = true;
      centre.value.set(s.cx, s.cz);
    },
  };
}

/** The coarse grids' shading inputs: the detailed grid's slope and view-space normal (see `detailMap`). */
export const terrainDetail = (group: THREE.Group): ReturnType<typeof detailMap>['nodes'] => group.userData.detail;

/**
 * Per frame: the near square's mesh for the camera's height above the ground (`altitude`, m); each step back down
 * at 85% of its height (no flipping at one height). `all`: both meshes, for compiling their shaders.
 */
export function terrainForAltitude(group: THREE.Group, altitude: number, all = false): void {
  const t = group.userData.high as { near: THREE.Mesh; high: THREE.Mesh; levels: THREE.BufferGeometry[]; level: number };
  let k = -1;
  if (HIGH_ON) for (let i = 0; i < HIGH.length; i++) if (altitude >= HIGH[i][0] * (t.level >= i ? 0.85 : 1)) k = i;
  if (plainGround.on && k < 0) k = 0;
  t.level = k;
  t.near.visible = all || k < 0;
  t.high.visible = all || k >= 0;
  if (k >= 0) t.high.geometry = t.levels[k];
}
