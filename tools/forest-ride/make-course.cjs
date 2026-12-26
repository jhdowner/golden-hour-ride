// Writes public/courses/<id>.bin from the ride's own course files, for this page's world (src/course-file.ts reads it):
//   node make-course.cjs patios|hawkhill|choachi [assets folder]
// The course's ground, land cover and the country beyond, the road at 5 m steps, the buildings and city streets. The assets
// must hold build_scenery.py's land cover and far country (all three do; make them again with tools/build_scenery.py).
const fs = require('fs'), path = require('path'), zlib = require('zlib');
global.window = {};
const id = process.argv[2], assets = path.resolve(process.argv[3] || path.join(__dirname, '../../assets'));
require(path.join(assets, `${id}.js`)); require(path.join(assets, `${id}_osm.js`));
const r = window.RIDE_COURSES[id], o = r.osm, w = r.cells + 1, c = r.size / r.cells, half = r.size / 2;
if (!o.cover || !o.far) throw new Error(`${id}_osm.js has no land cover or far country: run tools/build_scenery.py ${id} first`);
if (o.snap && o.snap.length === r.road.length * 2) r.road.forEach((p, i) => { p[0] += o.snap[2 * i]; p[2] += o.snap[2 * i + 1]; });
const u16 = (s) => { const b = Buffer.from(s, 'base64'); return new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const h = Float32Array.from(u16(r.dem), (v) => r.demMin + (v / 65535) * (r.demMax - r.demMin));
const cover = Buffer.from(o.cover, 'base64'), coverI = (i) => (cover[i >> 1] >> ((i & 1) * 4)) & 15;
const cell = (x, z) => { const i = Math.round((x + half) / c), j = Math.round((z + half) / c); return i < 0 || j < 0 || i >= w || j >= w ? -1 : j * w + i; };
const coverAt = (x, z) => { const k = cell(x, z); return k < 0 ? 0 : coverI(k); };
const demAt = (x, z) => { const fx = Math.min(w - 1.001, Math.max(0, (x + half) / c)), fz = Math.min(w - 1.001, Math.max(0, (z + half) / c)), i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * w + i; return (h[k] * (1 - u) + h[k + 1] * u) * (1 - v) + (h[k + w] * (1 - u) + h[k + w + 1] * u) * v; };

// The satellite measures roofs, not the ground between them: in town the bumps up to a block wide are taken off (the lowest
// within 50 m, then the highest of those, then smoothed), so the streets lie on the ground.
const inTown = (r, f, a) => { const out = new Float32Array(a.length), tmp = new Float32Array(a.length); for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) { let v = a[j * w + i]; for (let q = Math.max(0, i - r); q <= Math.min(w - 1, i + r); q++) v = f(v, a[j * w + q]); tmp[j * w + i] = v; } for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) { let v = tmp[j * w + i]; for (let q = Math.max(0, j - r); q <= Math.min(w - 1, j + r); q++) v = f(v, tmp[q * w + i]); out[j * w + i] = v; } return out; };
const mean = (r, a) => { const out = new Float32Array(a.length), tmp = new Float32Array(a.length); for (const [src, dst, di, dj] of [[a, tmp, 1, 0], [tmp, out, 0, 1]]) for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) { let s = 0, m = 0; for (let q = -r; q <= r; q++) { const x = i + q * di, y = j + q * dj; if (x >= 0 && y >= 0 && x < w && y < w) (s += src[y * w + x]), m++; } dst[j * w + i] = s / m; } return out; };
{
  const cells = Math.max(2, Math.round(50 / c)), bare = mean(cells, inTown(cells, Math.max, inTown(cells, Math.min, h)));
  const town = mean(cells, Float32Array.from(h, (_, k) => (coverI(k) === 5 ? 1 : 0)));
  for (let k = 0; k < w * w; k++) { const t = Math.min(1, Math.max(0, (town[k] - 0.25) / 0.35)); h[k] += (bare[k] - h[k]) * t; }
}

