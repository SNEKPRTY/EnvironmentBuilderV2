# Orchard Avenue inspection

Use Node 24 with the repository dependencies and local builds of `@portable-scene/player` and `@automataframework/splat` installed. Choose new output directories for both commands.

```sh
mkdir -p out
node tools/build.ts out/block
node viewer/build.ts out/block out/review
python3 -m http.server 8080 --bind 127.0.0.1 --directory out/review
```

Open `http://127.0.0.1:8080/`. The viewer verifies the manifest, world revision and resource hashes, then preloads the complete splat scene. The local server is only for delivering static files.

- Select a camera or a sector on the map. The level switch changes the map layer. Drag to orbit, scroll to zoom and use **Recenter** to restore the preset.
- Choose **Walk**, focus the view and use WASD to step. Drag or use the arrow keys to turn. **Open doors** allows the inspection camera into the shops. The camera uses the same support and sweep queries as the player.
- Select day, dusk, rain or fog. **Pause** holds simulation time while inspecting another view.
- **Run damage test** follows the window, canopy support and service partition. Compare the highlighted entrance and route before and after the partition opens. **Reset scene** restores the intact block. Inspection never edits the sector document.

The separate `world-trace.json` file records an automated crossing with a temporary obstruction. It includes the exact manifest fingerprint, actor interval, interrupted state, ordered actions, per-frame state hashes, contacts, changed bounds and final state. Use this file to compare an independent streaming replay with preloaded state. The viewer uses the CPU reference renderer at 512 × 288. It does not measure physical device performance.
