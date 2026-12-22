import { describe, expect, it } from "vitest";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { PhysicsAggregate } from "@babylonjs/core/Physics/v2/physicsAggregate";
import { PhysicsShapeType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { EngineSound } from "../src/audio/EngineSound";
import { SoundEngine } from "../src/audio/SoundEngine";
import { CONFIG } from "../src/core/config";
import { ExplosionSystem } from "../src/effects/Explosions";
import { TUNING } from "../src/vehicles/tuning";
import { VEHICLE_KINDS, type Vehicle, type VehicleKind } from "../src/vehicles/types";
import { VehicleCamera } from "../src/vehicles/VehicleCamera";
import { VehicleSystem } from "../src/vehicles/VehicleSystem";
import { Winch } from "../src/vehicles/Winch";
import { createLab } from "./helpers";

/** Height of the open ground, well above the room it is built over. */
const GROUND = 60;
const at = (x: number, z: number, y = GROUND): Vector3 => new Vector3(x, y, z);

/** A lab with vehicles and a 2 km square of open ground, tilted up towards +Z by `slope` degrees. */
async function open(slope = 0) {
  const lab = await createLab();
  const solid = (name: string, size: Vector3, position: Vector3, rotation = Quaternion.Identity()) => {
    const mesh = CreateBox(name, { width: size.x, height: size.y, depth: size.z }, lab.scene);
    mesh.rotationQuaternion = rotation;
    mesh.position.copyFrom(position);
    new PhysicsAggregate(mesh, PhysicsShapeType.BOX, { mass: 0, friction: 0.7 }, lab.scene);
    return mesh;
  };
  const tilt = Quaternion.RotationAxis(Vector3.Right(), (-slope * Math.PI) / 180);
  solid("ground", new Vector3(2000, 2, 2000), at(0, 0).subtract(Vector3.Up().applyRotationQuaternion(tilt)), tilt);
  const vehicles = new VehicleSystem(lab.scene, lab.world, lab.water);
  const run = (seconds: number, each?: () => void): void => {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      lab.world.step(1 / 60);
      each?.();
    }
  };
  const drive = (throttle: number, steer = 0, handbrake = false): void => vehicles.setInput({ throttle, steer, handbrake });
  return { ...lab, vehicles, solid, run, drive };
}

const axis = (v: Vehicle, local: Vector3): Vector3 => local.applyRotationQuaternion(v.node.rotationQuaternion!);
/** 1 upright, 0 on its side, -1 on its roof. */
const upright = (v: Vehicle): number => axis(v, Vector3.Up()).y;
const yawOf = (v: Vehicle): number => {
  const f = axis(v, Vector3.Forward());
  return Math.atan2(f.x, f.z);
};
const pos = (v: Vehicle): Vector3 => v.node.position.clone();
const planar = (a: Vector3, b: Vector3): number => Math.hypot(a.x - b.x, a.z - b.z);
/** Speed each kind has to reach on level ground, m/s. */
const TOP: Record<VehicleKind, number> = { buggy: 30, truck: 20 };

