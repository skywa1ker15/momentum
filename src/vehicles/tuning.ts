import type { VehicleKind } from "./types";

export interface AxleTuning {
  /** Position along the vehicle, m (+ is forward). */
  z: number;
  /** Share of the weight it carries at rest. The centre of mass is placed so that this is true. */
  load: number;
  /** Share of the engine's force. */
  drive: number;
  steered: boolean;
  handbrake: boolean;
}

export interface VehicleTuning {
  name: string;
  /** kg */
  mass: number;
  /** Height of the centre of mass above the ground at rest, m. */
  comHeight: number;
  /** Solid box (x, y, z edges, m) whose rotational inertia the vehicle has. */
  inertiaBox: readonly [number, number, number];
  /** Front axle first. */
  axles: readonly AxleTuning[];
  wheel: { radius: number; width: number; /** Half the distance between left and right wheel centres, m. */ halfTrack: number };
  suspension: {
    /** Natural frequency of the body on its springs, Hz. */
    frequency: number;
    /** Damping ratios while the spring is being compressed and while it extends. */
    bump: number;
    rebound: number;
    /** Total wheel travel, m. */
    travel: number;
    /** Anti-roll bar stiffness relative to the spring. */
    antiRoll: number;
    /** No wheel pushes harder than this multiple of its load at rest. */
    maxLoad: number;
  };
  tyre: {
    /** Friction coefficient at the load the wheel carries at rest, front and rear axles. */
    front: number;
    rear: number;
    /** Share of the grip left once fully sliding. */
    sliding: number;
    /** Slip angle of greatest sideways grip, radians. */
    peakSlip: number;
    /** Friction coefficient lost per extra multiple of the rest load: why weight transfer costs grip. */
    loadSensitivity: number;
  };
  engine: {
    /** Greatest force at the wheels, N. */
    force: number;
    /** W */
    power: number;
    /** Speed at which the engine stops pulling, m/s. Drag keeps the real top speed a little below it. */
    topSpeed: number;
    reverseSpeed: number;
    /** Deceleration off the throttle, m/s^2. */
    engineBrake: number;
    /** Top of each gear as a fraction of topSpeed. For the revs only. */
    gears: readonly number[];
  };
  /** Braking force on all wheels together, as deceleration, m/s^2. The tyres may allow less. */
  brake: number;
  steer: { maxAngle: number; /** rad/s */ rate: number };
  /** Drag coefficient times frontal area, m^2: in air and in water. */
  dragArea: number;
  waterDragArea: number;
  /** Mass of water displaced when fully under, as a share of the vehicle's mass. Below 1 it sinks. */
  buoyancy: number;
  /** Box used for water, blasts and distances: half extents and the height of its centre above the ground, m. */
  hull: { half: readonly [number, number, number]; centerY: number };
  /** Driver's eye and the hook the winch rope leaves from, in the chassis frame, m. */
  eye: readonly [number, number, number];
  hook: readonly [number, number, number];
  camera: { distance: number; height: number };
}

const BUGGY: VehicleTuning = {
  name: "Buggy",
  mass: 750,
  comHeight: 0.46,
  inertiaBox: [1.7, 1.0, 3.2],
  axles: [
    { z: 1.25, load: 0.46, drive: 0.35, steered: true, handbrake: false },
    { z: -1.25, load: 0.54, drive: 0.65, steered: false, handbrake: true },
  ],
  wheel: { radius: 0.42, width: 0.3, halfTrack: 0.86 },
  suspension: { frequency: 1.6, bump: 0.4, rebound: 0.6, travel: 0.4, antiRoll: 0.5, maxLoad: 7 },
  tyre: { front: 1.08, rear: 1.16, sliding: 0.8, peakSlip: 0.13, loadSensitivity: 0.12 },
  engine: { force: 6000, power: 85000, topSpeed: 31.5, reverseSpeed: 9, engineBrake: 1.2, gears: [0.24, 0.42, 0.62, 0.82, 1.02] },
  brake: 10,
  steer: { maxAngle: 0.6, rate: 3.2 },
  dragArea: 0.9,
  waterDragArea: 1.4,
  buoyancy: 0.72,
  hull: { half: [1.01, 0.63, 1.77], centerY: 1.05 },
  eye: [-0.25, 1.4, -0.22],
  hook: [0, 0.6, 1.78],
  camera: { distance: 5.6, height: 2.0 },
};

