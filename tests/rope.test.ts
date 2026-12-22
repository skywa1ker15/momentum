import { describe, expect, it } from "vitest";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Joint } from "../src/construction/Joints";
import { CONFIG } from "../src/core/config";
import { FieldVisuals } from "../src/render/FieldVisuals";
import { LinkTool } from "../src/tools/LinkTool";
import { createLab, simulate } from "./helpers";

type Lab = Awaited<ReturnType<typeof createLab>>;

const CEILING_Y = 11;
const HOOK = new Vector3(0, CEILING_Y, 14);

function ceiling(lab: Lab): PhysicsBody {
  return lab.world.raycast(new Vector3(5, 5, 18), new Vector3(5, 20, 18))!.body;
}

function ropeSpan(lab: Lab, joint: Joint): number {
  return Vector3.Distance(lab.joints.pivotWorld(joint, new Vector3()), lab.joints.pivotWorldB(joint, new Vector3()));
}

/** A steel ball under the ceiling hook, on a rope of the given length tied to its centre. */
function hang(lab: Lab, position: Vector3, length?: number) {
  const ball = lab.factory.spawn({ kind: "sphere", material: "steel", size: new Vector3(0.5, 0.5, 0.5), position })!;
  const joint = lab.joints.create("rope", ball, ceiling(lab), null, HOOK, Vector3.Up(), position, length)!;
  return { ball, joint };
}

