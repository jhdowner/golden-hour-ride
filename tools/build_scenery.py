"""Dresses a course built by build_course.py with the land as it is today: rewrites assets/<id>_osm.js.

  python3 tools/build_scenery.py patios --flora andean --low-past 1200

What it adds (all open data):
  cover      ESA WorldCover 10 m 2021 land cover class at every terrain point: trees, shrubs, grass, crops, built-up, bare,
             water, wetland. The ride colours the ground by it and only grows trees where it says trees.
  far        the country beyond the course square, out to --far metres across: Copernicus GLO-30 heights at --far-cell
             metres, with the land cover (most common class) of each cell. Seen from a climb, the city, the plain and the
             far ranges are where they really are.
  bpack      building footprints from Overture Maps (buildings theme, ODbL; mostly OpenStreetMap plus Microsoft and Google
             open building footprints), each as its smallest rectangle. Few have a height, so the rest are given one from
             their footprint: a shed one floor, a house two or three, a large block up to six.
  flora      which trees grow here, for the ride to choose its tree shapes ('andean': pine and eucalyptus plantations
             mixed with native woodland, as on the hills above Bogotá).

Needs: numpy, rasterio, pyarrow, shapely. Overture is read anonymously from its public S3 bucket.
"""
import argparse, base64, json, math, os, zlib
import numpy as np
import rasterio
from rasterio.windows import from_bounds

ap = argparse.ArgumentParser()
ap.add_argument('id')
ap.add_argument('--flora', default='', help="tree mix: '' (English broadleaf) or 'andean'")
ap.add_argument('--far', type=float, default=48000, help='width of the far country, metres')
ap.add_argument('--far-cell', type=float, default=100, help='far terrain cell, metres')
ap.add_argument('--no-buildings', action='store_true')
ap.add_argument('--no-streets', action='store_true')
ap.add_argument('--no-snap', action='store_true', help='keep the ride on the GPS track instead of the mapped roads')
ap.add_argument('--drive', default='right', help="which side of the road traffic keeps to: 'right' or 'left'")
ap.add_argument('--town', default='brick', help="walls: 'brick' (red brick, as in Bogotá) or 'stone'")
ap.add_argument('--low-past', type=float, default=None, metavar='METRES', help='past this far along the road (beyond the city), no building is over two storeys')
ap.add_argument('--overture', default='2026-11-18.0', help='Overture Maps release')
ap.add_argument('--cache', default='tools/.cache')
a = ap.parse_args()
os.makedirs(a.cache, exist_ok=True)

src = open(f'assets/{a.id}.js').read()
course = json.loads(src.split(' = ', 2)[2].rstrip().rstrip(';'))
lat0, lon0 = course['latlon']; kx, kz = course['k']; SIZE, CELLS = course['size'], course['cells']
road = np.array(course['road'])[:, [0, 2]]

# WorldCover class -> small index the ride understands (4 bits)
WC = {0: 0, 10: 1, 20: 2, 30: 3, 40: 4, 50: 5, 60: 6, 70: 7, 80: 8, 90: 9, 95: 10, 100: 11}
LUT = np.zeros(256, np.uint8)
for k, v in WC.items(): LUT[k] = v
NAMES = ['none', 'trees', 'shrubs', 'grass', 'crops', 'built-up', 'bare', 'snow', 'water', 'wetland', 'mangrove', 'moss']

def grid(size, cells):
    g = np.linspace(-size / 2, size / 2, cells + 1)
    return lon0 + g / kx, lat0 - g / kz            # columns west to east, rows north to south

def pack4(idx):
    v = idx.ravel().astype(np.uint8)
    if len(v) % 2: v = np.r_[v, 0]
    return base64.b64encode((v[0::2] | (v[1::2] << 4)).astype(np.uint8).tobytes()).decode()

