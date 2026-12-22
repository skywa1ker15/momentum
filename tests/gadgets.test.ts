import { describe, expect, it } from "vitest";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CONFIG } from "../src/core/config";
import { ExplosionSystem } from "../src/effects/Explosions";
import { type Gadget, GadgetSystem } from "../src/gadgets/GadgetSystem";
import { BUTTON, CANNON, CHARGE, LAMP } from "../src/gadgets/tuning";
import { DELAY } from "../src/gadgets/types";
import type { SandboxObject } from "../src/objects/ObjectFactory";
import { captureExperiment, validateExperiment } from "../src/persistence/Experiment";
import { GadgetTool } from "../src/tools/GadgetTool";
import { createLab, simulate } from "./helpers";

const UP = Vector3.Up();

async function setup() {
  const lab = await createLab();
  const explosions = new ExplosionSystem(lab.world, lab.factory, lab.destruction);
  const gadgets = new GadgetSystem(lab.scene, lab.world, lab.factory, lab.joints, explosions);
  const tool = new GadgetTool(lab.world, lab.factory, gadgets);
  const blasts: Array<{ at: number; center: Vector3 }> = [];
  explosions.onDetonate = (w) => blasts.push({ at: lab.world.simTime, center: w.center.clone() });
  return { ...lab, explosions, gadgets, tool, blasts };
}

type Lab = Awaited<ReturnType<typeof setup>>;

function crate(lab: Lab, position: Vector3, material: "wood" | "glass" | "steel" = "wood", size = 0.8): SandboxObject {
  return lab.factory.spawn({ kind: "box", material, size: new Vector3(size, size, size), position })!;
}

/** Selects a kind on the tool, then looks from `eye` at `target` and places it. */
function place(lab: Lab, kind: Gadget["kind"], eye: Vector3, target: Vector3): Gadget | null {
  while (lab.tool.kind !== kind) lab.tool.cycleKind(1);
  return lab.tool.place(eye, target.subtract(eye).normalize());
}

/** The gadget is where a point fixed to the host's top face is. */
function expectOnTop(g: Gadget, host: SandboxObject): void {
  const q = host.mesh.rotationQuaternion!;
  const at = new Vector3(0, host.size.y / 2, 0).rotateByQuaternionToRef(q, new Vector3()).addInPlace(host.mesh.position);
  expect(Vector3.Distance(g.position, at)).toBeLessThan(1e-3);
  expect(Vector3.Distance(g.node.position, at)).toBeLessThan(1e-3);
  expect(Vector3.Dot(g.normal, UP.rotateByQuaternionToRef(q, new Vector3()))).toBeGreaterThan(0.9999);
}

describe("charges", () => {
  it("go off on their own channel, once, where they are, and push things", async () => {
    const lab = await setup();
    const box = crate(lab, new Vector3(2, 0.25, 14), "wood", 0.5);
    lab.gadgets.add({ kind: "charge", channel: 1, position: new Vector3(0, 0, 14), normal: UP });
    simulate(lab.world, 0.5);
    expect(lab.gadgets.trigger(0)).toBe(0);
    simulate(lab.world, 0.2);
    expect(lab.blasts.length).toBe(0);
    expect(lab.gadgets.trigger(1)).toBe(1);
    expect(lab.gadgets.trigger(1)).toBe(0); // already on its way
    let speed = 0;
    simulate(lab.world, 0.3, () => {
      speed = Math.max(speed, box.body.getLinearVelocity().x);
    });
    expect(lab.blasts.length).toBe(1);
    expect(lab.blasts[0].center.y).toBeGreaterThan(0); // off the floor, or the floor would shield it
    expect(speed).toBeGreaterThan(1);
    expect(lab.gadgets.all.length).toBe(0);
    lab.dispose();
  });

  it("ten on one channel all go off, one after another, never more at once than the blast limit", async () => {
    const lab = await setup();
    // The first few sit on glass that the first blasts shatter, taking their mounts away.
    for (let i = 0; i < 10; i++) {
      const at = new Vector3(-4.5 + i, 0, 14);
      const host = i < 5 ? crate(lab, at.add(new Vector3(0, 0.4, 0)), "glass") : null;
      lab.gadgets.add({ kind: "charge", channel: 2, position: host ? at.add(new Vector3(0, 0.8, 0)) : at, normal: UP, host });
    }
    expect(lab.gadgets.trigger(2)).toBe(10);
    let most = 0;
    simulate(lab.world, 2, () => {
      most = Math.max(most, lab.explosions.waves.length);
    });
    expect(lab.blasts.length).toBe(10);
    expect(new Set(lab.blasts.map((b) => b.at.toFixed(4))).size).toBeGreaterThan(5); // a ripple
    expect(lab.blasts[9].at - lab.blasts[0].at).toBeLessThan(1);
    expect(most).toBeLessThanOrEqual(CONFIG.explosion.maxActiveWaves);
    expect(lab.gadgets.all.length).toBe(0);
    lab.dispose();
  });

  it("wait for a free slot while other blasts occupy them all", async () => {
    const lab = await setup();
    for (let i = 0; i < 3; i++) lab.gadgets.add({ kind: "charge", channel: 0, position: new Vector3(i, 0, 14), normal: UP });
    for (let i = 0; i < CONFIG.explosion.maxActiveWaves; i++) lab.explosions.detonate(new Vector3(0, 5, -15), 2);
    lab.blasts.length = 0;
    lab.gadgets.trigger(0);
    lab.world.step(1 / 60);
    expect(lab.blasts.length).toBe(0);
    expect(lab.gadgets.all.length).toBe(3);
    simulate(lab.world, 1);
    expect(lab.blasts.length).toBe(3);
    lab.dispose();
  });
});

