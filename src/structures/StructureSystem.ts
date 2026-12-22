import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Physics6DoFConstraint } from "@babylonjs/core/Physics/v2/physicsConstraint";
import { PhysicsConstraintAxis } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { Scene } from "@babylonjs/core/scene";
import { CONFIG } from "../core/config";
import type { DestructionSystem } from "../destruction/Destruction";
import { primitiveVolume, type ObjectFactory, type SandboxObject } from "../objects/ObjectFactory";
import type { ContactEvent, PhysicsWorld } from "../physics/PhysicsWorld";
import { findBonds, type Gusset } from "./bonds";
import { packBond, unpackBond, type SavedStructure, type SavedStructures } from "./saved";
import { GROUND, patchUtilisation, StressSolver, type BondSpec, type Utilisation } from "./StressSolver";
import { structuralMaterial } from "./strength";

export interface StructureSpec {
  name: string;
  /** In place and at rest. Boxes square to the world's axes are joined wherever their faces touch. */
  members: readonly SandboxObject[];
  /** Height of the ground, m. Members standing on it are founded in it. */
  groundAt: (x: number, z: number) => number;
  gussets?: readonly Gusset[];
}

/** A force on a body that the engine does not report as a contact, such as a wheel's. N, world space. */
export type AddLoad = (body: PhysicsBody, point: Vector3, force: Vector3) => void;

/** What gave way in one step, for sound and dust. */
export interface Failure {
  /** crush: a member was squeezed to rubble. snap: a joint tore. */
  kind: "crush" | "snap";
  point: Vector3;
  member: SandboxObject;
}

interface Pose {
  position: Vector3;
  rotation: Quaternion;
}

/** A joint between two members that are no longer held up. */
interface Link {
  bond: number;
  constraint: Physics6DoFConstraint;
  /** Smoothed load on the first member: normal, side 1, side 2, then the moments about them. */
  load: Float64Array;
}

const LOCKED = [
  PhysicsConstraintAxis.LINEAR_X,
  PhysicsConstraintAxis.LINEAR_Y,
  PhysicsConstraintAxis.LINEAR_Z,
  PhysicsConstraintAxis.ANGULAR_X,
  PhysicsConstraintAxis.ANGULAR_Y,
  PhysicsConstraintAxis.ANGULAR_Z,
].map((axis) => ({ axis, minLimit: 0, maxLimit: 0 }));

interface HavokImpulses {
  HP_Constraint_GetAppliedImpulses(id: unknown): [unknown, [number, number, number], [number, number, number]];
}

/**
 * One building. Its members stand still, as part of the ground, for as long as the load
 * analysis says they can: a sound building costs nothing to simulate. Members that lose
 * their last connection to the ground become ordinary moving bodies, still joined to one
 * another, and those joints are judged by the forces the physics engine measures in them.
 */
export class Structure {
  readonly name: string;
  readonly members: readonly SandboxObject[];
  /** Members still standing. */
  readonly standing = new Set<SandboxObject>();
  readonly links: Link[] = [];
  readonly bonds: readonly BondSpec[];
  readonly solver: StressSolver;
  readonly index = new Map<SandboxObject, number>();
  /** Bonds not yet broken, whether standing or falling. */
  readonly whole: Uint8Array;
  /** Bonds each member still has, not counting the ground. */
  readonly joints: Uint16Array;
  /** Highest utilisation among each member's bonds, as of the last settled solution. */
  readonly stress: Float32Array;
  /** Loads from outside, smoothed: force and moment about the member's centre. */
  readonly live: Float64Array;
  readonly incoming: Float64Array;
  /** Loads the current solution was asked for. */
  readonly applied: Float64Array;
  /** Members or bonds went missing since the last connection check. */
  severed = false;
  /** True until the solution on hand has been checked for overloaded bonds. */
  unjudged = true;

