import "@babylonjs/core/Materials/Textures/baseTexture.polynomial";
import { Constants } from "@babylonjs/core/Engines/constants";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { SphericalHarmonics, SphericalPolynomial } from "@babylonjs/core/Maths/sphericalPolynomial";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { QualityLevel } from "../core/config";
import type { LabEnvironment } from "../environments/Environment";
import type { Lighting } from "./Lighting";
import { type CloudPattern, clamp01, cloudPixels, hazeColor, mix, type Rgb, seededRandom, type SkyState, skyAt, skyColor, smoothstep, type Vec3, wrapHours } from "./skyModel";

const RAD = Math.PI / 180;

/** The dome reaches this share of the camera's view distance, so it is never clipped. */
const DOME_SHARE = 0.93;
/** Heights of the dome's vertex rings, degrees: dense near the horizon, where the colour changes fastest. */
const DOME_RINGS = [-90, -35, -21, -13, -5, 0, 1.5, 3, 5, 7.5, 10, 13, 17, 21, 26, 32, 39, 47, 56, 66, 78, 90];
const DOME_SEGMENTS = 72;
/** A cloud layer starts this high above the horizon, where its texture would be stretched to a smear. */
const CLOUD_RINGS = [2, 4, 6.5, 9.5, 13, 18, 24, 32, 42, 54, 70, 90];

/** Thickness of the distance haze (exponential-squared fog), per metre: hills soften from about 150 m. */
const HAZE_DENSITY = 0.0018;
/** Reflections are re-baked at most this often while the light changes, ms. */
const RELIGHT_INTERVAL = 1500;
/** Smallest change of the hour worth repainting the sky for (the sun moves 0.03 degrees). */
const HOUR_STEP = 0.002;

const SUN_RADIUS = 0.75 * RAD;
const SUN_HALO = 20 * RAD;
const MOON_RADIUS = 1.15 * RAD;
const STAR_COUNT = 2200;

interface CloudLayer {
  pattern: CloudPattern;
  /** Texture repeats per unit of distance along the layer, and drift in repeats per second. */
  repeat: number;
  driftU: number;
  driftV: number;
  /** Heading of the pattern, radians. */
  turn: number;
}

const CUMULUS: CloudLayer = {
  pattern: { size: 1024, cellsX: 5, cellsY: 5, octaves: 6, threshold: -0.02, softness: 0.52, opacity: 1, shading: 0.2, seed: 11 },
  repeat: 0.3,
  driftU: 0.0011,
  driftV: 0.0004,
  turn: 0,
};
const CIRRUS: CloudLayer = {
  pattern: { size: 512, cellsX: 2, cellsY: 7, octaves: 5, threshold: -0.1, softness: 0.75, opacity: 0.5, shading: 0, seed: 29 },
  repeat: 0.17,
  driftU: 0.0004,
  driftV: 0.00025,
  turn: 0.6,
};

/** Fibonacci-spread directions, for summing the light that arrives from the whole sky. */
const AMBIENT_SAMPLES: readonly Vec3[] = Array.from({ length: 160 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 160;
  const r = Math.sqrt(1 - y * y);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(a) * r, y, Math.sin(a) * r];
});
/** Light the ground sends back up, as a share of what falls on it: grass and dirt. */
const GROUND_ALBEDO: Rgb = [0.17, 0.17, 0.11];

/**
 * How far the ambient light is pulled from the sky's own blue towards grey. The eye adapts to
 * blue skylight and a camera is balanced for it; without that, every shaded side looks blue.
 */
const AMBIENT_NEUTRAL = 0.72;

const toLinear = (c: number) => c ** 2.2;
const toDisplay = (c: number) => c ** (1 / 2.2);
/** The same brightness with most of its colour taken out. */
function neutralised(c: Rgb): Rgb {
  const grey = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return mix(c, [grey, grey, grey], AMBIENT_NEUTRAL);
}
const color3 = (c: Rgb) => new Color3(c[0], c[1], c[2]);

/** What the rooms look like, put back when leaving the open air. */
interface IndoorLook {
  clearColor: Color4;
  fogMode: number;
  fogDensity: number;
  exposure: number;
  dithering: boolean;
}

interface CloudMesh {
  mesh: Mesh;
  texture: Texture;
  layer: CloudLayer;
  directions: Vec3[];
}

interface SkyParts {
  dome: Mesh;
  domeDirections: Vec3[];
  stars: Mesh;
  moon: Mesh;
  sun: Mesh;
  halo: Mesh;
  clouds: CloudMesh[];
  textures: RawTexture[];
}

