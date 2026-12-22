import { type Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { App } from "./App";
import { CONFIG } from "./config";
import { EngineSound } from "../audio/EngineSound";
import type { VehicleSystem } from "../vehicles/VehicleSystem";
import type { Vehicle } from "../vehicles/types";
import { VehicleCamera } from "../vehicles/VehicleCamera";
import { Winch } from "../vehicles/Winch";

const PARKED = { throttle: 0, steer: 0, handbrake: true } as const;

/** Everything that changes when the player is behind a wheel: input, body, camera, winch and engine sound. */
export class Driving {
  readonly camera = new VehicleCamera();
  readonly winch: Winch;
  private readonly sound: EngineSound;

  constructor(
    private readonly app: App,
    private readonly vehicles: VehicleSystem,
  ) {
    this.winch = new Winch(app.scene, app.world, vehicles);
    this.sound = new EngineSound(app.sound);
    vehicles.onRemoved.push(() => {
      // The vehicle went from under the player (reset, load, out of the world).
      if (!vehicles.driver) this.afterLeaving();
    });
  }

  get vehicle(): Vehicle | null {
    return this.vehicles.driver;
  }

  enter(v: Vehicle): void {
    const app = this.app;
    app.grab.release();
    app.force.end();
    app.linkTool.cancel();
    this.vehicles.enter(v);
    app.player.setGhost(true);
    this.camera.reset(v);
    app.sound.click(520);
  }

  /** False when there is nowhere to stand beside the vehicle. */
  leave(): boolean {
    const v = this.vehicle;
    if (!v) return false;
    const place = this.vehicles.exit();
    if (!place) return false;
    const yaw = Math.atan2(v.node.forward.x, v.node.forward.z);
    this.afterLeaving();
    this.app.player.teleport(place, yaw);
    return true;
  }

  private afterLeaving(): void {
    this.winch.release();
    this.app.player.setGhost(false);
    this.sound.update(null);
  }

  /** Reads this frame's input. Called instead of the walking controls. */
  control(): void {
    const { input, hud, player } = this.app;
    const v = this.vehicle;
    if (!v) return;
    this.vehicles.setInput({
      throttle: input.axis("KeyS", "KeyW"),
      steer: input.axis("KeyA", "KeyD"),
      handbrake: input.isDown("Space"),
    });
    const s = CONFIG.player.mouseSensitivity * player.sensitivity;
    if (input.lookX || input.lookY) this.camera.look(input.lookX * s, input.lookY * s * (player.invertY ? -1 : 1));
    if (input.wasPressed("KeyC")) this.camera.toggle();
    if (input.wasPressed("KeyR")) this.vehicles.recover(v);
    if (input.wasPressed("KeyF")) {
      if (this.winch.attached) this.winch.release();
      else {
        const cam = this.app.camera;
        const hooked = this.winch.attach(v, cam.position, cam.getDirection(Vector3.Forward()));
        hud.toast(hooked ? "Winch hooked. Hold LMB to reel in, RMB to pay out" : `Nothing to hook within ${CONFIG.vehicles.winch.reach} m`);
      }
    }
    const reel = CONFIG.vehicles.winch.reelSpeed;
    this.winch.reel(input.isDown("Mouse0") ? -reel : input.isDown("Mouse2") ? reel : 0);
    if (input.wasPressed("KeyE") && !this.leave()) hud.toast("No room to get out here");
  }

  /** Lets go of the pedals: the menu or edit mode has the keyboard. */
  idle(): void {
    if (!this.vehicle) return;
    this.vehicles.setInput(PARKED);
    this.winch.reel(0);
  }

  /** After the simulation: the player's body rides in the seat. */
  carry(silent: boolean): void {
    const v = this.vehicle;
    if (v) this.app.player.carry(this.vehicles.seat(v), v.body.getLinearVelocity());
    this.sound.update(silent ? null : v);
    this.winch.updateVisuals();
  }

  /** Camera pose while driving, or null on foot. Call after the vehicles are drawn at their interpolated place. */
  view(dt: number): { position: Vector3; rotation: Quaternion; fovBoost: number } | null {
    const v = this.vehicle;
    return v ? this.camera.update(v, dt, this.app.world) : null;
  }
}