describe.each(VEHICLE_KINDS)("%s on the ground", (kind) => {
  it("stands still at its ride height for ten seconds, and falls asleep", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn(kind, at(0, 0), 0.6)!;
    lab.run(1);
    const start = pos(v);
    expect(Math.abs(start.y - GROUND)).toBeLessThan(0.02); // the node's origin is the ground under it
    lab.run(9);
    expect(Vector3.Distance(pos(v), start)).toBeLessThan(0.002);
    expect(v.wheelsOnGround).toBe(TUNING[kind].axles.length * 2);
    expect(v.airTime).toBe(0);
    expect(lab.vehicles.all[0].asleep).toBe(true);
    // Asleep is not absent: a push still moves it.
    v.body.applyImpulse(new Vector3(0, 0, TUNING[kind].mass * 6), v.node.position.add(new Vector3(0, 0.5, 0)));
    lab.run(1);
    expect(planar(pos(v), start)).toBeGreaterThan(0.3);
    lab.dispose();
  });

  it("reaches its top speed in a straight line, not more, and brakes to a stop before reversing", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn(kind, at(0, -900), 0)!;
    lab.vehicles.enter(v);
    lab.drive(1);
    let time = 0;
    let to15 = 0;
    lab.run(25, () => {
      time += 1 / 60;
      if (!to15 && v.speed >= 15) to15 = time;
    });
    expect(to15).toBeGreaterThan(1.5);
    expect(to15).toBeLessThan(6);
    expect(v.speed).toBeGreaterThan(TOP[kind] - 0.5);
    expect(v.speed).toBeLessThan(TUNING[kind].engine.topSpeed);
    expect(Math.abs(v.node.position.x)).toBeLessThan(0.1);
    expect(v.rpm).toBeGreaterThan(0.8);

    const from = v.node.position.z;
    lab.drive(-1);
    let braking = 0;
    while (v.speed > 0.1 && braking < 10) {
      lab.run(1 / 60);
      braking += 1 / 60;
    }
    const ideal = TOP[kind] ** 2 / (2 * TUNING[kind].brake);
    expect(v.node.position.z - from).toBeGreaterThan(ideal * 0.8);
    expect(v.node.position.z - from).toBeLessThan(ideal * 1.6);
    lab.run(4);
    expect(v.speed).toBeLessThan(-TUNING[kind].engine.reverseSpeed * 0.8);
    expect(v.speed).toBeGreaterThan(-TUNING[kind].engine.reverseSpeed * 1.05);

    lab.drive(0);
    lab.run(8);
    const rest = pos(v);
    lab.run(2);
    expect(Vector3.Distance(pos(v), rest)).toBeLessThan(0.01);
    lab.dispose();
  });

  it("turns right when steered right, and left when steered left", async () => {
    const lab = await open();
    for (const steer of [1, -1]) {
      const v = lab.vehicles.spawn(kind, at(0, 0), 0)!;
      lab.vehicles.enter(v);
      lab.drive(0.6, steer);
      lab.run(2);
      expect(Math.sign(v.node.position.x)).toBe(steer);
      expect(steer * yawOf(v)).toBeGreaterThan(0.3);
      lab.vehicles.remove(v);
    }
    lab.dispose();
  });

  it("does not roll over or spin at full lock from top speed", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn(kind, at(0, -600), 0)!;
    lab.vehicles.enter(v);
    for (const throttle of [1, 0, -1]) {
      lab.vehicles.all[0].place(at(0, -600), Quaternion.Identity());
      v.body.setLinearVelocity(new Vector3(0, 0, TOP[kind]));
      lab.drive(throttle, 1);
      let least = 1;
      let drift = 0;
      lab.run(4, () => {
        least = Math.min(least, upright(v));
        const u = v.body.getLinearVelocity();
        if (v.speed > 4) drift = Math.max(drift, Math.abs(Math.atan2(Vector3.Dot(u, axis(v, Vector3.Right())), v.speed)));
      });
      expect(least).toBeGreaterThan(0.97);
      expect(drift).toBeLessThan(0.35);
      expect(yawOf(v)).not.toBeCloseTo(0, 1);
    }
    lab.dispose();
  });

  it("slides its tail out on the handbrake, reports the skid, and can be caught", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn(kind, at(0, 0), 0)!;
    lab.vehicles.enter(v);
    v.body.setLinearVelocity(new Vector3(0, 0, 18));
    let skids = 0;
    let slip = 0;
    lab.vehicles.onSkid = (who, point, amount) => {
      expect(who).toBe(v);
      expect(Math.abs(point.y - GROUND)).toBeLessThan(0.05);
      expect(amount).toBeLessThanOrEqual(1);
      skids++;
    };
    let drift = 0;
    const watch = (): void => {
      const u = v.body.getLinearVelocity();
      if (u.length() > 3) drift = Math.max(drift, Math.abs(Math.atan2(Vector3.Dot(u, axis(v, Vector3.Right())), v.speed)));
      slip = Math.max(slip, v.slip);
    };
    lab.drive(0, 1, true);
    lab.run(0.7, watch);
    lab.drive(1, 0);
    lab.run(1.5, watch);
    expect(drift).toBeGreaterThan(0.3);
    expect(skids).toBeGreaterThan(20);
    expect(slip).toBeGreaterThan(0.4);
    lab.run(3);
    const u = v.body.getLinearVelocity();
    expect(Math.abs(Vector3.Dot(u, axis(v, Vector3.Right())))).toBeLessThan(0.5);
    expect(v.speed).toBeGreaterThan(8);
    expect(upright(v)).toBeGreaterThan(0.98);
    lab.dispose();
  });

  it.each([0, Math.PI / 2, 0.7])("parks on a 20 degree slope without creeping (yaw %f)", async (yaw) => {
    const lab = await open(20);
    const v = lab.vehicles.spawn(kind, at(0, 0), yaw)!;
    const start = pos(v);
    lab.run(10);
    expect(Vector3.Distance(pos(v), start)).toBeLessThan(0.05);
    // Holding still with a driver in the seat and no pedal pressed works the same way, and never sleeps.
    lab.vehicles.enter(v);
    lab.run(10);
    expect(Vector3.Distance(pos(v), start)).toBeLessThan(0.1);
    lab.dispose();
  });

  it("climbs a 30 degree slope from a standstill", async () => {
    const lab = await open(30);
    const v = lab.vehicles.spawn(kind, at(0, 0), 0)!;
    lab.vehicles.enter(v);
    lab.drive(1);
    lab.run(6);
    expect(v.node.position.y - GROUND).toBeGreaterThan(5);
    expect(v.speed).toBeGreaterThan(3);
    lab.dispose();
  });

  it("lands a 3 m drop on its wheels and reports the flight", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn(kind, at(0, 0, GROUND + 3), 0)!;
    let landed = 0;
    lab.vehicles.onLand = (_, speed) => {
      landed ||= speed; // the first touch, not a bounce
    };
    lab.run(0.5);
    expect(v.airTime).toBeCloseTo(0.5, 1);
    expect(v.wheelsOnGround).toBe(0);
    lab.run(4);
    expect(landed).toBeGreaterThan(6.5);
    expect(landed).toBeLessThan(8);
    expect(upright(v)).toBeGreaterThan(0.999);
    expect(v.node.position.y).toBeCloseTo(GROUND, 1);
    lab.dispose();
  });

  it("stays finite without gravity and with it reversed", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn(kind, at(0, 0), 0)!;
    lab.vehicles.enter(v);
    lab.drive(1, 1);
    for (const g of [0, 9.81, -9.81]) {
      lab.world.setGravity(new Vector3(0, g, 0));
      lab.run(2);
      const u = v.body.getLinearVelocity();
      const p = v.node.position;
      expect(Number.isFinite(u.length() + p.length() + v.speed + v.rpm + v.slip)).toBe(true);
      expect(u.length()).toBeLessThan(45);
    }
    lab.dispose();
  });
});