def worldcover(LON, LAT, block=1):
    """Class index at each grid point; with block > 1, the most common class in each cell around it."""
    out = np.zeros((len(LAT), len(LON)), np.uint8)
    for la in range(math.floor(LAT.min() / 3) * 3, math.floor(LAT.max() / 3) * 3 + 1, 3):
        for lo in range(math.floor(LON.min() / 3) * 3, math.floor(LON.max() / 3) * 3 + 1, 3):
            n = 'ESA_WorldCover_10m_2021_v200_%s%02d%s%03d_Map.tif' % ('N' if la >= 0 else 'S', abs(la), 'E' if lo >= 0 else 'W', abs(lo))
            with rasterio.open('/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/' + n) as r:
                pad = 0.002 * block
                w = from_bounds(LON.min() - pad, LAT.min() - pad, LON.max() + pad, LAT.max() + pad, r.transform).intersection(rasterio.windows.Window(0, 0, r.width, r.height))
                band = LUT[r.read(1, window=w)]; t = r.window_transform(w)
            rows = np.floor((LAT - t.f) / t.e).astype(int); cols = np.floor((LON - t.c) / t.a).astype(int)
            if block == 1:
                ok_r, ok_c = (rows >= 0) & (rows < band.shape[0]), (cols >= 0) & (cols < band.shape[1])
                out[np.ix_(ok_r, ok_c)] = np.where(out[np.ix_(ok_r, ok_c)] == 0, band[np.ix_(rows[ok_r], cols[ok_c])], out[np.ix_(ok_r, ok_c)])
            else:                                   # count each class over a block of pixels round every grid point
                h = block // 2
                best = np.zeros((len(LAT), len(LON)), np.int32); cls = np.zeros_like(out)
                rr = np.clip(rows[:, None] + np.arange(-h, h + 1)[None, :], 0, band.shape[0] - 1)
                cc = np.clip(cols[:, None] + np.arange(-h, h + 1)[None, :], 0, band.shape[1] - 1)
                ok = ((rows >= 0) & (rows < band.shape[0]))[:, None] & ((cols >= 0) & (cols < band.shape[1]))[None, :]
                sub = band[rr[:, :, None, None], cc[None, None, :, :]]          # (rows, block, cols, block)
                for c in range(1, 12):
                    n_c = (sub == c).sum(axis=(1, 3))
                    better = n_c > best; best[better] = n_c[better]; cls[better] = c
                out[ok & (out == 0)] = cls[ok & (out == 0)]
    return out

def copernicus(LON, LAT):
    dem = np.full((len(LAT), len(LON)), np.nan)
    for la in range(math.floor(LAT.min()), math.floor(LAT.max()) + 1):
        for lo in range(math.floor(LON.min()), math.floor(LON.max()) + 1):
            n = 'Copernicus_DSM_COG_10_%s%02d_00_%s%03d_00_DEM' % ('N' if la >= 0 else 'S', abs(la), 'E' if lo >= 0 else 'W', abs(lo))
            path = os.path.join(a.cache, n + '.tif')
            if not os.path.exists(path):
                import urllib.request
                print('  downloading', n)
                try:
                    with urllib.request.urlopen(f'https://copernicus-dem-30m.s3.amazonaws.com/{n}/{n}.tif', timeout=300) as r, open(path, 'wb') as f: f.write(r.read())
                except Exception as ex: print('  no DEM tile', n, '(sea?)', ex); continue
            with rasterio.open(path) as r:
                band = r.read(1).astype(np.float64); t = r.transform
            rows = (LAT[:, None] - t.f) / t.e - 0.5; cols = (LON[None, :] - t.c) / t.a - 0.5
            inside = (rows >= -0.5) & (rows < band.shape[0] - 0.5) & (cols >= -0.5) & (cols < band.shape[1] - 0.5) & np.isnan(dem)
            rr, cc = np.broadcast_to(rows, inside.shape)[inside], np.broadcast_to(cols, inside.shape)[inside]
            r0, c0 = np.floor(rr).astype(int).clip(0, band.shape[0] - 2), np.floor(cc).astype(int).clip(0, band.shape[1] - 2)
            u, v = (rr - r0).clip(0, 1), (cc - c0).clip(0, 1)
            dem[inside] = (band[r0, c0] * (1 - u) * (1 - v) + band[r0 + 1, c0] * u * (1 - v) + band[r0, c0 + 1] * (1 - u) * v + band[r0 + 1, c0 + 1] * u * v)
    dem[np.isnan(dem)] = 0.0
    return dem

