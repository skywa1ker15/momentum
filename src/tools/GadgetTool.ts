import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { CONFIG } from "../core/config";
import type { Gadget, GadgetSystem } from "../gadgets/GadgetSystem";
import { CANNON } from "../gadgets/tuning";
import { CHANNEL_COUNT, DELAY, GADGET_KINDS, clampDelay, type GadgetKind } from "../gadgets/types";
import type { ObjectFactory } from "../objects/ObjectFactory";
import type { PhysicsWorld } from "../physics/PhysicsWorld";

/** Direction a cannon fires in when placed on this surface by someone looking along `dir`. */
function cannonAim(dir: Vector3, normal: Vector3): Vector3 {
  // On a wall it points straight out; on a floor, ceiling or slope it points where the player looks, slightly raised.
  if (Math.abs(normal.y) < 0.5) return normal.clone();
  const ahead = dir.subtract(normal.scale(Vector3.Dot(dir, normal)));
  if (ahead.lengthSquared() < 1e-6) return normal.clone();
  return ahead.normalize().scaleInPlace(Math.cos(CANNON.placeElevation)).addInPlace(normal.scale(Math.sin(CANNON.placeElevation)));
}

/** Places and removes gadgets on the surface under the crosshair. */
export class GadgetTool {
  kindIndex = 0;
  channel = 0;
  /** Delay of the next charge placed, s. */
  delay = 0;

  constructor(
    private readonly world: PhysicsWorld,
    private readonly factory: ObjectFactory,
    private readonly gadgets: GadgetSystem,
  ) {}

  get kind(): GadgetKind {
    return GADGET_KINDS[this.kindIndex];
  }

  cycleKind(steps: number): void {
    const n = GADGET_KINDS.length;
    this.kindIndex = (((this.kindIndex + steps) % n) + n) % n;
  }

  cycleChannel(): void {
    this.channel = (this.channel + 1) % CHANNEL_COUNT;
  }

  /**
   * Lengthens (or, with negative steps, shortens) the delay of the charge under the crosshair.
   * Without one there it changes the delay the next charge is placed with.
   */
  adjustDelay(eye: Vector3, dir: Vector3, steps: number): { target: "aimed" | "next"; delay: number } {
    const g = this.gadgets.pick(eye, dir, CONFIG.gadgets.reach);
    if (g?.kind === "charge") {
      this.gadgets.setDelay(g, g.delay + steps * DELAY.step);
      return { target: "aimed", delay: g.delay };
    }
    this.delay = clampDelay(this.delay + steps * DELAY.step);
    return { target: "next", delay: this.delay };
  }

  /**
   * Sticks the selected gadget to the surface aimed at. Returns null when nothing is in reach,
   * at the gadget limit, or when the surface does not suit: a relay needs an object to act on,
   * a cannon something that stays put, and neither vehicles nor other gadgets can carry one.
   */
  place(eye: Vector3, dir: Vector3): Gadget | null {
    const hit = this.world.raycast(eye, eye.add(dir.scale(CONFIG.gadgets.reach)));
    if (!hit) return null;
    const host = this.factory.fromBody(hit.body);
    const fixed = hit.body.getMotionType() === PhysicsMotionType.STATIC;
    if (!host && !fixed) return null;
    if (this.gadgets.all.some((g) => g.node === hit.body.transformNode)) return null;
    if (this.kind === "relay" && !host) return null;
    if (this.kind === "cannon" && (!fixed || Math.hypot(hit.point.x - eye.x, hit.point.z - eye.z) < CANNON.placeClearance)) return null;
    return this.gadgets.add({ kind: this.kind, channel: this.channel, position: hit.point, normal: hit.normal, aim: this.kind === "cannon" ? cannonAim(dir, hit.normal) : undefined, host, delay: this.delay });
  }

  /** Removes the gadget under the crosshair. Returns whether there was one. */
  removeAimed(eye: Vector3, dir: Vector3): boolean {
    const g = this.gadgets.pick(eye, dir, CONFIG.gadgets.reach);
    if (g) this.gadgets.remove(g);
    return g !== null;
  }
}
