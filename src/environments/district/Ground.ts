import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Scene } from "@babylonjs/core/scene";
import { fbm, smoothstep, valueNoise } from "../grounds/noise";
import { heightAt, inside, PLAN, type Rect } from "./plan";
import { Solids, type RGB } from "./Solids";

/** Vertices lie on lines this far apart, m, shared by neighbouring pieces so that no cracks open between them. */
const CELL = 2;
/** How far the solid ground goes down, m. */
const DEEP = -14;

const { cutting: C, ramp: R, ledge: L, half: H, face: F, bay: B, road } = PLAN;

const lines = (from: number, to: number): number[] => {
  const out = [from];
  for (let v = Math.floor(from / CELL + 1) * CELL; v < to - 1e-6; v += CELL) out.push(v);
  out.push(to);
  return out;
};

/** A surface made of rectangles seen from above, finely enough divided for its colours to vary. */
class Sheet {
  private readonly positions: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  constructor(
    private readonly tile: number,
    private readonly paint: (x: number, y: number, z: number) => RGB,
  ) {}

  add([x0, x1, z0, z1]: Rect, y: (x: number, z: number) => number): void {
    const [xs, zs] = [lines(x0, x1), lines(z0, z1)];
    const first = this.positions.length / 3;
    zs.forEach((z, j) => {
      xs.forEach((x, i) => {
        const h = y(x, z);
        this.positions.push(x, h, z);
        this.uvs.push(x / this.tile, z / this.tile);
        const c = this.paint(x, h, z);
        this.colors.push(c[0], c[1], c[2], 1);
        if (i === 0 || j === 0) return;
        const d = first + j * xs.length + i;
        const [a, b, e] = [d - xs.length - 1, d - xs.length, d - 1];
        this.indices.push(a, b, e, b, d, e);
      });
    });
  }

  mesh(name: string, scene: Scene, material: Material): Mesh {
    const data = new VertexData();
    data.positions = this.positions;
    data.uvs = this.uvs;
    data.colors = this.colors;
    data.indices = this.indices;
    const normals: number[] = [];
    VertexData.ComputeNormals(data.positions, data.indices, normals);
    data.normals = normals;
    const mesh = new Mesh(name, scene);
    data.applyToMesh(mesh);
    mesh.material = material;
    mesh.receiveShadows = true;
    return mesh;
  }
}

const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

const EARTH: RGB = [0.25, 0.19, 0.13];
const WEEDS: RGB = [0.15, 0.2, 0.065];
const HARDCORE: RGB = [0.42, 0.38, 0.33];
const GRAVEL: RGB = [0.36, 0.335, 0.3];
const YARD: RGB = [0.2, 0.198, 0.19];
const BALLAST: RGB = [0.25, 0.22, 0.19];
const MUD: RGB = [0.17, 0.13, 0.095];

/** Where the lorries go: they have pressed the ground into dark, bare tracks. */
const TRACKS: ReadonlyArray<readonly (readonly [number, number])[]> = [
  [[-2, -8], [-2, -20], [6, -34], [24, -40], [28, -56]],
  [[24, 8], [25, 14], [33, 22], [44, 24], [47, 60]],
  [[-57, 8], [-58, 20], [-78, 30], [-100, 26]],
  [[-37, -40], [-60, -41], [-80, -54], [-97, -46]],
];

function trackDistance(x: number, z: number): number {
  let near = Infinity;
  for (const line of TRACKS) {
    for (let i = 1; i < line.length; i++) {
      const [[ax, az], [bx, bz]] = [line[i - 1], line[i]];
      const [dx, dz] = [bx - ax, bz - az];
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      near = Math.min(near, Math.hypot(x - ax - dx * t, z - az - dz * t));
    }
  }
  return near;
}

/** How overgrown a spot is, 0..1. */
export function overgrown(x: number, z: number): number {
  const patch = smoothstep(-0.05, 0.4, fbm(x / 17, z / 17, 3, 301));
  if (heightAt(x, z) < -0.5) return x > C.x0 && x < C.x1 && Math.abs(x - PLAN.bridge.x) > 9.5 ? 0.35 + 0.65 * patch : 0;
  const waste = 1 - smoothstep(0, 5, outside([-112, -41, 7, 60], x, z));
  const garden = 1 - smoothstep(0, 2, outside([-25, -9, 8, 60], x, z));
  const bank = 1 - smoothstep(1, 5, Math.abs(x - 50.5)); // the strip along the top of the cutting
  return Math.max(waste * 0.85, garden, z > 8 ? bank * 0.8 : 0) * patch;
}