# ---- land cover on the course's own terrain grid
LON, LAT = grid(SIZE, CELLS)
cover = worldcover(LON, LAT)
print('cover: ' + ', '.join('%s %.0f%%' % (NAMES[c], (cover == c).mean() * 100) for c in range(12) if (cover == c).any()))
woods = cover == 1

# ---- the far country
fcells = int(round(a.far / a.far_cell)); fsize = fcells * a.far_cell
FLON, FLAT = grid(fsize, fcells)
fdem = copernicus(FLON, FLAT)
fcover = worldcover(FLON, FLAT, block=max(1, int(a.far_cell / 10) | 1))
flo, fhi = float(fdem.min()), float(fdem.max())
fq = np.round((fdem - flo) / max(1e-6, fhi - flo) * 65535).astype('<u2')
print('far: %d m square, %d cells of %g m, %.0f to %.0f m' % (fsize, fcells, a.far_cell, flo, fhi))
far = {'size': fsize, 'cells': fcells, 'demMin': flo, 'demMax': fhi, 'dem': base64.b64encode(fq.tobytes()).decode(), 'cover': pack4(fcover)}

# ---- the map's roads (Overture Maps transportation theme, ODbL), and the ride laid onto them: a GPS track wanders a few metres
#      either side of the road it was ridden on, so each point is moved onto the mapped road or bike path it belongs to.
#      Only the line moves; the recorded heights stay, so the climb's gradients are as ridden.
import pyarrow.dataset as ds, pyarrow.fs as pfs, pyarrow.compute as pc, pyarrow.parquet as pq
from shapely import wkb
from shapely.geometry import LineString, Point
cache = os.path.join(a.cache, f'{a.id}_segments_{a.overture}.parquet')
W, E = lon0 - SIZE / 2 / kx, lon0 + SIZE / 2 / kx; S, N = lat0 - SIZE / 2 / kz, lat0 + SIZE / 2 / kz
if not os.path.exists(cache):
    print('  reading Overture road segments')
    d = ds.dataset(f'overturemaps-us-west-2/release/{a.overture}/theme=transportation/type=segment/', filesystem=pfs.S3FileSystem(anonymous=True, region='us-west-2'), format='parquet')
    f = (pc.field('bbox', 'xmin') < E) & (pc.field('bbox', 'xmax') > W) & (pc.field('bbox', 'ymin') < N) & (pc.field('bbox', 'ymax') > S)
    pq.write_table(d.to_table(columns=['id', 'names', 'subtype', 'class', 'geometry'], filter=f), cache)
CARS = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street'}
segs, cycle = [], []
for s in pq.read_table(cache).to_pylist():
    if s['subtype'] != 'road' or s['class'] not in CARS | {'cycleway'}: continue
    g = wkb.loads(s['geometry'])
    L = LineString([((lo - lon0) * kx, -(la - lat0) * kz) for lo, la in g.coords])
    if L.length < 1: continue
    (cycle if s['class'] == 'cycleway' else segs).append({'L': L, 'cls': s['class'], 'name': (s['names'] or {}).get('primary') or ''})

def direction(L, p):                                                        # a mapped road's direction near a point
    t = L.project(Point(*p)); q0, q1 = L.interpolate(max(0, t - 4)), L.interpolate(min(L.length, t + 4))
    v = np.array([q1.x - q0.x, q1.y - q0.y]); n = np.linalg.norm(v); return v / n if n else v
near_road = lambda L, r=60: min(L.distance(Point(*q)) for q in road[::4]) < r
for sg in segs: sg['area'] = near_road(sg['L'], 420); sg['near'] = sg['area'] and near_road(sg['L'])
for sg in segs:                                                             # one side of a divided road: a parallel twin with the same name
    sg['one'] = False
    if not sg['area'] or not sg['name']: continue
    mid = sg['L'].interpolate(0.5, normalized=True); dv = direction(sg['L'], (mid.x, mid.y))
    sg['one'] = any(o is not sg and o['area'] and o['name'] == sg['name'] and 6 < o['L'].distance(mid) < 30 and abs(direction(o['L'], (mid.x, mid.y)) @ dv) > 0.85 for o in segs)
