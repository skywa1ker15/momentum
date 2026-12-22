import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { MaterialId } from "../materials/Materials";
import type { ObjectFactory, SandboxObject } from "../objects/ObjectFactory";
import type { Gusset } from "./bonds";

/** Members spawned in place, ready for StructureSystem.build. */
export interface Frame {
  members: SandboxObject[];
  gussets: Gusset[];
}

/** Places boxes relative to a building's middle at ground level. Boxes that no longer fit under the object limit are left out. */
class Builder {
  readonly members: SandboxObject[] = [];
  readonly gussets: Gusset[] = [];

  constructor(
    private readonly factory: ObjectFactory,
    private readonly origin: Vector3,
    private readonly material: MaterialId,
  ) {}

  /** A box by its lowest and highest corner. */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, material = this.material): SandboxObject | null {
    const position = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).addInPlace(this.origin);
    return this.add(new Vector3(x1 - x0, y1 - y0, z1 - z0), position, undefined, material);
  }

  /** A square bar in the plane z = `z` between two points, stopping `gap` short of each, bolted to `from` and `to`. */
  brace(x0: number, y0: number, x1: number, y1: number, z: number, side: number, gap: number, from: SandboxObject | null, to: SandboxObject | null): SandboxObject | null {
    const a = new Vector3(x0, y0, z).addInPlace(this.origin);
    const b = new Vector3(x1, y1, z).addInPlace(this.origin);
    const dir = b.subtract(a);
    const length = dir.length() - 2 * gap;
    dir.normalize();
    const bar = this.add(new Vector3(length, side, side), a.add(b).scaleInPlace(0.5), Quaternion.RotationAxis(Vector3.Forward(), Math.atan2(dir.y, dir.x)), this.material);
    if (!bar) return null;
    if (from) this.gussets.push({ a: from, b: bar, point: a.add(dir.scale(gap)), normal: dir, size: side });
    if (to) this.gussets.push({ a: bar, b: to, point: b.subtract(dir.scale(gap)), normal: dir, size: side });
    return bar;
  }

  private add(size: Vector3, position: Vector3, rotation: Quaternion | undefined, material: MaterialId): SandboxObject | null {
    const made = this.factory.spawn({ kind: "box", size, position, rotation, material });
    if (made) this.members.push(made);
    return made;
  }
}

export interface BlockPlan {
  /** Bays along x and z, and their width, m. */
  baysX: number;
  baysZ: number;
  bay: number;
  storeys: number;
  storey: number;
  column: number;
  slab: number;
  /** Height and thickness of the wall panels under the windows. */
  spandrel: readonly [number, number];
}

export const TOWER_BLOCK: BlockPlan = { baysX: 3, baysZ: 2, bay: 6, storeys: 12, storey: 3, column: 0.75, slab: 0.3, spandrel: [0.95, 0.15] };

/** A concrete frame, stripped for demolition: columns, floor slabs and the panels under the windows. */
export function concreteBlock(factory: ObjectFactory, at: Vector3, p: BlockPlan = TOWER_BLOCK): Frame {
  const b = new Builder(factory, at, "concrete");
  const h = p.column / 2;
  const x0 = (-p.baysX * p.bay) / 2;
  const z0 = (-p.baysZ * p.bay) / 2;
  const lineX = (i: number) => x0 + i * p.bay;
  const lineZ = (i: number) => z0 + i * p.bay;
  /** Slab edges run along the column lines, and round the outside of the outer columns. */
  const edge = (line: (i: number) => number, i: number, last: number) => line(i) + (i === 0 ? -h : i === last ? h : 0);
  for (let s = 0; s < p.storeys; s++) {
    const y = s * p.storey;
    const top = y + p.storey;
    for (let i = 0; i <= p.baysX; i++) for (let k = 0; k <= p.baysZ; k++) b.box(lineX(i) - h, lineX(i) + h, y, top - p.slab, lineZ(k) - h, lineZ(k) + h);
    for (let i = 0; i < p.baysX; i++) for (let k = 0; k < p.baysZ; k++) b.box(edge(lineX, i, p.baysX), edge(lineX, i + 1, p.baysX), top - p.slab, top, edge(lineZ, k, p.baysZ), edge(lineZ, k + 1, p.baysZ));
    const [high, thick] = p.spandrel;
    for (const side of [-1, 1]) {
      const z = side * (-z0 + h);
      for (let i = 0; i < p.baysX; i++) b.box(lineX(i) + h, lineX(i + 1) - h, top, top + high, Math.min(z, z - side * thick), Math.max(z, z - side * thick));
      const x = side * (-x0 + h);
      for (let k = 0; k < p.baysZ; k++) b.box(Math.min(x, x - side * thick), Math.max(x, x - side * thick), top, top + high, lineZ(k) + h, lineZ(k + 1) - h);
    }
  }
  return b;
}

