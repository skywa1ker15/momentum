import "@babylonjs/core/Meshes/thinInstanceMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Scene } from "@babylonjs/core/scene";
import { fbm, seeded, valueNoise } from "../grounds/noise";
import { OPENINGS } from "./Buildings";
import { CROSSINGS, isRoad, overgrown } from "./Ground";
import { heightAt, inside, PLAN, type Rect } from "./plan";
import { Solids, type RGB } from "./Solids";

const { cutting: C, face: F, road } = PLAN;

const BLUE: RGB = [0.05, 0.16, 0.34];
const GREEN: RGB = [0.06, 0.2, 0.14];
const PALE: RGB = [0.5, 0.5, 0.48];
const POST: RGB = [0.24, 0.2, 0.15];
const STEEL: RGB = [0.2, 0.21, 0.22];
const RED: RGB = [0.5, 0.05, 0.04];
const WHITE: RGB = [0.6, 0.6, 0.58];
const YELLOW: RGB = [0.62, 0.4, 0.03];
const GLASS: RGB = [0.02, 0.026, 0.032];
const TYRE: RGB = [0.02, 0.02, 0.022];
const RAW: RGB = [0.42, 0.41, 0.39];

/** Solid sheets of a hoarding along x or z, with posts behind them. */
export function buildHoardings(): Solids {
  const s = new Solids(2.44);
  const fence = (along: "x" | "z", at: number, from: number, to: number, back: number, color: RGB, high = 2.4) => {
    const t = 0.05;
    if (along === "x") s.box(from, to, 0, high, at - t, at + t, color, { hide: ["y-"] });
    else s.box(at - t, at + t, 0, high, from, to, color, { hide: ["y-"] });
    const posts = Math.max(1, Math.round((to - from) / 2.44));
    for (let i = 0; i <= posts; i++) {
      const u = from + 0.06 + ((to - from - 0.12) * i) / posts;
      const [a, b] = back > 0 ? [at + t, at + t + 0.1] : [at - t - 0.1, at - t];
      if (along === "x") s.box(u - 0.05, u + 0.05, 0, high - 0.15, a, b, POST, { hide: ["y-"] });
      else s.box(a, b, 0, high - 0.15, u - 0.05, u + 0.05, POST, { hide: ["y-"] });
    }
  };
  const [bx0, bx1, , bz1] = PLAN.blockZone;
  // The block's site: open beside the house, boarded towards the back lane and the cutting; mesh towards the street, see buildFences.
  fence("z", bx0 - 1, PLAN.house.z + 5, bz1 + 1, 1, BLUE);
  fence("x", bz1 + 1, bx0 - 1, 12, -1, BLUE);
  fence("x", bz1 + 1, 19, bx1 + 1, -1, BLUE);
  fence("z", bx1 + 1, 28, bz1 + 1, -1, BLUE);
  // The waste ground: two runs along the street with the way in between, and one along the west street.
  fence("x", 7.4, -112.5, -84, 1, GREEN);
  fence("x", 7.4, -77.5, CROSSINGS[2][0] - 0.5, 1, GREEN);
  fence("z", -40.6, 14, 44, -1, GREEN);
  // The streets that lead out of the district are closed.
  for (const [a, b] of OPENINGS.x) for (const side of [-1, 1]) fence("x", side * (F + 0.6), a, b, side, PALE, 3.6);
  for (const [a, b] of OPENINGS.z) fence("z", -F - 0.6, a, b, -1, PALE, 3.6);
  return s;
}

