import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";

/**
 * A working copy of one body's motion within a single step.
 *
 * Impulses are tried out on the copy, so that several contacts can be solved against each
 * other, and only their sum is handed to Havok by flush(). Havok still does all the moving.
 */
export class RigidState {
  readonly center = new Vector3();
  readonly velocity = new Vector3();
  readonly spin = new Vector3();
  /** The body's axes in world space. */
  readonly right = new Vector3();
  readonly up = new Vector3();
  readonly forward = new Vector3();
  invMass = 0;

  private readonly invInertia = new Vector3();
  private readonly localCenter = new Vector3();
  private readonly linear = new Vector3();
  private readonly angular = new Vector3();
  private readonly arm = new Vector3();
  private readonly cross = new Vector3();
  private body: PhysicsBody | null = null;

  /** Takes the mass properties. Needed once, unless they change. */
  bind(body: PhysicsBody): this {
    this.body = body;
    const props = body.getMassProperties();
    const movable = body.getMotionType() === PhysicsMotionType.DYNAMIC && !!props.mass;
    const mass = props.mass ?? 0;
    const inertia = props.inertia; // Havok keeps it per unit mass
    this.invMass = movable ? 1 / mass : 0;
    this.localCenter.copyFrom(props.centerOfMass ?? Vector3.ZeroReadOnly);
    if (movable && inertia) this.invInertia.set(1 / (mass * inertia.x), 1 / (mass * inertia.y), 1 / (mass * inertia.z));
    else this.invInertia.setAll(0);
    return this;
  }

  /** Reads the body's present position and velocity, and forgets impulses not yet flushed. */
  read(): this {
    const body = this.body!;
    const node = body.transformNode;
    const q = node.rotationQuaternion ?? Quaternion.FromEulerVector(node.rotation);
    Vector3.RightReadOnly.rotateByQuaternionToRef(q, this.right);
    Vector3.UpReadOnly.rotateByQuaternionToRef(q, this.up);
    Vector3.LeftHandedForwardReadOnly.rotateByQuaternionToRef(q, this.forward);
    this.localCenter.rotateByQuaternionToRef(q, this.center).addInPlace(node.position);
    body.getLinearVelocityToRef(this.velocity);
    body.getAngularVelocityToRef(this.spin);
    this.linear.setAll(0);
    this.angular.setAll(0);
    return this;
  }

  /** World position of a point given in the body's own frame. */
  toWorld(x: number, y: number, z: number, out: Vector3): Vector3 {
    const p = this.body!.transformNode.position;
    const { right: r, up: u, forward: f } = this;
    return out.set(p.x + r.x * x + u.x * y + f.x * z, p.y + r.y * x + u.y * y + f.y * z, p.z + r.z * x + u.z * y + f.z * z);
  }

  velocityAt(point: Vector3, out: Vector3): Vector3 {
    point.subtractToRef(this.center, this.arm);
    Vector3.CrossToRef(this.spin, this.arm, out);
    return out.addInPlace(this.velocity);
  }

  /** Speed gained at `point` along `dir` per N s applied there in that direction. */
  mobility(point: Vector3, dir: Vector3): number {
    if (this.invMass === 0) return 0;
    point.subtractToRef(this.center, this.arm);
    Vector3.CrossToRef(this.arm, dir, this.cross);
    const x = Vector3.Dot(this.cross, this.right);
    const y = Vector3.Dot(this.cross, this.up);
    const z = Vector3.Dot(this.cross, this.forward);
    return this.invMass + x * x * this.invInertia.x + y * y * this.invInertia.y + z * z * this.invInertia.z;
  }

  push(dir: Vector3, impulse: number, point: Vector3): void {
    if (impulse === 0) return;
    this.linear.addInPlaceFromFloats(dir.x * impulse, dir.y * impulse, dir.z * impulse);
    this.velocity.addInPlaceFromFloats(dir.x * impulse * this.invMass, dir.y * impulse * this.invMass, dir.z * impulse * this.invMass);
    point.subtractToRef(this.center, this.arm);
    Vector3.CrossToRef(this.arm, dir, this.cross);
    this.twist(this.cross, impulse);
  }

  /** Angular impulse about `axis`, N m s. */
  twist(axis: Vector3, impulse: number): void {
    const { right: r, up: u, forward: f } = this;
    this.angular.addInPlaceFromFloats(axis.x * impulse, axis.y * impulse, axis.z * impulse);
    const x = Vector3.Dot(axis, r) * this.invInertia.x * impulse;
    const y = Vector3.Dot(axis, u) * this.invInertia.y * impulse;
    const z = Vector3.Dot(axis, f) * this.invInertia.z * impulse;
    this.spin.addInPlaceFromFloats(r.x * x + u.x * y + f.x * z, r.y * x + u.y * y + f.y * z, r.z * x + u.z * y + f.z * z);
  }

  /** Changes the spin by an angular acceleration (rad/s^2) about one of the body's axes for `dt`. */
  accelerateSpin(axis: "right" | "up" | "forward", acceleration: number, dt: number): void {
    const inv = axis === "right" ? this.invInertia.x : axis === "up" ? this.invInertia.y : this.invInertia.z;
    if (inv > 0) this.twist(this[axis], (acceleration * dt) / inv);
  }

  /** Hands the impulses gathered since read() to Havok. */
  flush(): void {
    if (this.invMass === 0) return;
    this.body!.applyImpulse(this.linear, this.center);
    this.body!.applyAngularImpulse(this.angular);
  }
}
