import { seeded } from "../grounds/noise";

/** Pixels are computed rather than painted on a canvas, so the district also builds where there is no document. */
export interface Picture {
  width: number;
  height: number;
  /** RGBA, rows from the bottom up. */
  data: Uint8Array;
}

type Pixel = readonly [number, number, number, number?];

function picture(width: number, height: number, pixel: (x: number, y: number) => Pixel): Picture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = pixel(x, y);
      const at = (y * width + x) * 4;
      data[at] = Math.min(255, Math.max(0, r));
      data[at + 1] = Math.min(255, Math.max(0, g));
      data[at + 2] = Math.min(255, Math.max(0, b));
      data[at + 3] = a;
    }
  }
  return { width, height, data };
}

/** Smooth noise, 0..1, that repeats after one unit both ways, with `cells` features across. */
function tiling(cells: number, seed: number): (u: number, v: number) => number {
  const rnd = seeded(seed);
  const grid = Float32Array.from({ length: cells * cells }, () => rnd());
  const fade = (t: number) => t * t * (3 - 2 * t);
  return (u, v) => {
    const [x, y] = [u * cells, v * cells];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [fade(x - i), fade(y - j)];
    const at = (a: number, b: number) => grid[(((b % cells) + cells) % cells) * cells + (((a % cells) + cells) % cells)];
    const low = at(i, j) * (1 - fx) + at(i + 1, j) * fx;
    const high = at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx;
    return low * (1 - fy) + high * fy;
  };
}

/** Grey mottling that multiplies the vertex colours: earth, gravel, worn paint. */
export function grain(size: number, low: number, seed: number): Picture {
  // Nothing broad: a large blot would give the repeats away. The vertex colours see to those.
  const [middle, fine, rnd] = [tiling(23, seed), tiling(64, seed + 1), seeded(seed + 2)];
  return picture(size, size, (x, y) => {
    const n = middle(x / size, y / size) * 0.25 + fine(x / size, y / size) * 0.4 + rnd() * 0.35;
    const c = 255 * (low + (1 - low) * n);
    return [c, c, c];
  });
}

/** Normal map of rough ground. */
export function relief(size: number, strength: number, seed: number): Picture {
  const [a, b] = [tiling(22, seed), tiling(70, seed + 1)];
  const h = (x: number, y: number) => a(x / size, y / size) * 0.55 + b(x / size, y / size) * 0.45;
  return picture(size, size, (x, y) => {
    const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
    const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1);
    return [(-dx / l) * 127 + 128, (-dy / l) * 127 + 128, 127 / l + 128];
  });
}

/** 4 m of asphalt: aggregate and hairline cracks. */
export function asphalt(size: number): Picture {
  const [fine, rnd] = [tiling(40, 62), seeded(63)];
  const [crack, where] = [tiling(9, 64), tiling(5, 65)];
  return picture(size, size, (x, y) => {
    const [u, v] = [x / size, y / size];
    let c = 175 + (fine(u, v) - 0.5) * 34 + (rnd() - 0.5) * 60;
    if (where(u, v) > 0.62 && Math.abs(crack(u, v) - 0.5) < 0.006) c *= 0.7;
    return [c, c, c * 1.02];
  });
}

/** 2.4 m of cast concrete: board marks, tie holes, streaks where the rain runs down. */
export function castConcrete(size: number): Picture {
  const [broad, streak, rnd] = [tiling(4, 71), tiling(26, 72), seeded(73)];
  return picture(size, size, (x, y) => {
    const [u, v] = [x / size, y / size];
    let c = 205 + (broad(u, v) - 0.5) * 26 + (streak(u, 0.5) - 0.5) * 34 + (rnd() - 0.5) * 16;
    if (y % (size / 2) < 2 || x % size < 2) c *= 0.72;
    const hole = Math.hypot(((x + size / 8) % (size / 2)) - size / 4, ((y + size / 4) % (size / 2)) - size / 4);
    if (hole < size / 70) c *= 0.5;
    return [c, c * 0.99, c * 0.96];
  });
}

