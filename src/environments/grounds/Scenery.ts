import "@babylonjs/core/Meshes/thinInstanceMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import type { OutdoorMaterials } from "../../render/OutdoorMaterials";
import { LAYOUT, lakeDistance, type Terrain } from "./Terrain";
import { seeded, valueNoise } from "./noise";

type RGB = readonly [number, number, number];

/** Collects flat-shaded triangles with vertex colours. */
class Facets {
  readonly positions: number[] = [];
  readonly colors: number[] = [];

  tri(a: Vector3, b: Vector3, c: Vector3, color: RGB): void {
    for (const p of [a, b, c]) {
      this.positions.push(p.x, p.y, p.z);
      this.colors.push(color[0], color[1], color[2], 1);
    }
  }

  /** Open ring-to-ring surface; a zero top radius makes a cone. */
  tube(y0: number, r0: number, y1: number, r1: number, sides: number, low: RGB, high: RGB, twist = 0): void {
    const at = (i: number, y: number, r: number) => {
      const a = ((i + twist) / sides) * Math.PI * 2;
      return new Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    };
    for (let i = 0; i < sides; i++) {
      this.tri(at(i, y0, r0), at(i + 1, y0, r0), at(i, y1, r1), low);
      if (r1 > 0) this.tri(at(i + 1, y0, r0), at(i + 1, y1, r1), at(i, y1, r1), high);
    }
  }

  mesh(name: string, scene: Scene): Mesh {
    const mesh = new Mesh(name, scene);
    const data = new VertexData();
    data.positions = this.positions;
    data.colors = this.colors;
    data.indices = Array.from({ length: this.positions.length / 3 }, (_, i) => i);
    const normals: number[] = [];
    VertexData.ComputeNormals(data.positions, data.indices, normals);
    data.normals = normals;
    data.applyToMesh(mesh);
    return mesh;
  }
}

/** Faces of an icosahedron split once: a rough ball of 80 facets. */
function ball(rough: (dir: Vector3) => number): Vector3[][] {
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => new Vector3(p[0], p[1], p[2]).normalize());
  const f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const out: Vector3[][] = [];
  const mid = (a: Vector3, b: Vector3) => a.add(b).normalize();
  const push = (a: Vector3, b: Vector3, c: Vector3) => out.push([a, b, c].map((p) => p.scale(rough(p))));
  for (const [i, j, k] of f) {
    const [a, b, c] = [v[i], v[j], v[k]];
    const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
    // Wound clockwise as seen from outside, which is what the engine calls front-facing.
    push(a, ca, ab);
    push(b, ab, bc);
    push(c, bc, ca);
    push(ab, ca, bc);
  }
  return out;
}

const TRUNK: RGB = [0.2, 0.13, 0.08];
/** Radius and height of a trunk at scale 1, shared by what is drawn and what is hit. */
const TRUNKS = { pine: { r: 0.2, h: 2.2 }, broad: { r: 0.24, h: 2.8 } } as const;
const TRUNK_SIDES = 7;

function pine(scene: Scene): Mesh {
  const f = new Facets();
  f.tube(-0.6, TRUNKS.pine.r, TRUNKS.pine.h, TRUNKS.pine.r, TRUNK_SIDES, TRUNK, TRUNK);
  const tiers = [[1.5, 1.9, 4.3], [3.0, 1.55, 5.7], [4.5, 1.15, 7.2], [5.9, 0.75, 8.6]];
  tiers.forEach(([y, r, top], i) => {
    const shade = 0.78 + i * 0.1;
    f.tube(y, r, top, 0, 9, [0.055 * shade, 0.15 * shade, 0.065 * shade], [0, 0, 0], i * 0.5);
    f.tube(y + 0.12, 0.05, y, r, 9, [0.02, 0.05, 0.025], [0.02, 0.05, 0.025], i * 0.5);
  });
  return f.mesh("trees-pine", scene);
}

