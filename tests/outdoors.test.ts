import { describe, expect, it } from "vitest";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { ENVIRONMENTS } from "../src/environments";
import { ProvingGrounds } from "../src/environments/ProvingGrounds";
import { generateTerrain } from "../src/environments/grounds/Terrain";
import { ExplosionSystem } from "../src/effects/Explosions";
import { GadgetSystem } from "../src/gadgets/GadgetSystem";
import { captureExperiment, restoreExperiment, validateExperiment, type ExperimentSystems } from "../src/persistence/Experiment";
import { VehicleSystem } from "../src/vehicles/VehicleSystem";
import type { Vehicle } from "../src/vehicles/types";
import { createLab, simulate } from "./helpers";

const ENV_IDS = ENVIRONMENTS.map((e) => e.id);

/** Nothing renders here, so world matrices (and with them `forward` and `up`) are refreshed by hand. */
const axes = (v: Vehicle) => {
  v.node.computeWorldMatrix(true);
  return { forward: v.node.forward, up: v.node.up };
};

/** The Proving Grounds with everything the App would connect to it. */
async function outdoors(populate = true) {
  const lab = await createLab(false);
  lab.env.dispose();
  const env = new ProvingGrounds();
  env.build({ scene: lab.scene, materials: lab.materials });
  lab.factory.bounds = env.bounds;
  const vehicles = new VehicleSystem(lab.scene, lab.world, lab.water);
  const explosions = new ExplosionSystem(lab.world, lab.factory, lab.destruction);
  const gadgets = new GadgetSystem(lab.scene, lab.world, lab.factory, lab.joints, explosions);
  if (populate) env.populate({ factory: lab.factory, fields: lab.fields, joints: lab.joints, water: lab.water, vehicles, gadgets });
  const systems: ExperimentSystems = {
    environmentId: env.id,
    world: lab.world,
    factory: lab.factory,
    joints: lab.joints,
    fields: lab.fields,
    water: lab.water,
    destruction: lab.destruction,
    vehicles,
    gadgets,
    roomBody: (name) => env.roomBody(name) ?? vehicles.byNodeName(name)?.body ?? null,
  };
  return { ...lab, env, vehicles, gadgets, systems, course: env.outdoor!.course };
}

describe("driving on the Proving Grounds", () => {
  it("both vehicles arrive standing on their wheels and stay put", async () => {
    const lab = await outdoors();
    simulate(lab.world, 4);
    expect(lab.vehicles.all.map((v) => v.kind).sort()).toEqual(["buggy", "truck"]);
    for (const v of lab.vehicles.all) {
      const p = v.node.position.clone();
      simulate(lab.world, 3);
      expect(Vector3.Distance(p, v.node.position)).toBeLessThan(0.05);
      expect(axes(v).up.y).toBeGreaterThan(0.99);
    }
    lab.dispose();
  });

  it.each(["buggy", "truck"] as const)("a %s can be driven round the whole road without leaving it for long", async (kind) => {
    const lab = await outdoors(false);
    const { road } = generateTerrain();
    const v = lab.vehicles.spawn(kind, new Vector3(road[0].x, road[0].y, road[0].z), Math.atan2(road[0].tx, road[0].tz))!;
    simulate(lab.world, 1);
    lab.vehicles.enter(v);
    let at = 0;
    let travelled = 0;
    let off = 0;
    let steps = 0;
    for (; steps < 60 * 200 && travelled < road.length; steps++) {
      const p = v.node.position;
      while (Math.hypot(road[(at + 1) % road.length].x - p.x, road[(at + 1) % road.length].z - p.z) < Math.hypot(road[at].x - p.x, road[at].z - p.z)) {
        at = (at + 1) % road.length;
        travelled++;
      }
      if (Math.hypot(road[at].x - p.x, road[at].z - p.z) > 6) off++;
      const aim = road[(at + 6) % road.length];
      const f = axes(v).forward;
      const turn = Math.atan2(aim.x - p.x, aim.z - p.z) - Math.atan2(f.x, f.z);
      const steer = Math.max(-1, Math.min(1, Math.atan2(Math.sin(turn), Math.cos(turn)) * 2.2));
      lab.vehicles.setInput({ throttle: v.speed < 11 ? 0.8 : 0, steer, handbrake: false });
      lab.world.step(1 / 60);
    }
    expect(travelled).toBeGreaterThanOrEqual(road.length);
    expect(off / steps).toBeLessThan(0.03);
    expect(axes(v).up.y).toBeGreaterThan(0.8);
    lab.dispose();
  }, 60000);

  it("the buggy clears both ramps and lands upright", async () => {
    for (const k of ProvingGrounds.KICKERS) {
      const lab = await outdoors(false);
      const v = lab.vehicles.spawn("buggy", new Vector3(k.x - 60, 4, k.z), Math.PI / 2)!;
      simulate(lab.world, 0.5);
      lab.vehicles.enter(v);
      let airborne = 0;
      let longest = 0;
      for (let i = 0; i < 60 * 9; i++) {
        const p = v.node.position;
        lab.vehicles.setInput({ throttle: p.x < k.x + 6 ? 1 : 0, steer: 0, handbrake: false });
        lab.world.step(1 / 60);
        airborne = v.airTime;
        longest = Math.max(longest, airborne);
      }
      expect(longest).toBeGreaterThan(0.45);
      expect(axes(v).up.y).toBeGreaterThan(0.8);
      lab.dispose();
    }
  }, 30000);
});