describe("delays", () => {
  const spot = (x: number) => new Vector3(x, 0, 14);

  it("fire a channel in order at the right simulated times, whatever the time scale", async () => {
    for (const scale of [1, 0.25]) {
      const lab = await setup();
      lab.world.timeScale = scale;
      for (const [i, delay] of [1.5, 0, 0.5, 0.5, 0].entries()) lab.gadgets.add({ kind: "charge", channel: 0, position: spot(i), normal: UP, delay });
      const t0 = lab.world.simTime;
      expect(lab.gadgets.trigger(0)).toBe(5);
      simulate(lab.world, 2 / scale);
      expect(lab.blasts.map((b) => Math.round(b.center.x))).toEqual([1, 4, 2, 3, 0]);
      for (const [i, due] of [0, CHARGE.stagger, 0.5, 0.5 + CHARGE.stagger, 1.5].entries()) {
        const late = lab.blasts[i].at - t0 - due;
        expect(late).toBeGreaterThan(-1e-6);
        expect(late).toBeLessThan(1 / 60 + 1e-6);
      }
      lab.dispose();
    }
  });

  it("lose no charge and keep their order when more are due than there are blast slots", async () => {
    const lab = await setup();
    const n = CONFIG.explosion.maxActiveWaves * 2;
    for (let i = 0; i < n; i++) lab.gadgets.add({ kind: "charge", channel: 0, position: spot(-5 + i / 2), normal: UP, delay: i * DELAY.step });
    lab.gadgets.trigger(0);
    // Keeps every slot taken until all of them are overdue.
    const busy = lab.world.onBeforeStep.add(() => {
      while (lab.explosions.detonate(new Vector3(0, 6, -15), 2)) {}
    });
    simulate(lab.world, n * DELAY.step + 0.1);
    lab.world.onBeforeStep.remove(busy);
    expect(lab.gadgets.all.length).toBe(n);
    lab.blasts.length = 0;
    let most = 0;
    simulate(lab.world, 1.5, () => {
      most = Math.max(most, lab.explosions.waves.length);
    });
    expect(lab.blasts.map((b) => b.center.x)).toEqual(Array.from({ length: n }, (_, i) => expect.closeTo(-5 + i / 2, 1)));
    expect(most).toBe(CONFIG.explosion.maxActiveWaves);
    lab.dispose();
  });

  it("a triggered charge whose host goes falls, sticks where it lands and still goes off on time", async () => {
    const lab = await setup();
    const shelf = lab.factory.spawn({ kind: "box", material: "concrete", size: new Vector3(1, 0.4, 1), position: new Vector3(0, 4, 14), props: { isStatic: true } })!;
    const below = crate(lab, new Vector3(0, 0.4, 14), "steel");
    const g = lab.gadgets.add({ kind: "charge", channel: 0, position: new Vector3(0, 4.2, 14), normal: UP, host: shelf, delay: 2 })!;
    lab.gadgets.trigger(0);
    simulate(lab.world, 0.5);
    lab.factory.remove(shelf);
    simulate(lab.world, 1.3);
    expect(g.host).toBe(below);
    expectOnTop(g, below);
    expect(lab.blasts.length).toBe(0);
    simulate(lab.world, 0.3);
    expect(lab.blasts.length).toBe(1);
    expect(lab.blasts[0].center.y).toBeCloseTo(0.8 + CHARGE.standoff, 2);
    lab.dispose();
  });

  it("are set on the charge aimed at, or else on the next one placed", async () => {
    const lab = await setup();
    const eye = new Vector3(0, 1.7, 17);
    const at = (p: Vector3) => p.subtract(eye).normalize();
    lab.world.step(1 / 60);
    expect(lab.tool.adjustDelay(eye, at(spot(0)), 3)).toEqual({ target: "next", delay: 0.75 });
    const g = place(lab, "charge", eye, spot(0))!;
    expect(g.delay).toBe(0.75);
    expect(lab.tool.adjustDelay(eye, at(spot(0)), 2)).toEqual({ target: "aimed", delay: 1.25 });
    expect(lab.tool.delay).toBe(0.75);
    expect(lab.tool.adjustDelay(eye, at(spot(0)), -99)).toEqual({ target: "aimed", delay: 0 });
    expect(lab.tool.adjustDelay(eye, UP, 99)).toEqual({ target: "next", delay: DELAY.max });
    lab.gadgets.setDelay(g, 5);
    lab.gadgets.trigger(0);
    lab.gadgets.setDelay(g, 0); // too late
    expect(g.delay).toBe(5);
    const button = place(lab, "button", eye, spot(2))!;
    expect(button.delay).toBe(0);
    lab.gadgets.setDelay(button, 3);
    expect(button.delay).toBe(0);
    lab.dispose();
  });

  it("survive a save, are optional in one, and nonsense in one is put right", async () => {
    const lab = await setup();
    lab.gadgets.add({ kind: "charge", channel: 0, position: spot(0), normal: UP, delay: 3.25 });
    lab.gadgets.add({ kind: "button", channel: 0, position: spot(2), normal: UP });
    const systems = { ...lab, environmentId: "lab", roomBody: () => null };
    const saved = JSON.parse(JSON.stringify(captureExperiment(systems)));
    expect(saved.gadgets.map((s: { delay?: number }) => s.delay)).toEqual([3.25, undefined]);
    const read = (delay: unknown) => {
      const data = validateExperiment({ ...saved, gadgets: [{ ...saved.gadgets[0], delay }] }, ["lab"]);
      expect(lab.gadgets.restore(data.gadgets!, new Map())).toBe(0);
      return lab.gadgets.all[0].delay;
    };
    expect(read(3.25)).toBe(3.25);
    expect(read(undefined)).toBe(0);
    expect(read(1.3)).toBe(1.25);
    expect(read(-4)).toBe(0);
    expect(read(1e9)).toBe(DELAY.max);
    for (const junk of ["2", null, {}, Number.NaN]) expect(read(junk)).toBe(0);
    lab.gadgets.restore([{ ...saved.gadgets[0], delay: Number.NaN }], new Map());
    expect(lab.gadgets.all[0].delay).toBe(0);
    lab.dispose();
  });

  it("make the lamp blink faster and faster", async () => {
    const lab = await setup();
    const g = lab.gadgets.add({ kind: "charge", channel: 0, position: spot(0), normal: UP, delay: 4 })!;
    const lamp = g.node.getChildMeshes().filter((m) => m.name.endsWith("glow"))[2];
    const blinks: number[] = [];
    lab.gadgets.trigger(0);
    for (let second = 0; second < 4; second++) {
      let changes = 0;
      let was = lamp.isEnabled();
      for (let i = 0; i < 59; i++) {
        lab.world.step(1 / 60);
        lab.gadgets.updateVisuals(1 / 60);
        if (lamp.isEnabled() !== was) changes++;
        was = lamp.isEnabled();
      }
      blinks.push(changes);
    }
    expect(blinks[0]).toBeGreaterThan(0);
    expect(blinks[2]).toBeGreaterThan(blinks[0]);
    expect(blinks[3]).toBeGreaterThan(blinks[2] * 1.5);
    lab.dispose();
  });
});

