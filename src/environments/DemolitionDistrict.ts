import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsShapeMesh, type PhysicsShape } from "@babylonjs/core/Physics/v2/physicsShape";
import type { ObjectFactory } from "../objects/ObjectFactory";
import { bearingDepth, brickChimney, concreteBlock, townHouse, trussBridge, type Frame } from "../structures/buildings";
import { BaseEnvironment, type EnvironmentContext, type LightRig, type PopulateContext } from "./Environment";
import type { DemolitionJob, OutdoorSpec, WorldBounds } from "./Outdoor";
import { buildCity, buildSkyline } from "./district/Buildings";
import { DistrictMaterials } from "./district/DistrictMaterials";
import { buildCutting, buildGround, buildPaint, buildPavements, buildPuddles, buildRoads, buildTracks } from "./district/Ground";
import { heightAt, PLAN, type Rect } from "./district/plan";
import { buildFences, buildFurniture, buildHeaps, buildHoardings, buildTrees, buildWeeds, VIEWPOINT } from "./district/Site";
import type { Solids } from "./district/Solids";

export type BuildingName = "block" | "chimney" | "bridge" | "house";

interface Building {
  /** The middle of its foot; for the bridge, of its road. */
  at: Vector3;
  make: (factory: ObjectFactory, at: Vector3) => Frame;
  /** Members it is made of. */
  parts: number;
  /** The space it takes up: half extents along x and z, and from which height to which. */
  half: readonly [number, number];
  from: number;
  to: number;
}

const spot = (p: { x: number; z: number }) => new Vector3(p.x, 0, p.z);

/** What stands in the district and is not part of the ground. Boxes square to the world's axes. */
export const BUILDINGS: Readonly<Record<BuildingName, Building>> = {
  block: { at: spot(PLAN.block), make: concreteBlock, parts: 336, half: [9.4, 6.4], from: 0, to: 37 },
  chimney: { at: spot(PLAN.chimney), make: brickChimney, parts: 128, half: [2.1, 2.1], from: 0, to: 40 },
  bridge: { at: spot(PLAN.bridge), make: trussBridge, parts: 64, half: [18.8, 4.1], from: -bearingDepth(), to: 5.8 },
  house: { at: spot(PLAN.house), make: townHouse, parts: 43, half: [4, 3.5], from: 0, to: 6.6 },
};

/** Objects a building being put up leaves free: without them it could not break into rubble. */
const SPARE = 200;

/** Where vehicles wait, and the way they face. */
const PARKING = { truck: { x: -1, z: -26, yaw: 0 }, buggy: { x: -25, z: -34, yaw: 0.35 } } as const;

/**
 * Demolition District: 260 x 260 m of an inner city being cleared. A tower block, a mill
 * chimney and a railway bridge to bring down, and a house next to the block that has to
 * survive it.
 *
 * Everything static is a handful of merged meshes, each with one compound collider made of
 * the same boxes and prisms that are drawn.
 */
export class DemolitionDistrict extends BaseEnvironment {
  readonly id = "demolition-district";
  readonly name = "Demolition District";
  readonly spawnPoint = new Vector3(PLAN.spawn.x, 1, PLAN.spawn.z);
  readonly spawnYaw = 0;
  readonly center = new Vector3(0, 6, 0);
  readonly bounds: WorldBounds = { radius: PLAN.half, ceiling: 160, killY: -30 };
  readonly maxObjects = 900;
  readonly structures = true;
  // Lamps are off outdoors; the rig is only here because every environment has one.
  readonly lightRig: LightRig = {
    spots: [
      { position: new Vector3(-10, 9, -20), direction: new Vector3(0, -1, 0) },
      { position: new Vector3(10, 9, -20), direction: new Vector3(0, -1, 0) },
    ],
    spotColor: new Color3(1, 0.93, 0.8),
    fogColor: new Color3(0.6, 0.65, 0.7),
  };

  outdoor: OutdoorSpec | null = null;
  private looks: DistrictMaterials | null = null;
  /** Pieces of the compound colliders, which outlive the compounds they are in. */
  private readonly parts: PhysicsShape[] = [];

