import "@babylonjs/core/Meshes/thinInstanceMesh";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import type { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { Scene } from "@babylonjs/core/scene";
import type { BlastWave } from "../effects/Explosions";
import type { MaterialId } from "../materials/Materials";
import { meshScaling, primitiveVolume, type ObjectFactory, type PrimitiveKind, type SandboxObject } from "../objects/ObjectFactory";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import type { Vehicle } from "../vehicles/types";
import type { VehicleSystem } from "../vehicles/VehicleSystem";
import type { MaterialLibrary } from "./MaterialLibrary";

/** Seconds of simulated time kept, time between samples, and the most objects moving throughout. */
export const FOOTAGE = 14;
export const SAMPLE = 1 / 30;
const MAX_MOVING = 1100;
const RECORDS = Math.round((FOOTAGE / SAMPLE) * MAX_MOVING);
/** Position and rotation. */
const STRIDE = 7;
/** An object is sampled again once it has moved (m) or turned (quaternion components) by this much. */
const LEAST_MOVE = 5e-4;

/** Playback starts this long before a collapse and shows at least this much of it, s. */
const LEAD = 1.5;
const LEAST_SHOWN = 2.5;
/** What is still shown after the last pieces have come to rest, s. */
const TAIL = 1.2;
/** Slower than this counts as at rest, m/s. */
const AT_REST = 0.7;
/** A release this long after the last one begins another collapse, unless it is a straggler: much smaller, and soon after. */
const SEPARATE = 5;
const MINOR = 0.3;

/** Playback speed, and how far and for how long (simulated s) it drops when the building goes. */
const SPEED = 0.35;
const SLOWEST = 0.13;
const DIP = 0.2;

/** Seconds to wait for shaders before showing the replay regardless. */
const PATIENCE = 1.5;

/** The life of one object in the footage. Sizes and materials do not change within a track. */
interface Track {
  slot: number;
  born: number;
  died: number;
  /** Pose of the last record, or the only one there is while the object has not moved. */
  readonly pose: Float64Array;
  still: boolean;
  /** Null for vehicles. */
  look: { kind: PrimitiveKind; material: MaterialId; size: Vector3 } | null;
  vehicle: Vehicle | null;
}

interface Collapse {
  time: number;
  point: Vector3;
  size: number;
  last: number;
}

interface Pose {
  readonly position: Vector3;
  readonly rotation: Quaternion;
}

const newPose = (): Pose => ({ position: new Vector3(), rotation: new Quaternion() });

/**
 * What moved, as a ring of records shared by all objects: one is written only when an object
 * is somewhere else than its last record says. Things that stand still therefore cost a
 * comparison each, or nothing at all when they are held in place.
 */
class Footage {
  readonly slots: Array<Track | null> = [];
  /** Ring buffers. Made when first needed. */
  poses = new Float32Array(0);
  times = new Float64Array(0);
  owners = new Uint16Array(0);
  /** Records written since the start; the ring holds the last RECORDS of them. */
  written = 0;
  /** Everything after this time is complete. */
  since = Number.POSITIVE_INFINITY;
  /** Times of the last two samples. */
  now = Number.NEGATIVE_INFINITY;
  private before = Number.NEGATIVE_INFINITY;

  private readonly tracks = new Map<object, Track>();
  private readonly free: number[] = [];
  private readonly gone: Track[] = [];

  /** Is a sample due? Starts it if so. */
  begin(time: number): boolean {
    if (time - this.now < SAMPLE - 1e-4) return false;
    if (this.poses.length === 0) {
      this.poses = new Float32Array(RECORDS * STRIDE);
      this.times = new Float64Array(RECORDS);
      this.owners = new Uint16Array(RECORDS);
    }
    this.since = Math.min(this.since, time);
    this.before = this.now;
    this.now = time;
    return true;
  }

  object(o: SandboxObject): void {
    let t = this.tracks.get(o);
    if (t) {
      const look = t.look!;
      if (look.material !== o.materialId || look.kind !== o.kind || !look.size.equals(o.size)) {
        this.close(o, this.now);
        t = undefined;
      }
    }
    t ??= this.open(o, this.now, o.mesh.position, o.mesh.rotationQuaternion!, o, null);
    if (o.anchored && t.still) return;
    this.sample(t, o.mesh.position, o.mesh.rotationQuaternion!);
    if (o.anchored) t.still = true;
  }

  vehicle(v: Vehicle): void {
    const q = v.node.rotationQuaternion!;
    this.sample(this.tracks.get(v) ?? this.open(v, this.now, v.node.position, q, null, v), v.node.position, q);
  }

  open(key: object, time: number, p: Vector3, q: Quaternion, o: SandboxObject | null, vehicle: Vehicle | null): Track {
    const slot = this.free.pop() ?? this.slots.length;
    const look = o && { kind: o.kind, material: o.materialId, size: o.size.clone() };
    const t: Track = { slot, born: time, died: Number.POSITIVE_INFINITY, pose: Float64Array.of(p.x, p.y, p.z, q.x, q.y, q.z, q.w), still: false, look, vehicle };
    this.slots[slot] = t;
    this.tracks.set(key, t);
    return t;
  }

  trackOf(key: object): Track | null {
    return this.tracks.get(key) ?? null;
  }

  close(key: object, time: number): void {
    const t = this.tracks.get(key);
    if (!t) return;
    t.died = time;
    this.tracks.delete(key);
    this.gone.push(t);
  }

  /** Forgets objects that were gone before `time`, unless they were seen between `from` and `to`. */
  prune(time: number, from: number, to: number): void {
    if (this.gone.length === 0 || this.gone[0].died >= time) return;
    let kept = 0;
    for (const t of this.gone) {
      if (t.died >= time || (t.died >= from && t.born <= to)) this.gone[kept++] = t;
      else {
        this.slots[t.slot] = null;
        this.free.push(t.slot);
      }
    }
    this.gone.length = kept;
  }

  /** Records still held, oldest first: calls back with each one's index in the ring. */
  each(visit: (index: number) => void): void {
    for (let k = Math.max(0, this.written - RECORDS); k < this.written; k++) visit(k % RECORDS);
  }

  clear(): void {
    this.slots.length = this.free.length = this.gone.length = 0;
    this.tracks.clear();
    this.written = 0;
    this.since = Number.POSITIVE_INFINITY;
    this.now = this.before = Number.NEGATIVE_INFINITY;
  }

  private sample(t: Track, p: Vector3, q: Quaternion): void {
    const l = t.pose;
    const e = LEAST_MOVE;
    if (Math.abs(p.x - l[0]) < e && Math.abs(p.y - l[1]) < e && Math.abs(p.z - l[2]) < e && Math.abs(q.x - l[3]) < e && Math.abs(q.y - l[4]) < e && Math.abs(q.z - l[5]) < e && Math.abs(q.w - l[6]) < e) {
      t.still = true;
      return;
    }
    // It has been at rest up to the sample before this one, so the movement starts there.
    if (t.still || t.born >= this.before) this.write(t, Math.max(t.born, this.before));
    t.still = false;
    l[0] = p.x;
    l[1] = p.y;
    l[2] = p.z;
    l[3] = q.x;
    l[4] = q.y;
    l[5] = q.z;
    l[6] = q.w;
    this.write(t, this.now);
  }

  private write(t: Track, time: number): void {
    const i = this.written % RECORDS;
    if (this.written >= RECORDS) this.since = Math.max(this.since, this.times[i]);
    this.poses.set(t.pose, i * STRIDE);
    this.times[i] = time;
    this.owners[i] = t.slot;
    this.written++;
  }
}

/** A track being played back: its records, in order, and where in them playback is. */
interface Actor {
  track: Track;
  /** Range of Playback.order that holds the actor's records. */
  first: number;
  end: number;
  cursor: number;
  scale: Vector3;
  volume: number;
  group: Group | null;
  /** Part of what came down, which the camera follows. */
  cast: boolean;
}

/** All objects of one shape and material, drawn in one go. */
interface Group {
  mesh: Mesh;
  matrices: Float32Array;
  count: number;
}

/** A vehicle's node, where it stood before playback moved it, and where playback put it. */
interface Prop {
  node: TransformNode;
  saved: Pose;
  placed: Pose;
}

const same = (node: TransformNode, pose: Pose): boolean => node.position.equals(pose.position) && node.rotationQuaternion!.equals(pose.rotation);

/** The camera of a replay. */
export interface ReplayView {
  position: Vector3;
  target: Vector3;
  /** Vertical field of view, rad. */
  fov: number;
}

/**
 * VISUAL: records what the simulation did and plays a collapse back in slow motion, filmed by
 * a camera of its own. Playback draws copies: the bodies and the objects' meshes stay exactly
 * where they are, hidden, and the simulation has to be paused by the owner while `active`.
 *
 * A collapse stays available after the footage has moved on, until what has moved since has
 * filled the ring.
 */
export class Replay {
  /** During playback: a recorded blast goes off now. */
  onBlast: ((wave: BlastWave) => void) | null = null;
  onCastersChanged: (() => void) | null = null;
  /** Meshes that cast shadows during playback. */
  readonly casters: AbstractMesh[] = [];
  /** Where the camera is and what it looks at. Changes with every update(). */
  readonly view: ReplayView = { position: new Vector3(), target: new Vector3(), fov: 0.8 };
  /** Playback speed at this moment, as a share of real time. 0 when not playing. */
  speed = 0;

  private readonly footage = new Footage();
  private readonly director: Director;
  private collapse: Collapse | null = null;
  private blasts: Array<{ time: number; wave: BlastWave }> = [];

  private playing = false;
  private shown = false;
  private waited = 0;
  private from = 0;
  private until = 0;
  private at = 0;
  private nextBlast = 0;
  private order = new Int32Array(0);
  private actors: Actor[] = [];
  private readonly groups = new Map<string, Group>();
  private readonly props: Prop[] = [];
  private readonly hidden = new Map<AbstractMesh, boolean>();
  private readonly pose = newPose();
  private readonly later = newPose();
  private readonly matrix = new Matrix();
  /** Middle and spread of the pieces that came down, at the present moment. */
  private readonly middle = new Vector3();
  private extent = 1;
  /** Objects the camera looks through: the pieces that came down. */
  private readonly moved = new Set<SandboxObject>();

  private readonly onSpawned = (o: SandboxObject) => {
    if (this.shown) this.hide(o.mesh);
    if (this.recording) this.footage.open(o, this.world.simTime, o.mesh.position, o.mesh.rotationQuaternion!, o, null);
  };
  private readonly onRemoved = (o: SandboxObject) => {
    // The mesh may be used again for another object.
    this.reveal(o.mesh);
    this.footage.close(o, this.world.simTime);
  };
  private readonly onRebuilt = (o: SandboxObject, old: AbstractMesh) => {
    this.reveal(old);
    if (this.shown) this.hide(o.mesh);
  };
  private readonly onVehicleGone = (v: Vehicle) => {
    this.footage.close(v, this.world.simTime);
    const i = this.props.findIndex((p) => p.node === v.node);
    if (i >= 0) this.props.splice(i, 1);
  };

  constructor(
    private readonly scene: Scene,
    private readonly world: PhysicsWorld,
    private readonly factory: ObjectFactory,
    private readonly materials: MaterialLibrary,
    private readonly vehicles: VehicleSystem | null = null,
  ) {
    this.director = new Director(world, (body) => {
      const o = factory.fromBody(body);
      return o !== null && this.moved.has(o);
    });
    factory.onSpawned.push(this.onSpawned);
    factory.onRemoved.push(this.onRemoved);
    factory.onRebuilt.push(this.onRebuilt);
    vehicles?.onRemoved.push(this.onVehicleGone);
  }

  /** Has record() been called since the last clear()? Objects made before that are found by record() itself. */
  private get recording(): boolean {
    return this.footage.now > Number.NEGATIVE_INFINITY;
  }

  // --- recording ---------------------------------------------------------------

  /** Call after every fixed step, while meshes and nodes are where the step has left them. */
  record(): void {
    if (this.playing) return;
    const time = this.world.simTime;
    const f = this.footage;
    if (!f.begin(time)) return;
    for (const o of this.factory.all) f.object(o);
    if (this.vehicles) for (const v of this.vehicles.all) f.vehicle(v);
    const c = this.collapse;
    f.prune(time - FOOTAGE, c ? c.time - LEAD : time, c ? c.time - LEAD + FOOTAGE : time);
  }

  /** An explosion went off (ExplosionSystem.onDetonate). */
  blast(wave: BlastWave): void {
    if (this.playing) return;
    const time = this.world.simTime;
    const from = this.collapse ? this.collapse.time - LEAD : time;
    this.blasts = this.blasts.filter((b) => b.time > time - FOOTAGE || (b.time >= from && b.time <= from + FOOTAGE));
    this.blasts.push({ time, wave });
  }

  /** Part of a structure has lost its support at `point`. `size` is how large that part is, m. */
  mark(point: Vector3, size: number): void {
    if (this.playing) return;
    const time = this.world.simTime;
    const c = this.collapse;
    if (c && this.kept(c) && (time - c.last < SEPARATE || (time - c.time < FOOTAGE && size < c.size * MINOR))) {
      if (time - c.last < SEPARATE) c.last = time;
      if (size > c.size) {
        c.size = size;
        c.point.copyFrom(point);
      }
      return;
    }
    this.collapse = { time, point: point.clone(), size, last: time };
  }

  /** Is there a collapse to show? */
  get available(): boolean {
    return this.collapse !== null && this.kept(this.collapse) && this.footage.now > this.collapse.time;
  }

  private kept(c: Collapse): boolean {
    return this.footage.since <= c.time;
  }

  // --- playback ------------------------------------------------------------------

  get active(): boolean {
    return this.playing;
  }

  /** How much of the replay has been shown, 0..1. */
  get progress(): number {
    return this.playing ? (this.at - this.from) / (this.until - this.from) : 0;
  }

  /** The simulated time being shown. Null when not playing. */
  get time(): number | null {
    return this.playing ? this.at : null;
  }

  /** Begins playback of the latest collapse. False when there is none. */
  start(): boolean {
    const c = this.collapse;
    if (this.playing || !c || !this.available) return false;
    const f = this.footage;
    this.from = Math.max(c.time - LEAD, f.since);
    const end = Math.min(f.now, this.from + FOOTAGE);
    this.gather(end);
    this.until = this.findEnd(c, end);
    this.at = this.from;
    this.playing = true;
    this.nextBlast = this.blasts.findIndex((b) => b.time >= this.from);
    if (this.nextBlast < 0) this.nextBlast = this.blasts.length;
    this.chooseCast(c);
    this.makeGroups();
    if (this.vehicles) for (const v of this.vehicles.all) this.props.push({ node: v.node, saved: newPose(), placed: newPose() });
    for (const p of this.props) this.save(p);
    this.draw(this.from);
    this.direct(c);
    return true;
  }

  /** Call once per frame while active, after everything else has been placed for drawing. Real seconds. */
  update(realDt: number): void {
    if (!this.playing) return;
    if (!this.shown) {
      this.swap();
      this.waited += realDt;
      if (!this.shown) return;
    }
    const since = (this.at - this.collapse!.time) / DIP;
    this.speed = SPEED - (SPEED - SLOWEST) * Math.exp(-since * since);
    this.at += realDt * this.speed;
    if (this.at >= this.until) {
      this.stop();
      return;
    }
    this.draw(this.at);
    for (; this.nextBlast < this.blasts.length && this.blasts[this.nextBlast].time <= this.at; this.nextBlast++) this.onBlast?.(this.blasts[this.nextBlast].wave);
    this.director.update(this.progress, realDt, this.middle, this.extent, this.view);
  }

  /** Ends playback and puts everything back as it was. */
  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    this.shown = false;
    this.waited = 0;
    this.speed = 0;
    for (const [mesh, visible] of this.hidden) mesh.isVisible = visible;
    this.hidden.clear();
    for (const p of this.props) this.putBack(p);
    this.props.length = 0;
    for (const g of this.groups.values()) g.mesh.dispose(false, false);
    this.groups.clear();
    this.actors = [];
    this.order = new Int32Array(0);
    this.moved.clear();
    this.casters.length = 0;
    this.onCastersChanged?.();
  }

  /** Forgets all footage. Call when the environment or the experiment changes. */
  clear(): void {
    this.stop();
    this.footage.clear();
    this.collapse = null;
    this.blasts = [];
  }

  dispose(): void {
    this.clear();
    const drop = <T>(list: T[] | undefined, item: T) => {
      const i = list?.indexOf(item) ?? -1;
      if (i >= 0) list!.splice(i, 1);
    };
    drop(this.factory.onSpawned, this.onSpawned);
    drop(this.factory.onRemoved, this.onRemoved);
    drop(this.factory.onRebuilt, this.onRebuilt);
    drop(this.vehicles?.onRemoved, this.onVehicleGone);
  }

  /** Swaps the live objects for the recorded ones once the latter can be drawn, so that nothing blinks. */
  private swap(): void {
    if (this.waited < PATIENCE) for (const g of this.groups.values()) if (!g.mesh.isReady(true)) return;
    this.shown = true;
    for (const g of this.groups.values()) g.mesh.isVisible = true;
    for (const o of this.factory.all) this.hide(o.mesh);
  }

  private hide(mesh: AbstractMesh): void {
    if (!this.hidden.has(mesh)) this.hidden.set(mesh, mesh.isVisible);
    mesh.isVisible = false;
  }

  private reveal(mesh: AbstractMesh): void {
    const visible = this.hidden.get(mesh);
    if (visible === undefined) return;
    mesh.isVisible = visible;
    this.hidden.delete(mesh);
  }

  /** Sorts the records by object: each actor gets a run of `order`, in time. */
  private gather(end: number): void {
    const f = this.footage;
    const last = end + SAMPLE;
    const actors = new Map<number, Actor>();
    for (const track of f.slots) {
      if (!track || track.died <= this.from || track.born > end) continue;
      const { look } = track;
      const scale = look ? meshScaling(look.kind, look.size) : Vector3.One();
      actors.set(track.slot, { track, first: 0, end: 0, cursor: 0, scale, volume: look ? primitiveVolume(look.kind, look.size) : 0, group: null, cast: false });
    }
    let total = 0;
    f.each((i) => {
      const a = f.times[i] <= last ? actors.get(f.owners[i]) : undefined;
      // A slot is used again, so records from before the object existed are someone else's.
      if (!a || f.times[i] < a.track.born) return;
      a.end++;
      total++;
    });
    this.order = new Int32Array(total);
    let next = 0;
    for (const a of actors.values()) {
      a.first = a.cursor = next;
      next += a.end;
      a.end = a.first;
    }
    f.each((i) => {
      const a = f.times[i] <= last ? actors.get(f.owners[i]) : undefined;
      if (a && f.times[i] >= a.track.born) this.order[a.end++] = i;
    });
    this.actors = [...actors.values()];
  }

  /** The moment most things have come to rest, and a little after. */
  private findEnd(c: Collapse, end: number): number {
    const { times, poses } = this.footage;
    const busy = new Uint16Array(Math.ceil((end - this.from) / SAMPLE) + 2);
    for (const a of this.actors) {
      if (!a.track.look) continue;
      for (let k = a.first + 1; k < a.end; k++) {
        const [i, j] = [this.order[k - 1], this.order[k]];
        const dt = times[j] - times[i];
        const [p, q] = [i * STRIDE, j * STRIDE];
        if (dt > 0 && Math.hypot(poses[q] - poses[p], poses[q + 1] - poses[p + 1], poses[q + 2] - poses[p + 2]) > AT_REST * dt) {
          const bin = Math.floor((times[j] - this.from) / SAMPLE);
          if (bin >= 0 && bin < busy.length) busy[bin]++;
        }
      }
    }
    const most = busy.reduce((m, n) => Math.max(m, n), 0);
    const few = Math.max(1, most * 0.03);
    let last = 0;
    busy.forEach((n, i) => {
      if (n > few) last = i;
    });
    return Math.min(end, Math.max(this.from + last * SAMPLE + TAIL, c.time + LEAST_SHOWN));
  }

  /** Picks out the pieces that came down, for the camera to follow. */
  private chooseCast(c: Collapse): void {
    const { poses } = this.footage;
    const near = Math.max(60, c.size * 3);
    let any = false;
    for (const a of this.actors) {
      if (!a.track.look || a.end - a.first < 2) continue;
      const [p, q] = [this.order[a.first] * STRIDE, this.order[a.end - 1] * STRIDE];
      if (Math.hypot(poses[p] - c.point.x, poses[p + 2] - c.point.z) > near) continue;
      a.cast = Math.hypot(poses[q] - poses[p], poses[q + 1] - poses[p + 1], poses[q + 2] - poses[p + 2]) > 1;
      any ||= a.cast;
    }
    this.moved.clear();
    const cast = new Set<Track | null>(this.actors.filter((a) => a.cast).map((a) => a.track));
    for (const o of this.factory.all) if (cast.has(this.footage.trackOf(o))) this.moved.add(o);
    this.middle.copyFrom(c.point);
    this.extent = any ? 1 : Math.max(4, c.size);
  }

  private direct(c: Collapse): void {
    const { poses, times } = this.footage;
    const start = this.middle.clone();
    // How far rubble gets in each direction, so that the camera stays out of it.
    const reach = new Float32Array(REACH_BINS).fill(2);
    const rest = new Vector3();
    let mass = 0;
    let floor = Number.POSITIVE_INFINITY;
    for (const a of this.actors) {
      if (!a.cast || a.volume < 0.05) continue;
      for (let k = a.first; k < a.end; k++) {
        const p = this.order[k] * STRIDE;
        if (times[this.order[k]] > this.until) break;
        const [dx, dz] = [poses[p] - start.x, poses[p + 2] - start.z];
        const bin = binOf(Math.atan2(dx, dz));
        reach[bin] = Math.max(reach[bin], Math.hypot(dx, dz) + a.scale.length() / 2);
        floor = Math.min(floor, poses[p + 1]);
      }
      const p = this.order[a.end - 1] * STRIDE;
      rest.addInPlaceFromFloats(poses[p] * a.volume, poses[p + 1] * a.volume, poses[p + 2] * a.volume);
      mass += a.volume;
    }
    if (mass > 0) rest.scaleInPlace(1 / mass);
    else rest.copyFrom(start);
    if (!Number.isFinite(floor)) floor = c.point.y - c.size / 2;
    const sun = this.scene.lights.find((l) => l.isEnabled() && l.getClassName() === "DirectionalLight") as DirectionalLight | undefined;
    this.director.plan(start, this.extent, floor, rest.subtractInPlace(start), reach, sun?.direction ?? null);
    this.director.update(0, 0, this.middle, this.extent, this.view);
  }

  private makeGroups(): void {
    const sizes = new Map<string, number>();
    const keyOf = (a: Actor) => `${a.track.look!.kind}:${a.track.look!.material}`;
    for (const a of this.actors) if (a.track.look) sizes.set(keyOf(a), (sizes.get(keyOf(a)) ?? 0) + 1);
    const low = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    const high = low.negate();
    const { poses } = this.footage;
    const include = (x: number, y: number, z: number, r: number) => {
      low.minimizeInPlaceFromFloats(x - r, y - r, z - r);
      high.maximizeInPlaceFromFloats(x + r, y + r, z + r);
    };
    for (const a of this.actors) {
      if (!a.track.look) continue;
      const key = keyOf(a);
      let g = this.groups.get(key);
      if (!g) {
        g = this.makeGroup(key, a.track.look.kind, a.track.look.material, sizes.get(key)!);
        this.groups.set(key, g);
      }
      a.group = g;
      const r = a.scale.length() / 2;
      include(a.track.pose[0], a.track.pose[1], a.track.pose[2], r);
      for (let k = a.first; k < a.end; k++) {
        const p = this.order[k] * STRIDE;
        include(poses[p], poses[p + 1], poses[p + 2], r);
      }
    }
    // The shadow maps are fitted to these bounds, which do not follow the instances by themselves.
    for (const g of this.groups.values()) g.mesh.setBoundingInfo(new BoundingInfo(low, high));
    this.casters.push(...[...this.groups.values()].map((g) => g.mesh));
    this.onCastersChanged?.();
  }

  private makeGroup(key: string, kind: PrimitiveKind, material: MaterialId, size: number): Group {
    const name = `replay-${key}`;
    const mesh =
      kind === "box"
        ? CreateBox(name, { size: 1 }, this.scene)
        : kind === "sphere"
          ? CreateSphere(name, { diameter: 1, segments: 16 }, this.scene)
          : CreateCylinder(name, { diameter: 1, height: 1, tessellation: 24 }, this.scene);
    mesh.material = this.materials.solids[material];
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.isVisible = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSyncBoundingInfo = true;
    const matrices = new Float32Array(size * 16);
    mesh.thinInstanceSetBuffer("matrix", matrices, 16, false);
    return { mesh, matrices, count: 0 };
  }

  /** Places everything as it was at `time`. */
  private draw(time: number): void {
    for (const g of this.groups.values()) g.count = 0;
    let [mass, x, y, z, square] = [0, 0, 0, 0, 0];
    for (const a of this.actors) {
      const { track, group } = a;
      if (track.vehicle) {
        if (!this.shown) continue; // until then they may still be part of a step
        this.poseAt(a, time);
        const prop = this.props.find((p) => p.node === track.vehicle!.node);
        if (prop) this.place(prop);
        continue;
      }
      if (!group || time < track.born || time >= track.died) continue;
      const { position: p, rotation } = this.poseAt(a, time);
      Matrix.ComposeToRef(a.scale, rotation, p, this.matrix);
      this.matrix.copyToArray(group.matrices, group.count++ * 16);
      if (!a.cast) continue;
      mass += a.volume;
      x += p.x * a.volume;
      y += p.y * a.volume;
      z += p.z * a.volume;
      square += (p.x * p.x + p.y * p.y + p.z * p.z) * a.volume;
    }
    if (mass > 0) {
      this.middle.set(x / mass, y / mass, z / mass);
      // For a block of even density this reaches a little past its ends.
      this.extent = 1.9 * Math.sqrt(Math.max(1, square / mass - this.middle.lengthSquared()));
    }
    for (const { mesh, count } of this.groups.values()) {
      // Not zero: then the mesh itself would be drawn, at the origin.
      mesh.setEnabled(count > 0);
      if (count === 0) continue;
      mesh.thinInstanceCount = count;
      mesh.thinInstanceBufferUpdated("matrix");
    }
  }

  /** The recorded pose at `time`, in this.pose. Times must not go back within one playback. */
  private poseAt(a: Actor, time: number): Pose {
    const { times } = this.footage;
    const out = this.pose;
    if (a.first === a.end) {
      const l = a.track.pose;
      out.position.set(l[0], l[1], l[2]);
      out.rotation.set(l[3], l[4], l[5], l[6]);
      return out;
    }
    while (a.cursor + 1 < a.end && times[this.order[a.cursor + 1]] <= time) a.cursor++;
    const i = this.order[a.cursor];
    this.readPose(i, out);
    if (a.cursor + 1 >= a.end || time <= times[i]) return out;
    const j = this.order[a.cursor + 1];
    this.readPose(j, this.later);
    const f = (time - times[i]) / (times[j] - times[i]);
    Vector3.LerpToRef(out.position, this.later.position, f, out.position);
    Quaternion.SlerpToRef(out.rotation, this.later.rotation, f, out.rotation);
    return out;
  }

  private readPose(index: number, out: Pose): void {
    const { poses } = this.footage;
    const p = index * STRIDE;
    out.position.set(poses[p], poses[p + 1], poses[p + 2]);
    out.rotation.set(poses[p + 3], poses[p + 4], poses[p + 5], poses[p + 6]);
  }

  private save(p: Prop): void {
    p.saved.position.copyFrom(p.node.position);
    p.saved.rotation.copyFrom(p.node.rotationQuaternion!);
    p.placed.position.copyFrom(p.node.position);
    p.placed.rotation.copyFrom(p.node.rotationQuaternion!);
  }

  /** Moves a vehicle's node. If it is not where playback left it, its owner has placed it since, and that is what gets put back. */
  private place(p: Prop): void {
    if (!same(p.node, p.placed)) this.save(p);
    p.node.position.copyFrom(this.pose.position);
    p.node.rotationQuaternion!.copyFrom(this.pose.rotation);
    p.placed.position.copyFrom(this.pose.position);
    p.placed.rotation.copyFrom(this.pose.rotation);
  }

  private putBack(p: Prop): void {
    if (!same(p.node, p.placed)) return;
    p.node.position.copyFrom(p.saved.position);
    p.node.rotationQuaternion!.copyFrom(p.saved.rotation);
    p.node.computeWorldMatrix(true);
  }
}

