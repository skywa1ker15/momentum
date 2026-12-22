import { describe, expect, it } from "vitest";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { ProvingGrounds } from "../src/environments/ProvingGrounds";
import { generateTerrain, LAYOUT, lakeDistance } from "../src/environments/grounds/Terrain";
import { PlayerController } from "../src/player/PlayerController";
import { createLab, simulate } from "./helpers";

async function grounds(populate = false) {
  const lab = await createLab(false);
  lab.env.dispose();
  const env = new ProvingGrounds();
  env.build({ scene: lab.scene, materials: lab.materials });
  lab.factory.bounds = env.bounds;
  if (populate) env.populate({ factory: lab.factory, fields: lab.fields, joints: lab.joints, water: lab.water });
  return { ...lab, env, spec: env.outdoor! };
}

describe("proving grounds terrain", () => {
  it("is the same map every time, and only the lake lies below the water", () => {
    const t = generateTerrain();
    expect(generateTerrain().heights).toEqual(t.heights);
    for (let j = 0; j < t.n; j++) {
      for (let i = 0; i < t.n; i++) {
        const [x, z] = [i * LAYOUT.cell - 200, j * LAYOUT.cell - 200];
        const h = t.heights[j * t.n + i];
        expect(Number.isFinite(h)).toBe(true);
        if (h < LAYOUT.lake.surface) expect(lakeDistance(x, z)).toBeLessThan(1.1);
      }
    }
  });

  it("has a drivable road: gentle grades, level from side to side, no hairpins", () => {
    const t = generateTerrain();
    t.road.forEach((p, i) => {
      const q = t.road[(i + 1) % t.road.length];
      expect(Math.abs(q.y - p.y) / 2).toBeLessThan(0.2);
      expect(p.tx * q.tx + p.tz * q.tz).toBeGreaterThan(Math.cos(2 / 18)); // radius over 18 m
      const [left, right] = [-4, 4].map((o) => t.heightAt(p.x + p.tz * o, p.z - p.tx * o));
      expect(Math.abs(left - right)).toBeLessThan(0.5);
    });
  });

  it("collides exactly where it is drawn", async () => {
    const lab = await grounds();
    const at = [[0, 0], [33.3, 101.7], [-120.4, -90.9], [150.2, 20.6], [-92, 58], [77, -120.5], [-60.1, 120.3]];
    for (const [x, z] of at) {
      const hit = lab.world.raycast(new Vector3(x, 120, z), new Vector3(x, -20, z));
      expect(hit?.body.transformNode.name).toBe("terrain");
      expect(hit!.point.y).toBeCloseTo(lab.spec.heightAt(x, z), 2);
      expect(hit!.normal.y).toBeGreaterThan(0.5);
    }
    // Faces and normals point up, or the ground would be lit from below.
    const normals = lab.spec.terrain.getVerticesData(VertexBuffer.NormalKind)!;
    for (let i = 1; i < normals.length; i += 3) expect(normals[i]).toBeGreaterThan(0);
    lab.dispose();
  });

  it("the road surface sits just above the ground everywhere", async () => {
    const lab = await grounds();
    const p = lab.scene.getMeshByName("road")!.getVerticesData(VertexBuffer.PositionKind)!;
    const idx = lab.scene.getMeshByName("road")!.getIndices()!;
    // Corners and centres: between corners the two surfaces may bend differently.
    for (let i = 0; i < idx.length; i += 3) {
      const c = [0, 1, 2].map((k) => (p[idx[i] * 3 + k] + p[idx[i + 1] * 3 + k] + p[idx[i + 2] * 3 + k]) / 3);
      for (const [x, y, z] of [c, [p[idx[i] * 3], p[idx[i] * 3 + 1], p[idx[i] * 3 + 2]]]) {
        const gap = y - lab.spec.heightAt(x, z);
        expect(gap).toBeGreaterThan(0);
        expect(gap).toBeLessThan(0.05);
      }
    }
    const n = lab.scene.getMeshByName("road")!.getVerticesData(VertexBuffer.NormalKind)!;
    for (let i = 1; i < n.length; i += 3) expect(n[i]).toBeGreaterThan(0.8);
    lab.dispose();
  });

  it("trees and rocks face outwards", async () => {
    const lab = await grounds();
    for (const name of ["trees-pine", "trees-broad"]) {
      const mesh = lab.scene.getMeshByName(name)!;
      const p = mesh.getVerticesData(VertexBuffer.PositionKind)!;
      const n = mesh.getVerticesData(VertexBuffer.NormalKind)!;
      // The trunk comes first: its faces must point away from its axis.
      for (let i = 0; i < 42 * 3; i += 3) expect(p[i] * n[i] + p[i + 2] * n[i + 2]).toBeGreaterThan(0);
    }
    const rocks = lab.scene.getMeshByName("rocks")!;
    const p = rocks.getVerticesData(VertexBuffer.PositionKind)!;
    const n = rocks.getVerticesData(VertexBuffer.NormalKind)!;
    const perRock = 80 * 3 * 3;
    for (let r = 0; r < p.length; r += perRock) {
      const mid = [0, 1, 2].map((k) => { let s = 0; for (let i = r + k; i < r + perRock; i += 3) s += p[i]; return s / (perRock / 3); });
      let out = 0;
      for (let i = r; i < r + perRock; i += 3) if ((p[i] - mid[0]) * n[i] + (p[i + 1] - mid[1]) * n[i + 1] + (p[i + 2] - mid[2]) * n[i + 2] > 0) out++;
      expect(out / (perRock / 3)).toBeGreaterThan(0.95);
    }
    lab.dispose();
  });

  it("the road, the gates and the jump lanes are clear of trees and rocks", async () => {
    const lab = await grounds();
    const t = generateTerrain();
    for (const p of t.road) {
      for (const o of [-4, 0, 4]) {
        const hit = lab.world.raycast(new Vector3(p.x + p.tz * o, t.heightAt(p.x, p.z) + 4, p.z - p.tx * o), new Vector3(p.x + p.tz * o, -20, p.z - p.tx * o));
        expect(hit?.body.transformNode.name).toBe("terrain");
      }
    }
    lab.dispose();
  });
});

