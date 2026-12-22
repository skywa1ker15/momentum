import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import "@babylonjs/core/Meshes/instancedMesh";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Scene } from "@babylonjs/core/scene";
import { CONFIG } from "../core/config";
import { DelayTag } from "./DelayTag";
import { BUTTON, CANNON, CHANNELS } from "./tuning";
import type { GadgetKind } from "./types";

type Shape = "box" | "cylinder" | "sphere";
type Finish = "metal" | "dark" | "olive" | "flash" | "glow";
type Triple = readonly [number, number, number];

/** The parts of a gadget that move or light up. All but the tag hang below `node`, which is never attached to an object. */
export interface GadgetModel {
  node: TransformNode;
  /** Charge and relay: indicator. */
  lamp: InstancedMesh | null;
  /** Button: the part that goes in. */
  cap: InstancedMesh | null;
  /** Cannon: pitches about its pivot and slides back on firing. */
  barrel: TransformNode | null;
  flash: InstancedMesh | null;
  /** Charge: shows its delay. Neither shared nor below `node`, so it is moved and disposed with the charge. */
  tag: DelayTag | null;
}

const FINISHES: Record<Exclude<Finish, "glow" | "flash">, { color: Triple; metallic: number; roughness: number }> = {
  metal: { color: [0.42, 0.44, 0.48], metallic: 0.9, roughness: 0.38 },
  dark: { color: [0.07, 0.075, 0.085], metallic: 0.5, roughness: 0.55 },
  olive: { color: [0.24, 0.26, 0.15], metallic: 0.05, roughness: 0.75 },
};

/**
 * Builds gadget meshes from GPU instances of a few unit shapes. Source meshes and materials
 * are shared between gadgets, made when first needed and thrown away together by release().
 */
export class GadgetModels {
  private readonly sources = new Map<string, Mesh>();
  private readonly materials = new Map<string, PBRMaterial>();

  constructor(private readonly scene: Scene) {}

  /** `floor`: the mounting surface faces up, so a button stands on a post instead of a plate. */
  build(name: string, kind: GadgetKind, channel: number, floor: boolean): GadgetModel {
    const node = new TransformNode(name, this.scene);
    const model: GadgetModel = { node, lamp: null, cap: null, barrel: null, flash: null, tag: null };
    const part = (shape: Shape, finish: Finish, size: Triple, at: Triple, parent = node) => {
      const mesh = this.source(shape, finish, channel).createInstance(`${name}-${finish}`);
      mesh.isPickable = false;
      mesh.parent = parent;
      mesh.scaling.set(...size);
      mesh.position.set(...at);
      return mesh;
    };
    switch (kind) {
      case "charge":
        part("box", "olive", [0.26, 0.08, 0.17], [0, 0.04, 0]);
        part("box", "glow", [0.035, 0.084, 0.174], [-0.07, 0.041, 0]);
        part("box", "glow", [0.035, 0.084, 0.174], [0.07, 0.041, 0]);
        part("box", "dark", [0.08, 0.03, 0.1], [0, 0.09, 0]);
        model.lamp = part("sphere", "glow", [0.035, 0.035, 0.035], [0, 0.11, 0]);
        model.tag = DelayTag.create(name, channel, this.scene);
        break;
      case "relay":
        part("box", "metal", [0.2, 0.09, 0.2], [0, 0.045, 0]);
        part("box", "glow", [0.204, 0.02, 0.204], [0, 0.03, 0]);
        part("cylinder", "dark", [0.014, 0.2, 0.014], [0.07, 0.17, 0.07]);
        model.lamp = part("sphere", "glow", [0.05, 0.05, 0.05], [-0.03, 0.1, -0.03]);
        break;
      case "button": {
        const top = floor ? BUTTON.postHeight : BUTTON.plateHeight;
        if (floor) {
          part("cylinder", "dark", [0.32, 0.04, 0.32], [0, 0.02, 0]);
          part("cylinder", "metal", [0.09, top - 0.06, 0.09], [0, (top - 0.06) / 2, 0]);
          part("cylinder", "metal", [0.25, 0.07, 0.25], [0, top - 0.035, 0]);
        } else {
          part("box", "metal", [0.27, top, 0.27], [0, top / 2, 0]);
        }
        part("cylinder", "dark", [0.21, 0.012, 0.21], [0, top + 0.004, 0]);
        model.cap = part("cylinder", "glow", [0.17, 0.07, 0.17], [0, top + 0.025, 0]);
        break;
      }
      case "cannon": {
        const C = CANNON;
        part("cylinder", "dark", [C.baseDiameter, C.baseHeight, C.baseDiameter], [0, C.baseHeight / 2, 0]);
        part("box", "metal", C.cradle, [0, C.baseHeight + C.cradle[1] / 2, 0]);
        const barrel = new TransformNode(`${name}-barrel`, this.scene);
        barrel.parent = node;
        barrel.position.set(0, C.pivotHeight, 0);
        model.barrel = barrel;
        const tube = (finish: Finish, diameter: number, length: number, z: number) => {
          part("cylinder", finish, [diameter, length, diameter], [0, 0, z], barrel).rotation.x = Math.PI / 2;
        };
        tube("metal", C.barrelDiameter, C.barrelFront + C.barrelBack, (C.barrelFront - C.barrelBack) / 2);
        // Trim stands proud of the barrel by a few millimetres, drawn only.
        tube("glow", C.barrelDiameter + 0.012, 0.05, C.barrelFront - 0.16);
        tube("glow", C.barrelDiameter + 0.012, 0.05, 0.3);
        tube("dark", CONFIG.gadgets.cannon.diameter, 0.01, C.barrelFront);
        model.flash = part("sphere", "flash", [0.7, 0.7, 1.1], [0, 0, C.barrelFront + 0.35], barrel);
        model.flash.setEnabled(false);
        break;
      }
    }
    return model;
  }

