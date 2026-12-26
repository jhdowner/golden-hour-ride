// A worker of the world's pool (src/world.ts): it's sent the course once, then jobs, each a part of the square of country
// round the rider: a terrain grid, a tile's plants, the canopy cover map, the road's distance map.
import { PlaneGeometry, MathUtils, DataUtils } from 'three';
import { heightAt, landAt, roadDistance, setCourse, POINTS, lineAt, course } from './course.ts';
import type { CourseData } from './course-file.ts';
import { coverPixels, type CoverJob } from './cover.ts';
import { plantTile, type PlantConfig, type TilePlants } from './planting.ts';

/** `seg` cells a side over `size` m round (cx, cz); the skirt goes under the square inside `lowerInside`. */
export interface GridJob { kind: 'grid'; size: number; seg: number; cx: number; cz: number; lowerInside: number; detail: boolean }
/** A built grid: PlaneGeometry's attributes laid on the height field, its slope and land, bounding sphere, detail texels. */
export interface GridData {
  position: Float32Array<ArrayBuffer>;
  normal: Float32Array<ArrayBuffer>;
  index: Uint32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>;
  slope: Float32Array<ArrayBuffer>; // per-vertex grass/dirt mix from the slope
  land: Uint8Array<ArrayBuffer>; // per vertex: woodland, town, fields, water (course.ts landAt)
  sphere: [number, number, number, number];
  texels: Uint8Array<ArrayBuffer> | null; // (the detailed square's: terrain.ts detailMap)
}
export interface PlantJob { kind: 'plant'; cfg: PlantConfig; tx: number; tz: number }
export interface CoverMapJob extends CoverJob { kind: 'cover'; cx: number; cz: number }
export interface RoadJob { kind: 'road'; res: number; half: number; far: number; cx: number; cz: number }
export type Job = GridJob | PlantJob | CoverMapJob | RoadJob;
export type JobResult<J extends Job> = J extends GridJob ? GridData : J extends PlantJob ? TilePlants : J extends CoverMapJob ? Uint8Array<ArrayBuffer> : Uint16Array<ArrayBuffer>;
export type WorkerReply = { id: number; result: GridData | TilePlants | Uint8Array | Uint16Array } | { id: number; error: string };

function grid({ size, seg, cx, cz, lowerInside, detail }: GridJob): GridData {
  const geo = new PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position, n = pos.count, land = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const lx = pos.getX(i), lz = pos.getZ(i), x = lx + cx, z = lz + cz;
    let y = heightAt(x, z);
    // the outer skirt hides under the detailed terrain (its boundary vertices stay exact, so the seam matches)
    if (lowerInside && Math.abs(lx) < lowerInside - 1 && Math.abs(lz) < lowerInside - 1) y -= 150;
    pos.setXYZ(i, x, y, z);
    landAt(x, z, land, i * 4);
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const nrm = geo.attributes.normal, slope = new Float32Array(n);
  for (let i = 0; i < n; i++) slope[i] = 1 - MathUtils.smoothstep(nrm.getY(i), 0.55, 0.85);
  let texels: Uint8Array<ArrayBuffer> | null = null;
  if (detail) {
    texels = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      texels[i * 4] = Math.round((nrm.getX(i) * 0.5 + 0.5) * 255);
      texels[i * 4 + 1] = Math.round((nrm.getY(i) * 0.5 + 0.5) * 255);
      texels[i * 4 + 2] = Math.round((nrm.getZ(i) * 0.5 + 0.5) * 255);
      texels[i * 4 + 3] = Math.round(slope[i] * 255);
    }
  }
  const s = geo.boundingSphere!;
  return {
    position: pos.array as Float32Array<ArrayBuffer>, normal: nrm.array as Float32Array<ArrayBuffer>, index: geo.index!.array as Uint32Array<ArrayBuffer>,
    slope, land, sphere: [s.center.x, s.center.y, s.center.z, s.radius], texels,
  };
}

/** Metres to the nearest asphalt's edge (half floats, `far` away from it), in texels round (cx, cz). */
function road({ res, half, far, cx, cz }: RoadJob): Uint16Array<ArrayBuffer> {
  const data = new Uint16Array(res * res).fill(DataUtils.toHalfFloat(far)), cell = (half * 2) / res, done = new Uint8Array(res * res);
  const mark = (px: number, pz: number, reach: number): void => {
    const i0 = Math.floor((px - cx + half) / cell), j0 = Math.floor((pz - cz + half) / cell), r = Math.ceil(reach / cell);
    if (i0 < -r || j0 < -r || i0 > res + r || j0 > res + r) return;
    for (let j = Math.max(0, j0 - r); j <= Math.min(res - 1, j0 + r); j++)
      for (let i = Math.max(0, i0 - r); i <= Math.min(res - 1, i0 + r); i++) {
        const k = j * res + i;
        if (done[k]) continue;
        done[k] = 1;
        data[k] = DataUtils.toHalfFloat(Math.min(far, roadDistance((i + 0.5) * cell - half + cx, (j + 0.5) * cell - half + cz)));
      }
  };
  for (let s = 0; s < POINTS; s++) { const [x, , z] = lineAt(s); mark(x, z, far + 8); }
  for (const st of course.streets) for (let k = 0; k < st.p.length; k += 2) mark(st.p[k], st.p[k + 1], far + st.w / 2 + 3);
  return data;
}

/** The canopy cover (cover.ts), its alpha the ground where less grass grows (town) or none (water). */
function cover(job: CoverMapJob): Uint8Array<ArrayBuffer> {
  const data = coverPixels(job), { N, extent, cx, cz } = job, cell = (extent * 2) / N, land = new Uint8Array(4);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      landAt((i + 0.5) * cell - extent + cx, (j + 0.5) * cell - extent + cz, land, 0);
      data[(j * N + i) * 4 + 3] = Math.min(255, land[1] * 0.6 + land[3]);
    }
  return data;
}

const scope = self as unknown as { onmessage: (e: MessageEvent<{ course: CourseData } | { id: number; job: Job }>) => void; postMessage(m: WorkerReply, t?: Transferable[]): void };
scope.onmessage = ({ data }) => {
  if ('course' in data) return setCourse(data.course);
  const { id, job } = data;
  try {
    if (job.kind === 'plant') {
      const r = plantTile(job.cfg, job.tx, job.tz);
      return scope.postMessage({ id, result: r }, [r.trees.buffer, r.bushes.buffer]);
    }
    if (job.kind === 'grid') {
      const g = grid(job);
      return scope.postMessage({ id, result: g }, [g.position.buffer, g.normal.buffer, g.index.buffer, g.slope.buffer, g.land.buffer, ...(g.texels ? [g.texels.buffer] : [])]);
    }
    const r = job.kind === 'cover' ? cover(job) : road(job);
    scope.postMessage({ id, result: r }, [r.buffer]);
  } catch (err) {
    scope.postMessage({ id, error: String(err instanceof Error ? (err.stack ?? err) : err) });
  }
};
