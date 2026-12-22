import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { describe, expect, it } from "vitest";
import type { BlastWave } from "../src/effects/Explosions";
import { BaseEnvironment, type EnvironmentContext, type LightRig } from "../src/environments/Environment";
import type { SandboxObject } from "../src/objects/ObjectFactory";
import { CollapseEffects } from "../src/render/CollapseEffects";
import { FOOTAGE, Replay, SAMPLE } from "../src/render/Replay";
import { StressOverlay, stressColor } from "../src/render/StressOverlay";
import { concreteBlock, type BlockPlan } from "../src/structures/buildings";
import { Settling } from "../src/structures/Settling";
import { StructureSystem } from "../src/structures/StructureSystem";
import { VehicleSystem } from "../src/vehicles/VehicleSystem";
import { createLab } from "./helpers";

const H = 1 / 60;
const SMALL: BlockPlan = { baysX: 2, baysZ: 1, bay: 4, storeys: 3, storey: 3, column: 0.5, slab: 0.3, spandrel: [0.9, 0.15] };

class Field extends BaseEnvironment {
  readonly id = "field";
  readonly name = "Field";
  readonly spawnPoint = new Vector3(0, 1, -30);
  readonly spawnYaw = 0;
  readonly center = Vector3.Zero();
  readonly lightRig = null as unknown as LightRig;
  build(ctx: EnvironmentContext): void {
    this.scene = ctx.scene;
    const material = new StandardMaterial("ground", ctx.scene);
    this.block("ground", new Vector3(400, 1, 400), new Vector3(0, -0.5, 0), material);
    // A tall wall on one side, for the camera to stay out of.
    this.block("wall", new Vector3(1, 40, 80), new Vector3(16, 20, 0), material);
  }
  populate(): void {}
}

async function site(withReplay = true) {
  const lab = await createLab(false, new Field());
  lab.factory.maxObjects = 1100;
  const structures = new StructureSystem(lab.scene, lab.world, lab.factory, lab.destruction);
  const settling = new Settling(lab.world, lab.factory, (o) => structures.isJoined(o));
  settling.enabled = true;
  const vehicles = new VehicleSystem(lab.scene, lab.world, lab.water);
  const replay = withReplay ? new Replay(lab.scene, lab.world, lab.factory, lab.materials, vehicles) : null;
  const dust = withReplay ? new CollapseEffects(lab.scene, structures, lab.world) : null;
  if (replay && dust) {
    lab.world.onAfterStep.add(() => replay.record());
    lab.destruction.onImpact = (o, deltaV, _d, point) => dust.impact(o, deltaV, point);
    structures.onFailure = (f) => dust.failure(f);
    structures.onRelease = (_s, members) => {
      dust.released(members);
      replay.mark(members[0].mesh.position, members.length > 3 ? 9 : 1);
    };
  }
  const frame = concreteBlock(lab.factory, Vector3.Zero(), SMALL);
  const building = structures.build({ name: "block", members: frame.members, gussets: frame.gussets, groundAt: () => 0 });
  const run = (seconds: number, each?: () => void) => {
    for (let i = 0; i < Math.round(seconds / H); i++) {
      lab.world.step(H);
      dust?.update(H);
      each?.();
    }
  };
  /** Takes away the columns under one side. */
  const cut = () => {
    for (const m of frame.members) if (m.mesh.position.z < -1 && m.mesh.position.y < 2 && m.size.y > 2) lab.factory.remove(m);
  };
  return { ...lab, structures, vehicles, replay: replay!, dust: dust!, building, members: frame.members, run, cut };
}

/** The matrices a mesh is drawn with. (Babylon's own thinInstanceGetWorldMatrices answers from a cache.) */
function instances(mesh: Mesh): Matrix[] {
  const data = (mesh as unknown as { _thinInstanceDataStorage: { matrixData: Float32Array } })._thinInstanceDataStorage.matrixData;
  return Array.from({ length: mesh.thinInstanceCount }, (_, i) => Matrix.FromArray(data, i * 16));
}

/** Every copy on show in a replay. */
function drawn(replay: Replay): Array<{ p: Vector3; q: Quaternion; s: Vector3 }> {
  const out: Array<{ p: Vector3; q: Quaternion; s: Vector3 }> = [];
  for (const mesh of replay.casters as Mesh[]) {
    if (!mesh.isEnabled()) continue;
    for (const m of instances(mesh)) {
      const [s, q, p] = [new Vector3(), new Quaternion(), new Vector3()];
      m.decompose(s, q, p);
      out.push({ p, q, s });
    }
  }
  return out;
}

