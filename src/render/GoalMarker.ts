import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";

const HEIGHT = 34;

/** VISUAL: a column of light over the gate to drive to next, visible over the hills. */
export class GoalMarker {
  private readonly beam: Mesh;
  private readonly material: StandardMaterial;
  private time = 0;

  constructor(scene: Scene) {
    const fade = new DynamicTexture("tex-beam", { width: 4, height: 64 }, scene, false);
    const ctx = fade.getContext() as unknown as CanvasRenderingContext2D;
    const g = ctx.createLinearGradient(0, 0, 0, 64);
    g.addColorStop(0, "rgb(0,0,0)");
    g.addColorStop(1, "rgb(255,255,255)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 4, 64);
    fade.update();
    this.material = new StandardMaterial("mat-goal-beam", scene);
    this.material.disableLighting = true;
    this.material.emissiveColor = new Color3(0.35, 0.85, 1);
    this.material.emissiveTexture = fade;
    this.material.alphaMode = Constants.ALPHA_ADD;
    this.material.alpha = 0.5;
    this.material.backFaceCulling = false;
    this.material.disableDepthWrite = true;
    this.beam = CreateCylinder("goal-beam", { diameter: 2.4, height: HEIGHT, tessellation: 20, cap: 0 }, scene);
    this.beam.material = this.material;
    this.beam.isPickable = false;
    this.beam.applyFog = false;
    this.beam.setEnabled(false);
  }

  update(dt: number, at: Vector3 | null): void {
    this.beam.setEnabled(at !== null);
    if (!at) return;
    this.time += dt;
    this.beam.position.set(at.x, at.y + HEIGHT / 2, at.z);
    this.material.alpha = 0.42 + 0.12 * Math.sin(this.time * 3);
  }
}