// --- the camera --------------------------------------------------------------------

/** Directions round the building that are told apart. */
const REACH_BINS = 32;
const binOf = (angle: number): number => ((Math.round((angle / (2 * Math.PI)) * REACH_BINS) % REACH_BINS) + REACH_BINS) % REACH_BINS;

/** Clear space kept round the camera, and its least height over the ground, m. */
const CLEARANCE = 0.6;
const EYE_HEIGHT = 1.5;
/** Pieces of rubble a line of sight may pass through before it counts as blocked. */
const MAX_PIECES = 48;

interface Shot {
  /** Share of the replay at which the shot ends. */
  until: number;
  fov: number;
  /** Distance as a multiple of what fits the building in the picture. */
  distance: readonly [number, number];
  /** Height above the ground, as a share of the building's half height, plus metres. */
  height: readonly [number, number];
  /** Angle swept during the shot, rad. */
  sweep: number;
  /** Where the camera looks: 0 at the ground, 1 at the middle of the falling mass. */
  aim: number;
}

const SHOTS: readonly Shot[] = [
  { until: 0.38, fov: 0.75, distance: [1.45, 1.25], height: [0.4, 3], sweep: 0.16, aim: 0.85 },
  { until: 0.7, fov: 0.8, distance: [1.2, 1.1], height: [1.05, 6], sweep: 1.1, aim: 0.9 },
  { until: 1, fov: 1, distance: [0.75, 0.62], height: [0.03, 1.6], sweep: 0.5, aim: 1 },
];

