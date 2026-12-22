import { describe, expect, it } from "vitest";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { ChallengeSystem, type ChallengeStatus } from "../src/challenges/ChallengeSystem";
import { gateCrossing } from "../src/challenges/LapGoal";
import { RULES, lapTime } from "../src/challenges/rules";
import { ExplosionSystem } from "../src/effects/Explosions";
import type { CourseSpec, DemolitionJob, GateSpec, JobId } from "../src/environments/Outdoor";
import type { SandboxObject } from "../src/objects/ObjectFactory";
import { StructureSystem } from "../src/structures/StructureSystem";
import type { Vehicle } from "../src/vehicles/types";
import type { VehicleSystem } from "../src/vehicles/VehicleSystem";
import { createLab } from "./helpers";

const H = 1 / 60;
/** Gates at the corners of a 40 m square, driven clockwise seen from above. */
const GATES: GateSpec[] = [
  { position: new Vector3(0, 0, 0), yaw: 0, halfWidth: 4 },
  { position: new Vector3(20, 0, 20), yaw: Math.PI / 2, halfWidth: 4 },
  { position: new Vector3(40, 0, 0), yaw: Math.PI, halfWidth: 4 },
  { position: new Vector3(20, 0, -20), yaw: -Math.PI / 2, halfWidth: 4 },
];
/** Drives through every gate, and back to just short of the start line. */
const LAP = [new Vector3(0, 0.6, 20), new Vector3(40, 0.6, 20), new Vector3(40, 0.6, -20), new Vector3(0, 0.6, -20), new Vector3(0, 0.6, -10)];
const LAP_LENGTH = 160;

/** Stands in for a vehicle: the goals only read its state. */
interface FakeVehicle {
  id: number;
  node: TransformNode;
  body: PhysicsBody;
  wheelsOnGround: number;
}

async function setup(scores = new Map<string, number>()) {
  const lab = await createLab();
  const explosions = new ExplosionSystem(lab.world, lab.factory, lab.destruction);
  const vehicles = { driver: null as Vehicle | null, all: [] as Vehicle[] };
  const store = { read: (key: string) => scores.get(key) ?? null, write: (key: string, value: number) => void scores.set(key, value) };
  const goals = new ChallengeSystem(lab.world, lab.factory, vehicles as unknown as VehicleSystem, explosions, store);
  const tower = (): SandboxObject[] => [0, 1, 2].map((i) => lab.factory.spawn({ kind: "box", material: "wood", size: new Vector3(1, 1, 1), position: new Vector3(0, 0.5 + i, 14) })!);
  const course: CourseSpec = {
    gates: GATES,
    jobs: [],
    demolition: { center: new Vector3(0, 0, 14), radius: 5, targetHeight: 1.5, charges: 2, standPoint: new Vector3(0, 1, 4), standYaw: 0, build: tower },
  };
  goals.setCourse(course);
  const finished: Array<{ status: ChallengeStatus; record: boolean }> = [];
  goals.onFinish = (status, record) => finished.push({ status, record });
  const ctx = { factory: lab.factory, fields: lab.fields, joints: lab.joints, water: lab.water };

  const makeVehicle = (position: Vector3): FakeVehicle => {
    const node = new TransformNode("vehicle-1", lab.scene);
    node.position.copyFrom(position);
    node.rotationQuaternion = Quaternion.Identity();
    const v: FakeVehicle = { id: vehicles.all.length + 1, node, body: {} as PhysicsBody, wheelsOnGround: 4 };
    vehicles.all.push(v as unknown as Vehicle);
    return v;
  };
  const enter = (v: FakeVehicle | null) => {
    vehicles.driver = v as unknown as Vehicle | null;
  };
  /** Moves a vehicle in straight lines at a steady speed, a step at a time. */
  const drive = (v: FakeVehicle, points: readonly Vector3[], speed: number) => {
    for (const p of points) {
      for (;;) {
        const left = p.subtract(v.node.position);
        const stride = Math.min(left.length(), speed * H * lab.world.timeScale);
        if (stride < 1e-6) break;
        v.node.position.addInPlace(left.normalize().scaleInPlace(stride));
        lab.world.step(H);
      }
    }
  };
  const wait = (seconds: number, each?: () => void) => {
    for (let i = 0; i < Math.round(seconds / H); i++) {
      each?.();
      lab.world.step(H);
    }
  };
  return { ...lab, explosions, vehicles, goals, finished, scores, ctx, course, makeVehicle, enter, drive, wait };
}

