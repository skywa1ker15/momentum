/**
 * The sky as numbers: where the sun and moon stand at an hour of the day, and what colour
 * the sky, the light and the haze are when they stand there. Pure functions, so the whole
 * day can be checked in tests without a renderer.
 *
 * Axes: +X east, +Y up, +Z north. Sky colours are display (sRGB) values, light colours linear.
 */

export type Vec3 = [number, number, number];
export type Rgb = readonly [number, number, number];

const RAD = Math.PI / 180;
/** Mid-latitude, a little after the spring equinox: up at 6, down at 19, 52 degrees high at midday. */
const LATITUDE = 45 * RAD;
const SUN_DECLINATION = 7.4 * RAD;
const SOLAR_NOON = 12.5;
/** A full moon, so opposite the sun, but riding slightly higher to light the ground well. */
const MOON_DECLINATION = 12 * RAD;
/** Below this the light would graze the ground and stretch shadows without end, degrees. */
const LOWEST_LIGHT = 4;

/** What the sky looks like at one height of the sun. Between two of these, colours are blended. */
interface Palette {
  /** Height of the sun above the horizon, degrees. */
  elevation: number;
  zenith: Rgb;
  /** Horizon away from the sun. */
  horizon: Rgb;
  /** Horizon below the sun, and how strongly it takes over there. */
  glow: Rgb;
  glowStrength: number;
  sun: Rgb;
  cloud: Rgb;
  /** Hemispheric fill on top of the light the sky itself gives. */
  ambient: number;
  exposure: number;
  stars: number;
}

const PALETTES: readonly Palette[] = [
  {
    elevation: -16, zenith: [0.055, 0.085, 0.185], horizon: [0.135, 0.185, 0.3], glow: [0.16, 0.19, 0.3], glowStrength: 0,
    sun: [1, 0.35, 0.12], cloud: [0.2, 0.25, 0.37], ambient: 0.16, exposure: 2, stars: 1,
  },
  {
    elevation: -10, zenith: [0.08, 0.125, 0.27], horizon: [0.21, 0.27, 0.42], glow: [0.5, 0.36, 0.38], glowStrength: 0.35,
    sun: [1, 0.35, 0.12], cloud: [0.29, 0.31, 0.43], ambient: 0.18, exposure: 1.9, stars: 0.7,
  },
  {
    elevation: -4, zenith: [0.15, 0.225, 0.43], horizon: [0.42, 0.43, 0.56], glow: [0.88, 0.5, 0.36], glowStrength: 0.85,
    sun: [1, 0.36, 0.13], cloud: [0.72, 0.5, 0.5], ambient: 0.22, exposure: 1.7, stars: 0.12,
  },
  {
    elevation: 0.5, zenith: [0.21, 0.33, 0.56], horizon: [0.61, 0.56, 0.62], glow: [0.98, 0.62, 0.36], glowStrength: 1,
    sun: [1, 0.42, 0.17], cloud: [0.96, 0.67, 0.52], ambient: 0.26, exposure: 1.45, stars: 0,
  },
  {
    elevation: 6, zenith: [0.22, 0.4, 0.66], horizon: [0.7, 0.69, 0.7], glow: [0.98, 0.77, 0.5], glowStrength: 0.9,
    sun: [1, 0.62, 0.32], cloud: [0.99, 0.83, 0.68], ambient: 0.3, exposure: 1.35, stars: 0,
  },
  {
    elevation: 16, zenith: [0.19, 0.41, 0.72], horizon: [0.69, 0.77, 0.84], glow: [0.93, 0.87, 0.74], glowStrength: 0.6,
    sun: [1, 0.82, 0.59], cloud: [1.05, 1.02, 0.97], ambient: 0.32, exposure: 1.27, stars: 0,
  },
  {
    elevation: 52, zenith: [0.15, 0.38, 0.73], horizon: [0.66, 0.79, 0.89], glow: [0.86, 0.9, 0.92], glowStrength: 0.35,
    sun: [1, 0.92, 0.8], cloud: [1.04, 1.04, 1.05], ambient: 0.32, exposure: 1.2, stars: 0,
  },
];

const MOONLIGHT: Rgb = [0.58, 0.72, 1];
const SUN_INTENSITY = 4.2;
const MOON_INTENSITY = 1.2;

/** The key light: the sun, or the moon once the sun has gone. */
export interface KeyLight {
  /** Unit vector towards the light. */
  toward: Vec3;
  color: Rgb;
  intensity: number;
}

