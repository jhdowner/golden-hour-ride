// What grows on each course and the colours of its land.
export interface Biome {
  /** How much of each land cover class (course.ts coverAt) carries trees, and bushes. */
  trees: number[];
  bushes: number[];
  /** Shares of pine, native woodland and eucalyptus by a noise value (0..1): pine below the first, native below the second. */
  kinds: [number, number];
  /** The highest the closed forest grows (m above the sea): above it, trees thin out into open moor. */
  treeline: number;
  /** Below this (m above the sea) the pine plantations give way to native woodland. */
  pineFrom: number;
  grassA: [number, number, number]; grassB: [number, number, number]; dirt: [number, number, number]; canopy: [number, number, number];
  /** Multiplies the blades' colour. */
  blades: [number, number, number];
}

const ANDES: Biome = {
  //      none trees shrub grass crops built bare snow water wet
  trees: [0, 1, 0.3, 0.05, 0.02, 0.09, 0.02, 0, 0, 0],
  bushes: [0, 0.35, 0.8, 0.09, 0.03, 0.02, 0.05, 0, 0, 0.1],
  kinds: [0.43, 0.57], treeline: 3250, pineFrom: 2350,
  grassA: [0.13, 0.21, 0.06], grassB: [0.2, 0.27, 0.085], dirt: [0.17, 0.15, 0.09], canopy: [0.05, 0.095, 0.03],
  blades: [1, 1, 1],
};
export const BIOMES: Record<string, Biome> = {
  patios: ANDES,
  choachi: ANDES,
  // the Marin Headlands: open coastal scrub over dry grass, cypress, pine and eucalyptus in the hollows
  hawkhill: {
    trees: [0, 0.45, 0.012, 0.004, 0, 0.08, 0.004, 0, 0, 0],
    bushes: [0, 0.4, 0.95, 0.3, 0.1, 0.06, 0.12, 0, 0, 0.2],
    kinds: [0.6, 0.66], treeline: 9000, pineFrom: 0,
    grassA: [0.25, 0.23, 0.095], grassB: [0.34, 0.29, 0.13], dirt: [0.27, 0.2, 0.13], canopy: [0.075, 0.095, 0.045],
    blades: [1.2, 0.98, 0.72],
  },
};
export const biomeOf = (id: string): Biome => BIOMES[id] ?? ANDES;
