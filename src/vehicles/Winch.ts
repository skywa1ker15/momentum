import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateTube } from "@babylonjs/core/Meshes/Builders/tubeBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { Scene } from "@babylonjs/core/scene";
import { CONFIG } from "../core/config";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import type { AddLoad } from "../structures/StructureSystem";
import { RigidState } from "./RigidState";
import type { SimVehicle } from "./SimVehicle";
import { DRIVE, TUNING, WINCH } from "./tuning";
import type { Vehicle } from "./types";
import type { VehicleSystem } from "./VehicleSystem";

const SEGMENTS = 14;

interface Hold {
  vehicle: SimVehicle;
  body: PhysicsBody;
  anchor: RigidState;
  /** Motion type the anchor was read with. */
  movable: PhysicsMotionType;
  /** Name of the anchor's node: object bodies are recycled, and a recycled one is a different object. */
  name: string;
  /** Where the rope is tied, in the anchor's frame. */
  local: Vector3;
}

/**
 * A rope from a vehicle's front to anything solid: slack while shorter than its length, and
 * otherwise stopping its ends from moving further apart. It can only pull.
 *
 * The pull is worked out here as an impulse on both ends rather than by a Havok constraint,
 * because it has to be known before the tyres are solved: only then can a parked truck hold
 * the load it is winching without being dragged along bit by bit.
 */
export class Winch {
  private hold: Hold | null = null;
  private rope = 0;
  private rate = 0;
  private mesh: Mesh | null = null;
  private material: PBRMaterial | null = null;
  private readonly path = Array.from({ length: SEGMENTS + 1 }, () => new Vector3());
  private readonly hook = new Vector3();
  private readonly tie = new Vector3();
  private readonly dir = new Vector3();
  private readonly va = new Vector3();
  private readonly vb = new Vector3();

  constructor(
    private readonly scene: Scene,
    private readonly world: PhysicsWorld,
    private readonly vehicles: VehicleSystem,
  ) {
    vehicles.beforeForces.push((dt) => this.pull(dt));
    vehicles.onRemoved.push((v) => {
      if (this.hold?.vehicle === v || this.hold?.body === v.body) this.release();
    });
  }

  /** Called with the body about to be tied to. */
  onHook: ((body: PhysicsBody) => void) | null = null;
  /** Pull in the rope, N. */
  private tension = 0;

  get attached(): boolean {
    return this.hold !== null;
  }

  /** The body the rope is tied to. */
  get hooked(): PhysicsBody | null {
    return this.hold?.body ?? null;
  }

  /** Reports the pull of the rope on what it is tied to, as of the last step. */
  ropeLoad(add: AddLoad): void {
    if (this.hold && this.tension > 0) add(this.hold.body, this.tie, this.dir.scale(-this.tension));
  }

  /** Length of rope paid out, m; 0 when not attached. */
  get length(): number {
    return this.rope;
  }

  /** Ties the rope to what the ray from `from` meets, if that is within reach of the vehicle's hook. */
  attach(v: Vehicle, from: Vector3, dir: Vector3): boolean {
    this.release();
    const vehicle = this.vehicles.all.find((o) => o === v);
    if (!vehicle) return false;
    const reach = CONFIG.vehicles.winch.reach;
    const hook = this.endOnVehicle(vehicle, new Vector3());
    // The eye may be well behind the hook, which must not shorten the rope.
    const hit = this.world.raycast(from, from.add(dir.normalizeToNew().scale(reach + Vector3.Distance(from, hook))), v.body);
    if (!hit) return false;
    const distance = Vector3.Distance(hook, hit.point);
    if (distance > reach) return false;
    this.onHook?.(hit.body);
    const node = hit.body.transformNode;
    const rotation = node.rotationQuaternion ?? Quaternion.FromEulerVector(node.rotation);
    const local = hit.point.subtract(node.position).applyRotationQuaternionInPlace(Quaternion.Inverse(rotation));
    this.hold = { vehicle, body: hit.body, anchor: new RigidState().bind(hit.body), movable: hit.body.getMotionType(), name: node.name, local };
    this.rope = Math.max(CONFIG.vehicles.winch.minLength, distance);
    this.rate = 0;
    vehicle.wake();
    return true;
  }

  release(): void {
    if (this.hold) {
      this.hold.vehicle.released = false;
      this.hold.vehicle.tethered = false;
    }
    this.hold = null;
    this.rope = 0;
    this.rate = 0;
    this.mesh?.dispose();
    this.material?.dispose();
    this.mesh = null;
    this.material = null;
  }

