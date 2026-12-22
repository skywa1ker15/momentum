import { describe, expect, it } from "vitest";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { BUILDINGS, DemolitionDistrict, type BuildingName } from "../src/environments/DemolitionDistrict";
import { heightAt, inside, PLAN } from "../src/environments/district/plan";
import type { DemolitionJob } from "../src/environments/Outdoor";
import { verticalHalfExtent } from "../src/fluids/WaterVolumes";
import { PlayerController } from "../src/player/PlayerController";
import { StructureSystem } from "../src/structures/StructureSystem";
import type { Vehicle } from "../src/vehicles/types";
import { VehicleSystem } from "../src/vehicles/VehicleSystem";
import { createLab, simulate } from "./helpers";

const NAMES = Object.keys(BUILDINGS) as BuildingName[];

async function district(populate = true) {
  const env = new DemolitionDistrict();
  const lab = await createLab(false, env);
  lab.factory.bounds = env.bounds;
  lab.factory.maxObjects = env.maxObjects;
  const structures = new StructureSystem(lab.scene, lab.world, lab.factory, lab.destruction);
  const vehicles = new VehicleSystem(lab.scene, lab.world, lab.water);
  structures.loadSources.push((add) => vehicles.wheelLoads(add));
  const ctx = { factory: lab.factory, fields: lab.fields, joints: lab.joints, water: lab.water, structures, vehicles };
  if (populate) env.populate(ctx);
  const job = (id: string): DemolitionJob => env.outdoor!.course.jobs.find((j) => j.id === id)!;
  return { ...lab, env, structures, vehicles, ctx, job, spec: env.outdoor! };
}

type District = Awaited<ReturnType<typeof district>>;

/** Drives through the points given, one after another. Returns false when time runs out before the last. */
function driveThrough(lab: District, v: Vehicle, points: readonly (readonly [number, number])[], speed: number, seconds: number): boolean {
  lab.vehicles.enter(v);
  let next = 0;
  for (let i = 0; i < seconds * 60 && next < points.length; i++) {
    const p = v.node.position;
    const [dx, dz] = [points[next][0] - p.x, points[next][1] - p.z];
    if (Math.hypot(dx, dz) < 3) {
      next++;
      continue;
    }
    const f = Vector3.Forward().applyRotationQuaternion(v.node.rotationQuaternion!);
    const off = Math.atan2(dx * f.z - dz * f.x, dx * f.x + dz * f.z);
    lab.vehicles.setInput({ throttle: Math.max(-1, Math.min(1, (speed - v.speed) * 0.6)), steer: Math.max(-1, Math.min(1, off * 2.5)), handbrake: false });
    lab.world.step(1 / 60);
  }
  lab.vehicles.setInput({ throttle: 0, steer: 0, handbrake: true });
  return next === points.length;
}