snap = np.zeros_like(road)
if not a.no_snap:
    TG0 = np.gradient(road, axis=0); TG0 /= np.linalg.norm(TG0, axis=1)[:, None]
    disp, prev, kinds = np.full_like(road, np.nan), None, []
    local = [sg for sg in segs if sg['near']] + [dict(c, cyc=True) for c in cycle if near_road(c['L'])]
    for i, (p, t) in enumerate(zip(road, TG0)):
        P0, rt, cands = Point(*p), np.array([-t[1], t[0]]), []
        for sg in local:
            dd = sg['L'].distance(P0)
            if dd > 25 or abs(direction(sg['L'], p) @ t) < 0.8: continue
            q = sg['L'].interpolate(sg['L'].project(P0)); off = float((np.array([q.x, q.y]) - p) @ rt)
            cands.append((sg, dd, off, np.array([q.x, q.y])))
        roads = [c for c in cands if not c[0].get('cyc')]
        paths = [c for c in cands if c[0].get('cyc') and c[1] < 6]
        if paths and any(c[2] < -2 for c in roads) and any(c[2] > 2 for c in roads):   # a bike path between two carriageways: that is where the ride is
            best = min(paths, key=lambda c: c[1])
        elif roads:
            keep = 1 if a.drive == 'right' else -1
            def score(c):
                sg, dd, off, _ = c
                return dd + (6 if prev is not None and sg['name'] != prev else 0) + (14 if sg['one'] and off * keep < -2 else 0)   # stay on the same road; on a divided road, the carriageway for your direction
            best = min(roads, key=score)
        else: continue
        disp[i] = best[3] - p; prev = best[0]['name']
    raw_ok = ~np.isnan(disp[:, 0])
    for k in (0, 1):                                                         # fill the gaps, then take out the jitter between neighbours
        v = disp[:, k]
        v[~raw_ok] = np.interp(np.where(~raw_ok)[0], np.where(raw_ok)[0], v[raw_ok]) if raw_ok.any() else 0
        med = np.array([np.median(v[max(0, j - 2): j + 3]) for j in range(len(v))])
        snap[:, k] = np.convolve(np.r_[med[0], med, med[-1]], np.ones(3) / 3, 'valid')
    snap = np.clip(snap, -25, 25)
    dist = np.hypot(*snap.T)
    print('snap: %d of %d points matched to a mapped road; moved %.1f m on average, %.1f m at most' % (raw_ok.sum(), len(road), dist.mean(), dist.max()))
    road = road + snap

