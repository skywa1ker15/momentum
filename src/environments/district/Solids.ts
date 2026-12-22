import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Material } from "@babylonjs/core/Materials/material";
import { PhysicsShapeBox, PhysicsShapeContainer, PhysicsShapeConvexHull, type PhysicsShape } from "@babylonjs/core/Physics/v2/physicsShape";
import type { Scene } from "@babylonjs/core/scene";
import type { Rect } from "./plan";

export type RGB = readonly [number, number, number];
type Point = readonly [number, number];
type Side = "x-" | "x+" | "y-" | "y+" | "z-" | "z+";

export interface BoxLook {
  /** Faces that are never seen. */
  hide?: readonly Side[];
  /** Drawn only: for trim too small to notice walking through. */
  ghost?: boolean;
}

interface Hull {
  points: Vector3[];
  /** Set for boxes, which have a cheaper shape. */
  box?: { center: Vector3; rotation: Quaternion; size: Vector3 };
}

const FACES: ReadonlyArray<readonly [Side, readonly [number, number, number]]> = [
  ["x-", [-1, 0, 0]],
  ["x+", [1, 0, 0]],
  ["y-", [0, -1, 0]],
  ["y+", [0, 1, 0]],
  ["z-", [0, 0, -1]],
  ["z+", [0, 0, 1]],
];

/**
 * Collects static things made of flat faces into one mesh, and the same faces as convex
 * pieces into one collider, so that what is drawn is what is hit and a hundred of them cost
 * one draw call and one body.
 */
export class Solids {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];
  private readonly hulls: Hull[] = [];
  private origin = Vector3.Zero();
  private turn = Quaternion.Identity();

  /** `tile`: side of the area one repeat of the texture covers, m. */
  constructor(private readonly tile = 1) {}

  /** What follows is given relative to this spot, turned by `yaw`. */
  at(x: number, y: number, z: number, yaw = 0): this {
    this.origin = new Vector3(x, y, z);
    this.turn = Quaternion.RotationAxis(Vector3.Up(), yaw);
    return this;
  }

  /** A flat convex polygon seen from the side `normal` points to. Texture coordinates default to metres across its plane. */
  face(points: readonly Vector3[], normal: Vector3, color: RGB, uvs?: readonly Point[]): void {
    const first = this.positions.length / 3;
    const n = normal.applyRotationQuaternion(this.turn);
    const [ax, ay] = Math.abs(normal.y) > 0.7 ? (["x", "z"] as const) : Math.abs(normal.x) > Math.abs(normal.z) ? (["z", "y"] as const) : (["x", "y"] as const);
    points.forEach((p, i) => {
      const w = this.world(p);
      this.positions.push(w.x, w.y, w.z);
      this.normals.push(n.x, n.y, n.z);
      this.colors.push(color[0], color[1], color[2], 1);
      const [u, v] = uvs ? uvs[i] : [p[ax] / this.tile, p[ay] / this.tile];
      this.uvs.push(u, v);
    });
    const [a, b, c] = points;
    const turned = Vector3.Dot(Vector3.Cross(a.subtract(b), c.subtract(b)), normal) < 0;
    for (let i = 1; i < points.length - 1; i++) this.indices.push(first, first + (turned ? i + 1 : i), first + (turned ? i : i + 1));
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: RGB, look: BoxLook = {}): this {
    for (const [side, n] of FACES) {
      if (look.hide?.includes(side)) continue;
      const pick = (k: number, lo: number, hi: number, other: number) => (n[k] !== 0 ? (n[k] > 0 ? hi : lo) : other);
      const corner = (u: number, v: number) => {
        const free = [u, v];
        const at = [[x0, x1], [y0, y1], [z0, z1]].map(([lo, hi], k) => pick(k, lo, hi, n[k] === 0 ? (free.shift() ? hi : lo) : 0));
        return new Vector3(at[0], at[1], at[2]);
      };
      this.face([corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)], new Vector3(...n), color);
    }
    if (!look.ghost) this.solidBox([x0, x1, z0, z1], y0, y1);
    return this;
  }

  /** A convex outline pushed along x or z. The outline is given as (z, y) or (x, y). */
  prism(along: "x" | "z", outline: readonly Point[], from: number, to: number, color: RGB, look: { ends?: RGB; ghost?: boolean } = {}): this {
    const point = ([u, y]: Point, t: number) => (along === "x" ? new Vector3(t, y, u) : new Vector3(u, y, t));
    const mid = outline.reduce((s, p) => [s[0] + p[0] / outline.length, s[1] + p[1] / outline.length], [0, 0]);
    outline.forEach((p, i) => {
      const q = outline[(i + 1) % outline.length];
      let [nu, ny] = [q[1] - p[1], p[0] - q[0]];
      const length = Math.hypot(nu, ny);
      const sign = nu * (p[0] - mid[0]) + ny * (p[1] - mid[1]) < 0 ? -1 : 1;
      [nu, ny] = [(nu * sign) / length, (ny * sign) / length];
      this.face([point(p, from), point(q, from), point(q, to), point(p, to)], along === "x" ? new Vector3(0, ny, nu) : new Vector3(nu, ny, 0), color);
    });
    for (const t of [from, to]) {
      const out = t === Math.max(from, to) ? 1 : -1;
      this.face(outline.map((p) => point(p, t)), along === "x" ? new Vector3(out, 0, 0) : new Vector3(0, 0, out), look.ends ?? color);
    }
    if (!look.ghost) this.solid(outline.flatMap((p) => [point(p, from), point(p, to)]));
    return this;
  }

  /** A convex collider that is not drawn. */
  solid(points: readonly Vector3[]): void {
    this.hulls.push({ points: points.map((p) => this.world(p)) });
  }

  /** A box collider that is not drawn. */
  solidBox([x0, x1, z0, z1]: Rect, y0: number, y1: number): void {
    this.hulls.push({ points: [], box: { center: this.world(new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)), rotation: this.turn.clone(), size: new Vector3(x1 - x0, y1 - y0, z1 - z0) } });
  }

  mesh(name: string, scene: Scene, material: Material): Mesh {
    const data = new VertexData();
    data.positions = this.positions;
    data.normals = this.normals;
    data.uvs = this.uvs;
    data.colors = this.colors;
    data.indices = this.indices;
    const mesh = new Mesh(name, scene);
    data.applyToMesh(mesh);
    mesh.material = material;
    mesh.receiveShadows = true;
    return mesh;
  }

  /** The collider, and its parts, which have to be disposed after it. */
  collider(scene: Scene, friction: number): { shape: PhysicsShapeContainer; parts: PhysicsShape[] } {
    const shape = new PhysicsShapeContainer(scene);
    const parts = this.hulls.map(({ points, box }) => {
      let part: PhysicsShape;
      if (box) part = new PhysicsShapeBox(box.center, box.rotation, box.size, scene);
      else {
        const hull = new Mesh("hull", scene);
        const data = new VertexData();
        data.positions = points.flatMap((p) => [p.x, p.y, p.z]);
        data.indices = points.map((_, i) => i);
        data.applyToMesh(hull);
        part = new PhysicsShapeConvexHull(hull, scene);
        hull.dispose();
      }
      part.material = { friction, restitution: 0.1 };
      shape.addChild(part);
      return part;
    });
    return { shape, parts };
  }

  private world(p: Vector3): Vector3 {
    return p.applyRotationQuaternion(this.turn).addInPlace(this.origin);
  }
}
