import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { OutdoorSpec } from "../environments/Outdoor";
import { mix, type Rgb, seededRandom, smoothstep } from "./skyModel";

type Lake = NonNullable<OutdoorSpec["lake"]>;

/** Spacing of the surface's vertices, m. Colour and opacity follow the depth at each of them. */
const CELL = 2;
/** Ground this far above the water has no water over it, m; a cell of margin hides the cut. */
const DRY = 0.6;

const SHALLOW: Rgb = [0.1, 0.2, 0.17];
const DEEP: Rgb = [0.012, 0.05, 0.065];

const WAVES = { size: 512, count: 60, seed: 41 };
/** Two copies of the ripples: metres per repeat and drift, m/s. Their crossing hides the repeat. */
const RIPPLES = [
  { tile: 23, drift: [0.42, 0.18] },
  { tile: 13.7, drift: [-0.2, 0.33] },
] as const;

/**
 * The surface of the lake. Decoration: buoyancy and drag come from WaterVolumes, which knows
 * nothing of ripples. The sheet is flat and only its lighting moves.
 *
 * The bank is where the terrain rises through the sheet. Opacity falls to nothing with the
 * depth, so the water's edge is soft and the rectangle the lake is given as never shows.
 */
export class LakeSurface {
  readonly mesh: Mesh;
  private readonly material: PBRMaterial;
  private readonly ripples: RawTexture[];

  constructor(scene: Scene, lake: Lake, heightAt: OutdoorSpec["heightAt"]) {
    this.mesh = waterSheet(scene, lake, heightAt);
    this.mesh.isPickable = false;

    const pixels = ripplePixels();
    this.ripples = RIPPLES.map((r, i) => {
      const t = RawTexture.CreateRGBATexture(pixels, WAVES.size, WAVES.size, scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
      t.name = `tex-lake-ripples-${i}`;
      t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE;
      // Low on purpose: averaged ripples cancel out, so the water calms with distance.
      t.anisotropicFilteringLevel = 2;
      t.uScale = t.vScale = 1 / r.tile;
      return t;
    });

    const m = new PBRMaterial("mat-lake", scene);
    m.albedoColor = Color3.White(); // the vertex colours carry the tint
    m.metallic = 0;
    m.roughness = 0.1;
    m.indexOfRefraction = 1.33;
    m.bumpTexture = this.ripples[0];
    m.bumpTexture.level = 0.22;
    m.detailMap.texture = this.ripples[1];
    m.detailMap.isEnabled = true;
    m.detailMap.diffuseBlendLevel = 0;
    m.detailMap.roughnessBlendLevel = 0;
    m.detailMap.bumpLevel = 0.2;
    // Far ripples are smaller than a pixel; widening the highlight there stops them sparkling.
    m.enableSpecularAntiAliasing = true;
    m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    m.backFaceCulling = false; // seen from below by a swimmer
    this.material = m;
    this.mesh.material = m;
  }

  /** `dt` is real or simulated seconds; pass 0 to hold the water still while paused. */
  update(dt: number): void {
    RIPPLES.forEach((r, i) => {
      const t = this.ripples[i];
      t.uOffset = (t.uOffset + (r.drift[0] / r.tile) * dt) % 1;
      t.vOffset = (t.vOffset + (r.drift[1] / r.tile) * dt) % 1;
    });
  }

  dispose(): void {
    this.mesh.dispose();
    this.material.dispose();
    for (const t of this.ripples) t.dispose();
  }
}

/** A flat grid over the lake's rectangle, without the cells that lie wholly under dry ground. */
function waterSheet(scene: Scene, lake: Lake, heightAt: OutdoorSpec["heightAt"]): Mesh {
  const nx = Math.max(1, Math.round((lake.halfX * 2) / CELL));
  const nz = Math.max(1, Math.round((lake.halfZ * 2) / CELL));
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const depths: number[] = [];
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      const x = (i / nx - 0.5) * 2 * lake.halfX;
      const z = (j / nz - 0.5) * 2 * lake.halfZ;
      const depth = lake.center.y - heightAt(lake.center.x + x, lake.center.z + z);
      const c = mix(SHALLOW, DEEP, smoothstep(0, 2.6, depth));
      positions.push(x, 0, z);
      normals.push(0, 1, 0);
      uvs.push(x, z);
      colors.push(...c, smoothstep(-0.05, 0.35, depth) * (0.62 + 0.35 * smoothstep(0.2, 2.2, depth)));
      depths.push(depth);
    }
  }
  const indices: number[] = [];
  const row = nx + 1;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const v = j * row + i;
      if (Math.max(depths[v], depths[v + 1], depths[v + row], depths[v + row + 1]) < -DRY) continue;
      indices.push(v, v + 1, v + row, v + 1, v + row + 1, v + row);
    }
  }
  const data = new VertexData();
  data.positions = positions;
  data.normals = normals;
  data.uvs = uvs;
  data.colors = colors;
  data.indices = indices;
  const mesh = new Mesh("lake-surface", scene);
  data.applyToMesh(mesh);
  mesh.hasVertexAlpha = true;
  mesh.position.copyFrom(lake.center);
  mesh.freezeWorldMatrix();
  return mesh;
}

/**
 * Normal map of overlapping wave trains. Every wave fits a whole number of times into the
 * tile, so it repeats without a seam. X is stored in red and alpha, Y in green: one set of
 * pixels then serves both as a normal map and as a detail map, which reads alpha and green.
 */
function ripplePixels(): Uint8Array {
  const { size, count, seed } = WAVES;
  const random = seededRandom(seed);
  const slopeX = new Float32Array(size * size);
  const slopeY = new Float32Array(size * size);
  for (let w = 0; w < count; w++) {
    // Mostly along one heading, as wind-driven ripples run, with a wide spread.
    const heading = (random() + random() - 1) * 2.8;
    const frequency = 3 + 34 * random() ** 1.5;
    const kx = Math.round(Math.cos(heading) * frequency);
    const ky = Math.round(Math.sin(heading) * frequency);
    if (kx === 0 && ky === 0) continue;
    const phase = random() * Math.PI * 2;
    const steepness = 0.13 / Math.hypot(kx, ky) ** 0.35;
    const length = Math.hypot(kx, ky);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const slope = steepness * Math.cos(((kx * x + ky * y) / size) * Math.PI * 2 + phase);
        slopeX[y * size + x] += (slope * kx) / length;
        slopeY[y * size + x] += (slope * ky) / length;
      }
    }
  }
  const pixels = new Uint8Array(size * size * 4);
  for (let i = 0; i < slopeX.length; i++) {
    const scale = 127.5 / Math.hypot(slopeX[i], slopeY[i], 1);
    const nx = 127.5 - slopeX[i] * scale;
    pixels[i * 4] = nx;
    pixels[i * 4 + 1] = 127.5 - slopeY[i] * scale;
    pixels[i * 4 + 2] = 127.5 + scale;
    pixels[i * 4 + 3] = nx;
  }
  return pixels;
}