describe("the cannon at the tower", () => {
  it("is aimed well enough to break it", async () => {
    const lab = await outdoors();
    simulate(lab.world, 1);
    lab.gadgets.trigger(2);
    simulate(lab.world, 2);
    expect(lab.destruction.stats.bondsBroken).toBeGreaterThan(0);
    lab.dispose();
  });
});

describe("saving the Proving Grounds", () => {
  it("round-trips vehicles, gadgets, their hosts, ropes to vehicles and the hour", async () => {
    const src = await outdoors();
    simulate(src.world, 2);
    const crate = src.factory.spawn({ kind: "box", material: "wood", position: new Vector3(4, 5, -19) })!;
    const buggy = src.vehicles.all.find((v) => v.kind === "buggy")!;
    const hook = buggy.node.position.clone();
    const rope = src.joints.create("rope", crate, buggy.body, null, hook, Vector3.Up(), crate.mesh.position.clone())!;
    expect(rope).not.toBeNull();
    // Switched off before saving: the speed to come back to must survive.
    const running = src.joints.all.find((j) => j.kind === "motor")!.motorSpeed;
    expect(running).not.toBe(0);
    src.gadgets.trigger(1);
    expect(src.joints.all.find((j) => j.kind === "motor")!.motorSpeed).toBe(0);
    const data = captureExperiment(src.systems);
    data.timeOfDay = 21.5;
    const read = validateExperiment(JSON.parse(JSON.stringify(data)), ENV_IDS);
    expect(read.timeOfDay).toBe(21.5);

    const dst = await outdoors(false);
    const report = restoreExperiment(read, dst.systems);
    expect(report.skipped).toBe(0);
    expect(dst.vehicles.all.length).toBe(2);
    expect(dst.gadgets.all.length).toBe(src.gadgets.all.length);
    expect(dst.water.all[0].natural).toBe(true);
    for (const v of src.vehicles.all) {
      const twin = dst.vehicles.all.find((o) => o.id === v.id)!;
      expect(twin.kind).toBe(v.kind);
      expect(Vector3.Distance(twin.body.transformNode.position, v.body.transformNode.position)).toBeLessThan(1e-3);
    }
    const again = dst.joints.all.find((j) => j.kind === "rope")!;
    expect(again.ropeLength).toBeCloseTo(rope.ropeLength!, 5);
    // The relay still finds the motor it was wired to.
    const motor = dst.joints.all.find((j) => j.kind === "motor")!;
    expect(motor.motorSpeed).toBe(0);
    dst.gadgets.trigger(1);
    expect(motor.motorSpeed).toBeCloseTo(running, 5);
    src.dispose();
    dst.dispose();
  });

  it("still reads saves made before there were vehicles, and rejects broken ones", async () => {
    const lab = await outdoors();
    const raw = () => JSON.parse(JSON.stringify(captureExperiment(lab.systems)));
    const old = raw();
    delete old.vehicles;
    delete old.gadgets;
    delete old.timeOfDay;
    const read = validateExperiment(old, ENV_IDS);
    expect(read.vehicles).toEqual([]);
    expect(read.timeOfDay).toBeUndefined();

    const bad = (change: (d: any) => void) => {
      const d = raw();
      change(d);
      return () => validateExperiment(d, ENV_IDS);
    };
    expect(bad((d) => (d.vehicles[0].kind = "tank"))).toThrow(/Vehicle 1/);
    expect(bad((d) => (d.vehicles[1].position = [0, "x", 0]))).toThrow(/Vehicle 2/);
    expect(bad((d) => (d.vehicles[1].id = d.vehicles[0].id))).toThrow(/share an id/);
    expect(bad((d) => (d.gadgets[0].kind = "laser"))).toThrow(/Gadget 1/);
    expect(bad((d) => (d.gadgets[0].host = 99999))).toThrow(/missing object/);
    lab.dispose();
  });
});
