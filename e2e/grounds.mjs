// End-to-end checks of the Proving Grounds: driving, gadgets, goals, time of day, saving.
// Usage and environment variables are those of smoke.mjs. The parts are independent: name one or
// more (light, drive, winch, build, goals) to run only those, for instance side by side.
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
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) problems.push(name);
};
const app = (fn, ...args) => page.evaluate(fn, ...args);
const key = async (k, ms = 700) => {
  await page.keyboard.press(k, { delay: 120 });
  await sleep(ms);
};
/** Waits for simulated seconds, not real ones: a software renderer runs slowly. */
const simulate = (s) => app((s) => { const a = window.__momentum; const t = a.world.simTime + s; return new Promise((r) => { const f = () => (a.world.simTime >= t ? r() : setTimeout(f, 30)); f(); }); }, s);
/** Stands the player at the buggy's side, whichever way it faces. */
const besideBuggy = async () => {
  await app(() => { const a = window.__momentum; const n = a.vehicles.all.find((v) => v.kind === "buggy").node; const p = n.position; const r = n.right; a.player.teleport(p.clone().set(p.x + r.x * 2.2, p.y + 0.6, p.z + r.z * 2.2), Math.PI); a.player.pitch = 0; });
  await sleep(900);
};
const toast = () => app(() => document.querySelector(".toast").textContent);
if (process.env.E2E_SHOTS) await import("node:fs").then((fs) => fs.mkdirSync(process.env.E2E_SHOTS, { recursive: true }));
const shot = async (name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });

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
for (const c of await page.$$(".env-card")) if ((await c.evaluate((e) => e.textContent)).includes("Proving Grounds")) await c.click();
await page.waitForFunction(() => window.__momentum.environment.id === "proving-grounds" && window.__momentum.mode === "play", { timeout: 60000 });
await sleep(1500);
check("the Proving Grounds open from the menu, with two vehicles and working gadgets", await app(() => { const a = window.__momentum; return a.vehicles.all.length === 2 && a.gadgets.all.length === 6 && a.factory.count > 70; }));
check("the lake, the sky and the sun replace the room's lights", await app(() => { const a = window.__momentum; return a.outside.sky.active && a.scene.meshes.some((m) => m.name.startsWith("lake")); }));
check("the low preset hides the grass", await app(() => !window.__momentum.scene.getMeshByName("grass").isEnabled()));
await shot("grounds-arrival");

// --- time of day
if (part("light")) {
  const t0 = await app(() => window.__momentum.outside.sky.time);
  await key("KeyK");
  const t1 = await app(() => window.__momentum.outside.sky.time);
  check("K moves the sun on", t1 !== t0, `${t0} -> ${t1}`);
  await key("Tab", 800);
  await app(() => { const r = document.querySelector(".time-row input"); r.value = "22"; r.dispatchEvent(new Event("input")); });
  await sleep(600);
  check("the time slider in edit mode sets the hour", await app(() => Math.abs(window.__momentum.outside.sky.time - 22) < 0.01 && document.querySelector(".time-row .stat-value").textContent === "22:00"));
  await shot("grounds-night");
  await app(() => window.__momentum.setTimeOfDay(16));
  await key("Tab", 800);
}

// --- a button and its channel
if (part("build")) {
  await app(() => { const a = window.__momentum; const b = a.gadgets.all.find((g) => g.kind === "button" && g.channel === 1); const p = b.position; const eye = 1.6; a.player.teleport(p.clone().set(p.x, p.y + 1, p.z - 1.4), 0); a.player.pitch = Math.atan2(eye + 0.0, 1.4) * 0.9; });
  await sleep(900);
  const prompt = await app(() => { const e = document.querySelector(".use-prompt"); return { on: e.classList.contains("visible"), text: e.textContent }; });
  check("aiming at a button offers to press it", prompt.on && prompt.text.includes("Press"), JSON.stringify(prompt));
  const speedOf = () => app(() => [...window.__momentum.joints.all].find((j) => j.kind === "motor")?.motorSpeed);
  const s0 = await speedOf();
  await key("KeyE");
  const s1 = await speedOf();
  check("the button switches the motor on its channel", s0 !== s1 && s1 === 0, `${s0} -> ${s1}`);
}