/** Flies three shots: wide, a slow orbit, and low and close. Looks at the world through rays only. */
class Director {
  private shot = -1;
  private readonly center = new Vector3();
  private radius = 1;
  private floor = 0;
  private height = 1;
  private reach: Float32Array = new Float32Array(REACH_BINS);
  /** Direction each shot starts from. */
  private readonly angles: number[] = [];
  private readonly focus = new Vector3();
  private spread = 1;
  /** Distance as a share of the wanted one, less when something stands in the way. */
  private near = 1;

  constructor(
    private readonly world: PhysicsWorld,
    private readonly seeThrough: (body: PhysicsBody) => boolean,
  ) {}

  /** Chooses where to film from: clear of buildings and hills, square to the fall, with the sun behind. */
  plan(center: Vector3, radius: number, floor: number, fall: Vector3, reach: Float32Array, sun: Vector3 | null): void {
    this.shot = -1;
    this.center.copyFrom(center);
    this.radius = Math.max(4, radius);
    this.floor = floor;
    this.height = Math.max(3, center.y - floor);
    // A piece flying one way shows up in the neighbouring directions too.
    this.reach = reach.map((r, i) => Math.max(r, reach[(i + 1) % REACH_BINS], reach[(i + REACH_BINS - 1) % REACH_BINS]));
    this.angles.length = 0;
    const falls = Math.hypot(fall.x, fall.z) > 3 ? Math.atan2(fall.x, fall.z) : null;
    const toSun = sun && Math.hypot(sun.x, sun.z) > 0.1 ? Math.atan2(-sun.x, -sun.z) : null;
    SHOTS.forEach((s, k) => {
      let best = 0;
      let most = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < REACH_BINS; i++) {
        const from = (i / REACH_BINS) * 2 * Math.PI;
        let score = 0;
        for (const part of [0, 0.5, 1]) score += this.openness(s, from + s.sweep * part);
        const middle = from + s.sweep / 2;
        if (falls !== null) score += 0.5 * Math.abs(Math.sin(middle - falls));
        if (toSun !== null) score += 0.35 * Math.cos(middle - toSun);
        // Each shot shows another side than the one before.
        if (k > 0) score -= 0.5 * Math.max(0, Math.cos(middle - this.angles[k - 1]) - 0.6);
        if (score > most) {
          most = score;
          best = from;
        }
      }
      this.angles.push(best);
    });
  }

  update(progress: number, dt: number, middle: Vector3, extent: number, view: ReplayView): void {
    const k = Math.max(0, SHOTS.findIndex((s) => progress < s.until));
    const s = SHOTS[k];
    const cut = k !== this.shot;
    this.shot = k;
    const begin = k === 0 ? 0 : SHOTS[k - 1].until;
    const part = (progress - begin) / (s.until - begin);
    const ease = cut ? 1 : 1 - Math.exp(-1.6 * dt);
    Vector3.LerpToRef(this.focus, middle, ease, this.focus);
    this.spread += (Math.max(4, extent) - this.spread) * ease;

    const aim = this.focus.clone();
    aim.y = this.floor + Math.max(1.5, (this.focus.y - this.floor) * s.aim);
    const wanted = this.position(s, this.angles[k] + s.sweep * part, part, aim, this.spread);
    const free = this.free(aim, wanted);
    // In at once, so that nothing ever comes between; out again gently.
    this.near = cut || free < this.near ? free : this.near + (free - this.near) * ease;
    Vector3.LerpToRef(aim, wanted, this.near, view.position);
    this.lift(view.position);
    view.target.copyFrom(aim);
    view.fov = s.fov;
  }

  private position(s: Shot, angle: number, part: number, aim: Vector3, spread: number): Vector3 {
    const fit = spread / Math.tan(s.fov / 2);
    const wanted = fit * (s.distance[0] + (s.distance[1] - s.distance[0]) * part);
    const x = Math.sin(angle);
    const z = Math.cos(angle);
    // Outside the rubble, which is measured from where the building stood.
    const outside = this.reach[binOf(angle)] + 5 - ((aim.x - this.center.x) * x + (aim.z - this.center.z) * z);
    const d = Math.max(12, wanted, outside);
    const p = new Vector3(aim.x + x * d, this.floor + this.height * s.height[0] + s.height[1], aim.z + z * d);
    // Rising ground lifts the camera with it.
    const ground = this.groundAt(p);
    if (ground !== null) p.y = Math.max(p.y, ground + s.height[1]);
    return p;
  }

  /** How good the view from a direction is, 0..3: a clear line to the top, the middle and the foot of the building. */
  private openness(s: Shot, angle: number): number {
    const from = this.position(s, angle, 0.5, this.center, this.radius);
    if (this.groundAt(from) === null) return 0; // over the edge of the world
    let sum = 0;
    for (const share of [0.1, 1, 1.7]) {
      const free = this.free(new Vector3(this.center.x, this.floor + this.height * share, this.center.z), from);
      // Something right in front of the lens hides as much as something halfway.
      sum += free < 1 ? free * 0.3 : 1;
    }
    return sum;
  }

  private groundAt(p: Vector3): number | null {
    const hit = this.firstSolid(new Vector3(p.x, p.y + 60, p.z), new Vector3(p.x, p.y - 120, p.z));
    return hit?.y ?? null;
  }

  /** Share of the way from `a` to `b` that is free of anything solid. */
  private free(a: Vector3, b: Vector3): number {
    const hit = this.firstSolid(a, b);
    if (!hit) return 1;
    const full = Vector3.Distance(a, b);
    return Math.max(0.05, (Vector3.Distance(a, hit) - CLEARANCE) / full);
  }

  private lift(p: Vector3): void {
    const hit = this.firstSolid(new Vector3(p.x, p.y + 0.5, p.z), new Vector3(p.x, p.y - EYE_HEIGHT, p.z));
    if (hit) p.y = Math.max(p.y, hit.y + EYE_HEIGHT);
  }

  private firstSolid(a: Vector3, b: Vector3): Vector3 | null {
    const step = b.subtract(a).normalize().scaleInPlace(0.05);
    let from = a;
    for (let i = 0; i < MAX_PIECES; i++) {
      const hit = this.world.raycast(from, b);
      if (!hit) return null;
      if (!this.seeThrough(hit.body)) return hit.point;
      from = hit.point.addInPlace(step);
      if (Vector3.Dot(b.subtract(from), step) <= 0) return null;
    }
    return null;
  }
}
