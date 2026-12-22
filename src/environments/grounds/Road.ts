/** One point of the road's centre line. */
export interface RoadPoint {
  x: number;
  z: number;
  /** Surface height, m. Filled in by the terrain. */
  y: number;
  /** Unit direction of travel. */
  tx: number;
  tz: number;
  /** Distance from the start line, m. */
  s: number;
}

/** Distance between road points, m. */
const SPACING = 2;

/** A closed Catmull-Rom loop through `controls`, resampled to even spacing. */
export function buildLoop(controls: ReadonlyArray<readonly [number, number]>): RoadPoint[] {
  const n = controls.length;
  const dense: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [controls[(i + n - 1) % n], controls[i], controls[(i + 1) % n], controls[(i + 2) % n]];
    for (let k = 0; k < 64; k++) {
      const t = k / 64;
      const at = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
      dense.push([at(p0[0], p1[0], p2[0], p3[0]), at(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  let total = 0;
  const lengths = dense.map((p, i) => {
    const q = dense[(i + 1) % dense.length];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    total += l;
    return l;
  });
  const count = Math.round(total / SPACING);
  const step = total / count;
  const out: RoadPoint[] = [];
  let seg = 0;
  let before = 0;
  for (let i = 0; i < count; i++) {
    const s = i * step;
    while (before + lengths[seg] < s) before += lengths[seg++];
    const p = dense[seg];
    const q = dense[(seg + 1) % dense.length];
    const t = (s - before) / lengths[seg];
    out.push({ x: p[0] + (q[0] - p[0]) * t, z: p[1] + (q[1] - p[1]) * t, y: 0, tx: 0, tz: 1, s });
  }
  for (let i = 0; i < count; i++) {
    const a = out[(i + count - 1) % count];
    const b = out[(i + 1) % count];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    out[i].tx = (b.x - a.x) / l;
    out[i].tz = (b.z - a.z) / l;
  }
  return out;
}

/** Averages the height profile over `reach` points either way, so the road rolls instead of bumping. */
export function smoothProfile(road: RoadPoint[], reach: number, passes: number): void {
  const n = road.length;
  for (let p = 0; p < passes; p++) {
    const y = road.map((r) => r.y);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let k = -reach; k <= reach; k++) sum += y[(i + k + n) % n];
      road[i].y = sum / (2 * reach + 1);
    }
  }
}
