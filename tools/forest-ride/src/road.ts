// The asphalt: the ride's road as a ribbon over the bench cut into the terrain, the city's streets as ribbons on the ground,
// painted in the shader; and the distance map the grass reads.
import * as THREE from 'three/webgpu';
import { attribute, texture, uniform, float, vec2, vec3, uv, positionLocal, smoothstep, mix, mx_noise_float, normalMap, positionWorld } from 'three/tsl';
import type { Float, Vec2 } from './types.ts';
import { curve } from './planet.ts';
import { POINTS, course, halfWidthAt, heightAt, lineAt } from './course.ts';
import { ROADS, SQUARE, type Square } from './world.ts';

let mapTex: THREE.DataTexture | null = null;
const mapCentre = uniform(new THREE.Vector2());
/** The distance map's texture: its texels come with the first square. */
function roadMap(): THREE.DataTexture {
  if (mapTex) return mapTex;
  mapTex = new THREE.DataTexture(new Uint16Array(ROADS.res * ROADS.res), ROADS.res, ROADS.res, THREE.RedFormat, THREE.HalfFloatType);
  mapTex.magFilter = mapTex.minFilter = THREE.LinearFilter;
  return mapTex;
}
export function updateRoadMap(s: Square): void {
  const t = roadMap();
  (t.image.data as Uint16Array).set(s.roads);
  t.needsUpdate = true;
  mapCentre.value.set(s.cx, s.cz);
}
/** In a shader: metres from world xz `p` to the asphalt's edge (negative on it; ROADS.far away from it). */
export function roadDistanceNode(p: Vec2): Float {
  const q = p.sub(mapCentre).add(ROADS.half).div(ROADS.half * 2);
  const inside = q.x.greaterThan(0).and(q.x.lessThan(1)).and(q.y.greaterThan(0)).and(q.y.lessThan(1));
  return inside.select(texture(roadMap(), q).r, float(ROADS.far));
}