describe("driving", () => {
  it("does not depend on the frame rate", async () => {
    const drive = async (frame: number): Promise<Vector3> => {
      const lab = await open();
      const v = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
      lab.vehicles.enter(v);
      for (let t = 0; t < 5 - 1e-9; t += frame) {
        lab.vehicles.restoreTransforms();
        lab.drive(1, t >= 2 - 1e-9 && t < 3 - 1e-9 ? 1 : 0);
        lab.world.advance(frame);
        lab.vehicles.updateVisuals(lab.world.alpha, frame);
      }
      lab.vehicles.restoreTransforms();
      const end = pos(v);
      lab.dispose();
      return end;
    };
    const reference = await drive(1 / 60);
    expect(reference.length()).toBeGreaterThan(50);
    for (const frame of [1 / 144, 1 / 30, 1 / 20]) expect(Vector3.Distance(await drive(frame), reference)).toBeLessThan(1);
  });

  it("is drawn between steps, and put back exactly", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
    v.body.setLinearVelocity(new Vector3(0, 0, 12));
    lab.vehicles.enter(v);
    lab.drive(1, 1);
    lab.run(0.5);
    const before = pos(v);
    lab.run(1 / 60);
    const after = pos(v);
    const wheel = v.node.getChildMeshes(true).find((m) => m.name.includes("wheel0"))!;
    lab.vehicles.updateVisuals(0, 0);
    const spin0 = wheel.rotationQuaternion!.clone();
    expect(Vector3.Distance(v.node.position, before)).toBeLessThan(1e-6);
    lab.vehicles.updateVisuals(0.5, 0);
    expect(Vector3.Distance(v.node.position, Vector3.Lerp(before, after, 0.5))).toBeLessThan(1e-6);
    expect(Math.abs(Quaternion.Dot(spin0, wheel.rotationQuaternion!))).toBeLessThan(0.999);
    expect(lab.vehicles.capture()[0].position[2]).toBe(after.z); // saves never see the drawn place
    lab.vehicles.restoreTransforms();
    expect(Vector3.Distance(v.node.position, after)).toBe(0);
    lab.dispose();
  });

  it("wheels follow the ground: one on a kerb is drawn higher", async () => {
    const lab = await open();
    const t = TUNING.buggy;
    lab.solid("kerb", new Vector3(0.5, 0.3, 0.8), at(t.wheel.halfTrack, t.axles[0].z, GROUND));
    const v = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
    lab.run(3);
    lab.vehicles.updateVisuals(1, 0);
    const wheels = v.node.getChildMeshes(true).filter((m) => m.name.includes("wheel"));
    const height = (i: number): number => {
      wheels[i].computeWorldMatrix(true);
      return Vector3.TransformCoordinates(wheels[i].position, v.node.computeWorldMatrix(true)).y - GROUND;
    };
    expect(height(0)).toBeCloseTo(0.15 + t.wheel.radius, 1); // front right, on the kerb
    expect(height(1)).toBeCloseTo(t.wheel.radius, 1);
    lab.dispose();
  });

  it("pushes back on a loose slab it accelerates over", async () => {
    const lab = await open();
    const slab = lab.factory.spawn({ kind: "box", material: "wood", size: new Vector3(4, 0.15, 6), position: at(0, 0, GROUND + 0.075), props: { friction: 0 } })!;
    lab.run(1);
    const v = lab.vehicles.spawn("buggy", at(0, 0, GROUND + 0.15), 0)!;
    lab.run(1);
    lab.vehicles.enter(v);
    lab.drive(1);
    lab.run(0.4);
    // On frictionless ground nothing else takes the push, so their momentum has to cancel.
    const forward = v.body.getLinearVelocity().z * TUNING.buggy.mass;
    const back = slab.body.getLinearVelocity().z * slab.props.mass;
    expect(forward).toBeGreaterThan(1000);
    expect(Math.abs(forward + back)).toBeLessThan(forward * 0.05);
    lab.dispose();
  });

  it("the truck knocks over a wall of boxes and keeps going", async () => {
    const lab = await open();
    const boxes = [];
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) boxes.push(lab.factory.spawn({ kind: "box", material: "wood", size: new Vector3(1, 1, 1), position: at(x - 1.5, 30, GROUND + 0.5 + y) })!);
    lab.run(0.5);
    const v = lab.vehicles.spawn("truck", at(0, 0), 0)!;
    lab.vehicles.enter(v);
    lab.drive(1);
    lab.run(7);
    expect(v.node.position.z).toBeGreaterThan(45);
    expect(upright(v)).toBeGreaterThan(0.95);
    const left = boxes.filter((b) => lab.factory.has(b));
    expect(left.every((b) => b.mesh.position.y < GROUND + 3.4)).toBe(true);
    expect(left.filter((b) => Math.hypot(b.mesh.position.x, b.mesh.position.z - 30) > 3).length).toBeGreaterThan(left.length / 2);
    lab.dispose();
  });

  it("does not drive through a wall", async () => {
    const lab = await open();
    lab.solid("wall", new Vector3(20, 6, 1), at(0, 30, GROUND + 3));
    for (const kind of VEHICLE_KINDS) {
      const v = lab.vehicles.spawn(kind, at(0, 0), 0)!;
      lab.vehicles.enter(v);
      v.body.setLinearVelocity(new Vector3(0, 0, TOP[kind]));
      lab.drive(1);
      lab.run(4);
      expect(v.node.position.z).toBeLessThan(29.5);
      lab.vehicles.remove(v);
    }
    lab.dispose();
  });

  it("wades through a ford and sinks slowly in deep water", async () => {
    const lab = await open();
    lab.water.add(at(0, 30, GROUND), new Vector3(20, 0.5, 10)); // half a metre deep
    const v = lab.vehicles.spawn("truck", at(0, 0), 0)!;
    lab.vehicles.enter(v);
    lab.drive(1);
    lab.run(8);
    expect(v.node.position.z).toBeGreaterThan(45);
    lab.vehicles.clear();

    lab.water.clear();
    lab.water.add(at(0, 0, GROUND + 10), new Vector3(20, 10, 20));
    for (const kind of VEHICLE_KINDS) {
      const deep = lab.vehicles.spawn(kind, at(0, 0, GROUND + 16), 0)!;
      lab.run(2);
      expect(deep.body.getLinearVelocity().y).toBeLessThan(-0.3);
      expect(deep.body.getLinearVelocity().y).toBeGreaterThan(-3);
      lab.run(20);
      expect(deep.wheelsOnGround).toBeGreaterThanOrEqual(4); // on the bottom, riding high because the water carries most of it
      expect(deep.node.position.y - GROUND).toBeLessThan(0.1);
      expect(upright(deep)).toBeGreaterThan(0.95);
      lab.vehicles.remove(deep);
    }
    lab.dispose();
  });
});