describe("gates", () => {
  const gate: GateSpec = { position: new Vector3(10, 2, 5), yaw: Math.PI / 6, halfWidth: 3 };
  const ahead = new Vector3(Math.sin(gate.yaw), 0, Math.cos(gate.yaw));
  const right = new Vector3(Math.cos(gate.yaw), 0, -Math.sin(gate.yaw));
  const at = (along: number, side: number, up: number) => gate.position.add(ahead.scale(along)).add(right.scale(side)).add(new Vector3(0, up, 0));

  it("are passed forwards, between the posts and near the ground, at any speed", () => {
    expect(gateCrossing(gate, at(-0.3, 0, 0.6), at(0.3, 0, 0.6))).toBeCloseTo(0.5, 6);
    expect(gateCrossing(gate, at(-0.5, 2.9, 1), at(0.08, 2.9, 1))).toBeCloseTo(0.5 / 0.58, 6); // 35 m/s
    expect(gateCrossing(gate, at(0.3, 0, 0.6), at(-0.3, 0, 0.6))).toBeNull(); // backwards
    expect(gateCrossing(gate, at(-0.6, 0, 0.6), at(-0.1, 0, 0.6))).toBeNull(); // not there yet
    expect(gateCrossing(gate, at(-0.3, 3.1, 0.6), at(0.3, 3.1, 0.6))).toBeNull(); // outside the post
    expect(gateCrossing(gate, at(-0.3, -3.1, 0.6), at(0.3, -3.1, 0.6))).toBeNull();
    expect(gateCrossing(gate, at(-0.3, 0, 4), at(0.3, 0, 4))).not.toBeNull(); // jumping through
    expect(gateCrossing(gate, at(-0.3, 0, 12), at(0.3, 0, 12))).toBeNull(); // flying over
  });

  it("count once when a step ends exactly on the line", () => {
    expect(gateCrossing(gate, at(-0.5, 0, 0.6), gate.position.add(new Vector3(0, 0.6, 0)))).toBe(1);
    expect(gateCrossing(gate, gate.position.add(new Vector3(0, 0.6, 0)), at(0.5, 0, 0.6))).toBeNull();
  });
});

