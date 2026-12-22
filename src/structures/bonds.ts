import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { SandboxObject } from "../objects/ObjectFactory";
import { GROUND, type BondSpec, type Strength } from "./StressSolver";
import { structuralMaterial } from "./strength";

/** Faces this close to each other count as touching, m. */
const TOUCH = 0.03;
/** Patches with a side shorter than this hold nothing, m. */
const MIN_SIDE = 0.04;

/** A connection that touching faces do not describe, such as the bolted end of a diagonal brace. */
export interface Gusset {
  a: SandboxObject;
  b: SandboxObject;
  point: Vector3;
  /** Direction from `a` to `b`. */
  normal: Vector3;
  /** Side of the square patch, m. */
  size: number;
}

/** The weaker of two materials decides what a bond carries. */
export function bondMaterial(a: SandboxObject, b: SandboxObject | null): { strength: Strength; modulus: number } {
  const ma = structuralMaterial(a.materialId);
  const mb = b ? structuralMaterial(b.materialId) : ma;
  return {
    strength: { compression: Math.min(ma.compression, mb.compression), tension: Math.min(ma.tension, mb.tension), shear: Math.min(ma.shear, mb.shear) },
    modulus: Math.min(ma.modulus, mb.modulus),
  };
}

const AXES = ["x", "y", "z"] as const;
const UNIT: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const isUpright = (o: SandboxObject): boolean => {
  const q = o.mesh.rotationQuaternion;
  return o.kind === "box" && (!q || Math.abs(q.w) > 1 - 1e-6);
};

/** Bond over the faces two boxes share, or null when they do not touch. Both must be square to the world's axes. */
function sharedFace(a: SandboxObject, b: SandboxObject, ia: number, ib: number): BondSpec | null {
  const pa = a.mesh.position;
  const pb = b.mesh.position;
  for (let i = 0; i < 3; i++) {
    const axis = AXES[i];
    const apart = Math.abs(pb[axis] - pa[axis]) - (a.size[axis] + b.size[axis]) / 2;
    if (apart > TOUCH) return null;
    if (apart < -TOUCH) continue;
    const others = [(i + 1) % 3, (i + 2) % 3];
    const low = others.map((k) => Math.max(pa[AXES[k]] - a.size[AXES[k]] / 2, pb[AXES[k]] - b.size[AXES[k]] / 2));
    const high = others.map((k) => Math.min(pa[AXES[k]] + a.size[AXES[k]] / 2, pb[AXES[k]] + b.size[AXES[k]] / 2));
    const width1 = high[0] - low[0];
    const width2 = high[1] - low[1];
    if (width1 < MIN_SIDE || width2 < MIN_SIDE) return null;
    const side = Math.sign(pb[axis] - pa[axis]);
    const point: [number, number, number] = [0, 0, 0];
    point[i] = pa[axis] + (side * a.size[axis]) / 2;
    point[others[0]] = (low[0] + high[0]) / 2;
    point[others[1]] = (low[1] + high[1]) / 2;
    return {
      a: ia,
      b: ib,
      point,
      normal: UNIT[i].map((c) => c * side) as [number, number, number],
      side1: UNIT[others[0]],
      side2: UNIT[others[1]],
      width1,
      width2,
      length: (a.size[axis] + b.size[axis]) / 2,
      ...bondMaterial(a, b),
    };
  }
  return null;
}

/** Finds how the members of a structure hold together: every pair of touching faces, the gussets given, and the ground. */
export function findBonds(members: readonly SandboxObject[], groundAt: (x: number, z: number) => number, gussets: readonly Gusset[]): BondSpec[] {
  const bonds: BondSpec[] = [];
  const index = new Map(members.map((m, i) => [m, i]));
  // Sorted by height, so only members that overlap in height are compared.
  const order = members.map((m, i) => ({ m, i })).filter(({ m }) => isUpright(m));
  order.sort((p, q) => p.m.mesh.position.y - p.m.size.y / 2 - (q.m.mesh.position.y - q.m.size.y / 2));
  for (let k = 0; k < order.length; k++) {
    const { m, i } = order[k];
    const top = m.mesh.position.y + m.size.y / 2 + TOUCH;
    for (let l = k + 1; l < order.length && order[l].m.mesh.position.y - order[l].m.size.y / 2 <= top; l++) {
      const bond = sharedFace(m, order[l].m, i, order[l].i);
      if (bond) bonds.push(bond);
    }
    const p = m.mesh.position;
    const foot = p.y - m.size.y / 2;
    if (foot - groundAt(p.x, p.z) > TOUCH) continue;
    bonds.push({ a: i, b: GROUND, point: [p.x, foot, p.z], normal: [0, -1, 0], side1: UNIT[0], side2: UNIT[2], width1: m.size.x, width2: m.size.z, length: m.size.y / 2, ...bondMaterial(m, null) });
  }
  for (const g of gussets) {
    const a = index.get(g.a);
    const b = index.get(g.b);
    if (a === undefined || b === undefined) continue;
    const n = g.normal.normalizeToNew();
    const s1 = Vector3.Cross(n, Math.abs(n.y) < 0.9 ? Vector3.Up() : Vector3.Right()).normalize();
    const s2 = Vector3.Cross(n, s1);
    const t = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];
    bonds.push({ a, b, point: t(g.point), normal: t(n), side1: t(s1), side2: t(s2), width1: g.size, width2: g.size, length: Vector3.Distance(g.a.mesh.position, g.b.mesh.position), ...bondMaterial(g.a, g.b) });
  }
  return bonds;
}