export interface ChimneyPlan {
  height: number;
  courses: number;
  /** Outer width and wall thickness, m. */
  width: number;
  wall: number;
}

export const MILL_CHIMNEY: ChimneyPlan = { height: 40, courses: 16, width: 3.8, wall: 0.55 };

/** A square mill chimney: each course is four overlapping walls of two blocks, turned the other way round from the course below. Each wall takes in one of its two corners: with a wall of the foot gone, the chimney falls over that corner. */
export function brickChimney(factory: ObjectFactory, at: Vector3, p: ChimneyPlan = MILL_CHIMNEY): Frame {
  const b = new Builder(factory, at, "brick");
  const rise = p.height / p.courses;
  for (let c = 0; c < p.courses; c++) {
    const y0 = c * rise;
    const y1 = y0 + rise;
    // The top course overhangs like a cornice.
    const w = p.width / 2 + (c === p.courses - 1 ? 0.2 : 0);
    const t = p.wall + (c === p.courses - 1 ? 0.2 : 0);
    const mirror = c % 2 ? -1 : 1;
    for (let part = 0; part < 2; part++) {
      // Along each wall from one corner to the inside of the next.
      const s0 = -w + ((2 * w - t) * part) / 2;
      const s1 = -w + ((2 * w - t) * (part + 1)) / 2;
      const span = (u0: number, u1: number): [number, number] => (u0 < u1 ? [u0, u1] : [u1, u0]);
      const place = (u: [number, number], v: [number, number]) => b.box(u[0], u[1], y0, y1, v[0], v[1]);
      place(span(mirror * s0, mirror * s1), [-w, -w + t]);
      place(span(-mirror * s0, -mirror * s1), [w - t, w]);
      place(span(mirror * w, mirror * (w - t)), [s0, s1]);
      place(span(-mirror * w, -mirror * (w - t)), [-s1, -s0]);
    }
  }
  return b;
}

export interface BridgePlan {
  /** Clear span between the bearings and number of panels. */
  span: number;
  panels: number;
  /** Clear width between the trusses, m. */
  width: number;
  /** Height of the trusses above the road, m. */
  height: number;
  /** Side of the square steel bars, m. */
  bar: number;
  deck: number;
}

export const TRUSS_BRIDGE: BridgePlan = { span: 36, panels: 6, width: 7, height: 5.5, bar: 0.26, deck: 0.25 };

/** How far below the road the bearings of a bridge stand, m. */
export function bearingDepth(p: BridgePlan = TRUSS_BRIDGE): number {
  return p.deck + p.bar + BEARING_HEIGHT;
}

const BEARING_HEIGHT = 0.4;
const ROCKER = 0.16;

