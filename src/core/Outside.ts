import type { App } from "./App";
import type { Color3 } from "@babylonjs/core/Maths/math.color";
import { Color3 as Color } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { QualityLevel } from "./config";
import type { LabEnvironment } from "../environments/Environment";
import { LakeSurface } from "../render/LakeSurface";
import type { Lighting } from "../render/Lighting";
import type { RenderPipeline } from "../render/RenderPipeline";
import { Sky } from "../render/Sky";

const HEADLIGHT: Color3 = new Color(1, 0.94, 0.82);
/** Headlights come on and go off around these hours. */
const DUSK = 18.4;
const DAWN = 6.8;

/** VISUAL: sky, lake, clutter and headlights, present only while the environment is open to the air. */
export class Outside {
  readonly sky: Sky;
  private lake: LakeSurface | null = null;
  private env: LabEnvironment | null = null;
  private quality: QualityLevel = "medium";

  constructor(
    private readonly app: App,
    private readonly lighting: Lighting,
    private readonly pipeline: RenderPipeline,
  ) {
    this.sky = new Sky(app.scene, lighting);
    this.sky.onLightChanged = () => {
      if (this.env) this.pipeline.bakeReflections(this.env, this.sky.domeMeshes);
    };
  }

  applyEnvironment(env: LabEnvironment): void {
    this.env = env;
    const outdoor = env.outdoor;
    this.lake?.dispose();
    this.lake = null;
    this.sky.applyEnvironment(env);
    if (outdoor?.lake) this.lake = new LakeSurface(this.app.scene, outdoor.lake, outdoor.heightAt);
    const cam = this.app.camera;
    // Rooms need the near plane close; across a valley that would cost depth precision.
    cam.minZ = outdoor ? 0.12 : 0.05;
    cam.maxZ = outdoor ? 1200 : 150;
    this.setQuality(this.quality);
    this.pipeline.bakeReflections(env, this.sky.domeMeshes);
  }

  setQuality(q: QualityLevel): void {
    this.quality = q;
    this.sky.setQuality(q);
    for (const m of this.env?.outdoor?.decoration ?? []) m.setEnabled(q !== "low");
  }

  get dark(): boolean {
    return this.sky.active && (this.sky.time > DUSK || this.sky.time < DAWN);
  }

  update(dt: number): void {
    if (!this.env?.outdoor) return;
    this.sky.update(dt, this.app.camera.position);
    this.lake?.update(dt);
    this.updateHeadlights();
  }

  /** Is the camera under the lake? */
  get submerged(): boolean {
    const lake = this.env?.outdoor?.lake;
    const p = this.app.camera.position;
    return !!lake && p.y < lake.center.y && Math.abs(p.x - lake.center.x) < lake.halfX && Math.abs(p.z - lake.center.z) < lake.halfZ;
  }

  /** The two accent lamps have no work outdoors, so after dark they ride on the driven vehicle. */
  private updateHeadlights(): void {
    const v = this.dark ? this.app.driving.vehicle : null;
    this.lighting.spotLights.forEach((lamp, i) => {
      lamp.setEnabled(v !== null);
      if (!v) return;
      const node = v.node;
      node.computeWorldMatrix(true);
      Vector3.TransformCoordinatesToRef(new Vector3(i ? 0.6 : -0.6, 0.4, 1.9), node.getWorldMatrix(), lamp.position);
      Vector3.TransformNormalToRef(new Vector3(i ? 0.05 : -0.05, -0.1, 1), node.getWorldMatrix(), lamp.direction);
      lamp.diffuse = HEADLIGHT;
      lamp.intensity = 900;
      lamp.range = 70;
    });
  }
}