/** Panels of welded mesh on concrete feet: a fence to see through. */
export function buildFences(solids: Solids): Solids {
  const s = new Solids();
  const [long, high] = [3.5, 2];
  const run = (along: "x" | "z", at: number, from: number, to: number) => {
    const n = Math.max(1, Math.round((to - from) / long));
    const step = (to - from) / n;
    for (let i = 0; i < n; i++) {
      const [a, b] = [from + i * step + 0.03, from + (i + 1) * step - 0.03];
      const corner = (u: number, y: number) => (along === "x" ? new Vector3(u, y, at) : new Vector3(at, y, u));
      s.face([corner(a, 0.08), corner(b, 0.08), corner(b, high + 0.08), corner(a, high + 0.08)], along === "x" ? new Vector3(0, 0, -1) : new Vector3(-1, 0, 0), WHITE, [[0, 0], [1, 0], [1, 1], [0, 1]]);
      s.solidBox(along === "x" ? [a, b, at - 0.03, at + 0.03] : [at - 0.03, at + 0.03, a, b], 0, high + 0.08);
    }
    for (let i = 0; i <= n; i++) {
      const u = from + i * step;
      if (along === "x") solids.box(u - 0.12, u + 0.12, 0, 0.14, at - 0.36, at + 0.36, RAW, { hide: ["y-"] });
      else solids.box(at - 0.36, at + 0.36, 0, 0.14, u - 0.12, u + 0.12, RAW, { hide: ["y-"] });
    }
  };
  const [bx0, bx1, bz0] = PLAN.blockZone;
  const gate = CROSSINGS[1];
  run("x", bz0 - 0.6, bx0 - 1, gate[0]);
  run("x", bz0 - 0.6, gate[1], bx1 + 1);
  run("z", bx1 + 1, bz0 - 0.6, 19);
  const yard = CROSSINGS[0];
  run("x", -7.6, -26, yard[0]);
  run("x", -7.6, yard[1], 44);
  // Along the top of the cutting, with gaps where people have always climbed down.
  for (const [a, b] of [[9, 30], [36, 68], [74, F - 1]]) run("z", C.x0 - 0.8, a, b);
  for (const [a, b] of [[-F + 1, -92], [-86, -77.5]]) run("z", C.x0 - 0.8, a, b);
  for (const [a, b] of [[-F + 1, -64], [-58, -9.5], [9.5, 40], [46, F - 1]]) run("z", C.x1 + 0.8, a, b);
  return s;
}

