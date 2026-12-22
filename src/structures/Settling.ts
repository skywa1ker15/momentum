import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { CONFIG } from "../core/config";
import type { ObjectFactory, SandboxObject } from "../objects/ObjectFactory";
import type { ContactEvent, PhysicsWorld } from "../physics/PhysicsWorld";

/** Half the size of an object's bounding box along each world axis. */
function halfExtents(o: SandboxObject, out: [number, number, number]): [number, number, number] {
  const q = o.mesh.rotationQuaternion;
  const [w, h, d] = o.kind === "sphere" ? [o.size.x, o.size.x, o.size.x] : o.kind === "cylinder" ? [o.size.x, o.size.y, o.size.x] : [o.size.x, o.size.y, o.size.z];
  if (!q) return [w / 2, h / 2, d / 2];
  const { x, y, z, w: s } = q;
  const row = (a: number, b: number, c: number) => (Math.abs(a) * w + Math.abs(b) * h + Math.abs(c) * d) / 2;
  out[0] = row(1 - 2 * (y * y + z * z), 2 * (x * y - s * z), 2 * (x * z + s * y));
  out[1] = row(2 * (x * y + s * z), 1 - 2 * (x * x + z * z), 2 * (y * z - s * x));
  out[2] = row(2 * (x * z - s * y), 2 * (y * z + s * x), 1 - 2 * (x * x + y * y));
  return out;
}

/** The hardest hit on a locked object in a step. */
interface Blow {
  /** Change of velocity it caused, m/s. */
  speed: number;
  other: PhysicsBody;
  otherMass: number;
  /** On the locked object, N s, as if nothing could move it. */
  impulse: Vector3;
  point: Vector3 | null;
}

/** Where an object was when it was last seen to have moved, and for how long it has stayed there, s. */
interface Spot {
  position: Vector3;
  rotation: Quaternion;
  time: number;
  /** When it came there, on the clock of this class, s. */
  at: number;
}

/** Something large on the move, such as a vehicle: a box around it, world space. */
export interface Mover {
  position: Vector3;
  half: readonly [number, number, number];
}

/**
 * Locks loose objects in place once they have come to rest, and lets them go again when
 * something disturbs them. The engine puts bodies to sleep by itself, but only whole piles
 * at a time: one stone still rocking keeps a thousand others awake.
 */
export class Settling {
  /** Off in environments without structures, which leave resting objects to the engine. */
  enabled = false;
  /** Asked every step for things that push rubble aside or carry it away. */
  movers: () => readonly Mover[] = () => [];
  private readonly locked = new Set<SandboxObject>();
  private readonly still = new Map<SandboxObject, Spot>();
  private readonly pushed = new Map<SandboxObject, Blow>();
  /** Objects that may start to move, whether let go here, by a building or by hand, and where they lay: should they shift, whatever leans on them is let go too. */
  private readonly watched = new Map<SandboxObject, Vector3>();
  private turn = 0;
  private clock = 0;

  constructor(
    world: PhysicsWorld,
    private readonly factory: ObjectFactory,
    /** Objects joined to something else are never locked. */
    private readonly isJoined: (o: SandboxObject) => boolean,
  ) {
    factory.onRemoved.push((o) => {
      for (const set of [this.locked, this.watched, this.still, this.pushed]) set.delete(o);
      this.freeAround(o);
    });
    factory.onWake.push((o) => {
      if (this.locked.has(o)) this.disturb(o);
      else if (this.enabled && !o.anchored && !o.props.isStatic) this.watch(o);
    });
    world.onContact.add((ev) => this.contact(ev));
    world.onAfterStep.add((dt) => this.step(dt));
  }

  get count(): number {
    return this.locked.size;
  }

  /** Lets a locked object move again, with whatever leans on it. Does nothing to others. */
  disturb(o: SandboxObject): void {
    if (!this.locked.has(o)) return;
    this.free(o);
    this.freeAround(o);
  }

  private free(o: SandboxObject): void {
    this.locked.delete(o);
    this.watch(o);
    this.factory.setAnchored(o, false);
  }

  private watch(o: SandboxObject): void {
    if (!this.watched.has(o)) this.watched.set(o, o.mesh.position.clone());
  }

  private contact(ev: ContactEvent): void {
    if (this.locked.size === 0) return;
    const a = this.factory.fromBody(ev.a);
    const b = this.factory.fromBody(ev.b);
    if (a && this.locked.has(a)) this.push(a, ev.b, b, ev, -1);
    if (b && this.locked.has(b)) this.push(b, ev.a, a, ev, 1);
  }