describe("gadgets on objects", () => {
  it("follow their host as it tumbles, and through a change of material", async () => {
    const lab = await setup();
    const host = crate(lab, new Vector3(0, 2, 14));
    const g = lab.gadgets.add({ kind: "charge", channel: 0, position: new Vector3(0, 2.4, 14), normal: UP, host })!;
    host.body.setAngularVelocity(new Vector3(4, 1, 2));
    host.body.setLinearVelocity(new Vector3(1, 0, 0));
    simulate(lab.world, 1, () => expectOnTop(g, host));
    expect(Vector3.Distance(g.position, new Vector3(0, 2.4, 14))).toBeGreaterThan(0.5);
    lab.factory.setMaterial(host, "steel");
    host.body.setLinearVelocity(new Vector3(0, 5, 0));
    simulate(lab.world, 0.5);
    expect(lab.gadgets.all).toContain(g);
    expectOnTop(g, host);
    // Drawn on the interpolated host
    host.mesh.position.x += 0.1;
    lab.gadgets.updateVisuals(1 / 60);
    expectOnTop(g, host);
    lab.dispose();
  });

  it("go when the host is removed or fractures, and never cling to a recycled mesh", async () => {
    const lab = await setup();
    const removed = crate(lab, new Vector3(-2, 0.4, 14));
    const broken = crate(lab, new Vector3(2, 0.4, 14), "glass");
    lab.gadgets.add({ kind: "charge", channel: 0, position: new Vector3(-2, 0.8, 14), normal: UP, host: removed });
    lab.gadgets.add({ kind: "relay", channel: 0, position: new Vector3(2, 0.8, 14), normal: UP, host: broken });
    const stays = lab.gadgets.add({ kind: "charge", channel: 0, position: new Vector3(0, 0, 18), normal: UP })!;
    lab.world.step(1 / 60);
    lab.factory.remove(removed);
    expect(lab.gadgets.all.length).toBe(2);
    expect(removed.mesh.getChildMeshes().length).toBe(0);
    lab.destruction.registerImpact(broken, broken.props.mass * 60, null);
    lab.world.step(1 / 60);
    expect(lab.destruction.stats.fractures).toBe(1);
    expect(lab.gadgets.all).toEqual([stays]);
    simulate(lab.world, 0.2);
    lab.dispose();
  });
});