/** Lamps, cabins, skips, containers, parked cars and concrete blocks. */
export function buildFurniture(): Solids {
  const s = new Solids(1.5);
  for (const [x, z, yaw] of lamps()) {
    s.at(x, road.kerb, z, yaw);
    s.box(-0.15, 0.15, 0, 0.9, -0.15, 0.15, STEEL, { hide: ["y-"] });
    s.box(-0.07, 0.07, 0.9, 7.4, -0.07, 0.07, STEEL, { hide: ["y-"] });
    s.box(-0.05, 0.05, 7.28, 7.4, 0.07, 1.9, STEEL);
    s.box(-0.17, 0.17, 7.2, 7.36, 1.5, 2.3, PALE);
  }

  /** A site cabin, 7.2 m by 2.6 m, with its door and windows towards +z. */
  const cabin = (x: number, y: number, z: number, yaw: number, color: RGB) => {
    s.at(x, y, z, yaw).box(-3.6, 3.6, 0.12, 2.7, -1.3, 1.3, color);
    s.box(-3.66, 3.66, 2.7, 2.82, -1.36, 1.36, STEEL);
    for (const u of [-3, 0, 3]) s.box(u - 0.15, u + 0.15, 0, 0.12, -1.2, 1.2, STEEL, { hide: ["y+"] });
    s.box(-3.62, 3.62, 0.12, 0.4, -1.32, 1.32, STEEL, { ghost: true });
    s.box(-0.5, 0.45, 0.3, 2.35, 1.3, 1.33, STEEL, { ghost: true });
    for (const u of [-2.2, 2]) {
      s.box(u - 0.75, u + 0.75, 1.05, 2.15, 1.3, 1.335, WHITE, { ghost: true });
      s.box(u - 0.68, u + 0.68, 1.12, 2.08, 1.3, 1.345, GLASS, { ghost: true });
    }
  };
  cabin(16, 0, -52, 0, PALE);
  cabin(16, 2.82, -52, 0, PALE);
  cabin(24, 0, -52, 0, GREEN);
  cabin(33, 0, -44, -Math.PI / 2, PALE);

  /** An open skip, 3.6 m by 1.7 m: a floor, two sides and two raked ends. */
  const skip = (x: number, z: number, yaw: number, color: RGB) => {
    s.at(x, 0, z, yaw);
    const [w, h, t] = [0.85, 1.25, 0.05];
    s.box(-1.2, 1.2, 0.02, 0.1, -w, w, color);
    for (const side of [-1, 1]) {
      const [a, b] = side < 0 ? [-w, -w + t] : [w - t, w];
      s.prism("z", [[-1.25, 0.06], [1.25, 0.06], [1.85, h], [-1.85, h]], a, b, color);
      s.box(-1.9, 1.9, h, h + 0.07, side < 0 ? -w - 0.05 : w - 0.05, side < 0 ? -w + 0.05 : w + 0.05, color);
      s.prism("z", [[side * 1.25, 0.06], [side * 1.2, 0.06], [side * 1.8, h], [side * 1.85, h]], -w + t, w - t, color);
      for (const u of [-0.75, 0.75]) s.box(u - 0.06, u + 0.06, 0.55, 0.68, side * (w + 0.05) - 0.05, side * (w + 0.05) + 0.05, STEEL);
    }
  };
  skip(-14, 13.5, 0.1, YELLOW);
  skip(33.5, 12, 1.4, YELLOW);
  skip(6.5, -51, 0, BLUE);
  skip(-105, 13, 0.3, YELLOW);
  skip(-24, 27, 1.5, YELLOW);

  /** Shipping containers, 6.06 m long. */
  const container = (x: number, y: number, z: number, yaw: number, color: RGB) => {
    s.at(x, y, z, yaw).box(-3.03, 3.03, 0, 2.59, -1.22, 1.22, color);
    for (let u = -2.85; u < 2.9; u += 0.3) for (const side of [-1, 1]) s.box(u - 0.07, u + 0.07, 0.16, 2.45, side * 1.24 - 0.02, side * 1.24 + 0.02, color, { ghost: true });
  };
  container(-104, 0, -30, 0, RED);
  container(-104, 0, -33, 0, BLUE);
  container(-103.4, 2.59, -31.4, 0.06, GREEN);
  container(-96, 0, -40, Math.PI / 2, YELLOW);
  container(-90, 0, -52, 0.2, BLUE);
  container(-60, 0, -36, Math.PI / 2, RED);
  container(-56.8, 0, -36, Math.PI / 2, GREEN);
  container(38, 0, -60, Math.PI / 2, BLUE);
  container(38, 0, -68, Math.PI / 2, RED);
  container(-49, 0, 88, Math.PI / 2, YELLOW);
  container(43, 0, 58, 0.1, RED);

  /** A parked car: body, cabin and four wheels, nose towards +x. */
  const car = (x: number, z: number, yaw: number, color: RGB) => {
    s.at(x, 0, z, yaw);
    s.prism("z", [[-2.1, 0.35], [-2.15, 0.85], [-1.2, 0.97], [1.15, 0.9], [2.05, 0.72], [2.12, 0.35]], -0.86, 0.86, color);
    s.prism("z", [[-1.95, 0.9], [-1.35, 1.42], [0.1, 1.44], [1.0, 0.9]], -0.72, 0.72, GLASS);
    s.box(-1.3, 0.08, 1.42, 1.47, -0.7, 0.7, color, { ghost: true });
    for (const u of [-1.3, 1.3]) for (const side of [-1, 1]) s.prism("z", Array.from({ length: 10 }, (_, i) => [u + Math.cos((i / 5) * Math.PI) * 0.33, 0.33 + Math.sin((i / 5) * Math.PI) * 0.33] as const), side * 0.68, side * 0.89, TYRE, { ghost: true });
  };
  const paints: RGB[] = [[0.3, 0.02, 0.02], [0.4, 0.4, 0.42], [0.03, 0.07, 0.16], [0.03, 0.03, 0.035], [0.5, 0.5, 0.48], [0.06, 0.14, 0.09]];
  const parked: [number, number, number][] = [
    [PLAN.westStreet - 2.3, 22, 0], [PLAN.westStreet - 2.3, 36, 0], [PLAN.westStreet - 2.3, 42, 0], [PLAN.westStreet + 2.3, 70, 1], [PLAN.westStreet + 2.3, 76, 1], [PLAN.westStreet - 2.3, -62, 0], [PLAN.westStreet - 2.3, -68, 0], [PLAN.westStreet + 2.3, -30, 1],
    [PLAN.eastStreet + 2.3, 30, 1], [PLAN.eastStreet + 2.3, 36, 1], [PLAN.eastStreet - 2.3, -40, 0], [PLAN.eastStreet + 2.3, -52, 1], [PLAN.eastStreet - 2.3, 66, 0],
  ];
  parked.forEach(([x, z, north], i) => {
    car(x, z, (north ? -1 : 1) * (Math.PI / 2) + 0.03 * ((i % 3) - 1), paints[i % paints.length]);
  });
  car(-20, -58, 0.2, paints[4]);
  car(10, -62, 1.4, paints[2]);
  car(-52, 66, 0.3, paints[0]);

  // Concrete blocks: a wall to watch from in the yard, stacks beside the bridge, and closed roads.
  const kentledge = (x: number, y: number, z: number, yaw = 0) => {
    s.at(x, y, z, yaw).box(-0.9, 0.9, 0, 0.6, -0.3, 0.3, RAW);
    s.box(-0.5, 0.5, 0.6, 0.66, -0.12, 0.12, STEEL, { ghost: true });
  };
  const { x: vx, z: vz } = VIEWPOINT;
  for (let i = 0; i < 5; i++) kentledge(vx - 3.7 + i * 1.85, 0, vz + 2.2);
  for (let i = 0; i < 4; i++) kentledge(vx - 2.8 + i * 1.85, 0.6, vz + 2.2);
  for (const [x, z] of [[-47, 11], [-47, 12.2], [36, 50], [34, 50.4]]) kentledge(x, 0, z, 0.3);

  /** What is left of a house: a floor slab and the stumps of its walls. */
  const ruin = ([x0, x1, z0, z1]: Rect, seed: number, color: RGB) => {
    const rnd = seeded(seed);
    s.at(0, 0, 0).box(x0, x1, 0, 0.08, z0, z1, RAW, { hide: ["y-"] });
    const stump = (along: "x" | "z", at: number, from: number, to: number) => {
      for (let u = from; u < to - 0.1; ) {
        const long = Math.min(to - u, 0.7 + rnd() * 1.8);
        const high = rnd() < 0.25 ? 0 : 0.25 + rnd() ** 2 * 1.5;
        if (high && along === "x") s.box(u, u + long, 0.08, high, at - 0.17, at + 0.17, color, { hide: ["y-"] });
        else if (high) s.box(at - 0.17, at + 0.17, 0.08, high, u, u + long, color, { hide: ["y-"] });
        u += long;
      }
    };
    for (const z of [z0 + 0.2, z1 - 0.2]) stump("x", z, x0 + 0.03, x1 - 0.03);
    for (const x of [x0 + 0.2, (x0 + x1) / 2, x1 - 0.2]) stump("z", x, z0 + 0.4, z1 - 0.4);
  };
  ruin([-84, -72, -42, -31], 541, [0.34, 0.16, 0.11]);
  ruin([-66, -53, -64, -51], 542, [0.3, 0.17, 0.13]);
  ruin([-24, -13, 48, 60], 543, [0.36, 0.2, 0.14]);
  ruin([8, 19, -22, -12.5], 544, [0.32, 0.15, 0.11]);

  // Building materials: pipes in a stack held by stakes, and bricks on pallets.
  s.at(35, 0, -20, Math.PI / 2 + 0.05);
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 4 - row; i++) {
      const [u, y] = [(i - (3 - row) / 2) * 0.92, 0.46 + row * 0.79];
      s.prism("x", Array.from({ length: 12 }, (_, k) => [u + Math.cos((k / 6) * Math.PI) * 0.45, y + Math.sin((k / 6) * Math.PI) * 0.45] as const), -2.5, 2.5, [0.44, 0.42, 0.38], { ends: [0.05, 0.05, 0.05] });
    }
  }
  for (const u of [-1.7, 1.7]) for (const side of [-1, 1]) s.box(u - 0.05, u + 0.05, 0, 1.1, side * 1.9 - 0.05, side * 1.9 + 0.05, POST, { hide: ["y-"] });
  for (const [x, z, yaw] of [[24, -34, 0.1], [25.6, -34.1, 0], [24.1, -32.5, -0.06], [-8.5, -55, 0.2]] as const) {
    s.at(x, 0, z, yaw).box(-0.6, 0.6, 0, 0.14, -0.5, 0.5, POST, { hide: ["y-"] });
    s.box(-0.55, 0.55, 0.14, 1.05, -0.46, 0.46, [0.4, 0.17, 0.11]);
  }

  const barrier = (x: number, z: number, yaw: number) => {
    s.at(x, 0, z, yaw);
    for (let i = 0; i < 4; i++) s.box(-1.2 + i * 0.6, -0.6 + i * 0.6, 0.75, 1, -0.02, 0.02, i % 2 ? WHITE : RED);
    for (const u of [-0.95, 0.95]) s.box(u - 0.03, u + 0.03, 0, 1, -0.3, 0.3, STEEL, { hide: ["y-"] });
  };
  for (const [a, b] of OPENINGS.x) for (const side of [-1, 1]) for (const off of [-2, 0.8]) barrier((a + b) / 2 + off + 0.6, side * (F - 3), 0);
  for (const off of [-1.6, 1.3]) barrier(-F + 3, off, Math.PI / 2);
  s.at(0, 0, 0);
  return s;
}

