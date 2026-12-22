import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsShapeBox, PhysicsShapeContainer, PhysicsShapeCylinder, type PhysicsShape } from "@babylonjs/core/Physics/v2/physicsShape";
import type { Scene } from "@babylonjs/core/scene";
import type { Joint, JointManager } from "../construction/Joints";
import { CONFIG } from "../core/config";
import type { ExplosionSystem } from "../effects/Explosions";
import type { ObjectFactory, SandboxObject } from "../objects/ObjectFactory";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { GadgetModels, type GadgetModel } from "./GadgetModels";
import { BUTTON, CANNON, CHARGE, LAMP } from "./tuning";
import { CHANNEL_COUNT, GADGET_KINDS, clampDelay, type GadgetKind, type GadgetSpec, type SavedGadget } from "./types";

export interface Gadget {
  readonly id: number;
  readonly kind: GadgetKind;
  readonly channel: number;
  /** Mounting point, surface normal and direction of fire now, in world space. They follow the host. */
  readonly position: Vector3;
  readonly normal: Vector3;
  readonly aim: Vector3 | null;
  readonly host: SandboxObject | null;
  /** Charges: seconds between the trigger and the blast. 0 for the rest. */
  readonly delay: number;
  /** Root of its meshes. */
  readonly node: TransformNode;
}

export type UseResult = "fired" | "limit" | "cooldown" | "none";

/** Where a gadget sits on its host, in the host's body frame. */
interface Mount {
  position: Vector3;
  normal: Vector3;
  rotation: Quaternion;
}

interface Device extends Gadget {
  host: SandboxObject | null;
  delay: number;
  mount: Mount | null;
  /** Triggered charges that have lost their host: how fast they are falling. */
  fall: Vector3 | null;
  readonly model: GadgetModel;
  /** Cannons only: the static collider. */
  readonly body: PhysicsBody | null;
  readonly shapes: PhysicsShape[];
  /** Cannons: simulated time from which it can fire again. */
  readyAt: number;
  /** Charges: simulated time it goes off, once triggered. */
  detonateAt: number | null;
  /** Visual only, 1 when just fired or pressed, running down to 0. */
  kick: number;
  /** Visual only: age of the lamp's blink cycle or of the muzzle flash, s. Triggered charges: blink cycles since. */
  clock: number;
}

/** What each kind can be aimed at by: spheres along its normal, [height, radius] in metres. */
const TARGETS: Record<GadgetKind | "post", ReadonlyArray<readonly [number, number]>> = {
  charge: [[0.05, 0.19]],
  relay: [[0.06, 0.19]],
  button: [[0.05, 0.19]],
  post: [
    [0.2, 0.15],
    [0.5, 0.15],
    [BUTTON.postHeight, 0.2],
  ],
  cannon: [
    [0.25, 0.36],
    [CANNON.pivotHeight, 0.45],
  ],
};

function standsUp(normal: Vector3): boolean {
  return normal.y > 0.7;
}

function clampChannel(channel: number): number {
  return Math.min(CHANNEL_COUNT - 1, Math.max(0, Math.round(channel) || 0));
}

/** Rotation whose Y axis is `normal` and whose Z axis is `forward` flattened onto the surface. */
function surfaceRotation(normal: Vector3, forward: Vector3): Quaternion {
  let z = forward.subtract(normal.scale(Vector3.Dot(forward, normal)));
  if (z.lengthSquared() < 1e-6) {
    const other = Math.abs(normal.y) < 0.9 ? Vector3.Up() : Vector3.Forward();
    z = other.subtract(normal.scale(Vector3.Dot(other, normal)));
  }
  z.normalize();
  return Quaternion.RotationQuaternionFromAxis(Vector3.Cross(normal, z), normal, z);
}

function mountOn(host: SandboxObject, position: Vector3, normal: Vector3, rotation: Quaternion): Mount {
  const inverse = Quaternion.Inverse(host.mesh.rotationQuaternion ?? Quaternion.Identity());
  return {
    position: position.subtract(host.mesh.position).rotateByQuaternionToRef(inverse, new Vector3()),
    normal: normal.rotateByQuaternionToRef(inverse, new Vector3()),
    rotation: inverse.multiply(rotation),
  };
}