/** Paving: flags of 0.6 m, laid in courses. One repeat covers 2.4 m. */
export function paving(size: number): Picture {
  const [broad, rnd] = [tiling(6, 81), seeded(82)];
  const shade = Array.from({ length: 16 }, () => 0.9 + rnd() * 0.1);
  const flag = size / 4;
  return picture(size, size, (x, y) => {
    const row = Math.floor(y / flag);
    const sx = (x + (row % 2) * (flag / 2)) % size;
    const joint = y % flag < 1.5 || sx % flag < 1.5;
    const c = (joint ? 110 : 214 * shade[row * 4 + Math.floor(sx / flag)]) + (broad(x / size, y / size) - 0.5) * 16 + (rnd() - 0.5) * 18;
    return [c, c, c * 0.97];
  });
}

/** Two plywood sheets of a site hoarding, 2.44 m wide in all, painted and weathered. White, to be tinted. */
export function plywood(size: number): Picture {
  const [grime, streak, rnd] = [tiling(5, 91), tiling(40, 92), seeded(93)];
  return picture(size, size, (x, y) => {
    const [u, v] = [x / size, y / size];
    let c = 226 + (streak(u, 0.3) - 0.5) * 26 + (grime(u, v) - 0.5) * 26 + (rnd() - 0.5) * 8;
    c *= 1 - 0.3 * Math.max(0, 1 - v / 0.16) * (0.5 + grime(u, 0.7)); // splashed with mud along the foot
    if (x % (size / 2) < 2) c *= 0.5;
    const fixing = Math.hypot(((x + size / 16) % (size / 8)) - size / 16, (y % (size / 3)) - size / 6);
    if (x % (size / 2) < size / 10 && fixing < 1.6) c *= 0.55;
    return [c, c, c];
  });
}

/** Welded mesh of a temporary fence: one panel, 3.5 m by 2 m, in its tube frame. */
export function meshPanel(width: number, height: number): Picture {
  const [stepX, stepY] = [width / 32, height / 8];
  return picture(width, height, (x, y) => {
    const frame = x < 4 || x >= width - 4 || y < 4 || y >= height - 4;
    const wire = x % stepX < 1 || y % stepY < 1;
    const c = frame ? 190 : 165;
    return [c, c, c + 4, frame ? 255 : wire ? 190 : 0];
  });
}

/** A strip of facade four bays wide in four rows, from the bottom: ground floor, two kinds of upper floor, bare wall. */
export interface Facade {
  color: Picture;
  /** Green: roughness. Blue: metalness. */
  surface: Picture;
  /** Rooms with the lights on. */
  glow: Picture;
}

export const FACADE = { bays: 4, rows: 4, bay: 3, storey: 3 } as const;