/** Where to stand and watch from: behind the low wall in the yard. */
export const VIEWPOINT = { x: -14, z: -33 } as const;

/** Lamp posts along the pavements: x, z and the way the arm points (0 is +z). */
function lamps(): [number, number, number][] {
  const out: [number, number, number][] = [];
  const edge = road.pavement - 0.5;
  const blocked = (x: number, z: number) => CROSSINGS.some((r) => inside(r, x, z, 1.2)) || (Math.abs(z) < 9 && [PLAN.westStreet, PLAN.eastStreet].some((s) => Math.abs(x - s) < 9 && Math.abs(z) < road.half + 0.5));
  for (let x = -104, i = 0; x < C.x0 - 3; x += 19, i++) {
    const side = i % 2 ? 1 : -1;
    if (Math.abs(x - PLAN.westStreet) > 8 && !blocked(x, side * edge)) out.push([x, side * edge, side > 0 ? Math.PI : 0]);
  }
  for (const street of [PLAN.westStreet, PLAN.eastStreet]) {
    for (let z = -104, i = 0; z < F - 4; z += 23, i++) {
      const side = i % 2 ? 1 : -1;
      if (Math.abs(z) > 8) out.push([street + side * edge, z, side > 0 ? -Math.PI / 2 : Math.PI / 2]);
    }
  }
  return out;
}