  build(ctx: EnvironmentContext): void {
    this.scene = ctx.scene;
    const looks = (this.looks = new DistrictMaterials(ctx.scene));

    const ground = buildGround(ctx.scene, looks.ground);
    this.collide(ground.mesh, ground.solids, 0.9);
    this.finishStatic(ground.mesh);
    this.place("cutting", buildCutting(), looks.concrete);
    this.draw(buildTracks().mesh("tracks", ctx.scene, looks.matte));
    this.draw(buildRoads(ctx.scene, looks.road));
    this.draw(buildPaint(ctx.scene, looks.paint));
    this.place("pavements", buildPavements(), looks.paving, false);

    const city = buildCity();
    this.place("city-brick", city.brick, looks.brickFacade);
    this.place("city-panel", city.panel, looks.panelFacade);
    this.place("city-roofs", city.roofs, looks.matte);
    const skyline = buildSkyline();
    this.draw(skyline.brick.mesh("skyline-brick", ctx.scene, looks.brickFacade));
    this.draw(skyline.panel.mesh("skyline-panel", ctx.scene, looks.panelFacade));
    this.draw(skyline.roofs.mesh("skyline-roofs", ctx.scene, looks.matte));

    this.place("hoardings", buildHoardings(), looks.plywood);
    const furniture = buildFurniture();
    this.place("fences", buildFences(furniture), looks.mesh, false);
    this.place("furniture", furniture, looks.matte);
    const heaps = buildHeaps(ctx.scene, looks.ground);
    this.staticBody(heaps, new PhysicsShapeMesh(heaps, ctx.scene), 0.9);
    this.draw(heaps, true);
    this.draw(buildPuddles(ctx.scene, looks.puddle));
    const trees = buildTrees();
    this.place("trunks", trees.trunks, looks.matte);
    this.draw(trees.leaves.mesh("leaves", ctx.scene, looks.plant), true);
    const weeds = buildWeeds(ctx.scene, looks.plant);
    this.draw(weeds);

    // The buildings and boards round the edge are the end of the world to look at; these stop whatever gets over them.
    const edge = PLAN.half - 1;
    for (const [i, [x, z]] of ([[edge, 0], [-edge, 0], [0, edge], [0, -edge]] as const).entries()) {
      const wall = this.block(`edge-${i}`, new Vector3(x ? 1 : 2 * PLAN.half, 200, z ? 1 : 2 * PLAN.half), new Vector3(x, 80, z), looks.concrete);
      wall.isVisible = false;
    }

    this.outdoor = {
      size: 2 * PLAN.half,
      heightAt,
      terrain: ground.mesh,
      decoration: [weeds],
      lake: null,
      defaultTime: 15.6,
      course: { gates: [], demolition: null, jobs: this.jobs() },
    };
  }

  dispose(): void {
    super.dispose();
    for (const p of this.parts) p.dispose();
    this.parts.length = 0;
    this.looks?.dispose();
    this.looks = null;
    this.outdoor = null;
  }

  private draw(mesh: Mesh, castShadow = false): void {
    if (castShadow) this.shadowCasters.push(mesh);
    this.finishStatic(mesh);
  }

  private collide(mesh: AbstractMesh, solids: Solids, friction: number): void {
    const { shape, parts } = solids.collider(this.scene, friction);
    this.staticBody(mesh, shape, friction);
    this.parts.push(...parts);
  }

  private place(name: string, solids: Solids, material: DistrictMaterials["matte"], castShadow = true): void {
    const mesh = solids.mesh(name, this.scene, material);
    this.collide(mesh, solids, 0.7);
    this.draw(mesh, castShadow);
  }

  // --- goals -------------------------------------------------------------------

