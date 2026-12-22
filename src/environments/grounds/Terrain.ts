import { fbm, smoothstep, valueNoise } from "./noise";
import { buildLoop, smoothProfile, type RoadPoint } from "./Road";

/** Layout of the Proving Grounds, all in metres. */
export const LAYOUT = {
  size: 400,
  /** Terrain grid spacing. */
  cell: 2,
  /** Height of the paved apron where the player arrives and the jumps stand. */
  apron: { y: 4, minX: -28, maxX: 126, minZ: -46, maxZ: 4 },
  /** Level ground for the demolition structure. */
  site: { x: 75, z: 75, radius: 24, y: 6 },
  lake: { x: -92, z: 58, rx: 42, rz: 33, surface: 0, bed: -5 },
  road: {
    halfWidth: 5,
    /** Level shoulder beyond the asphalt, then the width over which it blends into the hills. */
    shoulder: 2.5,
    blend: 15,
    controls: [
      [20, -80], [72, -84], [122, -76], [148, -36], [136, 12], [148, 62], [136, 116], [96, 148], [40, 146],
      [-18, 134], [-78, 146], [-134, 124], [-153, 64], [-146, 4], [-112, -44], [-70, -70], [-26, -76],
    ] as ReadonlyArray<readonly [number, number]>,
  },
  /** Where the rim of hills that closes off the map starts to rise. */
  rimStart: 164,
  rimHeight: 40,
} as const;

const SEED = 7;

/** Ground before anything is built on it: rolling hills, never low enough to flood, closed in by a rim. */
function wild(x: number, z: number): number {
  const hills = 6.5 + fbm(x / 95, z / 95, 4, SEED) * 17;
  const soft = 2.6 + Math.log1p(Math.exp((hills - 2.6) * 0.9)) / 0.9; // a floor without a crease
  const edge = Math.max(Math.abs(x), Math.abs(z)) + valueNoise(x / 22, z / 22, SEED + 50) * 5;
  const rim = smoothstep(LAYOUT.rimStart, LAYOUT.size / 2 + 6, edge) * LAYOUT.rimHeight * (0.85 + 0.25 * valueNoise(x / 34, z / 34, SEED + 60));
  return soft + rim;
}

/** Signed distance outside a rounded rectangle; negative inside. */
function outsideApron(x: number, z: number): number {
  const a = LAYOUT.apron;
  const dx = Math.max(a.minX - x, x - a.maxX);
  const dz = Math.max(a.minZ - z, z - a.maxZ);
  return dx > 0 && dz > 0 ? Math.hypot(dx, dz) : Math.max(dx, dz);
}

/** 1 on the pad, falling to 0 over `blend` metres. Two metres past the edge stay level so no triangle dips into it. */
const pad = (distance: number, blend: number) => 1 - smoothstep(3, 3 + blend, distance);

/** Position within the lake basin: 0 at the centre, 1 on the rim ellipse. */
export function lakeDistance(x: number, z: number): number {
  const l = LAYOUT.lake;
  return Math.hypot((x - l.x) / l.rx, (z - l.z) / l.rz);
}

export interface Terrain {
  /** Vertices per side. */
  n: number;
  heights: Float32Array;
  /** Distance to the road's centre line at each vertex, m (capped). */
  roadDistance: Float32Array;
  road: RoadPoint[];
  heightAt(x: number, z: number): number;
}

export function generateTerrain(): Terrain {
  const { size, cell } = LAYOUT;
  const n = size / cell + 1;
  const half = size / 2;
  const heights = new Float32Array(n * n);
  const { apron, site, lake } = LAYOUT;

  const shaped = (x: number, z: number): number => {
    let h = wild(x, z);
    // Dig the basin first; the surface plane then finds its own shoreline.
    h = lake.bed + (h - lake.bed) * smoothstep(0.35, 1.25, lakeDistance(x, z));
    h += (apron.y - h) * pad(outsideApron(x, z), 22);
    h += (site.y - h) * pad(Math.hypot(x - site.x, z - site.z) - site.radius, 20);
    return h;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = shaped(i * cell - half, j * cell - half);

  const road = buildLoop(LAYOUT.road.controls);
  for (const p of road) p.y = shaped(p.x, p.z);
  smoothProfile(road, 10, 3);

  // Stamp the road: every vertex near it takes the height of the closest point on the centre line.
  const { halfWidth, shoulder, blend } = LAYOUT.road;
  const level = halfWidth + shoulder;
  const reach = level + blend;
  const roadDistance = new Float32Array(n * n).fill(reach);
  const roadHeight = new Float32Array(n * n);
  for (let k = 0; k < road.length; k++) {
    const p = road[k];
    const q = road[(k + 1) % road.length];
    const dx = q.x - p.x;
    const dz = q.z - p.z;
    const l2 = dx * dx + dz * dz;
    const i0 = Math.max(0, Math.floor((p.x - reach + half) / cell));
    const i1 = Math.min(n - 1, Math.ceil((p.x + reach + half) / cell));
    const j0 = Math.max(0, Math.floor((p.z - reach + half) / cell));
    const j1 = Math.min(n - 1, Math.ceil((p.z + reach + half) / cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const x = i * cell - half;
        const z = j * cell - half;
        const t = Math.min(1, Math.max(0, ((x - p.x) * dx + (z - p.z) * dz) / l2));
        const d = Math.hypot(x - p.x - dx * t, z - p.z - dz * t);
        const at = j * n + i;
        if (d >= roadDistance[at]) continue;
        roadDistance[at] = d;
        roadHeight[at] = p.y + (q.y - p.y) * t;
      }
    }
  }
  for (let at = 0; at < heights.length; at++) {
    if (roadDistance[at] < reach) heights[at] += (roadHeight[at] - heights[at]) * (1 - smoothstep(level, reach, roadDistance[at]));
  }

  const heightAt = (x: number, z: number): number => {
    const gx = Math.min(n - 1.0001, Math.max(0, (x + half) / cell));
    const gz = Math.min(n - 1.0001, Math.max(0, (z + half) / cell));
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const fx = gx - i;
    const fz = gz - j;
    const b = heights[j * n + i + 1];
    const c = heights[(j + 1) * n + i];
    // The same two triangles the mesh and the collider use.
    if (fx + fz <= 1) {
      const a = heights[j * n + i];
      return a + (b - a) * fx + (c - a) * fz;
    }
    const d = heights[(j + 1) * n + i + 1];
    return d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
  };
  return { n, heights, roadDistance, road, heightAt };
}

/** Triangles of the grid, two per cell, split along the same diagonal as Terrain.heightAt. */
export function terrainIndices(n: number): Uint32Array {
  const out = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      const c = a + n;
      out[k++] = a;
      out[k++] = a + 1;
      out[k++] = c;
      out[k++] = a + 1;
      out[k++] = c + 1;
      out[k++] = c;
    }
  }
  return out;
}