describe("rope", () => {
  it("does nothing while slack, then stops the fall at its length", async () => {
    const lab = await createLab();
    const { ball, joint } = hang(lab, new Vector3(0, 9, 14), 6);
    expect(joint.ropeLength).toBe(6);
    const t0 = lab.world.simTime;
    simulate(lab.world, 0.5);
    const t = lab.world.simTime - t0;
    // Free fall while slack
    expect(9 - ball.mesh.position.y).toBeCloseTo(0.5 * 9.81 * t * t, 1);
    let longest = 0;
    simulate(lab.world, 5, () => {
      longest = Math.max(longest, ropeSpan(lab, joint));
    });
    expect(longest).toBeLessThan(6.1); // even while catching a falling load
    expect(ropeSpan(lab, joint)).toBeGreaterThan(5.97);
    expect(ropeSpan(lab, joint)).toBeLessThan(6.03);
    lab.dispose();
  });

  it("holds a swinging pendulum at its length", async () => {
    const lab = await createLab();
    const { ball, joint } = hang(lab, new Vector3(4, 8, 14)); // no length given: taut from the start
    expect(joint.ropeLength).toBeCloseTo(5, 4);
    let min = Infinity;
    let max = 0;
    let left = 0;
    simulate(lab.world, 8, () => {
      min = Math.min(min, ropeSpan(lab, joint));
      max = Math.max(max, ropeSpan(lab, joint));
      left = Math.min(left, ball.mesh.position.x);
    });
    expect(max).toBeLessThan(5.04);
    expect(min).toBeGreaterThan(4.96);
    expect(left).toBeLessThan(-3); // it did swing across
    lab.dispose();
  });

  it("leaves the bodies it joins free to collide", async () => {
    const lab = await createLab();
    const base = lab.factory.spawn({ kind: "box", material: "steel", size: new Vector3(1, 1, 1), position: new Vector3(0, 0.5, 14) })!;
    const top = lab.factory.spawn({ kind: "box", material: "wood", position: new Vector3(0, 3, 14) })!;
    lab.joints.create("rope", top, base.body, base, new Vector3(0, 1, 14), Vector3.Up(), new Vector3(0, 2.7, 14), 5);
    simulate(lab.world, 3);
    expect(top.mesh.position.y).toBeGreaterThan(1.2);
    lab.dispose();
  });

  it("reels a load up and lets it down again, within the configured limits", async () => {
    const lab = await createLab();
    const { ball, joint } = hang(lab, new Vector3(0, 3, 14));
    simulate(lab.world, 6); // long enough to come to rest, so shortening has to wake it
    for (let i = 0; i < 120; i++) {
      lab.joints.setRopeLength(joint, joint.ropeLength! - CONFIG.rope.reelSpeed / 60);
      lab.world.step(1 / 60);
    }
    simulate(lab.world, 1);
    expect(joint.ropeLength).toBeCloseTo(8 - CONFIG.rope.reelSpeed * 2, 3);
    expect(ball.mesh.position.y).toBeCloseTo(3 + CONFIG.rope.reelSpeed * 2, 1);
    lab.joints.setRopeLength(joint, 6);
    simulate(lab.world, 3);
    expect(ball.mesh.position.y).toBeCloseTo(CEILING_Y - 6, 1);
    lab.joints.setRopeLength(joint, 1000);
    expect(joint.ropeLength).toBe(CONFIG.rope.maxLength);
    lab.joints.setRopeLength(joint, Number.NaN);
    expect(joint.ropeLength).toBe(CONFIG.rope.maxLength);
    lab.dispose();
  });

  it("keeps its length, ends and id when either object is rebuilt", async () => {
    const lab = await createLab();
    const a = lab.factory.spawn({ kind: "box", material: "wood", position: new Vector3(-1.5, 0.3, 14) })!;
    const b = lab.factory.spawn({ kind: "box", material: "wood", position: new Vector3(1.5, 0.3, 14) })!;
    const before = lab.joints.create("rope", a, b.body, b, new Vector3(1.2, 0.3, 14), Vector3.Up(), new Vector3(-1.2, 0.3, 14), 4)!;
    lab.factory.setMaterial(b, "steel");
    lab.factory.setMaterial(a, "rubber");
    const after = lab.joints.all[0];
    expect(lab.joints.all.length).toBe(1);
    expect(after.id).toBe(before.id);
    expect(after.ropeLength).toBe(4);
    expect(ropeSpan(lab, after)).toBeCloseTo(2.4, 3);
    // Still a working rope on the new bodies
    a.body.setLinearVelocity(new Vector3(-12, 0, 0));
    let longest = 0;
    simulate(lab.world, 2, () => {
      longest = Math.max(longest, ropeSpan(lab, after));
    });
    expect(longest).toBeGreaterThan(3.9);
    expect(longest).toBeLessThan(4.1);
    lab.dispose();
  });

  it("ties to a body that is not a sandbox object, and is removed with that body", async () => {
    const lab = await createLab();
    const node = new TransformNode("vehicle-1", lab.scene);
    node.position.set(0, 0.55, 10);
    node.rotationQuaternion = Quaternion.Identity();
    const body = new PhysicsBody(node, PhysicsMotionType.DYNAMIC, false, lab.scene);
    const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(1.8, 1, 3.4), lab.scene);
    body.shape = shape;
    body.setMassProperties({ mass: 900 });
    const crate = lab.factory.spawn({ kind: "box", material: "wood", position: new Vector3(0, 0.31, 14) })!;
    lab.world.step(1 / 60);
    const joint = lab.joints.create("rope", crate, body, null, new Vector3(0, 0.5, 11.7), Vector3.Up(), new Vector3(0, 0.3, 13.7))!;
    // Towing: drive off and the crate follows at the end of the rope.
    simulate(lab.world, 2, () => body.setLinearVelocity(new Vector3(0, body.getLinearVelocity().y, -3)));
    expect(crate.mesh.position.z).toBeLessThan(10);
    expect(ropeSpan(lab, joint)).toBeLessThan(joint.ropeLength! + 0.05);
    expect(lab.joints.removeForBody(body)).toBe(1);
    expect(lab.joints.removeForBody(body)).toBe(0);
    expect(lab.joints.all.length).toBe(0);
    body.dispose();
    shape.dispose();
    simulate(lab.world, 0.5);
    lab.dispose();
  });

  it("the link tool ties a rope in two clicks and reels it, but not against a stuck load", async () => {
    const lab = await createLab();
    const tool = new LinkTool(lab.world, lab.factory, lab.joints);
    const crate = lab.factory.spawn({ kind: "box", material: "wood", position: new Vector3(0, 0.3, 14) })!;
    lab.world.step(1 / 60);
    while (tool.kind !== "rope") tool.cycleKind(1);
    const eye = new Vector3(0, 1.7, 17);
    const aim = () => crate.mesh.position.subtract(eye).normalize();
    expect(tool.reel(eye, aim(), -0.1)).toBeNull(); // no rope yet
    expect(tool.click(eye, aim()).status).toBe("first");
    const up = HOOK.subtract(eye).normalize();
    expect(tool.click(eye, up).status).toBe("joined");
    const joint = lab.joints.all[0];
    const start = joint.ropeLength!;
    expect(start).toBeCloseTo(ropeSpan(lab, joint), 3);
    for (let i = 0; i < 60; i++) {
      tool.reel(eye, aim(), -CONFIG.rope.reelSpeed / 60);
      lab.world.step(1 / 60);
    }
    expect(joint.ropeLength).toBeCloseTo(start - CONFIG.rope.reelSpeed, 1);
    expect(crate.mesh.position.y).toBeGreaterThan(1.8);
    expect(tool.reel(eye, aim(), 1)).toBeCloseTo(joint.ropeLength!, 6);

    // Pinned load: the reel stalls instead of winding up a violation.
    lab.factory.setProps(crate, { isStatic: true });
    const span = ropeSpan(lab, joint);
    for (let i = 0; i < 300; i++) tool.reel(eye, aim(), -0.05);
    expect(joint.ropeLength).toBeGreaterThan(span - 0.3);
    lab.dispose();
  });

  it("refuses to span more than the longest rope", async () => {
    const lab = await createLab();
    lab.world.setGravity(Vector3.Zero());
    const a = lab.factory.spawn({ kind: "box", position: new Vector3(0, 5, -23) })!;
    const b = lab.factory.spawn({ kind: "box", position: new Vector3(0, 5, 23) })!;
    expect(lab.joints.create("rope", a, b.body, b, b.mesh.position, Vector3.Up(), a.mesh.position)).toBeNull();
    expect(lab.joints.all.length).toBe(0);
    lab.dispose();
  });

  it("is drawn hanging when slack, straight when taut, and without making meshes per frame", async () => {
    const lab = await createLab();
    const visuals = new FieldVisuals(lab.scene, lab.fields, lab.joints, lab.materials);
    const idle = lab.scene.meshes.length;
    const { joint } = hang(lab, new Vector3(4, 8, 14), 7);
    const segments = lab.scene.meshes.filter((m) => m.name.startsWith(`rope-${joint.id}-`));
    const count = lab.scene.meshes.length;
    const lowest = () => Math.min(...segments.map((m) => m.position.y));
    const drawn = () => segments.reduce((sum, m) => sum + m.scaling.y, 0);
    visuals.update();
    expect(lowest()).toBeLessThan(7.5); // below both ends (8 and 11)
    expect(drawn()).toBeGreaterThan(6.4);
    expect(drawn()).toBeLessThan(7.6);
    lab.joints.setRopeLength(joint, 5);
    for (let i = 0; i < 30; i++) visuals.update();
    expect(drawn()).toBeCloseTo(5, 2);
    expect(lab.scene.meshes.length).toBe(count);

    // A slack rope between two things on the floor lies on it.
    const a = lab.factory.spawn({ kind: "box", position: new Vector3(-1.5, 0.3, 6) })!;
    const b = lab.factory.spawn({ kind: "box", position: new Vector3(1.5, 0.3, 6) })!;
    lab.world.step(1 / 60);
    const flat = lab.joints.create("rope", a, b.body, b, new Vector3(1.2, 0.3, 6), Vector3.Up(), new Vector3(-1.2, 0.3, 6), 5)!;
    visuals.update();
    const low = Math.min(...lab.scene.meshes.filter((m) => m.name.startsWith(`rope-${flat.id}-`)).map((m) => m.position.y));
    expect(low).toBeGreaterThan(0);
    lab.joints.clear();
    lab.factory.clear();
    expect(lab.scene.meshes.length).toBe(idle + 4); // the factory keeps its box, sphere and two sphere detail levels
    expect(lab.scene.meshes.some((m) => /^rope-\d/.test(m.name))).toBe(false);
    lab.dispose();
  });
});