export interface SkyState {
  hours: number;
  /** Unit vectors towards the sun and the moon. */
  sun: Vec3;
  moon: Vec3;
  /** Degrees above the horizon. */
  sunElevation: number;
  moonElevation: number;
  zenith: Rgb;
  horizon: Rgb;
  glow: Rgb;
  glowStrength: number;
  sunColor: Rgb;
  cloud: Rgb;
  ambient: number;
  exposure: number;
  /** 0 hidden, 1 a clear dark sky. */
  stars: number;
  light: KeyLight;
}

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

/** Any hour, including negative ones and those past midnight, as 0 <= h < 24. */
export function wrapHours(hours: number): number {
  return ((hours % 24) + 24) % 24;
}

/** Unit vector towards a body of the given declination, `hourAngle` radians after its highest point. */
function towardBody(hourAngle: number, declination: number): Vec3 {
  const cosH = Math.cos(hourAngle);
  const up = Math.sin(LATITUDE) * Math.sin(declination) + Math.cos(LATITUDE) * Math.cos(declination) * cosH;
  const south = Math.sin(LATITUDE) * Math.cos(declination) * cosH - Math.cos(LATITUDE) * Math.sin(declination);
  return [-Math.cos(declination) * Math.sin(hourAngle), up, -south];
}

export function sunDirection(hours: number): Vec3 {
  return towardBody((hours - SOLAR_NOON) * 15 * RAD, SUN_DECLINATION);
}

export function moonDirection(hours: number): Vec3 {
  return towardBody((hours - SOLAR_NOON - 12) * 15 * RAD, MOON_DECLINATION);
}

export function elevationOf(direction: Vec3): number {
  return Math.asin(Math.min(1, Math.max(-1, direction[1]))) / RAD;
}

/** The same bearing, lifted to at least LOWEST_LIGHT degrees above the horizon. */
function liftedLight(direction: Vec3): Vec3 {
  const lowest = Math.sin(LOWEST_LIGHT * RAD);
  if (direction[1] >= lowest) return direction;
  const flat = Math.hypot(direction[0], direction[2]);
  const k = Math.cos(LOWEST_LIGHT * RAD) / flat;
  return [direction[0] * k, lowest, direction[2] * k];
}

function keyLight(sun: Vec3, moon: Vec3, sunElevation: number, sunColor: Rgb): KeyLight {
  // The sun has faded to nothing before the moon starts, so one light can serve as both
  // without its shadows visibly jumping across the ground.
  const day = smoothstep(-2, 7, sunElevation);
  if (day > 0) return { toward: liftedLight(sun), color: sunColor, intensity: SUN_INTENSITY * day };
  return { toward: liftedLight(moon), color: MOONLIGHT, intensity: MOON_INTENSITY * smoothstep(-3, -10, sunElevation) };
}

/** Everything about the sky at an hour of the day. */
export function skyAt(hours: number): SkyState {
  const h = wrapHours(hours);
  const sun = sunDirection(h);
  const moon = moonDirection(h);
  const sunElevation = elevationOf(sun);
  let i = 0;
  while (i < PALETTES.length - 2 && sunElevation > PALETTES[i + 1].elevation) i++;
  const a = PALETTES[i];
  const b = PALETTES[i + 1];
  const t = clamp01((sunElevation - a.elevation) / (b.elevation - a.elevation));
  const sunColor = mix(a.sun, b.sun, t);
  return {
    hours: h,
    sun,
    moon,
    sunElevation,
    moonElevation: elevationOf(moon),
    zenith: mix(a.zenith, b.zenith, t),
    horizon: mix(a.horizon, b.horizon, t),
    glow: mix(a.glow, b.glow, t),
    glowStrength: lerp(a.glowStrength, b.glowStrength, t),
    sunColor,
    cloud: mix(a.cloud, b.cloud, t),
    ambient: lerp(a.ambient, b.ambient, t),
    exposure: lerp(a.exposure, b.exposure, t),
    stars: lerp(a.stars, b.stars, t),
    light: keyLight(sun, moon, sunElevation, sunColor),
  };
}

/** 0..1: how much a bearing (the horizontal part of `d`) faces the sun. */
function sunward(s: SkyState, d: Vec3): number {
  const flat = Math.hypot(d[0], d[2]) * Math.hypot(s.sun[0], s.sun[2]);
  if (flat < 1e-6) return 0.5;
  return 0.5 + (0.5 * (d[0] * s.sun[0] + d[2] * s.sun[2])) / flat;
}