  constructor(
    name: string,
    members: readonly SandboxObject[],
    bonds: readonly BondSpec[],
    /** Where each member was when built. Bonds are described in that state. */
    readonly built: readonly Pose[],
  ) {
    this.name = name;
    this.members = members;
    this.bonds = bonds;
    this.whole = new Uint8Array(bonds.length).fill(1);
    this.solver = new StressSolver(
      built.map(({ position: p }) => [p.x, p.y, p.z] as const),
      bonds,
    );
    const n = members.length;
    this.stress = new Float32Array(n);
    this.joints = new Uint16Array(n);
    for (const { a, b } of bonds) {
      if (b === GROUND) continue;
      this.joints[a]++;
      this.joints[b]++;
    }
    this.live = new Float64Array(n * 6);
    this.incoming = new Float64Array(n * 6);
    this.applied = new Float64Array(n * 6);
    members.forEach((m, i) => {
      this.index.set(m, i);
      this.standing.add(m);
    });
  }

  /** How far a member has turned since it was built. */
  turned(i: number): Quaternion {
    return this.members[i].mesh.rotationQuaternion!.multiply(this.built[i].rotation.conjugate());
  }
}

/** Buildings that stand, carry load, and come down when they no longer can. */
export class StructureSystem {
  onFailure: ((f: Failure) => void) | null = null;
  /** Members that have just lost their support, all at once. */
  onRelease: ((s: Structure, members: readonly SandboxObject[]) => void) | null = null;
  readonly onChange: Array<() => void> = [];
  /** Called after every step for loads that are not contacts. */
  readonly loadSources: Array<(add: AddLoad) => void> = [];

  private readonly structures: Structure[] = [];
  private readonly owner = new Map<SandboxObject, Structure>();
  private readonly origins = new Map<SandboxObject, string>();
  private readonly byBody = new Map<PhysicsBody, SandboxObject>();
  private readonly engine: HavokImpulses;
  private readonly use: Utilisation = { total: 0, compression: 0, tension: 0, shear: 0 };
  private readonly scratch = new Vector3();
  private lastGone: { object: SandboxObject; name: string } | null = null;
  /** Half the links are read each step, which halves the cost. */
  private parity = 0;

  constructor(
    private readonly scene: Scene,
    private readonly world: PhysicsWorld,
    private readonly factory: ObjectFactory,
    private readonly destruction: DestructionSystem,
  ) {
    this.engine = (scene.getPhysicsEngine()!.getPhysicsPlugin() as unknown as { _hknp: HavokImpulses })._hknp;
    factory.onRemoved.push((o) => this.memberGone(o));
    factory.onRebuilt.push((o) => this.memberRebuilt(o));
    // Its weight or gravity may have changed.
    factory.onWake.push((o) => {
      const s = this.owner.get(o);
      if (s?.standing.has(o)) this.applyLoad(s, s.index.get(o)!);
      if (s) s.severed = true;
    });
    destruction.onSplit.push((parent, fragments) => {
      // The parent has just been removed, so its name comes from the note taken then.
      if (this.lastGone?.object === parent) for (const f of fragments) this.origins.set(f, this.lastGone.name);
    });
    destruction.onBlow = (o, deltaV) => this.struck(o, deltaV);
    world.onContact.add((ev) => this.contact(ev));
    world.onAfterStep.add((dt) => this.step(dt));
  }

  get all(): readonly Structure[] {
    return this.structures;
  }

  of(obj: SandboxObject): Structure | null {
    return this.owner.get(obj) ?? null;
  }

  isStanding(obj: SandboxObject): boolean {
    return this.owner.get(obj)?.standing.has(obj) ?? false;
  }

  /** Name of the structure an object belonged to when built, or was broken off from. Null for anything else. */
  originOf(obj: SandboxObject): string | null {
    return this.origins.get(obj) ?? null;
  }

  byName(name: string): Structure | null {
    return this.structures.find((s) => s.name === name) ?? null;
  }

  /** Removes everything that is or was part of a structure, rubble included. */
  demolish(name: string): void {
    for (const [o, from] of [...this.origins]) if (from === name) this.factory.remove(o);
  }

  /** Is it still joined to another member or to the ground? */
  isJoined(obj: SandboxObject): boolean {
    const s = this.owner.get(obj);
    return s !== undefined && (s.standing.has(obj) || s.joints[s.index.get(obj)!] > 0);
  }

