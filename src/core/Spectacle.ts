import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { MATERIALS } from "../materials/Materials";
import type { SandboxObject } from "../objects/ObjectFactory";
import { CollapseEffects } from "../render/CollapseEffects";
import type { Lighting } from "../render/Lighting";
import type { MaterialLibrary } from "../render/MaterialLibrary";
import { Replay } from "../render/Replay";
import { StressOverlay } from "../render/StressOverlay";
import type { Failure, Structure } from "../structures/StructureSystem";
import type { App } from "./App";

/** Seconds of simulated time after the last release during which the replay is offered, and the wait before. */
const OFFER = { after: 5, until: 30 };
/** A part smaller than this share of its building is a loose slab, not a collapse to replay. */
const WORTH_SHOWING = 0.12;
/** Playback speed of flashes and dust set off again during a replay. */
const REPLAY_PACE = 0.35;
/** Camera shake while a building comes down right in front of the viewer, m. */
const TREMOR = 0.07;

/** VISUAL: all that is seen and heard of a building coming down, the stress view and the replay. Changes nothing in the simulation. */
export class Spectacle {
  readonly dust: CollapseEffects;
  readonly stress: StressOverlay;
  readonly replay: Replay;
  private stressWanted = false;
  private lastRelease = Number.NEGATIVE_INFINITY;
  private readonly casters: AbstractMesh[] = [];

  constructor(
    private readonly app: App,
    lighting: Lighting,
    materials: MaterialLibrary,
  ) {
    const { scene, world, structures, factory, vehicles } = app;
    this.dust = new CollapseEffects(scene, structures, world);
    this.stress = new StressOverlay(scene, structures);
    this.replay = new Replay(scene, world, factory, materials, vehicles);
    world.onAfterStep.add(() => {
      if (this.present) this.replay.record();
    });
    this.replay.onBlast = (wave) => app.effects.explosion(wave);
    this.replay.onCastersChanged = () => {
      for (const m of this.casters) lighting.removeCaster(m);
      this.casters.length = 0;
      this.casters.push(...this.replay.casters);
      for (const m of this.casters) lighting.addCaster(m);
    };
  }

  /** Does this environment have buildings to bring down? */
  private get present(): boolean {
    return this.app.environment.structures;
  }

  failure(f: Failure): void {
    this.dust.failure(f);
    this.app.sound.crack(MATERIALS[f.member.materialId].hardness, Vector3.Distance(f.point, this.app.listener));
  }

  released(structure: Structure, members: readonly SandboxObject[]): void {
    this.dust.released(members);
    if (members.length < structure.members.length * WORTH_SHOWING) return;
    this.lastRelease = this.app.world.simTime;
    const low = new Vector3(Infinity, Infinity, Infinity);
    const high = low.scale(-1);
    for (const { mesh, size } of members) {
      const reach = size.length() / 2;
      low.minimizeInPlaceFromFloats(mesh.position.x - reach, mesh.position.y - reach, mesh.position.z - reach);
      high.maximizeInPlaceFromFloats(mesh.position.x + reach, mesh.position.y + reach, mesh.position.z + reach);
    }
    this.replay.mark(Vector3.Center(low, high), Vector3.Distance(low, high));
  }

  toggleStress(): void {
    if (!this.present) {
      this.app.hud.toast("The stress view shows the buildings of the Demolition District (F4)");
      return;
    }
    this.stressWanted = !this.stressWanted;
    this.app.hud.setStressLegend(this.stressWanted);
  }

  toggleReplay(): void {
    if (this.replay.active) this.replay.stop();
    else if (!this.replay.start()) this.app.hud.toast(this.present ? "Nothing has collapsed yet" : "There are no buildings to bring down here");
  }

  clear(): void {
    this.replay.clear();
    this.dust.clear();
    this.lastRelease = Number.NEGATIVE_INFINITY;
    this.stressWanted &&= this.present;
    this.app.hud?.setStressLegend(this.stressWanted);
  }

  /** Rate at which effects run: that of the simulation, or of the replay. */
  pace(simulated: number): number {
    return this.replay.active ? REPLAY_PACE : simulated;
  }

  /** Call once per frame, after everything has been placed for drawing. Returns how strongly the ground shakes, m. */
  update(dt: number, simulated: number): number {
    const { app, replay } = this;
    replay.update(dt);
    if (replay.active) {
      const { position, target, fov } = replay.view;
      app.camera.position.copyFrom(position);
      app.camera.rotationQuaternion = null;
      app.camera.setTarget(target);
      app.camera.fov = fov;
    }
    this.stress.enabled = this.stressWanted && !replay.active;
    this.stress.update();
    if (this.present) this.dust.update(dt * simulated, replay.time);
    const heard = this.present && (simulated > 0 || replay.active) ? this.dust.rumbleAt(app.listener) : 0;
    app.sound.rumble(heard);
    app.hud.setReplay(replay.active ? replay.progress : null);
    const since = app.world.simTime - this.lastRelease;
    app.hud.setReplayHint(!replay.active && since > OFFER.after && since < OFFER.until && replay.available);
    return replay.active ? 0 : heard * TREMOR;
  }
}