/**
 * Charges, cannons, buttons and relays, wired together by channel: using a button fires
 * everything else on its channel.
 *
 * A gadget stuck to an object copies that object's transform after every step instead of
 * being parented to its mesh, because the factory hands meshes on to other objects. It goes
 * when its host goes, with one exception: a charge that has already been triggered still goes
 * off, so a sequence is not cut short by its own first blast. Until then it falls and sticks
 * to whatever it lands on.
 *
 * What a gadget does is simulated: a charge is an ordinary ExplosionSystem blast, a cannon
 * ball is an ordinary sandbox object with a muzzle velocity, a relay drives motor joints.
 * Recoil, flashes, lamps and the travel of a button are visual only.
 */
export class GadgetSystem {
  onFire: ((cannon: Gadget, ball: SandboxObject) => void) | null = null;
  onTrigger: ((channel: number, count: number) => void) | null = null;

  private readonly devices: Device[] = [];
  private readonly models: GadgetModels;
  /** Speeds of motors that relays have switched off, by joint id. */
  private readonly stopped = new Map<number, number>();
  private nextId = 1;

  constructor(
    private readonly scene: Scene,
    private readonly world: PhysicsWorld,
    private readonly factory: ObjectFactory,
    private readonly joints: JointManager,
    private readonly explosions: ExplosionSystem,
  ) {
    this.models = new GadgetModels(scene);
    world.onAfterStep.add((dt) => this.afterStep(dt));
    factory.onRemoved.push((o) => this.hostRemoved(o));
  }

  get all(): readonly Gadget[] {
    return this.devices;
  }

  /** Returns null at CONFIG.gadgets.max. */
  add(spec: GadgetSpec): Gadget | null {
    if (this.devices.length >= CONFIG.gadgets.max) return null;
    const id = this.nextId++;
    const channel = clampChannel(spec.channel);
    const position = spec.position.clone();
    const normal = spec.normal.lengthSquared() > 1e-6 ? spec.normal.normalizeToNew() : Vector3.Up();
    const rotation = surfaceRotation(normal, spec.aim ?? Vector3.Up());

    const model = this.models.build(`gadget-${id}-${spec.kind}`, spec.kind, channel, standsUp(normal));
    model.node.position.copyFrom(position);
    model.node.rotationQuaternion = rotation;

    let aim: Vector3 | null = null;
    let body: PhysicsBody | null = null;
    const shapes: PhysicsShape[] = [];
    if (model.barrel) {
      const wanted = spec.aim && spec.aim.lengthSquared() > 1e-6 ? Vector3.Dot(spec.aim.normalizeToNew(), normal) : 0;
      const elevation = Math.max(CANNON.minElevation, Math.asin(Math.min(1, Math.max(-1, wanted))));
      const localAim = new Vector3(0, Math.sin(elevation), Math.cos(elevation));
      aim = localAim.rotateByQuaternionToRef(rotation, new Vector3());
      model.barrel.rotation.x = -elevation;
      body = this.buildCollider(model.node, localAim, shapes);
    }

    const host = spec.host ?? null;
    const mount = host ? mountOn(host, position, normal, rotation) : null;
    const delay = spec.kind === "charge" ? clampDelay(spec.delay ?? 0) : 0;
    model.tag?.show(delay);

    const device: Device = { id, kind: spec.kind, channel, position, normal, aim, host, delay, node: model.node, mount, fall: null, model, body, shapes, readyAt: 0, detonateAt: null, kick: 0, clock: 0 };
    this.devices.push(device);
    return device;
  }

  remove(g: Gadget): void {
    const i = this.devices.indexOf(g as Device);
    if (i === -1) return;
    const [d] = this.devices.splice(i, 1);
    d.body?.dispose();
    for (const s of d.shapes) s.dispose();
    d.model.tag?.dispose();
    d.node.dispose(); // and the meshes below it; their materials are shared and stay
  }

  clear(): void {
    for (const d of [...this.devices]) this.remove(d);
    this.stopped.clear();
    this.models.release();
  }

  /** Sets how long a charge waits once its channel fires. One already triggered keeps its countdown. */
  setDelay(g: Gadget, seconds: number): void {
    const d = this.devices.find((x) => x === g);
    if (d?.kind !== "charge" || d.detonateAt !== null) return;
    d.delay = clampDelay(seconds);
    d.model.tag?.show(d.delay);
  }