describe("cannon", () => {
  it("fires a steel ball along its aim from clear of the muzzle, then reloads", async () => {
    const lab = await setup();
    const aim = new Vector3(0, 0.2, -1).normalize();
    const g = lab.gadgets.add({ kind: "cannon", channel: 3, position: new Vector3(0, 0, 20), normal: UP, aim })!;
    expect(Vector3.Distance(g.aim!, aim)).toBeLessThan(1e-4);
    const fired: SandboxObject[] = [];
    lab.gadgets.onFire = (_c, b) => fired.push(b);
    const bodies = lab.world.bodyCount;
    expect(lab.gadgets.use(g)).toBe("fired");
    expect(lab.world.bodyCount).toBe(bodies + 1);
    const ball = fired[0];
    expect(ball.materialId).toBe("steel");
    expect(ball.size.x).toBeCloseTo(CONFIG.gadgets.cannon.diameter, 6);
    const start = ball.mesh.position.clone();
    lab.world.step(1 / 60);
    // Leaves at full speed along the aim: not deflected or pushed out by the barrel.
    const v = ball.body.getLinearVelocity();
    expect(v.length()).toBeCloseTo(CONFIG.gadgets.cannon.speed, 0);
    expect(Vector3.Dot(v.normalizeToNew(), aim)).toBeGreaterThan(0.999);
    expect(Vector3.Dot(ball.mesh.position.subtract(start).normalize(), aim)).toBeGreaterThan(0.999);

    expect(lab.gadgets.use(g)).toBe("cooldown");
    expect(lab.gadgets.trigger(3)).toBe(0);
    simulate(lab.world, CONFIG.gadgets.cannon.reload);
    expect(lab.gadgets.trigger(3)).toBe(1);
    expect(fired.length).toBe(2);
    lab.dispose();
  });

  it("its drawn barrel points where it shoots, on floors and walls alike", async () => {
    const lab = await setup();
    const cases: Array<[Vector3, Vector3]> = [
      [UP, new Vector3(0.6, 0.3, -0.7)],
      [new Vector3(0, 0, 1), new Vector3(0.2, 0.1, 1)],
      [new Vector3(0.3, 0.9, 0.1), new Vector3(1, 0.4, 0)],
      [UP, UP],
    ];
    for (const [normal, aim] of cases) {
      const g = lab.gadgets.add({ kind: "cannon", channel: 0, position: new Vector3(0, 4, 0), normal, aim })!;
      const barrel = g.node.getChildTransformNodes(true).find((n) => n.name.endsWith("barrel"))!;
      barrel.computeWorldMatrix(true);
      expect(Vector3.Dot(barrel.getDirection(Vector3.Forward()).normalize(), aim.normalizeToNew())).toBeGreaterThan(0.9999);
      expect(Vector3.Dot(g.node.getDirection(UP), normal.normalizeToNew())).toBeGreaterThan(0.9999);
      expect(Vector3.Dot(g.aim!, aim.normalizeToNew())).toBeGreaterThan(0.9999);
      lab.gadgets.remove(g);
    }
    lab.dispose();
  });

  it("is solid where it is drawn, refuses at the object limit and with a blocked muzzle", async () => {
    const lab = await setup();
    const g = lab.gadgets.add({ kind: "cannon", channel: 0, position: new Vector3(0, 0, 14), normal: UP, aim: new Vector3(0, 0, -1) })!;
    lab.world.step(1 / 60);
    // Straight down onto the middle of the barrel, which is a horizontal cylinder.
    const top = lab.world.raycast(new Vector3(0, 3, 13.4), new Vector3(0, 0, 13.4))!;
    expect(top.body.transformNode).toBe(g.node);
    expect(top.point.y).toBeCloseTo(CANNON.pivotHeight + CANNON.barrelDiameter / 2, 1);

    const plug = crate(lab, new Vector3(0, 0.6, 12.6), "wood", 1.1);
    lab.world.step(1 / 60);
    expect(lab.gadgets.use(g)).toBe("none");
    lab.factory.remove(plug);
    lab.world.step(1 / 60);
    while (!lab.factory.atLimit) lab.factory.spawn({ kind: "box", position: new Vector3(0, 8, -20), size: new Vector3(0.1, 0.1, 0.1), props: { isStatic: true } });
    expect(lab.gadgets.use(g)).toBe("limit");
    expect(lab.gadgets.trigger(0)).toBe(0);
    lab.dispose();
  });

  it("goes when its mount moves out from under it", async () => {
    const lab = await setup();
    const block = lab.factory.spawn({ kind: "box", material: "concrete", size: new Vector3(2, 1, 2), position: new Vector3(0, 3, 14), props: { isStatic: true } })!;
    lab.world.step(1 / 60);
    expect(place(lab, "cannon", new Vector3(0, 6, 17), new Vector3(0, 3.5, 14.5))!.host).toBe(block);
    simulate(lab.world, 0.5);
    expect(lab.gadgets.all.length).toBe(1);
    lab.factory.setProps(block, { isStatic: false });
    simulate(lab.world, 0.5);
    expect(lab.gadgets.all.length).toBe(0);
    lab.dispose();
  });

  it("recoil and flash are drawn only and come to rest", async () => {
    const lab = await setup();
    const g = lab.gadgets.add({ kind: "cannon", channel: 0, position: new Vector3(0, 0, 14), normal: UP, aim: new Vector3(0, 0, -1) })!;
    const barrel = g.node.getChildTransformNodes(true).find((n) => n.name.endsWith("barrel"))!;
    const flash = g.node.getChildMeshes().find((m) => m.name.endsWith("flash"))!;
    lab.gadgets.use(g);
    lab.gadgets.updateVisuals(1 / 120);
    expect(barrel.position.z).toBeLessThan(-CANNON.recoil / 2);
    expect(flash.isEnabled()).toBe(true);
    for (let i = 0; i < 180; i++) lab.gadgets.updateVisuals(1 / 60);
    expect(barrel.position.z).toBeCloseTo(0, 6);
    expect(flash.isEnabled()).toBe(false);
    lab.dispose();
  });
});