  /** Disposes the shared meshes and materials. Every model must be gone already. */
  release(): void {
    for (const m of this.sources.values()) m.dispose();
    for (const m of this.materials.values()) m.dispose();
    this.sources.clear();
    this.materials.clear();
  }

  private source(shape: Shape, finish: Finish, channel: number): Mesh {
    const look = finish === "glow" ? `glow-${CHANNELS[channel].name}` : finish;
    const key = `${shape}-${look}`;
    let mesh = this.sources.get(key);
    if (!mesh) {
      const name = `gadget-src-${key}`;
      mesh =
        shape === "box" ? CreateBox(name, { size: 1 }, this.scene) : shape === "cylinder" ? CreateCylinder(name, { diameter: 1, height: 1, tessellation: 28 }, this.scene) : CreateSphere(name, { diameter: 1, segments: 10 }, this.scene);
      mesh.material = this.material(look, finish, channel);
      mesh.receiveShadows = finish !== "glow" && finish !== "flash";
      mesh.isVisible = false; // instances still render
      mesh.isPickable = false;
      this.sources.set(key, mesh);
    }
    return mesh;
  }

  private material(look: string, finish: Finish, channel: number): PBRMaterial {
    let m = this.materials.get(look);
    if (!m) {
      m = new PBRMaterial(`mat-gadget-${look}`, this.scene);
      if (finish === "glow" || finish === "flash") {
        m.albedoColor = Color3.Black();
        m.metallic = 0;
        m.roughness = 1;
        m.disableLighting = true;
        m.emissiveColor = finish === "flash" ? new Color3(1, 0.8, 0.45) : new Color3(...CHANNELS[channel].color);
        m.emissiveIntensity = finish === "flash" ? 4 : 1.3;
        if (finish === "flash") m.alpha = 0.75;
      } else {
        const def = FINISHES[finish];
        m.albedoColor = new Color3(...def.color);
        m.metallic = def.metallic;
        m.roughness = def.roughness;
      }
      this.materials.set(look, m);
    }
    return m;
  }
}
