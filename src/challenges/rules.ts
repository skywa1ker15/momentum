/** Numbers the goals are judged by. Lengths in metres, times in simulated seconds. */
export const RULES = {
  /** A vehicle that covers ground faster than this (m/s) was moved, not driven: nothing it passed counts. */
  maxSpeed: 120,
  /** How far below and above a gate's foot the middle of a vehicle may pass. */
  gateBelow: 1.5,
  gateAbove: 5,
  jump: {
    minAirTime: 0.5,
    /** The landing is judged this long after touching down... */
    settle: 0.5,
    /** ...by the vertical part of the vehicle's up axis: 0.6 is a lean of about 53 degrees. */
    upright: 0.6,
  },
  demolition: {
    /** How long the structure must stay below the target height. */
    hold: 1,
    /** Time left to come down after the last charge. */
    grace: 8,
  },
  /** Buildings to bring down. */
  job: {
    /** How long it must lie low and still. */
    hold: 1,
    /** Time left to come down after the last charge: the load may take seconds to find the next weak spot. */
    grace: 20,
    /** After that, it still stands once nothing has moved for this long. */
    settle: 3,
    /** Pieces faster than this (m/s) are on the move, and the building with them if they make up more than this share of its mass. */
    restSpeed: 0.5,
    movingShare: 0.05,
    /** Share of the rubble that may lie outside the zone. */
    outside: 0.15,
  },
} as const;

/** 83.456 -> "1:23.46". */
export function lapTime(seconds: number): string {
  const hundredths = Math.round(seconds * 100);
  const minutes = Math.floor(hundredths / 6000);
  return `${minutes}:${((hundredths % 6000) / 100).toFixed(2).padStart(5, "0")}`;
}

export function metres(value: number): string {
  return `${value.toFixed(1)} m`;
}

export function charges(count: number): string {
  return `${count} ${count === 1 ? "charge" : "charges"}`;
}
