import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { seeded } from "../grounds/noise";
import { PLAN, type Rect } from "./plan";
import { Solids, type RGB } from "./Solids";
import { FACADE } from "./textures";

type Style = "brick" | "panel";

/** Everything built that is not coming down: walls by facade, and roofs and trim in plain colours. */
export interface City {
  brick: Solids;
  panel: Solids;
  roofs: Solids;
}

const { half: H, face: F } = PLAN;
const { bay, storey, bays, rows } = FACADE;

const BRICKS: readonly RGB[] = [[0.56, 0.27, 0.18], [0.62, 0.36, 0.25], [0.47, 0.25, 0.2], [0.64, 0.49, 0.34], [0.4, 0.23, 0.18], [0.68, 0.57, 0.44]];
const PANELS: readonly RGB[] = [[0.62, 0.61, 0.57], [0.5, 0.52, 0.55], [0.68, 0.63, 0.55], [0.44, 0.47, 0.5]];
const FELT: RGB = [0.11, 0.11, 0.115];
const LEAD: RGB = [0.22, 0.22, 0.23];
const STONE: RGB = [0.42, 0.39, 0.34];

interface Look {
  style: Style;
  tint: RGB;
  storeys: number;
  /** A gable roof with its ridge along x or z, or a flat one behind a parapet. */
  roof?: "flat" | "x" | "z";
  /** Sides with windows. The others are bare wall. */
  windows?: readonly ("x-" | "x+" | "z-" | "z+")[];
  /** Height of the ground floor's foot. */
  base?: number;
}

/** A building with windows on the sides given. Returns the height of its walls. */
function building(city: City, r: Rect, look: Look, rnd: () => number): number {
  const walls = city[look.style];
  const base = look.base ?? 0;
  const parapet = look.roof === "flat" || !look.roof ? 0.9 : 0;
  const top = base + look.storeys * storey + parapet;
  const [x0, x1, z0, z1] = r;
  const windows = look.windows ?? ["x-", "x+", "z-", "z+"];
  const sides = [
    ["x-", new Vector3(-1, 0, 0), new Vector3(x0, 0, z1), new Vector3(x0, 0, z0)],
    ["x+", new Vector3(1, 0, 0), new Vector3(x1, 0, z0), new Vector3(x1, 0, z1)],
    ["z-", new Vector3(0, 0, -1), new Vector3(x0, 0, z0), new Vector3(x1, 0, z0)],
    ["z+", new Vector3(0, 0, 1), new Vector3(x1, 0, z1), new Vector3(x0, 0, z1)],
  ] as const;
  /** One storey, or part of one, showing the given row of the facade's picture. */
  const band = (a: Vector3, b: Vector3, n: Vector3, y0: number, y1: number, row: number, shift: number) => {
    const across = Math.max(1, Math.round(Vector3.Distance(a, b) / bay)) / bays;
    const [v0, v1] = [(row + 0.006) / rows, (row + Math.min(1, (y1 - y0) / storey) - 0.006) / rows];
    const at = (p: Vector3, y: number) => new Vector3(p.x, y, p.z);
    walls.face([at(a, y0), at(b, y0), at(b, y1), at(a, y1)], n, look.tint, [[shift, v0], [shift + across, v0], [shift + across, v1], [shift, v1]]);
  };
  for (const [name, n, a, b] of sides) {
    const glazed = windows.includes(name);
    for (let s = 0; s < look.storeys; s++) band(a, b, n, base + s * storey, base + (s + 1) * storey, glazed ? (s === 0 ? 0 : 1 + (s % 2)) : 3, Math.floor(rnd() * bays) / bays);
    if (parapet) band(a, b, n, top - parapet, top, 3, 0);
  }
  walls.solidBox(r, base, top - (parapet ? 0.6 : 0));
  if (look.roof === "x" || look.roof === "z") {
    const along = look.roof;
    const [u0, u1, t0, t1] = along === "x" ? [z0, z1, x0, x1] : [x0, x1, z0, z1];
    const rise = (u1 - u0) * 0.32;
    city.roofs.prism(along, [[u0 - 0.35, top - 0.05], [u1 + 0.35, top - 0.05], [(u0 + u1) / 2, top + rise]], t0, t1, LEAD, { ends: [look.tint[0] * 0.75, look.tint[1] * 0.75, look.tint[2] * 0.75] });
    return top;
  }
  // The roof lies below the parapet, which is a wall of its own.
  const w = 0.3;
  const y = top - 0.6;
  city.roofs.face([new Vector3(x0, y, z0), new Vector3(x1, y, z0), new Vector3(x1, y, z1), new Vector3(x0, y, z1)], Vector3.Up(), FELT);
  for (const e of [[x0, x0 + w, z0, z1], [x1 - w, x1, z0, z1], [x0 + w, x1 - w, z0, z0 + w], [x0 + w, x1 - w, z1 - w, z1]] as const) {
    city.roofs.box(e[0], e[1], y, top + 0.02, e[2], e[3], STONE, { hide: ["y-"] });
  }
  // Stair heads, tanks and vents.
  for (let i = 0; i < 2 + (look.storeys > 4 ? 1 : 0); i++) {
    const [sx, sz, h] = [1.4 + rnd() * 2.4, 1.4 + rnd() * 2, 1 + rnd() * 1.8];
    const [cx, cz] = [x0 + 2.6 + rnd() * Math.max(0, x1 - x0 - 5.2), z0 + 2.6 + rnd() * Math.max(0, z1 - z0 - 5.2)];
    city.roofs.box(cx - sx / 2, cx + sx / 2, y, y + h, cz - sz / 2, cz + sz / 2, i ? LEAD : STONE, { hide: ["y-"] });
  }
  return top;
}