/** A snapshot of everything playback might disturb. */
function stateOf(lab: { factory: { all: Iterable<SandboxObject> }; vehicles: VehicleSystem }) {
  const pose = (n: { position: Vector3; rotationQuaternion: unknown }) => [...n.position.asArray(), ...(n.rotationQuaternion as Quaternion).asArray()];
  const objects = [...lab.factory.all].map((o) => [o.id, o.mesh.isVisible, o.mesh.isEnabled(), ...pose(o.mesh), ...o.mesh.scaling.asArray(), ...o.body.getObjectCenterWorld().asArray(), ...o.body.getLinearVelocity().asArray(), ...o.body.getAngularVelocity().asArray()]);
  const vehicles = lab.vehicles.all.map((v) => [...pose(v.node), ...v.body.getObjectCenterWorld().asArray(), ...v.body.getLinearVelocity().asArray()]);
  return { objects, vehicles };
}

describe("Replay", () => {
  it("shows a collapse as it was, vanished objects included, and leaves everything untouched", async () => {
    const lab = await site();
    const { replay } = lab;
    lab.vehicles.spawn("buggy", new Vector3(-20, 0, -10), 0.4);
    lab.run(1);
    expect(replay.available).toBe(false);
    expect(replay.start()).toBe(false);

    // What the simulation really did, by object, at every step.
    const truth: Array<{ time: number; poses: Map<number, { p: Vector3; q: Quaternion; s: Vector3 }>; buggy: Vector3 }> = [];
    const watch = () => {
      const poses = new Map([...lab.factory.all].map((o) => [o.id, { p: o.mesh.position.clone(), q: o.mesh.rotationQuaternion!.clone(), s: o.size.clone() }]));
      truth.push({ time: lab.world.simTime, poses, buggy: lab.vehicles.all[0].node.position.clone() });
    };
    lab.vehicles.all[0].body.setLinearVelocity(new Vector3(0, 0, 6));
    lab.cut();
    lab.run(5, watch);
    lab.factory.remove(lab.members.find((m) => lab.factory.has(m) && !lab.structures.isStanding(m))!);
    lab.run(4, watch);
    const vanished = [...truth[0].poses.keys()].filter((id) => !truth[truth.length - 1].poses.has(id));
    expect(vanished.length).toBeGreaterThan(0);
    expect(replay.available).toBe(true);

    const before = stateOf(lab);
    const blasts: BlastWave[] = [];
    replay.onBlast = (w) => blasts.push(w);
    expect(replay.start()).toBe(true);
    expect(replay.active).toBe(true);
    let checked = 0;
    let worst = 0;
    let lastProgress = 0;
    let frames = 0;
    const seen = new Set<number>();
    for (; replay.active && frames < 20000; frames++) {
      replay.update(1 / 30);
      if (!replay.active) break;
      expect(replay.progress).toBeGreaterThanOrEqual(lastProgress);
      lastProgress = replay.progress;
      const { position, target } = replay.view;
      expect(position.y).toBeGreaterThan(1);
      expect(position.x).toBeLessThan(15.5);
      expect(Vector3.Distance(position, target)).toBeGreaterThan(3);
      if (frames % 60) continue;
      // Compared with the truth between the two steps around the moment shown.
      const time = replay.time!;
      const i = truth.findIndex((t) => t.time > time);
      if (i < 3) continue;
      const [a, b] = [truth[i - 1], truth[i]];
      const f = (time - a.time) / (b.time - a.time);
      const copies = drawn(replay);
      for (const [id, pose] of a.poses) {
        const next = b.poses.get(id);
        // Records are up to two steps apart, so a kink in the path in between is not shown.
        const [earlier, later] = [truth[i - 3].poses.get(id), truth[i + 2]?.poses.get(id)];
        if (!next || !earlier || !later) continue;
        const kink = Vector3.Distance(earlier.p.add(later.p).scale(0.5), pose.p) + Math.abs(1 - Math.abs(Quaternion.Dot(earlier.q, later.q)));
        if (kink > 0.02) continue;
        const p = Vector3.Lerp(pose.p, next.p, f);
        let best = Number.POSITIVE_INFINITY;
        for (const c of copies) if (Vector3.DistanceSquared(c.s, pose.s) < 1e-6) best = Math.min(best, Vector3.Distance(c.p, p));
        worst = Math.max(worst, best);
        checked++;
        if (vanished.includes(id)) seen.add(id);
      }
      expect(Vector3.Distance(lab.vehicles.all[0].node.position, Vector3.Lerp(a.buggy, b.buggy, f))).toBeLessThan(0.03);
      for (const o of lab.factory.all) expect(o.mesh.isVisible).toBe(false);
    }
    expect(checked).toBeGreaterThan(500);
    expect(seen.size).toBeGreaterThan(0);
    expect(worst).toBeLessThan(0.06); // a step's travel, for blows the check above did not notice
    expect(replay.active).toBe(false);
    expect(stateOf(lab)).toEqual(before);
    expect(replay.casters).toHaveLength(0);

    // Broken off half way it puts things back just the same, and an object removed meanwhile is not left invisible.
    expect(replay.start()).toBe(true);
    for (let i = 0; i < 40; i++) replay.update(1 / 30);
    const victim = [...lab.factory.all].find((o) => o.generation > 0)!;
    const mesh: InstancedMesh = victim.mesh;
    replay.stop();
    expect(stateOf(lab)).toEqual(before);
    replay.start();
    replay.update(1 / 30);
    lab.factory.remove(victim);
    expect(mesh.isVisible).toBe(true);
    replay.dispose();
    lab.dispose();
  });

  it("raises recorded blasts in playback", async () => {
    const lab = await site();
    const { replay } = lab;
    lab.run(1);
    const wave = { center: new Vector3(1, 2, 3), radius: 8 } as BlastWave;
    replay.blast(wave);
    lab.run(0.5);
    lab.cut();
    lab.run(3);
    const heard: number[] = [];
    replay.onBlast = (w) => {
      expect(w).toBe(wave);
      heard.push(replay.time!);
    };
    replay.start();
    const dt = 1 / 60;
    while (replay.active) replay.update(dt);
    expect(heard).toHaveLength(1);
    expect(Math.abs(heard[0] - 1)).toBeLessThan(0.05);
    lab.dispose();
  });

  it("wraps its ring of records, and goes on showing what is still in it", async () => {
    const lab = await createLab(false, new Field());
    lab.factory.maxObjects = 1100;
    const replay = new Replay(lab.scene, lab.world, lab.factory, lab.materials);
    const objects: SandboxObject[] = [];
    for (let i = 0; i < 1100; i++) objects.push(lab.factory.spawn({ kind: i % 3 ? "box" : "sphere", position: new Vector3(i % 40, 2 + Math.floor(i / 40), 0) })!);
    // Moved by hand, so that the test measures recording and nothing else.
    let time = 0;
    const costs: number[] = [];
    const at = (o: number, t: number) => objects[o].mesh.position.set((o % 40) + Math.sin(t + o), 3 + Math.floor(o / 40), t);
    const step = () => {
      time += H;
      lab.world.simTime = time;
      for (let i = 0; i < objects.length; i++) at(i, time);
      const t0 = performance.now();
      replay.record();
      costs.push(performance.now() - t0);
    };
    const go = (seconds: number) => {
      for (let i = 0; i < Math.round(seconds / H); i++) step();
    };
    go(3);
    replay.mark(new Vector3(20, 3, time), 20);
    go(FOOTAGE - 2);
    expect(replay.available).toBe(true);
    go(5);
    expect(replay.available).toBe(false); // written over by now
    replay.mark(new Vector3(20, 3, time), 20);
    const marked = time;
    go(4);
    expect(replay.start()).toBe(true);
    while (replay.active) {
      replay.update(0.1);
      if (!replay.active) break;
      const t = replay.time!;
      expect(t).toBeGreaterThan(marked - 1.6);
      const copies = drawn(replay);
      expect(copies).toHaveLength(1100);
      // Object 1 is the first box drawn; its z is the time.
      const box = instances((replay.casters as Mesh[]).find((m) => m.name.includes("box"))!)[0].getTranslation();
      expect(Math.abs(box.z - t)).toBeLessThan(1e-3);
      expect(Math.abs(box.x - (1 + Math.sin(t + 1)))).toBeLessThan(1e-3);
    }

    const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
    const warm = costs.slice(240);
    const sorted = [...warm].sort((a, b) => a - b);
    const moving = mean(warm);
    for (const o of objects) o.anchored = true;
    const still: number[] = [];
    for (let i = 0; i < 600; i++) {
      time += H;
      lab.world.simTime = time;
      const t0 = performance.now();
      replay.record();
      still.push(performance.now() - t0);
    }
    const standing = mean(still.slice(60));
    console.info(`recording 1100 objects, ms per step: all moving ${moving.toFixed(3)} (p95 ${sorted[Math.floor(sorted.length * 0.95)].toFixed(3)}, a sample every ${Math.round(SAMPLE / H)} steps), all held still ${standing.toFixed(3)}`);
    expect(moving).toBeLessThan(0.6);
    expect(standing).toBeLessThan(0.1);
    lab.dispose();
  });

  it("does not change the simulation", async () => {
    const results: number[][][] = [];
    for (const recorded of [false, true]) {
      const lab = await site(recorded);
      lab.run(0.5);
      lab.cut();
      lab.run(3);
      if (recorded) {
        lab.replay.start();
        while (lab.replay.active) lab.replay.update(0.05);
      }
      lab.run(2);
      results.push([...lab.factory.all].map((o) => [o.id, ...o.mesh.position.asArray(), ...o.mesh.rotationQuaternion!.asArray(), ...o.body.getLinearVelocity().asArray()]));
      lab.dispose();
    }
    expect(results[0].length).toBeGreaterThan(20);
    expect(results[1]).toEqual(results[0]);
  });
});

