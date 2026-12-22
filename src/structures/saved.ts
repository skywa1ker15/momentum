import type { SandboxObject } from "../objects/ObjectFactory";
import { GROUND, type BondSpec } from "./StressSolver";
import { bondMaterial } from "./bonds";

/** A member: saved object id, position and rotation as built, and 1 while it stands. */
export type SavedMember = [id: number, px: number, py: number, pz: number, qx: number, qy: number, qz: number, qw: number, standing: number];
/** A bond still whole: member indices (second -1 = ground), point, normal, first side, widths and length, as built. */
export type SavedBond = [a: number, b: number, px: number, py: number, pz: number, nx: number, ny: number, nz: number, sx: number, sy: number, sz: number, w1: number, w2: number, length: number];

export interface SavedStructure {
  name: string;
  members: SavedMember[];
  bonds: SavedBond[];
}

export interface SavedStructures {
  buildings: SavedStructure[];
  /** Which building each remaining piece came from: name and saved object ids. */
  origins: Array<[string, number[]]>;
}

const MAX_BUILDINGS = 20;
const MAX_BONDS = 12000;

const isNumbers = (v: unknown, length: number): v is number[] => Array.isArray(v) && v.length === length && v.every((n) => typeof n === "number" && Number.isFinite(n));

const unit = (x: number, y: number, z: number): [number, number, number] | null => {
  const l = Math.hypot(x, y, z);
  return l < 1e-6 ? null : [x / l, y / l, z / l];
};

/** Reads untrusted data. Anything malformed is left out: its objects then load as loose ones. */
export function readStructures(raw: unknown, ids: ReadonlySet<number>): SavedStructures {
  const d = (raw ?? {}) as Record<string, unknown>;
  const buildings: SavedStructure[] = [];
  const taken = new Set<number>();
  for (const entry of Array.isArray(d.buildings) ? d.buildings.slice(0, MAX_BUILDINGS) : []) {
    const b = (entry ?? {}) as Record<string, unknown>;
    if (typeof b.name !== "string" || !Array.isArray(b.members) || !Array.isArray(b.bonds) || b.bonds.length > MAX_BONDS) continue;
    const members = b.members as unknown[];
    const sound = members.every((m) => isNumbers(m, 9) && ids.has(m[0]) && !taken.has(m[0]) && Math.hypot(m[4], m[5], m[6], m[7]) > 0.9 && taken.add(m[0]));
    if (!sound) continue;
    const n = members.length;
    const bonds = (b.bonds as unknown[]).filter((v): v is SavedBond => {
      if (!isNumbers(v, 14) || !Number.isInteger(v[0]) || !Number.isInteger(v[1])) return false;
      const normal = unit(v[5], v[6], v[7]);
      const side = unit(v[8], v[9], v[10]);
      const square = normal && side && Math.abs(normal[0] * side[0] + normal[1] * side[1] + normal[2] * side[2]) < 0.01;
      return !!square && v[0] >= 0 && v[0] < n && v[1] >= GROUND && v[1] < n && v[0] !== v[1] && v.slice(11).every((w) => w >= 0.01 && w <= 100);
    });
    buildings.push({ name: b.name.slice(0, 40), members: members as SavedMember[], bonds });
  }
  const origins = (Array.isArray(d.origins) ? d.origins : []).filter((o): o is [string, number[]] => Array.isArray(o) && typeof o[0] === "string" && Array.isArray(o[1])).map(([name, list]): [string, number[]] => [name.slice(0, 40), list.filter((id) => ids.has(id))]);
  return { buildings, origins };
}

const mm = (v: number): number => Math.round(v * 1000) / 1000;
const fine = (v: number): number => Math.round(v * 1e5) / 1e5;

export function packBond(b: BondSpec, a: number, other: number): SavedBond {
  return [a, other, mm(b.point[0]), mm(b.point[1]), mm(b.point[2]), fine(b.normal[0]), fine(b.normal[1]), fine(b.normal[2]), fine(b.side1[0]), fine(b.side1[1]), fine(b.side1[2]), mm(b.width1), mm(b.width2), mm(b.length)];
}

export function unpackBond(v: SavedBond, members: readonly SandboxObject[]): BondSpec {
  const n = unit(v[5], v[6], v[7])!;
  const s = unit(v[8], v[9], v[10])!;
  const side2: [number, number, number] = [n[1] * s[2] - n[2] * s[1], n[2] * s[0] - n[0] * s[2], n[0] * s[1] - n[1] * s[0]];
  return { a: v[0], b: v[1], point: [v[2], v[3], v[4]], normal: n, side1: s, side2, width1: v[11], width2: v[12], length: v[13], ...bondMaterial(members[v[0]], v[1] === GROUND ? null : members[v[1]]) };
}