// --- driving
if (part("drive")) {
  await besideBuggy();
  await key("KeyE");
  check("E gets into the buggy", await app(() => window.__momentum.driving.vehicle?.kind === "buggy"), await toast());
  check("the dashboard replaces the hotbar", await app(() => getComputedStyle(document.querySelector(".hotbar")).visibility === "hidden" && document.querySelector(".dash").classList.contains("visible")));
  const start = await app(() => window.__momentum.driving.vehicle.node.position.asArray());
  await page.keyboard.down("KeyW");
  await simulate(2.5);
  await shot("grounds-driving");
  const drove = await app((s) => { const v = window.__momentum.driving.vehicle; const p = v.node.position; return { speed: v.speed, z: p.z - s[2], x: p.x - s[0], up: v.node.up.y }; }, start);
  await page.keyboard.up("KeyW");
  check("W drives it forwards, on its wheels", drove.speed > 4 && drove.z > 4 && drove.up > 0.9, JSON.stringify(drove));
  const cam = await app(() => { const a = window.__momentum; const c = a.camera.position; const p = a.driving.vehicle.node.position; return Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z); });
  check("the chase camera follows", cam > 2 && cam < 14, `${cam.toFixed(1)} m away`);
  await key("KeyC");
  const seat = await app(() => { const a = window.__momentum; const c = a.camera.position; const p = a.driving.vehicle.node.position; return Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z); });
  check("C switches to the cockpit", seat < 2.2, `${seat.toFixed(1)} m`);
  await shot("grounds-cockpit");
  await key("KeyC");
  await page.keyboard.down("Space");
  await simulate(3);
  await page.keyboard.up("Space");
  check("the handbrake stops it", await app(() => Math.abs(window.__momentum.driving.vehicle.speed) < 0.6), await app(() => window.__momentum.driving.vehicle.speed.toFixed(2)));
  const mid = await app(() => { const a = window.__momentum; a.loadExperiment(JSON.parse(JSON.stringify(a.captureExperiment()))); const v = a.vehicles.nearest(a.player.position, 3); return { driving: a.driving.vehicle !== null, near: v?.kind, inside: a.vehicles.nearest(a.player.position, 0) !== null }; });
  await sleep(1200);
  check("a save made while driving loads with the player standing beside the vehicle", !mid.driving && mid.near === "buggy" && !mid.inside, JSON.stringify(mid));
  await key("KeyE");
  check("and E gets back in", await app(() => window.__momentum.driving.vehicle?.kind === "buggy"));
  await key("KeyE");
  const out = await app(() => { const a = window.__momentum; const p = a.player.position; const v = a.vehicles.all.find((v) => v.kind === "buggy").node.position; return { driving: a.driving.vehicle !== null, d: Math.hypot(p.x - v.x, p.z - v.z) }; });
  check("E gets out beside it", !out.driving && out.d > 0.8 && out.d < 5, JSON.stringify(out));
}

// --- winch: aimed with the camera, reeled with the mouse
if (part("winch")) {
  await besideBuggy();
  await key("KeyE");
  await app(() => { const a = window.__momentum; const v = a.driving.vehicle; const f = v.node.forward; const p = v.node.position; a.__hook = a.factory.spawn({ kind: "box", material: "concrete", size: p.clone().set(3, 3, 3), position: p.clone().set(p.x + f.x * 14, p.y + 1.4, p.z + f.z * 14), props: { isStatic: true } }); });
  await sleep(700);
  await key("KeyF");
  const hooked = await app(() => { const w = window.__momentum.driving.winch; return { on: w.attached, length: w.length }; });
  check("F hooks the winch to what the camera looks at", hooked.on && hooked.length > 5 && hooked.length < 16, await toast());
  await page.mouse.down();
  await simulate(2);
  await page.mouse.up();
  const reeled = await app(() => window.__momentum.driving.winch.length);
  check("holding LMB reels it in", reeled < hooked.length - 1, `${hooked.length.toFixed(1)} -> ${reeled.toFixed(1)} m`);
  await shot("grounds-winch");
  await key("KeyF");
  check("F lets go again", await app(() => !window.__momentum.driving.winch.attached));
  await app(() => { const a = window.__momentum; a.factory.remove(a.__hook); });
  await key("KeyE");
}