describe("buttons and relays", () => {
  it("a button fires everything else on its channel and visibly goes in", async () => {
    const lab = await setup();
    const button = lab.gadgets.add({ kind: "button", channel: 1, position: new Vector3(3, 0, 14), normal: UP })!;
    expect(lab.gadgets.use(button)).toBe("none"); // nothing on the channel yet
    lab.gadgets.add({ kind: "charge", channel: 1, position: new Vector3(-3, 0, 14), normal: UP });
    lab.gadgets.add({ kind: "cannon", channel: 1, position: new Vector3(0, 0, 14), normal: UP, aim: new Vector3(0, 0.2, -1) });
    lab.gadgets.add({ kind: "charge", channel: 2, position: new Vector3(-3, 0, 10), normal: UP });
    const seen: Array<[number, number]> = [];
    lab.gadgets.onTrigger = (channel, count) => seen.push([channel, count]);
    const cap = button.node.getChildMeshes().find((m) => m.name.endsWith("glow"))!;
    for (let i = 0; i < 60; i++) lab.gadgets.updateVisuals(1 / 60);
    const rest = cap.position.y;
    expect(rest).toBeGreaterThan(BUTTON.postHeight);
    expect(lab.gadgets.use(button)).toBe("fired");
    expect(seen).toEqual([[1, 2]]);
    lab.gadgets.updateVisuals(1 / 60);
    expect(rest - cap.position.y).toBeGreaterThan(BUTTON.travel * 0.9);
    for (let i = 0; i < 60; i++) lab.gadgets.updateVisuals(1 / 60);
    expect(cap.position.y).toBeCloseTo(rest, 6);
    simulate(lab.world, 0.5);
    expect(lab.blasts.length).toBe(1);
    expect(lab.gadgets.all.map((g) => g.kind)).toEqual(["button", "cannon", "charge"]);
    expect(lab.gadgets.use(lab.gadgets.all[2])).toBe("none"); // a charge only answers its channel
    lab.dispose();
  });

  it("a relay toggles its host's motors and remembers their speed, also through a material change", async () => {
    const lab = await setup();
    const axle = lab.factory.spawn({ kind: "box", material: "steel", position: new Vector3(0, 3, 14), props: { isStatic: true } })!;
    const wheel = crate(lab, new Vector3(1, 3, 14), "wood", 0.5);
    const motor = lab.joints.create("motor", wheel, axle.body, axle, new Vector3(1, 3, 14), Vector3.Right())!;
    lab.joints.setMotorSpeed(motor, -6);
    // One at each end of the same motor: they must not cancel each other out.
    const relay = lab.gadgets.add({ kind: "relay", channel: 0, position: new Vector3(1.25, 3, 14), normal: Vector3.Right(), host: wheel })!;
    lab.gadgets.add({ kind: "relay", channel: 0, position: new Vector3(0, 3.3, 14), normal: UP, host: axle });
    simulate(lab.world, 1);
    expect(Math.abs(wheel.body.getAngularVelocity().x)).toBeCloseTo(6, 0);
    const lamp = relay.node.getChildMeshes().filter((m) => m.name.endsWith("glow"))[1];
    lab.gadgets.updateVisuals(LAMP.period);
    expect(lamp.isEnabled()).toBe(true);

    expect(lab.gadgets.trigger(0)).toBe(2);
    simulate(lab.world, 1);
    expect(motor.motorSpeed).toBe(0);
    expect(Math.abs(wheel.body.getAngularVelocity().x)).toBeLessThan(0.1);
    lab.gadgets.updateVisuals(LAMP.period);
    expect(lamp.isEnabled()).toBe(false);

    lab.factory.setMaterial(wheel, "steel");
    lab.gadgets.trigger(0);
    simulate(lab.world, 1);
    expect(lab.joints.all[0].motorSpeed).toBe(-6);
    expect(Math.abs(wheel.body.getAngularVelocity().x)).toBeCloseTo(6, 0);
    // With its motor gone a relay has nothing to do.
    lab.joints.clear();
    expect(lab.gadgets.trigger(0)).toBe(0);
    lab.dispose();
  });
});