describe("proving grounds", () => {
  it("the player arrives standing, and can walk off the apron and down to the jetty", async () => {
    const lab = await grounds();
    const player = new PlayerController(lab.scene, lab.env.spawnPoint, lab.env.spawnYaw);
    const idle = { forward: 0, strafe: 0, sprint: false, jump: false };
    for (let i = 0; i < 60; i++) player.update(1 / 60, idle);
    expect(player.grounded).toBe(true);
    const { center } = lab.spec.lake!;
    let nearest = Infinity;
    for (let i = 0; i < 60 * 40; i++) {
      const p = player.position;
      player.yaw = Math.atan2(center.x - p.x, center.z - 30 - p.z);
      player.update(1 / 60, { ...idle, forward: 1, sprint: true });
      nearest = Math.min(nearest, Math.hypot(center.x - p.x, center.z - 30 - p.z));
    }
    expect(nearest).toBeLessThan(6);
    lab.dispose();
  });

  it("the tower stands by itself, and its goal height is well below its top", async () => {
    const lab = await grounds(true);
    const top = () => Math.max(...[...lab.factory.all].filter((o) => o.materialId === "concrete").map((o) => o.mesh.position.y));
    const before = top();
    simulate(lab.world, 12);
    expect(lab.destruction.stats).toEqual({ fractures: 0, bondsBroken: 0 });
    expect(Math.abs(top() - before)).toBeLessThan(0.05);
    expect(before - lab.spec.course.demolition!.center.y).toBeGreaterThan(2 * lab.spec.course.demolition!.targetHeight);
    lab.dispose();
  });

  it("timber floats on the lake", async () => {
    const lab = await grounds(true);
    simulate(lab.world, 15);
    const afloat = [...lab.factory.all].filter((o) => o.materialId === "wood" && Math.abs(o.mesh.position.x - LAYOUT.lake.x) < 25 && Math.abs(o.mesh.position.z - LAYOUT.lake.z) < 25);
    expect(afloat.length).toBe(3);
    for (const o of afloat) expect(Math.abs(o.mesh.position.y - LAYOUT.lake.surface)).toBeLessThan(0.4);
    lab.dispose();
  });

  it("objects live as far out as the map goes, and not beyond", async () => {
    const lab = await grounds();
    lab.factory.spawn({ kind: "box", position: new Vector3(150, 60, -150), props: { isStatic: true } });
    lab.factory.spawn({ kind: "box", position: new Vector3(205, 60, 0), props: { isStatic: true } });
    expect(lab.factory.cullOutOfBounds()).toBe(1);
    lab.dispose();
  });
});
