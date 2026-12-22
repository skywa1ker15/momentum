import { describe, expect, it } from "vitest";
import { cloudPixels, elevationOf, skyAt, skyColor, type SkyState, type Vec3 } from "../src/render/skyModel";

/** Every number the renderer reads, with the key light's direction weighted by its brightness. */
function visible(s: SkyState): number[] {
  const { toward, color, intensity } = s.light;
  return [
    ...s.sun, ...s.moon, ...s.zenith, ...s.horizon, ...s.glow, ...s.cloud, s.glowStrength, s.ambient, s.exposure, s.stars, intensity,
    // The light changes from sun to moon while it is dark, so its bearing only counts when it shines.
    ...toward.map((v) => v * intensity),
    ...color.map((v) => v * intensity),
  ];
}

const length = (v: Vec3) => Math.hypot(...v);
const DIRECTIONS: Vec3[] = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0.6, 0.8, 0], [-0.48, 0.6, -0.64]];

describe("sky model", () => {
  it("puts the sun up by day and the moon up by night", () => {
    expect(skyAt(12.5).sunElevation).toBeGreaterThan(45);
    expect(skyAt(12.5).sunElevation).toBeLessThan(70);
    expect(skyAt(0).sunElevation).toBeLessThan(-20);
    expect(skyAt(0).moonElevation).toBeGreaterThan(20);
  });

  it("rises in the east near six and sets in the west near nineteen", () => {
    expect(Math.abs(skyAt(6).sunElevation)).toBeLessThan(2);
    expect(Math.abs(skyAt(19).sunElevation)).toBeLessThan(2);
    expect(skyAt(7).sun[0]).toBeGreaterThan(0.8);
    expect(skyAt(18).sun[0]).toBeLessThan(-0.8);
    // Midday sun stands in the south (-Z).
    expect(skyAt(12.5).sun[2]).toBeLessThan(0);
  });

  it("changes smoothly through the whole day, midnight included", () => {
    const step = 1 / 240; // a quarter of a minute
    let previous = visible(skyAt(-step));
    for (let h = 0; h < 24 + step; h += step) {
      const now = visible(skyAt(h));
      const jump = Math.max(...now.map((v, i) => Math.abs(v - previous[i])));
      expect(jump, `at ${h.toFixed(3)} h`).toBeLessThan(0.04);
      previous = now;
    }
  });

  it("wraps hours outside the day", () => {
    expect(visible(skyAt(25))).toEqual(visible(skyAt(1)));
    expect(skyAt(-1).hours).toBe(23);
    expect(skyAt(24).hours).toBe(0);
  });

  it("gives finite colours in range in every direction", () => {
    for (let h = 0; h < 24; h += 0.25) {
      const s = skyAt(h);
      for (const d of DIRECTIONS) {
        for (const c of skyColor(s, d)) {
          expect(c).toBeGreaterThanOrEqual(0);
          expect(c).toBeLessThanOrEqual(1);
        }
      }
      expect(s.light.intensity).toBeGreaterThanOrEqual(0);
      expect(s.exposure).toBeGreaterThan(0);
    }
  });

  it("always lights from above, with a unit direction", () => {
    for (let h = 0; h < 24; h += 0.1) {
      const { toward } = skyAt(h).light;
      expect(length(toward)).toBeCloseTo(1, 5);
      expect(elevationOf(toward)).toBeGreaterThan(3.9);
    }
  });

  it("keeps the sun far brighter than the moon, and shows stars only in the dark", () => {
    expect(skyAt(12).light.intensity).toBeGreaterThan(3 * skyAt(0).light.intensity);
    expect(skyAt(0).light.intensity).toBeGreaterThan(0.5);
    expect(skyAt(12).stars).toBe(0);
    expect(skyAt(0).stars).toBe(1);
  });

  it("makes cloud tiles without a seam", () => {
    const size = 64;
    const pixels = cloudPixels({ size, cellsX: 4, cellsY: 4, octaves: 2, threshold: -0.2, softness: 0.6, opacity: 1, shading: 0.2, seed: 3 });
    const alpha = (x: number, y: number) => pixels[(y * size + x) * 4 + 3];
    let inside = 0;
    let across = 0;
    for (let i = 0; i < size; i++) {
      for (let x = 1; x < size; x++) inside = Math.max(inside, Math.abs(alpha(x, i) - alpha(x - 1, i)));
      across = Math.max(across, Math.abs(alpha(0, i) - alpha(size - 1, i)), Math.abs(alpha(i, 0) - alpha(i, size - 1)));
    }
    expect(inside).toBeGreaterThan(0);
    expect(across).toBeLessThanOrEqual(inside * 1.5);
  });
});
