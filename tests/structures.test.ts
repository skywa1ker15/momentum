import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { describe, expect, it } from "vitest";
import { ExplosionSystem } from "../src/effects/Explosions";
import { BaseEnvironment, type EnvironmentContext, type LightRig } from "../src/environments/Environment";
import type { SandboxObject } from "../src/objects/ObjectFactory";
import { captureExperiment, restoreExperiment, validateExperiment, type ExperimentSystems } from "../src/persistence/Experiment";
import { bearingDepth, brickChimney, concreteBlock, townHouse, trussBridge, TOWER_BLOCK, type Frame } from "../src/structures/buildings";
import { Settling } from "../src/structures/Settling";
import { GROUND, StressSolver, type BondSpec, type Utilisation } from "../src/structures/StressSolver";
import { StructureSystem, type Structure } from "../src/structures/StructureSystem";
import { VehicleSystem } from "../src/vehicles/VehicleSystem";
import { Winch } from "../src/vehicles/Winch";
import { createLab, simulate } from "./helpers";

const ROAD = 7;

/** An open concrete yard, with the two ledges a bridge rests on when asked for. */
class Yard extends BaseEnvironment {
  readonly id = "yard";
  readonly name = "Yard";
  readonly spawnPoint = new Vector3(0, 1, -40);
  readonly spawnYaw = 0;
  readonly center = Vector3.Zero();
  readonly lightRig = null as unknown as LightRig;
  constructor(private readonly ledges = false) {
    super();
  }
  build({ scene }: EnvironmentContext): void {
    this.scene = scene;
    const material = new StandardMaterial("yard", scene);
    this.block("floor", new Vector3(300, 1, 300), new Vector3(0, -0.5, 0), material);
    const top = ROAD - bearingDepth();
    if (this.ledges) for (const s of [-1, 1]) this.block(`ledge-${s}`, new Vector3(4, top, 12), new Vector3(s * 20, top / 2, 0), material);
  }
  populate(): void {}
}

async function yard(ledges = false) {
  const lab = await createLab(false, new Yard(ledges));
  lab.factory.maxObjects = 1100;
  const structures = new StructureSystem(lab.scene, lab.world, lab.factory, lab.destruction);
  const settling = new Settling(lab.world, lab.factory, (o) => structures.isJoined(o));
  settling.enabled = true;
  const explosions = new ExplosionSystem(lab.world, lab.factory, lab.destruction);
  explosions.onStir = (o) => settling.disturb(o);
  let failures = 0;
  structures.onFailure = () => failures++;
  const build = (name: string, f: Frame, groundAt = (_x: number, _z: number) => 0): Structure => structures.build({ name, members: f.members, gussets: f.gussets, groundAt });
  const top = () => Math.max(0, ...[...lab.factory.all].map((o) => o.mesh.position.y));
  return { ...lab, structures, settling, explosions, build, top, failures: () => failures };
}

const at = (o: SandboxObject) => o.mesh.position;
const foot = (o: SandboxObject) => at(o).y - o.size.y / 2;

