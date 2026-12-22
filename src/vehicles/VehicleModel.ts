import "@babylonjs/core/Meshes/instancedMesh";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { CreateBoxVertexData } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateCylinderVertexData } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { CreateTorusVertexData } from "@babylonjs/core/Meshes/Builders/torusBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { PhysicsShapeBox, PhysicsShapeContainer, type PhysicsShape } from "@babylonjs/core/Physics/v2/physicsShape";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "./tuning";
import type { VehicleKind } from "./types";

type Look = "orange" | "blue" | "dark" | "rubber" | "metal" | "seat" | "glass" | "lamp" | "tail" | "tailLit";
type Triple = readonly [number, number, number];

/**
 * One piece of bodywork, in the chassis frame: x right, y up from the ground at rest, z forward.
 * A solid piece is a box and is also a collider of exactly the same size, so what is drawn is what is hit.
 */
interface Part {
  look: Look;
  shape: "box" | "cylinder" | "ring";
  /** Edge lengths; for a cylinder or ring diameter, length or thickness (about its y axis), and number of sides. */
  size: Triple;
  at: Triple;
  rotation?: Quaternion;
  solid: boolean;
}

const pitch = (angle: number): Quaternion => Quaternion.RotationAxis(Vector3.Right(), angle);

const box = (look: Look, size: Triple, at: Triple, rotation?: Quaternion): Part => ({ look, shape: "box", size, at, rotation, solid: true });
/** Drawn only: details too small to matter to a collision, or tucked inside a solid part. */
const detail = (look: Look, size: Triple, at: Triple, rotation?: Quaternion): Part => ({ look, shape: "box", size, at, rotation, solid: false });
const tube = (look: Look, diameter: number, length: number, at: Triple, rotation?: Quaternion, sides = 12): Part => ({ look, shape: "cylinder", size: [diameter, length, sides], at, rotation, solid: false });

const ring = (look: Look, diameter: number, thickness: number, at: Triple, rotation: Quaternion): Part => ({ look, shape: "ring", size: [diameter, thickness, 20], at, rotation, solid: false });

/** Square bar between two points. */
function bar(look: Look, a: Triple, b: Triple, thickness: number, solid = true): Part {
  const d = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const length = d.length();
  const rotation = Quaternion.FromUnitVectorsToRef(Vector3.Up(), d.scale(1 / length), new Quaternion());
  return { look, shape: "box", size: [thickness, length, thickness], at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], rotation, solid };
}

/** The same part on both sides. The given one is on the right. */
const both = (make: (side: 1 | -1) => Part): Part[] => [make(1), make(-1)];

const AXLE = Quaternion.RotationAxis(Vector3.Forward(), Math.PI / 2);
const ALONG = pitch(Math.PI / 2);