// In a city the recorded heights and the satellite's can disagree by 10 m: the ground is lifted to the road there, as the ride does.
const built = (x, z) => [[0, 0], [25, 0], [-25, 0], [0, 25], [0, -25]].filter(([a, b]) => coverAt(x + a, z + b) === 5).length >= 2;
const src = r.road.filter((_, i) => i % 2 === 0).filter(([x, , z]) => built(x, z)).map(([x, y, z]) => [x, z, y - demAt(x, z)]).filter((s) => Math.abs(s[2]) > 0.3);
if (src.length) {
  const R = 220, add = new Float32Array(w * w);
  for (let k = 0; k < w * w; k++) { const x = -half + (k % w) * c, z = -half + Math.floor(k / w) * c; let s = 0, ws = 0; for (const [sx, sz, d] of src) { const q = ((sx - x) ** 2 + (sz - z) ** 2) / (R * R); if (q < 9) { const e = Math.exp(-q); s += e * d; ws += e; } } if (ws) add[k] = s / Math.max(ws, 1); }
  for (let k = 0; k < w * w; k++) h[k] += add[k];
}
const SEA = r.demMin < 3; // a course by the sea: the sea bed goes down, the water lies at 0 (src/water.ts)
if (SEA) for (let k = 0; k < w * w; k++) if (h[k] < 1.5 && (coverI(k) === 8 || coverI(k) === 0)) h[k] = -14;

const local = (la, ln) => [(ln - r.latlon[1]) * r.k[0], -(la - r.latlon[0]) * r.k[1]];
// the Golden Gate Bridge (its shores and towers, from the map), seen from Hawk Hill's road; the satellite's heights hold its deck: water there
const bridge = id === 'hawkhill' ? { south: local(37.8080, -122.4748), towerS: local(37.8142, -122.4777), towerN: local(37.8254, -122.4793), north: local(37.8302, -122.4800) } : null;
const underBridge = (x, z) => { if (!bridge) return false; const [ax, az] = bridge.towerS, ex = bridge.towerN[0] - ax, ez = bridge.towerN[1] - az, L = Math.hypot(ex, ez), t = ((x - ax) * ex + (z - az) * ez) / L, d = Math.abs((x - ax) * ez - (z - az) * ex) / L; return d < 70 && t > -250 && t < L - 40; };
if (bridge) for (let k = 0; k < w * w; k++) if (underBridge(-half + (k % w) * c, -half + Math.floor(k / w) * c)) { h[k] = -14; const s = (k & 1) * 4; cover[k >> 1] = (cover[k >> 1] & ~(15 << s)) | (8 << s); }

// the road: 5 m steps (Catmull-Rom), heights smoothed over ~60 m
const loop = !r.open, R = loop ? [...r.road, r.road[0]] : r.road, pts = [], K = R.length - 1;
const at = (i) => loop ? R[((i % K) + K) % K] : R[Math.max(0, Math.min(K, i))];
for (let i = 0; i < K; i++) { const p = [at(i - 1), at(i), at(i + 1), at(i + 2)]; for (let k = 0; k < 8; k++) { const t = k / 8; pts.push([0, 1, 2].map((a) => 0.5 * (2 * p[1][a] + (p[2][a] - p[0][a]) * t + (2 * p[0][a] - 5 * p[1][a] + 4 * p[2][a] - p[3][a]) * t * t + (3 * p[1][a] - p[0][a] - 3 * p[2][a] + p[3][a]) * t ** 3))); } }
pts.push(at(K));
const S = [0]; for (let i = 1; i < pts.length; i++) S.push(S[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]));
const N = Math.round(S.at(-1) / 5) + 1, step = S.at(-1) / (N - 1); let road = [], j = 0;
for (let i = 0; i < N; i++) { const s = Math.min(S.at(-1), i * step); while (j < S.length - 2 && S[j + 1] < s) j++; const t = (s - S[j]) / Math.max(1e-6, S[j + 1] - S[j]); road.push([0, 1, 2].map((a) => pts[j][a] + (pts[j + 1][a] - pts[j][a]) * t)); }
const pick = (i) => loop ? road[((i % (N - 1)) + N - 1) % (N - 1)] : road[i];
const smooth = (a, n) => road.map((_, i) => { let q = 0, m = 0; for (let k = -n; k <= n; k++) { const p = pick(i + k); if (p) { const ww = n + 1 - Math.abs(k); q += p[a] * ww; m += ww; } } return q / m; });
const [xs, ys, zs] = [smooth(0, 2), smooth(1, 10), smooth(2, 2)];
const line = new Float32Array(N * 3), wide = new Float32Array(N);
const median = ((o.city && o.city.spans) || []).filter((s) => s[2] === 2); // the bike path between two carriageways
for (let i = 0; i < N; i++) { line.set([xs[i], ys[i], zs[i]], i * 3); wide[i] = median.some(([a, b]) => i * step >= a && i * step <= b) ? 1.5 : 3.5; }

