# EnvironmentBuilder V2 • A procedural Queens block from editable sectors

**Draft for joint review · December 12, 2026 · Spec 2 of 3 · Private**

## The result

An author moves a wall in a BUILD-inspired map, raises the shop floor, changes the depth of an awning and rebuilds. The doorway, step, awning brackets, light spill and sidewalk clearance all agree. A placed grocery display remains attached to its chosen wall. A character can walk from under the elevated train into the store, climb to an apartment and look back out at the same street. A damaged section can open a route. A scripted return finds that route and the marks left behind. The viewer has inspection controls only.

The deliverable is the refactored environment authoring tool, its read-only map and 3D viewer, a tested full block, procedural generation and damage recipes, and portable output for an independent player. FigureBuilder V2 comes first. The Framework loader, streaming, rendering and integrated live scene follow in spec 3. All three specs will be reviewed together before implementation.

### Owner decisions

- Author with scripts and editable data. Start with connected sectors, turn the blockout into a splat scene, and retain the sector source for every subsequent edit. Both views inspect the same revision. No visual map editing workflow is required.
- The first proof is a full fictional block in a culturally vibrant, lower-income part of Queens, New York. Feature multilingual storefronts, small businesses and elevated rail. The three detailed interiors are a corner grocery, a laundromat and an upstairs apartment. Use convincing exterior depth elsewhere.
- Generate geometry, props, materials, text surfaces, weather effects and damage procedurally. Draw visible 3D content exclusively as splats. Use Ink Studio and draw on Anatomy's approach to functional detail.
- Support breakable surfaces, structural sections, new routes and local collapses. Preserve every gameplay change and persistent mark. Bound short-lived particles and settling debris.
- **AutomataFramework owns streaming.** EnvironmentBuilder can generate, validate and inspect the entire block locally. It describes spatial relationships and dependencies. It makes no runtime decisions about loading, eviction, prefetch or residency.

## Approaches considered

| Approach | Implications | Decision |
|---|---|---|
| Hand-detail one room before extending to a street | Cheap way to test materials, but postpones portals, block scale, elevations and real street sightlines. | Keep rooms as test fixtures only. |
| Generate a complete sector block and refine selected interiors | Tests street composition and continuous traversal early. Stable sector identities preserve edits through repeated generation. | Owner's choice. Scripts and data control the build. |
| Make every facade fully enterable with an in-world editor | Maximizes exploration and direct manipulation. Adds many interiors and an editing application before the basic pipeline is proven. | Outside this proof. |

**First scene proposal.** Model a complete perimeter with four corners, two long frontages, short cross streets, a service passage and a rear courtyard. Put two elevated track spans along one frontage. A moving train can be a simple timed splat assembly with a passing shadow and spatial audio cue. The apartment above a shop shares a real stair and landing. This is a fictional place, with original business names and authored sign copy. Exact dimensions, season and storefront names are creative choices for the implementation team. Keep the geography and three interiors stable across the two visual families.

## Starting evidence

The original project is retired, but its code is a useful behavior reference. The inspected checkout is `EnvironmentBuilder` at `1eb60f9`. Its `src/lib/figure.ts` reaches into a pinned FigureBuilder submodule for rasterization, palettes, geometry, joints and math. That arrangement cannot serve the new boundary.

| Existing evidence | What V2 must preserve or change |
|---|---|
| `src/features/world/{types,sectors,map,generate}.ts` | Preserve sector plans, slopes, openings, placed objects, map variants and seedable generation. Replace the smallest-containing-polygon floor query with a three-dimensional support query, including explicit no-hit results. |
| `src/features/world/dress.ts`, `docs/dressing.md` | Keep purpose-driven kits, placement rules, densities, door clearance, clutter, pins and removals. Derive random streams and IDs from stable authoring keys so array reordering cannot change unrelated rooms. |
| `src/features/stage/{state,runtime,camera}.ts`, `docs/camera-and-state.md` | Retain lamp, grade, time, door, attached light and prop tracks. Preserve first-person, diorama and overhead inspection, camera follow, focus, shake, cuts, dips and dissolves. Use the Phase 1 clock and directing data. Remove camera-dependent door state. |
| `docs/lighting.md`, `docs/gpu.md` | Preserve readability checks, world lighting, atmosphere and silhouette controls. The original GPU harness checks unlit albedo. Audit the final lit splat image, including actors and effects. |
| `src/features/photo` and the legacy painter | Retire photo ingestion, baked sprite figures and the old display path. Translate physical scale, alignment, pattern placement and wear into procedural material parameters. Flag unmatched old materials for an author decision. |

