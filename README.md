# MOMENTUM

An advanced 3D physics sandbox set in an experimental laboratory and on the open ground outside it. Built with Babylon.js, Havok Physics, TypeScript and Vite.

**Status:** Version 1.2. Phases 1 to 9 complete. Frame rates on the target laptop are still unmeasured. See [docs/ROADMAP.md](docs/ROADMAP.md) for what comes next and [docs/DEVLOG.md](docs/DEVLOG.md) for what was built and tested.

## Run

```bash
npm install
npm run dev        # development server
npm test           # headless physics tests (real Havok, no GPU needed)
npm run build      # typecheck + production build into dist/
npm run preview    # serve the production build
npm run lint       # Biome linter
npm run e2e        # browser smoke test against a running preview (needs Chrome; see e2e/smoke.mjs)
npm run check      # lint + typecheck + tests + build (what CI runs)
```

## Controls

| Input | Action |
| --- | --- |
| W A S D / mouse | Move / look |
| Shift, Space | Sprint, jump |
| 1 2 3, then F | Choose shape, spawn it |
| M / N | Next / previous material (wood, steel, concrete, glass, rubber, plastic, ice, elastic, brick) |
| E | Get into a vehicle, press a button or fire a cannon in reach; otherwise select / deselect the targeted object for inspection |
| C | Duplicate the selected or targeted object |
| X | Delete the targeted or held object |
| Q / Shift+Q | Next / previous tool: Hand, Force, Field, Link, Blast, Gadget |
| Hand: hold LMB, scroll, hold T, RMB | Grab and carry, push / pull, turn with the mouse, throw or push |
| Force: hold LMB, RMB, scroll, V | Continuous force at the aimed point, impulse strike, change magnitude, switch force / torque |
| Field: LMB, RMB, scroll, V | Place attractor / repulsor / gravity zone / water volume, remove the one aimed at, change type, change strength |
| Link: LMB then LMB, RMB, scroll, hold V | Join an object to another object, a vehicle or the room, remove joints, choose weld / hinge / ball / motor / slider / spring / rope, reel a rope in (Shift+V pays out) |
| Blast: LMB, scroll | Detonate a charge where you aim, change charge size |
| Gadget: LMB, RMB, scroll, V | Place a charge / cannon / button / relay, remove the one aimed at, change type, change channel |
| Gadget: G / Shift+G | A charge's delay after its channel fires, 0 to 9.75 s: of the charge aimed at, otherwise of the next one placed |
| F4 | Next environment (Test Chamber, Gravity Laboratory, Destruction Arena, Construction Zone, Proving Grounds, Demolition District) |
| J | Goals of the Proving Grounds and the Demolition District |
| O | Stress view: colours every part of a building from unloaded to about to fail |
| L | Replay the last collapse in slow motion; again to stop |
| K / Shift+K | An hour later / earlier (outdoors; a slider is in edit mode) |
| Esc | Menu: environments, save / load experiments, settings. The simulation is frozen while it is open |
| B | Destruction intensity: off, low, normal, high |
| Tab | Edit mode: frees the mouse to edit properties and world gravity |
| P, [ ] | Pause, slower / faster simulation |
| R | Reset experiment |
| Z | Undo the last reset, environment load or save load |
| U | Hide / show the interface |
| H | Control guide |
| F2 | Cycle graphics quality |

### Driving

| Input | Action |
| --- | --- |
| W S, A D | Throttle, brake and reverse; steer |
| Space | Handbrake |
| C | Chase or cockpit camera |
| R | Put the vehicle back on its wheels |
| F | Hook the winch where you aim, or let go |
| Hold LMB / RMB | Reel the winch in / pay it out |
| E | Get out |

## Proving Grounds

400 x 400 m of open country: a 920 m road loop round a lake, a paved apron with two ramps and a wall to drive through, and a five-storey tower to bring down. A buggy and a truck stand by the garage.

- **Gadgets** work by channel. A button fires every charge and cannon of its own colour, and switches every motor that carries a relay of that colour.
- **Goals** are optional: a timed lap through six gates, the longest jump, and flattening the tower with five charges. Best results are kept in the browser.

## Demolition District

A few blocks of an old town with four buildings that carry their own weight: a twelve-storey concrete block (36 m), a 40 m brick chimney, a steel truss bridge over a railway cutting, and the house next door to the block.