const outside = ([x0, x1, z0, z1]: Rect, x: number, z: number): number => Math.max(x0 - x, x - x1, z0 - z, z - z1, 0);

function groundColour(x: number, y: number, z: number): RGB {
  const rough = valueNoise(x / 11, z / 11, 311) * 0.5 + 0.5;
  let c = mix(YARD, GRAVEL, rough * 0.65);
  if (y < -0.5) c = mix(BALLAST, EARTH, smoothstep(6, 11, Math.abs(x - PLAN.bridge.x)) * 0.8);
  else {
    const wobble = valueNoise(x / 6, z / 6, 312) * 2;
    c = mix(c, EARTH, (1 - smoothstep(-1, 4, outside([-113, -40, 6.5, 60], x, z) + wobble)) * 0.9);
    c = mix(c, EARTH, (1 - smoothstep(-1, 2, outside([-26, -8.5, 7, 60], x, z))) * 0.8);
    c = mix(c, HARDCORE, 1 - smoothstep(-1, 3, outside([-7, 38, 8, 47], x, z) + wobble));
    c = mix(c, GRAVEL, (1 - smoothstep(0, 4, outside([-24, 42, -62, -9], x, z) + wobble)) * 0.9);
    // Damp patches, and old slabs showing through.
    c = mix(c, MUD, smoothstep(0.25, 0.7, valueNoise(x / 8, z / 8, 314)) * 0.7);
    c = mix(c, HARDCORE, smoothstep(0.35, 0.7, valueNoise(x / 13, z / 13, 315)) * 0.6);
    c = mix(c, WEEDS, overgrown(x, z) * 0.85);
    c = mix(c, MUD, (1 - smoothstep(1.6, 3.4, trackDistance(x, z) + valueNoise(x / 3, z / 3, 316) * 0.6)) * 0.75);
  }
  if (y < -0.5) c = mix(c, WEEDS, overgrown(x, z) * 0.85);
  const shade = 0.78 + 0.44 * (valueNoise(x / 4.3, z / 4.3, 313) * 0.5 + 0.5);
  return [c[0] * shade, c[1] * shade, c[2] * shade];
}

/** The ground of the whole district: one mesh, and under it solid blocks whose tops are exactly that surface. */
export function buildGround(scene: Scene, material: Material): { mesh: Mesh; solids: Solids } {
  const sheet = new Sheet(5, groundColour);
  const solids = new Solids();
  const level = (r: Rect, y: number) => {
    sheet.add(r, () => y);
    solids.solidBox(r, DEEP, y);
  };
  const ledge = C.x0 - L.width;
  level([-H, R.x0, -H, H], 0);
  for (const z of [[-H, R.end], [R.top, H]] as const) level([R.x0, ledge, ...z], 0);
  level([C.x1 + L.width, H, -H, H], 0);
  for (const [x0, x1, south] of [[ledge, C.x0, R.top], [C.x1, C.x1 + L.width, -H]] as const) {
    if (x0 === ledge) level([x0, x1, -H, R.end], 0);
    level([x0, x1, south, -L.half], 0);
    level([x0, x1, L.half, H], 0);
    level([x0, x1, -L.half, L.half], -L.depth);
  }
  level([C.x0, C.x1, F, H], 0);
  level([C.x0, C.x1, -H, -F], 0);

  // The way down.
  sheet.add([R.x0, R.x1, R.foot, R.top], (_, z) => (C.floor * (R.top - z)) / (R.top - R.foot));
  const [x0, x1] = [R.x0, R.x1];
  solids.solid([x0, x1].flatMap((x) => [new Vector3(x, 0, R.top), new Vector3(x, C.floor, R.foot), new Vector3(x, DEEP, R.foot), new Vector3(x, DEEP, R.top)]));
  level([R.x0, R.x1, R.end, R.foot], C.floor);

  // The bottom and the sloping sides.
  const inner = [C.x0 + C.run, C.x1 - C.run] as const;
  solids.solidBox([C.x0, C.x1, -F, F], DEEP, C.floor);
  sheet.add([inner[0], inner[1], -F, F], () => C.floor);
  sheet.add([C.x0, inner[0], R.end, B], () => C.floor);
  sheet.add([inner[1], C.x1, -B, B], () => C.floor);
  const slope = (top: number, foot: number, z0: number, z1: number) => {
    sheet.add([Math.min(top, foot), Math.max(top, foot), z0, z1], (x) => (C.floor * (x - top)) / (foot - top));
    solids.solid([z0, z1].flatMap((z) => [new Vector3(top, 0, z), new Vector3(foot, C.floor, z), new Vector3(top, C.floor, z)]));
  };
  slope(C.x0, inner[0], B, F);
  slope(C.x0, inner[0], -F, R.end);
  slope(C.x1, inner[1], B, F);
  slope(C.x1, inner[1], -F, -B);
  return { mesh: sheet.mesh("terrain", scene, material), solids };
}

