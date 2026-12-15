# Golden Hour Ride

A proof-of-concept indoor cycling ride that runs in the browser (Three.js, one `index.html`).

Live: https://golden-hour-ride.space.fast/ · Leckhampton loop: https://golden-hour-ride.space.fast/?course=leckhampton · The Four Seasons: https://golden-hour-ride.space.fast/?season=autumn · Atlantic Coast: https://golden-hour-ride.space.fast/?theme=coast

## What's in it

- Atlantic Coast: a 4 km clifftop road round a headland at dusk, with a storm coming in. The sea is far below on your left the whole way. The road is wet and holds the sky in its puddles; the sea mirrors the cloud, the moon and the last light, with swell coming in and surf on the rocks. Rain falls in shafts out at sea, lightning comes now and then, and two lighthouses turn offshore. You ride the middle of the road, with the bike's own light ahead of you. It has one weather and one season, real climbs and descents, and its own lap times, ghost and ride log.
- The Four Seasons: a 5.2 km country lane through an avenue of trees, past a lake, a wheat field, a flower meadow, a field of rape and a lone tree on a hill. Each lap moves on one season: the leaves turn and fall, snow settles, blossom comes, then summer. The weather follows the year (a spring shower, autumn mist, the first snow), and so does the sound. Choose it under the course button; the season buttons in Settings choose where in the year the ride begins. It keeps its own lap times, ghost and ride log.
- Two more courses: an invented mountain valley, and a real 11.9 km Leckhampton loop built from Environment Agency lidar, dressed as the 19th-century hill (sheep, hay stooks, quarry smoke).
- Four looks: Golden, Overcast, Rain and Mist. Buttons at the top, keys 1–4, or by voice.
- Skip forward and back 250 m with the arrow keys.
- Hide everything on screen for a clean view: the Hide info button, the H key, or say "hide". Press H, click, or say "show" to bring it back.
- Power from a slider, or from a Bluetooth trainer (Chrome or Edge). If the trainer supports resistance control (FTMS), the ride also sends it the road gradient, so climbs feel harder; the button shows "Trainer: power and gradient" or "Trainer: power only". The trainer feels half the road gradient by default; the − and + buttons beside the trainer button change that in steps of 10 %, from off to the full gradient, and the choice is kept in the browser (`?hills=` sets it for one visit). With voice on, say "easier" or "harder" to move it by 20 %, "flat" for off, or "full" for all of it. The last trainer is remembered: the button reads "Reconnect trainer" and rejoins it without the browser's device list where Chrome allows that, and a dropped connection is retried automatically.
- Descents count half in the speed model and the rider brakes above 54 km/h, so downhill speed stays sensible.
- Christmas sounds on the Christmas ride, all made in the browser: snow crunching under the tyres, a sleigh going by now and then (its bells shake faster the faster you ride), a church far down the valley ringing rounds, and a crackling fire and a music box playing Silent Night as you pass each chalet.
- On the Christmas ride, three girls build a snowman in the meadow below the first chalet, by lantern light: one lifts the head on, one rolls the next ball in, and the smallest waves the carrot.
- Also on the Christmas ride, every few minutes Father Christmas crosses the sky far off over the mountains: a spark with glitter falling behind it, and the sleigh and four reindeer just visible if you look. Faint sleigh bells cross the sky with him.
- And one Christmas star stands over the mountains, with a long ray reaching down toward the valley. It is in view as the ride begins.
- When a new course arrives, a rider who has been before sees one small card near the course button, once: Ride it, or Later. After that a dot stays on the course button until they open it. Christmas is announced each year from 1 December to 6 January. Someone visiting for the first time is told nothing.
- Where each lap begins there is a marker on the verge and a worn line across the road: a kilometre stone on the Alps, a stone milestone on Leckhampton, a finger post on the lane and a lantern post at Christmas. It carries one gold mark for each lap of the ride, the newest glows as you cross, a soft bell sounds, and the lap time shows for a few seconds.
- A streaming view, for riders putting the ride on YouTube or Twitch with streaming software: switch it on under Settings, or end the address with `?stream` or `?stream=Your+name`. The numbers gather into one strip at the top left, the bottom right is left clear for a camera, and the buttons hide while you ride.
- Look around: hold and drag on the picture (or a finger on a touch screen) to turn your head, about 120 degrees either way and some way up and down. The handlebars stay facing the road. Let go and the view eases back.
- Lap times, and a quiet lap target: choose Easy, Steady or Strong under Lap target in Settings (or My best, once you have finished a lap). At each quarter of the lap one line of text says how you are doing against that lap time, gold when you are ahead and plain when you are behind, then fades. Your best lap on each course is kept in the browser. A lap you skip part of does not count.
- World sounds and music, made in ElevenLabs: birds, a stream, cowbells and a far church bell (sheep and a skylark on Leckhampton), each in its own place on the road, and a slow piece of music that loops with its end faded into its start. Switches and volumes are under Sound in Settings; by voice, "music on" and "music off". `tools/make-sounds.mjs` makes the sounds and `tools/finish-sounds.sh` trims them into `assets/sound/`.
- Race your ghost: ride a course for five minutes or more and stop, and your fastest ride there is kept in the browser. Turn on Ghost in Settings (or say "ghost") and a see-through rider rides it again beside you.
- Use your phone as a gear shifter: open Connect bike, choose Pair phone and scan the code. Tap Weather, Pacer or Sound on the phone for their choices. When you stop, the phone shows what the ride came to, with your lap times, and can fetch the ride file from the laptop to save or share. This needs the small relay in `remote/`, so it works on the hosted site but not when the ride is run locally.