  /** How close a standing member is to failing: 0 unloaded, 1 at the limit. Null when it is not part of a standing structure. */
  utilisation(obj: SandboxObject): number | null {
    const s = this.owner.get(obj);
    return s?.standing.has(obj) ? s.stress[s.index.get(obj)!] : null;
  }

  /** Joins members into a structure and works out how it carries its weight. */
  build(spec: StructureSpec): Structure {
    const built = spec.members.map(({ mesh }) => ({ position: mesh.position.clone(), rotation: mesh.rotationQuaternion?.clone() ?? Quaternion.Identity() }));
    const s = new Structure(spec.name, spec.members, findBonds(spec.members, spec.groundAt, spec.gussets ?? []), built);
    this.adopt(s);
    return this.found(s);
  }

  /** First analysis of a structure that has just been put in place. */
  private found(s: Structure): Structure {
    this.connect(s); // anything that touches neither the ground nor a neighbour falls
    s.solver.solve(CONFIG.structures.firstSolve);
    if (s.solver.settled) this.measure(s);
    this.changed();
    return s;
  }

  capture(): SavedStructures {
    const buildings = this.structures.map((s): SavedStructure => {
      const kept = s.members.filter((m) => this.owner.has(m));
      const index = new Map(kept.map((m, i) => [s.index.get(m)!, i]));
      return {
        name: s.name,
        members: kept.map((m) => {
          const { position: p, rotation: q } = s.built[s.index.get(m)!];
          return [m.id, p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.standing.has(m) ? 1 : 0];
        }),
        bonds: s.bonds.flatMap((b, i) => (s.whole[i] ? [packBond(b, index.get(b.a)!, b.b === GROUND ? GROUND : index.get(b.b)!)] : [])),
      };
    });
    const origins = new Map<string, number[]>();
    for (const [o, name] of this.origins) {
      const list = origins.get(name);
      if (list) list.push(o.id);
      else origins.set(name, [o.id]);
    }
    return { buildings, origins: [...origins] };
  }

  /** Puts saved structures back together. `objects` maps saved ids to the live objects, which must have been restored first. */
  restore(saved: SavedStructures, objects: ReadonlyMap<number, SandboxObject>): void {
    this.clear();
    for (const { name, members: list, bonds } of saved.buildings) {
      const members = list.map(([id]) => objects.get(id));
      // Without all of its members the bonds would point at the wrong ones.
      if (!members.every((m) => m !== undefined)) continue;
      const built = list.map((m) => ({ position: new Vector3(m[1], m[2], m[3]), rotation: new Quaternion(m[4], m[5], m[6], m[7]).normalize() }));
      const s = new Structure(name, members, bonds.map((b) => unpackBond(b, members)), built);
      const falling = new Set<number>();
      list.forEach((m, i) => {
        if (m[8]) return;
        falling.add(i);
        s.standing.delete(members[i]);
        s.solver.removeNode(i);
      });
      this.adopt(s);
      s.bonds.forEach((b, i) => {
        if (falling.has(b.a) && falling.has(b.b)) this.link(s, i);
        else if (falling.has(b.a) || falling.has(b.b)) this.breakBond(s, i);
      });
      this.found(s);
    }
    for (const [name, ids] of saved.origins) {
      for (const id of ids) {
        const o = objects.get(id);
        if (o) this.origins.set(o, name);
      }
    }
  }

  /** Forgets every structure. The members stay behind as ordinary objects. */
  clear(): void {
    for (const s of this.structures) {
      for (const l of s.links) l.constraint.dispose();
      for (const m of s.standing) this.factory.setAnchored(m, false);
    }
    this.structures.length = 0;
    this.owner.clear();
    this.origins.clear();
    this.byBody.clear();
    this.changed();
  }

  private adopt(s: Structure): void {
    this.structures.push(s);
    s.members.forEach((m, i) => {
      this.owner.set(m, s);
      this.origins.set(m, s.name);
      this.byBody.set(m.body, m);
      if (!s.standing.has(m)) return;
      this.factory.setAnchored(m, true);
      this.applyLoad(s, i);
    });
  }

