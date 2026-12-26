// The course being ridden: its ground, land cover, road and streets (course-file.ts), in plain TypeScript, shared by the
// page and its workers. Each calls `setCourse` once before anything else here. World metres round the course's middle,
// y = 0 at the course's base height; north is -z.
import type { CourseData } from './course-file.ts';
import { smoothstep } from './noise.ts';

export let course: CourseData;
let line: Float32Array, wide: Float32Array;
/** Points of the road's line. */
export let POINTS = 0;

const CELL = 64, REACH = 50;
let roads = new Map<number, number[]>(), streets = new Map<number, number[]>(), streetSegs: number[] = [];
const key = (i: number, j: number): number => (i + 512) * 1024 + j + 512;
function index(map: Map<number, number[]>, s: number, ax: number, az: number, bx: number, bz: number, reach: number): void {
  for (let i = Math.floor((Math.min(ax, bx) - reach) / CELL); i <= Math.floor((Math.max(ax, bx) + reach) / CELL); i++)
    for (let j = Math.floor((Math.min(az, bz) - reach) / CELL); j <= Math.floor((Math.max(az, bz) + reach) / CELL); j++) {
      const k = key(i, j), list = map.get(k);
      if (list) list.push(s);
      else map.set(k, [s]);
    }
}

export function setCourse(c: CourseData): void {
  course = c;
  line = c.line;
  wide = c.wide;
  POINTS = wide.length;
  // the segments by 64 m cell, each in every cell within reach of it: planting and the terrain ask millions of times
  roads = new Map();
  for (let s = 0; s + 1 < POINTS; s++) index(roads, s, line[s * 3], line[s * 3 + 2], line[s * 3 + 3], line[s * 3 + 5], REACH);
  markBuildings();
  streets = new Map();
  streetSegs = [];
  for (const st of c.streets)
    for (let k = 0; k + 3 < st.p.length; k += 2) {
      index(streets, streetSegs.length, st.p[k], st.p[k + 1], st.p[k + 2], st.p[k + 3], 20);
      streetSegs.push(st.p[k], st.p[k + 1], st.p[k + 2], st.p[k + 3], st.w / 2);
    }
}

/** Where buildings stand, in 8 m cells (a bit each): nothing is planted there. */
let built = new Uint8Array(0), builtN = 0;
function markBuildings(): void {
  const half = course.near.half, b = course.buildings, dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  builtN = Math.ceil((half * 2) / 8);
  built = new Uint8Array((builtN * builtN + 7) >> 3);
  for (let o = 0; o + 8 <= b.length; o += 8) {
    const x = dv.getInt16(o, true) / 2 + half, z = dv.getInt16(o + 2, true) / 2 + half, r = Math.max(b[o + 4], b[o + 5]) / 4 + 2;
    for (let j = Math.max(0, Math.floor((z - r) / 8)); j <= Math.min(builtN - 1, Math.floor((z + r) / 8)); j++)
      for (let i = Math.max(0, Math.floor((x - r) / 8)); i <= Math.min(builtN - 1, Math.floor((x + r) / 8)); i++) { const k = j * builtN + i; built[k >> 3] |= 1 << (k & 7); }
  }
}
export function onBuilding(x: number, z: number): boolean {
  const i = Math.floor((x + course.near.half) / 8), j = Math.floor((z + course.near.half) / 8);
  if (i < 0 || j < 0 || i >= builtN || j >= builtN) return false;
  const k = j * builtN + i;
  return ((built[k >> 3] >> (k & 7)) & 1) === 1;
}

/** The road's centre line at point `i` (a loop goes round), y from the course's base. */
export function lineAt(i: number): [number, number, number] {
  const n = POINTS - 1, k = (course.loop ? ((i % n) + n) % n : Math.min(n, Math.max(0, i))) * 3;
  return [line[k], line[k + 1] - course.base, line[k + 2]];
}
export const halfWidthAt = (i: number): number => wide[Math.min(POINTS - 1, Math.max(0, i))];
/** The course's length (m; one lap). */
export const lengthOf = (): number => (POINTS - 1) * course.step;