/** Heaps of earth and broken concrete: foot, radius and height, m. */
const HEAPS: ReadonlyArray<readonly [number, number, number, number, RGB]> = [
  [-101, 55, 6, 3.4, [0.27, 0.2, 0.14]],
  [-91, 57, 5, 2.4, [0.27, 0.2, 0.14]],
  [-48, 54, 5, 2.6, [0.34, 0.32, 0.29]],
  [-46, 47.5, 3.6, 1.6, [0.34, 0.32, 0.29]],
  [33, -30, 6.5, 3.2, [0.3, 0.24, 0.18]],
  [26, -23, 4.5, 2, [0.38, 0.36, 0.33]],
  [45, 40, 4.4, 2, [0.36, 0.34, 0.31]],
  [-22, 44, 4, 1.8, [0.27, 0.2, 0.14]],
  [82, -95, 4.5, 2.2, [0.25, 0.21, 0.17]],
];

/** Lumpy cones in flat facets. The collider is the same triangles. */
export function buildHeaps(scene: Scene, material: Material): Mesh {
  const [positions, colors, uvs] = [[] as number[], [] as number[], [] as number[]];
  const rnd = seeded(515);
  for (const [cx, cz, r, h, color] of HEAPS) {
    const [rings, sides] = [7, 22];
    const base = Math.min(...[0, 1, 2, 3].map((i) => heightAt(cx + Math.cos((i * Math.PI) / 2) * r, cz + Math.sin((i * Math.PI) / 2) * r)));
    const at = (ring: number, i: number) => {
      const a = ((i % sides) / sides) * Math.PI * 2;
      const t = ring / rings;
      const out = r * t * (0.86 + 0.22 * fbm(cx + Math.cos(a) * 1.7, cz + Math.sin(a) * 1.7, 2, 516));
      const [x, z] = [cx + Math.cos(a) * out, cz + Math.sin(a) * out];
      const rise = ring === rings ? -0.15 : h * (1 - t ** 1.25) + (ring ? 0.32 * valueNoise(x * 1.1, z * 1.1, 517) : 0);
      return new Vector3(x, base + rise, z);
    };
    for (let ring = 0; ring < rings; ring++) {
      for (let i = 0; i < sides; i++) {
        const [a, b, c, d] = [at(ring, i), at(ring, i + 1), at(ring + 1, i), at(ring + 1, i + 1)];
        for (const t of ring ? [[a, b, c], [b, d, c]] : [[a, d, c]]) {
          const k = 0.8 + rnd() * 0.35;
          for (const p of t) {
            positions.push(p.x, p.y, p.z);
            uvs.push(p.x / 2, (p.z + p.y) / 2);
            colors.push(color[0] * k, color[1] * k, color[2] * k, 1);
          }
        }
      }
    }
  }
  const mesh = new Mesh("heaps", scene);
  const data = new VertexData();
  data.positions = positions;
  data.colors = colors;
  data.uvs = uvs;
  data.indices = positions.length ? Array.from({ length: positions.length / 3 }, (_, i) => i) : [];
  data.normals = [];
  VertexData.ComputeNormals(positions, data.indices, data.normals);
  data.applyToMesh(mesh);
  mesh.material = material;
  mesh.receiveShadows = true;
  return mesh;
}