const BUGGY_PARTS: readonly Part[] = [
  // tub, nose and tail
  box("dark", [1.06, 0.34, 2.3], [0, 0.57, -0.1]),
  box("orange", [0.92, 0.1, 0.9], [0, 0.82, 0.92], pitch(0.2)),
  box("orange", [0.8, 0.24, 0.46], [0, 0.58, 1.3]),
  detail("dark", [0.5, 0.012, 0.6], [0, 0.875, 0.92], pitch(0.2)),
  ...both((s) => box("orange", [0.3, 0.3, 1.0], [s * 0.66, 0.68, -0.12])),
  ...both((s) => detail("dark", [0.02, 0.16, 0.3], [s * 0.805, 0.7, 0.14])),
  box("orange", [0.86, 0.3, 0.72], [0, 0.89, -1.02]),
  ...[-0.24, 0, 0.24].map((z) => detail("dark", [0.62, 0.02, 0.1], [0, 1.045, -1.02 + z])),
  // engine
  ...both((s) => tube("metal", 0.1, 0.5, [s * 0.3, 0.72, -1.5], ALONG)),
  // bumpers
  box("metal", [1.36, 0.09, 0.09], [0, 0.6, 1.72]),
  ...both((s) => bar("metal", [s * 0.32, 0.6, 1.5], [s * 0.32, 0.6, 1.7], 0.07, false)),
  bar("metal", [-0.42, 0.62, 1.7], [-0.3, 0.86, 1.36], 0.06, false),
  bar("metal", [0.42, 0.62, 1.7], [0.3, 0.86, 1.36], 0.06, false),
  box("metal", [1.2, 0.09, 0.09], [0, 0.66, -1.62]),
  ...both((s) => bar("metal", [s * 0.36, 0.66, -1.3], [s * 0.36, 0.66, -1.6], 0.07, false)),
  // roll cage
  ...both((s) => bar("metal", [s * 0.52, 0.8, 0.6], [s * 0.47, 1.62, 0.12], 0.06)),
  ...both((s) => bar("metal", [s * 0.52, 0.8, -0.66], [s * 0.47, 1.62, -0.52], 0.06)),
  ...both((s) => bar("metal", [s * 0.47, 1.62, 0.12], [s * 0.47, 1.62, -0.52], 0.06)),
  ...both((s) => bar("metal", [s * 0.47, 1.6, -0.52], [s * 0.38, 1.02, -1.32], 0.06)),
  ...both((s) => bar("metal", [s * 0.52, 1.02, 0.46], [s * 0.52, 1.02, -0.62], 0.05)),
  bar("metal", [-0.47, 1.62, 0.12], [0.47, 1.62, 0.12], 0.06),
  bar("metal", [-0.47, 1.62, -0.52], [0.47, 1.62, -0.52], 0.06),
  bar("metal", [-0.48, 1.4, -0.56], [0.5, 0.86, -0.65], 0.045, false),
  box("orange", [0.94, 0.04, 0.6], [0, 1.67, -0.2]),
  // suspension arms
  ...[1.25, -1.25].flatMap((z) => both((s) => bar("metal", [s * 0.3, 0.52, z], [s * 0.76, 0.42, z], 0.06, false))),
  // cockpit
  ...both((s) => detail("seat", [0.4, 0.14, 0.42], [s * 0.25, 0.8, -0.22])),
  ...both((s) => detail("seat", [0.4, 0.56, 0.12], [s * 0.25, 1.08, -0.48], pitch(-0.18))),
  detail("dark", [0.94, 0.16, 0.18], [0, 0.92, 0.42]),
  ring("dark", 0.32, 0.03, [-0.25, 1.06, 0.24], pitch(-1.05)),
  detail("dark", [0.3, 0.015, 0.05], [-0.25, 1.06, 0.24], pitch(-1.05)),
  bar("dark", [-0.25, 1.06, 0.24], [-0.25, 0.95, 0.42], 0.04, false),
  // lights
  ...both((s) => tube("dark", 0.2, 0.08, [s * 0.26, 0.7, 1.52], ALONG)),
  ...both((s) => tube("lamp", 0.16, 0.03, [s * 0.26, 0.7, 1.57], ALONG)),
  ...[-0.3, -0.1, 0.1, 0.3].flatMap((x) => [tube("dark", 0.14, 0.1, [x, 1.77, 0.1], ALONG), tube("lamp", 0.11, 0.02, [x, 1.77, 0.155], ALONG)]),
  ...both((s) => detail("tail", [0.18, 0.09, 0.03], [s * 0.32, 0.92, -1.39])),
];

