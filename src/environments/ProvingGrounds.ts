import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsShapeMesh } from "@babylonjs/core/Physics/v2/physicsShape";
import type { SandboxObject } from "../objects/ObjectFactory";
import { OutdoorMaterials } from "../render/OutdoorMaterials";
import { BaseEnvironment, type EnvironmentContext, type LightRig, type PopulateContext } from "./Environment";
import type { CourseSpec, GateSpec, OutdoorSpec, WorldBounds } from "./Outdoor";
import { buildScenery } from "./grounds/Scenery";
import { generateTerrain, LAYOUT, lakeDistance, terrainIndices, type Terrain } from "./grounds/Terrain";
import { smoothstep, valueNoise } from "./grounds/noise";

const GROUND = LAYOUT.apron.y;
const SITE = LAYOUT.site;
/** Checkpoints, as fractions of the loop. The first is the start and finish line. */
const GATES = [0.02, 0.17, 0.33, 0.5, 0.66, 0.82];

/**
 * Proving Grounds: 400 x 400 m of open country to drive in. A road loop round a lake, a
 * paved apron with jumps and a wall to smash, and a tower to bring down.
 *
 * The ground is one triangle mesh, and the collider is those same triangles. Trunks and
 * rocks collide exactly as drawn; leaves and grass do not collide at all.
 */
export class ProvingGrounds extends BaseEnvironment {
  readonly id = "proving-grounds";
  readonly name = "Proving Grounds";
  readonly spawnPoint = new Vector3(0, GROUND + 1, -38);
  readonly spawnYaw = 0;
  readonly center = new Vector3(0, GROUND + 5, -20);
  readonly bounds: WorldBounds = { radius: LAYOUT.size / 2, ceiling: 160, killY: -30 };
  // Lamps are off outdoors; the rig is only here because every environment has one.
  readonly lightRig: LightRig = {
    spots: [
      { position: new Vector3(-10, GROUND + 9, -20), direction: new Vector3(0, -1, 0) },
      { position: new Vector3(10, GROUND + 9, -20), direction: new Vector3(0, -1, 0) },
    ],
    spotColor: new Color3(1, 0.93, 0.8),
    fogColor: new Color3(0.6, 0.7, 0.8),
  };

  outdoor: OutdoorSpec | null = null;
  private looks: OutdoorMaterials | null = null;

  /** Kickers on the apron, both launching towards +X. `length` is along the slope. */
  static readonly KICKERS = [
    { x: 50, z: -34, angle: 0.24, length: 8, width: 7 },
    { x: 46, z: -7, angle: 0.4, length: 9, width: 7 },
  ] as const;

  build(ctx: EnvironmentContext): void {
    this.scene = ctx.scene;
    const looks = (this.looks = new OutdoorMaterials(ctx.scene));
    const terrain = generateTerrain();
    const ground = this.buildGround(terrain, looks);
    this.buildRoad(terrain, looks);
    this.buildApron(ctx, looks);
    const gates = this.buildGates(ctx, terrain);
    this.buildLakeside(terrain, looks);
    this.buildSite(ctx, looks);

    // The edge of the world: the rim of hills hides it, and these stop whatever gets over them.
    const edge = LAYOUT.size / 2 - 1;
    for (const [i, [x, z]] of ([[edge, 0], [-edge, 0], [0, edge], [0, -edge]] as const).entries()) {
      const wall = this.block(`edge-${i}`, new Vector3(x ? 1 : LAYOUT.size, 200, z ? 1 : LAYOUT.size), new Vector3(x, 60, z), looks.barrier);
      wall.isVisible = false;
    }

    const scenery = buildScenery(ctx.scene, terrain, looks);
    for (const m of scenery.meshes) this.finishStatic(m);
    this.shadowCasters.push(...scenery.casters);
    this.staticBody(scenery.collider, new PhysicsShapeMesh(scenery.collider, ctx.scene), 0.7);
    this.finishStatic(scenery.collider);

    this.outdoor = {
      size: LAYOUT.size,
      heightAt: terrain.heightAt,
      terrain: ground,
      decoration: scenery.decoration,
      lake: { center: new Vector3(LAYOUT.lake.x, LAYOUT.lake.surface, LAYOUT.lake.z), halfX: LAYOUT.lake.rx + 6, halfZ: LAYOUT.lake.rz + 6 },
      defaultTime: 16.2,
      course: this.course(gates),
    };
  }