function broadleaf(scene: Scene): Mesh {
  const f = new Facets();
  f.tube(-0.6, TRUNKS.broad.r, TRUNKS.broad.h, TRUNKS.broad.r, TRUNK_SIDES, TRUNK, TRUNK);
  const rnd = seeded(91);
  for (const [x, y, z, r] of [[0, 4.6, 0, 2.1], [1.2, 3.9, 0.5, 1.35], [-1.0, 4.0, 0.8, 1.3], [0.1, 3.8, -1.2, 1.4]]) {
    const o = new Vector3(x, y, z);
    for (const t of ball((d) => r * (0.94 + 0.16 * valueNoise(d.x * 2.3 + x, d.y * 2.3 + d.z * 1.7, 31)))) {
      const up = (t[0].y + t[1].y + t[2].y) / (3 * r);
      const shade = 0.72 + 0.34 * up + rnd() * 0.12;
      f.tri(t[0].add(o), t[1].add(o), t[2].add(o), [0.115 * shade, 0.235 * shade, 0.055 * shade]);
    }
  }
  return f.mesh("trees-broad", scene);
}

function grassTuft(scene: Scene): Mesh {
  const f = new Facets();
  const rnd = seeded(17);
  for (let i = 0; i < 7; i++) {
    const a = rnd() * Math.PI * 2;
    const [x, z] = [(rnd() - 0.5) * 0.34, (rnd() - 0.5) * 0.34];
    const [w, h, lean] = [0.035, 0.24 + rnd() * 0.26, 0.05 + rnd() * 0.12];
    const side = new Vector3(Math.cos(a) * w, 0, Math.sin(a) * w);
    const root = new Vector3(x, -0.03, z);
    f.tri(root.subtract(side), root.add(new Vector3(-Math.sin(a) * lean, h, Math.cos(a) * lean)), root.add(side), [0.17, 0.27, 0.08]);
  }
  const mesh = f.mesh("grass", scene);
  // Blades light like the ground they stand on, not like tiny vertical walls.
  const n = mesh.getTotalVertices();
  mesh.setVerticesData("normal", Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0)));
  return mesh;
}

export interface Scenery {
  /** Everything drawn. */
  meshes: Mesh[];
  /** Those worth a shadow. */
  casters: Mesh[];
  /** Clutter without a collider. */
  decoration: Mesh[];
  /** Trunks and rocks as one invisible mesh whose triangles are exactly the drawn ones. */
  collider: Mesh;
}

/** Distances the plants keep from everything that is driven on or built. */
function clearOf(terrain: Terrain, x: number, z: number, margin: number): boolean {
  const { apron, site, lake, cell, size } = LAYOUT;
  if (x > apron.minX - margin && x < apron.maxX + margin && z > apron.minZ - margin && z < apron.maxZ + margin) return false;
  if (Math.hypot(x - site.x, z - site.z) < site.radius + margin) return false;
  if (lakeDistance(x, z) < 1.12 || terrain.heightAt(x, z) < lake.surface + 0.7) return false;
  const i = Math.round((x + size / 2) / cell);
  const j = Math.round((z + size / 2) / cell);
  return terrain.roadDistance[j * terrain.n + i] > LAYOUT.road.halfWidth + margin;
}

function steepness(terrain: Terrain, x: number, z: number): number {
  return Math.hypot(terrain.heightAt(x + 1, z) - terrain.heightAt(x - 1, z), terrain.heightAt(x, z + 1) - terrain.heightAt(x, z - 1)) / 2;
}

