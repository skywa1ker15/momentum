import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { SpotLight } from "@babylonjs/core/Lights/spotLight";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import type { LabEnvironment } from "../environments/Environment";

/** Light in the open: the sun (or moon) and the fill the sky adds. Colours are linear. */
export interface SunLight {
  /** The way the light travels, so it points down when the sun is up. Unit length. */
  direction: Vector3;
  color: Color3;
  intensity: number;
  /** Fill from above and from below, and how bright it is. */
  sky: Color3;
  ground: Color3;
  ambient: number;
}

const ROOM = {
  keyDirection: new Vector3(-0.35, -1, 0.25).normalize(),
  keyIntensity: 3.2,
  keyColor: new Color3(0.93, 0.96, 1.0),
  fillIntensity: 0.95,
  fillColor: new Color3(0.72, 0.82, 1.0),
  fillGround: new Color3(0.16, 0.18, 0.24),
  spotIntensity: 150,
  spotRange: 24,
  shadowFrame: { halfWidth: 30, halfHeight: 34, depth: 44 },
};

/** Ground covered by one plain shadow map, for devices that cannot do cascades. */
const SINGLE_SUN_MAP = { halfWidth: 60, halfHeight: 60, depth: 160 };

/** How the sun's shadow maps are laid out, by the preset's shadow map size. */
function cascadePlan(shadowMapSize: number): { count: number; size: number; reach: number } {
  if (shadowMapSize >= 4096) return { count: 4, size: 2048, reach: 170 };
  if (shadowMapSize >= 2048) return { count: 3, size: 1024, reach: 130 };
  return { count: 2, size: 1024, reach: 70 };
}

/**
 * Key/fill lighting with one shadow-casting key light. Re-rigged when the environment changes:
 * rooms have a fixed key light and two accent spots; in the open the key light is the sun,
 * which Sky moves through setSun().
 */
export class Lighting {
  readonly key: DirectionalLight;
  private readonly fill: HemisphericLight;
  private readonly spots: SpotLight[] = [];
  private shadows: ShadowGenerator;
  private shadowMapSize: number;
  private shadowRefresh = 1;
  private outdoor = false;
  private readonly center = new Vector3();

  constructor(
    private readonly scene: Scene,
    env: LabEnvironment,
    shadowMapSize: number,
  ) {
    this.fill = new HemisphericLight("light-fill", new Vector3(0, 1, 0), scene);
    this.fill.specular = Color3.Black();

    this.key = new DirectionalLight("light-key", ROOM.keyDirection.clone(), scene);
    this.key.autoUpdateExtends = false;
    this.key.shadowMinZ = 1;

    for (let i = 0; i < 2; i++) {
      const spot = new SpotLight(`light-spot-${i}`, Vector3.Zero(), Vector3.Down(), 1.15, 6, scene);
      this.spots.push(spot);
    }

    this.shadowMapSize = shadowMapSize;
    this.shadows = this.createShadows([]);
    this.applyEnvironment(env);
  }

  /** The accent spot lights, for effects that modulate them. */
  get spotLights(): readonly SpotLight[] {
    return this.spots;
  }

  /** Positions the lights for an environment and resets shadow casters to its static casters. */
  applyEnvironment(env: LabEnvironment): void {
    this.outdoor = env.outdoor !== null;
    for (const s of this.spots) s.setEnabled(!this.outdoor);
    this.center.copyFrom(env.center);
    this.key.position = env.center.add(new Vector3(8, 16, -6));
    this.frameKey(this.outdoor ? SINGLE_SUN_MAP : ROOM.shadowFrame);
    this.key.direction = ROOM.keyDirection.clone();
    this.key.intensity = ROOM.keyIntensity;
    this.key.diffuse = ROOM.keyColor.clone();
    this.fill.intensity = ROOM.fillIntensity;
    this.fill.diffuse = ROOM.fillColor.clone();
    this.fill.groundColor = ROOM.fillGround.clone();
    env.lightRig.spots.forEach((s, i) => {
      this.spots[i].position.copyFrom(s.position);
      this.spots[i].direction.copyFrom(s.direction);
      this.spots[i].diffuse = env.lightRig.spotColor;
      // Outdoors they are borrowed as headlights, so all of it has to be put back.
      this.spots[i].intensity = ROOM.spotIntensity;
      this.spots[i].range = ROOM.spotRange;
    });
    this.shadows.dispose();
    this.shadows = this.createShadows(env.shadowCasters);
  }