/**
 * Sky, sun, moon, stars, clouds and haze for open-air environments, for any hour of the day.
 *
 * It also decides the light: the sun's direction and colour go to Lighting, and the light of
 * the sky itself becomes the ambient part of the environment texture. Everything is plain
 * unlit meshes coloured on the CPU, so it draws the same on WebGL 2 and WebGPU.
 *
 * Decoration only: nothing here is read by the simulation. In a room it does not exist.
 */
export class Sky {
  /** Called when the light has changed enough to bake reflections again; at most every 1.5 s. */
  onLightChanged: (() => void) | null = null;
  private parts: SkyParts | null = null;
  private indoor: IndoorLook | null = null;
  private state: SkyState = skyAt(12);
  private quality: QualityLevel = "medium";
  private irradiance = new SphericalPolynomial();
  private relightPending = false;
  private lastRelight = 0;
  private readonly eye = new Vector3();

  constructor(
    private readonly scene: Scene,
    private readonly lighting: Lighting,
  ) {}

  get active(): boolean {
    return this.parts !== null;
  }

  /** Hour of the day, 0..24. */
  get time(): number {
    return this.state.hours;
  }

  /** Everything the sky draws, for the reflection probe. Empty in a room. */
  get domeMeshes(): AbstractMesh[] {
    const p = this.parts;
    return p ? [p.dome, p.stars, p.moon, p.halo, p.sun, ...p.clouds.map((c) => c.mesh)] : [];
  }

  /** Builds the sky for an open-air environment, or takes it down and puts the indoor look back. */
  applyEnvironment(env: LabEnvironment): void {
    if (env.outdoor) {
      if (!this.parts) {
        this.rememberIndoorLook();
        this.parts = this.build();
        this.setQuality(this.quality);
      }
      this.eye.copyFrom(env.center);
      this.state = skyAt(env.outdoor.defaultTime);
      this.repaint();
      // The caller bakes reflections as part of switching, so none are owed.
      this.relightPending = false;
      this.follow();
    } else if (this.parts) {
      this.demolish(this.parts);
      this.parts = null;
      this.restoreIndoorLook(env);
    }
  }

  setTime(hours: number): void {
    const h = wrapHours(hours);
    if (Math.abs(h - this.state.hours) < HOUR_STEP) return;
    this.state = skyAt(h);
    if (!this.parts) return;
    this.repaint();
    this.relightPending = true;
  }

  setQuality(q: QualityLevel): void {
    this.quality = q;
    // Each cloud layer fills most of the screen once; one is enough where frames are scarce.
    this.parts?.clouds.forEach((c, i) => {
      c.mesh.setEnabled(i === 0 || q !== "low");
    });
  }

  /** Every frame, with the camera where it will be drawn from. `dt` is real seconds. */
  update(dt: number, eye: Vector3): void {
    if (!this.parts) return;
    this.eye.copyFrom(eye);
    this.follow();
    for (const { texture, layer } of this.parts.clouds) {
      texture.uOffset = (texture.uOffset + layer.driftU * dt) % 1;
      texture.vOffset = (texture.vOffset + layer.driftV * dt) % 1;
    }
    this.tintHaze();
    // The probe only captures reflections. Its ambient part is set from the sky model, which is
    // exact at once, where reading six faces back from the GPU would stall and arrive late.
    const environment = this.scene.environmentTexture;
    if (environment && environment.sphericalPolynomial !== this.irradiance) environment.sphericalPolynomial = this.irradiance;

    const now = performance.now();
    if (this.relightPending && now - this.lastRelight >= RELIGHT_INTERVAL) {
      this.relightPending = false;
      this.lastRelight = now;
      this.onLightChanged?.();
    }
  }

  dispose(): void {
    if (this.parts) this.demolish(this.parts);
    this.parts = null;
  }

  // --- light ----------------------------------------------------------------------------