const WALL: RGB = [0.36, 0.35, 0.33];
const COPING: RGB = [0.45, 0.44, 0.42];
const DARK: RGB = [0.012, 0.012, 0.014];

/** Retaining walls, bridge seats, parapets and tunnel mouths of the cutting. */
export function buildCutting(): Solids {
  const s = new Solids(2.4);
  const top = 1; // parapets
  const wall = (r: Rect, high = top) => {
    s.box(r[0], r[1], C.floor, high, r[2], r[3], WALL, { hide: ["y-"] });
    if (high > 0) s.box(r[0] - 0.06, r[1] + 0.06, high, high + 0.12, r[2] - 0.06, r[3] + 0.06, COPING);
  };
  const t = 0.5;
  // Abutments: the wall behind the bearings stops just under the street, which runs on over it.
  for (const side of [-1, 1]) {
    const edge = side < 0 ? C.x0 : C.x1;
    const span = (from: number, to: number) => [edge + side * Math.max(from, to), edge + side * Math.min(from, to)].sort((a, b) => a - b) as [number, number];
    const seat = span(0, L.width);
    s.box(...seat, C.floor, -L.depth, -L.half, L.half, WALL, { hide: ["y-"] });
    s.box(...span(L.width, L.width + t), C.floor, -0.02, -L.half, L.half, WALL, { hide: ["y-", "y+"] });
    wall([...span(0, t), L.half - 0.5, B + t]);
    wall([...span(0, t), side < 0 ? R.top : -B - t, -L.half + 0.5]);
  }
  // Wing walls where the slopes begin, a hand's breadth above the bank.
  const wing = (edge: number, side: number, z0: number, z1: number) => {
    const rise = 0.45;
    s.prism("z", [[edge, C.floor], [edge, rise], [edge + side * (C.run + rise * 1.5), C.floor]], z0, z1, COPING, { ends: WALL });
  };
  wing(C.x0, 1, B, B + t);
  wing(C.x0, 1, R.end - t, R.end);
  wing(C.x1, -1, B, B + t);
  wing(C.x1, -1, -B - t, -B);
  // The ramp: a wall against the street side and the end, and a parapet that goes down with it.
  wall([R.x0 - t, R.x0, R.end - t, R.top]);
  wall([R.x0, R.x1, R.end - t, R.end]);
  const p = 0.9;
  s.prism("x", [[R.top, C.floor], [R.top, p], [R.foot, C.floor + p], [R.foot, C.floor]], R.x1 - R.parapet, R.x1, WALL);

  for (const side of [-1, 1]) {
    const z = [side * F, side * (F - 0.8)].sort((a, b) => a - b) as [number, number];
    wall([C.x0, C.x1, ...z], 1.2);
    // The mouth is bricked up: a dark arch painted on the wall, inside a ring of stone.
    const arch = (r: number, out: number, color: RGB) => {
      const points = Array.from({ length: 17 }, (_, i) => {
        const a = (i / 16) * Math.PI;
        return new Vector3(PLAN.bridge.x + Math.cos(a) * r, C.floor + 1.6 + Math.sin(a) * r * 0.82, side * (F - 0.8 - out));
      });
      s.face([new Vector3(PLAN.bridge.x + r, C.floor, points[0].z), ...points, new Vector3(PLAN.bridge.x - r, C.floor, points[0].z)], new Vector3(0, 0, -side), color);
    };
    arch(5.4, 0.02, COPING);
    arch(4.8, 0.05, DARK);
  }
  return s;
}

const RUST: RGB = [0.16, 0.085, 0.05];
const SLEEPER: RGB = [0.09, 0.07, 0.055];

