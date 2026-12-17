# EnvironmentBuilder V2

The authoring source is an editable sector document. The Orchard Avenue example combines a Queens street under elevated rail with three enterable spaces, a grocery, a laundromat and an upstairs apartment. Compile the block into spherical splats and a separate simulation description. The read-only viewer preloads everything. Streaming policy belongs to the consumer.

## Build a sector plan

Start from [the independent gallery plan](data/gallery.json). After installing the dependencies below, choose fresh output paths and run

```sh
mkdir -p out
node tools/build.ts out/gallery data/gallery.json
node viewer/build.ts out/gallery out/gallery-viewer --profile automata
npm run dev -- out/gallery 5175 --profile snekprty
```

Open [the gallery](http://127.0.0.1:5175/) and use **Hybrid** or add `?hybrid` for the CRT/LCD display. The studio inspector's **Vertex lighting** checkbox compares the same view with the interpolated lighting on or off.

- A JSON plan defaults to `preset: "sectors"`. Its floors, walls, portals, box pieces, portable splats, cameras, weather and shadow bounds come from the plan. Omitting the file builds Orchard with its own scenery, scripted actions and light rig. Supply `--anatomy <directory>` to the scene build for a custom blueprint catalog. Pass the same flag to the dev server to watch live blueprint edits.
- Each interior gets an automatic ceiling light by default. Set `lights: []` to disable it or provide a list like the one in the gallery. X and Z offsets are measured in metres from the first polygon vertex. Y is height above the floor at that position. Colors are packed RGB integers. Radius is in metres and `coneDown` ranges from 0 to 1. The WebGL light pass supports 32 simultaneous lights.
- The build writes `vertex-light.v1.bin` with one sky visibility byte per packed vertex and a checksum covering the scene, surfaces, anatomy and samples. Both WebGL profiles apply the current sun and weather to this field. Old blocks and live anatomy edits compute the field on load. Rebuild the block after editing the plan.
- Run `node --test tests/pipeline.test.ts` to check deterministic output, changing names and coordinates, automatic and authored lamps, covered areas and baked versus live visibility.

## Build and inspect

Use Node 24 and local tarballs for the generic renderer and the portable simulation player. The authoring install pins Ink Studio at 160d39bcac8611aa61f26c2be9791e5748462cb0 for procedural soft shapes. It is used during compilation.

```sh
npm ci --ignore-scripts
npm install --no-save ../evidence/packages/automataframework-splat-0.0.1.tgz ../evidence/packages/portable-scene-player-1.0.0.tgz
npm run check
npm test
mkdir -p out
node tools/build.ts out/block
node viewer/build.ts out/block out/viewer
python3 -m http.server 8081 --bind 127.0.0.1 --directory out/viewer
```

Choose new output paths. See [inspection controls](viewer/README.md) for the sector map, walkthrough and damage test.

- Edit src/block.ts or provide a compatible JSON document after the output directory to tools/build.ts. Sector validation checks the floor and ceiling ranges, portal adjacency and reachability. The example's dressing, addresses and walkthrough rely on its named sectors.
- src/scenery and src/interiors.ts create streets, train, interiors, fittings, lettering and material details. src/pack.ts writes the hashed geometry and manifest. The neutral simulation data lives in world.json.
- Compare the generated world-trace.json with a host's streamed route, including the saved state during a falling section. The world revision can remain identical when only visual detail changes. Use the manifest fingerprint to identify the exact build.
- Known limitations include section-level failure, event storage for marks, fixed bounds for some animated scenery, five weather presets and incomplete per-resource quality levels. Device budgets require measurement in the consuming application.
