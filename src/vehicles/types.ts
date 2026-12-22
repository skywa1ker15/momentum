import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";

export type VehicleKind = "buggy" | "truck";
export const VEHICLE_KINDS: readonly VehicleKind[] = ["buggy", "truck"];

export interface DriveInput {
  /** -1..1, + is forward. Against the direction of travel it brakes first, then drives the other way. */
  throttle: number;
  /** -1..1, + is right. */
  steer: number;
  handbrake: boolean;
}

export interface Vehicle {
  readonly id: number;
  readonly kind: VehicleKind;
  /** Display name, e.g. "Buggy". */
  readonly name: string;
  /** Chassis node, named `vehicle-<id>`. Its transform is the simulated one except between apply() and restore(). */
  readonly node: TransformNode;
  readonly body: PhysicsBody;
  /** Forward speed, m/s (negative in reverse). */
  readonly speed: number;
  readonly wheelsOnGround: number;
  /** Seconds since any wheel last touched something; 0 on the ground. */
  readonly airTime: number;
  /** 0..1, for the sound and the HUD. */
  readonly rpm: number;
  /** 0..1: how hard the tyres are sliding. */
  readonly slip: number;
}

export interface SavedVehicle {
  kind: VehicleKind;
  id: number;
  position: [number, number, number];
  rotation: [number, number, number, number];
  linearVelocity: [number, number, number];
  angularVelocity: [number, number, number];
}
