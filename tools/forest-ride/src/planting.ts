// Planting the forest, a tile at a time (plain TypeScript: it runs in the workers, src/world-worker.ts). The land is cut
// into TILE-metre squares, each planted from its own seed with a fixed density of candidates, so a tile comes out the
// same whenever it's planted: as the world moves on with the rider (src/world.ts), the plants both squares share stay put.
// Trees and bushes stand where the land-cover map has woodland, shrubs or pasture (course.ts), off the road and streets.
import { fbm, mulberry32 } from './noise.ts';
import { course, coverAt, heightAt, inMedian, onBuilding, roadDistance } from './course.ts';
import { biomeOf, type Biome } from './biome.ts';
import { withAutumn } from './autumn-cpu.ts';

export const TILE = 512; // m
/** How far from the world's middle the forest reaches (m), over the terrain square's half side less a margin. */
export const FOREST_RADIUS = 1900;
/** Candidates per m² (woodland keeps them all): a tree every ~8 m, and the bushes. */
export const TREE_DENSITY = 0.0145, BUSH_DENSITY = 0.05;

/** Which variants a planted tree or bush can be (indices into VARIANTS). */
export interface PlantConfig {
  pine: number[];
  leaf: number[]; // native large, native medium, eucalyptus large, eucalyptus medium: trees.ts VARIANTS
  bushEvergreen: number[];
  bushLeafy: number[];
  /** The densities, x (`?trees=`, `?bushes=`; bushes thinner on touch screens). */
  treeShare: number;
  bushShare: number;
}

/** A tile's plants: 8 floats each, the instance's a (x, y, z, scale) and b (cos, sin, type, wind phase + autumn). */
export interface TilePlants { trees: Float32Array<ArrayBuffer>; bushes: Float32Array<ArrayBuffer> }

type Try = (cfg: PlantConfig, bio: Biome, x: number, z: number, rnd: () => number, out: number[]) => void;

/** What grows on a hillside: each patch is mostly one kind, as the plantations above Bogota are (the ride's own rule). */
const kindAt = (bio: Biome, x: number, z: number, alt: number, jitter: number): 'pine' | 'native' | 'eucalyptus' => {
  const v = fbm(x / 160 + 41, z / 160 + 7, 3) + (jitter - 0.5) * 0.18;
  if (alt > bio.treeline - 150) return 'native';
  if (v < bio.kinds[0]) return alt < bio.pineFrom ? 'native' : 'pine';
  return v < bio.kinds[1] ? 'native' : 'eucalyptus';
};

/** A tree candidate at (x, z). */
const tryTree: Try = (cfg, bio, x, z, rnd, out) => {
  const c = coverAt(x, z), median = c === 5 && inMedian(x, z), road = roadDistance(x, z);
  if (rnd() > (median ? 0.9 : bio.trees[c] ?? 0)) return;
  if (road < (median ? 0.9 : 3) || (road < 6 && !median && rnd() < 0.6) || onBuilding(x, z)) return;
  const y = heightAt(x, z), alt = y + course.base;
  const high = Math.max(0, Math.min(1, (alt - bio.treeline + 150) / 300));
  if (rnd() < high * 0.9) return;
  const kind = median ? 'native' : kindAt(bio, x, z, alt, rnd());
  const pool = kind === 'pine' ? cfg.pine : kind === 'native' ? cfg.leaf.slice(0, 2) : cfg.leaf.slice(2);
  const rot = rnd() * Math.PI * 2;
  out.push(x, y - 0.3, z, (0.75 + rnd() * 0.5) * (1 - high * 0.45), Math.cos(rot), Math.sin(rot), pool[Math.floor(rnd() * pool.length)], withAutumn(rnd() * 6.28, 0));
};