/** A steel truss bridge along x. `at` is the middle of the road surface; the ends stand on ledges `bearingDepth` below it, just outside the span. */
export function trussBridge(factory: ObjectFactory, at: Vector3, p: BridgePlan = TRUSS_BRIDGE): Frame {
  const b = new Builder(factory, at, "steel");
  const n = p.panels;
  const panel = p.span / n;
  const node = (k: number) => -p.span / 2 + k * panel;
  const h = p.bar / 2;
  const chordTop = -p.deck;
  const chordFoot = chordTop - p.bar;
  const seat = 0.8;
  /** The end panels reach over the bearings. */
  const reach = (k: number) => node(k) + (k === 0 ? -seat : k === n ? seat : 0);
  for (const side of [-1, 1]) {
    const z = side * (p.width / 2 + h);
    const bottom = Array.from({ length: n }, (_, k) => b.box(reach(k), reach(k + 1), chordFoot, chordTop, z - h, z + h));
    const top = Array.from({ length: n - 2 }, (_, k) => b.box(node(k + 1) - (k === 0 ? h : 0), node(k + 2) + (k === n - 3 ? h : 0), p.height, p.height + p.bar, z - h, z + h));
    for (let k = 1; k < n; k++) b.box(node(k) - h, node(k) + h, chordTop, p.height, z - h, z + h);
    // One end is fixed; the other stands on a rocker plate that gives when the bridge stretches, so the ledges cannot act as an arch's abutments.
    b.box(node(0) - seat, node(0), chordFoot - BEARING_HEIGHT, chordFoot, z - 0.4, z + 0.4);
    b.box(node(n) + seat / 2 - ROCKER / 2, node(n) + seat / 2 + ROCKER / 2, chordFoot - BEARING_HEIGHT, chordFoot, z - 0.4, z + 0.4);
    // Diagonals lean towards the ends, so they hang the load from the top of each vertical.
    const low = chordTop + h;
    const high = p.height - h;
    for (let k = 0; k < n; k++) {
      const left = k < n / 2;
      const ends = k === 0 || k === n - 1;
      const [xl, xh] = ends === left ? [node(k), node(k + 1)] : [node(k + 1), node(k)];
      const upper = Math.min(n - 3, Math.max(0, xh === node(k) ? k - 1 : k));
      const near = p.bar * 1.1;
      b.brace(xl, low, xh, high, z, p.bar * 0.8, near, bottom[k], top[upper]);
    }
  }
  const w = p.width / 2;
  for (let k = 0; k <= n; k++) {
    const x = k === 0 ? node(0) - h : k === n ? node(n) + h : node(k);
    b.box(x - h, x + h, chordFoot, chordTop, -w, w);
    if (k > 0 && k < n) b.box(node(k) - h, node(k) + h, p.height, p.height + p.bar, -w, w);
  }
  for (let k = 0; k < n; k++) b.box(reach(k) + 0.02, reach(k + 1) - 0.02, -p.deck, 0, -w + 0.05, w - 0.05, "concrete"); // with expansion gaps
  return b;
}

/** A two-storey brick town house with concrete floors, 8 m x 7 m and 6.6 m tall, windows towards -z and +z. */
export function townHouse(factory: ObjectFactory, at: Vector3): Frame {
  const b = new Builder(factory, at, "brick");
  const [w, d, t, slab, storey] = [4, 3.5, 0.35, 0.25, 3];
  for (let s = 0; s < 2; s++) {
    const y = s * storey;
    const top = y + storey - slab;
    const lintel = top - 0.45;
    for (const side of [-1, 1]) {
      const z: [number, number] = side < 0 ? [-d, -d + t] : [d - t, d];
      for (const [x0, x1] of [[-w, -2.7], [-0.65, 0.65], [2.7, w]]) b.box(x0, x1, y, lintel, ...z);
      b.box(-2.7, -0.65, y, y + 0.95, ...z);
      // The front door is on the ground floor, right.
      if (!(s === 0 && side < 0)) b.box(0.65, 2.7, y, y + 0.95, ...z);
      b.box(-w, 0, lintel, top, ...z);
      b.box(0, w, lintel, top, ...z);
      const x: [number, number] = side < 0 ? [-w, -w + t] : [w - t, w];
      b.box(...x, y, top, -d + t, 0);
      b.box(...x, y, top, 0, d - t);
    }
    b.box(-w, 0, top, top + slab, -d, d, "concrete");
    b.box(0, w, top, top + slab, -d, d, "concrete");
  }
  for (const side of [-1, 1]) {
    b.box(-w, w, 2 * storey, 2 * storey + 0.6, side < 0 ? -d : d - 0.2, side < 0 ? -d + 0.2 : d);
    b.box(side < 0 ? -w : w - 0.2, side < 0 ? -w + 0.2 : w, 2 * storey, 2 * storey + 0.6, -d + 0.2, d - 0.2);
  }
  return b;
}