describe("VehicleSystem", () => {
  it("is moved by a blast once, unless a wall shelters it", async () => {
    const lab = await open();
    const blast = new ExplosionSystem(lab.world, lab.factory, null);
    blast.extraTargets = lab.vehicles.blastTargets;
    const v = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
    lab.run(2.5);
    const start = pos(v);
    lab.solid("shield", new Vector3(0.4, 4, 8), at(-2.5, 0, GROUND + 2));
    blast.detonate(at(-4, 0, GROUND + 0.5), 2);
    lab.run(0.5);
    expect(planar(pos(v), start)).toBeLessThan(0.02);
    blast.detonate(at(4, 0, GROUND + 0.5), 2);
    let pushes = 0;
    let last = 0;
    lab.run(0.3, () => {
      const speed = -v.body.getLinearVelocity().x;
      if (speed > last + 1) pushes++;
      last = speed;
    });
    lab.run(1);
    expect(pushes).toBe(1);
    expect(v.node.position.x).toBeLessThan(start.x - 0.5);
    lab.dispose();
  });

  it("lets the driver out beside the door, or on the free side, or not at all", async () => {
    const lab = await open();
    const gap = (p: Vector3): boolean => {
      // The capsule's middle and both ends have clear space on every side.
      for (const y of [-0.5, 0, 0.6]) {
        for (let a = 0; a < 8; a++) {
          const from = p.add(new Vector3(0, y, 0));
          const dir = new Vector3(Math.cos((a * Math.PI) / 4), 0, Math.sin((a * Math.PI) / 4));
          if (lab.world.raycast(from, from.add(dir.scale(CONFIG.player.capsuleRadius)))) return false;
        }
      }
      return true;
    };
    for (const kind of VEHICLE_KINDS) {
      const x = kind === "buggy" ? 0 : 60;
      const v = lab.vehicles.spawn(kind, at(x, 0), 0)!;
      expect(lab.vehicles.exit()).toBeNull(); // nobody is driving
      const out = (): Vector3 | null => {
        lab.vehicles.enter(v);
        return lab.vehicles.exit();
      };
      lab.run(1);
      const half = TUNING[kind].hull.half;
      const left = out()!;
      expect(lab.vehicles.driver).toBeNull();
      expect(left.x).toBeLessThan(x - half[0]);
      expect(left.y - CONFIG.player.capsuleHeight / 2 - GROUND).toBeCloseTo(0, 1);
      expect(gap(left)).toBe(true);

      lab.solid(`left-${kind}`, new Vector3(0.2, 4, 12), at(x - half[0] - 0.3, 0, GROUND + 2));
      const right = out()!;
      expect(right.x).toBeGreaterThan(x + half[0]);
      expect(gap(right)).toBe(true);

      lab.solid(`right-${kind}`, new Vector3(0.2, 4, 12), at(x + half[0] + 0.3, 0, GROUND + 2));
      const behind = out()!;
      expect(behind.z).toBeLessThan(-half[2]);
      expect(gap(behind)).toBe(true);

      for (const s of [1, -1]) lab.solid(`end-${kind}-${s}`, new Vector3(6, 4, 0.2), at(x, s * (half[2] + 0.4), GROUND + 2));
      const top = out()!;
      expect(top.y - CONFIG.player.capsuleHeight / 2).toBeGreaterThan(GROUND + 1);
      lab.solid(`lid-${kind}`, new Vector3(6, 0.2, 12), at(x, 0, GROUND + TUNING[kind].hull.centerY + half[1] + 0.6));
      expect(out()).toBeNull();
      expect(lab.vehicles.driver).toBe(v); // still in the seat
    }
    lab.dispose();
  });

  it("sets an overturned vehicle back on its wheels, facing the same way", async () => {
    const lab = await open(10);
    for (const kind of VEHICLE_KINDS) {
      const v = lab.vehicles.spawn(kind, at(0, 0), 1)!;
      lab.vehicles.all[0].place(pos(v).add(new Vector3(0, 3, 0)), Quaternion.RotationYawPitchRoll(1, 0, 3));
      lab.run(4);
      expect(upright(v)).toBeLessThan(0.3);
      const yaw = yawOf(v);
      lab.vehicles.recover(v);
      expect(v.body.getLinearVelocity().length()).toBe(0);
      expect(upright(v)).toBeGreaterThan(0.97);
      lab.run(2);
      expect(upright(v)).toBeGreaterThan(0.97);
      expect(Math.abs(yawOf(v) - yaw)).toBeLessThan(0.1);
      expect(v.wheelsOnGround).toBe(TUNING[kind].axles.length * 2);
      lab.vehicles.remove(v);
    }
    lab.dispose();
  });

  it("finds vehicles by name, body and distance to the bodywork", async () => {
    const lab = await open();
    const buggy = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
    const truck = lab.vehicles.spawn("truck", at(8, 0), 0)!;
    expect(lab.vehicles.byNodeName(`vehicle-${truck.id}`)).toBe(truck);
    expect(lab.vehicles.fromBody(buggy.body)).toBe(buggy);
    expect(lab.vehicles.byNodeName("vehicle-99")).toBeNull();
    const nose = TUNING.truck.hull.half[2];
    expect(lab.vehicles.nearest(at(8, nose + 1, GROUND + 1), 1.1)).toBe(truck);
    expect(lab.vehicles.nearest(at(8, nose + 1, GROUND + 1), 0.9)).toBeNull();
    expect(lab.vehicles.nearest(at(3, 0, GROUND + 1), 10)).toBe(buggy);
    lab.dispose();
  });

  it("captures and restores everything about each vehicle", async () => {
    const lab = await open();
    lab.vehicles.spawn("truck", at(20, 0), 2);
    const v = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
    lab.vehicles.enter(v);
    lab.drive(1, 1);
    lab.run(2);
    const saved = JSON.parse(JSON.stringify(lab.vehicles.capture()));
    lab.run(1);
    let gone = 0;
    lab.vehicles.onRemoved.push(() => {
      expect(lab.vehicles.driver === v).toBe(false);
      gone++;
    });
    lab.vehicles.restore(saved);
    expect(gone).toBe(2);
    expect(lab.vehicles.driver).toBeNull();
    const again = lab.vehicles.capture();
    expect(again.map((s) => [s.kind, s.id])).toEqual(saved.map((s: { kind: string; id: number }) => [s.kind, s.id]));
    again.forEach((s, i) => {
      for (const key of ["position", "rotation", "linearVelocity", "angularVelocity"] as const) {
        s[key].forEach((n, k) => {
          expect(n).toBeCloseTo(saved[i][key][k], 3);
        });
      }
    });
    lab.dispose();
  });

  it("leaves nothing behind when cleared, and stops at the limit", async () => {
    const lab = await open();
    const count = () => [lab.world.bodyCount, lab.scene.meshes.length, lab.scene.transformNodes.length, lab.scene.materials.length, lab.scene.geometries.length];
    const before = count();
    let lists = 0;
    lab.vehicles.onCastersChanged = () => lists++;
    for (let i = 0; i < CONFIG.vehicles.max; i++) expect(lab.vehicles.spawn(VEHICLE_KINDS[i % 2], at(i * 6, 0), 0)).not.toBeNull();
    expect(lab.vehicles.spawn("buggy", at(0, 20), 0)).toBeNull();
    expect(lists).toBe(CONFIG.vehicles.max);
    expect(lab.vehicles.casters.length).toBeGreaterThan(8);
    expect(lab.vehicles.casters.every((m) => !m.isPickable)).toBe(true);
    const winch = new Winch(lab.scene, lab.world, lab.vehicles);
    expect(winch.attach(lab.vehicles.all[0], at(0, 3, GROUND + 1), Vector3.Down())).toBe(true);
    winch.updateVisuals();
    lab.run(0.2);
    lab.vehicles.clear();
    expect(winch.attached).toBe(false);
    expect(lab.vehicles.casters.length).toBe(0);
    expect(lab.vehicles.blastTargets.length).toBe(0);
    expect(count()).toEqual(before);
    lab.dispose();
  });
});

