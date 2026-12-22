import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { SandboxObject } from "../objects/ObjectFactory";

/**
 * charge - explosive stuck to a surface or an object, detonates when its channel fires
 * cannon - fixed gun, fires a steel ball when its channel fires or when used directly
 * button - fires its channel when used
 * relay  - stuck to an object; toggles the motors joined to it when its channel fires
 */
export type GadgetKind = "charge" | "cannon" | "button" | "relay";
export const GADGET_KINDS: readonly GadgetKind[] = ["charge", "cannon", "button", "relay"];
export const CHANNEL_COUNT = 4;

export interface GadgetSpec {
  kind: GadgetKind;
  /** 0 .. CHANNEL_COUNT - 1 */
  channel: number;
  /** World position of the mounting point. */
  position: Vector3;
  /** Unit surface normal there. */
  normal: Vector3;
  /** Cannon: direction of fire. Others ignore it. */
  aim?: Vector3;
  /** Object it is stuck to; it moves with that object and goes when the object goes. */
  host?: SandboxObject | null;
}

export interface SavedGadget {
  kind: GadgetKind;
  channel: number;
  position: [number, number, number];
  normal: [number, number, number];
  aim: [number, number, number] | null;
  /** Saved id of the host object. */
  host: number | null;
  /**
   * Relays: speed of each motor on the host, in the order of its joints, including the ones the
   * relay has switched off (whose joints are saved with speed 0). Optional: only a hint.
   */
  motorSpeeds?: number[];
}
