import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsShapeCapsule } from "@babylonjs/core/Physics/v2/physicsShape";
import type { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import { ShapeCastResult } from "@babylonjs/core/Physics/shapeCastResult";
import type { Scene } from "@babylonjs/core/scene";
import { CONFIG } from "../core/config";
import type { BlastTarget } from "../effects/Explosions";
import type { WaterVolumes } from "../fluids/WaterVolumes";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import type { Mover } from "../structures/Settling";
import type { AddLoad } from "../structures/StructureSystem";
import { SimVehicle } from "./SimVehicle";
import { TUNING } from "./tuning";
import type { DriveInput, SavedVehicle, Vehicle, VehicleKind } from "./types";
import { VehicleModels } from "./VehicleModel";

/** How far above and below the requested height ground is looked for when placing a vehicle, m. */
const SEEK_UP = 1.5;
const SEEK_DOWN = 1.5;
/** Clear space left between the bodywork and someone getting out, m. */
const EXIT_GAP = 0.25;

/** Slower than this a vehicle disturbs nothing that rests on or beside it, m/s. */
const MOVING = 0.3;

const horizontal = (v: Vector3): Vector3 => new Vector3(v.x, 0, v.z);
const triple = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];

/**
 * All vehicles in the world: creating and removing them, who drives, and drawing them.
 * How one moves is in SimVehicle.
 *
 * A vehicle's node sits at the ground under its middle when at rest, so a position given to
 * spawn() is simply a point on the ground.
 */
export class VehicleSystem {
  readonly onRemoved: Array<(v: Vehicle) => void> = [];
  /** A tyre is sliding: vehicle, contact point, 0..1. The point is reused, so copy it to keep it. */
  onSkid: ((v: Vehicle, point: Vector3, slip: number) => void) | null = null;
  onLand: ((v: Vehicle, impactSpeed: number) => void) | null = null;
  onCastersChanged: (() => void) | null = null;
  /** Vehicles as an explosion sees them. Kept up to date: hand it to ExplosionSystem.extraTargets once. */
  readonly blastTargets: BlastTarget[] = [];
  readonly casters: AbstractMesh[] = [];
  /** Run at the start of every step, before the tyres are solved, so that they can hold against forces added here. */
  readonly beforeForces: Array<(dt: number) => void> = [];

  private readonly vehicles: SimVehicle[] = [];
  private readonly models: VehicleModels;
  private readonly input: DriveInput = { throttle: 0, steer: 0, handbrake: false };
  private readonly gravity = new Vector3();
  private current: SimVehicle | null = null;
  private nextId = 1;

  constructor(
    private readonly scene: Scene,
    private readonly world: PhysicsWorld,
    private readonly water: WaterVolumes,
  ) {
    this.models = new VehicleModels(scene);
    this.gravity.copyFrom(world.gravity);
    world.onBeforeStep.add((dt) => this.step(dt));
    world.onAfterStep.add(() => {
      for (const v of this.vehicles) v.capture();
    });
    water.onChange.push(() => this.wakeAll());
  }

  get all(): readonly SimVehicle[] {
    return this.vehicles;
  }

  get driver(): SimVehicle | null {
    return this.current;
  }

  /**
   * Puts a vehicle on the ground at `position`, facing `yaw`, tilted to the slope it stands on.
   * With no ground within reach it starts level in the air. Null at the vehicle limit.
   */
  spawn(kind: VehicleKind, position: Vector3, yaw: number, id?: number): Vehicle | null {
    const pose = this.groundPose(kind, position, yaw, SEEK_UP, SEEK_DOWN) ?? { position, rotation: Quaternion.RotationYawPitchRoll(yaw, 0, 0) };
    return this.create(kind, pose.position, pose.rotation, id);
  }

