# Forest ride

The three courses (Patios, Hawk Hill, Choachí) with the forest of
[Nanite Forest](https://github.com/VictorZakharov/threejs-nanites) by Victor Zakharov (MIT, see LICENSE).
The built page is in `forest/` at the top of this repository. It is separate from the ride: no trainer
and no Strava yet.

It needs WebGPU: Chrome, Edge or Safari 26.

```sh
npm install
npm run dev                                 # http://localhost:5173/?course=patios
npm run build                               # writes ../../forest, which GitHub Pages serves
node make-course.cjs patios                 # public/courses/patios.bin again, from ../../assets
```

`make-course.cjs` reads a course's files in `assets/`, which must hold the land cover and far country that
`tools/build_scenery.py` adds. The live ride's Hawk Hill and Choachí files don't have them yet, so those two were
made from a copy of `assets/` after:

```sh
python3 tools/build_scenery.py hawkhill
python3 tools/build_scenery.py choachi --flora andean --low-past 1200
```

URL settings: `course=patios|hawkhill|choachi`, `at=1.2` starts 1.2 km in, `kmh=25` sets the speed, `look=90` and
`pitch=5` turn the view, `walk=1` leaves the road and walks.

How a course can be any length: `world.ts` keeps a 4 km square of detailed ground and forest round the rider, makes the
next one in workers as the ride goes, and puts it on screen a step a frame. World coordinates stay the course's own,
so nothing jumps. What grows where, and the land's colours, are in `biome.ts`; buildings, the sea and the Golden Gate
Bridge in `scenery.ts`.

The Lucy statue of the original is gone: its licence rules out commercial use.

Credits: trees, bark, leaves and birdsong from [ez-tree](https://github.com/dgreenheck/ez-tree) (MIT); heights from
Copernicus DEM GLO-30 and the courses' own; land cover from ESA WorldCover 2021 (CC BY 4.0); roads, streets and
buildings from OpenStreetMap contributors and others through Overture Maps (ODbL); asphalt from Poly Haven (CC0).
