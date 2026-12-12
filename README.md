# EnvironmentBuilder V2

The authoring source is an editable sector document. The Orchard Avenue example combines a Queens street under elevated rail with three enterable spaces, a grocery, a laundromat and an upstairs apartment. Compile the block into spherical splats and a separate simulation description. The read-only viewer preloads everything. Streaming policy belongs to the consumer.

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
- Known limitations include section-level failure, event storage for marks, fixed bounds for some animated scenery, four weather presets and incomplete per-resource quality levels. Device budgets require measurement in the consuming application.