const pick = <T>(list: readonly T[], rnd: () => number): T => list[Math.floor(rnd() * list.length)];

/** Streets run through the ring here: positions along each side. The openings are fenced off, see Site. */
export const OPENINGS = { x: [[PLAN.westStreet - 7.5, PLAN.westStreet + 7.5], [PLAN.eastStreet - 7.5, PLAN.eastStreet + 7.5]], z: [[-7.5, 7.5]] } as const;

/** The buildings round the edge of the world, wall to wall, and those standing in the blocks between the streets. */
export function buildCity(): City {
  const city: City = { brick: new Solids(), panel: new Solids(), roofs: new Solids(3) };
  const rnd = seeded(770);

  /** Fills a stretch from `from` to `to` with buildings a whole number of bays wide. */
  const row = (from: number, to: number, place: (a: number, b: number) => Rect, front: "x-" | "x+" | "z-" | "z+") => {
    for (let a = from; a < to - 0.01; ) {
      let width = bay * Math.round(4 + rnd() * 4);
      if (to - a - width < bay * 4) width = to - a;
      const style: Style = rnd() < 0.62 ? "brick" : "panel";
      building(city, place(a, a + width), { style, tint: pick(style === "brick" ? BRICKS : PANELS, rnd), storeys: Math.round(3 + rnd() ** 1.6 * 6), windows: [front] }, rnd);
      a += width;
    }
  };
  const [g0, g1] = OPENINGS.x;
  const deep = H - 1.5;
  for (const [a, b] of [[-deep, g0[0]], [g0[1], g1[0]], [g1[1], deep]]) {
    row(a, b, (s, e) => [s, e, F, deep], "z-");
    row(a, b, (s, e) => [s, e, -deep, -F], "z+");
  }
  for (const [a, b] of [[-F, OPENINGS.z[0][0]], [OPENINGS.z[0][1], F]]) row(a, b, (s, e) => [-deep, -F, s, e], "x+");
  row(-F, F, (s, e) => [F, deep, s, e], "x-");

  // A terrace on the main road, what is left of it.
  for (let i = 0; i < 6; i++) building(city, [-111 + i * 6, -105 + i * 6, -17, -8], { style: "brick", tint: BRICKS[(i * 2) % 3], storeys: i === 4 ? 3 : 2, roof: "x", windows: ["z-", "z+"] }, rnd);
  // Warehouses south of it.
  building(city, [-111, -84, -100, -66], { style: "brick", tint: BRICKS[4], storeys: 2, roof: "z" }, rnd);
  building(city, [-78, -51, -100, -72], { style: "brick", tint: BRICKS[3], storeys: 3 }, rnd);
  // Offices and flats behind the yard.
  building(city, [-22, 5, -98, -74], { style: "panel", tint: PANELS[0], storeys: 5 }, rnd);
  building(city, [11, 35, -101, -74], { style: "brick", tint: BRICKS[1], storeys: 4 }, rnd);
  // The mill the chimney belonged to.
  building(city, [-108, -72, 66, 96], { style: "brick", tint: BRICKS[2], storeys: 4 }, rnd);
  building(city, [-72, -54, 72, 96], { style: "brick", tint: BRICKS[2], storeys: 2, roof: "z" }, rnd);
  // North of the block.
  building(city, [-23, -5, 68, 98], { style: "panel", tint: PANELS[2], storeys: 6 }, rnd);
  building(city, [1, 25, 74, 98], { style: "panel", tint: PANELS[1], storeys: 4 }, rnd);
  building(city, [29, 44, 68, 98], { style: "brick", tint: BRICKS[5], storeys: 5 }, rnd);
  return city;
}

/** Towers in the distance, seen through the haze above the roofs, and two cranes. Out of reach, so without colliders. */
export function buildSkyline(): City {
  const city: City = { brick: new Solids(), panel: new Solids(), roofs: new Solids(3) };
  const rnd = seeded(903);
  for (let i = 0; i < 64; i++) {
    const a = ((i + rnd() * 0.8) / 64) * Math.PI * 2;
    const d = 185 + rnd() * 230;
    const [w, l] = [bay * Math.round(4 + rnd() * 5), bay * Math.round(4 + rnd() * 5)];
    const high = Math.round(5 + rnd() ** 2.2 * 24 * Math.min(1, d / 260));
    const [x, z] = [Math.cos(a) * d, Math.sin(a) * d];
    building(city, [x - w / 2, x + w / 2, z - l / 2, z + l / 2], { style: rnd() < 0.3 ? "brick" : "panel", tint: pick(rnd() < 0.5 ? BRICKS : PANELS, rnd), storeys: high }, rnd);
  }
  const mast: RGB = [0.6, 0.38, 0.05];
  for (const [x, z, h, yaw] of [[-60, 205, 62, 0.5], [190, 120, 74, -0.9]] as const) {
    const s = city.roofs.at(x, 0, z, yaw);
    s.box(-0.9, 0.9, 0, h, -0.9, 0.9, mast);
    s.box(-14, 46, h, h + 1.5, -0.7, 0.7, mast);
    s.box(-13, -9, h - 2.4, h, -1.2, 1.2, STONE);
    s.box(-0.7, 0.7, h, h + 8, -0.7, 0.7, mast);
  }
  city.roofs.at(0, 0, 0);
  // The land beyond the district, lower than its streets so that the two never meet.
  const far = 900;
  const y = -0.3;
  for (const [x0, x1, z0, z1] of [[-far, far, H, far], [-far, far, -far, -H], [-far, -H, -H, H], [H, far, -H, H]]) {
    city.roofs.face([new Vector3(x0, y, z0), new Vector3(x1, y, z0), new Vector3(x1, y, z1), new Vector3(x0, y, z1)], Vector3.Up(), [0.14, 0.14, 0.13]);
  }
  return city;
}