  /** Applies the current hour to the dome, the discs, the clouds and the lights. */
  private repaint(): void {
    const p = this.parts;
    if (!p) return;
    const s = this.state;
    const ground = this.gatherSkylight();

    paint(p.dome, p.domeDirections, (d, out, i) => {
      // Below the horizon the dome stands in for the ground: that half is what reflections see.
      const c = mix(skyColor(s, d), ground, smoothstep(-0.09, -0.36, d[1]));
      out[i] = c[0];
      out[i + 1] = c[1];
      out[i + 2] = c[2];
      out[i + 3] = 1;
    });
    for (const { mesh, directions } of p.clouds) {
      paint(mesh, directions, (d, out, i) => {
        // Clouds between us and the sun light up; far ones sink into the haze.
        const facing = Math.max(0, d[0] * s.sun[0] + d[1] * s.sun[1] + d[2] * s.sun[2]);
        const lit = mix(s.cloud, s.glow, 0.55 * s.glowStrength * facing ** 3);
        const near = smoothstep(0.02, 0.3, d[1]);
        const c = mix(hazeColor(s, d), lit, 0.35 + 0.65 * near);
        const gain = 0.94 + 0.12 * facing ** 6;
        out[i] = c[0] * gain;
        out[i + 1] = c[1] * gain;
        out[i + 2] = c[2] * gain;
        out[i + 3] = smoothstep(0.03, 0.2, d[1]);
      });
    }

    const up = smoothstep(-2.5, -0.5, s.sunElevation);
    aim(p.sun, s.sun);
    aim(p.halo, s.sun);
    fade(p.sun, up);
    fade(p.halo, up * 0.9);
    // Far brighter than white, so bloom spreads it on the presets that have bloom.
    const sunlight: Rgb = [toDisplay(s.sunColor[0]), toDisplay(s.sunColor[1]), toDisplay(s.sunColor[2])];
    tint(p.sun, [sunlight[0] * 3, sunlight[1] * 3, sunlight[2] * 3]);
    tint(p.halo, [sunlight[0] * 1.7, sunlight[1] * 1.7, sunlight[2] * 1.7]);
    aim(p.moon, s.moon);
    fade(p.moon, smoothstep(-3, 2, s.moonElevation) * smoothstep(3, -7, s.sunElevation));
    fade(p.stars, s.stars);
    // The sphere of stars turns about the celestial pole once a day, with the sun.
    Quaternion.RotationAxisToRef(CELESTIAL_POLE, (s.hours / 24) * Math.PI * 2, p.stars.rotationQuaternion!);

    const light = s.light;
    this.lighting.setSun({
      direction: new Vector3(-light.toward[0], -light.toward[1], -light.toward[2]),
      color: color3(light.color),
      intensity: light.intensity,
      sky: color3(neutralised(mix(s.zenith, s.horizon, 0.5))),
      ground: color3([s.horizon[0] * 0.4, s.horizon[1] * 0.38, s.horizon[2] * 0.3]),
      ambient: s.ambient,
    });

    const horizon = hazeColor(s, [1, 0, 0]);
    this.scene.clearColor = new Color4(toLinear(horizon[0]), toLinear(horizon[1]), toLinear(horizon[2]), 1);
    this.scene.imageProcessingConfiguration.exposure = s.exposure;
    this.tintHaze();
  }

  /**
   * Sums the diffuse light that arrives from the sky above and is bounced off the ground
   * below, for the ambient part of every material. Returns the colour of the lit ground.
   */
  private gatherSkylight(): Rgb {
    const s = this.state;
    const sky = AMBIENT_SAMPLES.filter((d) => d[1] > 0).map((d) => {
      const c = skyColor(s, d);
      return { d, c: neutralised([toLinear(c[0]), toLinear(c[1]), toLinear(c[2])]) };
    });
    const { light } = s;
    // Light on level ground: the key light, plus the sky weighted by how steeply it falls.
    const bounce = [0, 1, 2].map((k) => {
      const fromSky = sky.reduce((sum, { d, c }) => sum + c[k] * d[1], 0) * (2 / sky.length);
      const fromSun = (light.color[k] * light.intensity * light.toward[1]) / Math.PI;
      return GROUND_ALBEDO[k] * (fromSky + fromSun);
    });
    const harmonics = new SphericalHarmonics();
    const solidAngle = (4 * Math.PI) / AMBIENT_SAMPLES.length;
    const direction = new Vector3();
    for (const { d, c } of sky) harmonics.addLight(direction.set(d[0], d[1], d[2]), color3(c), solidAngle);
    const ground = new Color3(bounce[0], bounce[1], bounce[2]);
    for (const d of AMBIENT_SAMPLES) if (d[1] <= 0) harmonics.addLight(direction.set(d[0], d[1], d[2]), ground, solidAngle);
    harmonics.convertIncidentRadianceToIrradiance();
    harmonics.convertIrradianceToLambertianRadiance();
    this.irradiance = SphericalPolynomial.FromHarmonics(harmonics);
    return [toDisplay(bounce[0]), toDisplay(bounce[1]), toDisplay(bounce[2])];
  }