  remove(v: Vehicle): void {
    const i = this.vehicles.indexOf(v as SimVehicle);
    if (i === -1) return;
    const [gone] = this.vehicles.splice(i, 1);
    if (this.current === gone) this.current = null;
    this.blastTargets.splice(i, 1);
    for (const cb of this.onRemoved) cb(gone);
    gone.dispose();
    if (this.vehicles.length === 0) this.models.dispose();
    this.listCasters();
  }

  clear(): void {
    while (this.vehicles.length) this.remove(this.vehicles[this.vehicles.length - 1]);
  }

  byNodeName(name: string): Vehicle | null {
    return this.vehicles.find((v) => v.node.name === name) ?? null;
  }

  fromBody(body: PhysicsBody): Vehicle | null {
    return this.vehicles.find((v) => v.body === body) ?? null;
  }

  /** World position of the driver's eye. */
  seat(v: Vehicle): Vector3 {
    return new Vector3(...TUNING[v.kind].eye).applyRotationQuaternionInPlace(v.node.rotationQuaternion!).addInPlace(v.node.position);
  }

  /** The vehicle whose bodywork is closest to `p`, within `reach` metres. */
  nearest(p: Vector3, reach: number): Vehicle | null {
    let best: Vehicle | null = null;
    let least = reach;
    for (const v of this.vehicles) {
      const { half, centerY } = v.tuning.hull;
      const local = p.subtract(v.node.position).applyRotationQuaternionInPlace(Quaternion.Inverse(v.node.rotationQuaternion!));
      const d = Math.hypot(Math.max(0, Math.abs(local.x) - half[0]), Math.max(0, Math.abs(local.y - centerY) - half[1]), Math.max(0, Math.abs(local.z) - half[2]));
      if (d <= least) {
        least = d;
        best = v;
      }
    }
    return best;
  }

  /** Forces of all wheels on what they stand on, for the load analysis of bridges and floors. */
  wheelLoads(add: AddLoad): void {
    for (const v of this.vehicles) v.wheelLoads(add);
  }

  /** Boxes round the vehicles that are on the move. */
  movers(): Mover[] {
    const moving = this.vehicles.filter((v) => v.body.getLinearVelocity().lengthSquared() > MOVING * MOVING);
    return moving.map((v) => {
      const [x, y, z] = v.tuning.hull.half;
      const across = Math.hypot(x, z);
      return { position: v.node.position.add(new Vector3(0, v.tuning.hull.centerY, 0)), half: [across, y + v.tuning.hull.centerY / 2, across] };
    });
  }

  enter(v: Vehicle): void {
    const mine = this.vehicles.find((o) => o === v);
    if (!mine) return;
    this.current = mine;
    this.setInput({ throttle: 0, steer: 0, handbrake: false });
    mine.wake();
  }

  /**
   * Gets out. Returns where to stand (the centre of the player's capsule): beside the driver's
   * door, or failing that the other side, behind, in front, or on top. Null, still driving,
   * when there is no room anywhere, and when nobody was driving.
   */
  exit(): Vector3 | null {
    const v = this.current;
    if (!v) return null;
    const { capsuleHeight, capsuleRadius } = CONFIG.player;
    const { half, centerY } = v.tuning.hull;
    const q = v.node.rotationQuaternion!;
    const middle = new Vector3(0, centerY, 0).applyRotationQuaternionInPlace(q).addInPlace(v.node.position);
    const axes = [Vector3.Right(), Vector3.Up(), Vector3.Forward()].map((a) => a.applyRotationQuaternionInPlace(q));
    /** Half the hull's extent in a world direction, whichever way up it lies. */
    const extent = (dir: Vector3): number => axes.reduce((sum, a, i) => sum + Math.abs(Vector3.Dot(a, dir)) * half[i], 0);

    const height = middle.y - extent(Vector3.Up());
    const door = horizontal(Math.abs(axes[0].y) < 0.8 ? axes[0] : axes[1]).normalize();
    const ahead = Vector3.Cross(door, Vector3.Up());
    let spot: Vector3 | null = null;
    const capsule = new PhysicsShapeCapsule(new Vector3(0, capsuleRadius - capsuleHeight / 2, 0), new Vector3(0, capsuleHeight / 2 - capsuleRadius, 0), capsuleRadius, this.scene);
    for (const dir of [door.negate(), door, ahead.negate(), ahead]) {
      const out = middle.add(dir.scale(extent(dir) + capsuleRadius + EXIT_GAP));
      const top = new Vector3(out.x, Math.max(middle.y, height + 0.6) + capsuleHeight / 2, out.z);
      if (this.world.raycast(middle, out, v.body)) continue; // a wall between here and there
      spot = this.drop(capsule, top, new Vector3(out.x, height - 3, out.z));
      if (spot) break;
    }
    if (!spot) {
      const above = middle.add(new Vector3(0, extent(Vector3.Up()) + capsuleHeight / 2 + EXIT_GAP, 0));
      spot = this.drop(capsule, above, middle);
    }
    capsule.dispose();
    if (!spot) return null;
    this.current = null;
    return spot;
  }

