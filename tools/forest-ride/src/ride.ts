// The ride: the camera rolls up the right-hand lane at the rider's eye height, the mouse looks round, the keys set the speed
// and jump along the course. In place of the walking and flying (controls.ts), which stay behind `?walk=1`. No trainer yet.
import * as THREE from 'three/webgpu';
import type { FlyControls } from './controls.ts';
import { course, halfWidthAt, lengthOf, lineAt } from './course.ts';
import type { World } from './world.ts';

const params = new URLSearchParams(location.search);
const EYE = 1.6;
const COURSES: Record<string, string> = { patios: 'Patios', hawkhill: 'Hawk Hill', choachi: 'Choachí' };

const at = (s: number, out: THREE.Vector3): THREE.Vector3 => {
  const f = s / course.step, i = Math.floor(f), t = f - i, a = lineAt(i), b = lineAt(i + 1);
  return out.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
};
/** The point of the road's line where the ride starts (`?at=` km). */
export const startPoint = (): number => Math.floor((Math.max(0, Number(params.get('at') ?? 0)) * 1000) / course.step);

export function startRide(controls: FlyControls, harness: boolean, world: World): void {
  const total = lengthOf() * course.laps;
  let s = Math.min(total - 10, Number(params.get('at') ?? 0) * 1000), kmh = Number(params.get('kmh') ?? 20), v = harness ? 0 : kmh / 3.6;
  let paused = false, shown = 0, heading = NaN;
  // (screenshots: put the ride at a kilometre, looking `look` degrees off the road; `behind` until its country is there)
  const demo = window.__demo as unknown as { ride: (km: number, look: number, pitch: number) => void; behind: () => boolean; world: World };
  demo.world = world;
  demo.ride = (km, look, pitch) => {
    s = km * 1000;
    heading = NaN;
    controls.yaw = THREE.MathUtils.degToRad(look);
    controls.pitch = THREE.MathUtils.degToRad(pitch);
  };
  if (params.get('walk') === '1') return;
  controls.yaw = THREE.MathUtils.degToRad(Number(params.get('look') ?? 0)); // (from the road's direction)
  controls.pitch = THREE.MathUtils.degToRad(Number(params.get('pitch') ?? 0));
  controls.walking = true;
  controls.walkEnabled = false;
  const hud = document.createElement('div');
  hud.id = 'ride';
  const links = Object.entries(COURSES).map(([id, name]) => (id === course.id ? `<strong>${name}</strong>` : `<a href="?course=${id}">${name}</a>`)).join('');
  hud.innerHTML = `<nav>${links}</nav><div><b data-v></b><i>km/h</i></div><div><b data-g></b><i>gradient</i></div><div><b data-d></b><i data-of></i></div><div><b data-h></b><i>m above the sea</i></div>`
    + '<p><span data-wait></span>↑ ↓ speed · ← → jump 1 km · Space pause · click, then move the mouse to look round · B back to the start · C copy the speed report</p>';
  document.body.appendChild(hud);
  const out = (k: string): HTMLElement => hud.querySelector<HTMLElement>(`[data-${k}]`)!;
  const jump = (d: number): void => {
    s = Math.max(0, Math.min(total - 10, d));
    heading = NaN;
  };
  window.addEventListener('keydown', (e) => {
    if (e.code === 'ArrowUp') kmh = Math.min(80, kmh + 2);
    else if (e.code === 'ArrowDown') kmh = Math.max(4, kmh - 2);
    else if (e.code === 'ArrowRight') jump(s + 1000);
    else if (e.code === 'ArrowLeft') jump(s - 1000);
    else if (e.code === 'Space') paused = !paused;
    else if (e.code === 'KeyB') jump(0);
    else return;
    e.preventDefault();
  });
  const p = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), ahead = new THREE.Vector3();
  const end = course.loop ? Infinity : total;
  demo.behind = () => world.busy || world.outside(p.x, p.z);
  controls.update = (dt: number): void => {
    at(s, p);
    const waiting = world.outside(p.x, p.z); // (after a jump: the country there is being made)
    v += ((paused || harness || waiting ? 0 : kmh / 3.6) - v) * Math.min(1, dt * 1.5);
    if (waiting) v = 0;
    s += v * dt;
    if (s > total - 10) jump(0);
    at(s, p);
    at(Math.max(course.loop ? -Infinity : 0, s - 4), a);
    at(Math.min(end, s + 14), b);
    // (a square ahead by a minute's ride at 25 km/h, by more at speed)
    at(Math.min(end, s + Math.max(400, v * 45)), ahead);
    world.update(p.x, p.z, ahead.x, ahead.z);
    const want = Math.atan2(-(b.x - a.x), -(b.z - a.z)), turn = Math.atan2(Math.sin(want - heading), Math.cos(want - heading));
    heading = Number.isNaN(heading) || Math.abs(turn) > 1 ? want : heading + turn * Math.min(1, dt * 3);
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1, grade = (b.y - a.y) / l;
    const lane = halfWidthAt(Math.floor((s % lengthOf()) / course.step)) * 0.49;
    controls.camera.position.set(p.x - ((b.z - a.z) / l) * lane, p.y + EYE, p.z + ((b.x - a.x) / l) * lane);
    controls.camera.rotation.set(controls.pitch + Math.atan(grade) * 0.7 - 0.03, heading + controls.yaw, 0, 'YXZ');
    controls.onZoom?.();
    const now = performance.now();
    if (now - shown < 200) return;
    shown = now;
    const lap = lengthOf();
    out('v').textContent = (v * 3.6).toFixed(0);
    out('g').textContent = `${(grade * 100).toFixed(1)}%`;
    out('d').textContent = (s / 1000).toFixed(2);
    out('of').textContent = `of ${(total / 1000).toFixed(1)} km${course.laps > 1 ? ` · lap ${Math.floor(s / lap) + 1} of ${course.laps}` : ''}`;
    out('h').textContent = (p.y + course.base).toFixed(0);
    out('wait').textContent = waiting ? 'Building this part of the course… ' : '';
  };
}