  /**
   * Fog has one colour, but the horizon is brighter towards the sun. Taking the horizon's
   * colour where the camera looks makes distant hills fade into the sky behind them.
   */
  private tintHaze(): void {
    const s = this.state;
    const forward = this.scene.activeCamera?.getDirection(Vector3.Forward()) ?? Vector3.Forward();
    const flat = Math.hypot(forward.x, forward.z);
    const across = hazeColor(s, [s.sun[2], 0, -s.sun[0]]);
    const ahead = hazeColor(s, [forward.x, 0, forward.z]);
    // Looking straight down has no bearing; settle on the average there.
    this.scene.fogColor = color3(mix(across, ahead, 0.85 * smoothstep(0, 0.4, flat)));
  }

  // --- the indoor look --------------------------------------------------------------------

  private rememberIndoorLook(): void {
    const { scene } = this;
    const image = scene.imageProcessingConfiguration;
    this.indoor = { clearColor: scene.clearColor, fogMode: scene.fogMode, fogDensity: scene.fogDensity, exposure: image.exposure, dithering: image.ditheringEnabled };
    scene.fogMode = 2; // Scene.FOGMODE_EXP2
    scene.fogDensity = HAZE_DENSITY;
    // A clear sky is one long gradient; without a little noise 8 bits a channel show it as bands.
    image.ditheringIntensity = 1 / 255;
    image.ditheringEnabled = true;
  }

  private restoreIndoorLook(env: LabEnvironment): void {
    const look = this.indoor;
    if (!look) return;
    const { scene } = this;
    scene.clearColor = look.clearColor;
    scene.fogMode = look.fogMode;
    scene.fogDensity = look.fogDensity;
    scene.fogColor = env.lightRig.fogColor;
    scene.imageProcessingConfiguration.exposure = look.exposure;
    scene.imageProcessingConfiguration.ditheringEnabled = look.dithering;
    this.indoor = null;
  }

  // --- meshes -----------------------------------------------------------------------------

  /** Keeps the sky centred on the viewer and just inside the far plane. */
  private follow(): void {
    const radius = (this.scene.activeCamera?.maxZ || 1000) * DOME_SHARE;
    for (const m of this.domeMeshes) {
      m.position.copyFrom(this.eye);
      m.scaling.setAll(radius);
    }
  }

