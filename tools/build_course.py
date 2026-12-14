"""Builds a ride course from a GPX file: assets/<id>.js (road line and terrain heights) and assets/<id>_osm.js (woodland).

Road:    the GPX track, resampled every 5 m, with its own elevations smoothed (a barometric recording beats a 30 m DEM).
Terrain: Copernicus GLO-30 DEM (ESA, free to use with attribution), read from the public AWS bucket.
Woods:   ESA WorldCover 10 m 2021 land cover, tree cover class (CC BY 4.0).

  python3 tools/build_course.py courses/choachi.gpx choachi --name "Choachí full circle" --cell 20
  python3 tools/build_course.py courses/hawk-hill.gpx hawkhill --name "Hawk Hill" --loop-tail     # keep only the loop at the end

Options:
  --cell M        terrain cell size in metres (10 for short courses, 20 for long ones)
  --loop-tail     the track ends near a point it passed earlier: keep only that closing loop
  --open          a point-to-point course: the ride finishes at the end of the track
  --margin M      terrain around the road, metres (default 1300)
Needs: numpy, rasterio.
"""
import argparse, base64, json, math, os, sys, urllib.request
import xml.etree.ElementTree as ET
import numpy as np
import rasterio
from rasterio.windows import from_bounds

ap = argparse.ArgumentParser()
ap.add_argument('gpx'); ap.add_argument('id'); ap.add_argument('--name', required=True)
ap.add_argument('--cell', type=float, default=10); ap.add_argument('--margin', type=float, default=1300)
ap.add_argument('--loop-tail', action='store_true'); ap.add_argument('--laps', type=int, default=0); ap.add_argument('--open', action='store_true')
ap.add_argument('--cache', default='tools/.cache'); ap.add_argument('--trim', type=float, default=0, help='metres to drop from each end')
a = ap.parse_args()
os.makedirs(a.cache, exist_ok=True)
R = 6371000.0

# ---- the track
root = ET.parse(a.gpx).getroot()
pts = []
for p in root.iter():
    if p.tag.endswith('trkpt') or p.tag.endswith('rtept'):
        e = next((c for c in p if c.tag.endswith('ele')), None)
        pts.append((float(p.get('lat')), float(p.get('lon')), float(e.text) if e is not None else float('nan')))
pts = np.array(pts)
lat0, lon0 = (pts[:, 0].min() + pts[:, 0].max()) / 2, (pts[:, 1].min() + pts[:, 1].max()) / 2
kx, kz = math.radians(1) * R * math.cos(math.radians(lat0)), math.radians(1) * R
toXZ = lambda la, lo: ((lo - lon0) * kx, -(la - lat0) * kz)          # x east, z south, metres
X, Z = toXZ(pts[:, 0], pts[:, 1]); E = pts[:, 2]

if a.loop_tail:                       # keep the loop the track closes at its end
    d = np.hypot(X - X[-1], Z - Z[-1]); seg = np.r_[0, np.cumsum(np.hypot(np.diff(X), np.diff(Z)))]
    cand = np.where(seg < seg[-1] - 1500)[0]
    i = cand[np.argmin(d[cand])]
    print('loop: starts %.0f m into the track, %.0f m from its end' % (seg[i], d[i]))
    X, Z, E = X[i:], Z[i:], E[i:]

# A loop that leaves and comes home along the same road (a spur to the rider's door): cut the shared part off both ends,
# so the loop closes where the two directions part and the course never shows where the rider lives.
if not a.open:
    seg = np.r_[0, np.cumsum(np.hypot(np.diff(X), np.diff(Z)))]
    cut = 0
    for d in np.arange(0, seg[-1] / 3, 20):
        i, j = np.searchsorted(seg, d), np.searchsorted(seg, seg[-1] - d)
        if math.hypot(X[i] - X[j], Z[i] - Z[j]) > 40: break
        cut = d
    if cut > 0:
        i, j = np.searchsorted(seg, cut), np.searchsorted(seg, seg[-1] - cut)
        print('spur: %.0f m shared by the way out and home, cut from both ends' % cut)
        X, Z, E = X[i:j + 1], Z[i:j + 1], E[i:j + 1]
