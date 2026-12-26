// What people built, and the sea: the buildings (their footprints and heights from the map), the Golden Gate Bridge, and the
// water where the course lies by the coast. They stand still for the whole course; only what's near the rider is drawn.
import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, float, mix, mx_noise_float, normalGeometry, positionGeometry, positionLocal, positionWorld, smoothstep, transformNormalToView, uniform, vec2, vec3 } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { curve, dropAt, viewerPos } from './planet.ts';
import { course, heightAt } from './course.ts';
import { mulberry32 } from './noise.ts';

const CHUNK = 1024, SEEN = 6500; // m: buildings are culled and drawn by squares of this side, up to this far

/** A box standing on y = 0, 1 a side, open below; `gable`: a pitched roof instead of a box. */
function unit(gable: boolean): THREE.BufferGeometry {
  if (!gable) return new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const g = new THREE.BufferGeometry(), a = [-0.54, 0, -0.54], b = [0.54, 0, -0.54], c = [0.54, 0, 0.54], d = [-0.54, 0, 0.54], e = [-0.54, 1, 0], f = [0.54, 1, 0];
  g.setAttribute('position', new THREE.Float32BufferAttribute([d, c, f, d, f, e, b, a, e, b, e, f, a, d, e, c, b, f].flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** Walls with rows of windows by the metre, a plain roof. */
function wallMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  const size = attribute<'vec3'>('size', 'vec3'), tone = attribute<'vec3'>('tone', 'vec3'), n = normalGeometry, p = positionGeometry.mul(size);
  const side = n.x.abs().greaterThan(0.5), u = side.select(p.z, p.x), v = p.y.sub(attribute<'float'>('foot', 'float')), wide = side.select(size.z, size.x);
  // whole windows: as many as fit the wall
  const cols = wide.div(3).add(0.05).floor().max(1), fu = u.div(wide).add(0.5).mul(cols).fract(), fv = v.div(2.9).fract();
  const near = float(1).sub(smoothstep(250, 700, positionWorld.sub(cameraPosition).length()));
  const pane = smoothstep(0.22, 0.25, fu).mul(smoothstep(0.22, 0.25, fu.oneMinus())).mul(smoothstep(0.34, 0.37, fv)).mul(smoothstep(0.16, 0.19, fv.oneMinus()));
  const wall = smoothstep(0.5, 0.6, n.y.abs()).oneMinus(), glass = mix(float(0.2), pane, near).mul(wall).mul(smoothstep(0, 0.1, v));
  const dirt = mx_noise_float(positionWorld.xz.mul(0.35).add(positionWorld.y.mul(0.2))).mul(0.1).add(0.95);
  mat.colorNode = mix(mix(vec3(0.27, 0.26, 0.25), tone, wall).mul(dirt), vec3(0.045, 0.06, 0.075), glass);
  mat.roughnessNode = mix(float(0.92), float(0.25), glass.mul(near));
  mat.positionNode = curve(positionLocal);
  return mat;
}
function roofMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
  const tone = attribute<'vec3'>('tone', 'vec3');
  mat.colorNode = tone.mul(mx_noise_float(positionWorld.xz.mul(1.3)).mul(0.15).add(0.9));
  mat.positionNode = curve(positionLocal);
  return mat;
}

function buildings(group: THREE.Group): { mesh: THREE.InstancedMesh; x: number; z: number }[] {
  const b = course.buildings, dv = new DataView(b.buffer, b.byteOffset, b.byteLength), brick = course.town === 'brick' && !course.sea;
  const cells = new Map<string, number[]>();
  for (let o = 0; o + 8 <= b.length; o += 8) {
    const k = `${Math.floor(dv.getInt16(o, true) / 2 / CHUNK)},${Math.floor(dv.getInt16(o + 2, true) / 2 / CHUNK)}`, list = cells.get(k);
    if (list) list.push(o);
    else cells.set(k, [o]);
  }
  const walls = wallMaterial(), roofs = roofMaterial(), box = unit(false), gable = unit(true), out: ReturnType<typeof buildings> = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), pos = new THREE.Vector3(), scale = new THREE.Vector3();
  const TONES = brick
    ? [[0.26, 0.13, 0.09], [0.31, 0.165, 0.115], [0.21, 0.11, 0.08], [0.42, 0.38, 0.32], [0.5, 0.48, 0.44], [0.33, 0.32, 0.3], [0.29, 0.19, 0.15]]
    : [[0.62, 0.58, 0.5], [0.7, 0.68, 0.62], [0.5, 0.46, 0.4], [0.42, 0.45, 0.45], [0.55, 0.4, 0.3]];
  for (const [key, list] of cells) {
    const [ci, cj] = key.split(',').map(Number), pitched = list.filter((o) => b[o + 6] >> 7);
    const make = (geo: THREE.BufferGeometry, mat: THREE.Material, of: number[], roof: boolean): void => {
      if (!of.length) return;
      const g = geo.clone(), size = new Float32Array(of.length * 3), tone = new Float32Array(of.length * 3), foot = new Float32Array(of.length), mesh = new THREE.InstancedMesh(g, mat, of.length);
      of.forEach((o, i) => {
        const x = dv.getInt16(o, true) / 2, z = dv.getInt16(o + 2, true) / 2, w = b[o + 4] / 2, d = b[o + 5] / 2, ang = ((b[o + 6] & 127) / 127) * Math.PI, h = b[o + 7] / 2;
        const rnd = mulberry32(o + 1), ground = heightAt(x, z), t = TONES[Math.floor(rnd() * TONES.length)], f = 0.85 + rnd() * 0.3;
        q.setFromAxisAngle(up, -ang);
        if (roof) {
          // (the ridge runs along the longer side)
          const long = w >= d;
          if (!long) q.multiply(new THREE.Quaternion().setFromAxisAngle(up, Math.PI / 2));
          m.compose(pos.set(x, ground + h, z), q, scale.set(long ? w : d, Math.min(w, d) * 0.28, long ? d : w));
        } else {
          // (into the ground as far as it falls away under the corners)
          const cs = Math.cos(ang) / 2, sn = Math.sin(ang) / 2;
          let low = ground;
          for (const [e, f2] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) low = Math.min(low, heightAt(x + e * w * cs - f2 * d * sn, z + e * w * sn + f2 * d * cs));
          foot[i] = ground - low + 1.5;
          m.compose(pos.set(x, ground - foot[i], z), q, scale.set(w, h + foot[i], d));
        }
        mesh.setMatrixAt(i, m);
        size.set([w, h + foot[i], d], i * 3);
        tone.set(roof ? (brick ? [0.27 * f, 0.13 * f, 0.09 * f] : [0.2 * f, 0.19 * f, 0.18 * f]) : t.map((v) => v * f), i * 3);
      });
      g.setAttribute('size', new THREE.InstancedBufferAttribute(size, 3));
      g.setAttribute('foot', new THREE.InstancedBufferAttribute(foot, 1));
      g.setAttribute('tone', new THREE.InstancedBufferAttribute(tone, 3));
      mesh.computeBoundingSphere();
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.name = roof ? 'roofs' : 'buildings';
      group.add(mesh);
      out.push({ mesh, x: (ci + 0.5) * CHUNK, z: (cj + 0.5) * CHUNK });
    };
    make(box, walls, list, false);
    make(gable, roofs, pitched, true);
  }
  return out;
}

