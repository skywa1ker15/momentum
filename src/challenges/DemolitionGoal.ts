import type { ExplosionSystem } from "../effects/Explosions";
import type { PopulateContext } from "../environments/Environment";
import type { CourseSpec } from "../environments/Outdoor";
import { verticalHalfExtent } from "../fluids/WaterVolumes";
import type { ObjectFactory, SandboxObject } from "../objects/ObjectFactory";
import { FAILED, type ChallengeState, type Goal, type Outcome, type Vehicles } from "./Goal";
import { RULES, charges, metres } from "./rules";

/**
 * Bring the structure down with a limited number of charges. Constructing it clears the site
 * and builds the structure afresh. Every blast in the world and every cannon shot counts.
 */
export class DemolitionGoal implements Goal {
  state: ChallengeState = "running";
  result: string | null = null;
  readonly nextGate = null;
  /** What the structure was built of. Pieces broken off it are recognised as fragments on the site. */
  readonly structure: ReadonlySet<SandboxObject>;
  private used = 0;
  private height = 0;
  /** Seconds the structure has been low enough, and seconds since the last charge was spent. */
  private lowFor = 0;
  private spentFor = 0;
  /** Blasts already counted, including any from before the run. */
  private readonly counted: WeakSet<object>;

  /** `leftovers`: what the previous run built, cleared away wherever it landed. */
  constructor(
    private readonly site: CourseSpec["demolition"],
    ctx: PopulateContext,
    private readonly factory: ObjectFactory,
    private readonly vehicles: Vehicles,
    private readonly explosions: ExplosionSystem,
    leftovers: ReadonlySet<SandboxObject>,
  ) {
    for (const obj of [...factory.all]) if (this.onSite(obj.mesh.position) || leftovers.has(obj)) factory.remove(obj);
    this.structure = new Set(site.build(ctx));
    this.counted = new WeakSet(explosions.waves);
    this.height = this.measure();
    if (factory.atLimit) {
      this.state = "lost";
      this.result = "Too many objects in the world to build it";
    }
  }

  get detail(): string {
    if (this.state !== "running") return "";
    const left = this.site.charges - this.used;
    const standing = `${metres(this.height)} standing, get it under ${metres(this.site.targetHeight)}`;
    if (left > 0) return `${charges(left)} left · ${standing}`;
    return `No charges left · ${standing} · ${Math.max(0, Math.ceil(RULES.demolition.grace - this.spentFor))} s`;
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
    if (this.vehicles.all.some((v) => this.onSite(v.node.position))) return this.lose("Void: a vehicle is on the site");
    if (this.used > this.site.charges) return this.lose("Too many charges");

    this.height = this.measure();
    this.lowFor = this.height <= this.site.targetHeight ? this.lowFor + dt : 0;
    // Without a charge there is no score: the structure was taken apart some other way.
    if (this.used > 0 && this.lowFor >= RULES.demolition.hold - 1e-6) {
      this.state = "won";
      this.result = `Down with ${charges(this.used)}`;
      return { value: this.used };
    }
    if (this.used === this.site.charges) this.spentFor += dt;
    return this.spentFor >= RULES.demolition.grace ? this.lose("Still standing") : null;
  }

  private lose(reason: string): Outcome {
    this.state = "lost";
    this.result = reason;
    return FAILED;
  }

  private onSite(p: { x: number; z: number }): boolean {
    return Math.hypot(p.x - this.site.center.x, p.z - this.site.center.z) < this.site.radius;
  }

  /** Highest point of what is left of the structure on the site, m above the pad. */
  private measure(): number {
    let top = 0;
    for (const obj of this.factory.all) {
      if (obj.generation === 0 && !this.structure.has(obj)) continue;
      const p = obj.mesh.position;
      if (this.onSite(p)) top = Math.max(top, p.y + verticalHalfExtent(obj) - this.site.center.y);
    }
    return top;
  }
}
