/** Tuning for gadgets. Limits and the cannon's ballistics are in CONFIG.gadgets. */

/**
 * One colour per channel, so a button and what it fires can be matched at a glance.
 * These are the interface's channel colours (src/ui/channels.ts) in linear light, as PBR materials expect.
 */
export const CHANNELS: ReadonlyArray<{ name: string; color: readonly [number, number, number] }> = [
  { name: "blue", color: [0.102, 0.687, 1] },
  { name: "amber", color: [1, 0.435, 0.095] },
  { name: "green", color: [0.159, 0.768, 0.352] },
  { name: "violet", color: [0.571, 0.328, 1] },
];

export const CHARGE = {
  /**
   * Index into CONFIG.explosion.levels. Medium: stuck to the middle of a concrete column it breaks
   * the column, which is what a charge is for. A small blast there does not even part its welds.
   */
  level: 1,
  /** Seconds between charges set off by the same trigger: a ripple rather than one blow. */
  stagger: 0.04,
  /** The blast starts this far off the surface, m, so the surface itself does not shield everything from it. */
  standoff: 0.06,
};

/** Dimensions of the cannon, m. Its meshes and its collider are both built from these. */
export const CANNON = {
  baseDiameter: 0.7,
  baseHeight: 0.12,
  cradle: [0.34, 0.5, 0.3] as readonly [number, number, number],
  /** Height of the barrel's axis above the mounting surface. */
  pivotHeight: 0.75,
  barrelDiameter: 0.44,
  /** How far the barrel reaches behind and ahead of its pivot. */
  barrelBack: 0.35,
  barrelFront: 1.05,
  /** Gap between the muzzle and the ball when it appears. */
  muzzleGap: 0.06,
  /** The barrel cannot be aimed lower than this relative to its mounting surface, radians. */
  minElevation: -0.09,
  /** Elevation of a cannon placed by hand on a floor, radians: carries over a rise, still hits low. */
  placeElevation: 0.14,
  /** A cannon is placed at least this far from the player, m, so its collider does not appear around them. */
  placeClearance: 1,
  /** A cannon whose mount has moved further than this no longer has one, m. */
  mountTolerance: 0.05,
  /** Visual only: recoil travel (m) and how fast it runs back (1/s), and flash duration (s). */
  recoil: 0.16,
  recoilReturn: 6,
  flash: 0.07,
};

export const BUTTON = {
  /** Height of the cap on a floor post and on a wall plate, m. */
  postHeight: 0.92,
  plateHeight: 0.055,
  /** Visual only: travel of the cap (m) and how fast it comes back (1/s). */
  travel: 0.03,
  release: 4,
};

/** Visual only: how often the lamp on an idle charge blinks, s, and for how much of that time it is lit. */
export const LAMP = {
  period: 1.4,
  duty: 0.35,
  /** Once triggered it blinks with this share of the time left as its period, within these limits, s. */
  armed: { share: 0.2, slowest: 0.7, fastest: 0.1 },
};

/** Visual only: the tag that shows a charge's delay. It turns towards the viewer. Metres, and pixels of its texture. */
export const TAG = {
  width: 0.4,
  height: 0.18,
  /** Off the surface, far enough not to cut into it when seen from the side, and above a charge on a wall. */
  standoff: 0.22,
  lift: 0.19,
  pixels: [256, 115] as readonly [number, number],
};