  private applyLoad(s: Structure, i: number): void {
    const o = i * 6;
    const m = s.members[i];
    const g = this.world.gravity;
    const w = m.props.mass * m.props.gravityFactor;
    const l = s.live;
    for (let k = 0; k < 6; k++) s.applied[o + k] = l[o + k];
    s.solver.setLoad(i, l[o] + g.x * w, l[o + 1] + g.y * w, l[o + 2] + g.z * w, l[o + 3], l[o + 4], l[o + 5]);
    s.unjudged = true;
  }

  // --- loads ----------------------------------------------------------------

  private contact(ev: ContactEvent): void {
    if (this.structures.length === 0 || !ev.normal) return;
    const a = this.byBody.get(ev.a);
    const b = this.byBody.get(ev.b);
    if (a) this.push(a, ev.point ?? a.mesh.position, ev.normal, -ev.impulse);
    if (b) this.push(b, ev.point ?? b.mesh.position, ev.normal, ev.impulse);
  }

  /** Adds an impulse received during this step to a standing member's load. */
  private push(m: SandboxObject, point: Vector3, direction: Vector3, impulse: number): void {
    const s = this.owner.get(m);
    if (!s?.standing.has(m)) return;
    const o = s.index.get(m)! * 6;
    const p = m.mesh.position;
    const f = s.incoming;
    const [x, y, z] = [direction.x * impulse, direction.y * impulse, direction.z * impulse];
    const [rx, ry, rz] = [point.x - p.x, point.y - p.y, point.z - p.z];
    f[o] += x;
    f[o + 1] += y;
    f[o + 2] += z;
    f[o + 3] += ry * z - rz * y;
    f[o + 4] += rz * x - rx * z;
    f[o + 5] += rx * y - ry * x;
  }

  private gatherLoads(s: Structure, dt: number): void {
    const c = CONFIG.structures;
    const share = Math.min(1, dt / c.loadSmoothing);
    const { live, incoming, applied } = s;
    for (const m of s.standing) {
      const i = s.index.get(m)!;
      const o = i * 6;
      let change = 0;
      for (let k = 0; k < 6; k++) {
        live[o + k] += (incoming[o + k] / dt - live[o + k]) * share;
        change = Math.max(change, Math.abs(live[o + k] - applied[o + k]));
      }
      if (change > c.loadStep * m.props.mass) this.applyLoad(s, i);
    }
    incoming.fill(0);
  }

  // --- the step -------------------------------------------------------------

  private step(dt: number): void {
    if (this.structures.length === 0) return;
    if (this.structures.some((s) => s.standing.size > 0)) {
      const add: AddLoad = (body, point, force) => {
        const m = this.byBody.get(body);
        if (m) this.push(m, point, force, dt);
      };
      for (const source of this.loadSources) source(add);
    }
    this.parity ^= 1;
    for (const s of this.structures) {
      if (s.standing.size > 0) {
        this.gatherLoads(s, dt);
        if (s.severed) this.connect(s);
        if (!s.solver.settled) s.solver.solve(Math.ceil(CONFIG.structures.solveBudget / Math.max(1, s.solver.bondCount)));
        if (s.solver.settled && s.unjudged) this.judge(s);
      }
      if (s.links.length > 0) this.judgeLinks(s, dt);
    }
  }

  private get intensity(): number {
    return this.destruction.intensity;
  }

  private measure(s: Structure): void {
    s.stress.fill(0);
    for (let i = 0; i < s.bonds.length; i++) {
      if (!s.solver.bondAlive[i]) continue;
      const u = s.solver.utilisation(i, this.use).total;
      const { a, b } = s.bonds[i];
      if (u > s.stress[a]) s.stress[a] = u;
      if (b !== GROUND && u > s.stress[b]) s.stress[b] = u;
    }
  }

  /** Breaks the most overloaded bonds of a settled solution. The load they carried is redistributed in the next one. */
  private judge(s: Structure): void {
    s.unjudged = false;
    this.measure(s);
    const limit = 1 / Math.max(1e-6, this.intensity);
    let worst = 0;
    for (const u of s.stress) worst = Math.max(worst, u);
    if (this.intensity <= 0 || worst < limit) return;
    const from = Math.max(limit, worst * CONFIG.structures.failTogether);
    for (let i = 0; i < s.bonds.length; i++) {
      if (!s.solver.bondAlive[i]) continue;
      const u = s.solver.utilisation(i, this.use);
      if (u.total >= from) this.fail(s, i, u.compression >= limit);
    }
  }