if a.trim:                            # keep the very start and finish of a point-to-point ride private
    seg = np.r_[0, np.cumsum(np.hypot(np.diff(X), np.diff(Z)))]
    i, j = np.searchsorted(seg, a.trim), np.searchsorted(seg, seg[-1] - a.trim)
    X, Z, E = X[i:j + 1], Z[i:j + 1], E[i:j + 1]

# resample every 5 m
seg = np.r_[0, np.cumsum(np.hypot(np.diff(X), np.diff(Z)))]
keep = np.r_[True, np.diff(seg) > 0.01]; X, Z, E, seg = X[keep], Z[keep], E[keep], seg[keep]
STEP = 5.0
s = np.arange(0, seg[-1], STEP)
X, Z, E = np.interp(s, seg, X), np.interp(s, seg, Z), np.interp(s, seg, E)
if np.isnan(E).any(): sys.exit('the GPX has points without elevation')

# robust smoothing of the heights: median over 25 m, then three passes of a 45 m moving average
def movavg(v, n):
    k = np.ones(n) / n; pad = np.r_[np.full(n // 2, v[0]), v, np.full(n // 2, v[-1])]
    return np.convolve(pad, k, 'valid')[:len(v)]
med = np.array([np.median(E[max(0, i - 2): i + 3]) for i in range(len(E))])
for _ in range(3): med = movavg(med, 9)
E = med
g = np.diff(E[::4]) / (STEP * 4) * 100
print('road: %.1f km, %d m to %d m, climb %d m, steepest up %.1f%%, down %.1f%%' % (s[-1] / 1000, E.min(), E.max(), np.clip(np.diff(E), 0, None).sum(), g.max(), g.min()))
print('gap between ends: %.0f m' % math.hypot(X[0] - X[-1], Z[0] - Z[-1]))

# ---- terrain: Copernicus GLO-30
cx, cz = (X.min() + X.max()) / 2, (Z.min() + Z.max()) / 2
size = math.ceil((max(X.max() - X.min(), Z.max() - Z.min()) + 2 * a.margin) / 200) * 200
cells = int(round(size / a.cell)); size = cells * a.cell
X, Z = X - cx, Z - cz                                  # centre the course on the terrain square
lon0 += cx / kx; lat0 -= cz / kz
gx = np.linspace(-size / 2, size / 2, cells + 1)
LON = lon0 + gx / kx                                   # columns, west to east
LAT = lat0 - gx / kz                                   # rows, north to south (row 0 is local z = -size/2)

def fetch(url, name):
    path = os.path.join(a.cache, name)
    if not os.path.exists(path):
        print('  downloading', name)
        with urllib.request.urlopen(url, timeout=300) as r, open(path, 'wb') as f: f.write(r.read())
    return path

def tile_name(la, lo):
    ns, ew = ('N' if la >= 0 else 'S'), ('E' if lo >= 0 else 'W')
    return 'Copernicus_DSM_COG_10_%s%02d_00_%s%03d_00_DEM' % (ns, abs(math.floor(la)), ew, abs(math.floor(lo)))

dem = np.full((cells + 1, cells + 1), np.nan)
for la in range(math.floor(LAT.min()), math.floor(LAT.max()) + 1):
    for lo in range(math.floor(LON.min()), math.floor(LON.max()) + 1):
        n = tile_name(la, lo)
        try: path = fetch(f'https://copernicus-dem-30m.s3.amazonaws.com/{n}/{n}.tif', n + '.tif')
        except Exception as ex: print('  no DEM tile', n, '(sea?)', ex); continue
        with rasterio.open(path) as r:
            band = r.read(1).astype(np.float64); t = r.transform
            rows = (LAT[:, None] - t.f) / t.e - 0.5; cols = (LON[None, :] - t.c) / t.a - 0.5
            inside = (rows >= -0.5) & (rows < band.shape[0] - 0.5) & (cols >= -0.5) & (cols < band.shape[1] - 0.5) & np.isnan(dem)   # pixel edges, so neighbouring tiles meet
            rr, cc = np.broadcast_to(rows, inside.shape)[inside], np.broadcast_to(cols, inside.shape)[inside]
            r0, c0 = np.floor(rr).astype(int).clip(0, band.shape[0] - 2), np.floor(cc).astype(int).clip(0, band.shape[1] - 2)
            u, v = (rr - r0).clip(0, 1), (cc - c0).clip(0, 1)
            h = (band[r0, c0] * (1 - u) * (1 - v) + band[r0 + 1, c0] * u * (1 - v) + band[r0, c0 + 1] * (1 - u) * v + band[r0 + 1, c0 + 1] * u * v)
            dem[inside] = h
holes = np.isnan(dem).sum()
dem[np.isnan(dem)] = 0.0                               # no tile means open sea
print('terrain: %d m square, %d cells of %g m, %.0f to %.0f m, no-data %d' % (size, cells, a.cell, dem.min(), dem.max(), holes))
lo_h, hi_h = float(dem.min()), float(dem.max())
q = np.round((dem - lo_h) / max(1e-6, hi_h - lo_h) * 65535).astype('<u2')

# ---- woods: ESA WorldCover, tree cover (class 10), sampled on the terrain grid
woods = np.zeros((cells + 1, cells + 1), bool)
try:
    for la in range(math.floor(LAT.min() / 3) * 3, math.floor(LAT.max() / 3) * 3 + 1, 3):
        for lo in range(math.floor(LON.min() / 3) * 3, math.floor(LON.max() / 3) * 3 + 1, 3):
            n = 'ESA_WorldCover_10m_2021_v200_%s%02d%s%03d_Map.tif' % ('N' if la >= 0 else 'S', abs(la), 'E' if lo >= 0 else 'W', abs(lo))
            with rasterio.open('/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/' + n) as r:
                w = from_bounds(LON.min() - 0.001, LAT.min() - 0.001, LON.max() + 0.001, LAT.max() + 0.001, r.transform).intersection(rasterio.windows.Window(0, 0, r.width, r.height))
                band = r.read(1, window=w); t = r.window_transform(w)
                rows = np.floor((LAT - t.f) / t.e).astype(int); cols = np.floor((LON - t.c) / t.a).astype(int)
                ok_r, ok_c = (rows >= 0) & (rows < band.shape[0]), (cols >= 0) & (cols < band.shape[1])
                sub = band[np.ix_(rows[ok_r], cols[ok_c])] == 10
                woods[np.ix_(ok_r, ok_c)] |= sub
    print('woods: %.0f%% of the terrain' % (woods.mean() * 100))
except Exception as ex: print('  no land cover:', ex)
bits = np.packbits(woods.ravel(), bitorder='little')

# ---- write
road = [[round(float(X[k]), 2), round(float(E[k]), 2), round(float(Z[k]), 2)] for k in range(0, len(X), 3)]
course = {'name': a.name, 'size': size, 'cells': cells, 'proj': 'local', 'latlon': [lat0, lon0], 'k': [kx, kz],
          'demMin': lo_h, 'demMax': hi_h, 'road': road, 'open': bool(a.open), 'laps': a.laps, 'length': round(float(s[-1]), 1),
          'credit': 'Route: rider\'s own GPX. Heights: Copernicus DEM GLO-30 © DLR/Airbus, provided under COPERNICUS by the EU and ESA. Woods: ESA WorldCover 2021 (CC BY 4.0).',
          'dem': base64.b64encode(q.tobytes()).decode()}
osm = {'buildings': [], 'trees': [], 'lines': [], 'woods': base64.b64encode(bits.tobytes()).decode(), 'credit': ''}
os.makedirs('assets', exist_ok=True)
open(f'assets/{a.id}.js', 'w').write('window.RIDE_COURSES = window.RIDE_COURSES || {};\nwindow.RIDE_COURSES[%s] = %s;\n' % (json.dumps(a.id), json.dumps(course)))
open(f'assets/{a.id}_osm.js', 'w').write('window.RIDE_COURSES[%s].osm = %s;\n' % (json.dumps(a.id), json.dumps(osm)))
print('wrote assets/%s.js (%d KB, %d road points) and assets/%s_osm.js' % (a.id, os.path.getsize(f'assets/{a.id}.js') // 1024, len(road), a.id))