describe("demolition district: ground", () => {
  it("collides exactly where it is drawn, down in the cutting and on its slopes too", async () => {
    const lab = await district(false);
    const spots = [[0, 40.5], [-70.3, 30.2], [72, 50], [72, 0], [50, -30.7], [50, -49.3], [52, -64], [57.3, 60], [61.1, -90.4], [86.2, 33], [82.4, -51], [53.6, 0], [90.4, 2], [-129.2, 7], [100, 20]];
    for (const [x, z] of spots) {
      const top = heightAt(x, z);
      const hit = lab.world.raycast(new Vector3(x, top + 0.8, z), new Vector3(x, top - 5, z));
      expect([x, z, hit?.point.y.toFixed(2)]).toEqual([x, z, top.toFixed(2)]);
      expect(hit!.normal.y).toBeGreaterThan(0.8);
    }
    // The drawn surface agrees with the function at every vertex.
    const p = lab.spec.terrain.getVerticesData("position")!;
    const n = lab.spec.terrain.getVerticesData("normal")!;
    for (let i = 0; i < p.length; i += 3) {
      expect(n[i + 1]).toBeGreaterThan(0.8);
      const near = [-0.01, 0.01].flatMap((dx) => [-0.01, 0.01].map((dz) => heightAt(p[i] + dx, p[i + 2] + dz)));
      expect(Math.min(...near.map((h) => Math.abs(h - p[i + 1])))).toBeLessThan(0.02);
    }
    lab.dispose();
  });

  it("every foundation stands on solid ground at its own height", async () => {
    const lab = await district();
    let feet = 0;
    for (const s of lab.structures.all) {
      for (const b of s.bonds) {
        if (b.b >= 0) continue;
        feet++;
        const [x, y, z] = b.point;
        expect(y).toBeCloseTo(heightAt(x, z), 4);
        const m = s.members[b.a];
        for (const [u, w] of [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const at = new Vector3(x + u * (m.size.x / 2 - 0.03), y + 0.02, z + w * (m.size.z / 2 - 0.03));
          const hit = lab.world.raycast(at, new Vector3(at.x, y - 1, at.z), m.body);
          expect(hit!.point.y).toBeCloseTo(y, 2);
          expect(lab.factory.fromBody(hit!.body)).toBeFalsy();
        }
      }
    }
    expect(feet).toBe(12 + 8 + 4 + 13);
    lab.dispose();
  });

  it("the player arrives standing on the ground", async () => {
    const lab = await district();
    const player = new PlayerController(lab.scene, lab.env.spawnPoint, lab.env.spawnYaw);
    for (let i = 0; i < 90; i++) player.update(1 / 60, { forward: 0, strafe: 0, sprint: false, jump: false });
    expect(player.grounded).toBe(true);
    expect(player.position.y).toBeLessThan(1.1);
    expect(Vector3.Distance(player.position, lab.env.spawnPoint)).toBeLessThan(0.5);
    for (const j of lab.spec.course.jobs) {
      player.teleport(j.standPoint, j.standYaw);
      for (let i = 0; i < 60; i++) player.update(1 / 60, { forward: 0, strafe: 0, sprint: false, jump: false });
      expect(player.grounded).toBe(true);
      // Nothing but the building itself between the eye and its upper part.
      const target = BUILDINGS[j.id].at.add(new Vector3(0, BUILDINGS[j.id].to * 0.7, 0));
      const hit = lab.world.raycast(player.eyePosition, target);
      expect(hit === null || lab.structures.originOf(lab.factory.fromBody(hit.body)!) === j.id).toBe(true);
    }
    lab.dispose();
  });

  it("the world is closed: no way out at street level, down the line or over the roofs", async () => {
    const lab = await district(false);
    for (const y of [1, 60]) {
      for (let i = 0; i < 120; i++) {
        const a = (i / 120) * Math.PI * 2;
        const hit = lab.world.raycast(new Vector3(20, y, -20), new Vector3(20 + Math.sin(a) * 400, y, -20 + Math.cos(a) * 400));
        expect(hit).not.toBeNull();
        expect(Math.max(Math.abs(hit!.point.x), Math.abs(hit!.point.z))).toBeLessThan(PLAN.half);
      }
    }
    for (const side of [-1, 1]) expect(Math.abs(lab.world.raycast(new Vector3(72, -5, 0), new Vector3(72, -5, side * 200))!.point.z)).toBeLessThan(PLAN.face);
    expect(lab.env.bounds.ceiling).toBeGreaterThanOrEqual(120);
    lab.dispose();
  });
});

describe("demolition district: buildings", () => {
  it("all four stand complete, with strength to spare, and nothing gives in three seconds", async () => {
    const lab = await district();
    expect(NAMES.map((n) => lab.structures.byName(n)!.members.length)).toEqual(NAMES.map((n) => BUILDINGS[n].parts));
    const failures: string[] = [];
    lab.structures.onFailure = (f) => failures.push(lab.structures.originOf(f.member) ?? "?");
    const loose = lab.factory.count - NAMES.reduce((n, name) => n + BUILDINGS[name].parts, 0);
    expect(loose).toBeLessThanOrEqual(20);
    simulate(lab.world, 3);
    expect(failures).toEqual([]);
    expect(lab.destruction.stats).toEqual({ fractures: 0, bondsBroken: 0 });
    for (const name of NAMES) {
      const s = lab.structures.byName(name)!;
      expect([name, s.standing.size]).toEqual([name, BUILDINGS[name].parts]);
      expect(Math.max(...s.stress)).toBeLessThan(0.65);
      expect(Math.max(...s.stress)).toBeGreaterThan(0.05);
    }
    expect(lab.factory.cullOutOfBounds()).toBe(0);
    lab.dispose();
  });

  it("the space each one claims is the space its members fill", async () => {
    const lab = await district();
    for (const name of NAMES) {
      const b = BUILDINGS[name];
      for (const m of lab.structures.byName(name)!.members) {
        const p = m.mesh.position.subtract(b.at);
        expect(Math.abs(p.x)).toBeLessThan(b.half[0]);
        expect(Math.abs(p.z)).toBeLessThan(b.half[1]);
        expect(p.y).toBeGreaterThan(b.from);
        expect(p.y).toBeLessThan(b.to);
      }
    }
    lab.dispose();
  });

  it("offers a goal for each target, with the house outside the block's zone but near enough to be hit", async () => {
    const lab = await district(false);
    expect(lab.spec.course.jobs.map((j) => [j.id, j.structure, [...j.protects]])).toEqual([["block", "block", ["house"]], ["chimney", "chimney", []], ["bridge", "bridge", []]]);
    const zone = lab.job("block").zone!;
    const [house, block] = [BUILDINGS.house, BUILDINGS.block];
    expect(zone.center.x - zone.halfX - (house.at.x + house.half[0])).toBeGreaterThan(1);
    const gap = block.at.x - block.half[0] - (house.at.x + house.half[0]);
    expect(gap).toBeGreaterThan(5);
    expect(gap).toBeLessThan(8);
    for (const id of ["block", "chimney"] as const) expect(inside(id === "block" ? PLAN.blockZone : PLAN.chimneyZone, BUILDINGS[id].at.x, BUILDINGS[id].at.z, -2)).toBe(true);
    expect(lab.job("bridge").zone).toBeNull();
    expect(lab.job("bridge").center.y).toBe(PLAN.cutting.floor);
    lab.dispose();
  });
});

describe("demolition district: driving", () => {
  it("the truck drives over the bridge, which bears it", async () => {
    const lab = await district();
    const truck = lab.vehicles.spawn("truck", new Vector3(28, 0, 0), Math.PI / 2)!;
    let failures = 0;
    lab.structures.onFailure = () => failures++;
    let lowest = Infinity;
    const track = lab.world.onAfterStep.add(() => {
      lowest = Math.min(lowest, truck.node.position.y);
    });
    expect(driveThrough(lab, truck, [[60, 0], [72, 0], [98, 0]], 9, 20)).toBe(true);
    lab.world.onAfterStep.remove(track);
    expect(lowest).toBeGreaterThan(-0.3);
    simulate(lab.world, 2);
    expect(failures).toBe(0);
    expect(lab.structures.byName("bridge")!.standing.size).toBe(BUILDINGS.bridge.parts);
    lab.dispose();
  });

  it("the truck gets from the street down the ramp, turns round on the tracks and comes back up", async () => {
    const lab = await district();
    const truck = lab.vehicles.spawn("truck", new Vector3(28, 0, 0), Math.PI / 2)!;
    expect(driveThrough(lab, truck, [[42, -1], [49.8, -13], [49.8, -40], [50, -62]], 7, 30)).toBe(true);
    expect(truck.node.position.y).toBeLessThan(PLAN.cutting.floor + 0.3);
    expect(driveThrough(lab, truck, [[58, -68], [70, -67], [78, -58], [77, -47], [71, -43], [65, -49], [64, -60], [57, -68], [50, -61]], 4, 60)).toBe(true);
    expect(truck.node.position.y).toBeLessThan(PLAN.cutting.floor + 0.3);
    expect(driveThrough(lab, truck, [[49.8, -40], [49.8, -13], [40, 0]], 7, 30)).toBe(true);
    expect(truck.node.position.y).toBeCloseTo(0, 1);
    lab.dispose();
  });

  it("cutting both sides of the bridge brings it down below the street, and one side does not", async () => {
    const lab = await district();
    const bridge = lab.structures.byName("bridge")!;
    const chord = (z: number) => bridge.members.filter((m) => m.size.x > 5 && m.mesh.position.y < 0 && m.mesh.position.x > PLAN.bridge.x && m.mesh.position.x < PLAN.bridge.x + 6 && m.materialId === "steel" && Math.sign(m.mesh.position.z) === z);
    for (const m of chord(-1)) lab.factory.remove(m);
    simulate(lab.world, 3);
    expect(bridge.standing.size).toBeGreaterThan(50);
    for (const m of chord(1)) lab.factory.remove(m);
    simulate(lab.world, 6);
    const { center, targetHeight } = lab.job("bridge");
    for (const m of bridge.members) if (lab.factory.has(m)) expect(m.mesh.position.y + verticalHalfExtent(m) - center.y).toBeLessThan(targetHeight);
    lab.dispose();
  });

  it("the parked vehicles stay put and are close to where the player arrives", async () => {
    const lab = await district();
    expect(lab.vehicles.all.map((v) => v.kind).sort()).toEqual(["buggy", "truck"]);
    const start = lab.vehicles.all.map((v) => v.node.position.clone());
    simulate(lab.world, 2);
    lab.vehicles.all.forEach((v, i) => {
      expect(Vector3.Distance(v.node.position, start[i])).toBeLessThan(0.05);
      expect(Vector3.Distance(v.node.position, lab.env.spawnPoint)).toBeLessThan(26);
    });
    lab.dispose();
  });
});

describe("demolition district: starting over", () => {
  it("a wrecked block, the house and what was put in their place give way to whole ones", async () => {
    const lab = await district();
    const block = lab.structures.byName("block")!;
    for (const m of [...block.members]) if (m.mesh.position.y < 3 && m.size.y > 2) lab.factory.remove(m);
    lab.factory.remove(lab.structures.byName("house")!.members[0]);
    simulate(lab.world, 4);
    expect(block.standing.size).toBe(0);
    const intruder = lab.factory.spawn({ kind: "box", position: new Vector3(PLAN.house.x, 0.4, PLAN.house.z) });
    const bystander = lab.factory.spawn({ kind: "box", position: new Vector3(-20, 0.31, -20) });
    lab.vehicles.all[0].place(new Vector3(PLAN.block.x + 3, 0, PLAN.block.z), Quaternion.Identity());

    lab.job("block").rebuild(lab.ctx);
    for (const name of ["block", "house"] as const) {
      expect(lab.structures.byName(name)!.standing.size).toBe(BUILDINGS[name].parts);
      expect([...lab.factory.all].filter((o) => lab.structures.originOf(o) === name).length).toBe(BUILDINGS[name].parts);
    }
    if (intruder) expect(lab.factory.has(intruder)).toBe(false);
    if (bystander) expect(lab.factory.has(bystander)).toBe(true);
    const bonds = lab.destruction.stats.bondsBroken;
    simulate(lab.world, 3);
    expect(lab.destruction.stats.bondsBroken).toBe(bonds);
    expect(lab.structures.byName("block")!.standing.size).toBe(BUILDINGS.block.parts);
    lab.dispose();
  });

  it("finds room for a building when rubble has used up the objects", async () => {
    const lab = await district();
    for (let i = 0; !lab.factory.atLimit; i++) lab.factory.spawn({ kind: "box", size: new Vector3(0.3, 0.3, 0.3), position: new Vector3(-20 + (i % 30), 0.2, -60 + Math.floor(i / 30)), generation: 1 });
    lab.structures.demolish("bridge");
    for (let i = 0; !lab.factory.atLimit; i++) lab.factory.spawn({ kind: "box", size: new Vector3(0.3, 0.3, 0.3), position: new Vector3(-20 + (i % 30), 1.2, -60 + Math.floor(i / 30)), generation: 1 });
    lab.job("bridge").rebuild(lab.ctx);
    expect(lab.structures.byName("bridge")!.standing.size).toBe(BUILDINGS.bridge.parts);
    expect(lab.factory.maxObjects - lab.factory.count).toBeGreaterThan(100);
    lab.dispose();
  });

  it("leaves nothing behind", async () => {
    const lab = await createLab(false);
    const env = new DemolitionDistrict();
    const count = () => ({ bodies: lab.world.bodyCount, meshes: lab.scene.meshes.length, materials: lab.scene.materials.length, textures: lab.scene.textures.length, geometries: lab.scene.geometries.length });
    const before = count();
    for (let i = 0; i < 2; i++) {
      env.build({ scene: lab.scene, materials: lab.materials });
      expect(count().bodies).toBeGreaterThan(before.bodies + 5);
      env.dispose();
      expect(count()).toEqual(before);
      expect(env.staticMeshes.length + env.shadowCasters.length).toBe(0);
    }
    lab.dispose();
  });
});
