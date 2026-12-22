# Proving Grounds: design

**Why.** MOMENTUM is four sealed rooms. This adds a place to play in: a large open map built around driving, with better visuals and more to interact with. Approved in conversation on 2026-12-22.

**Goals.** A 400 x 400 m outdoor environment (hills, lake, road loop, jumps, demolition site); sky, sun and time of day; a buggy and a heavy truck; ropes and a winch; cannon, buttons, charges and motor relays; optional goals (timed lap, longest jump, demolition with limited charges).

**Non-goals.** Multiplayer. Raising the 350-object limit. Changing the four existing rooms.

**Would make it a failure.** Vehicles that flip or jitter in ordinary driving; a map that cannot hold its frame rate on an RTX 2050; anything visual that alters the simulation.

## Approaches considered

| | Trade-off | |
| --- | --- | --- |
| One outdoor environment with its own bounds | Rooms and limits untouched; new light rig needed | **chosen** |
| Raise the global bounds | Empty space round sealed rooms | rejected |
| Streamed open world | Unlimited size; large effort, no use at 350 objects | rejected |

| Vehicle model | Trade-off | |
| --- | --- | --- |
| Rigid chassis on ray-cast suspension with a tyre friction model | Stable at 60 Hz, tunable, cheap | **chosen** |
| Wheels as cylinders on hinge and spring joints | More literal; jitters and snags at speed | rejected |

## Constraints

- No new dependencies. Per-module Babylon imports, with side-effect imports where needed. Must run on WebGL 2 and WebGPU, so no hand-written shaders.
- Collision shapes exact: the terrain collider is the drawn triangles.
- Simulation code (`vehicles/`, `gadgets/`, `challenges/`, `environments/`) must run headless under NullEngine in Node: no `document` or `window` at import or construction (guard with `typeof document !== "undefined"`).
- Forces only through Havok bodies, applied in `world.onBeforeStep`; never integrate motion by hand. Frame-rate independent.
- Every object, mesh, material and body made by a system is released by its `clear()` or `dispose()`.

## Module interfaces

Shared types are in `src/environments/Outdoor.ts`, `src/vehicles/types.ts`, `src/gadgets/types.ts`.