describe("timed lap", () => {
  it("times a full lap at 35 m/s in simulated time, whatever the time scale", async () => {
    for (const scale of [1, 0.25]) {
      const lab = await setup();
      lab.world.timeScale = scale;
      const car = lab.makeVehicle(new Vector3(0, 0.6, -10));
      lab.enter(car);
      lab.goals.start("lap", lab.ctx);
      expect(lab.goals.status).toMatchObject({ id: "lap", state: "ready", result: null, best: null });
      expect(lab.goals.nextGate).toBe(GATES[0]);
      lab.wait(1); // waiting before the line costs nothing
      const t0 = lab.world.simTime;
      lab.drive(car, LAP, 35);
      expect(lab.goals.status!.state).toBe("running");
      expect(lab.goals.nextGate).toBe(GATES[0]); // only the finish is left
      lab.drive(car, [new Vector3(0, 0.6, 5)], 35);
      expect(lab.finished.length).toBe(1);
      expect(lab.finished[0].record).toBe(true);
      expect(lab.finished[0].status.state).toBe("won");
      const time = lab.scores.get("lap")!;
      const average = (LAP_LENGTH + 15) / (lab.world.simTime - t0);
      expect(time).toBeGreaterThan(0);
      expect(time / (LAP_LENGTH / average)).toBeCloseTo(1, 1);
      expect(lab.goals.best("lap")).toBe(lapTime(time));
      expect(lab.finished[0].status.result).toBe(lapTime(time));
      lab.dispose();
    }
  });

  it("runs straight on into the next lap, and only a faster one is a record", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, -10));
    lab.enter(car);
    lab.goals.start("lap", lab.ctx);
    const times: number[] = [];
    for (const speed of [25, 15, 35]) {
      lab.drive(car, LAP, speed);
      times.push(lab.scores.get("lap") ?? Number.POSITIVE_INFINITY);
    }
    lab.drive(car, [new Vector3(0, 0.6, 5)], 35);
    expect(lab.finished.map((f) => f.record)).toEqual([true, false, true]);
    expect(times[1]).toBe(times[2]); // the slow lap in between changed nothing
    expect(lab.scores.get("lap")!).toBeLessThan(times[1]);
    lab.dispose();
  });

  it("driven the wrong way round never finishes", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, 5));
    lab.enter(car);
    lab.goals.start("lap", lab.ctx);
    const reverse = [new Vector3(0, 0.6, -20), new Vector3(40, 0.6, -20), new Vector3(40, 0.6, 20), new Vector3(0, 0.6, 20)];
    lab.drive(car, [...reverse, ...reverse], 30);
    expect(lab.goals.status!.state).toBe("ready");
    expect(lab.finished.length).toBe(0);
    lab.dispose();
  });

  it("backing out of a gate and through it again does not count it twice", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, -10));
    lab.enter(car);
    lab.goals.start("lap", lab.ctx);
    lab.drive(car, [new Vector3(0, 0.6, 20), new Vector3(25, 0.6, 20), new Vector3(15, 0.6, 20), new Vector3(25, 0.6, 20)], 20);
    expect(lab.goals.nextGate).toBe(GATES[2]);
    lab.dispose();
  });

  it("does not finish with a gate skipped: that one stays next, and the start line starts over", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, -10));
    lab.enter(car);
    lab.goals.start("lap", lab.ctx);
    // Past gate 2 outside its posts
    lab.drive(car, [new Vector3(0, 0.6, 20), new Vector3(50, 0.6, 20), new Vector3(50, 0.6, -20), new Vector3(0, 0.6, -20), new Vector3(0, 0.6, -10)], 30);
    expect(lab.goals.nextGate).toBe(GATES[2]);
    lab.drive(car, [new Vector3(0, 0.6, 10)], 30);
    expect(lab.finished.length).toBe(0);
    expect(lab.goals.nextGate).toBe(GATES[1]);
    lab.drive(car, [...LAP, new Vector3(0, 0.6, 5)], 30);
    expect(lab.finished.length).toBe(1);
    // The time is that of the fresh lap, not of both.
    expect(lab.scores.get("lap")!).toBeLessThan((LAP_LENGTH + 25) / 30);
    lab.dispose();
  });

  it("ends when the driver gets out, and being moved does not pass gates", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, -10));
    lab.enter(car);
    lab.goals.start("lap", lab.ctx);
    lab.drive(car, [new Vector3(0, 0.6, 20)], 30);
    lab.enter(null);
    lab.wait(0.1);
    expect(lab.finished.length).toBe(1);
    expect(lab.finished[0]).toMatchObject({ record: false, status: { state: "lost" } });
    expect(lab.scores.size).toBe(0);
    lab.enter(car);
    lab.wait(0.1);
    expect(lab.goals.nextGate).toBe(GATES[0]);
    car.node.position.set(0, 0.6, -10);
    lab.wait(0.1);
    car.node.position.set(0, 0.6, 10); // carried over the line
    lab.wait(0.1);
    expect(lab.goals.nextGate).toBe(GATES[0]);
    lab.dispose();
  });
});