  /** Moves and colours the light in the open. Ignored indoors, where the rig is fixed. */
  setSun(sun: SunLight): void {
    if (!this.outdoor) return;
    this.key.direction = sun.direction.clone();
    this.key.diffuse = sun.color.clone();
    this.key.intensity = sun.intensity;
    this.key.position = this.center.subtract(sun.direction.scale(SINGLE_SUN_MAP.depth / 2));
    this.fill.diffuse = sun.sky.clone();
    this.fill.groundColor = sun.ground.clone();
    this.fill.intensity = sun.ambient;
  }

  private frameKey(frame: { halfWidth: number; halfHeight: number; depth: number }): void {
    this.key.orthoLeft = -frame.halfWidth;
    this.key.orthoRight = frame.halfWidth;
    this.key.orthoTop = frame.halfHeight;
    this.key.orthoBottom = -frame.halfHeight;
    this.key.shadowMaxZ = frame.depth;
  }

  addCaster(mesh: AbstractMesh): void {
    this.shadows.addShadowCaster(mesh, false);
  }

  removeCaster(mesh: AbstractMesh): void {
    this.shadows.removeShadowCaster(mesh, false);
  }

  setShadowMapSize(size: number): void {
    if (this.shadowMapSize === size) return;
    this.shadowMapSize = size;
    const casters = this.shadows.getShadowMap()?.renderList?.slice() ?? [];
    this.shadows.dispose();
    this.shadows = this.createShadows(casters);
  }

  /**
   * How often the shadow map is redrawn. 1 is every frame; 2 halves the cost of shadows at
   * the price of shadows lagging a frame behind fast movement, which is the right trade on
   * the low preset where frames are scarce.
   *
   * It applies to rooms only. Sun shadows are fitted to the camera's view, so an old map
   * leaves gaps at the screen edge on a quick turn, and at driving speed a frame's lag is
   * a third of a metre between a car and its shadow. The low preset saves by drawing fewer
   * and shorter cascades instead.
   */
  setShadowRefreshRate(everyNFrames: number): void {
    this.shadowRefresh = Math.max(1, Math.round(everyNFrames));
    this.applyRefreshRate(this.shadows);
  }

  private applyRefreshRate(shadows: ShadowGenerator): void {
    const map = shadows.getShadowMap();
    // Babylon counts from 1 (every frame); 0 would draw the map once and never again.
    if (map) map.refreshRate = this.outdoor ? 1 : this.shadowRefresh;
  }

  private createShadows(casters: AbstractMesh[]): ShadowGenerator {
    const gen = this.outdoor ? this.createSunShadows() : this.createRoomShadows();
    for (const m of casters) gen.addShadowCaster(m, false);
    // The generator is rebuilt when the environment or the map size changes, so the
    // refresh rate has to be put back each time rather than set once at start-up.
    this.applyRefreshRate(gen);
    return gen;
  }

  private createRoomShadows(): ShadowGenerator {
    const gen = new ShadowGenerator(this.shadowMapSize, this.key);
    gen.usePercentageCloserFiltering = true;
    gen.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
    gen.bias = 0.0015;
    gen.normalBias = 0.02;
    gen.darkness = 0.15;
    return gen;
  }

  /**
   * Shadows over open ground: several maps, each covering a longer stretch of the view, so
   * they are sharp at the player's feet and still reach far ahead of a moving car.
   */
  private createSunShadows(): ShadowGenerator {
    // Without texture arrays there is only a single map; it covers the ground around the centre.
    if (!CascadedShadowGenerator.IsSupported) return this.createRoomShadows();
    const plan = cascadePlan(this.shadowMapSize);
    const gen = new CascadedShadowGenerator(plan.size, this.key);
    gen.numCascades = plan.count;
    // Fits each cascade to a sphere and snaps it to whole texels: edges hold still as the camera turns.
    gen.stabilizeCascades = true;
    gen.lambda = 0.8;
    gen.cascadeBlendPercentage = 0.08;
    gen.usePercentageCloserFiltering = true;
    gen.filteringQuality = plan.count > 2 ? ShadowGenerator.QUALITY_MEDIUM : ShadowGenerator.QUALITY_LOW;
    gen.bias = 0.004;
    gen.normalBias = 0.02;
    // The cascades are stored as shares of the camera's view distance, and the engine does not
    // notice when that changes, nor accept a reach beyond it. Fit them before every drawing.
    const fitToView = () => {
      gen.shadowMaxZ = Math.min(plan.reach, this.scene.activeCamera?.maxZ || plan.reach);
      gen.splitFrustum();
    };
    fitToView();
    gen.getShadowMap()?.onBeforeBindObservable.add(fitToView, undefined, true);
    return gen;
  }
}
