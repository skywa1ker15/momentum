// End-to-end checks of the Demolition District: collapse, timed charges, stress view, replay, goals, saving.
// Usage and environment variables are those of smoke.mjs. The parts are independent: name one or
// more (charges, collapse, bridge, jobs, block, save) to run only those, for instance side by side.
import { mkdirSync } from "node:fs";
import puppeteer from "puppeteer-core";

const url = process.env.E2E_URL ?? "http://localhost:4173/?debug";
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  defaultViewport: { width: 1280, height: 720 },
});
const page = await browser.newPage();
const wanted = process.argv.slice(2);
const part = (name) => wanted.length === 0 || wanted.includes(name);
const problems = [];
const consoleErrors = [];
page.on("console", (m) => {
  if (["error", "warning"].includes(m.type()) && !m.text().includes("GPU stall")) consoleErrors.push(m.text());
});
page.on("pageerror", (e) => consoleErrors.push(`pageerror ${e.message}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
  if (!ok) problems.push(name);
};
const app = (fn, ...args) => page.evaluate(fn, ...args);
const key = async (k, ms = 700) => {
  await page.keyboard.press(k, { delay: 120 });
  await sleep(ms);
};
/** Runs the simulation on by so many seconds, half a second between frames: a software renderer cannot keep up with real time. */
const simulate = (seconds) =>
  app((s) => {
    const a = window.__momentum;
    const t = a.world.simTime + s;
    return new Promise((r) => {
      const f = () => {
        for (let i = 0; i < 30 && a.world.simTime < t; i++) a.world.step(1 / 60);
        if (a.world.simTime < t) requestAnimationFrame(f);
        else r();
      };
      f();
    });
  }, seconds);
const toast = () => app(() => document.querySelector(".toast").textContent);
if (process.env.E2E_SHOTS) mkdirSync(process.env.E2E_SHOTS, { recursive: true });
const shot = async (name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });

/** Puts charges on the outer faces of a building's lowest members, as the tool would, and fires them together. */
const blast = (name, which) =>
  app(
    (name, which) => {
      const a = window.__momentum;
      const center = a.environment.outdoor.course.jobs.find((j) => j.id === name).center;
      const picks = {
        // The two blocks of the chimney's west wall at the foot: it falls over the corner that opens, into its zone.
        ring: (m, p) => p.y - m.size.y / 2 < 0.1 && p.x < center.x - 1.3,
        // The columns under the half of the block away from the house.
        east: (m, p) => p.y - m.size.y / 2 < 0.1 && p.x > center.x,
        // Both lower chords of the bridge in the panel beside the middle.
        chords: (m, p) => m.size.x > 5 && m.size.z < 1 && p.x > center.x && p.x < center.x + 4 && p.y < center.y + 7,
      };
      const targets = a.structures.byName(name).members.filter((m) => a.structures.isStanding(m) && picks[which](m, m.mesh.position));
      for (const m of targets) {
        const p = m.mesh.position;
        const n = center.clone().set(0, 0, 0);
        if (which === "ring") n.x = -1;
        else if (which === "east") n.x = 1;
        else n.z = Math.sign(p.z - center.z);
        const at = p.clone().set(p.x + n.x * (m.size.x / 2 + 0.1), p.y, p.z + n.z * (m.size.z / 2 + 0.1));
        a.explosions.detonate(at, 1);
      }
      return targets.length;
    },
    name,
    which,
  );
/** Height of the highest piece of a building above its foot, m. */
const height = (name) =>
  app((name) => {
    const a = window.__momentum;
    const c = a.environment.outdoor.course.jobs.find((j) => j.id === name).center;
    return Math.max(0, ...[...a.factory.all].filter((o) => a.structures.originOf(o) === name).map((o) => o.mesh.position.y - c.y));
  }, name);
const watch = (name) =>
  app((name) => {
    const a = window.__momentum;
    const j = a.environment.outdoor.course.jobs.find((j) => j.id === name);
    a.player.teleport(j.standPoint, j.standYaw);
  }, name);
const buildings = () => app(() => window.__momentum.structures.all.map((s) => `${s.name} ${s.standing.size}`).sort().join());

await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__momentum, { timeout: 90000 });
await sleep(500);
await app(() => {
  localStorage.clear();
  window.__momentum.updateSettings({ tuned: true, quality: "low" });
});

// --- arrival, through the menu like a player
for (const h of await page.$$(".menu-tab")) if ((await h.evaluate((e) => e.textContent)) === "Environments") await h.click();
await sleep(350);
for (const c of await page.$$(".env-card")) if ((await c.evaluate((e) => e.textContent)).includes("Demolition District")) await c.click();
await page.waitForFunction(() => window.__momentum.environment.id === "demolition-district" && window.__momentum.mode === "play", { timeout: 90000 });
await sleep(1500);
check("the Demolition District opens from the menu with its four buildings", await app(() => ["block", "chimney", "bridge", "house"].every((n) => window.__momentum.structures.byName(n)?.standing.size > 40)), await buildings());
const [limit, count] = await app(() => [window.__momentum.factory.maxObjects, window.__momentum.factory.count]);
check("it has its own object limit, with room for rubble", limit > 350 && limit - count >= 200, `${count} of ${limit}`);
const intact = await app(() => window.__momentum.structures.all.map((s) => `${s.name} ${s.members.length}`).sort().join());
await simulate(2);
check("nothing falls by itself", (await buildings()) === intact, intact);
await shot("district-arrival");

if (part("charges")) {
  await key("KeyO");
  check("O shows the stress view and its legend", await app(() => window.__momentum.spectacle.stress.enabled && document.querySelector(".stress-legend").classList.contains("visible")));
  await shot("district-stress");
  await key("KeyO");
  check("O hides it again", await app(() => !window.__momentum.spectacle.stress.enabled && !document.querySelector(".stress-legend").classList.contains("visible")));

  await app(() => {
    const a = window.__momentum;
    const p = a.structures.byName("house").members[0].mesh.position;
    a.player.teleport(p.clone().set(p.x, 1, p.z - 5), 0);
    a.player.pitch = 0.25;
    a.setTool("gadget");
  });
  await sleep(900);
  await key("KeyG");
  await key("KeyG");
  check("G sets the delay of the next charge", (await toast()).includes("0.5"), await toast());
  const before = await app(() => window.__momentum.gadgets.all.length);
  await page.mouse.down();
  await page.waitForFunction((n) => window.__momentum.gadgets.all.length > n, { timeout: 8000 }, before).catch(() => {});
  await page.mouse.up();
  const placed = await app((n) => {
    const all = window.__momentum.gadgets.all;
    return all.length > n ? { kind: all.at(-1).kind, delay: all.at(-1).delay } : null;
  }, before);
  check("a charge placed by hand keeps that delay", placed?.kind === "charge" && placed.delay === 0.5, JSON.stringify(placed));
}

if (part("collapse")) {
  await watch("chimney");
  const n = await blast("chimney", "ring");
  await simulate(0.4);
  await shot("district-blast");
  await simulate(5);
  await shot("district-falling");
  check("dust rises while it falls", await app(() => window.__momentum.spectacle.dust.activeParticles > 0));
  await simulate(9);
  const h = await height("chimney");
  check(`${n} charges fell the 40 m chimney`, n >= 2 && n <= 4 && h < 8, `${h.toFixed(1)} m left`);
  await shot("district-fallen");
  const now = await app(() => window.__momentum.factory.count);
  check("the rubble stays within the limit", now <= limit, `${now} of ${limit}`);

  const time = () => app(() => window.__momentum.world.simTime);
  const t0 = await time();
  await key("KeyL", 3000);
  const during = await app(() => ({ active: window.__momentum.spectacle.replay.active, progress: window.__momentum.spectacle.replay.progress }));
  await shot("district-replay");
  const t1 = await time();
  await sleep(1500);
  const t2 = await time();
  check("L replays the collapse while the simulation waits", during.active && during.progress > 0 && t1 === t2, JSON.stringify({ ...during, t0, t1, t2 }));
  await key("KeyL", 100);
  check("L ends the replay and the simulation goes on", !(await app(() => window.__momentum.spectacle.replay.active)));
  await simulate(0.3);
}

if (part("bridge")) {
  const y0 = await app(() => {
    const a = window.__momentum;
    const s = a.structures.byName("bridge");
    const road = Math.max(...s.members.filter((m) => m.size.z > 5 && m.size.x > 4 && m.size.y < 0.6).map((m) => m.mesh.position.y + m.size.y / 2));
    const c = a.environment.outdoor.course.jobs.find((j) => j.id === "bridge").center;
    a.vehicles.spawn("truck", c.clone().set(c.x + 3, road + 0.05, c.z), Math.PI / 2);
    return road;
  });
  await simulate(2);
  const truckY = () => app(() => window.__momentum.vehicles.all.at(-1).node.position.y);
  const on = await truckY();
  check("the bridge carries a truck", Math.abs(on - y0) < 0.6 && (await buildings()).includes("bridge 64"), `road at ${y0.toFixed(1)}, truck at ${on.toFixed(1)} m`);
  await watch("bridge");
  const n = await blast("bridge", "chords");
  await simulate(6);
  const off = await truckY();
  check("cutting its lower chords drops it, and the truck with it", n === 2 && on - off > 3, `${n} charges, ${on.toFixed(1)} -> ${off.toFixed(1)} m`);
  await shot("district-bridge");
}

if (part("jobs")) {
  await key("KeyJ");
  const rows = await app(() => [...document.querySelectorAll(".goal-row:not(.hidden) .goal-row-name")].map((e) => e.textContent));
  check("J lists this map's three goals", rows.length === 3, rows.join(", "));
  await shot("district-goals");
  await key("Digit2", 1500);
  const goal = () => app(() => window.__momentum.challenges.status);
  check("a digit starts that goal", (await goal())?.id === "chimney", JSON.stringify(await goal()));
  await blast("chimney", "ring");
  await simulate(22);
  const end = await goal();
  check("felling the chimney into its zone wins it", end?.state === "won", JSON.stringify(end));
  await shot("district-won");
}

if (part("block")) {
  await key("KeyJ");
  await key("Digit1", 1500);
  const n = await blast("block", "east");
  await simulate(26);
  const end = await app(() => window.__momentum.challenges.status);
  // Now and then a stray slab reaches the house, so what is checked is that the goal judges what happened.
  const spared = (await buildings()).includes("house 43");
  check("the block comes down, and its goal is won only if the house next door was spared", end?.id === "block" && (await height("block")) < 12 && end.state === (spared ? "won" : "lost"), `${n} charges, ${JSON.stringify(end)}, ${await buildings()}`);
  await shot("district-block");
}

if (part("save")) {
  const then = await buildings();
  const saved = await app(() => JSON.parse(JSON.stringify(window.__momentum.captureExperiment())));
  await app(() => {
    const a = window.__momentum;
    for (const m of a.structures.byName("house").members.slice(0, 5)) a.factory.remove(m);
  });
  await simulate(1);
  check("losing walls changes the house", (await buildings()) !== then, await buildings());
  await app((d) => window.__momentum.loadExperiment(d), saved);
  await sleep(1500);
  await simulate(1);
  check("a saved district comes back standing", (await buildings()) === then, await buildings());
}

check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 5).join(" | "));
await browser.close();
console.log(problems.length ? `\n${problems.length} FAILED: ${problems.join("; ")}` : "\nAll passed");
process.exit(problems.length ? 1 : 0);