  dispose(): void {
    super.dispose();
    this.looks?.dispose();
    this.looks = null;
    this.outdoor = null;
  }

  // --- landscape ---------------------------------------------------------------

  private buildGround(t: Terrain, looks: OutdoorMaterials): Mesh {
    const { size, cell, lake } = LAYOUT;
    const { n, heights } = t;
    const positions = new Float32Array(n * n * 3);
    const uvs = new Float32Array(n * n * 2);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const at = j * n + i;
        positions.set([i * cell - size / 2, heights[at], j * cell - size / 2], at * 3);
        uvs.set([(i * cell) / 7, (j * cell) / 7], at * 2);
      }
    }
    const data = new VertexData();
    data.positions = positions;
    data.indices = terrainIndices(n);
    data.uvs = uvs;
    const normals = new Float32Array(positions.length);
    VertexData.ComputeNormals(positions, data.indices, normals);
    data.normals = normals;

    const colors = new Float32Array(n * n * 4);
    const mix = (c: number[], to: readonly number[], k: number) => {
      for (let i = 0; i < 3; i++) c[i] += (to[i] - c[i]) * k;
    };
    for (let at = 0; at < n * n; at++) {
      const [x, y, z] = [positions[at * 3], positions[at * 3 + 1], positions[at * 3 + 2]];
      const slope = 1 - normals[at * 3 + 1];
      const patch = valueNoise(x / 26, z / 26, 90) * 0.5 + 0.5;
      const c = [0.15, 0.235, 0.075];
      mix(c, [0.27, 0.27, 0.105], patch * 0.75); // drier grass in patches
      mix(c, [0.24, 0.18, 0.115], smoothstep(LAYOUT.road.halfWidth + 3.2, LAYOUT.road.halfWidth + 0.4, t.roadDistance[at]) * 0.85); // worn verge
      mix(c, [0.3, 0.285, 0.265], smoothstep(0.16, 0.34, slope)); // rock where nothing can grow
      const shore = smoothstep(lake.surface + 1.5, lake.surface + 0.25, y) * smoothstep(1.4, 1.1, lakeDistance(x, z));
      mix(c, [0.46, 0.39, 0.26], shore); // sand
      mix(c, [0.09, 0.12, 0.09], smoothstep(lake.surface - 0.2, lake.surface - 2.5, y)); // lake bed
      const site = Math.hypot(x - SITE.x, z - SITE.z);
      mix(c, [0.29, 0.24, 0.18], smoothstep(SITE.radius + 1, SITE.radius - 3, site) * 0.9); // bare earth
      colors.set([c[0], c[1], c[2], 1], at * 4);
    }
    data.colors = colors;
    const mesh = new Mesh("terrain", this.scene);
    data.applyToMesh(mesh);
    mesh.material = looks.terrain;
    mesh.receiveShadows = true;
    this.staticBody(mesh, new PhysicsShapeMesh(mesh, this.scene), 0.9);
    this.finishStatic(mesh);
    return mesh;
  }

  /**
   * Paint on the ground, draped over the terrain. `rows` run forwards and the points in a row
   * from left to right. The collider is the terrain underneath, a centimetre or two below.
   */
  private drape(name: string, rows: Vector3[][], uv: (row: number, col: number) => [number, number], looks: OutdoorMaterials["road"]): void {
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const cols = rows[0].length;
    rows.forEach((row, r) => {
      row.forEach((p, c) => {
        positions.push(p.x, p.y, p.z);
        uvs.push(...uv(r, c));
        if (r === 0 || c === 0) return;
        const d = r * cols + c;
        indices.push(d - cols - 1, d - cols, d - 1, d - cols, d, d - 1);
      });
    });
    const data = new VertexData();
    data.positions = positions;
    data.indices = indices;
    data.uvs = uvs;
    data.normals = [];
    VertexData.ComputeNormals(positions, indices, data.normals);
    const mesh = new Mesh(name, this.scene);
    data.applyToMesh(mesh);
    mesh.material = looks;
    mesh.receiveShadows = true;
    this.finishStatic(mesh);
  }

  private buildRoad(t: Terrain, looks: OutdoorMaterials): void {
    const half = LAYOUT.road.halfWidth;
    const across = 8;
    const rows = [...t.road, t.road[0]].map((p) =>
      Array.from({ length: across + 1 }, (_, c) => {
        const o = (c / across) * 2 * half - half;
        // Right of the direction of travel is (tz, -tx).
        const [x, z] = [p.x + p.tz * o, p.z - p.tx * o];
        return new Vector3(x, t.heightAt(x, z) + 0.02, z);
      }),
    );
    const total = t.road[t.road.length - 1].s + LAYOUT.cell;
    const repeats = Math.round(total / 12);
    this.drape("road", rows, (r, c) => [c / across, (r / t.road.length) * repeats], looks.road);
  }

  // --- the apron: arrival, jumps, a wall to smash --------------------------------

  private buildApron({ materials: m }: EnvironmentContext, looks: OutdoorMaterials): void {
    const a = LAYOUT.apron;
    const steps = (lo: number, hi: number) => Array.from({ length: Math.round((hi - lo) / 5) + 1 }, (_, i) => lo + i * 5);
    const xs = steps(a.minX, a.maxX - 4);
    const zs = steps(a.minZ, a.maxZ);
    this.drape("apron", zs.map((z) => xs.map((x) => new Vector3(x, GROUND + 0.012, z))), (r, c) => [r, c], looks.apron);

    // An open garage behind the vehicles.
    const gx = -19;
    const wall = (name: string, size: Vector3, pos: Vector3, mat = m.structure) => this.block(name, size, pos, mat, { castShadow: true });
    wall("garage-back", new Vector3(0.3, 4.4, 14), new Vector3(gx - 6, GROUND + 2.2, -20));
    wall("garage-left", new Vector3(12, 4.4, 0.3), new Vector3(gx, GROUND + 2.2, -27));
    wall("garage-right", new Vector3(12, 4.4, 0.3), new Vector3(gx, GROUND + 2.2, -13));
    wall("garage-roof", new Vector3(13.4, 0.3, 15), new Vector3(gx + 0.4, GROUND + 4.55, -20), m.deck);
    this.block("garage-strip", new Vector3(0.1, 0.12, 14.4), new Vector3(gx + 7.1, GROUND + 4.55, -20), m.emissiveCyan, { collider: false, receiveShadow: false });
    for (const z of [-24, -16]) this.block(`garage-lamp-${z}`, new Vector3(7, 0.06, 0.4), new Vector3(gx, GROUND + 4.36, z), m.lightPanel, { collider: false, receiveShadow: false });

    // Kickers: a slab whose top surface starts at ground level and climbs towards +X.
    ProvingGrounds.KICKERS.forEach((k, i) => {
      const thick = 0.4;
      const [c, s] = [Math.cos(k.angle), Math.sin(k.angle)];
      const centre = new Vector3(k.x + (k.length / 2) * c + (thick / 2) * s, GROUND + (k.length / 2) * s - (thick / 2) * c, k.z);
      // Built along Z, then turned to face +X.
      this.block(`kicker-${i}`, new Vector3(k.width, thick, k.length), centre, looks.barrier, { rotationY: Math.PI / 2, rotationX: -k.angle, castShadow: true, friction: 0.9 });
      const lip = new Vector3(k.x + k.length * c, GROUND + k.length * s, k.z);
      this.block(`kicker-lip-${i}`, new Vector3(0.12, 0.1, k.width), lip, i ? m.emissiveAmber : m.emissiveCyan, { collider: false, receiveShadow: false });
      for (const side of [-1, 1]) {
        const h = lip.y - GROUND - 0.3;
        this.block(`kicker-leg-${i}-${side}`, new Vector3(0.4, h, 0.4), new Vector3(lip.x - 0.6, GROUND + h / 2 - 0.05, k.z + side * (k.width / 2 - 0.4)), m.structure, { castShadow: true });
      }
    });

    // Low barriers along the apron's far edge, so a long jump ends in grass rather than in a tree.
    for (let i = 0; i < 6; i++) this.block(`barrier-${i}`, new Vector3(5.4, 0.9, 0.5), new Vector3(8 + i * 18, GROUND + 0.4, a.minZ + 1), looks.barrier, { castShadow: true });

    // The sweeper: a post that a motorised beam turns on, see populate().
    this.block("sweeper-post", new Vector3(0.5, 1.6, 0.5), ProvingGrounds.SWEEPER.add(new Vector3(0, 0.8, 0)), m.structure, { castShadow: true });
  }

  static readonly SWEEPER = new Vector3(18, GROUND, -36);

  private buildGates({ materials: m }: EnvironmentContext, t: Terrain): GateSpec[] {
    const halfWidth = LAYOUT.road.halfWidth + 1.2;
    return GATES.map((f, i) => {
      const p = t.road[Math.round(f * t.road.length)];
      const yaw = Math.atan2(p.tx, p.tz);
      const at = new Vector3(p.x, t.heightAt(p.x, p.z), p.z);
      const glow = i === 0 ? m.emissiveCyan : m.emissiveAmber;
      const height = i === 0 ? 6.4 : 5;
      for (const side of [-1, 1]) {
        const foot = at.add(new Vector3(p.tz * side * halfWidth, 0, -p.tx * side * halfWidth));
        const base = t.heightAt(foot.x, foot.z) - 0.4;
        const h = at.y + height - base;
        this.block(`gate-${i}-post-${side}`, new Vector3(0.45, h, 0.45), new Vector3(foot.x, base + h / 2, foot.z), m.structure, { rotationY: yaw, castShadow: true });
        this.block(`gate-${i}-light-${side}`, new Vector3(0.5, 1.2, 0.5), new Vector3(foot.x, at.y + 1.6, foot.z), glow, { rotationY: yaw, collider: false, receiveShadow: false });
      }
      this.block(`gate-${i}-beam`, new Vector3(halfWidth * 2 + 0.45, 0.7, 0.5), at.add(new Vector3(0, height + 0.35, 0)), m.deck, { rotationY: yaw, castShadow: true });
      this.block(`gate-${i}-strip`, new Vector3(halfWidth * 2 - 1, 0.14, 0.56), at.add(new Vector3(0, height + 0.35, 0)), glow, { rotationY: yaw, collider: false, receiveShadow: false });
      return { position: at, yaw, halfWidth };
    });
  }

  /** A jetty on the shore that faces the apron. */
  private buildLakeside(t: Terrain, looks: OutdoorMaterials): void {
    const { lake } = LAYOUT;
    const top = lake.surface + 0.7;
    // Walk out from the water until the shore is as high as the deck.
    let shore = lake.z - lake.rz + 8;
    while (t.heightAt(lake.x, shore) < top && shore > lake.z - lake.rz - 25) shore -= 0.5;
    const length = 17;
    this.block("jetty", new Vector3(2.6, 0.2, length), new Vector3(lake.x, top - 0.1, shore + length / 2 - 0.6), looks.timber, { castShadow: true });
    for (let i = 0; i < 4; i++) {
      for (const side of [-1, 1]) {
        const z = shore + 3 + i * 4.2;
        const foot = t.heightAt(lake.x + side * 1.35, z) - 0.3;
        const h = top + 0.55 - foot;
        if (h > 0.6) this.block(`jetty-post-${i}-${side}`, new Vector3(0.22, h, 0.22), new Vector3(lake.x + side * 1.35, foot + h / 2, z), looks.timber, { castShadow: true });
      }
    }
  }

  private buildSite({ materials: m }: EnvironmentContext, looks: OutdoorMaterials): void {
    this.block("site-pad", new Vector3(8, 0.4, 8), new Vector3(SITE.x, SITE.y - 0.1, SITE.z), looks.barrier, { friction: 0.8 });
    // A bunker wall to stand behind while the charges go off.
    this.block("site-bunker", new Vector3(5, 1.25, 0.6), new Vector3(SITE.x, SITE.y + 0.55, SITE.z - 18.5), looks.barrier, { castShadow: true });
    this.block("site-bunker-strip", new Vector3(5, 0.06, 0.64), new Vector3(SITE.x, SITE.y + 1.2, SITE.z - 18.5), m.emissiveAmber, { collider: false, receiveShadow: false });
  }

  // --- goals -------------------------------------------------------------------

  private course(gates: GateSpec[]): CourseSpec {
    return {
      gates,
      jobs: [],
      demolition: {
        center: new Vector3(SITE.x, SITE.y + 0.1, SITE.z),
        radius: SITE.radius,
        targetHeight: 4,
        charges: 5,
        standPoint: new Vector3(SITE.x, SITE.y + 1, SITE.z - 20.5),
        standYaw: 0,
        build: (ctx) => this.tower(ctx),
      },
    };
  }

  /** Five concrete storeys on bonded columns, with glass between them. */
  private tower({ factory, joints }: PopulateContext): SandboxObject[] {
    const out: SandboxObject[] = [];
    const base = SITE.y + 0.1;
    const column = new Vector3(0.45, 2.3, 0.45);
    const slab = new Vector3(4.6, 0.2, 4.6);
    const reach = slab.x / 2 - 0.4;
    let under: SandboxObject | null = null;
    for (let floor = 0; floor < 5; floor++) {
      const y = base + floor * (column.y + slab.y);
      const columns = ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz]) =>
        factory.spawn({ kind: "box", material: "concrete", size: column, position: new Vector3(SITE.x + sx * reach, y + column.y / 2, SITE.z + sz * reach) }),
      );
      const top = factory.spawn({ kind: "box", material: "concrete", size: slab, position: new Vector3(SITE.x, y + column.y + slab.y / 2, SITE.z) });
      for (const c of columns) {
        if (!c) continue;
        out.push(c);
        const foot = new Vector3(c.mesh.position.x, y, c.mesh.position.z);
        joints.create("weld", c, under ? under.body : this.bodyOf("site-pad"), under, foot, Vector3.Up());
        if (top) joints.create("weld", c, top.body, top, foot.add(new Vector3(0, column.y, 0)), Vector3.Up());
      }
      if (top) out.push(top);
      // A pane on alternating sides: light, and the first thing to go.
      const side = floor % 2 ? 1 : -1;
      const pane = factory.spawn({ kind: "box", material: "glass", size: new Vector3(2.8, 1.5, 0.08), position: new Vector3(SITE.x, y + 0.75, SITE.z + side * reach) });
      if (pane) out.push(pane);
      under = top;
    }
    return out;
  }

  // --- the starting experiment ---------------------------------------------------

  populate(ctx: PopulateContext): void {
    const { factory, joints, water, vehicles, gadgets } = ctx;
    const { lake } = LAYOUT;
    const depth = -lake.bed + 1;
    water.add(new Vector3(lake.x, lake.surface - depth / 2, lake.z), new Vector3(lake.rx + 6, depth / 2, lake.rz + 6), undefined, true);

    vehicles?.spawn("buggy", new Vector3(4, GROUND, -24), 0);
    vehicles?.spawn("truck", new Vector3(-6, GROUND, -20), 0);

    this.tower(ctx);

    // A wall across the end of the first jump's lane, to be driven through.
    const brick = new Vector3(0.6, 0.6, 1.2);
    for (let row = 0; row < 5; row++) {
      for (let i = 0; i < 6; i++) {
        const shift = row % 2 ? 0.3 : -0.3;
        factory.spawn({ kind: "box", material: row % 2 ? "wood" : "plastic", size: brick, position: new Vector3(98, GROUND + 0.31 + row * 0.605, -34 + (i - 2.5) * 1.22 + shift) });
      }
    }

    // Cones marking the lanes.
    for (let i = 0; i < 7; i++) {
      factory.spawn({ kind: "cylinder", material: "plastic", size: new Vector3(0.34, 0.6, 0.34), position: new Vector3(24 + i * 12, GROUND + 0.31, -20.5) });
    }

    // Timber afloat by the jetty.
    for (let i = 0; i < 3; i++) {
      factory.spawn({ kind: "box", material: "wood", size: new Vector3(2.4, 0.5, 2.4), position: new Vector3(lake.x + 7 + i * 3.4, lake.surface + 0.1, lake.z - 8 + i * 2) });
    }
    factory.spawn({ kind: "sphere", material: "plastic", size: new Vector3(1.2, 1.2, 1.2), position: new Vector3(lake.x - 6, lake.surface + 0.2, lake.z - 6) });

    // The sweeper: a motor on the post turns a padded beam.
    const hub = ProvingGrounds.SWEEPER;
    const beam = factory.spawn({ kind: "box", material: "wood", size: new Vector3(7, 0.35, 0.35), position: hub.add(new Vector3(0, 1.85, 0)) });
    if (beam) {
      const motor = joints.create("motor", beam, this.bodyOf("sweeper-post"), null, hub.add(new Vector3(0, 1.62, 0)), Vector3.Up());
      if (motor) joints.setMotorSpeed(motor, 1.6);
    }

    if (gadgets) {
      const up = Vector3.Up();
      // Channel 1: two charges under a pile of drums, with the button at the arrival point.
      gadgets.add({ kind: "button", channel: 0, position: new Vector3(3, GROUND, -34), normal: up });
      for (const x of [-1, 1]) gadgets.add({ kind: "charge", channel: 0, position: new Vector3(9 + x, GROUND, -10), normal: up });
      // Channel 2: the sweeper's motor.
      gadgets.add({ kind: "button", channel: 1, position: new Vector3(4.4, GROUND, -34), normal: up });
      if (beam) gadgets.add({ kind: "relay", channel: 1, position: beam.mesh.position.add(new Vector3(0, 0.18, 0)), normal: up, host: beam });
      // Channel 3: a cannon trained on the tower from the edge of the site.
      const muzzle = new Vector3(SITE.x - 15, SITE.y, SITE.z - 15);
      const target = new Vector3(SITE.x, SITE.y + 5, SITE.z);
      gadgets.add({ kind: "cannon", channel: 2, position: muzzle, normal: up, aim: target.subtract(muzzle).normalize() });
    }
    for (let i = 0; i < 6; i++) {
      const layer = Math.floor(i / 4);
      factory.spawn({
        kind: "cylinder",
        material: "plastic",
        size: new Vector3(0.7, 1, 0.7),
        position: new Vector3(9 + (layer ? (i - 4.5) * 0.8 : ((i % 2) - 0.5) * 0.8), GROUND + 0.51 + layer * 1.01, -10 + (layer ? 0 : (Math.floor(i / 2) - 0.5) * 0.8)),
      });
    }
  }
}