```ts
// src/vehicles/VehicleSystem.ts   (simulation + meshes)
class VehicleSystem {
  constructor(scene: Scene, world: PhysicsWorld, water: WaterVolumes);
  readonly all: readonly Vehicle[];               // at most CONFIG.vehicles.max
  readonly onRemoved: Array<(v: Vehicle) => void>;
  onSkid: ((v: Vehicle, point: Vector3, slip: number) => void) | null;   // per sliding wheel per step
  onLand: ((v: Vehicle, impactSpeed: number) => void) | null;
  driver: Vehicle | null;                         // read-only outside; the one being driven
  spawn(kind: VehicleKind, position: Vector3, yaw: number, id?: number): Vehicle | null;
  remove(v: Vehicle): void;  clear(): void;
  byNodeName(name: string): Vehicle | null;  fromBody(body: PhysicsBody): Vehicle | null;
  nearest(p: Vector3, reach: number): Vehicle | null;     // distance to the chassis box, not its centre
  enter(v: Vehicle): void;
  exit(): Vector3 | null;                         // free standing position beside the vehicle (capsule centre), and clears driver
  setInput(input: DriveInput): void;              // for the driven vehicle; undriven ones hold the handbrake
  recover(v: Vehicle): void;                      // upright, lifted clear, same heading, stopped
  capture(): SavedVehicle[];  restore(saved: readonly SavedVehicle[]): void;   // replaces all
  restoreTransforms(): void;                      // start of frame, as Interpolator.restore
  updateVisuals(alpha: number, dt: number): void; // before render: interpolated chassis, wheels, steering, brake lights
  readonly casters: AbstractMesh[];  onCastersChanged: (() => void) | null;
}
// src/vehicles/Winch.ts: rope from a vehicle's front to anything solid
class Winch {
  constructor(scene: Scene, world: PhysicsWorld, vehicles: VehicleSystem);
  readonly attached: boolean;  readonly length: number;
  attach(v: Vehicle, from: Vector3, dir: Vector3): boolean;   // ray up to CONFIG.vehicles.winch.reach
  release(): void;  reel(metresPerSecond: number): void;      // negative reels in; applied during steps until changed
  updateVisuals(): void;
}
// src/vehicles/VehicleCamera.ts   (no DOM)
class VehicleCamera {
  mode: "chase" | "cockpit";  toggle(): void;  reset(v: Vehicle): void;
  look(dx: number, dy: number): void;             // radians; eases back behind the car after a pause
  update(v: Vehicle, dt: number, world: PhysicsWorld): { position: Vector3; rotation: Quaternion; fovBoost: number };
}
// src/audio/EngineSound.ts: class EngineSound { constructor(sound: SoundEngine); update(v: Vehicle | null): void }

// src/render/Sky.ts   (visual)
class Sky {
  constructor(scene: Scene, lighting: Lighting);
  readonly active: boolean;  readonly time: number;  readonly domeMeshes: AbstractMesh[];
  onLightChanged: (() => void) | null;            // throttled: time to re-bake reflections
  applyEnvironment(env: LabEnvironment): void;    // builds for outdoor, removes itself and restores indoor clear colour/fog otherwise
  setTime(hours: number): void;
  setQuality(q: QualityLevel): void;
  update(dt: number, eye: Vector3): void;
}
// src/render/LakeSurface.ts (visual): constructor(scene, env.outdoor); update(dt); dispose()
// src/render/Lighting.ts: applyEnvironment(env) switches rig; outdoors a CascadedShadowGenerator on the sun.
//   setSun({ direction, color, intensity, sky, ground, ambient }): void

// src/gadgets/GadgetSystem.ts
class GadgetSystem {
  constructor(scene: Scene, world: PhysicsWorld, factory: ObjectFactory, joints: JointManager, explosions: ExplosionSystem);
  readonly all: readonly Gadget[];                // Gadget = GadgetSpec resolved + id + node
  onFire: ((cannon: Gadget, ball: SandboxObject) => void) | null;
  onTrigger: ((channel: number, count: number) => void) | null;
  add(spec: GadgetSpec): Gadget | null;           // null at CONFIG.gadgets.max
  remove(g: Gadget): void;  clear(): void;
  pick(eye: Vector3, dir: Vector3, reach: number): Gadget | null;
  use(g: Gadget): "fired" | "limit" | "cooldown" | "none";   // button -> trigger(channel); cannon -> fire
  trigger(channel: number): number;               // devices activated
  capture(): SavedGadget[];  restore(saved: readonly SavedGadget[], objects: ReadonlyMap<number, SandboxObject>): number;  // number skipped
  updateVisuals(dt: number): void;
}
// src/tools/GadgetTool.ts: kindIndex, channel, kind, cycleKind(n), cycleChannel(), place(eye, dir), removeAimed(eye, dir)
// src/construction/Joints.ts: new JointKind "rope" (slack below its length, rigid at it), setRopeLength(joint, metres)

// src/challenges/ChallengeSystem.ts
type ChallengeId = "lap" | "jump" | "demolition";
interface ChallengeStatus { id: ChallengeId; state: "ready" | "running" | "won" | "lost"; title: string; detail: string; result: string | null; best: string | null }
class ChallengeSystem {
  constructor(world: PhysicsWorld, factory: ObjectFactory, vehicles: VehicleSystem, explosions: ExplosionSystem, store: ScoreStore);
  readonly status: ChallengeStatus | null;        // null when no goal is chosen or the environment has none
  readonly nextGate: GateSpec | null;             // for the marker
  onFinish: ((s: ChallengeStatus, record: boolean) => void) | null;
  setCourse(course: CourseSpec | null): void;     // cancels
  start(id: ChallengeId, populate: PopulateContext): void;
  cancel(): void;
  registerShot(): void;                           // a cannon shot counts as a charge in a demolition run
}
interface ScoreStore { read(key: string): number | null; write(key: string, value: number): void }   // localStorage in the app, a Map in tests
```

## Rules of the goals

- **Lap:** starts when a driven vehicle crosses gate 0 in the travel direction, passes every gate in order, ends at gate 0. Time is simulated time, so slow motion does not help. Leaving the vehicle ends the run.
- **Longest jump:** horizontal distance between take-off and landing of the driven vehicle, all wheels off the ground for at least 0.5 s, and it must land on its wheels (still upright 0.5 s later). Repeats; the best is kept.
- **Demolition:** the structure is rebuilt, then blasts and cannon shots count as charges. Won when no part of it is higher than `targetHeight` for 1 s. Lost when the charges are spent and 8 s pass without that. A vehicle inside the site voids the run. Best = fewest charges, then nothing else.

## Left to the builder

Tuning values, map layout, colours. All in `CONFIG` or static constants, never inline.
