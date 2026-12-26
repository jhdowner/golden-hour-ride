import * as THREE from 'three/webgpu';
import { loadCourse } from './course-file.ts';
import { lineAt } from './course.ts';
import { startPoint } from './ride.ts';
import { World } from './world.ts';
import { loadFloorMaps } from './ground/floor.ts';
import { buildAllTrees } from './trees.ts';
import { LoadingScreen } from './loading.ts';
import { loadLayer } from './textures.ts';
import { startWebGPU } from './webgpu-start.ts';
import { chooseScene, SCENE_TITLES, type SceneName } from './scene.ts';
import type { DemoState } from './harness-api.ts';

declare global {
  interface Window {
    __demo: DemoState; // (what the harness drives, see harness-api.ts)
  }
}

const params = new URLSearchParams(location.search);
const HARNESS = params.has('harness');
if (HARNESS) document.body.classList.add('harness');
if (params.get('help') === '1') document.body.classList.add('show-help'); // (the key help under the harness)

// shadowShift: debug offset of the shadow-map centre (harness sweeps)
const demo: DemoState = (window.__demo = { ready: false, error: null, shadowShift: new THREE.Vector3() });
const ui = new LoadingScreen();
demo.loadLog = ui.entries; // (the harness's --load: the boot's timeline)

// ---------------------------------------------------------------- WebGPU first
// Without it (Firefox on Android), nothing starts until the warning's Continue: then a reduced WebGL 2 mode
// (src/webgl/), the same world without the GPU-driven forest (issue #39; it used to grow every tree first, ~2.4 s of a
// phone's work, and then say there's no WebGPU). The adapter is asked for at once, alongside the workers (awaiting it
// first held them back ~0.3 s); a null adapter (a blocklisted GPU) gets the warning when it's known.
// (?nogpu=1: as if the browser had no navigator.gpu; ?webgl=1: the WebGL mode where there is one)
const gpu = params.get('nogpu') === '1' || params.get('webgl') === '1' ? undefined : navigator.gpu;
const adapterReady = gpu?.requestAdapter({ powerPreference: 'high-performance' });

// The scene (src/scene.ts): the forest or the Lucy forest, chosen on the loading screen while the rest loads (WebGPU
// only: the WebGL mode has the forest)
const choice = gpu ? chooseScene(params, HARNESS) : null;
const scene: Promise<SceneName> = (choice?.scene ?? Promise.resolve<SceneName>('forest')).then((s) => {
  demo.sceneName = s;
  if (choice) ui.note(`Scene: ${SCENE_TITLES[s]} (${choice.how()})`);
  return s;
});
// (the forest while the choice is open: most take it, and its planting and everything after it waited out the countdown,
// 12.4 s to the first frame where the harness, which skips it, read 7.5 (dev GPU, --cpu=2). The Lucy forest chosen
// meanwhile reloads the page with ?scene=lucy: its downloads cached, the forest's work dropped)
const loadScene: Promise<SceneName> = choice?.open ? Promise.resolve('forest') : scene;
if (choice?.open)
  void scene.then((s) => {
    if (s !== 'lucy') return;
    const url = new URL(location.href);
    url.searchParams.set('scene', 'lucy');
    location.replace(url);
  });

// ---------------------------------------------------------------- setup
// Everything that needs no GPU starts in workers at once, before the GPU is even ready: the bark and leaf texture
// arrays' layers (src/texture-worker.ts), the forest floor's maps (src/ground/), the country and its plants (src/world.ts), the
// trees grown with their cluster DAGs (src/trees.ts) and Lucy's download; the planting once the scene is chosen.
const barkTypes = ['oak', 'birch', 'pine', 'stone']; // (stone: the models')
const leafTypes = ['oak', 'ash', 'aspen', 'pine'];
const t0 = performance.now();
const world = loadCourse(params.get('course') ?? 'patios').then((c) => new World(c));
function beginLoading(scene: Promise<SceneName>) {
  const barkLayers = barkTypes.map((t) => loadLayer(t === 'stone' ? 'stone' : `./textures/${t}_color_1k.jpg`, 1024));
  const leafLayers = leafTypes.map((t) => loadLayer(`./textures/${t}_color.png`, 1024, true));
  const floorMaps = loadFloorMaps();
  // the first square of country, round where the ride starts (src/world.ts)
  const square = world.then(async (w) => {
    const [x, , z] = lineAt(startPoint());
    [w.cx, w.cz] = World.middle(x, z);
    const s = await w.make(w.cx, w.cz);
    ui.note(`The first square of country: ${Math.round(s.ms)} ms`);
    return s;
  });
  const growing = buildAllTrees(ui, (leaf) => leafLayers[leafTypes.indexOf(leaf)].then((l) => l.mask), scene);
  // (a failure surfaces where it's awaited; meanwhile no unhandled-rejection noise)
  for (const p of [...barkLayers, ...leafLayers, floorMaps.ready, square, growing]) p.catch(() => {});
  return { barkLayers, leafLayers, floorMaps, square, growing };
}

type Loading = ReturnType<typeof beginLoading>;

async function start(adapterReady: Promise<GPUAdapter | null>) {
  const loading = beginLoading(loadScene);
  await ui.update(0.02, 'Waking the GPU');
  const adapter = await adapterReady;
  if (!adapter) {
    // (the WebGL mode has only the forest: the choice ends, and a Lucy forest already chosen is loaded again as one: its
    // planting and its denser Lucy; a rare path, so simply all of it)
    choice?.cancel();
    const forest = (await scene) === 'forest' ? loading : beginLoading(Promise.resolve('forest'));
    return webgl('This browser has WebGPU, but no GPU it can use (blocklisted or turned off).', forest);
  }
  await startWebGPU({ adapter, ui, demo, params, harness: HARNESS, barkTypes, leafTypes, t0, world: await world, scene: loadScene, chosen: scene, ...loading });
}

/** No WebGPU: this trial has no reduced mode. */
async function webgl(reason: string, _loading?: Loading): Promise<void> {
  demo.error = reason;
  ui.fail(new Error(reason), 'Open this page in an up-to-date Chrome, Edge or Safari 26 with hardware acceleration on.');
}

const fail = (e: unknown): void => {
  console.error(e);
  demo.error = String(e instanceof Error ? (e.stack ?? e) : e);
  ui.fail(e);
};
(adapterReady ? start(adapterReady) : webgl('WebGPU is not available in this browser.')).catch(fail);