  private build(): SkyParts {
    const { scene } = this;
    const disc = radialTexture("tex-sky-disc", 128, scene, (r) => [255, 255, 255, 255 * smoothstep(1, 0.93, r)]);
    const glow = radialTexture("tex-sky-glow", 256, scene, (r) => {
      const falloff = (1 - Math.min(1, r)) ** 2;
      return [255, 255, 255, 255 * falloff * (0.22 + 0.78 * Math.exp(-r * 13))];
    });
    const moonFace = radialTexture("tex-sky-moon", 128, scene, moonPixel);

    const dome = domeCap("sky-dome", 1, DOME_RINGS, () => [0, 0], scene);
    dome.mesh.material = unlit("mat-sky-dome", scene);

    const stars = starField(scene);
    const starMaterial = unlit("mat-sky-stars", scene, glow);
    starMaterial.alphaMode = Constants.ALPHA_ADD;
    stars.material = starMaterial;

    const moon = facingQuad("sky-moon", 0.96, MOON_RADIUS, scene);
    moon.material = unlit("mat-sky-moon", scene, moonFace);
    tint(moon, [1, 0.98, 0.92]);

    const halo = facingQuad("sky-sun-halo", 0.8, SUN_HALO, scene);
    const haloMaterial = unlit("mat-sky-sun-halo", scene, glow);
    haloMaterial.alphaMode = Constants.ALPHA_ADD;
    halo.material = haloMaterial;
    const sun = facingQuad("sky-sun", 0.95, SUN_RADIUS, scene);
    sun.material = unlit("mat-sky-sun", scene, disc);

    const textures = [disc, glow, moonFace];
    const clouds = [CUMULUS, CIRRUS].map((layer, i) => {
      const { size } = layer.pattern;
      const cos = Math.cos(layer.turn);
      const sin = Math.sin(layer.turn);
      const texture = RawTexture.CreateRGBATexture(cloudPixels(layer.pattern), size, size, scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
      texture.name = `tex-sky-clouds-${i}`;
      texture.hasAlpha = true;
      texture.wrapU = texture.wrapV = Texture.WRAP_ADDRESSMODE;
      texture.anisotropicFilteringLevel = 8;
      textures.push(texture);
      const cap = domeCap(`sky-clouds-${i}`, 0.97, CLOUD_RINGS, (d) => {
        // Where the view ray meets a layer overhead. The offset stands in for the curve of
        // the earth: it keeps the far end of the layer from shrinking to nothing.
        const reach = layer.repeat / (d[1] + 0.13);
        return [(d[0] * cos - d[2] * sin) * reach, (d[0] * sin + d[2] * cos) * reach];
      }, scene);
      cap.mesh.hasVertexAlpha = true;
      cap.mesh.material = unlit(`mat-sky-clouds-${i}`, scene, texture);
      return { mesh: cap.mesh, texture, layer, directions: cap.directions };
    });

    const parts: SkyParts = { dome: dome.mesh, domeDirections: dome.directions, stars, moon, sun, halo, clouds, textures };
    // Transparent meshes are sorted by distance, and these all have the same centre: order
    // them by hand, and before anything else that is transparent, since all of it is nearer.
    [stars, moon, halo, sun, ...clouds.map((c) => c.mesh).reverse()].forEach((m, i) => {
      m.alphaIndex = i;
    });
    for (const m of [dome.mesh, stars, moon, halo, sun, ...clouds.map((c) => c.mesh)]) {
      m.isPickable = false;
      m.applyFog = false;
      m.alwaysSelectAsActiveMesh = true;
    }
    return parts;
  }

  private demolish(p: SkyParts): void {
    for (const m of [p.dome, p.stars, p.moon, p.sun, p.halo, ...p.clouds.map((c) => c.mesh)]) {
      m.material?.dispose();
      m.dispose();
    }
    for (const t of p.textures) t.dispose();
  }
}

/** The axis the sky turns around, 45 degrees up in the north. */
const CELESTIAL_POLE = new Vector3(0, 1, 1).normalize();

/** Draws its vertex colours as they are: no lights, no fog, both faces. */
function unlit(name: string, scene: Scene, texture?: Texture): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.disableLighting = true;
  m.emissiveColor = Color3.White();
  m.backFaceCulling = false;
  if (texture) {
    m.diffuseTexture = texture;
    m.useAlphaFromDiffuseTexture = true;
    m.disableDepthWrite = true;
  }
  return m;
}

function radialTexture(name: string, size: number, scene: Scene, pixel: (r: number, x: number, y: number) => [number, number, number, number]): RawTexture {
  const data = new Uint8Array(size * size * 4);
  const random = seededRandom(5);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = ((x + 0.5) / size) * 2 - 1;
      const py = ((y + 0.5) / size) * 2 - 1;
      const c = pixel(Math.hypot(px, py), px, py);
      // Rounding at random hides the steps of an 8-bit falloff stretched over half the screen.
      for (let k = 0; k < 4; k++) data[(y * size + x) * 4 + k] = Math.min(255, Math.floor(c[k] + random()));
    }
  }
  const texture = RawTexture.CreateRGBATexture(data, size, size, scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
  texture.name = name;
  texture.hasAlpha = true;
  texture.wrapU = texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  return texture;
}

/** Dark seas on a bright disc: enough to read as the moon and not as a lamp. */
function moonPixel(r: number, x: number, y: number): [number, number, number, number] {
  const seas: ReadonlyArray<readonly [number, number, number]> = [[-0.35, 0.35, 0.34], [0.2, 0.42, 0.24], [0.42, 0.1, 0.22], [-0.45, -0.12, 0.3], [0.05, -0.05, 0.18], [-0.1, -0.5, 0.15]];
  let dark = 0;
  for (const [sx, sy, radius] of seas) dark = Math.max(dark, smoothstep(radius, radius * 0.35, Math.hypot(x - sx, y - sy)));
  const c = 255 * (1 - 0.26 * dark) * (1 - 0.18 * r * r);
  return [c, c, c, 255 * smoothstep(1, 0.93, r)];
}