// --- gadget tool and cannon
if (part("build")) {
  await app(() => { const a = window.__momentum; const p = a.environment.spawnPoint; a.player.teleport(p.clone().set(-4, p.y, -42), 0); a.player.pitch = 0.6; a.setTool("gadget"); });
  await sleep(700);
  const placedBefore = await app(() => window.__momentum.gadgets.all.length);
  await page.mouse.click(640, 360);
  await sleep(600);
  const placed = await app(() => { const g = window.__momentum.gadgets.all; return { n: g.length, kind: g.at(-1).kind }; });
  check("the Gadget tool places a charge where it aims", placed.n === placedBefore + 1 && placed.kind === "charge", JSON.stringify(placed));
  await page.mouse.click(640, 360, { button: "right" });
  await sleep(600);
  check("RMB takes it away again", (await app(() => window.__momentum.gadgets.all.length)) === placedBefore);
  const shotAt = await app(() => { const a = window.__momentum; const c = a.gadgets.all.find((g) => g.kind === "cannon"); const n = a.factory.count; const r = a.gadgets.use(c); return { r, more: a.factory.count - n }; });
  await simulate(1.5);
  const hit = await app(() => window.__momentum.destruction.stats);
  check("the cannon at the tower fires a ball that does damage", shotAt.r === "fired" && shotAt.more === 1 && hit.fractures + hit.bondsBroken > 0, JSON.stringify({ ...shotAt, ...hit }));
}

// --- goals
if (part("goals")) {
  await key("KeyJ");
  check("J lists the goals", await app(() => document.querySelector(".goal-list").classList.contains("visible") && document.querySelectorAll(".goal-row").length === 3));
  await shot("grounds-goals");
  await key("Digit3", 1200);
  const demo = await app(() => { const a = window.__momentum; const s = a.challenges.status; const c = a.environment.outdoor.course.demolition; const p = a.player.position; return { active: s?.id, near: Math.hypot(p.x - c.standPoint.x, p.z - c.standPoint.z), tool: a.tool, card: document.querySelector(".goal-card").classList.contains("visible") }; });
  check("the demolition goal takes the player to the tower with the Blast tool", demo.active === "demolition" && demo.near < 2 && demo.tool === "blast" && demo.card, JSON.stringify(demo));
  await shot("grounds-tower");
  await key("KeyJ");
  await key("Digit4");
  check("goals can be dropped", await app(() => window.__momentum.challenges.status === null));
}

// --- save and load
if (part("goals")) {
  const saved = await app(() => { const a = window.__momentum; const v = a.vehicles.all[0]; a.setTimeOfDay(9); const data = a.captureExperiment(); return { data: JSON.parse(JSON.stringify(data)), at: v.node.position.asArray(), n: a.gadgets.all.length }; });
  check("a save holds vehicles, gadgets and the hour", saved.data.vehicles.length === 2 && saved.data.gadgets.length === saved.n && saved.data.timeOfDay === 9);
  await app(() => window.__momentum.loadEnvironment("test-chamber"));
  await sleep(1500);
  check("back indoors there are no vehicles, sky or lake", await app(() => { const a = window.__momentum; return a.vehicles.all.length === 0 && a.gadgets.all.length === 0 && !a.outside.sky.active && !a.scene.meshes.some((m) => m.name.startsWith("lake")); }));
  await app((d) => window.__momentum.loadExperiment(d), saved.data);
  await sleep(2000);
  const back = await app((at) => { const a = window.__momentum; const p = a.vehicles.all[0].node.position; return { env: a.environment.id, vehicles: a.vehicles.all.length, gadgets: a.gadgets.all.length, d: Math.hypot(p.x - at[0], p.z - at[2]), time: a.outside.sky.time }; }, saved.at);
  check("loading brings all of it back", back.env === "proving-grounds" && back.vehicles === 2 && back.gadgets === saved.n && back.d < 0.6 && Math.abs(back.time - 9) < 0.01, JSON.stringify(back));
}

check("no console errors or warnings", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(problems.length ? `\n${problems.length} check(s) failed` : "\nall checks passed");
process.exit(problems.length ? 1 : 0);
