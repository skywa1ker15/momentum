import { bearingDepth, TRUSS_BRIDGE } from "../../structures/buildings";

/** A rectangle on the ground: x0, x1, z0, z1, m. */
export type Rect = readonly [number, number, number, number];

/** Gap between the end of the bridge and the wall behind its bearings, m. */
const PLAY = 0.02;
/** The bridge's own seat on each bank, m. */
const SEAT = 0.8;

/** Layout of the Demolition District, all in metres. The city is flat at y = 0. */
export const PLAN = {
  /** Half the side of the square world, and where the buildings that close it off begin. */
  half: 130,
  face: 114,
  /** The disused railway cutting, along z. `run` is the width of its sloping sides. */
  cutting: { x0: 54, x1: 90, floor: -7, run: 10.5 },
  /** Around the bridge the sides are upright retaining walls, this far north and south of the road. */
  bay: 8,
  /** The way down, along the west side: from the street at `top` to the floor at `foot`, then a level stretch to `end`. */
  ramp: { x0: 46, x1: 54, top: -14, foot: -56, end: -76, parapet: 0.5 },
  /** Ledges the bridge rests on, and half their length along z. */
  ledge: { depth: bearingDepth(), width: SEAT + PLAY, half: 4.6 },
  road: { half: 3.5, pavement: 6.5, kerb: 0.1 },
  westStreet: -33,
  eastStreet: 102,
  bridge: { x: 72, z: 0 },
  block: { x: 14, z: 24 },
  house: { x: -7.1, z: 16 },
  chimney: { x: -62, z: 13 },
  /** Where the rubble of each building has to lie. The block's is fenced in; the chimney's is the waste ground north-west of it, over the corner that opens with its west wall. */
  blockZone: [0, 38, 8, 46] as Rect,
  chimneyZone: [-111, -50, 8, 62] as Rect,
  spawn: { x: -18, z: -42 },
} as const;

if (PLAN.cutting.x1 - PLAN.cutting.x0 !== TRUSS_BRIDGE.span) throw new Error("The cutting is not as wide as the bridge");

/** Height of the ground, m: what is drawn and what is stood on. Pavements and other things built on it are not included. */
export function heightAt(x: number, z: number): number {
  const { cutting: c, ramp: r, ledge, bay, face } = PLAN;
  const side = (depth: number) => (depth < c.run ? (c.floor * depth) / c.run : c.floor);
  if (Math.abs(z) > face) return 0;
  if (x <= c.x0) {
    if (x > r.x0 && z < r.top && z > r.end) return z < r.foot ? c.floor : (c.floor * (r.top - z)) / (r.top - r.foot);
    return x > c.x0 - ledge.width && Math.abs(z) < ledge.half ? -ledge.depth : 0;
  }
  if (x >= c.x1) return x < c.x1 + ledge.width && Math.abs(z) < ledge.half ? -ledge.depth : 0;
  const west = z > bay || z < r.end ? side(x - c.x0) : c.floor;
  const east = Math.abs(z) > bay ? side(c.x1 - x) : c.floor;
  return Math.max(west, east);
}

export const inside = ([x0, x1, z0, z1]: Rect, x: number, z: number, margin = 0): boolean => x > x0 - margin && x < x1 + margin && z > z0 - margin && z < z1 + margin;