describe("longest jump", () => {
  /** Leaves the ground, flies for `seconds` covering `distance`, lands, and stays put in the given attitude. */
  function jump(lab: Awaited<ReturnType<typeof setup>>, car: FakeVehicle, distance: number, seconds: number, attitude = Quaternion.Identity(), wheelsAfter = 4) {
    lab.wait(0.2);
    car.wheelsOnGround = 0;
    const steps = Math.round(seconds / H);
    for (let i = 1; i <= steps; i++) {
      if (i === steps) car.wheelsOnGround = wheelsAfter;
      car.node.position.x += distance / steps;
      lab.world.step(H);
    }
    car.node.rotationQuaternion!.copyFrom(attitude);
    lab.wait(RULES.jump.settle + 0.1);
  }

  it("measures the flight when it ends on the wheels, and keeps the best", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, 0));
    lab.enter(car);
    lab.goals.start("jump", lab.ctx);
    jump(lab, car, 12, 1);
    expect(lab.goals.status).toMatchObject({ state: "won", best: "12.0 m" });
    expect(lab.scores.get("jump")).toBeCloseTo(12, 3);
    jump(lab, car, 8, 0.8);
    jump(lab, car, 20, 1.5);
    expect(lab.finished.map((f) => f.record)).toEqual([true, false, true]);
    expect(lab.scores.get("jump")).toBeCloseTo(20, 3);
    lab.dispose();
  });

  it("ignores hops shorter than half a second", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, 0));
    lab.enter(car);
    lab.goals.start("jump", lab.ctx);
    jump(lab, car, 9, 0.4);
    expect(lab.finished.length).toBe(0);
    expect(lab.goals.status!.state).toBe("ready");
    lab.dispose();
  });

  it("does not count a crash", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, 0));
    lab.enter(car);
    lab.goals.start("jump", lab.ctx);
    jump(lab, car, 25, 1.2, Quaternion.RotationAxis(Vector3.Forward(), Math.PI / 2)); // touched down, then rolled over
    expect(lab.finished.length).toBe(1);
    expect(lab.finished[0]).toMatchObject({ record: false, status: { state: "lost", result: "Crashed" } });
    expect(lab.scores.size).toBe(0);
    lab.dispose();
  });

  it("ends a flight when the bodywork hits something, so sliding on the roof adds nothing", async () => {
    const lab = await setup();
    lab.destruction.setLevel(0);
    // A real body this time: contacts come from the engine. No wheels ever touch.
    const block = lab.factory.spawn({ kind: "box", material: "ice", size: new Vector3(1.8, 0.8, 3), position: new Vector3(-6, 4, 14) })!;
    const car = lab.makeVehicle(Vector3.Zero());
    (car as { node: unknown }).node = block.mesh;
    car.body = block.body;
    lab.enter(car);
    lab.goals.start("jump", lab.ctx);
    lab.wait(H);
    car.wheelsOnGround = 0;
    block.body.setLinearVelocity(new Vector3(6, 0, 0));
    lab.wait(2.5);
    expect(lab.finished.length).toBe(1);
    const slid = block.mesh.position.x + 6;
    const flown = 6 * Math.sqrt((2 * 3.6) / 9.81);
    expect(slid).toBeGreaterThan(flown + 2);
    expect(lab.scores.get("jump")! / flown).toBeCloseTo(1, 1);
    lab.goals.cancel();
    await new Promise((done) => setTimeout(done, 5)); // Babylon drops observers on the next tick
    expect(lab.world.onContact.observers.length).toBe(1); // the destruction system's own
    lab.dispose();
  });

  it("forgets a flight when the driver gets out", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(0, 0.6, 0));
    lab.enter(car);
    lab.goals.start("jump", lab.ctx);
    lab.wait(0.2);
    car.wheelsOnGround = 0;
    lab.wait(0.8, () => (car.node.position.x += 0.2));
    expect(lab.goals.status!.state).toBe("running");
    lab.enter(null);
    car.wheelsOnGround = 4;
    lab.wait(1);
    lab.enter(car);
    lab.wait(1);
    expect(lab.goals.status!.state).toBe("ready");
    expect(lab.finished.length).toBe(0);
    lab.dispose();
  });
});