describe("Winch", () => {
  it("pulls a vehicle up to an anchor, and stops at the shortest length", async () => {
    const lab = await open();
    lab.solid("post", new Vector3(1, 4, 1), at(0, 25, GROUND + 2));
    const winch = new Winch(lab.scene, lab.world, lab.vehicles);
    for (const kind of VEHICLE_KINDS) {
      const v = lab.vehicles.spawn(kind, at(0, 0), 0)!;
      lab.vehicles.enter(v);
      const eye = lab.vehicles.seat(v);
      expect(winch.attach(v, eye, Vector3.Backward())).toBe(false); // nothing there
      expect(winch.attach(v, eye, new Vector3(0, 1, 0))).toBe(false);
      expect(winch.attach(v, new Vector3(0, eye.y, eye.z), Vector3.Forward())).toBe(true);
      const start = winch.length;
      lab.run(1);
      expect(winch.length).toBe(start);
      expect(Math.abs(v.node.position.z)).toBeLessThan(0.05); // a rope only holds until it is wound in
      winch.reel(-CONFIG.vehicles.winch.reelSpeed);
      lab.run(3);
      expect(v.node.position.z).toBeGreaterThan(5);
      expect(v.speed).toBeLessThan(CONFIG.vehicles.winch.reelSpeed * 1.3);
      lab.run(12);
      expect(winch.length).toBeLessThan(3);
      expect(winch.length).toBeGreaterThanOrEqual(CONFIG.vehicles.winch.minLength);
      winch.release();
      expect(winch.attached).toBe(false);
      lab.vehicles.remove(v);
    }
    lab.dispose();
  });

  it("holds a vehicle that is pulling away, and lets it go when the anchor disappears", async () => {
    const lab = await open();
    lab.solid("post", new Vector3(1, 4, 1), at(0, 15, GROUND + 2));
    const winch = new Winch(lab.scene, lab.world, lab.vehicles);
    const v = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
    lab.vehicles.enter(v);
    winch.attach(v, new Vector3(0, GROUND + 1, 3), Vector3.Forward());
    lab.drive(-1);
    lab.run(5);
    expect(v.node.position.z).toBeGreaterThan(-0.4);
    expect(upright(v)).toBeGreaterThan(0.95);
    winch.release();

    lab.drive(0);
    const crate = lab.factory.spawn({ kind: "box", material: "wood", position: at(0, 8, GROUND + 0.5), size: new Vector3(1, 1, 1) })!;
    lab.run(1);
    expect(winch.attach(v, new Vector3(0, GROUND + 0.6, 3), Vector3.Forward())).toBe(true);
    const z = v.node.position.z;
    winch.reel(-2);
    lab.run(1.5);
    expect(crate.mesh.position.z).toBeLessThan(6.5); // the load comes to the parked vehicle, not the other way
    expect(Math.abs(v.node.position.z - z)).toBeLessThan(0.3);
    lab.factory.remove(crate); // its body is parked far below the world, ready for reuse
    lab.run(0.5);
    expect(winch.attached).toBe(false);
    expect(Math.abs(v.node.position.z - z)).toBeLessThan(0.5);
    lab.dispose();
  });

  it("the parked truck lifts a hanging load without creeping", async () => {
    const lab = await open();
    lab.solid("shelf", new Vector3(20, 1, 20), at(0, 0, GROUND + 20));
    const winch = new Winch(lab.scene, lab.world, lab.vehicles);
    const v = lab.vehicles.spawn("truck", at(0, 0, GROUND + 20.5), 0)!;
    const crate = lab.factory.spawn({ kind: "box", material: "concrete", position: at(0, 11.5, GROUND + 0.5), size: new Vector3(0.7, 0.7, 0.7) })!;
    lab.run(1);
    const start = pos(v);
    const hook = new Vector3(0, GROUND + 21.5, 12);
    expect(winch.attach(v, hook, crate.mesh.position.subtract(hook))).toBe(true);
    winch.reel(-2);
    lab.run(3);
    winch.reel(0);
    lab.run(3);
    expect(crate.mesh.position.y).toBeGreaterThan(GROUND + 3);
    expect(Vector3.Distance(pos(v), start)).toBeLessThan(0.15);
    lab.dispose();
  });
});