  /**
   * Records how hard something hit a locked object, measured on whichever of the two felt it less.
   * A loose object cannot hit harder than it came: the rest of what the engine reports is the weight
   * it carries, or the push that separates two stones that overlap, and would keep a heap boiling.
   */
  private push(o: SandboxObject, body: PhysicsBody, other: SandboxObject | null, ev: ContactEvent, sign: number): void {
    const otherMass = other ? other.props.mass : (body.getMassProperties().mass ?? 0);
    const impulse = ev.normal ? ev.normal.scale(sign * ev.impulse) : Vector3.Zero();
    let size = ev.impulse;
    if (other && ev.normal) {
      const most = otherMass * this.approach(other, ev.normal, sign) * (1 + CONFIG.structures.settling.bounce);
      if (most < size) {
        impulse.scaleInPlace(most / size);
        size = most;
      }
    }
    const speed = size / Math.max(o.props.mass, otherMass, 1e-3);
    if (speed <= (this.pushed.get(o)?.speed ?? CONFIG.structures.settling.blow)) return;
    this.pushed.set(o, { speed, other: body, otherMass, impulse, point: ev.point?.clone() ?? null });
  }

  /** Speed at which an object has been coming along a direction, from the way it has gone since it was last looked at, m/s. */
  private approach(o: SandboxObject, normal: Vector3, sign: number): number {
    const spot = this.still.get(o);
    if (!spot || this.clock <= spot.at) return 0;
    const p = o.mesh.position;
    const way = (p.x - spot.position.x) * normal.x + (p.y - spot.position.y) * normal.y + (p.z - spot.position.z) * normal.z;
    return Math.max(0, (way * sign) / (this.clock - spot.at));
  }

  /**
   * Splits a blow as if the object had been free all along: held still, it threw back all of
   * the momentum it should have shared. What pressed it down went into the ground either way.
   */
  private share(o: SandboxObject, { other, otherMass, impulse, point }: Blow): void {
    impulse.y = Math.max(0, impulse.y);
    const whole = o.props.mass + otherMass;
    o.body.applyImpulse(impulse.scale(o.props.mass / whole), point ?? o.mesh.position);
    if (!other.isDisposed && other.getMotionType() === PhysicsMotionType.DYNAMIC) other.applyImpulse(impulse.scale(otherMass / whole), point ?? other.transformNode.position);
  }

  private step(dt: number): void {
    if (!this.enabled) return;
    this.clock += dt;
    const c = CONFIG.structures.settling;
    for (const [o, blow] of this.pushed) {
      if (!this.locked.has(o)) continue;
      this.disturb(o);
      this.share(o, blow);
    }
    this.pushed.clear();
    if (this.locked.size > 0) {
      for (const m of this.movers()) this.freeBox(m.position, m.half);
      for (const [o, from] of this.watched) {
        if (Vector3.DistanceSquared(o.mesh.position, from) < c.shift ** 2) continue;
        this.watched.delete(o);
        this.freeAround(o);
      }
    }
    // A quarter of the objects is looked at each step.
    this.turn = (this.turn + 1) % 4;
    for (const o of this.factory.all) {
      if (o.id % 4 !== this.turn || o.anchored || o.props.isStatic) continue;
      const { position, rotationQuaternion } = o.mesh;
      const rotation = rotationQuaternion as Quaternion;
      const spot = this.still.get(o);
      // Judged by the way it has gone, not by its speed: stones in a heap tremble without getting anywhere.
      if (!spot || Vector3.DistanceSquared(position, spot.position) > c.drift ** 2 || Math.abs(Quaternion.Dot(rotation, spot.rotation)) < Math.cos(c.turn / 2)) {
        if (spot && spot.time > 0 && !this.watched.has(o)) this.watched.set(o, spot.position);
        this.still.set(o, { position: position.clone(), rotation: rotation.clone(), time: 0, at: this.clock });
        continue;
      }
      spot.time += dt * 4;
      if (spot.time < c.after || this.isJoined(o)) continue;
      this.still.delete(o);
      this.watched.delete(o);
      this.locked.add(o);
      this.factory.setAnchored(o, true);
    }
  }

  /** Frees locked objects that touch `o` from the side or from above: those below do not lean on it. */
  freeAround(o: SandboxObject): void {
    if (this.locked.size > 0) this.freeBox(o.mesh.position, halfExtents(o, [0, 0, 0]));
  }

  private freeBox(p: Vector3, mine: readonly [number, number, number]): void {
    const theirs: [number, number, number] = [0, 0, 0];
    const gap = CONFIG.structures.settling.reach;
    const [dx, dy, dz] = [mine[0] + gap, mine[1] + gap, mine[2] + gap];
    let touching: SandboxObject[] | null = null;
    for (const n of this.locked) {
      const q = n.mesh.position;
      const most = (n.size.x + n.size.y + n.size.z) / 2;
      const [ox, oy, oz] = [Math.abs(q.x - p.x) - dx, q.y - p.y, Math.abs(q.z - p.z) - dz];
      if (ox > most || oz > most || Math.abs(oy) - dy > most) continue;
      const h = halfExtents(n, theirs);
      if (ox < h[0] && oz < h[2] && oy < h[1] + dy && oy + h[1] > 0) (touching ??= []).push(n);
    }
    if (touching) for (const n of touching) this.free(n);
  }
}
