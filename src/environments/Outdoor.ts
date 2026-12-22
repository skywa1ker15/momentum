import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { SandboxObject } from "../objects/ObjectFactory";
import type { PopulateContext } from "./Environment";

/** Where the simulation removes things that have left the world. */
export interface WorldBounds {
  /** Half-width of the square world, m, measured from the origin. */
  radius: number;
  ceiling: number;
  killY: number;
}

/** A gate a driver passes through. `yaw` is the direction of travel (radians about +Y, 0 = +Z). */
export interface GateSpec {
  position: Vector3;
  yaw: number;
  /** Half the clear width between the posts, m. */
  halfWidth: number;
}

export interface CourseSpec {
  /** In driving order. Gate 0 is both start and finish. */
  gates: readonly GateSpec[];
  demolition: {
    center: Vector3;
    /** Vehicles inside this radius void a run, m. */
    radius: number;
    /** The run is won once nothing of the structure stands higher than this above the pad, m. */
    targetHeight: number;
    charges: number;
    /** Where the player is put at the start of a run. */
    standPoint: Vector3;
    standYaw: number;
    /** Builds the structure. Called on populate and again at the start of every run. */
    build(ctx: PopulateContext): SandboxObject[];
  };
}

/** Everything the renderer and the goals need to know about an open-air environment. */
export interface OutdoorSpec {
  /** Side of the square terrain, m. */
  size: number;
  /** Height of the terrain surface, exactly on the collision mesh, m. */
  heightAt(x: number, z: number): number;
  terrain: AbstractMesh;
  /** Grass and other clutter with no collider, hidden on the low graphics preset. */
  decoration: AbstractMesh[];
  lake: { center: Vector3; halfX: number; halfZ: number };
  /** Hour of the day (0..24) a fresh experiment starts at. */
  defaultTime: number;
  course: CourseSpec;
}
