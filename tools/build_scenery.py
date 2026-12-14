"""Dresses a course built by build_course.py with the land as it is today: rewrites assets/<id>_osm.js.

  python3 tools/build_scenery.py patios --flora andean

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
ap.add_argument('--town', default='brick', help="walls: 'brick' (red brick, as in Bogotá) or 'stone'")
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
    for x, z in road: H[(int(x // 50), int(z // 50))].append((x, z))
    def road_d(x, z):
        best = 1e9
        for i in range(int(x // 50) - 1, int(x // 50) + 2):
            for j in range(int(z // 50) - 1, int(z // 50) + 2):
                for px, pz in H.get((i, j), ()): best = min(best, (px - x) ** 2 + (pz - z) ** 2)
        return math.sqrt(best)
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
        roof = 1 if (b['roof_shape'] in ('gabled', 'hipped', 'pyramidal')) or (b['roof_shape'] is None and p.area < 150 and h < 9) else 0
        out.append((cx, cz, min(w, 127), min(d, 127), ang % math.pi, min(h, 120), roof))
    nb = len(out)
    arr = np.zeros(nb, dtype=[('x', '<i2'), ('z', '<i2'), ('w', 'u1'), ('d', 'u1'), ('a', 'u1'), ('h', 'u1')])
    for i, (x, z, w, d, an, h, roof) in enumerate(out):
        arr[i] = (round(x * 2), round(z * 2), round(w * 2), round(d * 2), round(an / math.pi * 127) | (roof << 7), round(h * 2))
    bpack = base64.b64encode(arr.tobytes()).decode()
    print('buildings: %d (of %d in the square)' % (nb, len(tb)))

credit = ('Land cover: ESA WorldCover 2021 (CC BY 4.0). Far country: Copernicus DEM GLO-30.'
          + (' Buildings: Overture Maps Foundation (ODbL), incl. © OpenStreetMap contributors.' if nb else ''))
osm = {'buildings': [], 'trees': [], 'lines': [], 'woods': base64.b64encode(np.packbits(woods.ravel(), bitorder='little').tobytes()).decode(),
       'cover': pack4(cover), 'far': far, 'bpack': bpack, 'town': a.town, 'flora': a.flora, 'credit': credit}
open(f'assets/{a.id}_osm.js', 'w').write('window.RIDE_COURSES[%s].osm = %s;\n' % (json.dumps(a.id), json.dumps(osm)))
print('wrote assets/%s_osm.js (%d KB)' % (a.id, os.path.getsize(f'assets/{a.id}_osm.js') // 1024))