  /**
   * The gadget aimed at. Most have no collider, so the ray is tested against small bounds
   * and then for line of sight: nothing solid may stand between the eye and the gadget.
   */
  pick(eye: Vector3, dir: Vector3, reach: number): Gadget | null {
    const candidates: Array<{ device: Device; center: Vector3; entry: number }> = [];
    for (const d of this.devices) {
      const spheres = TARGETS[d.kind === "button" && standsUp(d.normal) ? "post" : d.kind];
      for (const [height, radius] of spheres) {
        const center = d.position.add(d.normal.scale(height));
        const toCenter = center.subtract(eye);
        const along = Vector3.Dot(toCenter, dir);
        const off2 = toCenter.lengthSquared() - along * along;
        if (along <= 0 || off2 > radius * radius) continue;
        const entry = Math.max(0, along - Math.sqrt(radius * radius - off2));
        if (entry <= reach) candidates.push({ device: d, center, entry });
      }
    }
    candidates.sort((a, b) => a.entry - b.entry);
    for (const { device, center, entry } of candidates) {
      // A cannon does not hide itself behind its own collider.
      const own = device.body ?? undefined;
      const ahead = this.world.raycast(eye, eye.add(dir.scale(entry)), own);
      const direct = this.world.raycast(eye, center, own);
      if (!ahead && !direct) return device;
    }
    return null;
  }

  /**
   * Uses a gadget by hand. A button fires its channel, a cannon fires; "none" means nothing
   * happened: the channel is empty, the muzzle is blocked, or the gadget only answers its channel.
   */
  use(g: Gadget): UseResult {
    const d = this.devices.find((x) => x === g);
    if (d?.kind === "cannon") return this.fire(d);
    if (d?.kind !== "button") return "none";
    d.kick = 1;
    return this.trigger(d.channel) > 0 ? "fired" : "none";
  }

  /** Fires everything on a channel. Returns how many devices responded. */
  trigger(channel: number): number {
    let count = 0;
    /** Charges set off so far, by delay. */
    const armed = new Map<number, number>();
    const toggled = new Set<number>();
    for (const d of [...this.devices]) {
      if (d.channel !== channel) continue;
      if (d.kind === "charge" && d.detonateAt === null) {
        const before = armed.get(d.delay) ?? 0;
        armed.set(d.delay, before + 1);
        d.detonateAt = this.world.simTime + d.delay + CHARGE.stagger * before;
        d.clock = 0;
        count++;
      } else if (d.kind === "cannon" && this.fire(d) === "fired") {
        count++;
      } else if (d.kind === "relay" && this.toggleMotors(d, toggled)) {
        count++;
      }
    }
    this.onTrigger?.(channel, count);
    return count;
  }

  /** Plain JSON-serialisable data. */
  capture(): SavedGadget[] {
    return this.devices.map((d) => {
      const saved: SavedGadget = {
        kind: d.kind,
        channel: d.channel,
        position: [d.position.x, d.position.y, d.position.z],
        normal: [d.normal.x, d.normal.y, d.normal.z],
        aim: d.aim ? [d.aim.x, d.aim.y, d.aim.z] : null,
        host: d.host ? d.host.id : null,
      };
      if (d.kind === "charge") saved.delay = d.delay;
      if (d.kind === "relay") saved.motorSpeeds = this.motorsOf(d).map((j) => j.motorSpeed || (this.stopped.get(j.id) ?? 0));
      return saved;
    });
  }

  /**
   * Replaces all gadgets by saved ones. `objects` maps saved object ids to the live objects;
   * restore those and their joints first. Returns how many gadgets could not be recreated.
   */
  restore(saved: readonly SavedGadget[], objects: ReadonlyMap<number, SandboxObject>): number {
    this.clear();
    let skipped = 0;
    for (const s of saved) {
      const host = s.host === null ? null : objects.get(s.host);
      const usable = GADGET_KINDS.includes(s.kind) && [...s.position, ...s.normal, ...(s.aim ?? [])].every(Number.isFinite);
      const made = usable && host !== undefined ? this.add({ kind: s.kind, channel: s.channel, position: new Vector3(...s.position), normal: new Vector3(...s.normal), aim: s.aim ? new Vector3(...s.aim) : undefined, host, delay: s.delay }) : null;
      if (!made) {
        skipped++;
        continue;
      }
      // The list follows the order of the host's joints, so it only means something if all of them came back.
      const motors = this.motorsOf(made);
      if (s.motorSpeeds?.length !== motors.length) continue;
      for (const [i, j] of motors.entries()) {
        const speed = s.motorSpeeds[i];
        if (j.motorSpeed === 0 && Number.isFinite(speed) && speed !== 0) this.stopped.set(j.id, speed);
      }
    }
    return skipped;
  }