## Build a course from your own ride

`tools/build_course.py` turns a GPX file (export one from a Strava route or activity) into a course: the road from your track and its smoothed heights, the land around it from the Copernicus GLO-30 elevation model, and woods from ESA WorldCover. It needs `numpy` and `rasterio`.

```bash
python3 tools/build_course.py ride.gpx myride --name "My ride" --cell 20            # a loop
python3 tools/build_course.py ride.gpx myclimb --name "My climb" --open --trim 300   # point to point, finishing at the end
python3 tools/build_course.py ride.gpx repeats --name "Repeats" --loop-tail --laps 4 # only the loop the track closes at its end, four times
```

Add the id to `REAL_COURSES` near the top of the script in `index.html`, and open `?course=<id>`. On these courses descents fast-forward (the ride's distance and file still count only what you rode); `?ff=0` turns that off. A loop that leaves and comes home along the same road has that shared stretch cut off, so the course doesn't start at your door.

### Dress it as the place looks today

`tools/build_scenery.py` then rewrites `assets/<id>_osm.js` with the land as it is now, all from open data: the land cover of every terrain point (ESA WorldCover: forest, shrubs, grass, crops, built-up, water), so the ground is coloured by it and trees grow only where there is forest; the country beyond the course square, 48 km across, from Copernicus GLO-30 heights and the same land cover, so a city, a plain or a far range is where it really is; and building footprints from Overture Maps. Few buildings outside big cities have a mapped height, so the rest are given one from their footprint and how built-up the neighbourhood is. It also needs `pyarrow` and `shapely`.

```bash
python3 tools/build_scenery.py patios --flora andean --town brick --low-past 1200   # pine, eucalyptus and native woods; red-brick Bogotá; two storeys at most past the city (km 1.2)
```

It first lays the ride onto the mapped roads: each point of the GPS track moves onto the Overture road (or the bike path between two carriageways) it was ridden on, a few metres at most, while the recorded heights stay; `--no-snap` keeps the raw track. In town it also lays out the streets from Overture Maps road segments: the carriageways and cross-streets with their lanes painted (three a side on a divided main road), pavements, and traffic lights where a main street crosses. Where the track runs down a bike path in the median, the ride follows the path. `--drive right` keeps the rider to the right of the road (the default; `left` for the UK). `--flora andean` mixes pine and eucalyptus plantations with native woodland (the default is English broadleaf); `--town brick` builds red-brick walls with flat concrete and clay-tile roofs (`stone` for a muted stone town). `--low-past METRES` keeps every building past that point of the road (out of the city) to two storeys at most. `--no-buildings` leaves the buildings out.

## Run it locally

```bash
python3 -m http.server 8791
```

Then open http://localhost:8791/.

## Layout

- `index.html` – the whole ride.
- `assets/` – textures, course data, and the sounds in `assets/sound/`. `textures.js` is an embedded copy of the textures, used only when the page is opened straight from disk.
- `tools/` – scripts that build the course data: `build_course.py` and `build_scenery.py` for courses from your own GPX, and the Leckhampton scripts.
- `remote/` – the phone gear shifter: the phone page, the laptop script and a small relay on Spacefast's Zero runtime. See `remote/README.md`.
- `deploy.sh` – builds the published site from the ride plus `remote/`, and publishes it to Spacefast.

## Credits

- Textures: Poly Haven (CC0).
- Courses built with `tools/build_course.py`: Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA; ESA WorldCover 2021 (CC BY 4.0).
- Scenery from `tools/build_scenery.py` (Patios): land cover ESA WorldCover 2021 (CC BY 4.0); far country Copernicus DEM GLO-30 (as above); buildings from the Overture Maps Foundation buildings theme (ODbL), which includes © OpenStreetMap contributors and other open building footprint datasets; see docs.overturemaps.org for its attribution.
- Terrain: Environment Agency LiDAR Composite DTM, Open Government Licence v3.0.
- Roads, woodland and field boundaries: © OpenStreetMap contributors, ODbL.
- 3D engine: Three.js (MIT), loaded from jsDelivr.

## Licence

The code is released under the MIT licence: see `LICENSE`. Use it, change it, build your own ride.

The MIT licence covers the code only. The course data in `assets/leckhampton.js` and `assets/leckhampton_osm.js` is derived from the sources credited above and stays under their terms: the Open Government Licence v3.0 for the terrain and the ODbL for the OpenStreetMap data. The buildings in `assets/patios_osm.js` come from Overture Maps and stay under the ODbL; its land cover is CC BY 4.0 (ESA WorldCover). If you share or adapt that data, keep those credits.