describe("demolition", () => {
  const nudge = (lab: Awaited<ReturnType<typeof setup>>) => {
    for (const o of lab.factory.all) if (o.mesh.position.y > 1.2) o.body.setLinearVelocity(new Vector3(o.mesh.position.y > 2 ? 3 : -3, 1, 0));
  };

  it("is won once the structure is down, with blasts and cannon shots both counting as charges", async () => {
    const lab = await setup();
    lab.goals.start("demolition", lab.ctx);
    expect(lab.goals.status!.state).toBe("running");
    expect(lab.factory.count).toBe(3);
    lab.wait(2);
    expect(lab.goals.status!.state).toBe("running"); // it stands
    lab.explosions.detonate(new Vector3(0, 8, -20), 0); // far away, but a charge is a charge
    lab.goals.registerShot();
    lab.wait(0.1);
    expect(lab.goals.status!.detail).toContain("No charges left");
    nudge(lab);
    lab.wait(5);
    expect(lab.goals.status).toMatchObject({ state: "won", result: "Down with 2 charges", best: "2 charges" });
    expect(lab.finished.length).toBe(1);
    expect(lab.scores.get("demolition")).toBe(2);
    lab.dispose();
  });

  it("is lost eight seconds after the last charge if it still stands", async () => {
    const lab = await setup();
    lab.goals.start("demolition", lab.ctx);
    lab.goals.registerShot();
    lab.wait(9);
    expect(lab.goals.status!.state).toBe("running"); // a charge is left, no hurry
    lab.goals.registerShot();
    lab.wait(RULES.demolition.grace - 0.2);
    expect(lab.goals.status!.state).toBe("running");
    lab.wait(0.4);
    expect(lab.goals.status).toMatchObject({ state: "lost", result: "Still standing" });
    nudge(lab);
    lab.wait(4);
    expect(lab.finished.length).toBe(1); // too late
    expect(lab.scores.size).toBe(0);
    lab.dispose();
  });

  it("is lost by using more charges than allowed", async () => {
    const lab = await setup();
    lab.goals.start("demolition", lab.ctx);
    for (let i = 0; i < 3; i++) lab.explosions.detonate(new Vector3(i, 8, -20), 0);
    lab.wait(0.1);
    expect(lab.goals.status).toMatchObject({ state: "lost", result: "Too many charges" });
    lab.dispose();
  });

  it("is void when any vehicle enters the site, and does not count without a charge", async () => {
    const lab = await setup();
    const car = lab.makeVehicle(new Vector3(20, 0.6, 14));
    lab.goals.start("demolition", lab.ctx);
    lab.wait(0.2);
    nudge(lab);
    lab.wait(4);
    expect(lab.goals.status!.state).toBe("running"); // flat, but by hand
    car.node.position.x = 4;
    lab.wait(0.1);
    expect(lab.finished.length).toBe(1);
    expect(lab.finished[0].status.state).toBe("lost");
    expect(lab.scores.size).toBe(0);
    lab.dispose();
  });

  it("each run starts from a clean site and leaves everything else alone", async () => {
    const lab = await setup();
    lab.explosions.detonate(new Vector3(0, 8, -20), 0); // still in progress as the run starts
    const rubble = lab.factory.spawn({ kind: "box", position: new Vector3(3, 0.3, 14), generation: 1 })!;
    const elsewhere = lab.factory.spawn({ kind: "box", position: new Vector3(12, 0.3, 14) })!;
    lab.goals.start("demolition", lab.ctx);
    lab.wait(0.2);
    expect(lab.goals.status!.detail).toContain("2 charges left");
    expect(lab.factory.has(rubble)).toBe(false);
    expect(lab.factory.has(elsewhere)).toBe(true);
    const thrown = [...lab.factory.all].find((o) => o.mesh.position.y > 2)!;
    thrown.mesh.position.set(0, 0.5, -10);
    lab.goals.start("demolition", lab.ctx);
    expect(lab.factory.has(thrown)).toBe(false); // a piece of the old structure, though it left the site
    expect(lab.factory.count).toBe(4);
    lab.dispose();
  });

  it("fragments of the structure count as part of it, a cannon ball does not", async () => {
    const lab = await setup();
    lab.goals.start("demolition", lab.ctx);
    for (const o of [...lab.factory.all]) lab.factory.remove(o);
    const held = { isStatic: true };
    const ball = lab.factory.spawn({ kind: "sphere", material: "steel", position: new Vector3(0, 6, 14), props: held })!;
    const shard = lab.factory.spawn({ kind: "box", position: new Vector3(0, 5, 14), generation: 1, props: held })!;
    lab.goals.registerShot();
    lab.wait(2);
    expect(lab.goals.status!.state).toBe("running");
    lab.factory.remove(shard);
    lab.wait(1.1);
    expect(lab.goals.status!.state).toBe("won");
    expect(lab.factory.has(ball)).toBe(true);
    lab.dispose();
  });
});