  /** Call every frame after the objects have been interpolated. `dt` in real seconds. Visual only. */
  updateVisuals(dt: number): void {
    for (const d of this.devices) {
      const { barrel, flash, cap, lamp } = d.model;
      if (d.host && !d.body) this.follow(d);
      d.model.tag?.follow(d.position, d.normal);
      d.clock += d.detonateAt === null ? dt : dt / this.blinkPeriod(d.detonateAt);
      if (barrel) {
        d.kick = Math.max(0, d.kick - CANNON.recoilReturn * dt * Math.max(0.15, d.kick));
        const back = CANNON.recoil * d.kick;
        barrel.position.set(0, CANNON.pivotHeight + Math.sin(barrel.rotation.x) * back, -Math.cos(barrel.rotation.x) * back);
        flash?.setEnabled(d.kick > 0 && d.clock < CANNON.flash);
      } else if (cap) {
        d.kick = Math.max(0, d.kick - BUTTON.release * dt);
        cap.position.y = (standsUp(d.normal) ? BUTTON.postHeight : BUTTON.plateHeight) + 0.025 - BUTTON.travel * Math.min(1, d.kick * 1.5);
      } else if (lamp) {
        const idle = () => (d.clock + d.id * 0.37) % LAMP.period < LAMP.period * LAMP.duty;
        lamp.setEnabled(d.kind === "relay" ? this.motorsOf(d).some((j) => j.motorSpeed !== 0) : d.detonateAt === null ? idle() : d.clock % 1 < 0.5);
      }
    }
  }

  /** The lamp of a triggered charge blinks faster as its time runs out. */
  private blinkPeriod(detonateAt: number): number {
    const { share, slowest, fastest } = LAMP.armed;
    return Math.min(slowest, Math.max(fastest, (detonateAt - this.world.simTime) * share));
  }

  private afterStep(dt: number): void {
    for (const d of [...this.devices]) {
      if (d.fall) this.drop(d, d.fall, dt);
      if (!d.host) continue;
      // A cannon is bolted down; it does not ride. If its mount moves away it is gone.
      if (d.body && this.mountDrift(d) > CANNON.mountTolerance) this.remove(d);
      else if (!d.body) this.follow(d);
    }
    this.detonateDue();
  }

  /**
   * Sets off triggered charges whose time has come. ExplosionSystem handles a limited number
   * of blasts at once; the rest stay armed and take the slots as they come free.
   */
  private detonateDue(): void {
    const due = this.devices.filter((d) => d.detonateAt !== null && d.detonateAt <= this.world.simTime + 1e-6);
    due.sort((a, b) => a.detonateAt! - b.detonateAt!);
    for (const d of due) {
      if (!this.explosions.detonate(d.position.add(d.normal.scale(CHARGE.standoff)), CHARGE.level)) return;
      this.remove(d);
    }
  }

  private hostRemoved(obj: SandboxObject): void {
    for (const d of this.devices.filter((x) => x.host === obj)) {
      if (d.detonateAt === null) this.remove(d);
      else {
        d.host = null;
        d.fall = obj.body.getLinearVelocity();
      }
    }
  }

  private drop(d: Device, velocity: Vector3, dt: number): void {
    velocity.addInPlace(this.world.gravity.scale(dt));
    const next = d.position.add(velocity.scale(dt));
    const hit = this.world.raycast(d.position.add(d.normal.scale(CHARGE.standoff)), next);
    d.position.copyFrom(hit ? hit.point : next);
    d.node.position.copyFrom(d.position);
    if (!hit) return;
    d.fall = null;
    d.normal.copyFrom(hit.normal);
    const rotation = surfaceRotation(d.normal, Vector3.Up());
    d.node.rotationQuaternion = rotation;
    d.host = this.factory.fromBody(hit.body);
    d.mount = d.host ? mountOn(d.host, d.position, d.normal, rotation) : null;
  }