describe("CollapseEffects", () => {
  it("raises dust and rumble while a building falls, freezes with the clock, and settles", async () => {
    const lab = await site();
    lab.run(1);
    expect(lab.dust.activeParticles).toBe(0);
    expect(lab.dust.rumble).toBe(0);
    lab.cut();
    let peak = 0;
    let most = 0;
    lab.run(6, () => {
      peak = Math.max(peak, lab.dust.rumble);
      most = Math.max(most, lab.dust.activeParticles);
    });
    expect(peak).toBeGreaterThan(0.15);
    expect(peak).toBeLessThanOrEqual(1);
    expect(most).toBeGreaterThan(20);
    expect(most).toBeLessThanOrEqual(320);
    expect(lab.dust.rumbleAt(new Vector3(200, 0, 0))).toBeLessThanOrEqual(lab.dust.rumble);
    const alive = lab.dust.activeParticles;
    for (let i = 0; i < 100; i++) lab.dust.update(0);
    expect(lab.dust.activeParticles).toBe(alive);
    for (let i = 0; i < 1500; i++) lab.dust.update(H);
    expect(lab.dust.activeParticles).toBe(0);
    expect(lab.dust.rumble).toBeLessThan(0.01);

    // The same dust again, for a replay.
    const end = lab.world.simTime;
    most = 0;
    for (let t = 0.5; t < end; t += 0.01) {
      lab.dust.update(0, t);
      most = Math.max(most, lab.dust.activeParticles);
    }
    expect(most).toBeGreaterThan(20);
    lab.dust.clear();
    expect(lab.dust.activeParticles).toBe(0);
    lab.dust.dispose();
    lab.dispose();
  });
});