const TRUCK_PARTS: readonly Part[] = [
  // frame
  box("dark", [0.9, 0.28, 6.2], [0, 0.86, -0.25]),
  ...both((s) => box("metal", [0.44, 0.46, 1.0], [s * 0.9, 0.98, 0.42])),
  ...both((s) => detail("dark", [0.02, 0.48, 0.05], [s * 1.125, 0.98, 0.42])),
  // cab
  box("blue", [2.24, 0.95, 1.55], [0, 1.45, 2.2]),
  box("blue", [2.16, 0.1, 1.5], [0, 2.81, 2.08]),
  ...both((s) => box("blue", [0.1, 0.86, 0.1], [s * 1.02, 2.34, 2.76])),
  ...both((s) => box("blue", [0.1, 0.86, 0.12], [s * 1.02, 2.34, 1.42])),
  box("blue", [1.94, 0.86, 0.08], [0, 2.34, 1.4]),
  box("glass", [1.94, 0.86, 0.04], [0, 2.34, 2.78]),
  ...both((s) => box("glass", [0.04, 0.86, 1.22], [s * 1.04, 2.34, 2.09])),
  ...both((s) => detail("dark", [0.02, 0.05, 0.2], [s * 1.13, 1.78, 1.75])),
  ...both((s) => detail("dark", [0.012, 0.86, 0.02], [s * 1.122, 1.45, 1.5])),
  ...both((s) => bar("dark", [s * 1.06, 2.5, 2.8], [s * 1.28, 2.5, 2.92], 0.04, false)),
  ...both((s) => detail("dark", [0.2, 0.36, 0.05], [s * 1.28, 2.42, 2.92])),
  detail("dark", [2.2, 0.03, 0.26], [0, 2.87, 2.86], pitch(0.12)),
  ...[-0.6, -0.3, 0, 0.3, 0.6].map((x) => detail("lamp", [0.14, 0.06, 0.05], [x, 2.9, 2.74])),
  // interior
  ...both((s) => detail("seat", [0.6, 0.3, 0.5], [s * 0.5, 1.98, 1.95])),
  ...both((s) => detail("seat", [0.6, 0.62, 0.12], [s * 0.5, 2.28, 1.66])),
  detail("dark", [1.9, 0.18, 0.26], [0, 2.0, 2.62]),
  ring("dark", 0.44, 0.035, [-0.5, 2.16, 2.42], pitch(-0.7)),
  detail("dark", [0.42, 0.015, 0.06], [-0.5, 2.16, 2.42], pitch(-0.7)),
  bar("dark", [-0.5, 2.16, 2.42], [-0.5, 2.04, 2.52], 0.05, false),
  // grille and front bumper
  detail("dark", [1.5, 0.5, 0.05], [0, 1.6, 2.99]),
  ...[1.45, 1.6, 1.75].map((y) => detail("metal", [1.44, 0.04, 0.03], [0, y, 3.02])),
  box("metal", [2.5, 0.36, 0.26], [0, 1.02, 3.1]),
  ...both((s) => bar("metal", [s * 0.62, 1.0, 3.18], [s * 0.62, 1.72, 3.18], 0.08)),
  bar("metal", [-0.62, 1.72, 3.18], [0.62, 1.72, 3.18], 0.08),
  bar("metal", [-0.62, 1.4, 3.18], [0.62, 1.4, 3.18], 0.06),
  ...both((s) => detail("dark", [0.34, 0.26, 0.04], [s * 0.93, 1.42, 2.99])),
  ...both((s) => detail("lamp", [0.27, 0.19, 0.03], [s * 0.93, 1.42, 3.01])),
  // load bed
  box("dark", [2.34, 0.12, 3.9], [0, 1.46, -1.5]),
  ...both((s) => box("blue", [0.07, 0.5, 3.9], [s * 1.135, 1.77, -1.5])),
  ...[0.3, -0.9, -2.1, -3.3].flatMap((z) => both((s) => detail("metal", [0.03, 0.54, 0.1], [s * 1.18, 1.77, z]))),
  box("blue", [2.2, 0.9, 0.07], [0, 1.97, 0.4]),
  box("blue", [2.2, 0.5, 0.07], [0, 1.77, -3.4]),
  ...both((s) => tube("metal", 0.13, 1.7, [s * 0.9, 2.3, 0.62])),
  ...both((s) => tube("dark", 0.22, 0.8, [s * 0.9, 2.1, 0.62])),
  // rear
  box("metal", [2.1, 0.16, 0.12], [0, 0.98, -3.38]),
  ...both((s) => detail("tail", [0.36, 0.13, 0.04], [s * 0.78, 1.16, -3.42])),
  ...both((s) => detail("dark", [0.44, 0.17, 0.05], [s * 0.78, 1.16, -3.4])),
  ...both((s) => detail("dark", [0.46, 0.62, 0.03], [s * 1.05, 0.98, -3.2])),
  // axles
  ...[2.1, -1.1, -2.45].map((z) => tube("dark", 0.2, 1.7, [0, 0.62, z], AXLE)),
];

const PARTS: Record<VehicleKind, readonly Part[]> = { buggy: BUGGY_PARTS, truck: TRUCK_PARTS };

