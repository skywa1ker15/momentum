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

/** Which goals an environment offers. */
export type JobId = "block" | "chimney" | "bridge";

/** A building to bring down cleanly: the goals of the Demolition District. */
export interface DemolitionJob {
  id: JobId;
  /** Name of the structure, as given to StructureSystem.build. Its pieces are found with StructureSystem.originOf. */
  structure: string;
  /** The foot of the building; heights are measured from its y. */
  center: Vector3;
  /** Job done once nothing of the building stands higher than this, m, and it has come to rest. */
  targetHeight: number;
  charges: number;
  /** Where the rubble has to lie, square to the world's axes. Null when it may fall anywhere. */
  zone: { center: Vector3; halfX: number; halfZ: number } | null;
  /** Names of structures that must come to no harm. */
  protects: readonly string[];
  standPoint: Vector3;
  standYaw: number;
  /** Clears what is left of the building and of the protected ones, and builds them afresh. */
  rebuild(ctx: PopulateContext): void;
}

export interface CourseSpec {
  /** In driving order. Gate 0 is both start and finish. Empty where there is no road to race on. */
  gates: readonly GateSpec[];
  /** Null where there is no such site. */
  demolition: DemolitionSite | null;
  /** Buildings to bring down, or none. */
  jobs: readonly DemolitionJob[];
}

export interface DemolitionSite {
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
  lake: { center: Vector3; halfX: number; halfZ: number } | null;
  /** Hour of the day (0..24) a fresh experiment starts at. */
  defaultTime: number;
  course: CourseSpec;
}