describe("StressOverlay", () => {
  it("covers the standing members and only those", async () => {
    const lab = await site();
    const overlay = new StressOverlay(lab.scene, lab.structures);
    const mesh = lab.scene.getMeshByName("stress-overlay") as Mesh;
    overlay.update();
    expect(mesh.isEnabled()).toBe(false);
    overlay.enabled = true;
    overlay.update();
    expect(mesh.isEnabled()).toBe(true);
    expect(overlay.count).toBe(lab.building.standing.size);
    expect(instances(mesh)[0].getTranslation().subtract([...lab.building.standing][0].mesh.position).length()).toBeLessThan(1e-4);
    lab.cut();
    lab.run(4);
    overlay.update();
    expect(overlay.count).toBe(lab.building.standing.size);
    overlay.enabled = false;
    expect(mesh.isEnabled()).toBe(false);
    overlay.dispose();
    lab.dispose();
  });

  it("tells safe from failing by lightness and blueness as well as by hue", () => {
    const at = (u: number) => {
      const c = new Float32Array(4);
      stressColor(u, c, 0);
      return { light: 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], blue: c[2] / (c[0] + c[1] + c[2]) };
    };
    expect(at(0.6).light).toBeGreaterThan(5 * at(0.1).light);
    expect(at(0.6).light).toBeGreaterThan(4 * at(0.95).light);
    expect(at(0.1).blue).toBeGreaterThan(0.4);
    expect(at(0.95).blue).toBeLessThan(0.05);
  });
});
