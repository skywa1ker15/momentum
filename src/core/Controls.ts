import { CONFIG } from "./config";
import { TOOLS, type App } from "./App";
import { PRIMITIVE_KINDS } from "../objects/ObjectFactory";

/** Maps this frame's key and mouse input to actions. Called only while the pointer is locked (play mode). */
export function handleControls(app: App, dt: number): void {
  const input = app.input;
  const eye = app.player.eyePosition;
  const dir = app.player.viewDirection;

  if (!app.hud.drive.listOpen) {
    PRIMITIVE_KINDS.forEach((kind, i) => {
      if (input.wasPressed(`Digit${i + 1}`)) app.selectKind(kind);
    });
  }
  if (input.wasPressed("KeyF") && app.spawnSelected()) app.hud.onboarding.complete("spawn");
  if (input.wasPressed("KeyQ")) {
    const step = input.isDown("ShiftLeft") || input.isDown("ShiftRight") ? TOOLS.length - 1 : 1;
    app.setTool(TOOLS[(TOOLS.indexOf(app.tool) + step) % TOOLS.length]);
    app.sound.click(660);
    app.hud.onboarding.complete("tool");
  }
  if (input.wasPressed("KeyM")) app.cycleMaterial(1);
  if (input.wasPressed("KeyN")) app.cycleMaterial(-1);
  if (input.wasPressed("F4")) app.nextEnvironment();
  if (input.wasPressed("KeyB")) app.setDestructionLevel((app.destruction.level + 1) % CONFIG.destruction.levels.length);
  if (app.tool === "blast") {
    if (input.wasPressed("Mouse0")) app.detonateAimed();
    if (input.wheel !== 0) app.explosions.adjustLevel(-input.wheel);
  } else if (app.tool === "field") {
    if (input.wasPressed("Mouse0") && !app.fieldTool.place(eye, dir)) app.hud.toast(app.fieldTool.kind === "water" ? `Water volume limit reached (${CONFIG.water.maxVolumes})` : `Field limit reached (${CONFIG.fields.maxFields})`);
    if (input.wasPressed("Mouse2")) app.fieldTool.removeAimed(eye, dir);
    if (input.wheel !== 0) app.fieldTool.cycleKind(input.wheel);
    if (input.wasPressed("KeyV")) app.fieldTool.cycleStrength();
  } else if (app.tool === "link") {
    if (input.wasPressed("Mouse0")) {
      const r = app.linkTool.click(eye, dir);
      if (r.status === "joined") app.hud.toast(`${r.joint.kind} joint created`);
      else if (r.status === "limit") app.hud.toast("Could not create joint");
      else if (r.status === "none") app.hud.toast("Aim at an object first");
    }
    if (input.wasPressed("Mouse2")) {
      const n = app.linkTool.removeAimed(eye, dir);
      if (n > 0) app.hud.toast(`Removed ${n} joint${n === 1 ? "" : "s"}`);
    }
    if (input.wheel !== 0) app.linkTool.cycleKind(input.wheel);
    if (input.isDown("KeyV")) {
      const out = input.isDown("ShiftLeft") || input.isDown("ShiftRight");
      const length = app.linkTool.reel(eye, dir, CONFIG.rope.reelSpeed * dt * (out ? 1 : -1));
      if (length !== null) app.hud.toast(`Rope ${length.toFixed(1)} m`);
      else if (input.wasPressed("KeyV")) app.hud.toast("Aim at something on a rope");
    }
  } else if (app.tool === "gadget") {
    if (input.wasPressed("Mouse0")) {
      if (app.gadgets.all.length >= CONFIG.gadgets.max) app.hud.toast(`Gadget limit reached (${CONFIG.gadgets.max})`);
      else if (app.gadgetTool.place(eye, dir)) app.sound.click(600);
      else app.hud.toast(app.gadgetTool.kind === "relay" ? "A relay goes on an object with a motor" : "Aim at a surface");
    }
    if (input.wasPressed("Mouse2")) app.gadgetTool.removeAimed(eye, dir);
    if (input.wheel !== 0) app.gadgetTool.cycleKind(input.wheel);
    if (input.wasPressed("KeyV")) app.gadgetTool.cycleChannel();
    if (input.wasPressed("KeyG")) {
      const back = input.isDown("ShiftLeft") || input.isDown("ShiftRight");
      const { target, delay } = app.gadgetTool.adjustDelay(eye, dir, back ? -1 : 1);
      app.hud.toast(target === "aimed" ? `This charge fires after ${delay} s` : `Next charge fires after ${delay} s`);
    }
  } else if (app.tool === "hand") {
    if (input.wasPressed("Mouse0") && app.grab.tryGrab(eye, dir)) app.hud.onboarding.complete("grab");
    if (input.wasReleased("Mouse0")) app.grab.release();
    if (input.wasPressed("Mouse2")) app.grab.throwOrPush(eye, dir);
    if (input.wheel !== 0 && app.grab.held) app.grab.adjustDistance(input.wheel);
  } else {
    if (input.wasPressed("Mouse0")) app.force.begin(eye, dir);
    if (input.wasReleased("Mouse0")) app.force.end();
    if (input.wasPressed("Mouse2")) app.force.strike(eye, dir);
    if (input.wheel !== 0) app.force.adjustLevel(-input.wheel);
    if (input.wasPressed("KeyV")) app.force.toggleMode();
  }
  if (input.wasPressed("KeyE") && !app.use()) {
    app.selectTarget();
    if (app.selection.current) app.hud.onboarding.complete("select");
  }
  if (input.wasPressed("KeyC")) app.duplicateSelected();
  if (input.wasPressed("KeyX") || input.wasPressed("Delete")) app.deleteTarget();
  if (input.wasPressed("KeyR")) app.resetExperiment();
  handleShared(app);
}

/** Keys that mean the same on foot and behind a wheel. */
export function handleShared(app: App): void {
  const input = app.input;
  if (input.wasPressed("KeyJ")) app.toggleGoals();
  if (app.hud.drive.listOpen) {
    // The number after the last goal stands for no goal.
    const goals = [...app.hud.drive.goals, null];
    const chosen = goals.findIndex((_, i) => input.wasPressed(`Digit${i + 1}`));
    if (chosen >= 0) app.startGoal(goals[chosen]);
  }
  if (input.wasPressed("KeyO")) app.spectacle.toggleStress();
  if (input.wasPressed("KeyK") && app.environment.outdoor) {
    const back = input.isDown("ShiftLeft") || input.isDown("ShiftRight");
    app.setTimeOfDay(Math.round(app.outside.sky.time) + (back ? -1 : 1));
    app.hud.toast(`${String(Math.round(app.outside.sky.time) % 24).padStart(2, "0")}:00`);
  }
  if (input.wasPressed("KeyP")) app.togglePause();
  if (input.wasPressed("BracketLeft")) app.stepTimeScale(-1);
  if (input.wasPressed("BracketRight")) app.stepTimeScale(1);
  if (input.wasPressed("KeyZ")) app.undo();
  if (input.wasPressed("KeyU")) app.hud.toggleHidden();
  if (input.wasPressed("F2")) app.cycleQuality();
  if (input.wasPressed("F9")) app.runBenchmark();
}