const grid = (a: Uint16Array, n: number, fx: number, fz: number): number => {
  const x = Math.min(n - 1.001, Math.max(0, fx)), z = Math.min(n - 1.001, Math.max(0, fz));
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j, k = j * n + i;
  return (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + n] * (1 - u) + a[k + n + 1] * u) * v;
};
/** The surveyed ground, the road not cut in: the course's own heights, the far country's beyond, blended at the edge. */
function groundAt(x: number, z: number): number {
  const a = course.near, b = course.far, t = smoothstep(Math.max(Math.abs(x), Math.abs(z)), a.half - 400, a.half - 20);
  const p = t < 1 ? a.lo + (grid(course.heights, a.n, (x + a.half) / a.step, (z + a.half) / a.step) / 65535) * (a.hi - a.lo) : 0;
  const q = t > 0 ? b.lo + (grid(course.farHeights, b.n, (x + b.half) / b.step, (z + b.half) / b.step) / 65535) * (b.hi - b.lo) : 0;
  return p + (q - p) * t - course.base;
}

/** Land cover class at (x, z) (ESA WorldCover: 1 trees, 2 shrubs, 3 grass, 4 crops, 5 built-up, 6 bare, 7 snow, 8 water, 9 wetland; 0 none). */
export function coverAt(x: number, z: number): number {
  const inside = Math.max(Math.abs(x), Math.abs(z)) < course.near.half, g = inside ? course.near : course.far, a = inside ? course.cover : course.farCover;
  const i = Math.round((x + g.half) / g.step), j = Math.round((z + g.half) / g.step);
  if (i < 0 || j < 0 || i >= g.n || j >= g.n) return 0;
  const k = j * g.n + i;
  return (a[k >> 1] >> ((k & 1) * 4)) & 15;
}
/** On the planted strip between a city's carriageways, where the bike path runs. */
export function inMedian(x: number, z: number): boolean {
  const r = nearRoad(x, z);
  return r.half < 2 && r.d < 12;
}
/** The shares of woodland, town, fields or bare soil, and water round (x, z), for the ground's colour. */
export function landAt(x: number, z: number, out: Uint8Array, o: number): void {
  let wood = 0, town = 0, field = 0, water = 0;
  for (let k = 0; k < 5; k++) {
    const c = coverAt(x + (k === 1 ? 12 : k === 2 ? -12 : 0), z + (k === 3 ? 12 : k === 4 ? -12 : 0));
    if (c === 1 || c === 10) wood += 51;
    else if (c === 2) wood += 22;
    else if (c === 5) town += 51;
    else if (c === 4 || c === 6) field += 51;
    else if (c === 8) water += 51;
  }
  if (town && inMedian(x, z)) town = 0;
  out[o] = wood; out[o + 1] = town; out[o + 2] = field; out[o + 3] = water;
}

export interface Near { d: number; y: number; half: number }
/** The nearest point of the road's centre line: its distance (m; REACH when further), the road's height and half width there. */
export function nearRoad(x: number, z: number): Near {
  let d2 = REACH * REACH, half = 3.5, sum = 0, w = 0;
  const list = roads.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (list)
    for (const s of list) {
      const o = s * 3, ax = line[o], az = line[o + 2], ex = line[o + 3] - ax, ez = line[o + 5] - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
      const q = (x - ax - ex * t) ** 2 + (z - az - ez * t) ** 2;
      if (q < d2) (d2 = q), (half = wide[s]);
      // (the height is weighted steeply to the nearest: between two legs of a hairpin the bank runs from one to the other)
      const k = 1 / (q + 0.5) ** 3;
      sum += k * (line[o + 1] + (line[o + 4] - line[o + 1]) * t);
      w += k;
    }
  return { d: Math.sqrt(d2), y: w ? sum / w - course.base : 0, half };
}
/** Metres from (x, z) to the nearest asphalt's edge, the ride's road or a street, negative on it. */
export function roadDistance(x: number, z: number): number {
  const r = nearRoad(x, z);
  let d = r.d - r.half;
  const list = streets.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (list)
    for (const s of list) {
      const ax = streetSegs[s], az = streetSegs[s + 1], ex = streetSegs[s + 2] - ax, ez = streetSegs[s + 3] - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
      d = Math.min(d, Math.hypot(x - ax - ex * t, z - az - ez * t) - streetSegs[s + 4]);
    }
  return d;
}

const BENCH = 9; // m from the centre line: flat (over two terrain cells past the asphalt), then a bank to the ground
/** Terrain height at (x, z), with the road's bench cut into the hillside. */
export function heightAt(x: number, z: number): number {
  const g = groundAt(x, z), r = nearRoad(x, z);
  if (r.d >= REACH) return g;
  return r.y - 0.14 + (g - r.y + 0.14) * smoothstep(r.d, BENCH, REACH - 4);
}