  /** Speed at which the rope is paid out, held until changed; negative reels in. */
  reel(metresPerSecond: number): void {
    this.rate = metresPerSecond;
  }

  /** Redraws the rope between the ends as they are drawn. */
  updateVisuals(): void {
    if (!this.hold || !this.anchorAlive(this.hold)) return;
    const a = this.endOnVehicle(this.hold.vehicle, this.hook);
    const b = this.endOnAnchor(this.hold, this.tie);
    const span = Vector3.Distance(a, b);
    // Sag of a shallow parabola that has the rope's length: L = d + 8 s^2 / (3 d).
    const slack = Math.max(0, this.rope - span);
    const sag = Math.min(0.5 * this.rope, Math.sqrt((3 * slack * Math.max(span, 0.1)) / 8));
    for (let i = 0; i <= SEGMENTS; i++) {
      const t = i / SEGMENTS;
      Vector3.LerpToRef(a, b, t, this.path[i]);
      this.path[i].y -= 4 * sag * t * (1 - t);
    }
    if (this.mesh) {
      CreateTube("winch-rope", { path: this.path, instance: this.mesh });
      return;
    }
    this.mesh = CreateTube("winch-rope", { path: this.path, radius: WINCH.radius, tessellation: 6, updatable: true }, this.scene);
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true; // its bounds change every frame
    this.material = new PBRMaterial("mat-winch-rope", this.scene);
    this.material.albedoColor = new Color3(0.62, 0.55, 0.38);
    this.material.metallic = 0;
    this.material.roughness = 0.85;
    this.mesh.material = this.material;
  }

  private endOnVehicle(v: SimVehicle, out: Vector3): Vector3 {
    const [x, y, z] = TUNING[v.kind].hook;
    return out.set(x, y, z).applyRotationQuaternionInPlace(v.node.rotationQuaternion!).addInPlace(v.node.position);
  }

  private endOnAnchor(h: Hold, out: Vector3): Vector3 {
    const node = h.body.transformNode;
    return h.local.rotateByQuaternionToRef(node.rotationQuaternion ?? Quaternion.FromEulerVector(node.rotation), out).addInPlace(node.position);
  }

  private anchorAlive(h: Hold): boolean {
    return !h.body.isDisposed && h.body.transformNode.isEnabled() && h.body.transformNode.name === h.name;
  }

  private pull(dt: number): void {
    this.tension = 0;
    const h = this.hold;
    if (!h) return;
    if (!this.anchorAlive(h)) {
      this.release();
      return;
    }
    // A part of a building can come loose while the rope is on it.
    if (h.body.getMotionType() !== h.movable) {
      h.movable = h.body.getMotionType();
      h.anchor.bind(h.body);
    }
    const { minLength, reach } = CONFIG.vehicles.winch;
    const a = this.endOnVehicle(h.vehicle, this.hook);
    const b = this.endOnAnchor(h, this.tie);
    b.subtractToRef(a, this.dir);
    const distance = this.dir.length();
    const car = h.vehicle.state.read();
    const load = h.anchor.read();

    // Whichever end is lighter comes to the other: against something heavier the wheels are let go.
    const reelingIn = this.rate < 0 && this.rope > minLength;
    h.vehicle.tethered = true;
    h.vehicle.released = reelingIn && load.invMass < car.invMass;
    // The drum stalls while the rope is overstretched, instead of storing up an ever harder pull.
    const change = Math.max(this.rate * dt, distance - WINCH.maxStretch - this.rope);
    this.rope = Math.min(reach, Math.max(minLength, this.rope + (this.rate < 0 ? Math.min(0, change) : this.rate * dt)));

    if (distance < 1e-3) return;
    this.dir.scaleInPlace(1 / distance);
    const g = Vector3.Dot(this.world.gravity, this.dir) * DRIVE.gravityShare * dt;
    const parting = Vector3.Dot(load.velocityAt(b, this.vb), this.dir) + (load.invMass > 0 ? g : 0) - Vector3.Dot(car.velocityAt(a, this.va), this.dir) - g;
    const stretch = distance - this.rope;
    // Speed at which the ends may still part: up to the full length if slack, back towards it if stretched.
    const allowed = (stretch > 0 ? -WINCH.stiffness * stretch : -stretch) / dt;
    if (parting <= allowed) return;
    const impulse = Math.min(WINCH.maxTension * dt, (parting - allowed) / (car.mobility(a, this.dir) + load.mobility(b, this.dir)));
    this.tension = impulse / dt;
    car.push(this.dir, impulse, a);
    load.push(this.dir, -impulse, b);
    car.flush();
    load.flush();
  }
}