Record a disposition against each original public capability, including export and diagnostic commands. Use fixtures for an original interior, exterior, generated apartment and block. Conversion reads source data without overwriting it, reports unmapped IDs and features, and preserves dimensions, placement, direction and meaningful state. The V1 map convention uses two planar coordinates and height. Test conversion to metres, Y up, +Z forward and radians with asymmetric geometry and four cardinal headings. Keep legacy fixtures outside distributable examples.

### Upstream techniques to use

Use [Ink Studio at 160d39bc](https://github.com/siliconjungle/shapeshift-labs-ink-studio/tree/160d39bc) as an independently pinned build dependency with its MIT notice. The review copy under `FigureBuilderV2-review/vendor/ink-studio` is evidence, never a required sibling path. Start from retained authoring, solids, materials, separate movable assemblies, localized rebakes and progressive fracture. Keep a portable representation for the consumer.

[Anatomy at 1482e84](https://github.com/wheresryan22/anatomy/tree/1482e8469b0a9e0d8cc18ea2740a01423d29ae80) illustrates how to inventory working parts, model their actual dimensions and inspect connections from every angle. Use the method for the washer, awning, transit supports and storefront details. Every visible moving part must have a real pivot or guide, clearance and a reason to move. Inspect joins up close and in motion. Use original procedures and splats throughout. No copied illustrations, diagrams or imported scene meshes.

**Evidence from this workspace.** The original environment suite had one timeout in its grime and rain check. The same test passed in isolation. Twenty-eight targeted Ink Studio checks passed across authoring chunks, the chunk scheduler, progressive fracture, streamed splat edits, visual consequences and sleeping simulation state. These establish available primitives only. The V2 block, mobile budget and integrated streaming still need implementation and testing.

## Authoring and generation

### Sector document

Use a versioned, human-readable document. Scripts may produce it. A data file cannot execute arbitrary code. The authoritative source records map ID, seed, coordinate convention, material and kit references, landmarks, sector loops, openings, elevations, lights, placements and links. Generated caches are disposable.

- Give vertices, directed wall segments, floor and ceiling planes, portals, props, supports and receivers stable IDs. Distinguish stacked rooms by height and explicit connectivity. Support shared boundaries, holes, columns, stairs, ramps, window openings, visible recesses and overhangs. The rail bed may overlap street coordinates at another elevation.
- Validate winding, self-intersections, zero-area loops, missing endpoints, impossible heights and disconnected openings before baking. Split shared spans at T junctions, match portals in both directions and validate floor, ceiling, step and head clearances through each opening. Reject an intact revision if any required interior or route is unreachable. Test intentional damage separately against its expected change in connectivity. Return source IDs, values and a repair suggestion. An invalid rebuild leaves the last valid revision intact.
- Keep authored overrides separate from generator output. A moved object can stay fixed in world space or attached to a named surface in local coordinates. A removed generated object stays removed. If a host surface disappears, report the orphan rather than silently attaching it elsewhere. Reordering sectors, changing worker counts or adding a different shop must leave unrelated output unchanged.
- Preserve distinct authoring, physical and drawing data. The sector document generates analytic solids, openings and surface profiles. It also generates collision proxies, walkable links, placement anchors, visibility bounds, support relationships and multiple splat densities. Never infer a solid floor from the visible point density. A presentation cutaway leaves shelter, shadows, support and collision intact.

### From gray blockout to finished splats

1. Compile sectors to architectural surfaces and openings. Offer a neutral low-detail splat inspection bake. Verify distances and the actor route before dressing.
2. Build repeated assemblies from editable dimensions and named attachments. Add framing, masonry courses, window reveals, trim, conduits, sidewalk joins and supports. Generate interior faces where a change can expose them. Bake fixed surfaces separately from anything that moves or breaks.
3. Apply seeded procedural materials in local or world coordinates appropriate to the surface. Preserve physical pattern scale, edge continuity and material identity at all detail levels. Generate lettering from authored strokes or licensed procedural glyph outlines, with language and fallback validation. Never ingest a street photograph or a bitmap sign as a shortcut.
4. Place kit instances using clearance volumes, open-door sweeps, access routes, reach heights and real supporting surfaces. Give doors, washers, hanging signs and other interactive assemblies changeable state. Provide from-scratch examples of a reusable prop, material and kit. A script can create, edit, duplicate, pin, remove, regenerate and reload each one.
5. Bake deterministic splat groups with material, placement, parent, region, bounds and level information. Keep attachment and damage references stable between levels. Rebuild the smallest affected dependency set when an input changes. Verify every incremental output against a clean build, including seams, derived collision and lighting.
6. Publish the whole revision atomically after validation. Keep source, generated data, provenance records and public exports separate. A failed job or late result cannot replace a newer revision.

**Viewer.** The read-only map shows sector numbers or names, opening direction, elevations, floor layers, occupancy, walkability, route failures and selected bounds. Select the same ID in 3D. Offer first person, orbit, overhead, cutaway and shot playback. Inspect detail levels, material IDs, light influence, collision, constraints, support connections, changed surfaces and per-region memory. Temporary preview controls may vary weather, time or events without editing source. Replay the same scenario from a command with no browser.

## Designing the block

A working street should convey daily life through people's use of it. Build original businesses, translated or reviewed multilingual signs, community notices, delivery schedules, planted windows, carts, bus stops, repairs and personal choices. Vary maintenance and age from one property to another. Show economic constraints through shared spaces, reused fixtures and adaptations. Keep destruction in a separate scenario so the everyday block can stand on its own. Avoid treating damage, litter or any one culture as shorthand for income.

| Place | Functional detail and acceptance shot |
|---|---|
| Corner grocery | A corner sightline through two windows, awning, crates, stocked shelving, a checkout, refrigerator doors and warm interior light. Follow an actor past the display, open a door and check nested reflections, clearance and contact. |
| Laundromat | Rows of machines with aligned housings, hinges, seals, drums and indicators. One cycle drives a linked door lock, drum motion, light, sound cue and final release. Inspect the same cycle through the window and from inside. |
| Upstairs apartment | Connect the stair, landing, apartment door, living space and street-facing window. Follow the actor up the stair and back. Look down at the original storefront and track the moving train shadow across rooms. |
| Public street and back route | Vary shopfront depth, rail columns, curb ramps, fire escapes, lighting, original notices and pedestrian activity. Closed facades have depth and readable entrances. Mark accessible doors consistently. Avoid accidental empty worlds behind breakable surfaces. |

Use the same scale and layout rules for both families with separate material, prop and lettering catalogs. The private SNEKPRTY treatment uses the Phase 1 Pixel close and KOF far choices. Use one art grid per camera, including the street behind actors. Automata gets independently authored Japanese handheld-era visual treatment using Resurrect 64. Keep the location recognizably Queens across both treatments. Check palette at native resolution before presentation scaling.

## Interaction, damage and continuity

**Ownership.** Define mechanics in portable game data for the independently distributable game-side player. The builder's test host exercises that data locally. A game can run the same behavior with the private tools absent. The game owns authoritative time, changes to the world, persistence and gameplay events. Rendering consumes a committed revision. No state transition depends on which camera or detail level happens to be active.

### Physical queries and linked parts

Provide three-dimensional floor and ceiling queries, sweeps, support and obstruction tests, line of sight, attachment transforms and tagged traversal links. A result includes the surface ID, point, normal, material, supporting transform and revision, or an explicit miss. Distinguish the apartment, rail deck, sidewalk and ground under an overhang. Match the character runtime's ground and reach conventions. Slopes, stairs, different body heights and a door in motion must work before decorating a route. Distinguish a true miss from pending data. Keep simulation dependencies independent of visual detail. Identify support, collision, navigation, sockets and shared state required across each boundary. While a dependency is missing, defer that simulation step. Never allow an actor to walk through an unavailable collider.

Drive every mechanism from one named state. The laundromat door, lock, lamp and drum read the same cycle time. A person in the door's sweep interrupts closing without clipping. A carried object or light uses a world socket by stable ID. Remove or transfer the object exactly once. Verify visual state, contact, traversal, occlusion, light and sound all reflect the same revision after a skip or rewind.

### Procedural damage

Generate material-dependent damage and closed fragments for breakable surfaces and structural sections. Record the part, region, event ID, seed, tick, affected local coordinates and prior revision. A repeated event is idempotent. Surface changes may alter appearance alone. A physical opening must update collision, visibility, local lighting, weather exposure and navigation together. Proposed first implementation accepts a local point anywhere on a designated section. Generate a seeded cell and connection layout per section at build time. At runtime, map the point to the affected cells, resolve which connections yield and assemble the released groups. Two points in different regions must produce different affected areas. This bounds the mobile cost while preserving a procedural response.

Use connected groups and authored support constraints to limit failure to the modeled area. Generate fracture candidates from the procedural geometry and material recipe. Ink Studio's progressive fracture implementation supports closed convex hosts and bounded site counts. Decompose large assemblies into validated sections. Keep moving groups and static splats distinct so detachment cannot leave baked copies or permanent holes in neighboring intact surfaces. Recompute bounds for moved parts. Track displaced pieces by stable lineage. Generate newly exposed edges and interiors. Entire city simulation, arbitrary destruction of every facade and unrestricted structural cascades are outside this first block.

**Proof scenario.** In a separate test take, a brittle storefront panel cracks, a partition opens a route into the service passage, and loss of a supporting connection causes a local canopy section to settle. Include an intact adjacent bay. Test a second location and seed so the result cannot be a single prerecorded animation. An opening only becomes traversable when the actor clears the actual remaining shape. A piece obstructing the route stays represented in collision. Check actors nearby, missing receiving surfaces, interrupted motion and simultaneous events across region boundaries. On actor contact, stop the blocking piece at the first safe swept position, emit one contact for the game and resume settling when clear. Do not trap or teleport an actor. The host decides any gameplay consequences. The test host checks the contact and safe movement only.

- Persist each gameplay-affecting change and mark, the support state, ownership and settled blocking pieces. Preserve local marks with moving and separated surfaces. Give a removed surface an explicit disposition for its marks. Never project a previous mark onto a newly unrelated wall.
- Bound dust, transient particles and cosmetic fragments by time, count and memory. Cosmetic motion may settle to compact records or expire. A resource limit cannot delete a gameplay obstruction or erase a durable change. Record any reduction.
- Save while a part is moving. Reload and replay from a checkpoint to the requested tick. Verify the same support, navigation, transforms, materials and event count as uninterrupted playback. Leave the block, recreate the local scene from source and its change records, and verify it again. The actual unload and reload test happens through Framework streaming in Phase 3.
- Pin saves to the world revision. Preserve compatible changes across a rebuild by matching stable IDs and converting local anchors. Require an explicit remap for split or removed hosts. Refuse incompatible restores with a list of conflicts, preserving the old save and source. Never silently forget a mark or resurrect a deleted obstruction.
- Require identical gameplay outcomes, event order, IDs, connectivity and persistent records in the builder and independent player. Compare quantized canonical state on a fixed clock. Compare physical endpoints to within a proposed 1 cm and 1 degree where rounding can differ across hardware. No tolerance permits a different walkable route or contradictory contact. Cosmetic dust may vary by device.

### Lighting, weather and camera

Retain lamp types, animated signs, time of day, moving light sources, contact shadows, fog, reflections, rain, wetness and art-directed color grading. Generate atmospheric effects procedurally. Cover an overhang, window, enclosed apartment, passing train shadow and a transition from daylight to lit storefronts. An open door changes light spill. A removed roof section changes shelter. Light direction stays in world space across camera changes. Keep deliberate view-relative highlights in the visual treatment. Test underlit faces and silhouette separation against signage and rail columns using final images and per-actor visibility masks.

Reuse the 60 Hz simulation clock, rational shot timing and 24 fps delivery convention from FigureBuilder. Shot keys have local time. State and actors use the common scene time. Both cameras in a transition consume one committed snapshot. Test orbit, first person, cutaway, top-down, tracking, close focus, cut, dip and dissolve. A camera crossing the doorway cannot open it. A seek cannot trigger another wash cycle or duplicate a mark. Keep action and collision timing invariant under dropped frames, detail changes and a switch between realtime and offline rendering.

## What crosses into Automata

| Artifact or behavior | EnvironmentBuilder owns | Game owns | AutomataFramework owns |
|---|---|---|---|
| Blockout and style | Editable sectors, kits, SDF solids, procedural rules, artist overrides and private catalogs | Choice of released environment and presentation | No map editor or knowledge of the generator |
| Draw data | Bake splats and variants with stable IDs, transforms, bounds, dependencies, detail tiers and hashes | Pick time, camera, visible state and game-driven updates | General loader, resource lifetime, streaming, generic updates and splat rendering |
| World behavior | Define connections, pivots, breakable regions, material responses, support and collision data | Evaluate interactions, query the world, resolve routes and record changes | Generic resources and spatial operations independent of place or game |
| Return visit | Supply reproducible base content and stable references for changes | Save and reconcile gameplay deltas, marks and events | Restore required data, apply supplied updates and retire obsolete resources without flicker |
| Publication | Export only selected, cleared assets and portable definitions | Own game-specific content rules | Validate technical compatibility for any producer |

**Phase 1 dependency.** Reuse the character fixture's coordinate system, clock, sampled poses, sockets, ground query shape, event IDs, light convention, shared-depth presentation and independent test player. Compile sectors and procedural surfaces inside the builder. Supply compiled cells, proxies, anchors, links and portable behavior definitions to the existing game-side player. Extend that player with world queries, linked state and damage evaluation. No sector compiler or authoring toolkit enters the game. Test complete, preloaded buffers in that player. Rerun the versioned character and ground fixtures without changes. Keep production loading, runtime streaming and splat drawing in AutomataFramework in Phase 3. The spike will run automatically, with no player-controlled traversal. Prove streaming and persistence with an automated route. If a required contract is missing, record the gap against its owner and use an explicit test fixture for independent checks. A fixture cannot establish integration success.

Emit a complete local package with addressable regions, including shared assets, dependencies, cross-boundary owners, bounds, byte sizes and content hashes. Support independent retrieval of a region without embedding a loading policy. A region need not be a sector. A storefront and its interior can be separate, while a train span can cross several sectors. Resolve references by ID. A clean consumer must read representative output using the common contract, with no call to a builder. Authoring-time incremental rebuilds and offline choice of detail tiers stay here. Fetch priority, working set limits, cancellation, cache replacement, loading ahead of travel, worker scheduling for runtime reads and residency diagnostics all stay in AutomataFramework.

**Handoff to Phase 3.** Supply a preloaded reference run crossing a region boundary during a local collapse. Include a moving obstruction, two instances sharing one base, one persistent mark, a changed route and a second change before the first region is next drawn. Record the immutable package hash, ordered host revisions and ticks, contacts, state hashes, expected bounds and first visible revision. Verify that a tier change affects neither instance identity nor the other copy. Exclude cosmetic dust and camera state from authoritative comparisons. The Framework repeats this case with real eviction and delayed reads.

Official Automata packages use independent assets, no SNEKPRTY painter or source recipes and no mature content. Verify this in packaging. A private game can supply its own surface changes through the same generic operations. Never bundle the builder, source models, old photo pipeline, editing history or private test captures in an official pack.

## Acceptance and audit

| Check | Required evidence |
|---|---|
| Edit and regeneration | Start with the sector map, rebuild twice from clean inputs and compare hashes. Move a wall, reassign a shop kit, raise a floor, change signage, pin and remove props. Show the changed dependency set, undo by restoring source, and verify unrelated stable IDs. Demonstrate malformed input leaves the working scene intact. |
| Block walk | Use a scripted actor to walk the full perimeter, cross the service passage, enter all three interiors, climb stairs and return. Show a continuous traversal and a connected shot sequence under the tracks. Include alternate views, different times and rain. Show support IDs, clearance, lighting continuity and camera obstruction results. |
| Cast and close-ups | Use the Phase 1 actors in both styles. Stage an eye-level dialogue and a hand close-up. Prove depth through doorways, shelves, hands and moving glass. Check the same scene in the local viewer, offline render and clean consumer. |
| Damage and return | Record before, during, after, replayed and restored states for the panel, passage and canopy. Show the changed route, unchanged neighbor, retained marks, stable identities, repeated-event protection and bounded temporary debris. |
| Portability | Validate a complete package, missing or malformed regions, invalid cross-region references and changes that cross boundaries. Run without private dependencies. Compare matched outputs, shadows, navigation and event state. Reserve actual streaming verification for Phase 3. |
| Performance | Record regional and total bake times, bytes and splat counts by density, peak memory and update costs. Run the Phase 1 twelve-visible-actor test on representative preloaded areas at 30 fps on Galaxy S25 and iPad mini A17 Pro. Include street, interiors, a damage burst and return to steady state. Measure the complete streamed journey in Phase 3. |

Use the same test procedure as the character work, including three timed runs and a sustained loop, frame intervals, memory, missed frames and post-warmup behavior. Preserve twelve moving splat actors in the crowd shot. Do not reduce the cast, remove an interior or hide a broken seam to pass. Use native images and slowed motion to catch level transitions and flicker. An unavailable phone, tablet or audio service remains unverified. A desktop timing cannot certify a phone.

**Plan → Execute → Audit.** Establish each requirement, expected evidence and recovery path, work locally with independent subagents and tests, then audit against the acceptance cases. Repair failures and repeat. Keep the last passing source and evidence. Normally pause at each milestone for owner review. Only the current overnight run may continue across milestones without waiting. Log unavailable external checks and continue independent work. For this run, consolidate the evidence in one morning report, then resume normal reviews. Use the authorized ElevenLabs and fal.ai audio workflow for environmental cues. No publication or change to saved repository selection is implied.

**Discretion.** The author may choose module structure, data encodings compatible with the shared contract, packing density, local cache strategy, fixture dimensions, names, street dressing and shot timing. Preserve the owner's neighborhood choice, sector workflow, three interiors, procedural splats, persistent structural changes, visual separation and Framework ownership of streaming.
