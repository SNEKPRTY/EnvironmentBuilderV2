# Orchard Avenue inspection

Follow the [installation steps](../README.md#inspect-it-in-a-browser) for the compiler and both viewer packages. Choose new output directories for both commands.

```sh
mkdir -p out
node tools/build.ts out/block
node viewer/build.ts out/block out/review
python3 -m http.server 8080 --bind 127.0.0.1 --directory out/review
```

Open `http://127.0.0.1:8080/`. The viewer verifies the manifest, world revision and resource hashes, then preloads the complete splat scene. The local server is only for delivering static files.

- Select a camera or a sector on the map. The level switch changes the map layer. Drag to orbit, scroll to zoom and use **Recenter** to restore the preset.
- Choose **Walk**, focus the view and use WASD to step. Drag or use the arrow keys to turn. **Open doors** allows the inspection camera into the shops. The camera uses the same support and sweep queries as the player.
- Select day, dusk, night, rain or fog. **Hybrid** toggles the CRT/LCD display. **Pause** holds simulation time while inspecting another view.
- **Run damage test** follows the window, canopy support and service partition. Compare the highlighted entrance and route before and after the partition opens. **Reset scene** restores the intact block. **Restore damage** pauses on the marked canopy from the last completed run, even after a reset. The snapshot lives in this tab until reload. Inspection never edits the sector document.

The viewer rebuilds local scratches from the event journal and moves them with the host, including a falling canopy or a fragment. A removed section takes its scratches with it as the fragments fade. Seeded glass, timber, chips and dust are cosmetic, expire within 120 ticks and never alter support or traversal.

The separate `world-trace.json` file records an automated crossing with a temporary obstruction. It includes the exact manifest fingerprint, actor interval, interrupted state, ordered actions, per-frame state hashes, contacts, changed bounds and final state. Use this file to compare an independent streaming replay with preloaded state. The viewer uses WebGL2 where available and falls back to the CPU renderer. The simulation clock runs at 60 Hz independently of the display frame rate.

### Optional actor for scale

Pass the directory of a clothed neutral pair as the third argument to include a standing reference on the sidewalk.

```sh
node viewer/build.ts out/block out/review-with-actor out/neutral-pair
```

The builder validates both resources and rigs, checks Resurrect 64 colors and clothing regions, then embeds a single rig and a one-resource manifest in the viewer. It copies only the second actor's verified splat buffer as `scene/scale.bin`. The checks use the neutral export's region tags and coverage conventions. Review the actual appearance before distribution. No speech, behavior file or extra assets are copied.

**Actor** shows the reference at its exported height. Pause and toggle it to compare the same moment with and without the figure. The pose uses the simulation clock and sidewalk support. The reference shares scene lighting and depth while leaving movement, door operation, damage and replay unchanged.