/** The sea at height 0, out to the horizon: dark water that takes the sky's light at a low angle. */
function sea(): { mesh: THREE.Mesh; update: () => void } {
  const geo = new THREE.PlaneGeometry(60000, 60000, 160, 160).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.22, metalness: 0 });
  const at = uniform(new THREE.Vector3()), p = positionWorld.xz;
  mat.positionNode = positionLocal.sub(vec3(0, dropAt(positionLocal.add(at)), 0));
  const far = positionWorld.sub(viewerPos).length(), calm = float(1).sub(smoothstep(300, 5000, far).mul(0.85));
  const wave = vec2(mx_noise_float(p.mul(0.045)).add(mx_noise_float(p.mul(0.19)).mul(0.5)), mx_noise_float(p.mul(0.05).add(31)).add(mx_noise_float(p.mul(0.21).add(7)).mul(0.5))).mul(0.12).mul(calm);
  const nrm = vec3(wave.x, 1, wave.y).normalize();
  mat.normalNode = transformNormalToView(nrm);
  const facing = cameraPosition.sub(positionWorld).normalize().dot(nrm).max(0), fresnel = facing.oneMinus().pow(4).mul(0.75).add(0.04);
  mat.colorNode = mix(vec3(0.012, 0.05, 0.06), vec3(0.02, 0.07, 0.075), mx_noise_float(p.mul(0.002)).mul(0.5).add(0.5));
  mat.emissiveNode = vec3(0.3, 0.42, 0.55).mul(fresnel);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.name = 'sea';
  return {
    mesh,
    update: () => {
      const v = viewerPos.value, snap = 375;
      mesh.position.set(Math.round(v.x / snap) * snap, 0, Math.round(v.z / snap) * snap);
      at.value.copy(mesh.position);
    },
  };
}