/** A bush candidate at (x, z): thick along the road's verge and in shrub land, thinner under the trees and in pasture. */
const tryBush: Try = (cfg, bio, x, z, rnd, out) => {
  const c = coverAt(x, z), base = bio.bushes[c] ?? 0, roll = rnd();
  if (roll > Math.max(base, 0.8) || c === 0 || c === 8) return;
  const road = roadDistance(x, z);
  if (road < 1.6 || onBuilding(x, z)) return;
  const verge = c === 5 ? 0 : Math.exp(-(((road - 5) / 5) ** 2)) * 0.8 * (c === 3 ? 0.5 : 1);
  if (roll > Math.max(verge, base)) return;
  const pool = rnd() < 0.3 ? cfg.bushEvergreen : cfg.bushLeafy, rot = rnd() * Math.PI * 2;
  out.push(x, heightAt(x, z) - 0.15, z, 0.7 + rnd() * 0.9, Math.cos(rot), Math.sin(rot), pool[Math.floor(rnd() * pool.length)], withAutumn(rnd() * 6.28, 0));
};

/** The tiles (their corner's tile coordinates) that reach within FOREST_RADIUS of (cx, cz), the nearest first. */
export function forestTiles(cx: number, cz: number): [number, number][] {
  const tiles: { t: [number, number]; d: number }[] = [];
  const lo = (v: number): number => Math.floor((v - FOREST_RADIUS) / TILE), hi = (v: number): number => Math.floor((v + FOREST_RADIUS) / TILE);
  for (let tz = lo(cz); tz <= hi(cz); tz++)
    for (let tx = lo(cx); tx <= hi(cx); tx++) {
      const d = Math.hypot((tx + 0.5) * TILE - cx, (tz + 0.5) * TILE - cz);
      if (d < FOREST_RADIUS) tiles.push({ t: [tx, tz], d });
    }
  return tiles.sort((p, q) => p.d - q.d).map((p) => p.t);
}

/** Bits 0..9 of v spread to the even bits (a Morton code's half). */
const spread = (v: number): number => {
  v &= 0x3ff;
  v = (v | (v << 8)) & 0x00ff00ff;
  v = (v | (v << 4)) & 0x0f0f0f0f;
  v = (v | (v << 2)) & 0x33333333;
  return (v | (v << 1)) & 0x55555555;
};

/**
 * The plants (8 floats each) in Morton order of their place in the tile at (x0, z0): runs of consecutive ones are then
 * compact patches, and the instance passes cull whole runs at once (src/nanite-lib/gpu/chunks.ts).
 */
function mortonOrder(rec: number[], x0: number, z0: number): Float32Array<ArrayBuffer> {
  const n = rec.length / 8, q = (v: number) => Math.min(1023, Math.max(0, Math.floor((v / TILE) * 1024)));
  const key = new Uint32Array(n);
  for (let i = 0; i < n; i++) key[i] = spread(q(rec[i * 8] - x0)) | (spread(q(rec[i * 8 + 2] - z0)) << 1);
  const order = Array.from({ length: n }, (_, i) => i).sort((p, r) => key[p] - key[r]);
  const out = new Float32Array(n * 8);
  order.forEach((src, j) => {
    for (let k = 0; k < 8; k++) out[j * 8 + k] = rec[src * 8 + k];
  });
  return out;
}

/** Plants the tile at tile coordinates (tx, tz): its own seeds, a fixed number of candidates for its area. */
export function plantTile(cfg: PlantConfig, tx: number, tz: number): TilePlants {
  const x0 = tx * TILE, z0 = tz * TILE, bio = biomeOf(course.id), t = (tz + 500) * 1000 + tx + 500;
  const plant = (density: number, tryOne: Try, salt: number): Float32Array<ArrayBuffer> => {
    const out: number[] = [];
    const rnd = mulberry32(Math.imul(t + 1, 0x9e3779b1) ^ Math.imul(salt, 0x85ebca6b));
    for (let k = Math.floor(density * TILE * TILE); k > 0; k--) tryOne(cfg, bio, x0 + rnd() * TILE, z0 + rnd() * TILE, rnd, out);
    return mortonOrder(out, x0, z0);
  };
  return { trees: plant(TREE_DENSITY * cfg.treeShare, tryTree, 1), bushes: plant(BUSH_DENSITY * cfg.bushShare, tryBush, 2) };
}
