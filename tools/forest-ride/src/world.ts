// The country round the rider: a square of detailed ground with its forest, made in a pool of workers (world-worker.ts) and
// made again further on as the ride goes, so a course can be any length. World coordinates stay the course's own; only the
// square's middle moves, in whole TILEs, so the vertices and plants two squares share are the same ones and nothing jumps.
import type { CourseData } from './course-file.ts';
import { setCourse } from './course.ts';
import { TILE, forestTiles, type PlantConfig, type TilePlants } from './planting.ts';
import type { CoverMapJob, GridData, Job, JobResult, WorkerReply } from './world-worker.ts';
import { VARIANTS, isBush } from './trees.ts';
import { workerError } from './worker-error.ts';

const params = new URLSearchParams(location.search);
export const SQUARE = 4096; // m: the detailed square's side
export const SEGMENTS = 1024; // its cells a side
const SKIRT = 13; // the skirt's side in squares (odd: the square sits in its middle), 53 km
export const COVER = { res: 1024, extent: SQUARE / 2 }; // the canopy cover map (texels a side, m from its middle to its edge)
export const ROADS = { res: 2048, half: SQUARE / 2, far: 8 }; // the road's distance map (2 m texels)
/** The most plants a square may hold: the GPU's buffers are made for this many. */
export const MAX_PLANTS = 420000;

/** The plants: `a` = (x, y, z, scale), `b` = (cos, sin of the rotation, type, wind phase + autumn: src/autumn.ts), trees first. */
export interface Plants { a: Float32Array<ArrayBuffer>; b: Float32Array<ArrayBuffer>; trees: number }
/** Everything made for one square. */
export interface Square { cx: number; cz: number; near: GridData; far: GridData; plants: Plants; cover: Uint8Array<ArrayBuffer>; roads: Uint16Array<ArrayBuffer>; ms: number }

const of = (f: (i: number) => boolean): number[] => VARIANTS.map((_, i) => (f(i) ? i : -1)).filter((i) => i >= 0);
const bush = (i: number): boolean => isBush(VARIANTS[i]), pine = (i: number): boolean => VARIANTS[i].preset.startsWith('Pine');
const PLANTS: PlantConfig = {
  pine: of((i) => pine(i) && !bush(i)), leaf: of((i) => !pine(i) && !bush(i)),
  bushEvergreen: of((i) => bush(i) && VARIANTS[i].leaf === 'pine'), bushLeafy: of((i) => bush(i) && VARIANTS[i].leaf !== 'pine'),
  treeShare: Number(params.get('trees') ?? 1), bushShare: Number(params.get('bushes') ?? (matchMedia('(pointer: coarse)').matches ? 0.4 : 1)),
};

interface Waiting { job: Job; transfer: Transferable[]; resolve: (r: never) => void; reject: (e: Error) => void }

export class World {
  private readonly idle: Worker[] = [];
  private readonly queue: { id: number; w: Waiting }[] = [];
  private readonly sent = new Map<number, Waiting>();
  private ids = 0;
  /** The square on screen (its middle), and the one being made. */
  cx = 0;
  cz = 0;
  busy = false;
  /** How long the last square took to make (ms). */
  lastMs = 0;
  /** Puts a new square on screen, a step a frame (webgpu-start.ts). */
  show: ((s: Square) => (() => void)[]) | null = null;
  private steps: (() => void)[] = [];