  /** Reads the forces in the joints of falling sections and breaks those that are too high. */
  private judgeLinks(s: Structure, dt: number): void {
    const limit = CONFIG.structures.linkMargin / Math.max(1e-6, this.intensity);
    if (this.intensity <= 0) return;
    const broken: Array<{ bond: number; crushed: boolean }> = [];
    const f = this.scratch;
    const share = Math.min(1, (2 * dt) / CONFIG.structures.linkSmoothing);
    for (let k = this.parity; k < s.links.length; k += 2) {
      const { bond, constraint, load: l } = s.links[k];
      const id = (constraint as unknown as { _pluginData: unknown[] })._pluginData[0];
      const [, j, m] = this.engine.HP_Constraint_GetAppliedImpulses(id);
      const b = s.bonds[bond];
      const q = s.turned(b.a);
      // The engine gives the impulse on the second body, in world space; the beam formula wants the force on the first, along the patch.
      const along = (v: readonly [number, number, number], w: readonly [number, number, number]) => {
        f.set(v[0], v[1], v[2]).applyRotationQuaternionInPlace(q);
        return -(f.x * w[0] + f.y * w[1] + f.z * w[2]) / dt;
      };
      const patch = [b.normal, b.side1, b.side2];
      for (let i = 0; i < 6; i++) l[i] += (along(patch[i % 3], i < 3 ? j : m) - l[i]) * share;
      const u = patchUtilisation(b.width1, b.width2, b.strength, l[0], Math.hypot(l[1], l[2]), l[4], l[5], l[3], this.use);
      if (u.total > limit) broken.push({ bond, crushed: u.compression > limit });
    }
    for (const { bond, crushed } of broken) this.fail(s, bond, crushed);
  }

  /** A bond gives way. Squeezed too hard, the slighter of its members goes to pieces with it. */
  private fail(s: Structure, bond: number, crushed: boolean): void {
    if (!s.whole[bond]) return;
    const { a, b } = s.bonds[bond];
    const ma = s.members[a];
    const mb = b === GROUND ? null : s.members[b];
    const slighter = mb && primitiveVolume(mb.kind, mb.size) < primitiveVolume(ma.kind, ma.size) ? mb : ma;
    this.breakBond(s, bond);
    if (!this.factory.has(slighter)) return;
    const point = this.patchPoint(s, bond);
    const crush = crushed && structuralMaterial(slighter.materialId).brittle;
    if (crush) this.destruction.crush(slighter, point);
    this.onFailure?.({ kind: crush ? "crush" : "snap", point, member: slighter });
  }

  /** Where a bond's patch is now. */
  private patchPoint(s: Structure, bond: number): Vector3 {
    const { a, point } = s.bonds[bond];
    const m = s.members[a];
    const d = s.solver.arm(bond);
    return s.standing.has(m) ? new Vector3(...point) : d.applyRotationQuaternionInPlace(s.turned(a)).addInPlace(m.mesh.position);
  }

  private breakBond(s: Structure, bond: number): void {
    if (!s.whole[bond]) return;
    s.whole[bond] = 0;
    const { a, b } = s.bonds[bond];
    if (b !== GROUND) {
      s.joints[a]--;
      s.joints[b]--;
    }
    this.destruction.stats.bondsBroken++;
    if (s.solver.bondAlive[bond]) {
      s.solver.removeBond(bond);
      s.unjudged = true;
      s.severed = true;
    }
    const l = s.links.findIndex((link) => link.bond === bond);
    if (l >= 0) s.links.splice(l, 1)[0].constraint.dispose();
  }