/** Two tracks nobody has used for years. Low enough to walk and drive over without a collider. */
export function buildTracks(): Solids {
  const s = new Solids(3);
  const y = C.floor;
  const length = F - 0.8;
  for (const track of [-2.6, 2.6]) {
    const x = PLAN.bridge.x + track;
    for (let z = -length + 0.4, i = 0; z < length; z += 0.75, i++) {
      if (valueNoise(i / 2.1, track, 321) < -0.55) continue; // rotted away
      s.box(x - 1.25, x + 1.25, y - 0.05, y + 0.045, z - 0.12, z + 0.12, SLEEPER, { hide: ["y-"], ghost: true });
    }
    for (const rail of [-0.72, 0.72]) {
      // A stretch has been stolen from the west track.
      const parts = track < 0 ? [[-length, 28], [46, length]] : [[-length, length]];
      for (const [z0, z1] of parts) s.box(x + rail - 0.035, x + rail + 0.035, y, y + 0.12, z0, z1, RUST, { hide: ["y-"], ghost: true });
    }
  }
  return s;
}

/** Asphalt, a centimetre above the ground. */
export function buildRoads(scene: Scene, material: Material): Mesh {
  const tint = (x: number, _y: number, z: number): RGB => {
    const k = 0.19 + 0.045 * valueNoise(x / 5, z / 5, 331) + 0.03 * valueNoise(x / 21, z / 21, 332);
    return [k, k, k * 1.03];
  };
  const sheet = new Sheet(4, tint);
  const y = () => 0.015;
  const w = road.half;
  const [west, east] = [PLAN.westStreet, PLAN.eastStreet];
  sheet.add([-F, west - w, -w, w], y);
  sheet.add([west - w, west + w, -F, F], y);
  sheet.add([west + w, C.x0 - L.width, -w, w], y);
  sheet.add([C.x1 + L.width, east - w, -w, w], y);
  sheet.add([east - w, east + w, -F, F], y);
  // Aprons: across the pavements into the yard, the two sites and down the ramp.
  for (const r of CROSSINGS) sheet.add(r, y);
  return sheet.mesh("roads", scene, material);
}

/** Where vehicles cross the pavement: the yard, the block's site, the waste ground, the ramp. */
export const CROSSINGS: readonly Rect[] = [
  [-7, 3, -9, -road.half],
  [20, 29, road.half, 9],
  [-62, -52, road.half, 9],
  [R.x0 + 0.2, R.x1 - 0.8, R.top, -road.half],
];

const FLAG: RGB = [0.42, 0.41, 0.39];
const KERB: RGB = [0.5, 0.49, 0.47];

/** Raised pavements with kerbstones along both sides of every street, broken at the crossings and junctions. */
export function buildPavements(): Solids {
  const s = new Solids(2.4);
  const { half: w, pavement: p, kerb: h } = road;
  const [west, east] = [PLAN.westStreet, PLAN.eastStreet];
  const strip = (along: "x" | "z", inner: number, outer: number, from: number, to: number) => {
    const stone = inner + Math.sign(outer - inner) * 0.18;
    for (const [a, b, color] of [[inner, stone, KERB], [stone, outer, FLAG]] as const) {
      const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
      if (along === "x") s.box(from, to, 0, h, lo, hi, color, { hide: ["y-"] });
      else s.box(lo, hi, 0, h, from, to, color, { hide: ["y-"] });
    }
  };
  /** Pieces of a pavement from `from` to `to` that no crossing interrupts. */
  const broken = (from: number, to: number, side: number): [number, number][] => {
    const cuts = CROSSINGS.filter((r) => Math.sign(r[2] + r[3]) === side && r[1] > from && r[0] < to).sort((a, b) => a[0] - b[0]);
    const out: [number, number][] = [];
    let at = from;
    for (const c of cuts) {
      if (c[0] > at) out.push([at, c[0]]);
      at = c[1];
    }
    if (at < to) out.push([at, to]);
    return out;
  };
  for (const side of [-1, 1]) {
    for (const [a, b] of [...broken(-F, west - p, side), ...broken(west + p, C.x0 - L.width, side)]) strip("x", side * w, side * p, a, b);
    strip("x", side * w, side * p, C.x1 + L.width, east - p);
    // The other streets run through; the main road's pavements meet theirs.
    for (const x of [west, east]) {
      const open = !(x === east && side > 0);
      for (const [a, b] of open ? [[-F, -w], [w, F]] : [[-F, F]]) strip("z", x + side * w, x + side * p, a, b);
    }
  }
  return s;
}

const WHITE: RGB = [0.62, 0.62, 0.58];
const YELLOW: RGB = [0.75, 0.5, 0.06];
const ORANGE: RGB = [0.85, 0.24, 0.03];

