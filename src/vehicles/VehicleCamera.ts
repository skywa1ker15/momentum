import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { TUNING } from "./tuning";
import type { Vehicle } from "./types";

/** Seconds after the last mouse movement before the view swings back. */
const LOOK_PAUSE = 1.6;
const PITCH_LIMIT = 1.2;
/** Clear space kept round the camera, m. */
const CLEARANCE = 0.45;

/** Share of the way to a target covered in `dt`, whatever the frame rate. */
const ease = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The view while driving. It only reads the vehicle as drawn, never the simulation.
 *
 * Chase: hangs behind the vehicle at a set distance and turns to follow where it is going.
 * Only angles, height and distance are smoothed. Along the road the camera is tied to the
 * vehicle directly, because a lag there would turn uneven frame times into visible jitter.
 */
export class VehicleCamera {
  mode: "chase" | "cockpit" = "chase";

  private yaw = 0;
  private slope = 0;
  /** Height of the vehicle as the camera follows it, relative to the true height. */
  private heave = 0;
  private lastY = 0;
  /** Distance as a share of the full one: pulled in by obstacles, stretched by speed. */
  private reach = 1;
  private lookYaw = 0;
  private lookPitch = 0;
  private idle = 0;
  private fov = 0;

  toggle(): void {
    this.mode = this.mode === "chase" ? "cockpit" : "chase";
    this.lookYaw = this.lookPitch = 0;
  }

  /** Straight behind the vehicle, without any swing. */
  reset(v: Vehicle): void {
    this.yaw = this.heading(v);
    this.slope = this.climb(v);
    this.heave = 0;
    this.lastY = v.node.position.y;
    this.reach = 1;
    this.lookYaw = this.lookPitch = 0;
    this.idle = 0;
    this.fov = 0;
  }

  look(dx: number, dy: number): void {
    this.lookYaw = wrap(this.lookYaw + dx);
    this.lookPitch = Math.min(PITCH_LIMIT, Math.max(-PITCH_LIMIT, this.lookPitch + dy));
    this.idle = 0;
  }

  /** Call once per frame after the vehicle has been drawn. fovBoost is in radians, to be added to the normal field of view. */
  update(v: Vehicle, dt: number, world: PhysicsWorld): { position: Vector3; rotation: Quaternion; fovBoost: number } {
    const t = TUNING[v.kind];
    this.idle += dt;
    if (this.idle > LOOK_PAUSE) {
      const back = ease(2.5, dt);
      this.lookYaw -= this.lookYaw * back;
      this.lookPitch -= this.lookPitch * back;
    }
    const pace = Math.min(1, Math.abs(v.speed) / t.engine.topSpeed);
    this.fov += (0.2 * pace * pace - this.fov) * ease(3, dt);
    return { ...(this.mode === "cockpit" ? this.cockpit(v) : this.chase(v, dt, pace, world)), fovBoost: this.fov };
  }

  private cockpit(v: Vehicle): { position: Vector3; rotation: Quaternion } {
    const q = v.node.rotationQuaternion!;
    const position = new Vector3(...TUNING[v.kind].eye).applyRotationQuaternionInPlace(q).addInPlace(v.node.position);
    return { position, rotation: q.multiply(Quaternion.RotationYawPitchRoll(this.lookYaw, this.lookPitch + 0.04, 0)) };
  }

  private chase(v: Vehicle, dt: number, pace: number, world: PhysicsWorld): { position: Vector3; rotation: Quaternion } {
    const { distance, height } = TUNING[v.kind].camera;
    this.yaw = wrap(this.yaw + wrap(this.heading(v) - this.yaw) * ease(4.5, dt));
    this.slope += (this.climb(v) - this.slope) * ease(2, dt);
    // Bumps reach the camera softened: it keeps its own height and closes the gap.
    const y = v.node.position.y;
    const jump = this.lastY - y;
    this.lastY = y;
    this.heave = Math.abs(jump) > 3 ? 0 : (this.heave + jump) * (1 - ease(9, dt));

    const pivot = v.node.position.add(new Vector3(0, height * 0.75 + this.heave, 0));
    const yaw = this.yaw + this.lookYaw;
    const pitch = Math.min(1.4, Math.max(-0.35, Math.atan2(height * 0.45, distance) - this.slope * 0.7 + this.lookPitch));
    const back = new Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const full = distance * (1 + 0.12 * pace);
    const hit = world.raycast(pivot, pivot.add(back.scale(full + CLEARANCE)), v.body);
    const free = hit ? Math.max(0.15, (hit.distance - CLEARANCE) / full) : 1;
    // In at once, so that nothing ever comes between; out again gently.
    this.reach = free < this.reach ? free : this.reach + (free - this.reach) * ease(2.5, dt);
    const position = pivot.add(back.scale(full * this.reach));
    const ground = world.raycast(position.add(new Vector3(0, 1.5, 0)), position.add(new Vector3(0, -CLEARANCE, 0)), v.body);
    if (ground && ground.normal.y > 0.3) position.y = Math.max(position.y, ground.point.y + CLEARANCE);

    const aim = pivot.add(new Vector3(Math.sin(yaw), 0, Math.cos(yaw)).scale(distance * 0.35)).subtractInPlace(position);
    return { position, rotation: Quaternion.RotationYawPitchRoll(Math.atan2(aim.x, aim.z), -Math.atan2(aim.y, Math.hypot(aim.x, aim.z)), 0) };
  }

  /** The way the vehicle points, or keeps the last answer while it stands on end. */
  private heading(v: Vehicle): number {
    const f = Vector3.Forward().applyRotationQuaternionInPlace(v.node.rotationQuaternion!);
    return Math.hypot(f.x, f.z) < 0.25 ? this.yaw : Math.atan2(f.x, f.z);
  }

  private climb(v: Vehicle): number {
    if (v.wheelsOnGround === 0) return this.slope;
    return Math.asin(Math.max(-1, Math.min(1, Vector3.Forward().applyRotationQuaternionInPlace(v.node.rotationQuaternion!).y)));
  }
}