describe("aiming at gadgets", () => {
  it("finds the one under the crosshair within reach, but not through walls or objects", async () => {
    const lab = await setup();
    const near = lab.gadgets.add({ kind: "charge", channel: 0, position: new Vector3(0, 0, 12), normal: UP })!;
    // On the far (north) side of the pillar at (9, 8), and on its near side
    const hidden = lab.gadgets.add({ kind: "button", channel: 0, position: new Vector3(9, 1.5, 7.4), normal: new Vector3(0, 0, -1) })!;
    const eye = new Vector3(0, 1.7, 15);
    const look = (from: Vector3, g: Gadget) => lab.gadgets.pick(from, g.position.add(g.normal.scale(0.04)).subtract(from).normalize(), 30);
    lab.world.step(1 / 60);
    expect(look(eye, near)).toBe(near);
    expect(lab.gadgets.pick(eye, near.position.subtract(eye).normalize(), 2)).toBeNull(); // out of reach
    expect(lab.gadgets.pick(eye, new Vector3(1, 0, 0), 30)).toBeNull();
    expect(lab.gadgets.pick(eye, eye.subtract(near.position).normalize(), 30)).toBeNull(); // behind the player
    expect(look(new Vector3(9, 1.5, 12), hidden)).toBeNull();
    expect(look(new Vector3(9, 1.5, 3), hidden)).toBe(hidden);
    const screen = crate(lab, new Vector3(0, 0.6, 13), "wood", 1.2);
    lab.world.step(1 / 60);
    expect(look(eye, near)).toBeNull();
    lab.factory.remove(screen);

    const cannon = lab.gadgets.add({ kind: "cannon", channel: 0, position: new Vector3(-4, 0, 12), normal: UP, aim: new Vector3(0, 0, -1) })!;
    lab.world.step(1 / 60);
    const at = new Vector3(-4, CANNON.pivotHeight, 12).subtract(eye).normalize();
    expect(lab.gadgets.pick(eye, at, 30)).toBe(cannon);
    expect(lab.tool.removeAimed(eye, at)).toBe(true);
    expect(lab.tool.removeAimed(eye, at)).toBe(false);
    expect(lab.gadgets.all.length).toBe(2);
    lab.dispose();
  });

  it("the tool places on suitable surfaces only, up to the limit", async () => {
    const lab = await setup();
    const box = crate(lab, new Vector3(0, 0.4, 12));
    lab.world.step(1 / 60);
    const eye = new Vector3(0, 1.7, 15);
    const floor = new Vector3(3, 0, 12);
    const charge = place(lab, "charge", eye, box.mesh.position)!;
    expect(charge.host).toBe(box);
    expect(charge.channel).toBe(0);
    lab.tool.cycleChannel();
    expect(place(lab, "button", eye, floor)!.channel).toBe(1);
    expect(place(lab, "relay", eye, floor)).toBeNull(); // nothing to act on
    expect(place(lab, "relay", eye, box.mesh.position)!.host).toBe(box);
    expect(place(lab, "cannon", eye, box.mesh.position)).toBeNull(); // would ride on a loose crate
    expect(place(lab, "cannon", eye, new Vector3(0, 0, 14.8))).toBeNull(); // around the player's feet
    const gun = place(lab, "cannon", eye, new Vector3(-3, 0, 12))!;
    // Points the way the player looks, raised a little
    expect(gun.aim!.y).toBeCloseTo(Math.sin(CANNON.placeElevation), 3);
    expect(gun.aim!.x).toBeLessThan(-0.5);
    expect(gun.aim!.z).toBeLessThan(-0.5);
    lab.world.step(1 / 60);
    expect(place(lab, "charge", eye, new Vector3(-3, CANNON.pivotHeight, 12))).toBeNull(); // on the gun
    const wallGun = place(lab, "cannon", eye, new Vector3(-18, 3, 12))!;
    expect(wallGun.aim!.x).toBeCloseTo(1, 3);
    while (lab.gadgets.all.length < CONFIG.gadgets.max) expect(place(lab, "charge", eye, floor)).not.toBeNull();
    expect(place(lab, "charge", eye, floor)).toBeNull();
    lab.dispose();
  });
});

