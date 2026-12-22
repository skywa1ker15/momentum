import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Scene } from "@babylonjs/core/scene";
import { seeded, valueNoise } from "../environments/grounds/noise";

const hasDom = typeof document !== "undefined";
const WRAP = 1; // Texture.WRAP_ADDRESSMODE (DynamicTexture defaults to clamp)

/** Materials for open ground, made when the environment is built and released with it. Textures are drawn, not shipped. */
export class OutdoorMaterials {
  readonly terrain: PBRMaterial;
  readonly road: PBRMaterial;
  readonly apron: PBRMaterial;
  /** Foliage, trunks, rocks and grass: colour comes from the vertices. */
  readonly plant: PBRMaterial;
  readonly rock: PBRMaterial;
  readonly barrier: PBRMaterial;
  readonly timber: PBRMaterial;
  private readonly textures: DynamicTexture[] = [];

  constructor(private readonly scene: Scene) {
    this.terrain = this.pbr("mat-terrain", new Color3(1, 1, 1), 0.95);
    this.road = this.pbr("mat-road", new Color3(1, 1, 1), 0.86);
    this.road.zOffset = -2; // sits just above the ground: win the depth test from far away too
    this.apron = this.pbr("mat-apron", new Color3(1, 1, 1), 0.82);
    this.apron.zOffset = -1;
    this.plant = this.pbr("mat-plant", new Color3(1, 1, 1), 0.92);
    this.plant.backFaceCulling = false;
    this.rock = this.pbr("mat-rock", new Color3(1, 1, 1), 0.88);
    this.barrier = this.pbr("mat-barrier", new Color3(0.62, 0.62, 0.6), 0.8);
    this.timber = this.pbr("mat-timber", new Color3(0.4, 0.27, 0.16), 0.8);
    // Without a document (tests) the plain colours do; nothing is drawn there anyway.
    this.road.albedoColor = hasDom ? new Color3(1, 1, 1) : new Color3(0.1, 0.1, 0.11);
    if (!hasDom) return;
    const grain = this.grain("tex-ground", 512, 0.62, 1);
    this.terrain.albedoTexture = grain;
    this.terrain.bumpTexture = this.relief("tex-ground-relief", 512, 2.4);
    this.rock.bumpTexture = this.terrain.bumpTexture;
    this.road.albedoTexture = this.asphalt();
    this.apron.albedoTexture = this.slabs();
  }

  dispose(): void {
    for (const m of [this.terrain, this.road, this.apron, this.plant, this.rock, this.barrier, this.timber]) m.dispose();
    for (const t of this.textures) t.dispose();
    this.textures.length = 0;
  }

  private pbr(name: string, albedo: Color3, roughness: number): PBRMaterial {
    const m = new PBRMaterial(name, this.scene);
    m.albedoColor = albedo;
    m.metallic = 0;
    m.roughness = roughness;
    // Rough ground should not mirror the sky at grazing angles.
    m.specularIntensity = 0.35;
    return m;
  }

  private canvas(name: string, w: number, h: number): { tex: DynamicTexture; ctx: CanvasRenderingContext2D } {
    const tex = new DynamicTexture(name, { width: w, height: h }, this.scene, true);
    tex.wrapU = WRAP;
    tex.wrapV = WRAP;
    tex.anisotropicFilteringLevel = 8;
    this.textures.push(tex);
    return { tex, ctx: tex.getContext() as unknown as CanvasRenderingContext2D };
  }

  /** Tileable multi-scale noise, 0..1. Blending each sample with its wrapped copies hides the seam. */
  private static tileNoise(x: number, y: number, cells: number, seed: number): number {
    const u = x * cells;
    const v = y * cells;
    const n = (a: number, b: number) => valueNoise(a, b, seed);
    const mixed = (n(u, v) * (1 - x) + n(u - cells, v) * x) * (1 - y) + (n(u, v - cells) * (1 - x) + n(u - cells, v - cells) * x) * y;
    return mixed * 0.5 + 0.5;
  }

