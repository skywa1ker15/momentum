import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { GateSpec } from "../environments/Outdoor";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import type { Vehicle } from "../vehicles/types";
import { FAILED, type ChallengeState, type Goal, type Outcome, type Vehicles } from "./Goal";
import { RULES, lapTime } from "./rules";

/**
 * Where between `from` and `to` (0..1) a gate was passed in its direction of travel, or null.
 * Tests the segment covered in a step against the gate's plane, so speed does not matter.
 */
export function gateCrossing(gate: GateSpec, from: Vector3, to: Vector3): number | null {
  const sin = Math.sin(gate.yaw);
  const cos = Math.cos(gate.yaw);
  const ahead = (p: Vector3) => (p.x - gate.position.x) * sin + (p.z - gate.position.z) * cos;
  const before = ahead(from);
  const after = ahead(to);
  if (before >= 0 || after < 0) return null;
  const t = before / (before - after);
  const x = from.x + (to.x - from.x) * t - gate.position.x;
  const y = from.y + (to.y - from.y) * t - gate.position.y;
  const z = from.z + (to.z - from.z) * t - gate.position.z;
  if (Math.abs(x * cos - z * sin) > gate.halfWidth) return null;
  return y >= -RULES.gateBelow && y <= RULES.gateAbove ? t : null;
}

/**
 * Timed lap. The clock starts at gate 0, runs in simulated time and is read at the moment
 * the gate was crossed rather than at the end of the step, so it does not depend on step size.
 * Crossing the finish also starts the next lap; crossing gate 0 out of turn starts over.
 */
export class LapGoal implements Goal {
  state: ChallengeState = "ready";
  result: string | null = null;
  /** Gates passed in this lap, counting the start. 0 = the clock is not running. */
  private passed = 0;
  private startedAt = 0;
  private vehicle: Vehicle | null = null;
  private readonly last = new Vector3();

  constructor(
    private readonly gates: readonly GateSpec[],
    private readonly world: PhysicsWorld,
    private readonly vehicles: Vehicles,
  ) {}

  get nextGate(): GateSpec {
    return this.gates[this.passed % this.gates.length];
  }

  get detail(): string {
    if (this.state === "won") return "Next lap is running";
    if (this.state !== "running") return "Drive through the start gate";
    const where = this.passed === this.gates.length ? "To the finish" : `Gate ${this.passed} of ${this.gates.length - 1}`;
    return `${where} · ${lapTime(this.world.simTime - this.startedAt)}`;
  }

  step(dt: number): Outcome | null {
    const v = this.vehicles.driver;
    if (v !== this.vehicle) {
      this.vehicle = v;
      if (v) this.last.copyFrom(v.node.position);
      this.passed = 0;
      if (this.state !== "running") return null;
      this.state = "lost";
      this.result = "Left the vehicle";
      return FAILED;
    }
    if (!v) return null;
    const now = v.node.position;
    const outcome = Vector3.Distance(now, this.last) <= RULES.maxSpeed * dt ? this.drive(now, dt) : null;
    this.last.copyFrom(now);
    return outcome;
  }

  private drive(now: Vector3, dt: number): Outcome | null {
    const crossedAt = (gate: GateSpec) => {
      const t = gateCrossing(gate, this.last, now);
      return t === null ? null : this.world.simTime - dt * (1 - t);
    };
    const start = this.gates[0];
    if (this.passed > 0 && this.passed < this.gates.length && crossedAt(this.nextGate) !== null) {
      this.passed++;
      this.state = "running";
      this.result = null;
      return null;
    }
    const time = crossedAt(start);
    if (time === null) return null;
    const finished = this.passed === this.gates.length;
    const value = time - this.startedAt;
    this.startedAt = time;
    this.passed = 1;
    this.state = finished ? "won" : "running";
    this.result = finished ? lapTime(value) : null;
    return finished ? { value } : null;
  }
}