/** The Golden Gate Bridge: 227 m towers, the deck 67 m over the water, the cables and hangers. */
function goldenGate(b: NonNullable<typeof course.bridge>): THREE.Mesh {
  const parts: THREE.BufferGeometry[] = [], m = new THREE.Matrix4(), X = new THREE.Vector3(1, 0, 0);
  /** A bar from p to q, `w` wide and `h` high. */
  const bar = (p: THREE.Vector3, q: THREE.Vector3, w: number, h: number): void => {
    const d = q.clone().sub(p), l = d.length(), g = new THREE.BoxGeometry(l, h, w);
    g.applyMatrix4(m.compose(p.clone().add(q).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(X, d.normalize()), new THREE.Vector3(1, 1, 1)));
    parts.push(g);
  };
  const S = new THREE.Vector3(b.towerS[0], 0, b.towerS[1]), N = new THREE.Vector3(b.towerN[0], 0, b.towerN[1]);
  const dir = N.clone().sub(S).normalize(), across = new THREE.Vector3(-dir.z, 0, dir.x), yaw = new THREE.Quaternion().setFromUnitVectors(X, dir);
  const at = (o: THREE.Vector3, along: number, side: number, y: number): THREE.Vector3 => o.clone().addScaledVector(dir, along).addScaledVector(across, side).setY(y);
  const box = (o: THREE.Vector3, along: number, side: number, y0: number, y1: number, l: number, w: number): void => {
    const g = new THREE.BoxGeometry(l, y1 - y0, w);
    g.applyMatrix4(m.compose(at(o, along, side, (y0 + y1) / 2), yaw, new THREE.Vector3(1, 1, 1)));
    parts.push(g);
  };
  const SIDE = 13.7, TOP = 227, DECK = 75;
  for (const T of [S, N]) {
    for (const s of [-SIDE, SIDE]) { box(T, 0, s, -10, 76, 16, 10); box(T, 0, s, 76, 130, 13, 8.5); box(T, 0, s, 130, 180, 11, 7.5); box(T, 0, s, 180, TOP, 9, 6.5); }
    for (const [y, h] of [[60, 9], [118, 11], [165, 9], [208, 9]]) box(T, 0, 0, y, y + h, 6, SIDE * 2);
  }
  const span = S.distanceTo(N), shoreS = 343, shoreN = 343;
  const deckS = new THREE.Vector3(b.south[0], DECK - 8, b.south[1]), deckN = new THREE.Vector3(b.north[0], DECK - 6, b.north[1]);
  bar(at(S, 0, 0, DECK - 3.8), at(N, 0, 0, DECK - 3.8), 27, 7.6);
  bar(deckS, at(S, 0, 0, DECK - 3.8), 27, 7.6);
  bar(at(N, 0, 0, DECK - 3.8), deckN, 27, 7.6);
  for (const s of [-SIDE, SIDE]) {
    const cable = (o: THREE.Vector3, from: number, to: number, y: (t: number) => number, n: number): void => {
      for (let i = 0; i < n; i++) {
        const t0 = i / n, t1 = (i + 1) / n, p = at(o, from + (to - from) * t0, s, y(t0)), q = at(o, from + (to - from) * t1, s, y(t1));
        bar(p, q, 1.6, 1.6);
        if (i && p.y > DECK + 3) bar(at(o, from + (to - from) * t0, s, DECK), p, 0.5, 0.5);
      }
    };
    cable(S, 0, span, (t) => DECK + 4 + (TOP - DECK - 4) * (2 * t - 1) ** 2, 48);
    cable(S, 0, -shoreS, (t) => TOP + (DECK - TOP) * t - 14 * Math.sin(Math.PI * t), 12);
    cable(N, 0, shoreN, (t) => TOP + (DECK - TOP) * t - 14 * Math.sin(Math.PI * t), 12);
  }
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, metalness: 0 });
  mat.colorNode = vec3(0.52, 0.075, 0.035);
  mat.positionNode = curve(positionLocal);
  const mesh = new THREE.Mesh(mergeGeometries(parts), mat);
  mesh.name = 'golden-gate';
  return mesh;
}

export function createScenery(cx: number, cz: number) {
  const group = new THREE.Group();
  group.name = 'scenery';
  const blocks = buildings(group), water = course.sea ? sea() : null;
  if (water) group.add(water.mesh);
  if (course.bridge) group.add(goldenGate(course.bridge));
  group.traverse((o) => (o.renderOrder = 1));
  const around = (x: number, z: number): void => {
    for (const c of blocks) c.mesh.visible = Math.hypot(c.x - x, c.z - z) < SEEN;
  };
  around(cx, cz);
  return { group, around, update: (): void => water?.update() };
}
