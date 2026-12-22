import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { CONFIG } from "../core/config";
import type { ObjectFactory, SandboxObject } from "../objects/ObjectFactory";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import type { DestructionSystem } from "../destruction/Destruction";

export interface BlastWave {
  center: Vector3;
  /** N s / m^2 at 1 m */
  strength: number;
  radius: number;
  startTime: number;
  /** Current radius of the pressure front, m. */
  front: number;
  readonly reached: Set<number>;
  /** Extra targets already reached. */
  readonly reachedBodies: Set<PhysicsBody>;
}

/** A body that is not a sandbox object but still feels blasts, such as a vehicle. */
export interface BlastTarget {
  body: PhysicsBody;
  /** Area it presents to a blast, m^2. */
  area: number;
}

/** Area an object presents to a blast, m^2 (orientation-averaged). */
export function presentedArea(obj: SandboxObject): number {
  const s = obj.size;
  switch (obj.kind) {
    case "sphere":
      return (Math.PI * s.x * s.x) / 4;
    case "cylinder":
      // mean of the side-on (d x h) and end-on (pi d^2 / 4) views, weighted 2:1
      return (2 * s.x * s.y + (Math.PI * s.x * s.x) / 4) / 3;
    default:
      return (s.x * s.y + s.y * s.z + s.z * s.x) / 3;
  }
}

/**
 * Impulse per unit area (N s / m^2) delivered by a blast at distance r:
 * inverse-square from the centre, tapering linearly to zero at the blast radius.
 */
export function blastImpulsePerArea(strength: number, radius: number, r: number): number {
  if (r >= radius) return 0;
  const rc = Math.max(r, CONFIG.explosion.minDistance);
  return (strength / (rc * rc)) * (1 - r / radius);
}

/**
 * Explosions as an expanding pressure front.
 *
 * Simulated: when the front reaches a body it receives an impulse J = i(r) * A along the
 * line from the blast centre, through the engine, where A is the area the body presents.
 * Light, large objects are thrown further than small dense ones. Bodies behind static
 * geometry are protected; bodies behind other objects get a reduced share. The same
 * impulse is reported to the destruction system, so blasts break things.
 * The flash, fire, smoke and shock ring drawn for a blast are visual only.
 */
export class ExplosionSystem {
  onDetonate: ((wave: BlastWave) => void) | null = null;
  /** A blast is about to push an object that is held still. */
  onStir: ((obj: SandboxObject) => void) | null = null;
  level: number = CONFIG.explosion.defaultLevel;
  readonly waves: BlastWave[] = [];
  /** Bodies outside the factory that blasts also push. Read afresh every step, so the owner may keep changing the list. */
  extraTargets: readonly BlastTarget[] = [];

  constructor(
    private readonly world: PhysicsWorld,
    private readonly factory: ObjectFactory,
    private readonly destruction: DestructionSystem | null,
  ) {
    world.onBeforeStep.add(() => this.advance());
  }

  get levelName(): string {
    return CONFIG.explosion.levels[this.level][0];
  }

  adjustLevel(steps: number): void {
    this.level = Math.min(CONFIG.explosion.levels.length - 1, Math.max(0, this.level + steps));
  }

  /** Starts a blast at `center`. Returns null when too many are already in progress. */
  detonate(center: Vector3, level: number = this.level): BlastWave | null {
    if (this.waves.length >= CONFIG.explosion.maxActiveWaves) return null;
    const levels = CONFIG.explosion.levels;
    const [, strength, radius] = levels[Math.min(levels.length - 1, Math.max(0, Math.round(level)))];
    const wave: BlastWave = { center: center.clone(), strength, radius, startTime: this.world.simTime, front: 0, reached: new Set(), reachedBodies: new Set() };
    this.waves.push(wave);
    this.onDetonate?.(wave);
    return wave;
  }

  clear(): void {
    this.waves.length = 0;
  }

  private advance(): void {
    if (this.waves.length === 0) return;
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const wave = this.waves[i];
      wave.front = (this.world.simTime - wave.startTime) * CONFIG.explosion.waveSpeed;
      // Snapshot: applying a blast can fracture objects, which changes the factory's set.
      for (const obj of [...this.factory.all]) {
        if (wave.reached.has(obj.id) || obj.props.isStatic) continue;
        const com = obj.body.getObjectCenterWorld();
        const r = Vector3.Distance(com, wave.center);
        if (r > wave.front || r > wave.radius) continue;
        wave.reached.add(obj.id);
        this.hit(wave, obj, com, r);
      }
      for (const target of this.extraTargets) {
        if (wave.reachedBodies.has(target.body)) continue;
        const com = centerOfMass(target.body);
        const r = Vector3.Distance(com, wave.center);
        if (r > wave.front || r > wave.radius) continue;
        wave.reachedBodies.add(target.body);
        const blow = this.blow(wave, target.body, target.area, com, r);
        if (blow) target.body.applyImpulse(blow.impulse, com);
      }
      if (wave.front >= wave.radius) this.waves.splice(i, 1);
    }
  }

  private hit(wave: BlastWave, obj: SandboxObject, com: Vector3, r: number): void {
    const blow = this.blow(wave, obj.body, presentedArea(obj), com, r);
    if (!blow) return;
    if (obj.anchored && blow.impulse.length() > CONFIG.explosion.stirSpeed * obj.props.mass) this.onStir?.(obj);
    // Judged first: a member knocked out of a structure is only then free to be thrown.
    this.destruction?.registerImpact(obj, blow.impulse.length(), blow.point, 10);
    obj.body.applyImpulse(blow.impulse, com);
  }

  /** Impulse the blast gives a body, away from its centre, and where it strikes. Null if the body is sheltered. */
  private blow(wave: BlastWave, body: PhysicsBody, area: number, com: Vector3, r: number): { impulse: Vector3; point: Vector3 } | null {
    let impulse = blastImpulsePerArea(wave.strength, wave.radius, r) * area;
    if (impulse <= 0) return null;
    const dir = r > 1e-3 ? com.subtract(wave.center).scaleInPlace(1 / r) : Vector3.Up();

    // Line of sight from the blast centre
    const hit = this.world.raycast(wave.center, com);
    if (hit && hit.body !== body) {
      const loose = this.factory.fromBody(hit.body) !== null || this.extraTargets.some((t) => t.body === hit.body);
      if (!loose) return null; // behind a wall or the floor
      impulse *= CONFIG.explosion.shieldedFactor;
    }
    return { impulse: dir.scale(impulse), point: hit && hit.body === body ? hit.point : com };
  }
}

/** World position of a body's centre of mass, wherever its node's origin is. */
function centerOfMass(body: PhysicsBody): Vector3 {
  const node = body.transformNode;
  const local = body.getMassProperties().centerOfMass ?? Vector3.Zero();
  return local.applyRotationQuaternion(node.rotationQuaternion ?? Quaternion.FromEulerVector(node.rotation)).addInPlace(node.position);
}