function asphaltTexture(name: string, srgb: boolean): THREE.Texture {
  const t = new THREE.TextureLoader().load(`./textures/asphalt_${name}.jpg`);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** The paint: a country road's double yellow line and white edges, a street's lanes, a bike path's dashed middle. */
const KIND = { road: 0, street: 1, path: 2 };
function asphalt(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
  // uv: metres right of the middle, metres along; lane: half width, lanes, KIND, 1 on a one-way street
  const m = uv(), u = m.x, along = m.y, lane = attribute<'vec4'>('lane', 'vec4'), half = lane.x, tile = m.div(3.2);
  const line = (at: Float | number, w: number): Float => float(1).sub(smoothstep(w / 2 - 0.015, w / 2 + 0.015, u.sub(at).abs()));
  const is = (k: number): Float => float(1).sub(smoothstep(0.4, 0.6, lane.z.sub(k).abs()));
  const dashes = float(1).sub(smoothstep(0.48, 0.5, along.div(6).fract()));
  const wear = smoothstep(-0.55, 0.15, mx_noise_float(vec2(u.mul(9), along.mul(3)))).mul(0.45).add(0.5);
  const patches = mx_noise_float(positionWorld.xz.mul(0.13)).mul(0.12).add(1);
  const tar = texture(asphaltTexture('diff', true), tile).rgb.mul(0.8).mul(patches);
  // between a street's lanes: the nearest lane edge that isn't the kerb
  const width = half.mul(2).div(lane.y), edge = u.add(half).div(width).round(), inner = smoothstep(0.4, 0.6, edge).mul(float(1).sub(smoothstep(lane.y.sub(0.6), lane.y.sub(0.4), edge)));
  const laneLine = line(edge.mul(width).sub(half), 0.12).mul(inner).mul(dashes);
  const double = line(-0.12, 0.1).add(line(0.12, 0.1)), sides = line(half.sub(0.25), 0.12).add(line(half.sub(0.25).negate(), 0.12));
  const twoWay = float(1).sub(lane.w);
  const white = sides.mul(is(KIND.road)).add(laneLine.mul(is(KIND.street)).mul(mix(1, smoothstep(0.2, 0.3, u.abs()), twoWay)));
  const yellow = double.mul(is(KIND.road).add(is(KIND.street).mul(twoWay))).add(line(0, 0.1).mul(dashes).mul(is(KIND.path)));
  mat.colorNode = mix(mix(tar, vec3(0.62), white.mul(wear).min(1)), vec3(0.62, 0.4, 0.045), yellow.mul(wear).min(1));
  mat.normalNode = normalMap(texture(asphaltTexture('nor_gl', false), tile), vec2(0.6, 0.6));
  mat.positionNode = curve(positionLocal);
  return mat;
}

/** A ribbon's vertices: 5 across at each point of a line. */
class Ribbons {
  readonly pos: number[] = [];
  readonly tex: number[] = [];
  readonly lane: number[] = [];
  /** Each quad strip between two points: its first vertex, and where it is. */
  readonly rows: { v: number; x: number; z: number }[] = [];
  add(pts: [number, number, number][], along: number[], half: (i: number) => number, lanes: number, kind: number, one: number): void {
    pts.forEach(([x, y, z], i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], tx = b[0] - a[0], tz = b[2] - a[2], l = Math.hypot(tx, tz) || 1;
      const h = half(i), v = this.pos.length / 3;
      [-h - 0.5, -h, 0, h, h + 0.5].forEach((u, k) => {
        const px = x - (tz / l) * u, pz = z + (tx / l) * u;
        // (a street lies on the ground on both its sides; the ride's road is level across, over its bench)
        const base = kind === KIND.street ? heightAt(px, pz) + 0.1 : y;
        this.pos.push(px, base + (k === 0 || k === 4 ? -0.2 : 0.02 - Math.abs(u) * 0.015), pz);
        this.tex.push(u, along[i]);
        this.lane.push(h, lanes, kind, one);
      });
      if (i) this.rows.push({ v, x, z });
    });
  }
  mesh(name: string, mat: THREE.MeshStandardNodeMaterial) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.tex, 2));
    geo.setAttribute('lane', new THREE.Float32BufferAttribute(this.lane, 4));
    const all = new THREE.Uint32BufferAttribute(new Uint32Array(this.rows.length * 24), 1);
    const cut = (s: { cx: number; cz: number }, reach: number): void => {
      let n = 0;
      const idx = all.array;
      for (const { v, x, z } of this.rows) {
        if (Math.max(Math.abs(x - s.cx), Math.abs(z - s.cz)) > reach) continue;
        for (let k = 1; k < 5; k++) { const q = v + k; idx[n++] = q - 6; idx[n++] = q - 5; idx[n++] = q - 1; idx[n++] = q - 5; idx[n++] = q; idx[n++] = q - 1; }
      }
      all.needsUpdate = true;
      geo.setDrawRange(0, n);
    };
    cut({ cx: 0, cz: 0 }, Infinity); // (all of it, for the normals)
    geo.setIndex(all);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = name;
    return { mesh, cut };
  }
}

/** The road and the streets; `cut` keeps what lies on the detailed square (past it the ground is too coarse for them). */
export function createRoads(sq: Square): { meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardNodeMaterial>[]; cut: (s: Square) => void } {
  const mat = asphalt(), ride = new Ribbons(), i = Array.from({ length: POINTS }, (_, k) => k);
  // (cut where the width changes: a bike path's paint isn't a road's)
  for (let from = 0; from < POINTS - 1; ) {
    let to = from + 1;
    while (to < POINTS - 1 && halfWidthAt(to) === halfWidthAt(from)) to++;
    const part = i.slice(from, to + 1), h = halfWidthAt(from);
    ride.add(part.map(lineAt), part.map((k) => k * course.step), () => h, 2, h < 2 ? KIND.path : KIND.road, 0);
    from = to;
  }
  const parts = [ride.mesh('road', mat)];
  if (course.streets.length) {
    const town = new Ribbons();
    for (const s of course.streets) {
      const pts: [number, number, number][] = [], along: number[] = [];
      for (let k = 0, d = 0; k < s.p.length; k += 2) {
        if (k) d += Math.hypot(s.p[k] - s.p[k - 2], s.p[k + 1] - s.p[k - 1]);
        pts.push([s.p[k], 0, s.p[k + 1]]);
        along.push(d);
      }
      town.add(pts, along, () => s.w / 2, s.n, KIND.street, s.one);
    }
    parts.push(town.mesh('streets', mat));
  }
  const cut = (s: Square): void => parts.forEach((p) => p.cut(s, SQUARE / 2 - 8));
  cut(sq);
  updateRoadMap(sq);
  return { meshes: parts.map((p) => p.mesh), cut };
}