# ---- buildings from Overture Maps
bpack, nb = '', 0
if not a.no_buildings:
    import pyarrow.dataset as ds, pyarrow.fs as pfs, pyarrow.compute as pc, pyarrow.parquet as pq
    from shapely import wkb
    cache = os.path.join(a.cache, f'{a.id}_buildings_{a.overture}.parquet')
    W, E = lon0 - SIZE / 2 / kx, lon0 + SIZE / 2 / kx; S, N = lat0 - SIZE / 2 / kz, lat0 + SIZE / 2 / kz
    if not os.path.exists(cache):
        print('  reading Overture buildings (a minute or two)')
        d = ds.dataset(f'overturemaps-us-west-2/release/{a.overture}/theme=buildings/type=building/', filesystem=pfs.S3FileSystem(anonymous=True, region='us-west-2'), format='parquet')
        f = (pc.field('bbox', 'xmin') < E) & (pc.field('bbox', 'xmax') > W) & (pc.field('bbox', 'ymin') < N) & (pc.field('bbox', 'ymax') > S)
        pq.write_table(d.to_table(columns=['id', 'geometry', 'height', 'num_floors', 'roof_shape'], filter=f), cache)
    tb = pq.read_table(cache).to_pylist()
    # distance to the road, on a coarse hash
    from collections import defaultdict
    H = defaultdict(list)
    for k, (x, z) in enumerate(road): H[(int(x // 50), int(z // 50))].append(k)
    def nearest(x, z):                                          # (distance to the road, index of its nearest point)
        best, bk = 1e18, -1
        for i in range(int(x // 50) - 1, int(x // 50) + 2):
            for j in range(int(z // 50) - 1, int(z // 50) + 2):
                for k in H.get((i, j), ()):
                    dd = (road[k, 0] - x) ** 2 + (road[k, 1] - z) ** 2
                    if dd < best: best, bk = dd, k
        if bk < 0: bk = int(np.argmin(np.hypot(road[:, 0] - x, road[:, 1] - z)))     # far from the road: look at all of it
        return math.sqrt(best), bk
    road_d = lambda x, z: nearest(x, z)[0]
    road_s = np.r_[0, np.cumsum(np.hypot(*np.diff(road, axis=0).T))]   # metres along the road
    if a.low_past is not None:
        # out of the city = past that point of the road AND up on the hill, not down on the plain the city stands on.
        # The ground there is the lowest Copernicus point within 30 m (the DEM is a surface model, so a block's own roof would read as ground).
        cdem = np.frombuffer(base64.b64decode(course['dem']), '<u2').reshape(CELLS + 1, CELLS + 1) * ((course['demMax'] - course['demMin']) / 65535) + course['demMin']
        def ground(x, z):
            ix, iz = int(round((x + SIZE / 2) / (SIZE / CELLS))), int(round((z + SIZE / 2) / (SIZE / CELLS)))
            return cdem[max(0, iz - 3): iz + 4, max(0, ix - 3): ix + 4].min()
        k0 = int(np.searchsorted(road_s, a.low_past)); hill = ground(*road[k0]) - 10
        out_of_town = lambda x, z: road_s[nearest(x, z)[1]] > a.low_past and ground(x, z) > hill
    from shapely.geometry import Polygon
    shapes = []
    for b in tb:
        g = wkb.loads(b['geometry'])
        if g.is_empty: continue
        if g.geom_type == 'MultiPolygon': g = max(g.geoms, key=lambda p: p.area)
        p = Polygon([((lo - lon0) * kx, -(la - lat0) * kz) for lo, la in g.exterior.coords])
        if p.area >= 12: shapes.append((b, p, p.centroid.x, p.centroid.y))
    # how built-up the neighbourhood is (buildings within about 150 m): a farmhouse on its own stays low, a city block can be taller
    dens = defaultdict(int)
    for _, _, x, z in shapes: dens[(int(x // 100), int(z // 100))] += 1
    crowd = lambda x, z: sum(dens.get((int(x // 100) + i, int(z // 100) + j), 0) for i in (-1, 0, 1) for j in (-1, 0, 1))
    out = []
    for b, p, _, _ in shapes:
        r = list(p.minimum_rotated_rectangle.exterior.coords)
        (x1, z1), (x2, z2), (x3, z3) = r[0], r[1], r[2]
        w, d = math.hypot(x2 - x1, z2 - z1), math.hypot(x3 - x2, z3 - z2); ang = math.atan2(z2 - z1, x2 - x1)
        cx, cz = (x1 + x3) / 2, (z1 + z3) / 2
        if abs(cx) > SIZE / 2 - 5 or abs(cz) > SIZE / 2 - 5: continue
        if road_d(cx, cz) < max(w, d) / 2 + 6: continue          # never on the road
        h = b['height'] or (b['num_floors'] and b['num_floors'] * 3.0)
        if not h:                                               # no height mapped: guess from footprint and neighbourhood, the same way every time
            rnd = (zlib.crc32(b['id'].encode()) % 1000) / 1000
            area, n = p.area, crowd(cx, cz)
            if n < 120: fl = 1 + rnd * 0.8 if area < 60 else 1.5 + rnd                                        # in the country: sheds, farmhouses, a restaurant
            else: fl = 1 + rnd if area < 40 else 2 + rnd * 1.5 if area < 150 else 2.5 + rnd * 2 if area < 600 else 3 + rnd * 3
            h = fl * 2.9
        if a.low_past is not None and out_of_town(cx, cz): h = min(h, 2 * 2.9)          # out of the city: two storeys at most
        roof = 1 if (b['roof_shape'] in ('gabled', 'hipped', 'pyramidal')) or (b['roof_shape'] is None and p.area < 150 and h < 9) else 0
        out.append((cx, cz, min(w, 127), min(d, 127), ang % math.pi, min(h, 120), roof))
    nb = len(out)
    arr = np.zeros(nb, dtype=[('x', '<i2'), ('z', '<i2'), ('w', 'u1'), ('d', 'u1'), ('a', 'u1'), ('h', 'u1')])
    for i, (x, z, w, d, an, h, roof) in enumerate(out):
        arr[i] = (round(x * 2), round(z * 2), round(w * 2), round(d * 2), round(an / math.pi * 127) | (roof << 7), round(h * 2))
    bpack = base64.b64encode(arr.tobytes()).decode()
    print('buildings: %d (of %d in the square)' % (nb, len(tb)))

# ---- city streets from Overture Maps (transportation theme, ODbL): the carriageways and cross-streets around the road in town,
#      the rider's own place on it (in the traffic, or on a bike path in the median), and traffic lights at the main junctions
streets, city, signals = [], {'spans': [], 'med': []}, []
if not a.no_streets:
    # the road at every point: where it is, which way it runs, how far along
    RP = road.copy()
    RS = np.r_[0, np.cumsum(np.hypot(*np.diff(RP, axis=0).T))]
    TG = np.gradient(RP, axis=0); TG /= np.linalg.norm(TG, axis=1)[:, None]
    RT = np.c_[-TG[:, 1], TG[:, 0]]                                         # to the rider's right (x east, z south)
    def cover_at(x, z):
        ix, iz = int(round((x + SIZE / 2) / (SIZE / CELLS))), int(round((z + SIZE / 2) / (SIZE / CELLS)))
        return cover[iz, ix] if 0 <= ix <= CELLS and 0 <= iz <= CELLS else 0
    urban = np.array([sum(cover_at(x + u, z + v) == 5 for u, v in ((0, 0), (25, 0), (-25, 0), (0, 25), (0, -25))) >= 2 for x, z in RP])
    def built_share(x, z, r=150):                                           # a city, not a village or a few houses along a country road
        ix, iz, k = int(round((x + SIZE / 2) / (SIZE / CELLS))), int(round((z + SIZE / 2) / (SIZE / CELLS))), int(r / (SIZE / CELLS))
        w = cover[max(0, iz - k): iz + k + 1, max(0, ix - k): ix + k + 1]; return (w == 5).mean() if w.size else 0
    share = np.array([built_share(x, z) for x, z in RP]); urban &= share > 0.6
    print('  built-up share along the road:', ' '.join('%.0f' % (v * 100) for v in share[::20]))
    for _ in range(3): urban = urban | (np.r_[urban[1:], False] & np.r_[False, urban[:-1]])          # close one-point gaps
    # each carriageway: is it one side of a divided road (a parallel twin with the same name), and how many lanes
    for sg in segs:
        sg['lanes'] = {'motorway': 3, 'trunk': 3, 'primary': 3, 'secondary': 2, 'tertiary': 2}.get(sg['cls'], 1) if sg['one'] else {'motorway': 4, 'trunk': 4, 'primary': 4, 'secondary': 4, 'tertiary': 2}.get(sg['cls'], 2)
        sg['w'] = sg['lanes'] * 3.2 if sg['one'] or sg['lanes'] > 2 else 6.5
    # beside each point of the road in town: the nearest carriageway running alongside on the left and on the right, and a bike path
    own, kind = set(), np.zeros(len(RP), int)
    side_l, side_r = np.full(len(RP), np.nan), np.full(len(RP), np.nan)
    for i, (p, t, rt) in enumerate(zip(RP, TG, RT)):
        if not urban[i]: continue
        P0 = Point(*p); best_l, best_r = None, None
        for k, sg in enumerate(segs):
            dd = sg['L'].distance(P0)
            if dd > 20 or abs(direction(sg['L'], p) @ t) < 0.85: continue
            q = sg['L'].interpolate(sg['L'].project(P0)); off = float((np.array([q.x, q.y]) - p) @ rt)
            if off < 0 and (best_l is None or off > best_l[0]): best_l = (off, k)
            if off >= 0 and (best_r is None or off < best_r[0]): best_r = (off, k)
        path = any(c['L'].distance(P0) < 6 and abs(direction(c['L'], p) @ t) > 0.85 for c in cycle)
        if path and best_l and best_r and best_l[0] > -14 and best_r[0] < 14:          # on a bike path between the two carriageways
            kind[i] = 2
            side_l[i] = best_l[0] + segs[best_l[1]]['w'] / 2; side_r[i] = best_r[0] - segs[best_r[1]]['w'] / 2
        else:                                                               # in the traffic: the carriageway it runs on is the ride's own road
            kind[i] = 1
            for b in (best_l, best_r):
                if b and abs(b[0]) < 6: own.add(b[1])
    for i in range(1, len(kind) - 1):                                       # a single odd point out takes its neighbours' kind
        if kind[i - 1] == kind[i + 1] != kind[i]: kind[i] = kind[i - 1]
    i = 0
    while i < len(kind):
        j = i
        while j + 1 < len(kind) and kind[j + 1] == kind[i]: j += 1
        if kind[i] and RS[j] - RS[i] >= 60: city['spans'].append([round(RS[i], 1), round(RS[j], 1), int(kind[i])])
        i = j + 1
    merged = []
    for sp in city['spans']:                                                # join two stretches of the same kind with only a short break between
        if merged and merged[-1][2] == sp[2] and sp[0] - merged[-1][1] < 80: merged[-1][1] = sp[1]
        else: merged.append(sp)
    city['spans'] = merged
    for i in range(len(kind)):
        if kind[i] != 2 and any(a0 <= RS[i] <= a1 and k == 2 for a0, a1, k in merged): kind[i], side_l[i], side_r[i] = 2, -1.6, 1.6
    for i in range(len(kind)):
        if kind[i] == 2: city['med'].append([round(RS[i], 1), round(min(-1.6, side_l[i]), 2), round(max(1.6, side_r[i]), 2)])
    # the streets to draw: in town, near the road, apart from the ride's own carriageway
    town = RP[urban]
    for k, sg in enumerate(segs):
        if k in own or not len(town): continue
        if np.min(np.hypot(*(town - np.array(sg['L'].interpolate(0.5, normalized=True).coords[0])).T)) > 320 + sg['L'].length / 2: continue
        n = max(2, int(sg['L'].length / 3) + 1)
        pts = [sg['L'].interpolate(t, normalized=True) for t in np.linspace(0, 1, n)]
        streets.append({'p': [v for q in pts for v in (round(q.x, 1), round(q.y, 1))], 'w': round(sg['w'], 1), 'n': sg['lanes'], 'one': int(sg['one'])})
    # traffic lights where a main street crosses the road in town, one for the rider's side of the junction
    seen = []
    for sg in segs:
        if sg['cls'] not in ('primary', 'secondary', 'tertiary', 'trunk'): continue
        for i in np.where(kind > 0)[0]:
            p = RP[i]
            if kind[i] == 1 and sg['cls'] == 'tertiary': continue           # beside the traffic, lights only where a bigger street crosses
            if sg['L'].distance(Point(*p)) > 10 or abs(direction(sg['L'], p) @ TG[i]) > 0.5: continue
            if any(abs(RS[i] - s0) < 40 for s0 in seen): continue
            seen.append(RS[i])
            signals.append([round(float(RS[i]), 1), int(kind[i]), round(float(side_r[i]) if kind[i] == 2 else 3.5, 2)])
            break
    print('streets: %d drawn, %d in town spans (%s), %d traffic lights' % (len(streets), len(city['spans']), ', '.join('%d-%d m %s' % (s0, s1, 'median path' if k == 2 else 'street') for s0, s1, k in city['spans']), len(signals)))

credit = ('Land cover: ESA WorldCover 2021 (CC BY 4.0). Far country: Copernicus DEM GLO-30.'
          + (' Buildings' + (' and streets' if streets else '') + ': Overture Maps Foundation (ODbL), incl. © OpenStreetMap contributors.' if nb or streets else ''))
osm = {'buildings': [], 'trees': [], 'lines': [], 'woods': base64.b64encode(np.packbits(woods.ravel(), bitorder='little').tobytes()).decode(),
       'cover': pack4(cover), 'far': far, 'bpack': bpack, 'town': a.town, 'flora': a.flora, 'drive': a.drive, 'snap': [v for d in snap for v in (round(float(d[0]), 2), round(float(d[1]), 2))], 'streets': streets, 'city': city, 'signals': signals, 'credit': credit}
open(f'assets/{a.id}_osm.js', 'w').write('window.RIDE_COURSES[%s].osm = %s;\n' % (json.dumps(a.id), json.dumps(osm)))
print('wrote assets/%s_osm.js (%d KB)' % (a.id, os.path.getsize(f'assets/{a.id}_osm.js') // 1024))