/** A wheel about its own centre, axle along x. */
function wheelParts(kind: VehicleKind): Part[] {
  const { radius: r, width: w } = TUNING[kind].wheel;
  const blocks = kind === "buggy" ? 14 : 18;
  const spokes = kind === "buggy" ? 5 : 8;
  const parts: Part[] = [tube("rubber", 2 * r * 0.95, w, [0, 0, 0], AXLE, 28), tube("rubber", 2 * r * 0.98, w * 0.7, [0, 0, 0], AXLE, 28)];
  for (let i = 0; i < blocks; i++) {
    for (const side of [1, -1]) {
      const a = ((i + (side > 0 ? 0 : 0.5)) / blocks) * Math.PI * 2;
      const rr = r * 0.965;
      parts.push(detail("rubber", [w * 0.42, r * 0.07, r * 0.2], [side * w * 0.27, Math.cos(a) * rr, Math.sin(a) * rr], pitch(a)));
    }
  }
  parts.push(tube("metal", 2 * r * 0.58, w * 1.02, [0, 0, 0], AXLE, 20), tube("dark", 2 * r * 0.48, w * 1.05, [0, 0, 0], AXLE, 20), tube("metal", r * 0.36, w * 1.16, [0, 0, 0], AXLE, 10));
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    parts.push(detail("metal", [w * 1.1, r * 0.44, r * 0.11], [0, Math.cos(a) * r * 0.32, Math.sin(a) * r * 0.32], pitch(a)));
  }
  return parts;
}

function vertexData(part: Part): VertexData {
  const [x, y, z] = part.size;
  const data =
    part.shape === "box"
      ? CreateBoxVertexData({ width: x, height: y, depth: z })
      : part.shape === "ring"
        ? CreateTorusVertexData({ diameter: x, thickness: y, tessellation: z })
        : CreateCylinderVertexData({ diameter: x, height: y, tessellation: z });
  data.uvs = null; // nothing is textured
  return data.transform(Matrix.Compose(Vector3.One(), part.rotation ?? Quaternion.Identity(), new Vector3(...part.at)));
}

/** Collision shape of a vehicle: one box per solid part, plus one per tyre so that wheels do not pass through walls. */
export function createChassisShape(kind: VehicleKind, scene: Scene): { shape: PhysicsShapeContainer; children: PhysicsShape[] } {
  const shape = new PhysicsShapeContainer(scene);
  const children: PhysicsShape[] = [];
  const add = (size: Triple, at: Triple, rotation = Quaternion.Identity()): void => {
    const child = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(...size), scene);
    // Bodywork slides over what it scrapes: the tyres are what grips.
    child.material = { friction: 0.2, restitution: 0.05 };
    shape.addChild(child, new Vector3(...at), rotation);
    children.push(child);
  };
  for (const p of PARTS[kind]) if (p.solid) add(p.size, p.at, p.rotation);
  const { wheel, axles } = TUNING[kind];
  // The upper half of the tyre only. The lower half belongs to the suspension ray, which must be able to climb.
  const height = wheel.radius * 0.9;
  for (const axle of axles) for (const side of [1, -1]) add([wheel.width, height, wheel.radius * 1.7], [side * wheel.halfTrack, wheel.radius + height / 2, axle.z]);
  return { shape, children };
}

export interface VehicleMeshes {
  /** One per wheel, right then left on each axle from the front. Rotation and height are set every frame. */
  wheels: AbstractMesh[];
  casters: AbstractMesh[];
  setBrakeLight(lit: boolean): void;
}

/**
 * Draws the vehicles. Every kind is built once, merged into one mesh per material, and each
 * vehicle is a set of instances of those, so four vehicles cost the draw calls of one of each kind.
 */
export class VehicleModels {
  private readonly materials = new Map<Look, PBRMaterial>();
  private readonly sources = new Map<string, Map<Look, Mesh>>();

  constructor(private readonly scene: Scene) {}