// A mapped street that is the ride's own road, or runs into it, is cut away there: two ribbons on one another would show both paints.
const onRide = (x, z, dx, dz) => { let best = 1e9, bi = 0; for (let i = 0; i < N; i++) { const d = (line[i * 3] - x) ** 2 + (line[i * 3 + 2] - z) ** 2; if (d < best) (best = d), (bi = i); } best = Math.sqrt(best); const a = Math.max(0, bi - 1), b = Math.min(N - 1, bi + 1), ex = line[b * 3] - line[a * 3], ez = line[b * 3 + 2] - line[a * 3 + 2], along = Math.abs((ex * dx + ez * dz) / ((Math.hypot(ex, ez) || 1) * (Math.hypot(dx, dz) || 1))); return wide[bi] < 2 ? best < 1.5 : best < (along > 0.75 ? 9 : 4.5); };
const streets = [];
for (const st of o.streets || []) {
  let run = []; const end = () => { if (run.length >= 6) streets.push({ ...st, p: run }); run = []; };
  for (let k = 0; k < st.p.length; k += 2) { const q = k + 2 < st.p.length ? k + 2 : k, e = k ? k - 2 : k; if (onRide(st.p[k], st.p[k + 1], st.p[q] - st.p[e], st.p[q + 1] - st.p[e + 1])) end(); else run.push(st.p[k], st.p[k + 1]); }
  end();
}

let lo = Infinity, hi = -Infinity; for (const v of h) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
const near = Uint16Array.from(h, (v) => Math.round(((v - lo) / (hi - lo)) * 65535));
const f = o.far, fc = Buffer.from(f.cover, 'base64'), fq = u16(f.dem);
let fh = Float32Array.from(fq, (v) => f.demMin + (v / 65535) * (f.demMax - f.demMin));
if (SEA) fh = fh.map((v, k) => { const cl = (fc[k >> 1] >> ((k & 1) * 4)) & 15; return v < 1.5 && (cl === 8 || cl === 0) ? -14 : v; });
let flo = Infinity, fhi = -Infinity; for (const v of fh) { flo = Math.min(flo, v); fhi = Math.max(fhi, v); }
const farQ = Uint16Array.from(fh, (v) => Math.round(((v - flo) / (fhi - flo)) * 65535));

const head = {
  id, name: r.name, loop, laps: r.laps || 1, step, sea: SEA, base: SEA ? 0 : Math.floor(Math.min(...ys)) - 10,
  near: { n: w, half, step: c, lo, hi }, far: { n: f.cells + 1, half: f.size / 2, step: f.size / f.cells, lo: flo, hi: fhi },
  streets, town: o.town || '',
  bridge,
  parts: {},
};
const parts = { near, cover, far: farQ, farCover: fc, line, wide, buildings: Buffer.from(o.bpack || '', 'base64') };
const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength); let off = 0; const out = [];
for (const [k, a] of Object.entries(parts)) { const b = bytes(a); head.parts[k] = [off, b.length]; const pad = (4 - (b.length % 4)) % 4; out.push(b, Buffer.alloc(pad)); off += b.length + pad; }
let json = Buffer.from(JSON.stringify(head)); json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
const len = Buffer.alloc(4); len.writeUInt32LE(json.length);
const dir = path.join(__dirname, 'public/courses'); fs.mkdirSync(dir, { recursive: true });
const gz = zlib.gzipSync(Buffer.concat([len, json, ...out]), { level: 9 });
fs.writeFileSync(path.join(dir, `${id}.bin`), gz);
console.log(id, `${((N - 1) * step / 1000).toFixed(1)} km`, 'points', N, 'base', head.base, 'heights', lo.toFixed(0), hi.toFixed(0), 'lifted', src.length, 'buildings', parts.buildings.length / 8, 'streets', head.streets.length, 'file', (gz.length / 1e6).toFixed(2), 'MB');
