import type { ExplosionSystem } from "../effects/Explosions";
import type { PopulateContext } from "../environments/Environment";
import type { DemolitionJob } from "../environments/Outdoor";
import { verticalHalfExtent } from "../fluids/WaterVolumes";
import type { ObjectFactory } from "../objects/ObjectFactory";
import type { Structure, StructureSystem } from "../structures/StructureSystem";
import { FAILED, type ChallengeState, type Goal, type Outcome } from "./Goal";
import { RULES, charges, metres } from "./rules";

/**
 * Bring a building down with a limited number of charges, without harming its neighbours and
 * with the rubble where it belongs. Constructing it has the building put up afresh. Every
 * blast in the world and every cannon shot counts as a charge.
 */
export class JobGoal implements Goal {
  state: ChallengeState = "running";
  result: string | null = null;
  readonly nextGate = null;
  private used = 0;
  /** Highest point of what came from the building, m above its foot. */
  private height = 0;
  /** Mass of what is left of the building, kg. */
  private mass = 0;
  /** Share of that mass outside the zone and on the move. Of the latter only as much as decides the matter. */
  private outside = 0;
  private moving = 0;
  /** Seconds it has been low enough, has been still, as it is to begin with, and since the last charge was spent. */
  private lowFor = 0;
  private stillFor: number = RULES.job.hold;
  private spentFor = 0;
  private readonly counted: WeakSet<object>;
  /** The buildings to be spared, with the number of members each started with. */
  private readonly spared: Array<{ structure: Structure; members: number }> = [];

  constructor(
    private readonly job: DemolitionJob,
    ctx: PopulateContext,
    private readonly factory: ObjectFactory,
    private readonly structures: StructureSystem,
    private readonly explosions: ExplosionSystem,
  ) {
    explosions.clear(); // a blast still spreading would strike the new building
    job.rebuild(ctx);
    this.counted = new WeakSet(explosions.waves);
    for (const name of job.protects) {
      const structure = structures.byName(name);
      if (structure) this.spared.push({ structure, members: structure.standing.size });
    }
    this.measure();
    if (factory.atLimit || !structures.byName(job.structure)) {
      this.state = "lost";
      this.result = "Too many objects in the world to build it";
    }
  }

  get detail(): string {
    if (this.state !== "running") return "";
    const outside = this.job.zone && this.outside >= 0.01 ? ` · ${percent(this.outside)} outside the zone` : "";
    if (this.used > 0 && this.stillFor < RULES.job.hold) return `Coming down · ${metres(this.height)} high${outside}`;
    const standing = `${metres(this.height)} standing, get it under ${metres(this.job.targetHeight)}${outside}`;
    const left = this.job.charges - this.used;
    if (left > 0) return `${charges(left)} left · ${standing}`;
    return `No charges left · ${standing} · ${Math.max(0, Math.ceil(RULES.job.grace - this.spentFor))} s`;
  }

  shot(): void {
    if (this.state === "running") this.used++;
  }

  step(dt: number): Outcome | null {
    if (this.state !== "running") return null;
    // Waves outlast at least one step, so each one is seen here however it was set off.
    for (const wave of this.explosions.waves) {
      if (this.counted.has(wave)) continue;
      this.counted.add(wave);
      this.used++;
    }
    if (this.used > this.job.charges) return this.lose("Too many charges");
    const hit = this.spared.find((s) => s.structure.standing.size < s.members);
    if (hit) return this.lose(`The ${hit.structure.name.replaceAll("-", " ")} next door was hit`);

    this.measure();
    const { hold, grace, settle } = RULES.job;
    this.lowFor = this.height <= this.job.targetHeight ? this.lowFor + dt : 0;
    this.stillFor = this.resting ? this.stillFor + dt : 0;
    // Without a charge there is no score: the building was taken down some other way.
    if (this.used > 0 && Math.min(this.lowFor, this.stillFor) >= hold - 1e-6) {
      if (this.outside > RULES.job.outside) return this.lose(`${percent(this.outside)} fell outside the zone`);
      this.state = "won";
      this.result = `Down with ${charges(this.used)}`;
      return { value: this.used };
    }
    if (this.used === this.job.charges) this.spentFor += dt;
    // What has just stopped may go on: the load it shed has to find another way down first.
    return this.spentFor >= grace && this.stillFor >= settle ? this.lose(`Still ${metres(this.height)} standing`) : null;
  }

  private get resting(): boolean {
    return this.moving <= RULES.job.movingShare;
  }

  private lose(reason: string): Outcome {
    this.state = "lost";
    this.result = reason;
    return FAILED;
  }

  private measure(): void {
    const { center, structure, zone } = this.job;
    const enough = this.mass * RULES.job.movingShare;
    let [top, total, outside, moving] = [0, 0, 0, 0];
    for (const obj of this.factory.all) {
      if (this.structures.originOf(obj) !== structure) continue;
      const p = obj.mesh.position;
      const { mass } = obj.props;
      total += mass;
      if (zone && (Math.abs(p.x - zone.center.x) > zone.halfX || Math.abs(p.z - zone.center.z) > zone.halfZ)) outside += mass;
      if (!obj.anchored && moving <= enough && obj.body.getLinearVelocity().lengthSquared() > RULES.job.restSpeed ** 2) moving += mass;
      const reach = (obj.size.x + obj.size.y + obj.size.z) / 2;
      if (p.y + reach - center.y > top) top = Math.max(top, p.y + verticalHalfExtent(obj) - center.y);
    }
    this.height = top;
    this.mass = total;
    this.outside = total > 0 ? outside / total : 0;
    this.moving = total > 0 ? moving / total : 0;
  }
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}