/** Two jobs on the same 4 m steel pillar, with a 2 m "house" beside it that has to survive. */
async function jobSetup() {
  const lab = await setup();
  const structures = new StructureSystem(lab.scene, lab.world, lab.factory, lab.destruction);
  const store = { read: (key: string) => lab.scores.get(key) ?? null, write: (key: string, value: number) => void lab.scores.set(key, value) };
  const goals = new ChallengeSystem(lab.world, lab.factory, lab.vehicles as unknown as VehicleSystem, lab.explosions, store, structures);
  const finished: Array<{ status: ChallengeStatus; record: boolean }> = [];
  goals.onFinish = (status, record) => finished.push({ status, record });
  const pile = (name: string, x: number, storeys: number) => {
    const members = Array.from({ length: storeys }, (_, i) => lab.factory.spawn({ kind: "box", material: "steel", size: new Vector3(1, 1, 1), position: new Vector3(x, 0.5 + i, 14) })!);
    structures.build({ name, members, groundAt: () => 0 });
  };
  const job = (id: JobId, zone: DemolitionJob["zone"]): DemolitionJob => ({
    id,
    structure: "pillar",
    center: new Vector3(0, 0, 14),
    targetHeight: 3.5,
    charges: 3,
    zone,
    protects: ["house"],
    standPoint: new Vector3(0, 1, 4),
    standYaw: 0,
    rebuild: () => {
      for (const name of ["pillar", "house"]) structures.demolish(name);
      pile("pillar", 0, 4);
      pile("house", -6, 2);
    },
  });
  goals.setCourse({ gates: [], demolition: null, jobs: [job("block", { center: new Vector3(0, 0, 14), halfX: 2, halfZ: 2 }), job("chimney", null)] });
  const pieces = (name: string) => [...lab.factory.all].filter((o) => structures.originOf(o) === name).sort((a, b) => a.mesh.position.y - b.mesh.position.y);
  /** A blast that harms nothing. */
  const waste = () => lab.explosions.detonate(new Vector3(0, 8, -20), 0);
  return { ...lab, structures, goals, finished, pieces, waste };
}