- **They fall because they must.** Every part knows what it carries. Take supports away and their load moves to the neighbours; what is overloaded fails, and what loses its last path to the ground comes down. Press `O` to see how close each part is to failing.
- **Charges can be delayed**, so one channel can fire them one after another. Blow the two blocks of one wall out of the chimney's foot and it goes over the corner that opens, whichever side you choose.
- **The truck counts too.** The bridge feels its wheels, and a winch hooked to a building pulls on it.
- **Goals:** bring down the block without touching the house, lay the chimney in its marked zone, drop the bridge, each with as few charges as you can.

## Saving experiments

The menu's Experiments tab has three save slots (stored in the browser) plus export to and import from a `.json` file. A save holds every object, joint, field, water volume, vehicle, gadget and building with positions, velocities and properties, the gravity setting and the destruction level. Files are validated on import; an invalid file is rejected with a reason and changes nothing.

## Simulated vs visual

| Simulated (acts on the physics engine) | Visual only |
| --- | --- |
| Rigid bodies, collisions, friction, restitution | Dust, sparks, fire, smoke, splashes (particles) |
| Gravity fields and zones | Shock ring of a blast, camera shake |
| Joints, motors, springs, sliders; the soft spring lattice | Squash of rubber / elastic / plastic on impact |
| Fracture, bond breaking | Water surface and volume tint |
| Buildings: the load on every joint, what fails and when, how the pieces fall | The stress view's colours, dust clouds, rumble and ground shake; the slow-motion replay, which plays a recording |
| Blast impulses (pressure front) | Velocity and force arrows, field and joint markers |
| Water buoyancy and drag | Bloom, glow, fog, reflections, ambient occlusion |
| Vehicles: a rigid chassis on sprung, damped wheels; tyre grip that runs out; drive, brakes, drag; the winch | Wheels, steering and suspension as drawn; engine sound; skid marks and dust |
| Ropes (they pull but never push), cannon recoil, charges | Rope sag |
| The ground, trunks and rocks, each colliding exactly as drawn | Leaves and grass, which nothing collides with; the road and paving, painted a few centimetres above the ground |
| Lake buoyancy and drag | Lake waves, sky, sun, time of day, haze, headlights |
| Player body: walking, slopes, jumping, pushing objects | Head bob, landing dip, strafe roll, sprint field of view |
| — | Ambient dust, light haze, grain, lens fringing, motion blur |

The right-hand column is decoration. Switching any of it off changes how the laboratory looks, never what an experiment does: the same experiment run on the low and high presets, or with head movement off, produces the same result.

## Measuring performance

Press **F9**, or use Settings, to run the benchmark: six fixed stages (an empty room, 150 objects settling, a large blast through them, the arena wall broken apart, the Proving Grounds, a tower block collapsing) with the average and 1% low frame rate for each. It suggests a preset, and offers the result as text to copy.

## Graphics presets

| | Low | Medium | High |
| --- | --- | --- | --- |
| Render scale / height cap | 0.7 / 900 px | 1.0 / 1080 px | 1.0 / 1440 px |
| Shadow map | 1024 | 2048 | 4096 |
| Bloom and glow | off | on | on |
| Grain and lens fringing | off | on | on |
| Ambient dust and light haze | off | reduced | full |
| Grass (Proving Grounds) | off | on | on |
| Ambient occlusion, motion blur | off | off | on |
| Shadow map redraw | every 2nd frame | every frame | every frame |

On a first visit the laboratory watches six seconds of play and drops a preset if the machine cannot hold it; it never raises one by itself. Ambient occlusion and motion blur are downloaded only when the high preset is used. Dynamic resolution (on by default) lowers the render scale when the frame rate drops, and the atmosphere thins before anything else gives way. Head movement, camera shake and dynamic resolution each have a switch in Settings, and all motion effects default to off when the system asks for reduced motion.

## Renderer

WebGL 2 is the default. Choose WebGPU in Settings (or add `?renderer=webgpu` to the URL); it falls back to WebGL 2 automatically and resets the choice if it fails.

Every start checks that the renderer is really drawing, by rendering the scene once into a small off-screen target and reading the pixels back. WebGPU that comes back blank is put back to WebGL 2 for the next start, and WebGPU that renders is recorded as verified on that machine, which is what the Settings panel then says. A renderer is never condemned on a check that could not run.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Development log](docs/DEVLOG.md)