interface Pane {
  /** Outline within the bay, 0..1. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

type Cell = { pane: Pane | null; door: boolean; shutter: boolean; lit: boolean; blind: number };

/**
 * @param style brick: sash windows in a brick wall over shop fronts and doors. panel: bands of glass between concrete panels.
 */
export function facade(style: "brick" | "panel", bay: number): Facade {
  const [width, height] = [bay * FACADE.bays, bay * FACADE.rows];
  const rnd = seeded(style === "brick" ? 401 : 402);
  const brick = style === "brick";
  const cells: Cell[] = Array.from({ length: FACADE.bays * FACADE.rows }, (_, i) => {
    const row = Math.floor(i / FACADE.bays);
    const kind = rnd();
    const door = row === 0 && kind < 0.3;
    const shutter = row === 0 && kind > 0.62;
    let pane: Pane | null = null;
    if (row === 0) pane = door ? { x0: 0.34, x1: 0.66, y0: 0, y1: 0.74 } : { x0: 0.1, x1: 0.9, y0: shutter ? 0 : 0.16, y1: 0.8 };
    else if (row < 3) pane = brick ? { x0: 0.29, x1: 0.71, y0: 0.24, y1: 0.81 } : { x0: 0.03, x1: 0.97, y0: 0.34, y1: 0.86 };
    return { pane, door, shutter, lit: row > 0 && rnd() < 0.25, blind: rnd() < 0.55 ? 0.15 + rnd() * 0.5 : 0 };
  });
  const [dirt, fine, streak] = [tiling(5, 411), tiling(48, 412), tiling(37, 413)];
  const grit = seeded(414);
  const surface = new Uint8Array(width * height * 4);
  const glow = new Uint8Array(width * height * 4);
  const color = picture(width, height, (x, y) => {
    const [u, v] = [x / width, y / height];
    const row = Math.floor(y / bay);
    const cell = cells[row * FACADE.bays + Math.floor(x / bay)];
    const [bx, by] = [(x % bay) / bay, (y % bay) / bay];
    const at = (y * width + x) * 4;
    const matte = (roughness: number, lit = 0) => {
      surface.set([255, roughness * 255, 0, 255], at);
      glow.set([255 * lit, 190 * lit, 112 * lit, 255], at);
    };
    const p = cell.pane;
    const inPane = p && bx > p.x0 && bx < p.x1 && by > p.y0 && by < p.y1;
    const weather = 0.86 + dirt(u, v) * 0.16 + (streak(u, 0.5) - 0.5) * 0.12 + (grit() - 0.5) * 0.06;
    if (p && inPane) {
      const [px, py] = [(bx - p.x0) / (p.x1 - p.x0), (by - p.y0) / (p.y1 - p.y0)];
      const edge = Math.min(px * (p.x1 - p.x0), (1 - px) * (p.x1 - p.x0), py * (p.y1 - p.y0), (1 - py) * (p.y1 - p.y0));
      if (cell.shutter || cell.door) {
        matte(0.7);
        const slat = cell.shutter ? (y % 5 < 1 ? 0.72 : 1) : px > 0.2 && px < 0.8 && Math.abs(py - 0.5) > 0.08 && Math.abs(py - 0.5) < 0.42 ? 0.82 : 1;
        const c = (cell.shutter ? 128 : 66) * slat * weather;
        return edge < 0.02 ? [c * 0.6, c * 0.6, c * 0.62] : [c, c * (cell.door ? 0.82 : 1), c * (cell.door ? 0.7 : 1.02)];
      }
      const bars = brick ? Math.abs(py - 0.5) < 0.03 || Math.abs(px - 0.5) < 0.025 : Math.abs(((px * 3) % 1) - 0.5) > 0.47;
      if (edge < 0.022 || (bars && row > 0) || (row === 0 && Math.abs(((px * 2) % 1) - 0.5) > 0.48)) {
        matte(0.6);
        const c = (brick ? 208 : 92) * weather;
        return [c, c, c * 0.98];
      }
      // Under the lintel the glass is in shadow.
      const shade = 1 - 0.45 * Math.max(0, (py - 0.86) / 0.14);
      if (cell.blind > 0 && py > 1 - cell.blind && row > 0) {
        matte(0.45, cell.lit ? 0.75 : 0);
        const c = 176 * shade * (0.94 + fine(u, 0.2) * 0.1);
        return [c, c * 0.97, c * 0.88];
      }
      matte(0.12, cell.lit ? 1 : 0);
      const c = (22 + 14 * py) * shade;
      return [c, c * 1.12, c * 1.3];
    }
    matte(0.92);
    if (brick) {
      const sill = p && row > 0 && bx > p.x0 - 0.03 && bx < p.x1 + 0.03 && by > p.y0 - 0.045 && by <= p.y0;
      const lintel = p && row > 0 && bx > p.x0 - 0.03 && bx < p.x1 + 0.03 && by >= p.y1 && by < p.y1 + 0.07;
      const string = row === 0 && by > 0.93;
      if (sill || lintel || string) {
        const c = 196 * weather;
        return [c, c * 0.96, c * 0.88];
      }
      const course = y % 4 === 0 || (x + (Math.floor(y / 4) % 2) * 5) % 10 === 0;
      const c = (course ? 196 : 172 + (fine(u, v) - 0.5) * 70) * weather;
      return [c, c * 0.985, c * 0.96];
    }
    const joint = x % bay < 1.5 || y % bay < 1.5;
    const c = (joint ? 120 : 206) * weather;
    return [c, c * 0.99, c * 0.95];
  });
  return { color, surface: { width, height, data: surface }, glow: { width, height, data: glow } };
}