describe("stress solver", () => {
  const strength = { compression: 1e6, tension: 1e6, shear: 1e6 };
  const face = (a: number, b: number, y: number, side = 1): BondSpec => ({ a, b, point: [0, y, 0], normal: [0, b === GROUND ? -1 : 1, 0], side1: [1, 0, 0], side2: [0, 0, 1], width1: side, width2: side, length: 1, modulus: 1e10, strength });
  const read = (s: StressSolver, i: number) => ({ ...s.utilisation(i, { total: 0, compression: 0, tension: 0, shear: 0 } as Utilisation) });

  it("carries a stack's weight down to the ground", () => {
    const s = new StressSolver([[0, 0.5, 0], [0, 1.5, 0], [0, 2.5, 0]], [face(0, GROUND, 0), face(0, 1, 1), face(1, 2, 2)]);
    for (let i = 0; i < 3; i++) s.setLoad(i, 0, -1e5, 0);
    expect(s.solve(200)).toBe(true);
    expect(read(s, 0).compression).toBeCloseTo(0.3, 3);
    expect(read(s, 1).compression).toBeCloseTo(0.2, 3);
    expect(read(s, 2).compression).toBeCloseTo(0.1, 3);
    expect(read(s, 0).tension).toBeCloseTo(0, 3);
  });

  it("gives a cantilever the bending moment and shear of beam theory", () => {
    // 1 m cubes sticking out from a wall at x = 0, loaded at the tip.
    const n = 4;
    const bonds = Array.from({ length: n }, (_, i): BondSpec => ({ a: i, b: i === 0 ? GROUND : i - 1, point: [i, 0, 0], normal: [-1, 0, 0], side1: [0, 1, 0], side2: [0, 0, 1], width1: 1, width2: 1, length: 1, modulus: 1e10, strength }));
    const s = new StressSolver(Array.from({ length: n }, (_, i) => [i + 0.5, 0, 0] as const), bonds);
    s.setLoad(n - 1, 0, -1e4, 0);
    expect(s.solve(500)).toBe(true);
    for (let i = 0; i < n; i++) {
      const moment = 1e4 * (n - 0.5 - i);
      expect(read(s, i).tension).toBeCloseTo((6 * moment) / 1e6, 3);
      expect(read(s, i).shear).toBeCloseTo((1.5 * 1e4) / 1e6, 3);
    }
  });

  it("moves the load to the remaining supports when one goes", () => {
    const beam = (x: number): BondSpec => ({ ...face(0, GROUND, 0, 0.5), point: [x, 0, 0] });
    const s = new StressSolver([[0, 0.5, 0]], [beam(-2), beam(0), beam(2)]);
    s.setLoad(0, 0, -3e5, 0);
    s.solve(200);
    const before = read(s, 1).total;
    s.removeBond(0);
    expect(s.settled).toBe(false);
    s.solve(200);
    expect(read(s, 1).total).toBeGreaterThan(before * 1.2);
  });
});