/** Self-sown trees: foot and height, m. */
const TREES: ReadonlyArray<readonly [number, number, number]> = [
  [-104, 12, 6.5], [-109, 38, 7.5], [-99, 60.5, 8], [-79, 57, 6], [-68, 60, 7], [-45, 34, 5.5], [-44.5, 20, 6.5], [-22, 38, 6], [-23.5, 11, 5], [49, 48, 6], [48, 66, 7], [50, 92, 7.5],
  [-58, -24, 6], [-104, -56, 7], [-46, -70, 7], [-26, -66, 6.5], [40, -36, 5.5], [111, -20, 6], [111, 14, 6.5], [111, 52, 6], [111, 84, 7], [111, -78, 6.5], [58.5, 88, 5], [85, 66, 5.5], [86, -40, 5], [57, -100, 5.5],
];

/** Slender trees with airy crowns. Trunks collide, leaves do not. */
export function buildTrees(): { leaves: Solids; trunks: Solids } {
  const [leaves, trunks] = [new Solids(), new Solids()];
  const rnd = seeded(717);
  for (const [x, z, high] of TREES) {
    const y = heightAt(x, z) - 0.2;
    const r = 0.05 + high * 0.013;
    trunks.at(x, y, z, rnd() * 3).box(-r, r, 0, high * 0.62, -r, r, [0.2, 0.17, 0.13], { hide: ["y-"] });
    const hue = 0.8 + rnd() * 0.4;
    for (let i = 0; i < 5; i++) {
      const a = i * 2.4 + rnd();
      const off = i ? high * 0.13 : 0;
      const at = new Vector3(Math.cos(a) * off, high * (0.46 + i * 0.095), Math.sin(a) * off);
      const size = high * (0.2 - i * 0.017);
      const [bands, sides] = [5, 8];
      const point = (b: number, k: number) => {
        const [u, v] = [(b / bands) * Math.PI, ((k % sides) / sides) * Math.PI * 2];
        const d = new Vector3(Math.sin(u) * Math.cos(v), Math.cos(u) * 0.85, Math.sin(u) * Math.sin(v));
        return d.scale(size * (1 + 0.45 * valueNoise(d.x * 2.4 + x + i, d.y * 2.4 + d.z * 1.9 + z, 718)));
      };
      leaves.at(x, y, z);
      for (let b = 0; b < bands; b++) {
        for (let k = 0; k < sides; k++) {
          const quad = [point(b, k), point(b, k + 1), point(b + 1, k + 1), point(b + 1, k)];
          for (const t of [[quad[0], quad[1], quad[2]], [quad[0], quad[2], quad[3]]]) {
            const n = Vector3.Cross(t[0].subtract(t[1]), t[2].subtract(t[1]));
            if (n.lengthSquared() < 1e-9) continue;
            const mid = t[0].add(t[1]).addInPlace(t[2]);
            if (Vector3.Dot(n, mid) < 0) n.scaleInPlace(-1);
            const shade = hue * (0.75 + (0.35 * mid.y) / (3 * size) + rnd() * 0.18);
            leaves.face(t.map((p) => p.add(at)), n.normalize(), [0.13 * shade, 0.215 * shade, 0.05 * shade]);
          }
        }
      }
    }
  }
  return { leaves, trunks };
}

