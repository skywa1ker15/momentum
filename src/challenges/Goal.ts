import type { GateSpec } from "../environments/Outdoor";
import type { VehicleSystem } from "../vehicles/VehicleSystem";

export type ChallengeState = "ready" | "running" | "won" | "lost";

/** What the goals need to see of the vehicles. */
export type Vehicles = Pick<VehicleSystem, "driver" | "all">;

/** One attempt that has just ended. `value` is the score, or null when there is none. */
export type Outcome = { value: number | null };

export const FAILED: Outcome = { value: null };

/** A goal in play. It is stepped after every simulation step and dropped when another is chosen. */
export interface Goal {
  readonly state: ChallengeState;
  /** What to do, or how it is going. */
  readonly detail: string;
  /** How the last attempt ended, until the next one begins. */
  readonly result: string | null;
  readonly nextGate: GateSpec | null;
  /** Advances by one step of `dt` simulated seconds. Returns an outcome on the step an attempt ends. */
  step(dt: number): Outcome | null;
  /** A cannon was fired. */
  shot?(): void;
  dispose?(): void;
}