/** Part of a sphere: a ring of vertices at each height (degrees), textured by direction. */
function domeCap(name: string, radius: number, heights: readonly number[], uv: (d: Vec3) => [number, number], scene: Scene): { mesh: Mesh; directions: Vec3[] } {
  const directions: Vec3[] = [];
  const data = new VertexData();
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const h of heights) {
    for (let i = 0; i <= DOME_SEGMENTS; i++) {
      const a = (i / DOME_SEGMENTS) * Math.PI * 2;
      const flat = Math.cos(h * RAD);
      const d: Vec3 = [Math.sin(a) * flat, Math.sin(h * RAD), Math.cos(a) * flat];
      directions.push(d);
      positions.push(d[0] * radius, d[1] * radius, d[2] * radius);
      uvs.push(...uv(d));
    }
  }
  const row = DOME_SEGMENTS + 1;
  for (let j = 0; j < heights.length - 1; j++) {
    for (let i = 0; i < DOME_SEGMENTS; i++) {
      const v = j * row + i;
      indices.push(v, v + 1, v + row, v + 1, v + row + 1, v + row);
    }
  }
  data.positions = positions;
  data.uvs = uvs;
  data.indices = indices;
  data.colors = new Float32Array(directions.length * 4).fill(1);
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh, true);
  return { mesh, directions };
}

/** A square facing the viewer, at `distance` along +Z, spanning `angle` radians to each side. */
function facingQuad(name: string, distance: number, angle: number, scene: Scene): Mesh {
  const half = Math.tan(angle) * distance;
  const data = new VertexData();
  data.positions = [-half, -half, distance, half, -half, distance, half, half, distance, -half, half, distance];
  data.uvs = [0, 0, 1, 0, 1, 1, 0, 1];
  data.indices = [0, 1, 2, 0, 2, 3];
  data.colors = new Float32Array(16).fill(1);
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh, true);
  mesh.rotationQuaternion = Quaternion.Identity();
  return mesh;
}

/** All stars in one mesh: small glows on the unit sphere, mostly faint, a few bright. */
function starField(scene: Scene): Mesh {
  const random = seededRandom(97);
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const side = new Vector3();
  const over = new Vector3();
  for (let i = 0; i < STAR_COUNT; i++) {
    const y = random() * 2 - 1;
    const a = random() * Math.PI * 2;
    const flat = Math.sqrt(1 - y * y);
    const d = new Vector3(Math.cos(a) * flat, y, Math.sin(a) * flat);
    Vector3.CrossToRef(Math.abs(y) > 0.9 ? Vector3.Right() : Vector3.Up(), d, side);
    side.normalize();
    Vector3.CrossToRef(d, side, over);
    const magnitude = random() ** 5;
    // Soft and no smaller than a few pixels: a hard bright pixel comes out of the sharpening
    // pass with a black outline.
    const half = 0.0042 + 0.0028 * magnitude;
    const brightness = 0.14 + 0.86 * magnitude;
    const warmth = random();
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const p = d.scale(0.97).addInPlace(side.scale((u * 2 - 1) * half)).addInPlace(over.scale((v * 2 - 1) * half));
      positions.push(p.x, p.y, p.z);
      uvs.push(u, v);
      colors.push(0.8 + 0.2 * warmth, 0.88, 1 - 0.2 * warmth, brightness);
    }
    const v = i * 4;
    indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
  }
  const data = new VertexData();
  data.positions = positions;
  data.uvs = uvs;
  data.colors = colors;
  data.indices = indices;
  const mesh = new Mesh("sky-stars", scene);
  data.applyToMesh(mesh);
  mesh.hasVertexAlpha = true;
  mesh.rotationQuaternion = Quaternion.Identity();
  return mesh;
}

/** Recolours a dome mesh vertex by vertex. */
function paint(mesh: Mesh, directions: readonly Vec3[], write: (d: Vec3, out: Float32Array, offset: number) => void): void {
  const colors = new Float32Array(directions.length * 4);
  for (let i = 0; i < directions.length; i++) write(directions[i], colors, i * 4);
  mesh.updateVerticesData(VertexBuffer.ColorKind, colors);
}

function tint(mesh: Mesh, c: Rgb): void {
  mesh.updateVerticesData(VertexBuffer.ColorKind, new Float32Array([...c, 1, ...c, 1, ...c, 1, ...c, 1]));
}

function aim(mesh: Mesh, d: Vec3): void {
  Quaternion.FromUnitVectorsToRef(Vector3.Forward(), new Vector3(d[0], d[1], d[2]), mesh.rotationQuaternion!);
}

function fade(mesh: Mesh, alpha: number): void {
  if (mesh.material) mesh.material.alpha = clamp01(alpha);
  mesh.setEnabled(alpha > 0.003);
}
