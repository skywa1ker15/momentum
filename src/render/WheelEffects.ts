import "@babylonjs/core/Particles/particleSystemComponent";
import "@babylonjs/core/Meshes/thinInstanceMesh";
import { ParticleSystem } from "@babylonjs/core/Particles/particleSystem";
import type { Particle } from "@babylonjs/core/Particles/particle";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";

const MARKS = 600;
/** A new mark is laid only this far from the last one, m. */
const MARK_SPACING = 0.35;

/** VISUAL: dust thrown up by sliding tyres, and the marks they leave. Reads the simulation, never feeds it. */
export class WheelEffects {
  /** 0..1, from the graphics preset and the frame rate. */
  budget = 1;
  private readonly dust: ParticleSystem;
  private readonly texture: DynamicTexture;
  private readonly marks: Mesh;
  private readonly points: Vector3[] = [];
  private readonly last: Vector3[] = [];
  private next = 0;
  private used = 0;
  private intensity = 0;

  constructor(scene: Scene) {
    const s = 64;
    this.texture = new DynamicTexture("tex-wheel-dust", { width: s, height: s }, scene, false);
    const ctx = this.texture.getContext() as unknown as CanvasRenderingContext2D;
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(255,255,255,0.7)");
    g.addColorStop(0.6, "rgba(255,255,255,0.25)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    this.texture.update();
    this.texture.hasAlpha = true;

    const d = new ParticleSystem("fx-wheel-dust", 260, scene);
    d.particleTexture = this.texture;
    d.emitter = Vector3.Zero();
    d.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    d.color1 = new Color4(0.62, 0.55, 0.44, 0.34);
    d.color2 = new Color4(0.5, 0.46, 0.4, 0.24);
    d.colorDead = new Color4(0.5, 0.47, 0.42, 0);
    d.minLifeTime = 0.5;
    d.maxLifeTime = 1.4;
    d.minSize = 0.35;
    d.maxSize = 0.8;
    d.addSizeGradient(0, 0.5);
    d.addSizeGradient(1, 2.6);
    d.emitRate = 0;
    d.gravity = new Vector3(0, 0.5, 0);
    d.startPositionFunction = (_world, position, _particle: Particle) => {
      const p = this.points[Math.floor(Math.random() * this.points.length)];
      if (p) position.set(p.x + (Math.random() - 0.5) * 0.3, p.y + 0.1, p.z + (Math.random() - 0.5) * 0.3);
    };
    d.startDirectionFunction = (_world, direction) => {
      direction.set((Math.random() - 0.5) * 1.4, 0.4 + Math.random() * 0.8, (Math.random() - 0.5) * 1.4);
    };
    this.dust = d;

    const mat = new StandardMaterial("mat-skid", scene);
    mat.diffuseColor = Color3.Black();
    mat.specularColor = Color3.Black();
    mat.alpha = 0.3;
    mat.zOffset = -4;
    mat.disableDepthWrite = true;
    mat.backFaceCulling = false;
    this.marks = CreatePlane("skid-marks", { width: 0.24, height: 0.5 }, scene);
    this.marks.material = mat;
    this.marks.isPickable = false;
    this.marks.alwaysSelectAsActiveMesh = true;
    this.marks.thinInstanceSetBuffer("matrix", new Float32Array(MARKS * 16), 16, false);
    this.marks.thinInstanceCount = 0;
    this.marks.setEnabled(false);
  }

  /** A tyre slid here during this step, moving along `velocity`. */
  slide(point: Vector3, slip: number, velocity: Vector3): void {
    this.points.push(point.clone());
    this.intensity = Math.max(this.intensity, slip);
    if (this.last.some((l) => Vector3.DistanceSquared(l, point) < MARK_SPACING * MARK_SPACING)) return;
    this.last.unshift(point.clone());
    this.last.length = Math.min(this.last.length, 8);
    // Lie the plane flat with its length along the slide.
    const turn = Quaternion.RotationYawPitchRoll(Math.atan2(velocity.x, velocity.z), Math.PI / 2, 0);
    const at = Matrix.Compose(Vector3.One(), turn, new Vector3(point.x, point.y + 0.03, point.z));
    this.used = Math.min(MARKS, this.used + 1);
    this.marks.thinInstanceCount = this.used;
    this.marks.setEnabled(true);
    this.marks.thinInstanceSetMatrixAt(this.next, at, true);
    this.next = (this.next + 1) % MARKS;
  }

  /** Once per frame, after the simulation. */
  update(timeScale: number): void {
    this.dust.updateSpeed = 0.0166 * timeScale;
    const on = this.points.length > 0 && this.budget > 0;
    this.dust.emitRate = on ? 150 * this.intensity * this.budget : 0;
    if (on && !this.dust.isStarted()) this.dust.start();
    if (this.points.length > 24) this.points.splice(0, this.points.length - 24);
    if (!on) return;
    this.intensity *= 0.8;
    // Forget old contact points slowly enough that particles always have somewhere to start.
    if (this.intensity < 0.05) this.points.length = 0;
  }

  clear(): void {
    this.points.length = 0;
    this.last.length = 0;
    this.used = 0;
    this.next = 0;
    this.marks.thinInstanceCount = 0;
    this.marks.setEnabled(false);
    this.dust.emitRate = 0;
  }
}