/** Markings on the roads and round the drop zones. */
export function buildPaint(scene: Scene, material: Material): Mesh {
  const s = new Solids(1.7);
  const patch = ([x0, x1, z0, z1]: Rect, y: number, color: RGB) =>
    s.face([new Vector3(x0, y, z0), new Vector3(x1, y, z0), new Vector3(x1, y, z1), new Vector3(x0, y, z1)], Vector3.Up(), color);
  const onRoad = 0.026;
  const w = road.half;
  const [west, east] = [PLAN.westStreet, PLAN.eastStreet];
  const dashes = (from: number, to: number, place: (a: number, b: number) => Rect) => {
    for (let a = from; a + 3 <= to; a += 6) patch(place(a, a + 3), onRoad, WHITE);
  };
  dashes(-F + 2, west - w - 4, (a, b) => [a, b, -0.06, 0.06]);
  dashes(west + w + 4, C.x0 - 6, (a, b) => [a, b, -0.06, 0.06]);
  for (const x of [west, east]) for (const [a, b] of [[-F + 2, -w - 4], [w + 4, F - 2]]) dashes(a, b, (c, d) => [x - 0.06, x + 0.06, c, d]);
  for (const side of [-1, 1]) {
    const z = side * (w - 0.45);
    for (const [a, b] of [[-F, west - w], [west + w, C.x0 - 1], [C.x1 + 1, east - w]]) for (const off of [0, 0.22]) patch([a, b, z - side * off - 0.05, z - side * off + 0.05], onRoad, YELLOW);
    // Give way at the main road.
    for (let i = 0; i < 6; i++) patch([west - w + 0.35 + i * 1.12, west - w + 0.95 + i * 1.12, side * (w + 0.35) - 0.12, side * (w + 0.35) + 0.12], onRoad, WHITE);
  }
  for (let i = 0; i < 6; i++) patch([east - w - 0.5, east - w - 0.25, -w + 0.35 + i * 1.12, -w + 0.95 + i * 1.12], onRoad, WHITE);
  // A zebra crossing from the yard to the house.
  for (let i = 0; i < 6; i++) patch([-17.5, -14.5, -w + 0.45 + i * 1.12, -w + 1.05 + i * 1.12], onRoad + 0.003, WHITE);

  const outline = (r: Rect, color: RGB) => {
    const [t, on, gap] = [0.35, 2.2, 0.8];
    const run = (from: number, to: number, place: (a: number, b: number) => Rect) => {
      const n = Math.round((to - from + gap) / (on + gap));
      const step = (to - from + gap) / n;
      for (let i = 0; i < n; i++) patch(place(from + i * step, from + (i + 1) * step - gap), 0.02, color);
    };
    for (const z of [r[2], r[3] - t]) run(r[0], r[1], (a, b) => [a, b, z, z + t]);
    for (const x of [r[0], r[1] - t]) run(r[2] + t + gap, r[3] - t - gap, (a, b) => [x, x + t, a, b]);
  };
  outline(PLAN.blockZone, YELLOW);
  outline(PLAN.chimneyZone, ORANGE);
  return s.mesh("paint", scene, material);
}

/** Rain that has nowhere to go. */
export function buildPuddles(scene: Scene, material: Material): Mesh {
  const s = new Solids();
  const spots = [[-9, -28, 1.8], [3, -23, 1.2], [9, -37, 2.2], [27, -47, 1.5], [-22, -24, 1.1], [-70, 24, 2.1], [-88, 31, 1.6], [-57, 13, 1.4], [28, 12.5, 1.5], [46, 31, 1.8], [-66, -42, 2], [-90, -45, 1.7], [-44, -39, 1.3], [35, 40, 1.4], [-22, 32, 1.2]];
  spots.forEach(([x, z, r], k) => {
    const rim = Array.from({ length: 18 }, (_, i) => {
      const a = (i / 18) * Math.PI * 2;
      const out = r * (0.75 + 0.4 * valueNoise(Math.cos(a) * 1.3 + k * 7, Math.sin(a) * 1.3, 341));
      return new Vector3(x + Math.cos(a) * out * 1.5, 0.012, z + Math.sin(a) * out);
    });
    s.face(rim, Vector3.Up(), [0.025, 0.022, 0.018]);
  });
  return s.mesh("puddles", scene, material);
}

/** Is this spot open ground, clear of roads, zones and buildings? */
export function isRoad(x: number, z: number): boolean {
  const p = road.pavement + 0.3;
  return Math.abs(z) < p || Math.abs(x - PLAN.westStreet) < p || Math.abs(x - PLAN.eastStreet) < p || CROSSINGS.some((r) => inside(r, x, z, 0.3));
}
