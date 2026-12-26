// A course's file (public/courses/<id>.bin, made by make-course.cjs): a gzipped JSON header and its arrays.
export interface Grid { n: number; half: number; step: number; lo: number; hi: number }
export interface Street { p: number[]; w: number; n: number; one: number }
type XZ = [number, number];
export interface CourseHead {
  id: string; name: string; loop: boolean; laps: number;
  step: number; // m between the line's points
  sea: boolean; // the sea lies at height 0
  base: number; // the height (m above the sea) that is y = 0
  near: Grid; far: Grid;
  streets: Street[]; town: string;
  bridge: { south: XZ; towerS: XZ; towerN: XZ; north: XZ } | null;
}
export interface CourseData extends CourseHead {
  heights: Uint16Array<ArrayBuffer>; cover: Uint8Array<ArrayBuffer>;
  farHeights: Uint16Array<ArrayBuffer>; farCover: Uint8Array<ArrayBuffer>;
  /** The road's centre line (x, height, z) and its half width at each point. */
  line: Float32Array<ArrayBuffer>; wide: Float32Array<ArrayBuffer>;
  /** 8 bytes each: x, z (int16, half metres), width, depth (half metres), angle (7 bits) + pitched roof, height (half metres). */
  buildings: Uint8Array<ArrayBuffer>;
}

export async function loadCourse(id: string): Promise<CourseData> {
  const res = await fetch(`./courses/${id}.bin`);
  if (!res.ok || !res.body) throw new Error(`The course "${id}" did not load (${res.status}).`);
  const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const len = new DataView(buf).getUint32(0, true), at = 4 + len;
  const { parts, ...head } = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len))) as CourseHead & { parts: Record<string, [number, number]> };
  const cut = (k: string): ArrayBuffer => buf.slice(at + parts[k][0], at + parts[k][0] + parts[k][1]);
  return {
    ...head,
    heights: new Uint16Array(cut('near')), cover: new Uint8Array(cut('cover')), farHeights: new Uint16Array(cut('far')), farCover: new Uint8Array(cut('farCover')),
    line: new Float32Array(cut('line')), wide: new Float32Array(cut('wide')), buildings: new Uint8Array(cut('buildings')),
  };
}