describe("structures", () => {
  it.each([
    ["block", (f: Parameters<typeof concreteBlock>[0]) => concreteBlock(f, Vector3.Zero())],
    ["chimney", (f: Parameters<typeof concreteBlock>[0]) => brickChimney(f, Vector3.Zero())],
    ["house", (f: Parameters<typeof concreteBlock>[0]) => townHouse(f, Vector3.Zero())],
  ])("the %s stands by itself with a margin, and costs no movement", async (name, make) => {
    const lab = await yard();
    const s = lab.build(name, make(lab.factory));
    const before = s.members.map((m) => at(m).clone());
    simulate(lab.world, 3);
    expect(s.standing.size).toBe(s.members.length);
    expect(lab.failures()).toBe(0);
    expect(Math.max(...s.stress)).toBeGreaterThan(0.02);
    expect(Math.max(...s.stress)).toBeLessThan(0.7);
    expect(s.members.every((m, i) => at(m).equals(before[i]))).toBe(true);
    lab.dispose();
  });

  it("brings the whole block down when one row of ground-floor columns goes, floor by floor", async () => {
    const lab = await yard();
    const s = lab.build("block", concreteBlock(lab.factory, Vector3.Zero(), { ...TOWER_BLOCK, storeys: 8 }));
    simulate(lab.world, 0.5);
    for (const m of s.members.filter((m) => foot(m) < 0.1 && at(m).z < -5)) lab.factory.remove(m);
    simulate(lab.world, 0.3);
    expect(s.standing.size).toBeGreaterThan(s.members.length * 0.8); // it does not simply vanish
    simulate(lab.world, 14);
    expect(lab.top()).toBeLessThan(12);
    expect([...lab.factory.all].every((o) => lab.structures.originOf(o) === "block")).toBe(true);
    lab.dispose();
  }, 60000);

  it("fells the chimney towards the side its base was cut on", async () => {
    for (const side of [1, -1]) {
      const lab = await yard();
      const s = lab.build("chimney", brickChimney(lab.factory, Vector3.Zero()));
      for (const m of s.members.filter((m) => foot(m) < 0.1 && at(m).x * side > 0)) lab.factory.remove(m);
      simulate(lab.world, 14);
      let mass = 0;
      let x = 0;
      for (const o of lab.factory.all) {
        mass += o.props.mass;
        x += at(o).x * o.props.mass;
      }
      expect(lab.top()).toBeLessThan(8);
      expect((x / mass) * side).toBeGreaterThan(6);
      lab.dispose();
    }
  }, 60000);

  it("drops the bridge when both lower chords are cut in the middle, and the truck with it", async () => {
    const lab = await yard(true);
    const s = lab.build("bridge", trussBridge(lab.factory, new Vector3(0, ROAD, 0)), (x) => (Math.abs(x) > 18 ? ROAD - bearingDepth() : 0));
    const vehicles = new VehicleSystem(lab.scene, lab.world, lab.water);
    lab.structures.loadSources.push((add) => vehicles.wheelLoads(add));
    lab.structures.onRelease = () => vehicles.wakeAll();
    simulate(lab.world, 1);
    const calm = [...s.stress];
    const truck = vehicles.spawn("truck", new Vector3(3, ROAD, 0), Math.PI / 2)!;
    simulate(lab.world, 4); // long enough to fall asleep
    expect(truck.node.position.y).toBeCloseTo(ROAD, 0);
    expect(s.standing.size).toBe(s.members.length);
    expect(Math.max(...s.stress.map((u, i) => u - calm[i]))).toBeGreaterThan(0.003); // the bridge feels its weight
    const chords = s.members.filter((m) => m.size.x > 5 && m.size.z < 1 && at(m).y < ROAD && Math.abs(at(m).x - 3) < 0.5);
    expect(chords).toHaveLength(2);
    for (const m of chords) lab.factory.remove(m);
    simulate(lab.world, 6);
    expect(truck.node.position.y).toBeLessThan(ROAD - 3);
    lab.dispose();
  });

  it("feels a winch rope tied to it", async () => {
    const lab = await yard();
    const s = lab.build("house", townHouse(lab.factory, Vector3.Zero()));
    const vehicles = new VehicleSystem(lab.scene, lab.world, lab.water);
    const winch = new Winch(lab.scene, lab.world, vehicles);
    lab.structures.loadSources.push((add) => winch.ropeLoad(add));
    const truck = vehicles.spawn("truck", new Vector3(0, 0, -16), 0)!;
    simulate(lab.world, 1);
    const calm = [...s.stress];
    expect(winch.attach(truck, new Vector3(3.5, 2, -12), Vector3.Forward())).toBe(true);
    expect(winch.hooked && lab.factory.fromBody(winch.hooked) && s.members.includes(lab.factory.fromBody(winch.hooked)!)).toBe(true);
    // Backing away with the rope taut: the truck's grip against the wall.
    vehicles.enter(truck);
    vehicles.setInput({ throttle: -1, steer: 0, handbrake: false });
    simulate(lab.world, 3);
    expect(Math.max(...s.stress.map((u, i) => Math.abs(u - calm[i])))).toBeGreaterThan(0.01);
    lab.dispose();
  });

  it("is blown apart by charges on its columns", async () => {
    const lab = await yard();
    const s = lab.build("block", concreteBlock(lab.factory, Vector3.Zero(), { ...TOWER_BLOCK, storeys: 5 }));
    const columns = s.members.filter((m) => foot(m) < 0.1 && at(m).z < -5);
    expect(columns).toHaveLength(4);
    for (const m of columns) lab.explosions.detonate(at(m).add(new Vector3(0, 0, -m.size.z / 2 - 0.1)), 1);
    simulate(lab.world, 0.5);
    expect(columns.some((m) => lab.factory.has(m))).toBe(false);
    lab.dispose();
  });

  it("does not come down with destruction switched off", async () => {
    const lab = await yard();
    lab.destruction.setLevel(0);
    const s = lab.build("chimney", brickChimney(lab.factory, Vector3.Zero()));
    for (const m of s.members.filter((m) => foot(m) < 0.1 && at(m).x > 0)) lab.factory.remove(m);
    simulate(lab.world, 4);
    expect(lab.top()).toBeGreaterThan(35);
    lab.dispose();
  });

  it("releases members with no way to the ground, still joined to each other", async () => {
    const lab = await yard();
    const box = (x: number, y: number) => lab.factory.spawn({ kind: "box", material: "steel", size: new Vector3(1, 1, 1), position: new Vector3(x, y, 0) })!;
    const [post, beam, hung] = [box(0, 0.5), box(0, 1.5), box(1, 1.5)];
    const s = lab.structures.build({ name: "arm", members: [post, beam, hung], groundAt: () => 0 });
    expect(s.bonds).toHaveLength(3); // ground, post-beam, beam-hung
    lab.factory.remove(post);
    simulate(lab.world, 1.5);
    expect(beam.anchored).toBe(false);
    expect(at(beam).y).toBeCloseTo(0.5, 1);
    expect(at(hung).subtract(at(beam)).length()).toBeCloseTo(1, 1);
    expect(lab.structures.isJoined(hung)).toBe(true);
    lab.dispose();
  });

  it("joins rotated members through gussets and keeps those joints when it falls", async () => {
    const lab = await yard();
    const post = lab.factory.spawn({ kind: "box", material: "steel", size: new Vector3(0.4, 3, 0.4), position: new Vector3(0, 1.5, 0) })!;
    const turn = Quaternion.RotationAxis(Vector3.Forward(), Math.PI / 4);
    const brace = lab.factory.spawn({ kind: "box", material: "steel", size: new Vector3(2, 0.2, 0.2), position: new Vector3(1, 3, 0), rotation: turn })!;
    const end = new Vector3(1 - Math.SQRT1_2, 3 - Math.SQRT1_2, 0);
    lab.structures.build({ name: "brace", members: [post, brace], groundAt: () => 0, gussets: [{ a: post, b: brace, point: end, normal: new Vector3(1, 1, 0), size: 0.2 }] });
    simulate(lab.world, 0.5);
    expect(brace.anchored).toBe(true);
    const relative = () => post.mesh.rotationQuaternion!.conjugate().multiply(brace.mesh.rotationQuaternion!);
    const before = relative();
    // The same again with nothing under it: both topple as one.
    lab.structures.clear();
    lab.structures.build({ name: "again", members: [post, brace], groundAt: () => -5, gussets: [{ a: post, b: brace, point: end, normal: new Vector3(1, 1, 0), size: 0.2 }] });
    expect(post.anchored).toBe(false);
    post.body.applyImpulse(new Vector3(2000, 0, 0), new Vector3(0, 3, 0));
    simulate(lab.world, 1); // it reaches the ground at 1.2 s
    expect(at(brace).y).toBeLessThan(2.5);
    const drift = before.conjugate().multiply(relative());
    expect(Math.abs(drift.w)).toBeGreaterThan(0.995);
    lab.dispose();
  });

  it("survives a save, standing and falling", async () => {
    const lab = await yard();
    const sys: ExperimentSystems = { environmentId: "yard", world: lab.world, factory: lab.factory, joints: lab.joints, fields: lab.fields, water: lab.water, destruction: lab.destruction, structures: lab.structures, roomBody: () => null };
    lab.build("chimney", brickChimney(lab.factory, Vector3.Zero()));
    const reload = () => {
      const data = validateExperiment(JSON.parse(JSON.stringify(captureExperiment(sys))), ["yard"]);
      lab.structures.clear();
      lab.factory.clear();
      restoreExperiment(data, sys);
      return lab.structures.byName("chimney")!;
    };
    simulate(lab.world, 0.5);
    let s = reload();
    expect(s.standing.size).toBe(128);
    simulate(lab.world, 1);
    expect(s.standing.size).toBe(128);
    expect(lab.failures()).toBe(0);
    expect(Math.max(...s.stress)).toBeGreaterThan(0.02);

    for (const m of s.members.filter((m) => foot(m) < 0.1 && at(m).x > 0)) lab.factory.remove(m);
    simulate(lab.world, 4);
    const links = s.links.length;
    const count = lab.factory.count;
    const high = lab.top();
    expect(links).toBeGreaterThan(0);
    s = reload();
    expect(lab.factory.count).toBe(count);
    expect(s.links.length).toBe(links);
    expect([...lab.factory.all].every((o) => lab.structures.originOf(o) === "chimney")).toBe(true);
    simulate(lab.world, 0.2);
    expect(lab.top()).toBeGreaterThan(high - 3); // it carries on falling as one, and is not thrown about
    expect(lab.top()).toBeLessThan(high + 1);
    lab.dispose();
  }, 60000);

  it("ignores broken structure data in a save", () => {
    const base = { version: 1, environment: "yard", objects: [], joints: [], fields: [], water: [] };
    for (const structures of [null, 5, { buildings: 3 }, { buildings: [null, { name: "x", members: [[1, 2]], bonds: [] }] }, { buildings: [{ name: "x", members: [], bonds: [[0, 0, "a"]] }], origins: [["x"], 4] }]) {
      const read = validateExperiment({ ...base, structures }, ["yard"]);
      expect(read.structures?.buildings.every((b) => b.bonds.length === 0 && b.members.length === 0)).toBe(true);
    }
  });

  it("clears without leaving anything held", async () => {
    const lab = await yard();
    const s = lab.build("house", townHouse(lab.factory, Vector3.Zero()));
    lab.structures.clear();
    expect(lab.structures.all).toHaveLength(0);
    expect(s.members.every((m) => !m.anchored)).toBe(true);
    lab.structures.demolish("house");
    lab.build("house", townHouse(lab.factory, new Vector3(30, 0, 0)));
    lab.structures.demolish("house");
    expect(lab.structures.all).toHaveLength(0);
    expect([...lab.factory.all].every((o) => at(o).x < 20)).toBe(true);
    lab.dispose();
  });
});

