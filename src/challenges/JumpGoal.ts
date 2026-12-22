import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { ContactEvent, PhysicsWorld } from "../physics/PhysicsWorld";
import type { Vehicle } from "../vehicles/types";
import { FAILED, type ChallengeState, type Goal, type Outcome, type Vehicles } from "./Goal";
import { RULES, metres } from "./rules";

const horizontal = (a: Vector3, b: Vector3) => Math.hypot(a.x - b.x, a.z - b.z);

/** Vertical part of the vehicle's up axis: 1 upright, 0 on its side, -1 on its roof. */
function uprightness(v: Vehicle): number {
  const q = v.node.rotationQuaternion ?? Quaternion.FromEulerVector(v.node.rotation);
  return 1 - 2 * (q.x * q.x + q.z * q.z);
}

/**
 * Longest jump, over and over. A flight lasts from the last wheel leaving the ground to the
 * first touch of anything, by a wheel or by the bodywork: otherwise a car sliding along on its
 * roof would still count as flying. Whether it was a landing is decided half a second later.
 */
export class JumpGoal implements Goal {
  state: ChallengeState = "ready";
  result: string | null = null;
  readonly nextGate = null;
  private vehicle: Vehicle | null = null;
  private readonly last = new Vector3();
  /** Where and when the vehicle was last on the ground. The time is null until it has been. */
  private readonly takeOff = new Vector3();
  private takeOffTime: number | null = null;
  private landing: { distance: number; airTime: number; at: number } | null = null;
  private touched = false;
  private readonly contacts: Observer<ContactEvent>;

  constructor(
    private readonly world: PhysicsWorld,
    private readonly vehicles: Vehicles,
  ) {
    this.contacts = world.onContact.add((ev) => {
      if (this.vehicle && (ev.a === this.vehicle.body || ev.b === this.vehicle.body)) this.touched = true;
    });
  }

  get detail(): string {
    if (this.landing) return "Landing";
    if (this.state !== "running") return "Take off from a ramp and land on your wheels";
    return `In the air · ${metres(horizontal(this.takeOff, this.last))}`;
  }

  dispose(): void {
    this.world.onContact.remove(this.contacts);
  }

  step(dt: number): Outcome | null {
    const v = this.vehicles.driver;
    const moved = v !== null && v === this.vehicle && Vector3.Distance(v.node.position, this.last) > RULES.maxSpeed * dt;
    if (v !== this.vehicle || moved) {
      this.vehicle = v;
      this.takeOffTime = null;
      this.landing = null;
      if (this.state === "running") this.state = "ready";
    }
    const grounded = v !== null && (v.wheelsOnGround > 0 || this.touched);
    this.touched = false;
    if (!v) return null;
    this.last.copyFrom(v.node.position);

    const now = this.world.simTime;
    const outcome = this.judge(v, now);
    const airTime = this.takeOffTime === null ? 0 : now - this.takeOffTime;
    if (!this.landing && !outcome && airTime >= RULES.jump.minAirTime - 1e-6) {
      this.state = "running";
      this.result = null;
      if (grounded) this.landing = { distance: horizontal(this.takeOff, v.node.position), airTime, at: now };
    }
    if (grounded) {
      this.takeOff.copyFrom(v.node.position);
      this.takeOffTime = now;
    }
    return outcome;
  }

  private judge(v: Vehicle, now: number): Outcome | null {
    const l = this.landing;
    if (!l || now - l.at < RULES.jump.settle - 1e-6) return null;
    this.landing = null;
    if (uprightness(v) < RULES.jump.upright) {
      this.state = "lost";
      this.result = "Crashed";
      return FAILED;
    }
    this.state = "won";
    this.result = `${metres(l.distance)} in ${l.airTime.toFixed(1)} s`;
    return { value: l.distance };
  }
}