  /** Controls of the driven vehicle, held until changed. The others stand on their brakes. */
  setInput(input: DriveInput): void {
    this.input.throttle = input.throttle;
    this.input.steer = input.steer;
    this.input.handbrake = input.handbrake;
  }

  /** Sets a stuck or overturned vehicle back on its wheels, just clear of the ground, same heading, stopped. */
  recover(v: Vehicle): void {
    const mine = this.vehicles.find((o) => o === v);
    if (!mine) return;
    const q = mine.node.rotationQuaternion!;
    let heading = horizontal(Vector3.Forward().applyRotationQuaternionInPlace(q));
    // Standing on its nose or tail: the way the roof or the floor faces is the way it was going.
    if (heading.length() < 0.2) heading = horizontal(Vector3.Up().applyRotationQuaternionInPlace(q));
    const yaw = Math.atan2(heading.x, heading.z);
    const from = mine.node.position;
    const ceiling = this.world.raycast(from.add(new Vector3(0, 0.5, 0)), from.add(new Vector3(0, 4, 0)), mine.body);
    const pose = this.groundPose(mine.kind, from, yaw, ceiling ? Math.max(0.5, ceiling.distance) : 4, 6, mine.body);
    const position = (pose?.position ?? from).add(new Vector3(0, 0.3, 0));
    mine.place(position, pose?.rotation ?? Quaternion.RotationYawPitchRoll(yaw, 0, 0));
  }

  capture(): SavedVehicle[] {
    return this.vehicles.map((v) => {
      const q = v.rotation;
      return {
        kind: v.kind,
        id: v.id,
        position: triple(v.position),
        rotation: [q.x, q.y, q.z, q.w],
        linearVelocity: triple(v.body.getLinearVelocity()),
        angularVelocity: triple(v.body.getAngularVelocity()),
      };
    });
  }

  restore(saved: readonly SavedVehicle[]): void {
    this.clear();
    for (const s of saved) {
      const v = this.create(s.kind, new Vector3(...s.position), new Quaternion(...s.rotation).normalize(), s.id);
      v?.body.setLinearVelocity(new Vector3(...s.linearVelocity));
      v?.body.setAngularVelocity(new Vector3(...s.angularVelocity));
    }
  }

  /** Start of a frame: every vehicle back on its simulated transform. */
  restoreTransforms(): void {
    for (const v of this.vehicles) v.restoreTransform();
  }

  /** Before rendering: chassis and wheels drawn `alpha` of the way from the previous step to the last one. */
  updateVisuals(alpha: number, _dt: number): void {
    for (const v of this.vehicles) v.draw(alpha);
  }

  private create(kind: VehicleKind, position: Vector3, rotation: Quaternion, id?: number): SimVehicle | null {
    if (this.vehicles.length >= CONFIG.vehicles.max) return null;
    const taken = id === undefined || this.vehicles.some((v) => v.id === id);
    const v = new SimVehicle(taken ? this.nextId : id, kind, this.scene, this.world, this.models, position, rotation);
    this.nextId = Math.max(this.nextId, v.id + 1);
    this.vehicles.push(v);
    const [x, y, z] = v.tuning.hull.half;
    this.blastTargets.push({ body: v.body, area: (4 * (x * y + y * z + z * x)) / 3 });
    v.draw(1);
    this.listCasters();
    return v;
  }

