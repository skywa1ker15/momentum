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