  private jobs(): DemolitionJob[] {
    const zone = ([x0, x1, z0, z1]: Rect) => ({ center: new Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2), halfX: (x1 - x0) / 2, halfZ: (z1 - z0) / 2 });
    const job = (id: "block" | "chimney" | "bridge", rest: Pick<DemolitionJob, "targetHeight" | "charges" | "zone" | "protects">, from: readonly [number, number]): DemolitionJob => {
      const { at } = BUILDINGS[id];
      return {
        id,
        structure: id,
        // Heights are measured from the floor of the cutting for the bridge.
        center: new Vector3(at.x, heightAt(at.x, at.z), at.z),
        ...rest,
        standPoint: new Vector3(from[0], 1, from[1]),
        standYaw: Math.atan2(at.x - from[0], at.z - from[1]),
        rebuild: (ctx) => this.raise(ctx, [id, ...(rest.protects as BuildingName[])]),
      };
    };
    return [
      // The heap twelve storeys leave behind is up to 8 m high by itself.
      job("block", { targetHeight: 9, charges: 8, zone: zone(PLAN.blockZone), protects: ["house"] }, [VIEWPOINT.x, VIEWPOINT.z]),
      job("chimney", { targetHeight: 6, charges: 6, zone: zone(PLAN.chimneyZone), protects: [] }, [-45, -26]),
      // Down is below the street: the trusses are nearly as tall as the cutting is deep, and the bearings stay on their ledges.
      job("bridge", { targetHeight: -PLAN.cutting.floor, charges: 3, zone: null, protects: [] }, [42, -26]),
    ];
  }

  /** Clears away what is left of the buildings named, and whatever lies where they stood, and builds them again. */
  private raise(ctx: PopulateContext, names: readonly BuildingName[]): void {
    const { factory, structures } = ctx;
    if (!structures) return;
    for (const name of names) structures.demolish(name);
    for (const name of names) this.clearSpace(ctx, BUILDINGS[name]);
    // Rubble of other buildings makes way if it has used up the objects this needs.
    let need = names.reduce((n, name) => n + BUILDINGS[name].parts, SPARE) + factory.count - factory.maxObjects;
    if (need > 0) {
      for (const o of [...factory.all]) {
        if (need <= 0) break;
        if (o.generation === 0 || structures.isStanding(o)) continue;
        factory.remove(o);
        need--;
      }
    }
    for (const name of names) this.erect(ctx, name);
  }

  private clearSpace({ factory, structures, vehicles }: PopulateContext, b: Building): void {
    const reaches = (p: Vector3, radius: number) =>
      Math.abs(p.x - b.at.x) < b.half[0] + radius && Math.abs(p.z - b.at.z) < b.half[1] + radius && p.y + radius > b.at.y + b.from && p.y - radius < b.at.y + b.to;
    for (const o of [...factory.all]) if (!structures?.isStanding(o) && reaches(o.mesh.position, o.size.length() / 2)) factory.remove(o);
    for (const v of vehicles?.all ?? []) {
      if (!reaches(v.node.position, 3.6)) continue;
      const bay = PARKING[v.kind];
      v.place(new Vector3(bay.x, 0, bay.z), Quaternion.RotationAxis(Vector3.Up(), bay.yaw));
    }
  }

  private erect({ factory, structures }: PopulateContext, name: BuildingName): void {
    const { at, make } = BUILDINGS[name];
    const { members, gussets } = make(factory, at);
    structures?.build({ name, members, gussets, groundAt: heightAt });
  }

  // --- the starting experiment ---------------------------------------------------

  populate(ctx: PopulateContext): void {
    const { factory, structures, vehicles, gadgets } = ctx;
    // Without the system that holds them up they would only be heaps of loose parts.
    if (structures) for (const name of Object.keys(BUILDINGS) as BuildingName[]) this.erect(ctx, name);

    for (const kind of ["truck", "buggy"] as const) vehicles?.spawn(kind, new Vector3(PARKING[kind].x, 0, PARKING[kind].z), PARKING[kind].yaw);
    gadgets?.add({ kind: "button", channel: 0, position: new Vector3(VIEWPOINT.x, 0, VIEWPOINT.z + 1.2), normal: Vector3.Up() });

    // Cones by the gate of the yard, drums and pallets by the cabins.
    for (let i = 0; i < 6; i++) {
      factory.spawn({ kind: "cylinder", material: "plastic", size: new Vector3(0.32, 0.6, 0.32), position: new Vector3(i % 2 ? 4 : -8, 0.31, -11 - Math.floor(i / 2) * 3) });
    }
    for (let i = 0; i < 5; i++) {
      factory.spawn({ kind: "cylinder", material: "steel", size: new Vector3(0.58, 0.88, 0.58), position: new Vector3(11.4 + (i % 3) * 0.68, 0.45, -47.6 + Math.floor(i / 3) * 0.7) });
    }
    for (let i = 0; i < 5; i++) {
      factory.spawn({ kind: "box", material: "wood", size: new Vector3(1.2, 0.15, 1), position: new Vector3(20.3, 0.08 + i * 0.155, -47.4) });
    }
  }
}