/** Weeds on everything that has been left alone. Clutter without a collider. */
export function buildWeeds(scene: Scene, material: Material): Mesh {
  const rnd = seeded(616);
  const mesh = new Mesh("weeds", scene);
  const [positions, colors] = [[] as number[], [] as number[]];
  for (let i = 0; i < 9; i++) {
    const a = rnd() * Math.PI * 2;
    const [x, z] = [(rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.5];
    const [w, h, lean] = [0.04, 0.25 + rnd() * 0.45, 0.06 + rnd() * 0.2];
    const [sx, sz] = [Math.cos(a) * w, Math.sin(a) * w];
    positions.push(x - sx, -0.04, z - sz, x - sz * 5 * lean, h, z + sx * 5 * lean, x + sx, -0.04, z + sz);
    const dry = rnd() < 0.3;
    for (const k of [0.5, 1.15, 0.5]) colors.push((dry ? 0.27 : 0.12) * k, (dry ? 0.22 : 0.185) * k, 0.06 * k, 1);
  }
  const data = new VertexData();
  data.positions = positions;
  data.colors = colors;
  data.indices = Array.from({ length: positions.length / 3 }, (_, i) => i);
  // Lit like the ground they stand on, not like tiny upright walls.
  data.normals = positions.map((_, i) => (i % 3 === 1 ? 1 : 0));
  data.applyToMesh(mesh);

  const [matrices, tints] = [[] as number[], [] as number[]];
  const taken: Rect[] = [[PLAN.house.x - 4.5, PLAN.house.x + 4.5, PLAN.house.z - 4, PLAN.house.z + 4], [PLAN.chimney.x - 2.4, PLAN.chimney.x + 2.4, PLAN.chimney.z - 2.4, PLAN.chimney.z + 2.4]];
  for (let tries = 0; tries < 26000 && tints.length < 5200 * 4; tries++) {
    const [x, z] = [-113 + rnd() * 206, -112 + rnd() * 224];
    const y = heightAt(x, z);
    if (overgrown(x, z) < 0.2 + rnd() * 0.6 || (y === 0 && isRoad(x, z)) || taken.some((r) => inside(r, x, z))) continue;
    const s = 0.7 + rnd() * 1.1;
    matrices.push(...Matrix.Compose(new Vector3(s, s, s), Quaternion.RotationYawPitchRoll(rnd() * 6.28, 0, 0), new Vector3(x, y, z)).asArray());
    const t = 0.75 + rnd() * 0.5;
    tints.push(t * (0.9 + rnd() * 0.4), t, t * 0.9, 1);
  }
  mesh.thinInstanceSetBuffer("matrix", new Float32Array(matrices), 16, true);
  mesh.thinInstanceSetBuffer("color", new Float32Array(tints), 4, true);
  mesh.material = material;
  return mesh;
}