  build(kind: VehicleKind, node: TransformNode): VehicleMeshes {
    const casters: AbstractMesh[] = [];
    const tails: Mesh[] = [];
    for (const [look, source] of this.source(`${kind}-body`, () => PARTS[kind])) {
      const name = `${node.name}-${look}`;
      if (look === "tail") {
        // An instance cannot have its own material, and each vehicle brakes by itself.
        const mesh = source.clone(name, node);
        mesh.isVisible = true;
        mesh.isPickable = false;
        tails.push(mesh);
        continue;
      }
      const mesh = source.createInstance(name);
      mesh.parent = node;
      mesh.isPickable = false;
      if (look !== "glass" && look !== "lamp") casters.push(mesh);
    }

    const wheels: AbstractMesh[] = [];
    const wheelSource = this.source(`${kind}-wheel`, () => wheelParts(kind));
    for (let i = 0; i < TUNING[kind].axles.length * 2; i++) {
      let hub: AbstractMesh | null = null;
      for (const [look, source] of wheelSource) {
        const mesh: AbstractMesh = source.createInstance(`${node.name}-wheel${i}-${look}`);
        mesh.parent = hub ?? node;
        mesh.isPickable = false;
        casters.push(mesh);
        hub ??= mesh;
      }
      hub!.rotationQuaternion = Quaternion.Identity();
      wheels.push(hub!);
    }
    let lit = false;
    return {
      wheels,
      casters,
      setBrakeLight: (on) => {
        if (on === lit) return;
        lit = on;
        for (const t of tails) t.material = this.material(on ? "tailLit" : "tail");
      },
    };
  }

  dispose(): void {
    for (const looks of this.sources.values()) for (const mesh of looks.values()) mesh.dispose();
    for (const m of this.materials.values()) m.dispose();
    this.sources.clear();
    this.materials.clear();
  }

  private source(key: string, parts: () => readonly Part[]): Map<Look, Mesh> {
    let looks = this.sources.get(key);
    if (looks) return looks;
    looks = new Map();
    const all = parts();
    for (const look of new Set(all.map((p) => p.look))) {
      const [first, ...rest] = all.filter((p) => p.look === look).map(vertexData);
      const mesh = new Mesh(`src-${key}-${look}`, this.scene);
      (rest.length ? first.merge(rest) : first).applyToMesh(mesh);
      mesh.material = this.material(look);
      mesh.receiveShadows = look !== "glass";
      mesh.isVisible = false; // its instances still render
      mesh.isPickable = false;
      looks.set(look, mesh);
    }
    this.sources.set(key, looks);
    return looks;
  }

  private material(look: Look): PBRMaterial {
    let m = this.materials.get(look);
    if (m) return m;
    m = new PBRMaterial(`mat-vehicle-${look}`, this.scene);
    const set = (color: Triple, metallic: number, roughness: number): void => {
      m!.albedoColor = new Color3(...color);
      m!.metallic = metallic;
      m!.roughness = roughness;
    };
    const glow = (color: Triple, intensity: number): void => {
      m!.emissiveColor = new Color3(...color);
      m!.emissiveIntensity = intensity;
    };
    switch (look) {
      case "orange":
        set([0.85, 0.2, 0.03], 0.15, 0.32);
        break;
      case "blue":
        set([0.05, 0.17, 0.34], 0.2, 0.35);
        break;
      case "dark":
        set([0.045, 0.048, 0.055], 0.2, 0.62);
        break;
      case "rubber":
        set([0.025, 0.025, 0.028], 0, 0.88);
        break;
      case "metal":
        set([0.52, 0.54, 0.58], 0.85, 0.36);
        break;
      case "seat":
        set([0.16, 0.05, 0.04], 0, 0.8);
        break;
      case "glass":
        set([0.35, 0.48, 0.52], 0, 0.06);
        m.alpha = 0.25;
        m.backFaceCulling = false;
        break;
      case "lamp":
        set([0.9, 0.9, 0.85], 0, 0.2);
        glow([1, 0.93, 0.78], 1.3);
        break;
      case "tail":
        set([0.4, 0.02, 0.02], 0, 0.3);
        glow([1, 0.05, 0.03], 0.25);
        break;
      case "tailLit":
        set([0.4, 0.02, 0.02], 0, 0.3);
        glow([1, 0.08, 0.04], 2.6);
        break;
    }
    this.materials.set(look, m);
    return m;
  }
}