  private step(dt: number): void {
    if (this.vehicles.length === 0) return;
    if (!this.gravity.equals(this.world.gravity)) {
      this.gravity.copyFrom(this.world.gravity);
      this.wakeAll();
    }
    for (const cb of this.beforeForces) cb(dt);
    for (const v of this.vehicles) {
      v.remember();
      v.step(dt, v === this.current ? this.input : null, this.water.all, this.events);
    }
  }

  private readonly events = {
    skid: (v: Vehicle, point: Vector3, slip: number): void => this.onSkid?.(v, point, slip),
    land: (v: Vehicle, impactSpeed: number): void => this.onLand?.(v, impactSpeed),
  };

  wakeAll(): void {
    for (const v of this.vehicles) v.wake();
  }

  private listCasters(): void {
    this.casters.length = 0;
    for (const v of this.vehicles) this.casters.push(...v.meshes.casters);
    this.onCastersChanged?.();
  }

  /** Where a vehicle would stand near `at`: resting on the ground under its wheels and belly, tilted with it. Null over a void. */
  private groundPose(kind: VehicleKind, at: Vector3, yaw: number, up: number, down: number, ignore?: PhysicsBody): { position: Vector3; rotation: Quaternion } | null {
    const { axles, wheel } = TUNING[kind];
    const front = axles[0].z;
    const back = axles[axles.length - 1].z;
    const ahead = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const side = new Vector3(ahead.z, 0, -ahead.x);
    const probe = (x: number, z: number): Vector3 | null => {
      const p = at.add(side.scale(x)).addInPlace(ahead.scale(z));
      return this.world.raycast(p.add(new Vector3(0, up, 0)), p.add(new Vector3(0, -down, 0)), ignore)?.point ?? null;
    };
    const t = wheel.halfTrack;
    const corners = [probe(t, front), probe(-t, front), probe(t, back), probe(-t, back)];
    if (!corners.every((c) => c !== null)) return null;
    const [fr, fl, br, bl] = corners;
    const alongSlope = fr.add(fl).subtractInPlace(br).subtractInPlace(bl);
    const acrossSlope = fr.add(br).subtractInPlace(fl).subtractInPlace(bl);
    const normal = Vector3.Cross(alongSlope, acrossSlope).normalize();
    const right = Vector3.Cross(normal, alongSlope).normalize();
    const rotation = Quaternion.RotationQuaternionFromAxis(right, normal, Vector3.Cross(right, normal));
    // Raised until no probe, nor the ground under the middle, is above the plane of the wheels.
    const position = at.clone();
    let y = Number.NEGATIVE_INFINITY;
    for (const p of [...corners, probe(0, 0)]) {
      if (p) y = Math.max(y, p.y + ((p.x - at.x) * normal.x + (p.z - at.z) * normal.z) / normal.y);
    }
    position.y = y;
    return { position, rotation };
  }

  /** Lowers a standing player from `from` towards `to`. Returns where they come to rest, or null if they do not fit at the start. */
  private drop(capsule: PhysicsShapeCapsule, from: Vector3, to: Vector3): Vector3 | null {
    const own = new ShapeCastResult();
    const hit = new ShapeCastResult();
    const plugin = this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
    plugin.shapeCast({ shape: capsule, rotation: Quaternion.Identity(), startPosition: from, endPosition: to, shouldHitTriggers: false }, own, hit);
    if (!hit.hasHit) return from;
    if (hit.hitFraction <= 1e-4) return null;
    return Vector3.Lerp(from, to, hit.hitFraction).addInPlaceFromFloats(0, 0.03, 0);
  }
}