/** Plants trees, rocks and grass. Seeded: the same map every time. */
export function buildScenery(scene: Scene, terrain: Terrain, m: OutdoorMaterials): Scenery {
  const rnd = seeded(4242);
  const spread = LAYOUT.size - 16;
  const spot = () => [(rnd() - 0.5) * spread, (rnd() - 0.5) * spread] as const;
  const solid: number[] = [];

  const plant = (mesh: Mesh, trunk: { r: number; h: number }, count: number, wood: number) => {
    const matrices: number[] = [];
    const tints: number[] = [];
    for (let tries = 0; tries < count * 40 && matrices.length < count * 16; tries++) {
      const [x, z] = spot();
      // Woods, not an even sprinkle: noise decides where this kind grows.
      if (valueNoise(x / 38, z / 38, wood) < 0.05 + rnd() * 0.35) continue;
      if (!clearOf(terrain, x, z, 6) || steepness(terrain, x, z) > 0.75) continue;
      const s = 0.75 + rnd() * 0.75;
      const at = new Vector3(x, terrain.heightAt(x, z), z);
      const matrix = Matrix.Compose(new Vector3(s, s * (0.9 + rnd() * 0.25), s), Quaternion.RotationYawPitchRoll(rnd() * Math.PI * 2, 0, 0), at);
      matrices.push(...matrix.asArray());
      const t = 0.8 + rnd() * 0.4;
      tints.push(t * (0.92 + rnd() * 0.2), t, t * 0.95, 1);
      const f = new Facets();
      f.tube(-0.6, trunk.r, trunk.h, trunk.r, TRUNK_SIDES, TRUNK, TRUNK);
      for (let i = 0; i < f.positions.length; i += 3) {
        const p = Vector3.TransformCoordinates(new Vector3(f.positions[i], f.positions[i + 1], f.positions[i + 2]), matrix);
        solid.push(p.x, p.y, p.z);
      }
    }
    mesh.thinInstanceSetBuffer("matrix", new Float32Array(matrices), 16, true);
    mesh.thinInstanceSetBuffer("color", new Float32Array(tints), 4, true);
    mesh.material = m.plant;
  };
  const pines = pine(scene);
  plant(pines, TRUNKS.pine, 210, 71);
  const broad = broadleaf(scene);
  plant(broad, TRUNKS.broad, 130, 72);

  const rocks = new Facets();
  for (let made = 0, tries = 0; made < 64 && tries < 4000; tries++) {
    const [x, z] = spot();
    if (!clearOf(terrain, x, z, 4)) continue;
    const r = 0.5 + rnd() ** 3 * 2.6;
    const o = new Vector3(x, terrain.heightAt(x, z) + r * 0.15, z);
    const [sx, sy, sz, key] = [0.8 + rnd() * 0.6, 0.55 + rnd() * 0.4, 0.8 + rnd() * 0.6, rnd() * 100];
    for (const t of ball((d) => r * (0.85 + 0.35 * valueNoise(d.x * 1.6 + key, d.y * 1.6 + d.z * 1.3, 33)))) {
      const g = 0.23 + rnd() * 0.07;
      const [a, b, c] = t.map((p) => new Vector3(p.x * sx, p.y * sy, p.z * sz).addInPlace(o));
      rocks.tri(a, b, c, [g, g * 0.97, g * 0.9]);
    }
    made++;
  }
  const rockMesh = rocks.mesh("rocks", scene);
  rockMesh.material = m.rock;
  for (const p of rocks.positions) solid.push(p);

  const grass = grassTuft(scene);
  const blades: number[] = [];
  const greens: number[] = [];
  for (let tries = 0; tries < 60000 && blades.length < 16000 * 16; tries++) {
    const [x, z] = spot();
    if (valueNoise(x / 9, z / 9, 81) < rnd() - 0.45) continue;
    if (!clearOf(terrain, x, z, 1.2) || steepness(terrain, x, z) > 0.6) continue;
    const s = 0.7 + rnd() * 0.9;
    blades.push(...Matrix.Compose(new Vector3(s, s, s), Quaternion.RotationYawPitchRoll(rnd() * 6.28, 0, 0), new Vector3(x, terrain.heightAt(x, z), z)).asArray());
    const t = 0.75 + rnd() * 0.5;
    greens.push(t * (0.9 + rnd() * 0.5), t, t * 0.9, 1);
  }
  grass.thinInstanceSetBuffer("matrix", new Float32Array(blades), 16, true);
  grass.thinInstanceSetBuffer("color", new Float32Array(greens), 4, true);
  grass.material = m.plant;

  const collider = new Mesh("scenery-solid", scene);
  const data = new VertexData();
  data.positions = solid;
  data.indices = Array.from({ length: solid.length / 3 }, (_, i) => i);
  data.applyToMesh(collider);
  collider.isVisible = false;
  return { meshes: [pines, broad, rockMesh, grass], casters: [pines, broad, rockMesh], decoration: [grass], collider };
}
