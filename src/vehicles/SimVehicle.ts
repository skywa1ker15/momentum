import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { PhysicsMotionType, PhysicsPrestepType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { PhysicsShape } from "@babylonjs/core/Physics/v2/physicsShape";
import type { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import type { Scene } from "@babylonjs/core/scene";
import { CONFIG } from "../core/config";
import type { WaterVolume } from "../fluids/WaterVolumes";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { RigidState } from "./RigidState";
import { DRIVE, TUNING, type AxleTuning, type VehicleTuning } from "./tuning";
import type { DriveInput, Vehicle, VehicleKind } from "./types";
import { createChassisShape, type VehicleMeshes, type VehicleModels } from "./VehicleModel";

const PARKED: DriveInput = { throttle: 0, steer: 0, handbrake: true };
/** Slip speed at which a tyre counts as sliding flat out, m/s. */
const FULL_SLIP = 7;

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

interface Wheel {
  readonly axle: AxleTuning;
  readonly mount: Triple;
  /** N/m and N at rest. */
  readonly spring: number;
  readonly restLoad: number;
  /** Height of the wheel's centre above its rest position, m, now and one step ago. */
  lift: number;
  prevLift: number;
  /** Rolling angle, radians, and its rate. */
  angle: number;
  prevAngle: number;
  rate: number;

  // This step's contact
  grounded: boolean;
  compression: number;
  ground: PhysicsBody | null;
  /** Dynamic body under the wheel, which feels the opposite of every force on it. */
  groundState: RigidState | null;
  readonly point: Vector3;
  readonly normal: Vector3;
  readonly along: Vector3;
  readonly across: Vector3;
  /** Velocity of the chassis at the contact, relative to the ground, along and across the wheel. */
  slipAlong: number;
  slipAcross: number;
  /** Impulses this step, N s. */
  load: number;
  drive: number;
  brake: number;
  side: number;
  /** Limits on the last two. */
  brakeLimit: number;
  sideLimit: number;
  grip: number;
  locked: boolean;
  /** Along and across mobility of the contact, 1/kg. */
  easeAlong: number;
  easeAcross: number;
  /** Engine force asked for, relative to what the tyre could pass on. */
  overdrive: number;
}
type Triple = readonly [number, number, number];

export interface VehicleEvents {
  skid(v: SimVehicle, point: Vector3, slip: number): void;
  land(v: SimVehicle, impactSpeed: number): void;
}

/**
 * One vehicle: a rigid Havok body held up by a ray per wheel.
 *
 * Each step the forces are worked out here and handed to Havok as impulses:
 *  - suspension: spring, damper and anti-roll bar along the ground's normal, never pulling;
 *  - tyres: along the wheel the engine and brakes, across it a grip that builds with the slip
 *    angle and fades once sliding. Together they cannot exceed friction x load (the friction
 *    circle), so a spinning or locked wheel gives up its hold sideways;
 *  - air drag, and water where there is any.
 * The tyre forces are solved together, against the velocity the body is about to have with
 * gravity included. That is what lets a parked vehicle stand on a slope without creeping.
 */
export class SimVehicle implements Vehicle {
  readonly name: string;
  readonly node: TransformNode;
  readonly body: PhysicsBody;
  readonly tuning: VehicleTuning;
  readonly state = new RigidState();
  readonly meshes: VehicleMeshes;

  speed = 0;
  wheelsOnGround = 0;
  airTime = 0;
  rpm = 0;
  slip = 0;
  /** 0..1: how hard the engine is pulling, for the sound. */
  load = 0;
  /** Lets the parked wheels roll, so that a winch can pull the vehicle in. */
  released = false;
  /** A rope is tied to it, so it must stay awake. */
  tethered = false;
  asleep = false;

  private readonly shapes: PhysicsShape[];
  private readonly wheels: Wheel[] = [];
  /** Length of the last step, s. */
  private lastStep = 1 / 60;
  private steer = 0;
  private prevSteer = 0;
  private gear = 0;
  private braking = false;
  private stillTime = 0;
  private readonly prevPosition = new Vector3();
  private readonly prevRotation = new Quaternion();
  /** The simulated transform after the last step; the node may be drawn between two. */
  readonly position = new Vector3();
  readonly rotation = new Quaternion();
  private readonly scratch = new Vector3();
  private readonly scratch2 = new Vector3();

  constructor(
    readonly id: number,
    readonly kind: VehicleKind,
    private readonly scene: Scene,
    private readonly world: PhysicsWorld,
    models: VehicleModels,
    position: Vector3,
    rotation: Quaternion,
  ) {
    const t = TUNING[kind];
    this.tuning = t;
    this.name = t.name;
    this.node = new TransformNode(`vehicle-${id}`, scene);
    this.node.metadata = { vehicleId: id };
    this.node.position.copyFrom(position);
    this.node.rotationQuaternion = rotation.clone();
    this.node.computeWorldMatrix(true);

    const { shape, children } = createChassisShape(kind, scene);
    this.shapes = [shape, ...children];
    this.body = new PhysicsBody(this.node, PhysicsMotionType.DYNAMIC, false, scene);
    this.body.shape = shape;
    const [w, h, l] = t.inertiaBox;
    this.body.setMassProperties({
      mass: t.mass,
      centerOfMass: new Vector3(0, t.comHeight, t.axles.reduce((z, a) => z + a.load * a.z, 0)),
      inertia: new Vector3((h * h + l * l) / 12, (w * w + l * l) / 12, (w * w + h * h) / 12), // per unit mass, as Havok keeps it
      inertiaOrientation: Quaternion.Identity(),
    });
    this.body.setLinearDamping(0);
    this.body.setAngularDamping(0);
    this.body.setCollisionCallbackEnabled(true);
    this.state.bind(this.body);

    const omega = 2 * Math.PI * t.suspension.frequency;
    for (const axle of t.axles) {
      const mass = (t.mass * axle.load) / 2;
      for (const side of [1, -1]) {
        this.wheels.push({
          axle,
          mount: [side * t.wheel.halfTrack, t.wheel.radius, axle.z],
          spring: mass * omega * omega,
          restLoad: mass * Math.abs(CONFIG.physics.gravity),
          lift: 0,
          prevLift: 0,
          angle: 0,
          prevAngle: 0,
          rate: 0,
          grounded: false,
          compression: 0,
          ground: null,
          groundState: null,
          point: new Vector3(),
          normal: new Vector3(),
          along: new Vector3(),
          across: new Vector3(),
          slipAlong: 0,
          slipAcross: 0,
          load: 0,
          drive: 0,
          brake: 0,
          side: 0,
          brakeLimit: 0,
          sideLimit: 0,
          grip: 0,
          locked: false,
          easeAlong: 0,
          easeAcross: 0,
          overdrive: 0,
        });
      }
    }
    this.meshes = models.build(kind, this.node);
    this.snap();
  }

  /** How far the springs are pressed in at rest on level ground, m. */
  private get sag(): number {
    return Math.abs(CONFIG.physics.gravity) / (2 * Math.PI * this.tuning.suspension.frequency) ** 2;
  }

  wake(): void {
    this.stillTime = 0;
    this.asleep = false;
    this.body.applyImpulse(Vector3.ZeroReadOnly as Vector3, this.node.position);
  }

  /** Moves the vehicle in one go, at rest unless velocities are set afterwards. */
  place(position: Vector3, rotation: Quaternion): void {
    this.node.position.copyFrom(position);
    this.node.rotationQuaternion!.copyFrom(rotation);
    this.node.computeWorldMatrix(true);
    this.body.setPrestepType(PhysicsPrestepType.TELEPORT);
    this.plugin.setPhysicsBodyTransformation(this.body, this.node);
    this.body.setPrestepType(PhysicsPrestepType.DISABLED);
    this.body.setLinearVelocity(Vector3.Zero());
    this.body.setAngularVelocity(Vector3.Zero());
    this.speed = 0;
    this.steer = 0;
    this.airTime = 0;
    this.wake();
    this.snap();
  }

  dispose(): void {
    this.body.dispose();
    for (const s of this.shapes) s.dispose();
    this.node.dispose(); // takes the meshes with it
  }

  // --- simulation --------------------------------------------------------------------------

  /** Applies one step's forces. `input` is null for a vehicle nobody is driving. */
  step(dt: number, input: DriveInput | null, water: readonly WaterVolume[], events: VehicleEvents): void {
    if (this.asleep) {
      if (input === null && !this.released && this.dormant) return;
      this.wake();
    }
    this.lastStep = dt;
    const s = this.state.read();
    const command = input ?? PARKED;
    this.speed = Vector3.Dot(s.velocity, s.forward);
    this.turnWheels(dt, command.steer);
    this.applyWater(dt, water);
    this.applyAir(dt, command);
    const fallSpeed = this.findGround(dt);
    this.applySuspension(dt);
    this.planDrive(dt, input);
    s.velocity.addInPlace(this.world.gravity.scaleToRef(DRIVE.gravityShare * dt, this.scratch)); // what Havok is about to add
    this.solveTyres();
    s.flush();
    for (const w of this.wheels) w.groundState?.flush();
    this.roll(dt, command);
    this.report(dt, fallSpeed, events);
    this.rest(dt, input);
  }

  /** Reports the force of each wheel on whatever it stands on, as of the last step it was driven in. */
  wheelLoads(add: (body: PhysicsBody, point: Vector3, force: Vector3) => void): void {
    for (const w of this.wheels) if (w.ground && w.load > 0) add(w.ground, w.point, w.normal.scale(-w.load / this.lastStep));
  }

  private turnWheels(dt: number, input: number): void {
    const t = this.tuning;
    const s = this.state;
    const front = t.axles[0];
    const base = front.z - t.axles[t.axles.length - 1].z;
    const v = Math.abs(this.speed);
    // Turning tighter than the tyres can hold only scrubs speed off, so at speed the lock is
    // held to the angle that uses all the grip. In a slide it opens on the side the car is
    // sliding towards, which leaves room to steer into it.
    const limit = Math.atan((base * t.tyre.front * 9.81) / Math.max(v * v, 0.1)) + t.tyre.peakSlip * 0.7;
    s.velocityAt(s.toWorld(0, 0, front.z, this.scratch), this.scratch2);
    const drift = this.speed > DRIVE.slipSpeed ? Math.atan2(Vector3.Dot(this.scratch2, s.right), this.speed) : 0;
    const right = Math.min(t.steer.maxAngle, limit + Math.max(0, drift));
    const left = Math.min(t.steer.maxAngle, limit + Math.max(0, -drift));
    const target = clamp(input, -1, 1) * (input > 0 ? right : left);
    const step = t.steer.rate * dt;
    this.steer += clamp(target - this.steer, -step, step);
  }

  /** Buoyancy and drag at the four corners of the hull, so that a half-sunk vehicle settles level. */
  private applyWater(dt: number, water: readonly WaterVolume[]): void {
    if (water.length === 0) return;
    const s = this.state;
    const { hull, buoyancy, waterDragArea } = this.tuning;
    const [hx, hy, hz] = hull.half;
    let submerged = 0;
    for (const w of water) {
      const surface = w.position.y + w.halfExtents.y;
      const floor = w.position.y - w.halfExtents.y;
      for (const sx of [-0.7, 0.7]) {
        for (const sz of [-0.7, 0.7]) {
          const p = s.toWorld(sx * hx, hull.centerY, sz * hz, this.scratch);
          if (Math.abs(p.x - w.position.x) > w.halfExtents.x || Math.abs(p.z - w.position.z) > w.halfExtents.z) continue;
          const depth = surface - (p.y - hy);
          if (depth <= 0 || p.y + hy < floor) continue;
          const share = Math.min(1, depth / (2 * hy)) / 4;
          submerged += share;
          // The displaced water's weight, from its density relative to fresh water.
          const lift = (this.tuning.mass * buoyancy * share * w.density) / CONFIG.water.density;
          p.y += Math.min(0, depth / 2 - hy); // middle of the part under water
          s.push(this.world.gravity, -lift * dt, p);
        }
      }
    }
    if (submerged === 0) return;
    const speed = s.velocity.length();
    if (speed > 1e-4) {
      const drag = 0.5 * CONFIG.water.density * waterDragArea * speed * submerged * dt; // per m/s; can stop the body, not reverse it
      s.push(s.velocity.scaleToRef(1, this.scratch), -Math.min(drag, this.tuning.mass), s.center);
    }
    this.dampSpin(Math.min(1, CONFIG.water.angularDrag * submerged * dt));
  }

  /** Takes away the given share of the body's spin. */
  private dampSpin(share: number): void {
    const s = this.state;
    for (const axis of ["right", "up", "forward"] as const) s.accelerateSpin(axis, -share * Vector3.Dot(s.spin, s[axis]), 1);
  }

  private applyAir(dt: number, input: DriveInput): void {
    const s = this.state;
    const speed = s.velocity.length();
    if (speed > 1e-3) {
      const drag = 0.5 * DRIVE.airDensity * this.tuning.dragArea * speed * dt;
      s.push(s.velocity.scaleToRef(1, this.scratch), -Math.min(drag, this.tuning.mass), s.center);
    }
    if (this.airTime < DRIVE.minAirTime || this.wheelsOnGround > 0) return;
    // Off the ground: speeding the wheels up lifts the nose, slowing them drops it.
    s.accelerateSpin("right", -DRIVE.airPitch * input.throttle, dt);
    s.accelerateSpin("up", DRIVE.airYaw * input.steer, dt);
    this.dampSpin(DRIVE.airSpinDrag * dt);
  }

  /** Casts the wheels' rays. Returns the greatest speed at which a wheel is moving into the ground. */
  private findGround(dt: number): number {
    const t = this.tuning;
    const s = this.state;
    const { travel } = t.suspension;
    const from = this.scratch;
    const to = this.scratch2;
    let closing = 0;
    this.wheelsOnGround = 0;
    for (const w of this.wheels) {
      // From well inside the bodywork down to the tread of a fully extended wheel.
      const top = w.mount[1] + travel;
      s.toWorld(w.mount[0], top, w.mount[2], from);
      s.toWorld(w.mount[0], -this.sag, w.mount[2], to);
      const hit = this.world.raycast(from, to, this.body);
      const cosine = hit ? Vector3.Dot(hit.normal, s.up) : 0;
      w.grounded = hit !== null && cosine > DRIVE.minGroundCosine;
      w.load = w.drive = w.brake = w.side = 0;
      if (!hit || !w.grounded) {
        w.ground = null;
        w.groundState = null;
        w.compression = 0;
        w.lift = Math.max(-this.sag, w.lift - 3 * dt); // the wheel drops as the spring extends
        continue;
      }
      this.wheelsOnGround++;
      w.point.copyFrom(hit.point);
      w.normal.copyFrom(hit.normal);
      const moves = hit.body.getMotionType() === PhysicsMotionType.DYNAMIC;
      if (w.ground !== hit.body || moves !== (w.groundState !== null)) {
        w.ground = hit.body;
        w.groundState = moves ? new RigidState().bind(hit.body) : null;
      }
      w.groundState?.read();
      // Compression from the fully extended wheel; at rest it equals the sag.
      w.compression = Math.min(travel, this.sag + top - hit.distance);
      w.lift = w.compression - this.sag;

      const angle = w.axle.steered ? this.steer : 0;
      const ahead = s.forward.scaleToRef(Math.cos(angle), w.along).addInPlace(s.right.scaleToRef(Math.sin(angle), w.across));
      Vector3.CrossToRef(w.normal, ahead, w.across).normalize();
      Vector3.CrossToRef(w.across, w.normal, w.along);
      const v = this.slipVelocity(w);
      w.slipAlong = Vector3.Dot(v, w.along);
      w.slipAcross = Vector3.Dot(v, w.across);
      closing = Math.max(closing, -Vector3.Dot(v, w.normal));
    }
    return closing;
  }

  /** Velocity of the chassis relative to the ground at a wheel's contact. */
  private slipVelocity(w: Wheel): Vector3 {
    const v = this.state.velocityAt(w.point, this.scratch);
    if (w.groundState) v.subtractInPlace(w.groundState.velocityAt(w.point, this.scratch2));
    return v;
  }

  /** Equal and opposite impulses on the chassis and on whatever the wheel stands on. */
  private exchange(w: Wheel, dir: Vector3, impulse: number): void {
    this.state.push(dir, impulse, w.point);
    w.groundState?.push(dir, -impulse, w.point);
  }

  private applySuspension(dt: number): void {
    const { suspension: t } = this.tuning;
    const stop = t.travel * 0.75;
    const omega = 2 * Math.PI * t.frequency;
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i];
      if (!w.grounded) continue;
      const x = w.compression;
      let force = w.spring * x;
      const closing = -Vector3.Dot(this.slipVelocity(w), w.normal);
      // The rubber stop at the end of the travel gives little back, or a hard landing would bounce.
      if (x > stop) force += w.spring * (DRIVE.bumpStop - 1) * (x - stop) * (closing > 0 ? 1 : 0.2);
      force += 2 * (closing > 0 ? t.bump : t.rebound) * (w.spring / omega) * closing;
      const other = this.wheels[i ^ 1]; // the wheel at the other end of the axle
      force += t.antiRoll * w.spring * (x - other.compression);
      w.load = clamp(force, 0, t.maxLoad * w.restLoad) * dt;
    }
    // Applied after all are known, so that the first wheel's push does not alter the second's damper.
    for (const w of this.wheels) if (w.load > 0) this.exchange(w, w.normal, w.load);
  }

  /** Decides what each wheel is asked to do: engine force, brakes, or locked. */
  private planDrive(dt: number, input: DriveInput | null): void {
    const { engine, brake, tyre, mass } = this.tuning;
    const v = this.speed;
    const throttle = input ? clamp(input.throttle, -1, 1) : 0;
    const against = throttle * v < 0 && Math.abs(v) > DRIVE.reverseBelow;
    // Off the pedals and all but stopped: hold still, as a driver's foot would.
    const hold = input ? throttle === 0 && Math.abs(v) < DRIVE.reverseBelow && !this.released : !this.released;
    this.braking = against || (hold && input !== null) || (input?.handbrake ?? false);

    const top = throttle >= 0 ? engine.topSpeed : engine.reverseSpeed;
    const fade = clamp((1 - Math.abs(v) / top) * 6, 0, 1); // runs out of revs over the last sixth
    const force = against || hold ? 0 : throttle * Math.min(engine.force, engine.power / Math.max(1, Math.abs(v))) * fade;
    this.load += ((force === 0 ? 0 : Math.abs(throttle)) - this.load) * Math.min(1, 8 * dt);
    const coasting = !this.released && (throttle === 0 || fade === 0);
    const slowing = (against ? brake * Math.abs(throttle) : coasting ? engine.engineBrake : 0) * mass * dt;

    // Stability control: once the tail steps out, braking the front wheel on the outside of the
    // slide turns the nose back towards where the vehicle is going. The handbrake switches it off.
    const s = this.state;
    const angle = v > DRIVE.slipSpeed ? Math.atan2(Vector3.Dot(s.velocity, s.right), v) : 0;
    const slide = input?.handbrake ? 0 : Math.sign(angle) * Math.max(0, Math.abs(angle) - DRIVE.stabilityFrom);

    let pull = 0;
    let weight = 0;
    for (const w of this.wheels) {
      w.locked = hold || ((input?.handbrake ?? false) && w.axle.handbrake);
      weight += w.load;
      if (!w.locked) pull += w.load * w.axle.drive;
    }
    for (const w of this.wheels) {
      if (!w.grounded) continue;
      const relative = w.load / (w.restLoad * dt);
      const mu = (w.axle.steered ? tyre.front : tyre.rear) * clamp(1 - tyre.loadSensitivity * (relative - 1), 0.6, 1.1);
      w.grip = mu * w.load;
      const wanted = pull > 0 && !w.locked ? (force * dt * w.load * w.axle.drive) / pull : 0;
      const x = Math.abs(Math.atan2(w.slipAcross, Math.abs(w.slipAlong))) / tyre.peakSlip;
      // Traction control: the more of its grip a tyre is using sideways, the less the engine gets.
      const most = w.grip * DRIVE.tractionLimit * (w.axle.steered ? 1 : 1 - DRIVE.tractionCut * Math.min(1, x));
      w.overdrive = most > 0 ? Math.abs(wanted) / most : 0;
      w.drive = clamp(wanted, -most, most);
      const correction = w.axle.steered && w.mount[0] * slide > 0 ? Math.min(1, Math.abs(slide) / DRIVE.stabilityFull) * w.grip : 0;
      w.brakeLimit = weight > 0 ? Math.min((slowing * w.load) / weight + correction, w.grip * DRIVE.brakeLimit) : 0;

      // Sideways grip against slip angle: rises to its peak, then fades to the sliding value.
      const curve = x < 1 ? x * (2 - x) : 1 - (1 - tyre.sliding) * Math.min(1, (x - 1) / 3);
      // A slip angle means nothing at a crawl, where the tyre simply holds.
      const crawl = clamp((DRIVE.slipSpeed - Math.hypot(w.slipAlong, w.slipAcross)) / (DRIVE.slipSpeed - DRIVE.stickSpeed), 0, 1);
      const spare = Math.sqrt(Math.max(0, w.grip * w.grip - Math.max(Math.abs(w.drive), w.brakeLimit) ** 2));
      w.sideLimit = Math.min(spare, w.grip * Math.max(curve, crawl));
      if (w.locked && Math.hypot(w.slipAlong, w.slipAcross) > DRIVE.slipSpeed) w.grip *= tyre.sliding;

      w.easeAlong = this.state.mobility(w.point, w.along) + (w.groundState?.mobility(w.point, w.along) ?? 0);
      w.easeAcross = this.state.mobility(w.point, w.across) + (w.groundState?.mobility(w.point, w.across) ?? 0);
      this.exchange(w, w.along, w.drive);
    }
  }

  /** Finds the friction impulses that would stop the tyres slipping, within what each can give (projected Gauss-Seidel). */
  private solveTyres(): void {
    for (let pass = 0; pass < DRIVE.solverPasses; pass++) {
      for (const w of this.wheels) {
        if (w.load === 0) continue;
        const v = this.slipVelocity(w);
        const along = Vector3.Dot(v, w.along);
        const across = Vector3.Dot(v, w.across);
        let brake = w.brake - along / w.easeAlong;
        let side = w.side - across / w.easeAcross;
        if (w.locked) {
          // A locked tyre has no direction of its own: its friction points against the slide.
          const total = Math.hypot(brake, side);
          if (total > w.grip) {
            brake *= w.grip / total;
            side *= w.grip / total;
          }
        } else {
          brake = clamp(brake, -w.brakeLimit, w.brakeLimit);
          side = clamp(side, -w.sideLimit, w.sideLimit);
        }
        this.exchange(w, w.along, brake - w.brake);
        this.exchange(w, w.across, side - w.side);
        w.brake = brake;
        w.side = side;
      }
    }
  }

  // --- what the rest of the game sees --------------------------------------------------------

  /** Turns the wheels and the engine. For the eye and ear only: neither feeds back into the forces. */
  private roll(dt: number, input: DriveInput): void {
    const { engine, wheel } = this.tuning;
    const ease = 1 - Math.exp(-10 * dt);
    let driven = 0;
    let turning = 0;
    for (const w of this.wheels) {
      let target = w.rate;
      if (w.locked) target = 0;
      else if (w.grounded) target = (w.slipAlong + Math.sign(w.drive) * clamp((w.overdrive - 1) * 9, 0, 12)) / wheel.radius;
      else if (w.axle.drive > 0) target = (engine.topSpeed * 0.8 * input.throttle) / wheel.radius;
      w.rate = w.grounded || w.locked ? target : w.rate + (target - w.rate) * ease * 0.3;
      w.angle += w.rate * dt;
      if (w.axle.drive > 0) {
        driven++;
        turning += Math.abs(w.rate) * wheel.radius;
      }
    }
    const fraction = turning / driven / engine.topSpeed;
    const gears = engine.gears;
    while (this.gear < gears.length - 1 && fraction > gears[this.gear]) this.gear++;
    while (this.gear > 0 && fraction < gears[this.gear - 1] * 0.8) this.gear--;
    // The clutch slips when pulling away, so the engine never drops below what the throttle asks.
    const revs = clamp(Math.max(fraction / gears[this.gear], 0.35 * Math.abs(input.throttle)), 0, 1);
    this.rpm += (0.15 + 0.85 * revs - this.rpm) * ease;
  }

  private report(dt: number, fallSpeed: number, events: VehicleEvents): void {
    const peak = this.tuning.tyre.peakSlip;
    let worst = 0;
    for (const w of this.wheels) {
      if (!w.grounded) continue;
      const sliding = w.locked ? Math.hypot(w.slipAlong, w.slipAcross) : Math.max(0, Math.abs(w.slipAcross) - Math.abs(w.slipAlong) * Math.tan(peak) - 0.3);
      const spinning = w.load > 0 ? clamp((w.overdrive - 1) * 5, 0, 6) : 0;
      const slip = Math.min(1, Math.max(sliding, spinning) / FULL_SLIP);
      if (slip > 0.15) events.skid(this, w.point, slip);
      worst = Math.max(worst, slip);
    }
    this.slip += (worst - this.slip) * Math.min(1, 12 * dt);
    if (this.wheelsOnGround === 0) {
      this.airTime += dt;
      return;
    }
    if (this.airTime > DRIVE.minAirTime) events.land(this, Math.max(0, fallSpeed));
    this.airTime = 0;
  }

  /** Lets a parked vehicle that has settled on solid ground drop out of the simulation until something touches it. */
  private rest(dt: number, input: DriveInput | null): void {
    const s = this.state;
    const still =
      input === null && !this.tethered && s.velocity.length() < DRIVE.sleepSpeed && s.spin.length() < DRIVE.sleepSpeed && this.wheels.every((w) => w.grounded && w.groundState === null);
    this.stillTime = still ? this.stillTime + dt : 0;
    if (this.stillTime < DRIVE.sleepAfter) return;
    this.body.setLinearVelocity(Vector3.Zero());
    this.body.setAngularVelocity(Vector3.Zero());
    this.havok.HP_Body_SetActivationState(this.bodyId, this.havok.ActivationState.INACTIVE);
    this.asleep = true;
  }

  private get plugin(): HavokPlugin {
    return this.scene.getPhysicsEngine()!.getPhysicsPlugin() as HavokPlugin;
  }

  /** Babylon does not expose activation, so this goes to Havok's own interface. */
  private get havok(): any {
    return this.plugin._hknp;
  }

  private get bodyId(): unknown {
    return (this.body._pluginData as { hpBodyId: unknown }).hpBodyId;
  }

  private get dormant(): boolean {
    return this.havok.HP_Body_GetActivationState(this.bodyId)[1] === this.havok.ActivationState.INACTIVE;
  }

  // --- drawing ---------------------------------------------------------------------------------

  /** Records the state after a step, to draw between it and the one before. */
  capture(): void {
    this.prevPosition.copyFrom(this.position);
    this.prevRotation.copyFrom(this.rotation);
    this.position.copyFrom(this.node.position);
    this.rotation.copyFrom(this.node.rotationQuaternion!);
  }

  /** Forgets the previous state, so that a jump in position is not drawn as a movement. */
  private snap(): void {
    this.capture();
    this.capture();
    this.prevSteer = this.steer;
    for (const w of this.wheels) {
      w.prevLift = w.lift;
      w.prevAngle = w.angle;
    }
  }

  /** Keeps the wheels' last positions, before a step changes them. */
  remember(): void {
    this.prevSteer = this.steer;
    for (const w of this.wheels) {
      w.prevLift = w.lift;
      w.prevAngle = w.angle;
    }
  }

  /** The chassis back on its simulated transform. */
  restoreTransform(): void {
    this.node.position.copyFrom(this.position);
    this.node.rotationQuaternion!.copyFrom(this.rotation);
  }

  draw(alpha: number): void {
    Vector3.LerpToRef(this.prevPosition, this.position, alpha, this.node.position);
    Quaternion.SlerpToRef(this.prevRotation, this.rotation, alpha, this.node.rotationQuaternion!);
    const mix = (a: number, b: number): number => a + (b - a) * alpha;
    const steer = mix(this.prevSteer, this.steer);
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i];
      const mesh = this.meshes.wheels[i];
      mesh.position.set(w.mount[0], w.mount[1] + mix(w.prevLift, w.lift), w.mount[2]);
      Quaternion.RotationYawPitchRollToRef(w.axle.steered ? steer : 0, mix(w.prevAngle, w.angle), 0, mesh.rotationQuaternion!);
    }
    this.meshes.setBrakeLight(this.braking);
  }
}
