import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Scene } from "@babylonjs/core/scene";
import { asphalt, castConcrete, facade, grain, meshPanel, paving, plywood, relief, type Picture } from "./textures";

/** Materials of the Demolition District, made when it is built and released with it. Colour comes from the vertices; textures only shade it. */
export class DistrictMaterials {
  readonly ground: PBRMaterial;
  readonly road: PBRMaterial;
  /** Road markings and the outlines of the drop zones. */
  readonly paint: PBRMaterial;
  readonly paving: PBRMaterial;
  readonly concrete: PBRMaterial;
  /** Painted metal, slate, rubble: everything small. */
  readonly matte: PBRMaterial;
  readonly plywood: PBRMaterial;
  readonly mesh: PBRMaterial;
  readonly brickFacade: PBRMaterial;
  readonly panelFacade: PBRMaterial;
  readonly plant: PBRMaterial;
  readonly puddle: PBRMaterial;
  private readonly textures: RawTexture[] = [];
  private readonly made: PBRMaterial[] = [];

  constructor(private readonly scene: Scene) {
    const mottled = this.texture("tex-district-grain", grain(256, 0.6, 21));
    const rough = this.texture("tex-district-relief", relief(256, 1.3, 31));
    this.ground = this.pbr("mat-district-ground", 0.96);
    this.ground.albedoTexture = mottled;
    this.ground.bumpTexture = rough;
    this.road = this.pbr("mat-district-road", 0.88);
    this.road.albedoTexture = this.texture("tex-district-asphalt", asphalt(256));
    // Laid just above the ground, and the paint on top of both: each has to win the depth test from far away too.
    this.layer(this.road, 1);
    this.paint = this.pbr("mat-district-paint", 0.75);
    this.paint.albedoTexture = mottled;
    this.layer(this.paint, 2);
    this.paving = this.pbr("mat-district-paving", 0.9);
    this.paving.albedoTexture = this.texture("tex-district-paving", paving(256));
    this.concrete = this.pbr("mat-district-concrete", 0.9);
    this.concrete.albedoTexture = this.texture("tex-district-concrete", castConcrete(256));
    this.matte = this.pbr("mat-district-matte", 0.72);
    this.matte.albedoTexture = this.texture("tex-district-worn", grain(128, 0.8, 41));
    this.plywood = this.pbr("mat-district-plywood", 0.8);
    this.plywood.albedoTexture = this.texture("tex-district-plywood", plywood(256));
    this.mesh = this.pbr("mat-district-mesh", 0.5);
    const wires = this.texture("tex-district-mesh", meshPanel(256, 128));
    wires.hasAlpha = true;
    this.mesh.albedoTexture = wires;
    this.mesh.useAlphaFromAlbedoTexture = true;
    this.mesh.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    this.mesh.backFaceCulling = false;
    this.brickFacade = this.walls("brick");
    this.panelFacade = this.walls("panel");
    this.plant = this.pbr("mat-district-plant", 0.92);
    this.plant.backFaceCulling = false;
    this.puddle = this.pbr("mat-district-puddle", 0.04);
    this.puddle.specularIntensity = 1;
    this.layer(this.puddle, 1);
  }

  dispose(): void {
    for (const m of this.made) m.dispose();
    for (const t of this.textures) t.dispose();
    this.made.length = 0;
    this.textures.length = 0;
  }

  /** Pulls a flat layer towards the eye: by its slope, and by a few steps of depth where it is seen square on from afar. */
  private layer(m: PBRMaterial, order: number): void {
    m.zOffset = -order;
    m.zOffsetUnits = -8 * order;
  }

  private walls(style: "brick" | "panel"): PBRMaterial {
    const m = this.pbr(`mat-district-${style}`, 1);
    const look = facade(style, 128);
    m.albedoTexture = this.texture(`tex-district-${style}`, look.color);
    m.metallicTexture = this.texture(`tex-district-${style}-surface`, look.surface);
    m.useRoughnessFromMetallicTextureAlpha = false;
    m.useRoughnessFromMetallicTextureGreen = true;
    m.useMetallnessFromMetallicTextureBlue = true;
    m.metallic = 1;
    m.emissiveTexture = this.texture(`tex-district-${style}-glow`, look.glow);
    // Bright enough to see at night, lost in daylight.
    m.emissiveColor = new Color3(0.07, 0.07, 0.07);
    m.specularIntensity = 1;
    return m;
  }

  private pbr(name: string, roughness: number): PBRMaterial {
    const m = new PBRMaterial(name, this.scene);
    m.albedoColor = Color3.White();
    m.metallic = 0;
    m.roughness = roughness;
    // Rough ground should not mirror the sky at grazing angles.
    m.specularIntensity = 0.35;
    this.made.push(m);
    return m;
  }

  private texture(name: string, p: Picture): RawTexture {
    const t = RawTexture.CreateRGBATexture(p.data, p.width, p.height, this.scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
    t.name = name;
    t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE;
    t.anisotropicFilteringLevel = 8;
    this.textures.push(t);
    return t;
  }
}