  constructor(course: CourseData) {
    setCourse(course);
    // (one core left for the page; while riding the pool works in short jobs)
    const n = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./world-worker.ts', import.meta.url), { type: 'module' });
      w.postMessage({ course });
      w.onmessage = (e: MessageEvent<WorkerReply>) => {
        const done = this.sent.get(e.data.id)!;
        this.sent.delete(e.data.id);
        this.idle.push(w);
        this.next();
        if ('error' in e.data) done.reject(new Error(e.data.error));
        else done.resolve(e.data.result as never);
      };
      w.onerror = (e) => {
        for (const s of this.sent.values()) s.reject(workerError('world-worker', e));
        this.sent.clear();
      };
      this.idle.push(w);
    }
  }
  private next(): void {
    while (this.idle.length && this.queue.length) {
      const { id, w } = this.queue.shift()!;
      this.sent.set(id, w);
      this.idle.pop()!.postMessage({ id, job: w.job }, w.transfer);
    }
  }
  private run<J extends Job>(job: J, transfer: Transferable[] = []): Promise<JobResult<J>> {
    return new Promise((resolve, reject) => {
      this.queue.push({ id: ++this.ids, w: { job, transfer, resolve: resolve as (r: never) => void, reject } });
      this.next();
    });
  }

  /** The square's middle for a place: on whole tiles. */
  static middle(x: number, z: number): [number, number] {
    return [Math.round(x / TILE) * TILE, Math.round(z / TILE) * TILE];
  }

  /** Makes the square round (cx, cz). */
  async make(cx: number, cz: number): Promise<Square> {
    const t0 = performance.now(), at = { cx, cz };
    const near = this.run({ kind: 'grid', size: SQUARE, seg: SEGMENTS, lowerInside: 0, detail: true, ...at });
    const far = this.run({ kind: 'grid', size: SQUARE * SKIRT, seg: 48 * SKIRT, lowerInside: SQUARE / 2, detail: false, ...at });
    const roads = this.run({ kind: 'road', ...ROADS, ...at });
    const planted = Promise.all(forestTiles(cx, cz).map(([tx, tz]) => this.run({ kind: 'plant', cfg: PLANTS, tx, tz })));
    const done = Promise.all([near, far, roads, planted]);
    const plants = gather(await planted.catch((e) => done.then(() => Promise.reject(e))));
    const a = plants.a.slice(0, plants.trees * 4), b = plants.b.slice(0, plants.trees * 4); // (copies: the forest keeps its own)
    const job: CoverMapJob = {
      kind: 'cover', a, b, kinds: VARIANTS.map((v) => (isBush(v) ? 0 : v.leaf === 'pine' ? 2 : 1)), N: COVER.res, extent: COVER.extent,
      crown: Number(params.get('crown') ?? 100), statue: 0, ...at, // (~60 m² of shade per tree)
    };
    const [cover, [n, f, r]] = await Promise.all([this.run(job, [a.buffer, b.buffer]), done]);
    return { ...at, near: n, far: f, plants, cover, roads: r, ms: performance.now() - t0 };
  }

  /** Off the square by this much (m), the ride has to wait for the next one. */
  outside(x: number, z: number): boolean {
    return Math.max(Math.abs(x - this.cx), Math.abs(z - this.cz)) > SQUARE / 2 - 700;
  }

  /**
   * Per frame: keeps the square ahead of the rider at (x, z), who will be at (ax, az) in a while. Far enough from the middle,
   * the next square is made and then shown a step a frame.
   */
  update(x: number, z: number, ax: number, az: number): void {
    this.steps.shift()?.();
    if (this.busy || this.steps.length || !this.show) return;
    if (Math.max(Math.abs(x - this.cx), Math.abs(z - this.cz)) < 560 && !this.outside(ax, az)) return;
    const [cx, cz] = this.outside(x, z) ? World.middle(x, z) : World.middle(ax, az);
    if (cx === this.cx && cz === this.cz) return;
    this.busy = true;
    this.make(cx, cz).then((s) => {
      this.lastMs = s.ms;
      this.steps = [...this.show!(s), () => { this.cx = cx; this.cz = cz; this.busy = false; }];
    }, (e) => { this.busy = false; console.error(e); });
  }
}

/** The tiles' plants in one pair of arrays: the trees, then the bushes, as many as fit. */
function gather(tiles: TilePlants[]): Plants {
  const count = (k: 'trees' | 'bushes'): number => tiles.reduce((n, t) => n + t[k].length / 8, 0);
  const trees = Math.min(MAX_PLANTS, count('trees')), total = Math.min(MAX_PLANTS, trees + count('bushes'));
  const a = new Float32Array(total * 4), b = new Float32Array(total * 4);
  let o = 0;
  for (const kind of ['trees', 'bushes'] as const)
    for (const t of tiles) {
      const src = t[kind];
      for (let i = 0; i < src.length && o < total * 4; i += 8, o += 4) {
        a[o] = src[i]; a[o + 1] = src[i + 1]; a[o + 2] = src[i + 2]; a[o + 3] = src[i + 3];
        b[o] = src[i + 4]; b[o + 1] = src[i + 5]; b[o + 2] = src[i + 6]; b[o + 3] = src[i + 7];
      }
    }
  return { a, b, trees };
}