  /** Copies the host's transform. Allocation-free: runs every step and every frame. */
  private follow(d: Device): void {
    const { host, mount } = d;
    if (!host || !mount) return;
    const q = host.mesh.rotationQuaternion ?? Quaternion.Identity();
    mount.position.rotateByQuaternionToRef(q, d.position).addInPlace(host.mesh.position);
    mount.normal.rotateByQuaternionToRef(q, d.normal);
    d.node.position.copyFrom(d.position);
    if (d.node.rotationQuaternion) q.multiplyToRef(mount.rotation, d.node.rotationQuaternion);
  }

  private mountDrift(d: Device): number {
    if (!d.host || !d.mount) return 0;
    const at = d.mount.position.rotateByQuaternionToRef(d.host.mesh.rotationQuaternion ?? Quaternion.Identity(), new Vector3()).addInPlace(d.host.mesh.position);
    return Vector3.Distance(at, d.position);
  }

  private fire(d: Device): UseResult {
    if (!d.aim || !d.body) return "none";
    if (this.world.simTime < d.readyAt) return "cooldown";
    if (this.factory.atLimit) return "limit";
    const c = CONFIG.gadgets.cannon;
    const pivot = d.position.add(d.normal.scale(CANNON.pivotHeight));
    const start = pivot.add(d.aim.scale(CANNON.barrelFront + CANNON.muzzleGap + c.diameter / 2));
    if (this.world.raycast(pivot, start.add(d.aim.scale(c.diameter / 2)), d.body)) return "none"; // the ball would appear inside whatever is there
    const ball = this.factory.spawn({ kind: "sphere", material: "steel", size: new Vector3(c.diameter, c.diameter, c.diameter), position: start, linearVelocity: d.aim.scale(c.speed) });
    if (!ball) return "limit";
    d.readyAt = this.world.simTime + c.reload;
    d.kick = 1;
    d.clock = 0;
    this.onFire?.(d, ball);
    return "fired";
  }

  private motorsOf(g: Gadget): Joint[] {
    return g.host ? this.joints.jointsOf(g.host).filter((j) => j.kind === "motor") : [];
  }

  /**
   * Switches each motor on the host between its speed and standstill. `toggled` holds the
   * joints already switched by this trigger, so relays on both ends of a motor do not cancel out.
   */
  private toggleMotors(d: Device, toggled: Set<number>): boolean {
    const motors = this.motorsOf(d);
    for (const j of motors) {
      if (toggled.has(j.id)) continue;
      toggled.add(j.id);
      if (j.motorSpeed !== 0) {
        this.stopped.set(j.id, j.motorSpeed);
        this.joints.setMotorSpeed(j, 0);
      } else {
        this.joints.setMotorSpeed(j, this.stopped.get(j.id) ?? CONFIG.joints.defaultMotorSpeed);
        this.stopped.delete(j.id);
      }
    }
    return motors.length > 0;
  }

  /** Static collider made of the same cylinders and box that are drawn. Appends every shape made to `shapes`. */
  private buildCollider(node: TransformNode, aim: Vector3, shapes: PhysicsShape[]): PhysicsBody {
    const C = CANNON;
    const pivot = new Vector3(0, C.pivotHeight, 0);
    const container = new PhysicsShapeContainer(this.scene);
    const parts = [
      new PhysicsShapeCylinder(Vector3.Zero(), new Vector3(0, C.baseHeight, 0), C.baseDiameter / 2, this.scene),
      new PhysicsShapeBox(new Vector3(0, C.baseHeight + C.cradle[1] / 2, 0), Quaternion.Identity(), new Vector3(...C.cradle), this.scene),
      new PhysicsShapeCylinder(pivot.subtract(aim.scale(C.barrelBack)), pivot.add(aim.scale(C.barrelFront)), C.barrelDiameter / 2, this.scene),
    ];
    for (const p of parts) {
      p.material = { friction: 0.5, restitution: 0.2 };
      container.addChild(p);
    }
    shapes.push(container, ...parts);
    node.computeWorldMatrix(true);
    const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, this.scene);
    body.shape = container;
    return body;
  }
}