  /** Releases every member that is no longer connected to the ground. */
  private connect(s: Structure): void {
    s.severed = false;
    const n = s.members.length;
    const near: number[][] = Array.from({ length: n }, () => []);
    const held = new Uint8Array(n);
    const queue: number[] = [];
    const hold = (i: number) => {
      if (held[i]) return;
      held[i] = 1;
      queue.push(i);
    };
    for (let i = 0; i < s.bonds.length; i++) {
      if (!s.whole[i]) continue;
      const { a, b } = s.bonds[i];
      if (b === GROUND) hold(a);
      else {
        near[a].push(b);
        near[b].push(a);
      }
    }
    for (const m of s.standing) if (m.props.isStatic) hold(s.index.get(m)!); // pinned by hand
    while (queue.length) for (const j of near[queue.pop()!]) hold(j);
    const loose = [...s.standing].filter((m) => !held[s.index.get(m)!]);
    if (loose.length) this.release(s, loose);
  }

  private release(s: Structure, loose: readonly SandboxObject[]): void {
    const free = new Set<number>();
    for (const m of loose) {
      const i = s.index.get(m)!;
      free.add(i);
      s.standing.delete(m);
      s.solver.removeNode(i);
      s.stress[i] = 0;
      this.factory.setAnchored(m, false);
    }
    for (let i = 0; i < s.bonds.length; i++) if (s.whole[i] && free.has(s.bonds[i].a)) this.link(s, i);
    s.unjudged = true;
    this.onRelease?.(s, loose);
  }

  private link(s: Structure, bond: number): void {
    const spec = s.bonds[bond];
    if (spec.b === GROUND) return;
    const [a, b] = [s.members[spec.a], s.members[spec.b]];
    const n = new Vector3(...spec.normal);
    const side = new Vector3(...spec.side1);
    const pivot = new Vector3(...spec.point);
    const local = (i: number, v: Vector3) => v.applyRotationQuaternion(s.built[i].rotation.conjugate());
    const constraint = new Physics6DoFConstraint(
      {
        pivotA: local(spec.a, pivot.subtract(s.built[spec.a].position)),
        pivotB: local(spec.b, pivot.subtract(s.built[spec.b].position)),
        axisA: local(spec.a, n),
        axisB: local(spec.b, n),
        perpAxisA: local(spec.a, side),
        perpAxisB: local(spec.b, side),
        collision: false,
      },
      LOCKED,
      this.scene,
    );
    a.body.addConstraint(b.body, constraint);
    s.links.push({ bond, constraint, load: new Float64Array(6) });
  }

  // --- things that happen to members ------------------------------------------

  /** A blow that changes a member's velocity by more than its joints bear knocks it out of the structure. */
  private struck(m: SandboxObject, deltaV: number): void {
    const s = this.owner.get(m);
    if (!s || deltaV * this.intensity < CONFIG.structures.knockSpeed) return;
    const standing = s.standing.has(m);
    this.detach(s, m);
    // Straight away, so that the blow moves it.
    if (standing && this.factory.has(m)) this.release(s, [m]);
  }

  private detach(s: Structure, m: SandboxObject): void {
    const i = s.index.get(m)!;
    for (let k = 0; k < s.bonds.length; k++) if (s.whole[k] && (s.bonds[k].a === i || s.bonds[k].b === i)) this.breakBond(s, k);
  }

  private memberGone(m: SandboxObject): void {
    const origin = this.origins.get(m);
    this.origins.delete(m);
    this.lastGone = origin === undefined ? null : { object: m, name: origin };
    const s = this.owner.get(m);
    if (!s) return;
    this.detach(s, m);
    if (s.standing.delete(m)) {
      s.solver.removeNode(s.index.get(m)!);
      s.severed = true;
      s.unjudged = true;
    }
    s.stress[s.index.get(m)!] = 0;
    this.owner.delete(m);
    this.byBody.delete(m.body);
    if (s.standing.size === 0 && s.links.length === 0) {
      const i = this.structures.indexOf(s);
      if (i >= 0) this.structures.splice(i, 1);
      this.changed();
    }
  }

  /** A change of material gives the member a new body: its joints go, unless it stands, when only its weight changes. */
  private memberRebuilt(m: SandboxObject): void {
    const s = this.owner.get(m);
    if (!s) return;
    for (const [body, o] of this.byBody) if (o === m) this.byBody.delete(body);
    this.byBody.set(m.body, m);
    if (s.standing.has(m)) this.applyLoad(s, s.index.get(m)!);
    else this.detach(s, m);
  }

  private changed(): void {
    for (const cb of this.onChange) cb();
  }
}