const TRUCK: VehicleTuning = {
  name: "Truck",
  mass: 6500,
  comHeight: 0.92,
  inertiaBox: [2.4, 1.9, 6.0],
  axles: [
    { z: 2.1, load: 0.36, drive: 0.3, steered: true, handbrake: false },
    { z: -1.1, load: 0.32, drive: 0.35, steered: false, handbrake: true },
    { z: -2.45, load: 0.32, drive: 0.35, steered: false, handbrake: true },
  ],
  wheel: { radius: 0.62, width: 0.42, halfTrack: 1.05 },
  suspension: { frequency: 1.5, bump: 0.45, rebound: 0.7, travel: 0.4, antiRoll: 0.9, maxLoad: 6 },
  tyre: { front: 0.86, rear: 0.92, sliding: 0.82, peakSlip: 0.14, loadSensitivity: 0.12 },
  engine: { force: 38000, power: 210000, topSpeed: 21, reverseSpeed: 6, engineBrake: 1.1, gears: [0.18, 0.32, 0.5, 0.74, 1.02] },
  brake: 8,
  steer: { maxAngle: 0.55, rate: 1.8 },
  dragArea: 4.5,
  waterDragArea: 6,
  buoyancy: 0.65,
  hull: { half: [1.27, 1.1, 3.4], centerY: 1.75 },
  eye: [-0.5, 2.5, 1.95],
  hook: [0, 0.95, 3.25],
  camera: { distance: 10.5, height: 3.6 },
};

export const TUNING: Record<VehicleKind, VehicleTuning> = { buggy: BUGGY, truck: TRUCK };

export const DRIVE = {
  /** Share of a tyre's grip the engine and the brakes may use; the rest is kept for steering. */
  tractionLimit: 0.85,
  brakeLimit: 0.9,
  /** Share of the engine's pull taken from a rear tyre that is at its sideways limit. */
  tractionCut: 0.6,
  /** Stability control: drift angle at which it starts, and how much further it reaches full braking, radians. */
  stabilityFrom: 0.12,
  stabilityFull: 0.35,
  /** Below this speed a tyre holds against any force up to its grip, above the second it needs a slip angle, m/s. */
  stickSpeed: 1,
  slipSpeed: 4,
  /** Opposite throttle brakes above this speed and drives the other way below it, m/s. */
  reverseBelow: 0.6,
  /**
   * Havok divides a step into four and adds gravity a quarter at a time, so over the whole
   * step gravity moves a body by (1 + 2 + 3 + 4) / 16 of g dt^2, not all of it. Balancing the
   * full amount would make a parked vehicle creep up a slope. Measured, and pinned by a test.
   */
  gravityShare: 0.625,
  /** Passes over the wheels when solving their friction together. */
  solverPasses: 10,
  /** Below this cosine between the ground's normal and the wheel's axis the ground counts as a wall. */
  minGroundCosine: 0.35,
  /** Spring rate over the last quarter of the travel, relative to the normal rate. */
  bumpStop: 5,
  /** kg/m^3 */
  airDensity: 1.2,
  /** Angular acceleration a driver can cause in the air, rad/s^2: pitch by the throttle, yaw by the wheel. */
  airPitch: 1.1,
  airYaw: 0.9,
  /** Spin lost per second in the air. */
  airSpinDrag: 0.5,
  /** A parked vehicle slower than this (m/s and rad/s) for this long (s) goes to sleep. */
  sleepSpeed: 0.03,
  sleepAfter: 1,
  /** Shortest flight reported as a landing, s. */
  minAirTime: 0.25,
} as const;

export const WINCH = {
  /** Greatest pull, N. */
  maxTension: 45000,
  /** Share of a stretched rope's error taken up per step. */
  stiffness: 0.2,
  /** The drum stops winding while the rope is stretched further than this, m. */
  maxStretch: 0.15,
  /** Radius of the drawn rope, m. */
  radius: 0.025,
} as const;