describe("demolition jobs", () => {
  it("are won once a real blast has brought the building down and it lies still", async () => {
    const lab = await jobSetup();
    lab.goals.start("chimney", lab.ctx);
    expect(lab.goals.status).toMatchObject({ id: "chimney", state: "running", detail: "3 charges left · 4.0 m standing, get it under 3.5 m", best: null });
    lab.wait(3);
    expect(lab.goals.status!.state).toBe("running");
    lab.explosions.detonate(new Vector3(0.75, 0.5, 14), 2);
    let highest = 0;
    for (let i = 0; i < 600 && lab.goals.status!.state === "running"; i++) {
      highest = Math.max(...lab.pieces("pillar").map((o) => o.body.getLinearVelocity().length()));
      lab.wait(H);
    }
    expect(lab.goals.status).toMatchObject({ state: "won", result: "Down with 1 charge", best: "1 charge" });
    expect(highest).toBeLessThan(1);
    expect(lab.finished.length).toBe(1);
    lab.dispose();
  });

  it("are not judged while the building is still coming down, not even after the grace time", async () => {
    const lab = await jobSetup();
    lab.goals.start("block", lab.ctx);
    for (let i = 0; i < 3; i++) lab.goals.registerShot();
    lab.wait(RULES.job.grace - 0.6);
    expect(lab.goals.status!.detail).toBe("No charges left · 4.0 m standing, get it under 3.5 m · 1 s");
    lab.world.setGravity(new Vector3(0, -2, 0)); // slow motion
    lab.factory.remove(lab.pieces("pillar")[0]);
    lab.wait(0.8);
    expect(lab.goals.status!.state).toBe("running");
    expect(lab.goals.status!.detail).toMatch(/^Coming down · 3\.\d m high$/);
    lab.world.setGravity(new Vector3(0, -9.81, 0));
    lab.wait(4);
    expect(lab.goals.status).toMatchObject({ state: "won", result: "Down with 3 charges" });
    lab.dispose();
  });

  it("are lost when it still stands, with the height that is left", async () => {
    const lab = await jobSetup();
    lab.goals.start("block", lab.ctx);
    lab.goals.registerShot();
    lab.wait(RULES.job.grace + 1);
    expect(lab.goals.status!.state).toBe("running"); // charges are left, no hurry
    for (let i = 0; i < 2; i++) lab.goals.registerShot();
    lab.wait(RULES.job.grace - 0.2);
    expect(lab.goals.status!.state).toBe("running");
    lab.wait(0.4);
    expect(lab.goals.status).toMatchObject({ state: "lost", result: "Still 4.0 m standing" });
    expect(lab.scores.size).toBe(0);
    lab.dispose();
  });

  it("count blasts and shots alike, and are lost with one too many", async () => {
    const lab = await jobSetup();
    lab.goals.start("block", lab.ctx);
    lab.waste();
    lab.waste();
    lab.wait(0.1);
    expect(lab.goals.status!.detail).toContain("1 charge left");
    lab.goals.registerShot();
    lab.wait(0.1);
    expect(lab.goals.status!.state).toBe("running");
    lab.goals.registerShot();
    lab.wait(0.1);
    expect(lab.goals.status).toMatchObject({ state: "lost", result: "Too many charges" });
    lab.dispose();
  });

  it("are lost as soon as a protected building loses a member", async () => {
    const lab = await jobSetup();
    lab.goals.start("block", lab.ctx);
    lab.waste();
    lab.wait(0.5);
    expect(lab.goals.status!.state).toBe("running");
    const top = lab.pieces("house")[1];
    lab.destruction.registerImpact(top, top.props.mass * 12, null);
    lab.wait(0.1);
    expect(lab.goals.status).toMatchObject({ state: "lost", result: "The house next door was hit" });
    lab.dispose();
  });

  it("are lost when too much of the rubble lies outside the zone, judged by what is left of it", async () => {
    for (const cleared of [false, true]) {
      const lab = await jobSetup();
      lab.goals.start("block", lab.ctx);
      lab.waste();
      lab.factory.remove(lab.pieces("pillar")[0]);
      const top = lab.pieces("pillar")[2];
      lab.destruction.registerImpact(top, top.props.mass * 6.5, null); // knocked off the rest
      top.body.setLinearVelocity(new Vector3(9, 2, 0));
      lab.wait(0.8);
      expect(lab.goals.status!.detail).toContain("33% outside the zone");
      if (cleared) lab.factory.remove(top);
      lab.wait(6);
      expect(lab.goals.status).toMatchObject(cleared ? { state: "won" } : { state: "lost", result: "33% fell outside the zone" });
      lab.dispose();
    }
  });

  it("can be run again after the end, each with its own score", async () => {
    const lab = await jobSetup();
    const run = (id: JobId, spent: number) => {
      lab.goals.start(id, lab.ctx);
      expect(lab.goals.status!.detail).toContain("3 charges left · 4.0 m standing");
      expect(lab.pieces("pillar").length).toBe(4);
      expect(lab.factory.count).toBe(6);
      lab.wait(0.2);
      for (let i = 0; i < spent; i++) lab.goals.registerShot();
      lab.factory.remove(lab.pieces("pillar")[0]);
      lab.wait(4);
      expect(lab.goals.status).toMatchObject({ id, state: "won" });
    };
    run("block", 2);
    run("block", 3);
    run("chimney", 3);
    run("block", 1);
    expect(lab.finished.map((f) => f.record)).toEqual([true, false, true, true]);
    expect([...lab.scores]).toEqual([["block", 1], ["chimney", 3]]);
    expect(lab.goals.best("bridge")).toBeNull();
    // A blast still spreading as the run starts neither counts nor strikes the new building.
    lab.explosions.detonate(new Vector3(0.75, 0.5, 14), 2);
    lab.goals.start("block", lab.ctx);
    lab.wait(1);
    expect(lab.goals.status!.detail).toContain("3 charges left · 4.0 m standing");
    lab.dispose();
  });

  it("say so when the building does not fit under the object limit", async () => {
    const lab = await jobSetup();
    lab.factory.maxObjects = 6;
    lab.goals.start("block", lab.ctx);
    lab.wait(0.1);
    expect(lab.goals.status).toMatchObject({ state: "lost", result: "Too many objects in the world to build it" });
    lab.dispose();
  });
});

