import "@babylonjs/core/Particles/particleSystemComponent";
import type { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import type { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Particle } from "@babylonjs/core/Particles/particle";
import { ParticleSystem } from "@babylonjs/core/Particles/particleSystem";
import type { Scene } from "@babylonjs/core/scene";
import { MATERIALS, type MaterialId } from "../materials/Materials";
import { primitiveVolume, type SandboxObject } from "../objects/ObjectFactory";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import type { Failure, Structure, StructureSystem } from "../structures/StructureSystem";

const hasDom = typeof document !== "undefined";

/** Most puffs alive at full budget, and how many a second a violent collapse may add. */
const MAX_PUFFS = 320;
const EMIT_RATE = 70;
/** Most sprite area drawn at full budget, in screens. The rest is thinned out, and what stays is made denser. */
const MAX_COVERAGE = 4;
/** Opacity of the dust in a replay, which is watched to see the structure come apart. */
const REPLAY_OPACITY = 0.5;

/** Dust-making energy waiting to be drawn: places, the distance over which they merge (m), and how fast unused energy is forgotten (1/s). */
const MAX_DEPOSITS = 56;
const MERGE = 3.5;
const FORGET = 1.4;
/** Less energy than this at one place makes no visible dust, MJ. */
const LEAST = 0.006;

/** Energy that goes into dust when a member is crushed, or a brittle joint tears, MJ per m^3 of member. */
const CRUSH_ENERGY = 0.35;
const SNAP_ENERGY = 0.025;
/** Falling pieces shed dust above this speed, m/s, at this share of the power they gain. */
const SHED_SPEED = 5;
const SHED_SHARE = 0.02;

/** Air drag on dust, 1/s, and the breeze that carries it off, m/s. */
const DRAG = 0.62;
const WIND = new Vector3(0.55, 0, 0.3);

/** Energy per second that makes the rumble about two thirds of full, MW. */
const LOUD = 40;
/** How far the rumble carries before it has halved, m. */
const RUMBLE_REACH = 55;

/** Events kept so that a replay can raise the same dust again. */
const LOG_SIZE = 12000;
/** Events of one material this close together, in seconds and metres, are logged as one. */
const LOG_SPAN = 0.1;
const LOG_CELL = 3;
const CELLS = 2;
const CELL_PIXELS = 128;

/** How much dust each material makes, 0..1. */
const DUSTINESS: Partial<Record<MaterialId, number>> = { concrete: 1, brick: 1.15, wood: 0.12, glass: 0.12, ice: 0.15, steel: 0.03 };

/** Powder is paler than the solid it came from. Linear, like the materials' own colours. */
const POWDER = Object.fromEntries(
  Object.values(MATERIALS).map((m) => {
    const [r, g, b] = m.look.color;
    return [m.id, new Color3(r * 0.8 + 0.12, g * 0.8 + 0.12, b * 0.8 + 0.12)];
  }),
) as Record<MaterialId, Color3>;

interface Deposit {
  time: number;
  x: number;
  y: number;
  z: number;
  /** Speed of what shed it; zero for a blow. */
  vx: number;
  vy: number;
  vz: number;
  energy: number;
  /** Height of the ground below, m. */
  base: number;
  material: MaterialId;
}

/** One soft sprite of dust. */
interface Puff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  from: number;
  to: number;
  size: number;
  density: number;
  color: Color3;
  angle: number;
  spin: number;
  cell: number;
  /** Order in which puffs are given up when there is too much to draw, 0..1. */
  rank: number;
  /** Ground height where it starts and where it will come to rest. */
  ground: number;
  groundFar: number;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const spread = (range: number): number => (Math.random() - 0.5) * 2 * range;

/**
 * VISUAL: the dust of a building coming down. Blows, crushed members and falling pieces leave
 * energy at places; the strongest places turn into large soft sprites that roll outward along
 * the ground, rise a little, drift and thin out. Reads the simulation, never feeds it.
 *
 * The sprites are few and moved here, one by one; a single ParticleSystem only draws them.
 */
export class CollapseEffects {
  /** 0..1, from the graphics preset and the frame rate. */
  budget = 1;

  private readonly system: ParticleSystem;
  private readonly texture: DynamicTexture | null = null;
  private readonly puffs: Puff[] = [];
  private readonly spare: Puff[] = [];
  private deposits: Deposit[] = [];
  private readonly log: Deposit[] = [];
  private logNext = 0;
  /** Entries of the last LOG_SPAN by place. */
  private readonly recent = new Map<string, Deposit>();
  private recentSince = Number.NEGATIVE_INFINITY;
  /** Pieces of the structures on their way down, and where they were last seen. */
  private readonly falling = new Map<SandboxObject, { x: number; y: number; z: number; time: number }>();
  /** Where each object last took a blow. Pieces wedged in a pile report blows without moving. */
  private struck = new WeakMap<SandboxObject, { x: number; y: number; z: number; time: number }>();
  /** Middle of what is coming down, weighted by energy. */
  private readonly heart = new Vector3();
  private heartWeight = 0;
  /** The structure that dust was last raised from, and the height of its foot. */
  private site: Structure | null = null;
  private base = 0;
  private arrived = 0;
  private power = 0;
  private allowance = 0;
  /** Share of the puffs drawn, lowered while they would cover too much of the screen. */
  private share = 1;
  private drawing = false;
  private replayTime: number | null = null;
  private replayCursor = 0;
  private readonly light = new Color3(1, 1, 1);
  private readonly from = new Vector3();
  private readonly to = new Vector3();

  constructor(
    private readonly scene: Scene,
    private readonly structures: StructureSystem,
    private readonly world: PhysicsWorld,
  ) {
    const ps = new ParticleSystem("fx-collapse", MAX_PUFFS, scene, null, true);
    ps.spriteCellWidth = ps.spriteCellHeight = CELL_PIXELS;
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.applyFog = true;
    ps.emitter = Vector3.Zero();
    ps.emitRate = 0;
    ps.manualEmitCount = 0;
    // Sprites the system adds by itself stay invisible until draw() has filled them in.
    ps.minSize = ps.maxSize = 0;
    ps.updateFunction = (particles) => this.draw(particles);
    if (hasDom) {
      this.texture = this.cloudTexture(scene);
      ps.particleTexture = this.texture;
    }
    this.system = ps;
  }

  /** Dust sprites alive. */
  get activeParticles(): number {
    return this.puffs.length;
  }

  /** How much is coming down right now, 0..1, smoothed. */
  get rumble(): number {
    return 1 - Math.exp(-((this.power / LOUD) ** 0.6));
  }

  /** The rumble as it reaches a listener. */
  rumbleAt(listener: Vector3): number {
    const d = Vector3.Distance(listener, this.heart) / RUMBLE_REACH;
    return this.rumble / (1 + d * d);
  }

  /** Something in a structure gave way (StructureSystem.onFailure). */
  failure(f: Failure): void {
    const m = f.member;
    this.findFoot(m);
    const per = f.kind === "crush" ? CRUSH_ENERGY : SNAP_ENERGY;
    this.add(f.point.x, f.point.y, f.point.z, 0, 0, 0, per * primitiveVolume(m.kind, m.size), m.materialId);
  }

  /** Members have lost their support (StructureSystem.onRelease). They shed dust as they fall. */
  released(members: readonly SandboxObject[]): void {
    const time = this.world.simTime;
    if (members.length > 0) this.findFoot(members[0]);
    for (const m of members) {
      const p = m.mesh.position;
      this.falling.set(m, { x: p.x, y: p.y, z: p.z, time });
    }
  }

  /** An object took a blow (DestructionSystem.onImpact). */
  impact(obj: SandboxObject, deltaV: number, point: Vector3 | null): void {
    const time = this.world.simTime;
    const p = obj.mesh.position;
    const last = this.struck.get(obj);
    let speed = deltaV;
    if (last) {
      // It cannot have been stopped from a greater speed than it has moved at since the last blow.
      const dt = time - last.time;
      if (dt > 0) speed = Math.min(deltaV, 1 + (1.6 * Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z)) / dt);
      last.x = p.x;
      last.y = p.y;
      last.z = p.z;
      last.time = time;
    } else this.struck.set(obj, { x: p.x, y: p.y, z: p.z, time });
    if (speed < 2) return;
    const at = point ?? p;
    this.add(at.x, at.y, at.z, 0, 0, 0, (obj.props.mass * speed * speed) / 2e6, obj.materialId);
  }

  /**
   * Call once per frame. `dt` is the simulated time that passed: real time by the time scale, 0
   * while paused. During a replay give its time as well: the dust of that moment is raised again.
   */
  update(dt: number, replayTime: number | null = null): void {
    const step = replayTime === null ? this.live(dt) : this.replay(replayTime);
    if (step > 0) {
      const arriving = this.arrived / step;
      this.arrived = 0;
      this.power += (arriving - this.power) * Math.min(1, step / (arriving > this.power ? 0.12 : 0.7));
      if (this.power < 0.002) this.power = 0;
      this.heartWeight *= Math.exp(-step / 2);
      this.emit(step);
      this.move(step);
    }
    this.present();
  }

  clear(): void {
    this.spare.push(...this.puffs);
    this.puffs.length = 0;
    this.deposits.length = 0;
    this.log.length = 0;
    this.logNext = 0;
    this.recent.clear();
    this.recentSince = Number.NEGATIVE_INFINITY;
    this.falling.clear();
    this.struck = new WeakMap();
    this.site = null;
    this.replayTime = null;
    this.power = this.arrived = this.allowance = this.heartWeight = 0;
    this.present();
  }

  dispose(): void {
    this.clear();
    this.system.dispose(false);
    this.texture?.dispose();
  }

  // --- where dust comes from ---------------------------------------------------

  private findFoot(member: SandboxObject): void {
    const s = this.structures.of(member);
    if (!s || s === this.site) return;
    this.site = s;
    this.base = s.members.reduce((low, m) => (this.structures.originOf(m) === null ? low : Math.min(low, m.mesh.position.y - m.size.y / 2)), Number.POSITIVE_INFINITY);
  }

  private live(dt: number): number {
    this.replayTime = null;
    if (dt > 0) this.shed();
    return dt;
  }

  /** Raises the logged dust up to `time`. Returns the time since the last call. */
  private replay(time: number): number {
    if (this.replayTime === null || time < this.replayTime) {
      this.spare.push(...this.puffs);
      this.puffs.length = 0;
      this.deposits.length = 0;
      this.power = this.arrived = this.heartWeight = 0;
      this.replayCursor = 0;
      this.replayTime = time;
    }
    const n = this.log.length;
    for (; this.replayCursor < n; this.replayCursor++) {
      const d = this.log[(this.logNext + this.replayCursor) % n];
      if (d.time > time) break;
      if (d.time > this.replayTime) this.deposit({ ...d });
    }
    const step = Math.min(0.1, time - this.replayTime);
    this.replayTime = time;
    return step;
  }

  /** Falling members trail dust in proportion to the power gravity puts into them. */
  private shed(): void {
    const time = this.world.simTime;
    const g = this.world.gravity.length();
    for (const [m, seen] of this.falling) {
      if (this.structures.originOf(m) === null) {
        this.falling.delete(m); // broken up or removed
        continue;
      }
      const dt = time - seen.time;
      if (dt < 0.12) continue;
      const p = m.mesh.position;
      const [vx, vy, vz] = [(p.x - seen.x) / dt, (p.y - seen.y) / dt, (p.z - seen.z) / dt];
      seen.x = p.x;
      seen.y = p.y;
      seen.z = p.z;
      seen.time = time;
      const speed = Math.hypot(vx, vy, vz);
      if (speed > SHED_SPEED && speed < 80) this.add(p.x, p.y, p.z, vx, vy, vz, (SHED_SHARE * m.props.mass * g * speed * dt) / 1e6, m.materialId);
    }
  }

  private add(x: number, y: number, z: number, vx: number, vy: number, vz: number, energy: number, material: MaterialId): void {
    if (energy < LEAST / 10 || !Number.isFinite(x + y + z)) return;
    const d: Deposit = { time: this.world.simTime, x, y, z, vx, vy, vz, energy, base: this.base, material };
    this.record(d);
    this.deposit(d);
  }

  private record(d: Deposit): void {
    if (Math.abs(d.time - this.recentSince) >= LOG_SPAN) {
      this.recent.clear();
      this.recentSince = d.time;
    }
    const falling = d.vx !== 0 || d.vy !== 0 || d.vz !== 0 ? 1 : 0;
    const place = `${d.material}${falling},${Math.floor(d.x / LOG_CELL)},${Math.floor(d.y / LOG_CELL)},${Math.floor(d.z / LOG_CELL)}`;
    const near = this.recent.get(place);
    if (near) {
      near.energy += d.energy;
      const t = d.energy / near.energy;
      near.vx += (d.vx - near.vx) * t;
      near.vy += (d.vy - near.vy) * t;
      near.vz += (d.vz - near.vz) * t;
      return;
    }
    const entry = { ...d };
    this.recent.set(place, entry);
    if (this.log.length < LOG_SIZE) this.log.push(entry);
    else {
      this.log[this.logNext] = entry;
      this.logNext = (this.logNext + 1) % LOG_SIZE;
    }
  }

  private deposit(d: Deposit): void {
    this.arrived += d.energy;
    const total = this.heartWeight + d.energy;
    const t = total > 0 ? d.energy / total : 1;
    this.heart.x += (d.x - this.heart.x) * t;
    this.heart.y += (d.y - this.heart.y) * t;
    this.heart.z += (d.z - this.heart.z) * t;
    this.heartWeight = total;

    d.energy *= DUSTINESS[d.material] ?? 0;
    if (d.energy <= 0) return;
    let weakest = -1;
    for (let i = 0; i < this.deposits.length; i++) {
      const o = this.deposits[i];
      if (o.material === d.material && Math.abs(o.x - d.x) < MERGE && Math.abs(o.y - d.y) < MERGE && Math.abs(o.z - d.z) < MERGE) {
        const k = d.energy / (o.energy + d.energy);
        o.x += (d.x - o.x) * k;
        o.y += (d.y - o.y) * k;
        o.z += (d.z - o.z) * k;
        o.vx += (d.vx - o.vx) * k;
        o.vy += (d.vy - o.vy) * k;
        o.vz += (d.vz - o.vz) * k;
        o.energy += d.energy;
        return;
      }
      if (weakest < 0 || o.energy < this.deposits[weakest].energy) weakest = i;
    }
    if (this.deposits.length < MAX_DEPOSITS) this.deposits.push(d);
    else if (this.deposits[weakest].energy < d.energy) this.deposits[weakest] = d;
  }

  // --- the dust itself -----------------------------------------------------------

  private emit(dt: number): void {
    const cap = Math.round(MAX_PUFFS * clamp01(this.budget));
    const room = cap - this.puffs.length;
    this.allowance = Math.min(4, this.allowance + dt * EMIT_RATE * clamp01(this.budget) * smoothstep(0, 0.5, room / Math.max(1, cap)));
    while (this.allowance >= 1 && this.puffs.length < cap) {
      let best = -1;
      for (let i = 0; i < this.deposits.length; i++) if (best < 0 || this.deposits[i].energy > this.deposits[best].energy) best = i;
      if (best < 0 || this.deposits[best].energy < LEAST) break;
      const d = this.deposits[best];
      this.spawn(d);
      // A place that gets a great deal keeps some for the next puff.
      d.energy = d.energy > 0.5 ? d.energy * 0.4 : 0;
      this.allowance--;
    }
    const keep = Math.exp(-FORGET * dt);
    for (const d of this.deposits) d.energy *= keep;
    this.deposits = this.deposits.filter((d) => d.energy > LEAST / 20);
  }

  private spawn(d: Deposit): void {
    const strength = Math.min(1, Math.cbrt(d.energy / 1.2));
    // Blows bring no speed of their own, so this tells which of the two gave most of the dust.
    const trail = Math.hypot(d.vx, d.vy, d.vz) > SHED_SPEED / 2;
    const p = this.spare.pop() ?? ({} as Puff);
    p.x = d.x + spread(1.2);
    p.y = d.y + spread(0.8);
    p.z = d.z + spread(1.2);
    p.age = 0;
    p.size = 0;
    p.color = POWDER[d.material];
    p.angle = spread(0.35);
    p.spin = spread(0.05);
    p.cell = Math.floor(Math.random() * CELLS * CELLS);
    p.rank = Math.random();
    // Air squeezed out from under what falls carries the dust away from the middle.
    const [ox, oz] = [p.x - this.heart.x, p.z - this.heart.z];
    const away = Math.hypot(ox, oz) < 1.5 ? Math.random() * Math.PI * 2 : Math.atan2(oz, ox) + spread(0.55);
    if (trail) {
      const push = -d.vy * 0.45 * Math.random();
      p.vx = d.vx * 0.35 + Math.cos(away) * push;
      p.vy = d.vy * 0.45;
      p.vz = d.vz * 0.35 + Math.sin(away) * push;
      p.life = 7 + 6 * Math.random();
      p.from = 1.6 + 1.6 * strength;
      p.to = 5 + 5 * strength;
      p.density = 0.3 + 0.4 * strength;
    } else {
      // High up there is no ground to press it outward.
      const low = 1 - 0.65 * smoothstep(3, 14, d.y - d.base);
      const push = low * (3 + 14 * this.rumble) * (0.25 + 0.75 * Math.random()) * (0.4 + 0.6 * strength);
      p.vx = Math.cos(away) * push;
      p.vz = Math.sin(away) * push;
      const ahead = strength * (2 + 8 * Math.random());
      p.x += Math.cos(away) * ahead;
      p.z += Math.sin(away) * ahead;
      // Most of it hugs the ground, some boils up over the pile.
      const tall = Math.random() < 0.2;
      p.vy = (tall ? 2 + 6 * this.rumble : 0.3 + 1.2 * Math.random()) * (0.4 + 0.6 * strength);
      p.life = 10 + 11 * Math.random() * (0.5 + 0.5 * strength);
      p.from = 2.4 + 4 * strength;
      p.to = 5 + 10 * strength * (0.75 + 0.5 * Math.random());
      p.density = 0.2 + 0.34 * strength;
    }
    p.ground = this.groundBelow(p.x, Math.max(p.y, d.base) + 1.5, p.z, d.base);
    p.groundFar = this.groundBelow(p.x + p.vx / DRAG, d.base + 7, p.z + p.vz / DRAG, p.ground);
    this.puffs.push(p);
  }

  private groundBelow(x: number, y: number, z: number, otherwise: number): number {
    const hit = this.world.raycast(this.from.set(x, y, z), this.to.set(x, y - 60, z));
    // A piece still in the air is not the ground.
    return hit && hit.point.y < otherwise + 6 ? hit.point.y : otherwise;
  }

  private move(dt: number): void {
    const slow = Math.exp(-DRAG * dt);
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.spare.push(p);
        this.puffs[i] = this.puffs[this.puffs.length - 1];
        this.puffs.pop();
        continue;
      }
      p.vx = WIND.x + (p.vx - WIND.x) * slow;
      p.vz = WIND.z + (p.vz - WIND.z) * slow;
      p.vy = 0.12 + (p.vy - 0.12) * slow;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.angle += p.spin * dt;
      p.size = p.from + (p.to - p.from) * (1 - Math.exp(-p.age / 2.2));
      const ground = p.groundFar + (p.ground - p.groundFar) * Math.exp(-DRAG * p.age);
      // Kept high enough that the ground cuts only through the faint edge of the sprite.
      const least = ground + p.size * 0.3;
      if (p.y < least) {
        p.y = least;
        if (p.vy < -1) {
          // Dust brought down by falling pieces turns along the ground when it arrives.
          const away = Math.atan2(p.z - this.heart.z, p.x - this.heart.x);
          p.vx -= Math.cos(away) * p.vy * 1.1;
          p.vz -= Math.sin(away) * p.vy * 1.1;
        }
        p.vy = Math.max(p.vy, 0.12);
      }
    }
  }

  // --- drawing ---------------------------------------------------------------------

  private present(): void {
    const ps = this.system;
    if (this.puffs.length === 0) {
      if (this.drawing) {
        ps.stop();
        ps.reset();
        this.drawing = false;
      }
      return;
    }
    this.measureLight();
    if (!this.drawing) ps.start();
    this.drawing = true;
    ps.manualEmitCount = Math.max(0, this.puffs.length - ps.particles.length);
  }

  /** Light on the dust: it scatters what falls on it from every side. */
  private measureLight(): void {
    const out = this.light.set(0.015, 0.016, 0.02);
    for (const l of this.scene.lights) {
      if (!l.isEnabled()) continue;
      const kind = l.getClassName();
      if (kind === "DirectionalLight") {
        const { diffuse, intensity } = l as DirectionalLight;
        out.r += diffuse.r * intensity * 0.4;
        out.g += diffuse.g * intensity * 0.4;
        out.b += diffuse.b * intensity * 0.4;
      } else if (kind === "HemisphericLight") {
        const { diffuse, groundColor, intensity } = l as HemisphericLight;
        out.r += (diffuse.r * 0.7 + groundColor.r * 0.3) * intensity * 0.62;
        out.g += (diffuse.g * 0.7 + groundColor.g * 0.3) * intensity * 0.62;
        out.b += (diffuse.b * 0.7 + groundColor.b * 0.3) * intensity * 0.62;
      }
    }
  }

  /** Copies the puffs into the particle system, far ones first. */
  private draw(particles: Particle[]): void {
    const camera = this.scene.activeCamera;
    const eye = camera?.globalPosition ?? Vector3.ZeroReadOnly;
    const perScreen = 1 / (2 * Math.tan((camera?.fov ?? 0.8) / 2));
    const away = (p: Puff) => (p.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (p.z - eye.z) ** 2;
    this.puffs.sort((a, b) => away(b) - away(a));
    let coverage = 0;
    for (let i = 0; i < particles.length; i++) {
      const s = particles[i];
      const p = this.puffs[i];
      s.size = 0;
      s.color.a = 0;
      if (!p) continue;
      const distance = Math.sqrt(away(p));
      const t = p.age / p.life;
      let alpha = p.density * smoothstep(0, 0.45, p.age) * (1 - smoothstep(0.3, 1, t));
      // Never a wall of dust right in front of the eye.
      alpha *= smoothstep(0.2 * p.size + 0.5, 0.75 * p.size + 3, distance);
      if (alpha < 0.004) continue;
      const across = Math.min(1.5, (p.size / distance) * perScreen);
      coverage += (across * across) / 1.78;
      alpha *= 1 - smoothstep(this.share - 0.08, this.share + 0.02, p.rank * 0.98);
      if (alpha < 0.004) continue;
      if (this.share < 1) alpha = 1 - (1 - alpha) ** Math.min(1.6, 1 / this.share);
      if (this.replayTime !== null) alpha *= REPLAY_OPACITY;
      s.position.set(p.x, p.y, p.z);
      s.size = p.size;
      s.angle = p.angle;
      s.cellIndex = p.cell;
      // Fresh dust is thick and dark; the lowest gets less light.
      const shade = (0.8 + 0.2 * smoothstep(0, 0.4, t)) * (0.84 + 0.16 * smoothstep(0, 9, p.y - p.ground));
      s.color.set((p.color.r * this.light.r * shade) ** GAMMA, (p.color.g * this.light.g * shade) ** GAMMA, (p.color.b * this.light.b * shade) ** GAMMA, alpha);
    }
    const wanted = Math.min(1, (MAX_COVERAGE * clamp01(this.budget)) / Math.max(0.01, coverage));
    this.share += (wanted - this.share) * 0.12;
    if (this.share > 0.995) this.share = 1;
  }

  /** Four clouds with billowing edges, lit from above. */
  private cloudTexture(scene: Scene): DynamicTexture {
    const n = CELL_PIXELS;
    const side = n * CELLS;
    const texture = new DynamicTexture("tex-collapse-dust", { width: side, height: side }, scene, false);
    const ctx = texture.getContext() as unknown as CanvasRenderingContext2D;
    const image = ctx.createImageData(side, side);
    const depth = new Float32Array(n * n);
    for (let cell = 0; cell < CELLS * CELLS; cell++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const [u, v] = [(x + 0.5) / n, (y + 0.5) / n];
          const r = Math.hypot(u - 0.5, v - 0.5) * 2;
          const body = 1.05 * (1 - r ** 1.3) + 1.35 * (billow(u * 4, v * 4, cell * 17) - 0.55);
          depth[y * n + x] = Math.max(0, body) * (1 - smoothstep(0.6, 1, r));
        }
      }
      const [left, top] = [(cell % CELLS) * n, Math.floor(cell / CELLS) * n];
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const here = depth[y * n + x];
          const above = depth[Math.max(0, y - 5) * n + x];
          const light = Math.min(1, Math.max(0.55, 0.86 + 0.5 * (here - above)));
          const at = ((top + y) * side + left + x) * 4;
          image.data[at] = image.data[at + 1] = image.data[at + 2] = Math.round(255 * light);
          image.data[at + 3] = Math.round(255 * smoothstep(0, 0.95, here));
        }
      }
    }
    ctx.putImageData(image, 0, 0);
    texture.update(false); // the first row of sprites is read from the top
    texture.hasAlpha = true;
    return texture;
  }
}

/** Particle colours are taken as display colours and turned linear in the shader. */
const GAMMA = 1 / 2.2;

function lattice(x: number, y: number, seed: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

function smoothNoise(x: number, y: number, seed: number): number {
  const [ix, iy] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [smoothstep(0, 1, x - ix), smoothstep(0, 1, y - iy)];
  const low = lattice(ix, iy, seed) * (1 - fx) + lattice(ix + 1, iy, seed) * fx;
  const high = lattice(ix, iy + 1, seed) * (1 - fx) + lattice(ix + 1, iy + 1, seed) * fx;
  return low * (1 - fy) + high * fy;
}

/** Noise with round tops and creased valleys, like a cloud's, 0..1. */
function billow(x: number, y: number, seed: number): number {
  let sum = 0;
  let weight = 0.56;
  for (let octave = 0; octave < 4; octave++) {
    sum += weight * (1 - Math.abs(2 * smoothNoise(x * 2 ** octave, y * 2 ** octave, seed + octave) - 1) ** 1.4);
    weight *= 0.5;
  }
  return Math.min(1, sum);
}