describe("gadget housekeeping", () => {
  it("survives a JSON round trip onto new objects", async () => {
    const lab = await setup();
    const build = () => {
      const axle = lab.factory.spawn({ kind: "box", material: "steel", position: new Vector3(0, 3, 14), props: { isStatic: true } })!;
      const wheel = crate(lab, new Vector3(1, 3, 14), "wood", 0.5);
      const motor = lab.joints.create("motor", wheel, axle.body, axle, new Vector3(1, 3, 14), Vector3.Right())!;
      return { axle, wheel, motor };
    };
    const old = build();
    lab.joints.setMotorSpeed(old.motor, -6);
    lab.gadgets.add({ kind: "relay", channel: 0, position: new Vector3(1.25, 3, 14), normal: Vector3.Right(), host: old.wheel });
    lab.gadgets.add({ kind: "cannon", channel: 3, position: new Vector3(4, 0, 14), normal: UP, aim: new Vector3(0.5, 0.3, -1).normalize() });
    lab.gadgets.add({ kind: "button", channel: 0, position: new Vector3(-4, 0, 14), normal: UP });
    lab.gadgets.add({ kind: "charge", channel: 2, position: new Vector3(0, 3.3, 14), normal: UP, host: old.axle });
    lab.gadgets.trigger(0); // motor off, its speed known only to the relay
    const saved = JSON.parse(JSON.stringify(lab.gadgets.capture()));
    const ids = [old.axle.id, old.wheel.id];
    lab.gadgets.clear();
    lab.joints.clear();
    lab.factory.clear();

    const now = build();
    lab.joints.setMotorSpeed(now.motor, 0); // as the joint was saved
    const objects = new Map([[ids[0], now.axle], [ids[1], now.wheel]]);
    lab.gadgets.add({ kind: "charge", channel: 0, position: Vector3.Zero(), normal: UP }); // replaced by the restore
    expect(lab.gadgets.restore(saved, objects)).toBe(0);
    expect(lab.gadgets.all.map((g) => [g.kind, g.channel])).toEqual([["relay", 0], ["cannon", 3], ["button", 0], ["charge", 2]]);
    expect(lab.gadgets.all[0].host).toBe(now.wheel);
    expect(lab.gadgets.all[3].host).toBe(now.axle);
    const again = JSON.parse(JSON.stringify(lab.gadgets.capture()));
    for (const [i, s] of saved.entries()) {
      for (const key of ["position", "normal", "aim"] as const) {
        for (const [k, v] of (s[key] ?? []).entries()) expect(again[i][key][k]).toBeCloseTo(v, 4);
      }
    }
    lab.gadgets.trigger(0);
    expect(now.motor.motorSpeed).toBe(-6);

    // Unusable entries are counted, not fatal.
    const bad = [{ ...saved[3], host: 999 }, { ...saved[2], position: [Number.NaN, 0, 0] }, { ...saved[2], kind: "laser" }, saved[2]];
    expect(lab.gadgets.restore(bad, objects)).toBe(3);
    expect(lab.gadgets.all.length).toBe(1);
    lab.dispose();
  });

  it("clear() leaves no bodies, meshes, nodes or materials behind", async () => {
    const lab = await setup();
    const host = crate(lab, new Vector3(0, 0.4, 14));
    const count = () => [lab.world.bodyCount, lab.scene.meshes.length, lab.scene.transformNodes.length, lab.scene.materials.length, lab.scene.geometries.length];
    const before = count();
    for (let round = 0; round < 3; round++) {
      lab.gadgets.add({ kind: "charge", channel: 0, position: new Vector3(0, 0.8, 14), normal: UP, host });
      lab.gadgets.add({ kind: "relay", channel: 1, position: new Vector3(0, 0.8, 14), normal: UP, host });
      lab.gadgets.add({ kind: "button", channel: 2, position: new Vector3(3, 0, 14), normal: UP });
      lab.gadgets.add({ kind: "button", channel: 2, position: new Vector3(3, 2, 14), normal: Vector3.Right() });
      lab.gadgets.add({ kind: "cannon", channel: 3, position: new Vector3(5, 0, 14), normal: UP, aim: new Vector3(0, 0, 1) });
      lab.gadgets.trigger(0);
      lab.gadgets.updateVisuals(1 / 60);
      lab.gadgets.clear();
      expect(count()).toEqual(before);
    }
    simulate(lab.world, 0.5);
    expect(lab.blasts.length).toBe(0); // a cleared charge does not go off later
    expect(lab.world.raycast(new Vector3(5, 3, 14), new Vector3(5, -1, 14))!.point.y).toBeCloseTo(0, 3);
    lab.dispose();
  });

  it("none of its meshes answer Babylon's own picking", async () => {
    const lab = await setup();
    for (const kind of ["charge", "cannon", "button", "relay"] as const) lab.gadgets.add({ kind, channel: 0, position: new Vector3(0, 0, 14), normal: UP, aim: new Vector3(0, 0, 1) });
    expect(lab.gadgets.all.flatMap((g) => g.node.getChildMeshes()).every((m) => !m.isPickable)).toBe(true);
    expect(lab.gadgets.all.every((g) => g.node.rotationQuaternion instanceof Quaternion)).toBe(true);
    lab.dispose();
  });
});