describe("scores and course", () => {
  it("lists only what the course offers, and starts nothing else", async () => {
    const lab = await jobSetup();
    expect(lab.goals.available()).toEqual(["block", "chimney"]);
    for (const id of ["lap", "jump", "demolition", "bridge"] as const) {
      lab.goals.start(id, lab.ctx);
      expect(lab.goals.status).toBeNull();
    }
    lab.goals.setCourse(lab.course);
    expect(lab.goals.available()).toEqual(["lap", "jump", "demolition"]);
    lab.goals.setCourse(null);
    expect(lab.goals.available()).toEqual([]);
    lab.dispose();
  });

  it("treats impossible stored scores as none", async () => {
    for (const junk of [Number.NaN, -5, 0, Number.POSITIVE_INFINITY, "12" as unknown as number]) {
      const lab = await setup(new Map([["lap", junk], ["jump", junk], ["demolition", junk]]));
      for (const id of ["lap", "jump", "demolition"] as const) expect(lab.goals.best(id)).toBeNull();
      lab.goals.start("demolition", lab.ctx);
      for (const o of [...lab.factory.all]) lab.factory.remove(o);
      lab.goals.registerShot();
      lab.wait(1.2);
      expect(lab.finished[0].record).toBe(true);
      expect(lab.scores.get("demolition")).toBe(1);
      lab.dispose();
    }
    const lab = await setup(new Map([["lap", 83.456], ["demolition", 1]]));
    expect(lab.goals.best("lap")).toBe("1:23.46");
    expect(lab.goals.best("demolition")).toBe("1 charge");
    expect(lab.goals.status).toBeNull(); // readable without a goal in play
    lab.dispose();
  });

  it("has no status without a goal, and none can start without a course", async () => {
    const lab = await setup();
    lab.goals.start("lap", lab.ctx);
    lab.goals.cancel();
    expect(lab.goals.status).toBeNull();
    expect(lab.goals.nextGate).toBeNull();
    lab.goals.start("jump", lab.ctx);
    lab.goals.setCourse(null);
    expect(lab.goals.status).toBeNull();
    lab.goals.start("demolition", lab.ctx);
    expect(lab.goals.status).toBeNull();
    expect(lab.factory.count).toBe(0);
    lab.dispose();
  });
});
