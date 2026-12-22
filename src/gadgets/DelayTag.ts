import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { CHANNELS, TAG } from "./tuning";

/** VISUAL: a small sign by a charge with its delay in seconds, in the colour of its channel. */
export class DelayTag {
  private readonly mesh: Mesh;
  private readonly material: StandardMaterial;
  private readonly texture: DynamicTexture;
  private readonly color: string;
  private text = "";

  /** Null where there is no canvas to draw on, as in tests. */
  static create(name: string, channel: number, scene: Scene): DelayTag | null {
    return typeof document === "undefined" ? null : new DelayTag(name, channel, scene);
  }

  private constructor(name: string, channel: number, scene: Scene) {
    const [width, height] = TAG.pixels;
    this.color = new Color3(...CHANNELS[channel].color).toGammaSpace().toHexString();
    this.texture = new DynamicTexture(`tex-${name}-tag`, { width, height }, scene, true);
    this.texture.anisotropicFilteringLevel = 4;
    this.material = new StandardMaterial(`mat-${name}-tag`, scene);
    this.material.disableLighting = true;
    this.material.emissiveTexture = this.texture;
    this.mesh = CreatePlane(`${name}-tag`, { width: TAG.width, height: TAG.height }, scene);
    this.mesh.material = this.material;
    this.mesh.billboardMode = TransformNode.BILLBOARDMODE_ALL;
    this.mesh.isPickable = false;
  }

  /** `position` and `normal`: where the charge sits. */
  follow(position: Vector3, normal: Vector3): void {
    normal.scaleToRef(TAG.standoff, this.mesh.position).addInPlace(position);
    this.mesh.position.y += TAG.lift * (1 - Math.abs(normal.y));
  }

  show(delay: number): void {
    const text = `${delay} s`;
    if (text === this.text) return;
    this.text = text;
    const [w, h] = TAG.pixels;
    const ctx = this.texture.getContext() as unknown as CanvasRenderingContext2D;
    ctx.fillStyle = "#0a0e14";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = this.color;
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, w - 6, h - 6);
    ctx.fillStyle = this.color;
    ctx.font = "700 74px Consolas, 'Cascadia Mono', ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, h / 2 + 4, w - 24);
    this.texture.update();
  }

  dispose(): void {
    this.mesh.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