/** Colour of the haze on the horizon at the bearing of `d`; distant ground fades to this. */
export function hazeColor(s: SkyState, d: Vec3): Rgb {
  return mix(s.horizon, s.glow, s.glowStrength * sunward(s, d) ** 3);
}

/**
 * Clear-sky colour in the direction of the unit vector `d`. Below the horizon it stays at
 * the haze colour.
 */
export function skyColor(s: SkyState, d: Vec3): Rgb {
  const up = Math.max(0, d[1]);
  // Straight up there is no bearing, so the glow must have died out before it gets there.
  const glow = s.glowStrength * sunward(s, d) ** 3 * Math.exp(-up * 5.5);
  let c = mix(s.horizon, s.zenith, 1 - Math.exp(-up * 3.4));
  c = mix(c, s.glow, glow);
  // Forward scattering: the sky brightens around the sun itself.
  const facing = Math.max(0, d[0] * s.sun[0] + d[1] * s.sun[1] + d[2] * s.sun[2]);
  const bloom = 0.3 * smoothstep(-6, 4, s.sunElevation) * facing ** 10;
  return mix(c, s.glow, bloom);
}

/** Uniform pseudo-random numbers from a fixed seed: every visit has the same stars and clouds. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One octave of gradient noise that repeats at the edges, added into `out` (size x size). */
function addNoise(out: Float32Array, size: number, cellsX: number, cellsY: number, amplitude: number, random: () => number): void {
  const gx = new Float32Array(cellsX * cellsY);
  const gy = new Float32Array(cellsX * cellsY);
  for (let i = 0; i < gx.length; i++) {
    const angle = random() * Math.PI * 2;
    gx[i] = Math.cos(angle);
    gy[i] = Math.sin(angle);
  }
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cellsY;
    const y0 = Math.floor(fy);
    const v = fy - y0;
    const sv = v * v * v * (v * (v * 6 - 15) + 10);
    const row0 = y0 * cellsX;
    const row1 = ((y0 + 1) % cellsY) * cellsX;
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cellsX;
      const x0 = Math.floor(fx);
      const x1 = (x0 + 1) % cellsX;
      const u = fx - x0;
      const su = u * u * u * (u * (u * 6 - 15) + 10);
      const n00 = gx[row0 + x0] * u + gy[row0 + x0] * v;
      const n10 = gx[row0 + x1] * (u - 1) + gy[row0 + x1] * v;
      const n01 = gx[row1 + x0] * u + gy[row1 + x0] * (v - 1);
      const n11 = gx[row1 + x1] * (u - 1) + gy[row1 + x1] * (v - 1);
      const top = n00 + (n10 - n00) * su;
      const bottom = n01 + (n11 - n01) * su;
      out[y * size + x] += amplitude * (top + (bottom - top) * sv);
    }
  }
}

export interface CloudPattern {
  size: number;
  /** Noise cells across the tile in each direction; unequal numbers give streaks. */
  cellsX: number;
  cellsY: number;
  octaves: number;
  /** Noise value where cloud begins, and how much more makes it solid. Lower covers more sky. */
  threshold: number;
  softness: number;
  /** Opacity where solid, 0..1. */
  opacity: number;
  /** How much darker the thick middle is than the thin edge, 0..1. */
  shading: number;
  seed: number;
}

/** RGBA pixels of a cloud layer that tiles without a seam: opacity in alpha, self-shadow in colour. */
export function cloudPixels(p: CloudPattern): Uint8Array {
  const random = seededRandom(p.seed);
  const noise = new Float32Array(p.size * p.size);
  let amplitude = 1;
  for (let o = 0; o < p.octaves; o++) {
    addNoise(noise, p.size, p.cellsX << o, p.cellsY << o, amplitude, random);
    amplitude *= 0.52;
  }
  const pixels = new Uint8Array(p.size * p.size * 4);
  for (let i = 0; i < noise.length; i++) {
    const density = smoothstep(p.threshold, p.threshold + p.softness, noise[i]);
    const shade = p.shading * smoothstep(p.threshold + p.softness * 0.7, p.threshold + p.softness * 1.5, noise[i]);
    // Skylight fills the shadowed underside, so it loses red before it loses blue.
    pixels[i * 4] = 255 * (1 - shade);
    pixels[i * 4 + 1] = 255 * (1 - shade * 0.9);
    pixels[i * 4 + 2] = 255 * (1 - shade * 0.72);
    pixels[i * 4 + 3] = 255 * p.opacity * density;
  }
  return pixels;
}
