import "@babylonjs/core/Meshes/thinInstanceMesh";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import type { SandboxObject } from "../objects/ObjectFactory";
import type { StructureSystem } from "../structures/StructureSystem";

/** How far the coloured boxes stand proud of the members, m. */
const PROUD = 0.03;
/** Neighbours get slightly different sizes, so that where their boxes overlap one always wins, m. */
const STAGGER = 0.004;
/** A colour is redrawn once the utilisation has moved by this much. */
const VISIBLE_CHANGE = 0.012;
/** Boxes are allocated this many at a time. */
const CHUNK = 256;

/**
 * Utilisation and its colour (linear light). Lightness climbs from a dark teal to a bright
 * yellow and falls again to a deep red, and the safe end alone holds blue, so the ends stay
 * apart for those who cannot tell red from green.
 */
const RAMP: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0.004, 0.05, 0.095],
  [0.25, 0.006, 0.15, 0.19],
  [0.45, 0.06, 0.36, 0.26],
  [0.6, 0.62, 0.52, 0.04],
  [0.75, 0.66, 0.2, 0.006],
  [0.9, 0.5, 0.008, 0.006],
];

/** How bright each pair of faces is (x, y, z), so that an unlit building still shows its shape. */
const FACES = [0.8, 1, 0.62] as const;

/** Colour of a utilisation, written to `out` at `at` as r, g, b, a. */
export function stressColor(u: number, out: Float32Array, at: number): void {
  let k = 1;
  while (k < RAMP.length - 1 && u > RAMP[k][0]) k++;
  const [lo, hi] = [RAMP[k - 1], RAMP[k]];
  const f = Math.min(1, Math.max(0, (u - lo[0]) / (hi[0] - lo[0])));
  for (let c = 0; c < 3; c++) out[at + c] = lo[c + 1] + (hi[c + 1] - lo[c + 1]) * f;
  out[at + 3] = 1;
}

/** VISUAL: every standing member in the colour of its load. Reads the structures, never feeds them. */
export class StressOverlay {
  private on = false;
  private stale = true;
  private readonly mesh: Mesh;
  private readonly material: PBRMaterial;
  private readonly members: SandboxObject[] = [];
  private matrices = new Float32Array(0);
  private colors = new Float32Array(0);
  /** Utilisation each box is drawn with, and where it is drawn. */
  private shown = new Float32Array(0);
  private readonly places: Array<{ position: Vector3; rotation: Quaternion }> = [];
  private readonly scale = new Vector3();
  private readonly matrix = new Matrix();
  private readonly restack = () => {
    this.stale = true;
  };

  constructor(
    scene: Scene,
    private readonly structures: StructureSystem,
  ) {
    this.material = new PBRMaterial("mat-stress", scene);
    this.material.unlit = true;
    this.material.albedoColor = Color3.White();
    this.material.fogEnabled = false;
    this.mesh = CreateBox("stress-overlay", { size: 1 }, scene);
    const normals = this.mesh.getVerticesData("normal") ?? [];
    const shades: number[] = [];
    for (let i = 0; i < normals.length; i += 3) {
      const s = Math.abs(normals[i]) * FACES[0] + Math.abs(normals[i + 1]) * FACES[1] + Math.abs(normals[i + 2]) * FACES[2];
      shades.push(s, s, s, 1);
    }
    this.mesh.setVerticesData("color", shades);
    this.mesh.material = this.material;
    this.mesh.isPickable = false;
    this.mesh.doNotSyncBoundingInfo = true;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.setEnabled(false);
    structures.onChange.push(this.restack);
  }

  get enabled(): boolean {
    return this.on;
  }

  set enabled(value: boolean) {
    if (this.on === value) return;
    this.on = value;
    this.stale = true;
    if (!value) {
      this.mesh.setEnabled(false);
      this.members.length = 0;
    }
  }

  /** Members drawn at present. */
  get count(): number {
    return this.members.length;
  }

  /** Call once per frame, after the objects have been placed for drawing. */
  update(): void {
    if (!this.on) return;
    let standing = 0;
    for (const s of this.structures.all) standing += s.standing.size;
    if (this.stale || standing !== this.members.length) this.stack(standing);
    if (standing === 0) return;

    let moved = false;
    let recolored = false;
    for (let i = 0; i < standing; i++) {
      const m = this.members[i];
      const { position, rotation } = this.places[i];
      const q = m.mesh.rotationQuaternion!;
      if (!position.equals(m.mesh.position) || !rotation.equals(q)) {
        position.copyFrom(m.mesh.position);
        rotation.copyFrom(q);
        const by = 2 * PROUD + (i % 7) * STAGGER;
        this.scale.set(m.size.x + by, m.size.y + by, m.size.z + by);
        Matrix.ComposeToRef(this.scale, q, position, this.matrix);
        this.matrix.copyToArray(this.matrices, i * 16);
        moved = true;
      }
      const u = Math.min(1, this.structures.utilisation(m) ?? 0);
      if (Math.abs(u - this.shown[i]) < VISIBLE_CHANGE) continue;
      this.shown[i] = u;
      stressColor(u, this.colors, i * 4);
      recolored = true;
    }
    if (moved) this.mesh.thinInstanceBufferUpdated("matrix");
    if (recolored) this.mesh.thinInstanceBufferUpdated("color");
  }

  dispose(): void {
    const i = this.structures.onChange.indexOf(this.restack);
    if (i >= 0) this.structures.onChange.splice(i, 1);
    this.on = false;
    this.members.length = 0;
    this.mesh.dispose();
    this.material.dispose();
  }

  /** Lists the standing members afresh. update() then fills in every place and colour. */
  private stack(standing: number): void {
    this.stale = false;
    this.members.length = 0;
    for (const s of this.structures.all) this.members.push(...s.standing);
    if (standing > this.shown.length) {
      const room = Math.ceil(standing / CHUNK) * CHUNK;
      this.matrices = new Float32Array(room * 16);
      this.colors = new Float32Array(room * 4);
      this.shown = new Float32Array(room);
      this.mesh.thinInstanceSetBuffer("matrix", this.matrices, 16, false);
      this.mesh.thinInstanceSetBuffer("color", this.colors, 4, false);
      while (this.places.length < room) this.places.push({ position: new Vector3(), rotation: new Quaternion() });
    }
    this.shown.fill(-1);
    for (let i = 0; i < standing; i++) this.places[i].position.set(Number.NaN, 0, 0);
    this.mesh.thinInstanceCount = standing;
    this.mesh.setEnabled(standing > 0);
  }
}
