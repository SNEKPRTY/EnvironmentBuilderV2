# EnvironmentBuilder V2

EnvironmentBuilder compiles **Build-style sector plans** into walkable 3D scenes. Define rooms, elevations, openings and props in JSON. The TypeScript compiler produces textured geometry, portable spherical splats, baked vertex lighting and a separate simulation model.

| [Daylight Gallery](data/gallery.json) | [Orchard Avenue](src/block.ts) |
| --- | --- |
| ![A tiled gallery lit through two windows and an open entrance](docs/images/daylight-gallery.png) | ![Brick apartments above a grocery and laundromat on Orchard Avenue](docs/images/orchard-avenue.png) |
| A two-sector JSON example with an L-shaped atrium, terrace and two authored lights. | A 33-sector Queens block with furnished interiors, elevated rail and a scripted damage test. |

Both images are native 512 × 288 frames from the Automata viewer.

## Compile a scene

Use **Node.js 24 or newer**, npm and Git. From the repository root, run

```sh
npm ci --ignore-scripts
mkdir -p out
node tools/build.ts out/gallery data/gallery.json
```

The gallery builds with the dependencies in this repository's lockfile. Check `out/gallery/manifest.json` for the five assemblies and their resource hashes. For the full Orchard example, run `node tools/build.ts out/orchard` without a plan argument.

Choose a **new output directory** for each build. The compiler leaves existing builds intact. After editing a plan, rebuild it and point the viewer at the new directory.

## Inspect it in a browser

The viewer, type checks and full test suite require two local package archives. They are distributed separately from this repository. Set `PKG_DIR` to the directory containing both files.

```sh
PKG_DIR=../evidence/packages
npm install --no-save --ignore-scripts \
  "$PKG_DIR/automataframework-splat-0.0.1.tgz" \
  "$PKG_DIR/portable-scene-player-1.0.0.tgz"
npm run dev -- out/gallery 5175 --profile automata
```

Open [the local viewer](http://127.0.0.1:5175/). Choose **Atrium** or **Terrace**, drag to orbit, or select **Walk** and use WASD. Switch between day, dusk, night, rain and fog. **Hybrid** toggles CRT/LCD reconstruction over the native frame. Append `?hybrid` to start with it enabled.

- **Automata** is the default profile. It uses procedural materials and the Resurrect 64 palette. Its browser bundle excludes the studio renderer, texture atlases and cast.
- **SNEKPRTY** adds the studio inspector, image-generated materials, the DUEL palette and optional cast support. Run `npm run dev -- out/gallery 5175 --profile snekprty` to compare vertex lighting, surface and splat passes, and sun settings.

To export a self-contained viewer, build into another new directory and serve it over HTTP.

```sh
node viewer/build.ts out/gallery out/gallery-viewer --profile automata
python3 -m http.server 8080 --bind 127.0.0.1 --directory out/gallery-viewer
```

Open [the static export](http://127.0.0.1:8080/). See the [viewer guide](viewer/README.md) for Orchard's traversal, damage replay and actor controls.

## Author another environment

Copy [the gallery plan](data/gallery.json) and give it a new `id`. A plain JSON plan uses the `sectors` preset. Orchard's shop dressing, train, scripted events and tour are confined to its example preset.

1. **Draw sectors.** Use metres and counterclockwise `[x, z]` loops with clockwise holes. Give each sector a region, material, floor, ceiling and walkability. Use `slope` and `ceilingSlope` for inclined planes.
2. **Connect rooms.** Place portal endpoints on a shared wall. Set the walkable `start` sector and list destinations in `required`. The compiler checks geometry, clearance and reachability.
3. **Add detail.** Place box pieces with `[minX, minY, minZ, maxX, maxY, maxZ]` bounds. For detailed meshes, pass `--anatomy <directory>` to the compiler with a [blueprint catalog](data/anatomy/manifest.json). Pass the same flag to the dev server to watch blueprint edits.
4. **Set the lights.** Omit `lights` on an interior for an automatic ceiling light. Use `"lights": []` to leave it unlit by local emitters, or supply a list of lights like this one.

```json
{
  "offset": [2.3, 3.6, 4.7],
  "color": 16757867,
  "radius": 6.3,
  "intensity": 1.8,
  "coneDown": 0.4
}
```

X and Z offsets start at the sector's first vertex. Y measures height above the local floor. Color is a packed RGB integer, radius is in metres and `coneDown` ranges from 0 to 1. WebGL supports 32 simultaneous point lights.

## Build outputs

| File | Purpose |
| --- | --- |
| `world.json` | Validated sectors, portals, pieces, routes, region bounds and world revision. |
| `manifest.json` and assembly `.bin` files | Splat positions, normals, radii and colors, grouped into hashed resources. |
| `surfaces.json` | Material assignments, UVs, triangulated floors and ceilings, and walls split at openings. |
| `vertex-light.v1.bin` | One sky visibility byte per packed vertex, with a checksum covering the scene, surfaces, anatomy and samples. |
| `anatomy.bin` | Optional detailed mesh groups compiled from blueprints. |
| `world-trace.json` | Viewer export of simulation state and replay data for the selected scene. |

The WebGL viewer colors the baked visibility field using the current sun and weather. Older blocks and live anatomy edits compute visibility on load. The viewer preloads the scene. A consuming game controls streaming and simulation time.

## Verify changes

```sh
npm run check
npm test
node --test tests/pipeline.test.ts
```

The [pipeline tests](tests/pipeline.test.ts) also run in the full suite. They move and rename a scene, verify deterministic output, check rain and skylight through a roof opening, and compare baked lighting with live sampling.

The authoring toolkit uses a pinned revision of [Ink Studio](https://github.com/siliconjungle/shapeshift-labs-ink-studio/tree/160d39bcac8611aa61f26c2be9791e5748462cb0). The [sector schema](src/sectors.ts), [surface compiler](src/surfaces.ts) and [lighting sampler](src/render/gl/vertex-light.ts) are the main entry points for extending the pipeline.