describe("settling", () => {
  it("locks rubble at rest and frees it for a blow, a blast and a vanished support", async () => {
    const lab = await yard();
    const stone = (y: number) => lab.factory.spawn({ kind: "box", material: "concrete", size: new Vector3(0.6, 0.6, 0.6), position: new Vector3(0, y, 0), generation: 1 })!;
    const [low, high] = [stone(0.3), stone(0.901)];
    simulate(lab.world, 3);
    expect([low.anchored, high.anchored]).toEqual([true, true]);

    lab.factory.remove(low);
    simulate(lab.world, 2);
    expect(at(high).y).toBeCloseTo(0.3, 1);
    expect(high.anchored).toBe(true);

    lab.factory.spawn({ kind: "box", material: "concrete", size: new Vector3(0.6, 0.6, 0.6), position: new Vector3(-3, 0.35, 0), linearVelocity: new Vector3(9, 0, 0), props: { friction: 0 } });
    simulate(lab.world, 3);
    expect(at(high).x).toBeGreaterThan(0.3);
    expect(high.anchored).toBe(true);

    const x = at(high).x;
    lab.explosions.detonate(new Vector3(x - 2, 0.3, 0), 1);
    simulate(lab.world, 0.3);
    expect(lab.factory.has(high) ? at(high).x - x : 1).toBeGreaterThan(0.1);
    lab.dispose();
  });

  it("lets rubble go when what it lies on gives way, though that was never locked itself", async () => {
    const lab = await yard();
    const slab = (y: number) => lab.factory.spawn({ kind: "box", material: "concrete", size: new Vector3(2, 0.2, 2), position: new Vector3(0, y, 0), generation: 1 })!;
    const floor = slab(3);
    lab.factory.setAnchored(floor, true); // part of a standing building
    const stone = slab(3.201);
    simulate(lab.world, 2);
    expect(stone.anchored).toBe(true);
    lab.factory.setAnchored(floor, false);
    simulate(lab.world, 3);
    expect(at(floor).y).toBeCloseTo(0.1, 1);
    expect(at(stone).y).toBeCloseTo(0.3, 1);
    lab.dispose();
  });

  it("lets a heap come to rest: what presses on a locked stone does not count as a blow", async () => {
    const lab = await yard();
    const steel = (w: number, h: number, x: number, y: number, z: number) => lab.factory.spawn({ kind: "box", material: "steel", size: new Vector3(w, h, w), position: new Vector3(x, y, z), generation: 1 })!;
    const feet = [-0.55, 0.55].flatMap((x) => [-0.55, 0.55].map((z) => steel(0.3, 0.3, x, 0.15, z)));
    simulate(lab.world, 2);
    expect(feet.every((o) => o.anchored)).toBe(true);
    // A plate with more than twenty times its own weight on it, neither of them ever locked.
    const load = [steel(1.4, 0.1, 0, 0.351, 0), steel(1.6, 1.6, 0, 1.202, 0)];
    simulate(lab.world, 0.5);
    let freed = 0;
    for (let i = 0; i < 180; i++) {
      freed += feet.filter((o) => !o.anchored).length;
      for (const o of load) lab.settling.disturb(o);
      simulate(lab.world, 1 / 60);
    }
    expect(freed).toBe(0);
    lab.dispose();
  });

  it("does nothing where it is off", async () => {
    const lab = await yard();
    lab.settling.enabled = false;
    const o = lab.factory.spawn({ kind: "box", material: "concrete", position: new Vector3(0, 0.3, 0), generation: 1 })!;
    simulate(lab.world, 3);
    expect(o.anchored).toBe(false);
    lab.dispose();
  });
});
