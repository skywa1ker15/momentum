import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CONFIG } from "../core/config";
import { JOINT_KINDS, type Joint, type JointKind, type JointManager } from "../construction/Joints";
import type { ObjectFactory, SandboxObject } from "../objects/ObjectFactory";
import type { PhysicsWorld } from "../physics/PhysicsWorld";

export type LinkResult = { status: "first"; object: SandboxObject } | { status: "joined"; joint: Joint } | { status: "cancelled" } | { status: "none" } | { status: "limit" };

function toLocal(obj: SandboxObject, world: Vector3): Vector3 {
  const q = Quaternion.Inverse(obj.mesh.rotationQuaternion ?? Quaternion.Identity());
  return world.subtract(obj.mesh.position).rotateByQuaternionToRef(q, new Vector3());
}

function toWorld(obj: SandboxObject, local: Vector3): Vector3 {
  return local.rotateByQuaternionToRef(obj.mesh.rotationQuaternion ?? Quaternion.Identity(), new Vector3()).addInPlace(obj.mesh.position);
}

/** How far a rope may be shortened below the distance it spans before reel() stops pulling, m. */
const REEL_SLACK = 0.25;

/**
 * Joins bodies in two clicks: first an object, then another object or the static world.
 * The joint is created at the second point clicked; hinge, motor and slider axes follow the
 * surface normal there (an axle through that point, perpendicular to the surface).
 * A spring or rope runs from the first point clicked to the second; a rope starts out taut.
 */
export class LinkTool {
  kindIndex = 0;
  /** First body picked, waiting for the second click. */
  pending: SandboxObject | null = null;
  /** Where the first body was clicked, in its own frame (the end of a spring or rope on that body). */
  private pendingLocal = new Vector3();

  constructor(
    private readonly world: PhysicsWorld,
    private readonly factory: ObjectFactory,
    private readonly joints: JointManager,
  ) {
    const drop = (o: SandboxObject) => {
      if (this.pending === o) this.pending = null;
    };
    factory.onRemoved.push(drop);
    factory.onRebuilt.push(drop);
  }

  get kind(): JointKind {
    return JOINT_KINDS[this.kindIndex];
  }

  cycleKind(steps: number): void {
    const n = JOINT_KINDS.length;
    this.kindIndex = (((this.kindIndex + steps) % n) + n) % n;
  }

  cancel(): void {
    this.pending = null;
  }

  click(eye: Vector3, dir: Vector3): LinkResult {
    const hit = this.world.raycast(eye, eye.add(dir.scale(CONFIG.force.reach)));
    if (!hit) return { status: "none" };
    const obj = this.factory.fromBody(hit.body);
    if (!this.pending) {
      if (!obj) return { status: "none" };
      this.pending = obj;
      this.pendingLocal = toLocal(obj, hit.point);
      return { status: "first", object: obj };
    }
    const a = this.pending;
    this.pending = null;
    if (obj === a) return { status: "cancelled" };
    const joint = this.joints.create(this.kind, a, hit.body, obj, hit.point, hit.normal, toWorld(a, this.pendingLocal));
    return joint ? { status: "joined", joint } : { status: "limit" };
  }

  /**
   * Changes the length of the ropes on the aimed object by `metres` (negative reels in).
   * Returns the new length of the longest, or null when no rope is aimed at. A load that is
   * stuck stops the reel, as a slipping winch would: winding on regardless would store up a
   * limit violation that Havok releases as a violent jerk.
   */
  reel(eye: Vector3, dir: Vector3, metres: number): number | null {
    const hit = this.world.raycast(eye, eye.add(dir.scale(CONFIG.force.reach)));
    const obj = hit ? this.factory.fromBody(hit.body) : null;
    let longest: number | null = null;
    for (const j of obj ? this.joints.jointsOf(obj) : []) {
      if (j.ropeLength === null) continue;
      let length = j.ropeLength + metres;
      if (metres < 0) {
        const span = Vector3.Distance(this.joints.pivotWorld(j, new Vector3()), this.joints.pivotWorldB(j, new Vector3()));
        length = Math.min(j.ropeLength, Math.max(length, span - REEL_SLACK));
      }
      this.joints.setRopeLength(j, length);
      longest = Math.max(longest ?? 0, j.ropeLength);
    }
    return longest;
  }

  /** Cancels a pending link, or removes all joints on the aimed object. Returns the number removed. */
  removeAimed(eye: Vector3, dir: Vector3): number {
    if (this.pending) {
      this.pending = null;
      return 0;
    }
    const hit = this.world.raycast(eye, eye.add(dir.scale(CONFIG.force.reach)));
    const obj = hit ? this.factory.fromBody(hit.body) : null;
    return obj ? this.joints.removeFor(obj) : 0;
  }
}