describe("VehicleCamera", () => {
  it("follows smoothly at uneven frame times and stays out of the scenery", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
    lab.vehicles.enter(v);
    v.body.setLinearVelocity(new Vector3(0, 0, 20));
    const camera = new VehicleCamera();
    lab.drive(1);
    lab.run(0.3);
    camera.reset(v);
    const gaps: number[] = [];
    for (let i = 0; i < 240; i++) {
      const frame = i % 3 === 0 ? 1 / 40 : 1 / 90;
      lab.vehicles.restoreTransforms();
      lab.world.advance(frame);
      lab.vehicles.updateVisuals(lab.world.alpha, frame);
      const view = camera.update(v, frame, lab.world);
      expect(view.position.y).toBeGreaterThan(GROUND + 0.3);
      gaps.push(v.node.position.z - view.position.z);
    }
    let jitter = 0;
    for (let i = 1; i < gaps.length; i++) jitter = Math.max(jitter, Math.abs(gaps[i] - gaps[i - 1]));
    expect(gaps[0]).toBeGreaterThan(3); // behind
    expect(jitter).toBeLessThan(0.02);

    lab.solid("behind", new Vector3(10, 10, 0.5), new Vector3(v.node.position.x, GROUND + 5, v.node.position.z - 3.5));
    const close = camera.update(v, 1 / 60, lab.world);
    expect(close.position.z).toBeGreaterThan(v.node.position.z - 3.25);
    lab.dispose();
  });

  it("looks around in both modes and swings back after a pause", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn("truck", at(0, 0), 0)!;
    const camera = new VehicleCamera();
    for (const mode of ["chase", "cockpit"] as const) {
      camera.mode = mode;
      camera.reset(v);
      const ahead = (): Vector3 => Vector3.Forward().applyRotationQuaternion(camera.update(v, 1 / 60, lab.world).rotation);
      expect(ahead().z).toBeGreaterThan(0.85);
      camera.look(Math.PI / 2, 0);
      expect(ahead().x).toBeGreaterThan(0.85); // to the right
      for (let i = 0; i < 300; i++) ahead();
      expect(ahead().z).toBeGreaterThan(0.85);
    }
    camera.reset(v);
    expect(Vector3.Distance(camera.update(v, 1 / 60, lab.world).position, lab.vehicles.seat(v))).toBeLessThan(1e-6);
    lab.dispose();
  });
});

describe("EngineSound", () => {
  it("is silent, and harmless, until sound is unlocked", async () => {
    const lab = await open();
    const v = lab.vehicles.spawn("buggy", at(0, 0), 0)!;
    const sound = new EngineSound(new SoundEngine());
    sound.update(v);
    sound.update(null);
    lab.dispose();
  });
});
