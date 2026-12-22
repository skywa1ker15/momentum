# Demolition District: design

**Why.** Welds in MOMENTUM fail only when struck, so a building with its columns cut away stays up. This adds buildings that carry their own weight and come down when they no longer can, and a district of them to demolish. Approved in conversation on 2026-12-22.

**Goals.** A sixth environment with three targets (a 12-storey concrete block 36 m tall, a 40 m brick chimney that can be felled in a chosen direction, a steel truss bridge to drive over) and a house next door that must survive; collapse driven by load; charges with a delay each, fired in sequence; a stress view; dust, rumble, ground shake and a slow-motion replay; goals per target.

**Non-goals.** A drivable crane, furnished interiors, load analysis of the user's own welds, changes to the other five environments (their limit stays 350 objects).

**Would make it a failure.** A building that crumbles by itself; a collapse that is scripted; anything visual that alters the simulation; a frame rate that makes the collapse a slide show.

## Approaches considered

| | Trade-off | |
| --- | --- | --- |
| Standing members held still, a static load analysis decides what fails, released parts are ordinary bodies joined by Havok constraints judged by the forces Havok reports | Idle cost near zero; collapse and toppling emerge | **chosen** |
| Everything dynamic from the start, joined by constraints | Simplest; 256 parts cost 3.7 ms a step while merely standing, drifts, and nothing knows its load | rejected |
| Each connected section as one compound body | Cheapest while falling; every tool, save and inspector assumes one body per object | rejected |

## How collapse works

1. `StressSolver`: members are rigid bodies with six unknowns, bonds are elastic patches over the faces they share. Preconditioned conjugate gradients, warm-started, spread over steps. Patch stress by beam theory against compression, tension and shear strength (`structures/strength.ts`).
2. `StructureSystem`: loads are weight, contact impulses and wheel loads. In a settled solution the most overloaded bonds fail; squeezed brittle members are crushed. Members with no path to the ground are released.
3. Released members are joined by locked constraints whose impulses Havok reports; the same strength rule breaks them.
4. `Settling`: loose objects at rest are held still until a blow, a blast, a tool or a moving neighbour disturbs them.

## Measured in the spike (container CPU, headless, ms per 1/60 s step)

| | members / bonds | standing | collapse mean / p95 / max |
| --- | --- | --- | --- |
| Block, front columns removed | 336 / 988 | 0.2 | 8.7 / 25 / 43 at 1100 objects |
| Chimney, half its base removed | 128 / 376 | 0.2 | 9 / 25 / 33; rubble lands 27 m out on the cut side |
| Bridge | 64 / 140 | 0.1 | 3 / 14 / 25 |

## Settled while building

- The map holds 900 objects, not the 1100 of the spike: at the peak of a collapse a step took about a quarter less, and the cost on the target laptop is not known yet.
- The chimney's walls each take in one of their two corners, so it falls over the corner that opens when a wall is blown out, 30 to 60 degrees from square, on any side. Mirror-symmetric courses were tried: that chimney crumbled where it stood. The zone covers the whole spread.
- The block comes down almost straight whatever the order of its charges. What the order and the choice of columns decide is whether the house, 7.5 m away, is hit.

## Constraints

As in the Proving Grounds spec: no new dependencies; per-module Babylon imports with side-effect imports where needed; WebGL 2 and WebGPU, no hand-written shaders; exact collision shapes; simulation code runs headless in Node; everything created is released by `clear()` or `dispose()`; fixed 1/60 s step, simulated time only.

## Controls

`O` stress view · `L` replay the last collapse · with the gadget tool, `G` / `Shift+G` changes the delay of the charge aimed at, or of the next one placed.