  /** Grey mottling that multiplies the vertex colours. */
  private grain(name: string, size: number, lo: number, hi: number): DynamicTexture {
    const { tex, ctx } = this.canvas(name, size, size);
    const img = ctx.createImageData(size, size);
    const rnd = seeded(11);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        const n = OutdoorMaterials.tileNoise(u, v, 6, 1) * 0.35 + OutdoorMaterials.tileNoise(u, v, 28, 2) * 0.35 + rnd() * 0.3;
        const c = Math.round(255 * (lo + (hi - lo) * n));
        const at = (y * size + x) * 4;
        img.data[at] = c;
        img.data[at + 1] = c;
        img.data[at + 2] = c;
        img.data[at + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();
    return tex;
  }

  /** Normal map from noise heights. */
  private relief(name: string, size: number, strength: number): DynamicTexture {
    const h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) h[y * size + x] = OutdoorMaterials.tileNoise(x / size, y / size, 24, 5) * 0.6 + OutdoorMaterials.tileNoise(x / size, y / size, 90, 6) * 0.4;
    }
    const { tex, ctx } = this.canvas(name, size, size);
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (h[y * size + ((x + 1) % size)] - h[y * size + ((x + size - 1) % size)]) * strength;
        const dy = (h[((y + 1) % size) * size + x] - h[((y + size - 1) % size) * size + x]) * strength;
        const l = Math.hypot(dx, dy, 1);
        const at = (y * size + x) * 4;
        img.data[at] = Math.round((-dx / l) * 127 + 128);
        img.data[at + 1] = Math.round((dy / l) * 127 + 128);
        img.data[at + 2] = Math.round((1 / l) * 127 + 128);
        img.data[at + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    tex.update();
    return tex;
  }

  /** Across: the road's width. Along: 12 m of asphalt with one dash of the centre line. */
  private asphalt(): DynamicTexture {
    const w = 512;
    const h = 512;
    const { tex, ctx } = this.canvas("tex-road", w, h);
    ctx.fillStyle = "#4a4b4e";
    ctx.fillRect(0, 0, w, h);
    const rnd = seeded(3);
    for (let i = 0; i < 26000; i++) {
      const g = Math.round(52 + rnd() * 62);
      ctx.fillStyle = `rgba(${g},${g},${g + 3},0.5)`;
      ctx.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
    // Wheel tracks, polished darker by traffic.
    for (const c of [0.24, 0.4, 0.6, 0.76]) {
      const g = ctx.createLinearGradient((c - 0.07) * w, 0, (c + 0.07) * w, 0);
      g.addColorStop(0, "rgba(20,20,22,0)");
      g.addColorStop(0.5, "rgba(20,20,22,0.28)");
      g.addColorStop(1, "rgba(20,20,22,0)");
      ctx.fillStyle = g;
      ctx.fillRect((c - 0.07) * w, 0, 0.14 * w, h);
    }
    ctx.fillStyle = "rgba(228,228,220,0.9)";
    ctx.fillRect(0.035 * w, 0, 0.014 * w, h);
    ctx.fillRect(0.951 * w, 0, 0.014 * w, h);
    ctx.fillStyle = "rgba(236,196,84,0.9)";
    ctx.fillRect(0.492 * w, 0, 0.016 * w, h * 0.45);
    tex.update();
    return tex;
  }

  /** Concrete slabs, 5 m to a side. */
  private slabs(): DynamicTexture {
    const s = 512;
    const { tex, ctx } = this.canvas("tex-apron", s, s);
    ctx.fillStyle = "#8d8c87";
    ctx.fillRect(0, 0, s, s);
    const rnd = seeded(5);
    for (let i = 0; i < 16000; i++) {
      const g = Math.round(110 + rnd() * 70);
      ctx.fillStyle = `rgba(${g},${g},${g - 6},0.35)`;
      ctx.fillRect(rnd() * s, rnd() * s, 2, 2);
    }
    for (let i = 0; i < 9; i++) {
      const [x, y, r] = [rnd() * s, rnd() * s, 20 + rnd() * 60];
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, "rgba(50,48,44,0.16)");
      g.addColorStop(1, "rgba(50,48,44,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s, s);
    }
    ctx.strokeStyle = "rgba(48,48,46,0.85)";
    ctx.lineWidth = 5;
    ctx.strokeRect(0, 0, s, s);
    tex.update();
    return tex;
  }
}
