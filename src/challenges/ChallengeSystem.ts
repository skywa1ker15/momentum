import type { ExplosionSystem } from "../effects/Explosions";
import type { PopulateContext } from "../environments/Environment";
import type { CourseSpec, GateSpec, JobId } from "../environments/Outdoor";
import type { ObjectFactory, SandboxObject } from "../objects/ObjectFactory";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import type { StructureSystem } from "../structures/StructureSystem";
import { DemolitionGoal } from "./DemolitionGoal";
import type { ChallengeState, Goal, Vehicles } from "./Goal";
import { JobGoal } from "./JobGoal";
import { JumpGoal } from "./JumpGoal";
import { LapGoal } from "./LapGoal";
import { charges, lapTime, metres } from "./rules";

export type ChallengeId = "lap" | "jump" | "demolition" | JobId;

export interface ChallengeStatus {
  id: ChallengeId;
  state: ChallengeState;
  title: string;
  detail: string;
  result: string | null;
  best: string | null;
}

/** Where best results are kept: localStorage in the app, a Map in tests. */
export interface ScoreStore {
  read(key: string): number | null;
  write(key: string, value: number): void;
}

const SCORING: Record<ChallengeId, { title: string; lowerIsBetter: boolean; format: (value: number) => string }> = {
  lap: { title: "Timed lap", lowerIsBetter: true, format: lapTime },
  jump: { title: "Longest jump", lowerIsBetter: false, format: metres },
  demolition: { title: "Demolition", lowerIsBetter: true, format: charges },
  block: { title: "Tower block", lowerIsBetter: true, format: charges },
  chimney: { title: "Mill chimney", lowerIsBetter: true, format: charges },
  bridge: { title: "Truss bridge", lowerIsBetter: true, format: charges },
};

/**
 * The optional goals of an open-air environment. One is in play at a time; it watches the
 * simulation after every step and never acts on it, apart from rebuilding what is to be
 * demolished when a run starts. Times are simulated time, so slow motion is no advantage.
 */
export class ChallengeSystem {
  onFinish: ((s: ChallengeStatus, record: boolean) => void) | null = null;

  private course: CourseSpec | null = null;
  private active: { id: ChallengeId; goal: Goal } | null = null;
  /** What the last demolition run built, to be cleared away before the next. */
  private structure: ReadonlySet<SandboxObject> = new Set();

  constructor(
    private readonly world: PhysicsWorld,
    private readonly factory: ObjectFactory,
    private readonly vehicles: Vehicles,
    private readonly explosions: ExplosionSystem,
    private readonly store: ScoreStore,
    /** Needed for the jobs of a course. */
    private readonly structures: StructureSystem | null = null,
  ) {
    world.onAfterStep.add((dt) => this.step(dt));
  }

  /** Null when no goal is chosen or the environment has none. */
  get status(): ChallengeStatus | null {
    if (!this.active) return null;
    const { id, goal } = this.active;
    return { id, state: goal.state, title: SCORING[id].title, detail: goal.detail, result: goal.result, best: this.best(id) };
  }

  /** The gate to drive through next, for the marker. */
  get nextGate(): GateSpec | null {
    return this.active?.goal.nextGate ?? null;
  }

  /** The goals of the current course, in the order they are listed. */
  available(): ChallengeId[] {
    const course = this.course;
    if (!course) return [];
    const ids: ChallengeId[] = course.gates.length > 0 ? ["lap", "jump"] : [];
    if (course.demolition) ids.push("demolition");
    if (this.structures) ids.push(...course.jobs.map((j) => j.id));
    return ids;
  }

  /** Best result so far, formatted for display, whether or not that goal is in play. */
  best(id: ChallengeId): string | null {
    const score = this.score(id);
    return score === null ? null : SCORING[id].format(score);
  }

  /** Changes the environment's course, which ends any goal in play. */
  setCourse(course: CourseSpec | null): void {
    this.cancel();
    this.course = course;
    this.structure = new Set();
  }

  /** Puts a goal in play, if the course has it. Where the player stands is up to the caller. */
  start(id: ChallengeId, populate: PopulateContext): void {
    this.cancel();
    const course = this.course;
    if (!course) return;
    let goal: Goal;
    if (id === "demolition") {
      if (!course.demolition) return;
      const run = new DemolitionGoal(course.demolition, populate, this.factory, this.vehicles, this.explosions, this.structure);
      this.structure = run.structure;
      goal = run;
    } else if (id === "jump" || id === "lap") {
      if (course.gates.length === 0) return;
      goal = id === "jump" ? new JumpGoal(this.world, this.vehicles) : new LapGoal(course.gates, this.world, this.vehicles);
    } else {
      const job = course.jobs.find((j) => j.id === id);
      if (!job || !this.structures) return;
      goal = new JobGoal(job, populate, this.factory, this.structures, this.explosions);
    }
    this.active = { id, goal };
  }

  cancel(): void {
    this.active?.goal.dispose?.();
    this.active = null;
  }

  /** A cannon shot counts as a charge when something is to be demolished. */
  registerShot(): void {
    this.active?.goal.shot?.();
  }

  private step(dt: number): void {
    const active = this.active;
    const outcome = active?.goal.step(dt);
    if (!active || !outcome) return;
    const { id } = active;
    let record = false;
    if (outcome.value !== null) {
      const old = this.score(id);
      record = old === null || (SCORING[id].lowerIsBetter ? outcome.value < old : outcome.value > old);
      if (record) this.store.write(id, outcome.value);
    }
    const status = this.status;
    if (status) this.onFinish?.(status, record);
  }

  /** Stored scores come from outside, so anything that cannot be one counts as no score. */
  private score(id: ChallengeId): number | null {
    const value = this.store.read(id);
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  }
}
