# Locus Web — Architecture, Performance & Support Policy

## 1. Static Architecture (Zero Backend / Zero Runtime Proxy)

Locus Web is a purely static WebGL2 + WebXR application built with **TypeScript**, **Three.js**, and **Vite**.

```text
Offline Build Pipeline (Python + Blender 5.3 + ffmpeg + Pillow)
  gallery.json (access=free)
    ∩ place-examples.json (main package only; no upcoming)
    ∩ place-redistribution.json (exact fileName/sha256/byteCount/license/evidence)
       │
       ▼  SHA-256 & ZIP envelope + provenance + restricted-marker verification
  .locusplace archive (local cache only, gitignored)
       │
       ▼  USDZ → WebP GLB + UV0/UV1 order + glass alpha conversion + Meshopt or geometry reduction
          Panoramas → 4K universal WebP + optional 8K desktop WebP
          Baked indirect layers → WebP (sRGB, decoded to linear HalfFloat RGBA16F at runtime)
          Ambient and effect clips → AAC .m4a
          Timed panorama regions → silent H.264 .mp4
          Sparse USD transforms → glTF clips, motion fields → packed GPU buffers
          Optional local SVS maps → verified sky, star and lunar textures
       │
       ▼
  Static CDN Bundle (public/cdn/ or standalone R2 bucket)
    ├── catalog.json
    ├── attributions.json
    ├── support-matrix.json
    └── assets/<stem>.<sha10>.<ext>  (Cache-Control: immutable, 1 year)
```

At runtime, the browser fetches static files directly from `./cdn/` (same-origin Cloudflare Pages) or `VITE_CDN_BASE_URL` (custom-domain Cloudflare R2 CDN). No Cloudflare Worker, server proxy, API key, or runtime secret is required.

## 2. Coordinate System & Lighting Fidelity

- **Coordinates**: Right-handed metric, `+Y` up, `-Z` forward — matching Locus Package v2 directly.
- **Seat placement**: Computed directly from exported Y-up visual bounds (`min`, `max`) + `teleport-points.json`:
  - `x = minX + anchorXZ[0] * (maxX - minX)`
  - `z = minZ + anchorXZ[1] * (maxZ - minZ)`
  - `floorY = minY + sourceFloorOffset`, `eyeY = floorY + eyeHeight`
- **View orientation**: The fixed-world camera uses the negative of the seat yaw. The View root rotates by the negative of `viewForwardYawRadians` (falling back to the first seat yaw), less `panorama.initialYawDegrees` converted to radians. Switching seats moves the visitor/XR rig inside the Room without rotating the outside View.
- **Equirectangular sky shader**: Samples directly from view-local unit direction `(dx, dy, dz)` with `u = fract(0.5 + atan(dx, -dz) / 2π)` and `v = 0.5 + asin(dy) / π`, matching Locus's `u = 0.5` forward `-Z`, `+X` east, top zenith convention with zero pole pinching or seam wrap artifacts.
- **Baked Indirect Lightmaps (`irradiance` & `radiance`)**:
  - Converter guarantees `TEXCOORD_0 = st` and `TEXCOORD_1 = LocusIndirectUV`, stripping the redundant static fallback radiance atlas from the GLB.
  - Runtime composites active luminaire group layers in linear light into a hardware-filterable `RGBA16F` (`HalfFloatType`) WebGL2 texture (`irradianceScale` preserved without 8-bit clamping) and injects `irradiance(uv1)` into Three.js PBR `indirectDiffuse`, preserving full `UV0` albedo/normal/roughness sharpness and real-time per-lamp switching.

## 3. What moves

| Layer | Rendering and interaction |
| --- | --- |
| Daylight | Views with a sun path default to a ten-minute day. Manual time, two-minute and 24-hour days remain available. Each composition aligns sunset with its opening sightline. Changing seats leaves the solar path fixed. On a procedural daylight sky, change the solar arc, find sunrise or sunset, or run a 72-second solar eclipse. The horizon mask helps frame the sun above distant terrain. |
| Night | On supported skies, choose Moon, Milky Way, Aurora or Lunar eclipse. Moon phase, sky rotation and reflected moonlight use the selected scene time. A transit has its own clock and can be paused, sought or replayed. It clears weather and stops day cycling. |
| Weather | World-space precipitation, cloud cover, mist, wet surfaces, snow dusting, rain on marked windows and procedural rain audio surround the listener. A roof survey suppresses indoor precipitation. Space and underwater Views opt out. |
| Water | Surface displacement, refracted light, rain impacts and a filtered sky reflection share a clock. The Breaking surf option creates a procedural sandbar on calibrated coastal water. A band of wet sand follows the wash. Crescent Shore uses its own reviewed Web edition. |
| Underwater | The renderer decodes packed LFM1 patches and runs the current, fish, vegetation and refracted lighting in shaders. It uses a compact mesh variant on the small profile. Surface lighting and the waterline respond to the eye crossing the waves. |
| Train | The matching Room and View come from the generated journey list. The route traverses 2,160 m in 240 seconds at 1×. The cab needle follows playback speed. Stopping the train leaves sea motion and weather active. P pauses all scene motion and leaves navigation enabled. |
| Landscapes | Midground wind uses one hinge per root. Opaque vegetation is clustered and culled in patches. The vertex shader keeps each original pivot and phase. Distant water uses sky-local geometry with a stationary secondary UV mask. Terrain is fitted around authored Room footprints, including exterior steps. Alpine Ridge accumulates wind-shaped snow on displaced terrain, shelters winter grass under roofs and extends a partial drift beneath open eaves. Its distant peaks share a weather grade with the panorama. |
| Fire and Room effects | Fuel geometry and a volumetric flame share the authored anchor. The fluid pass adapts to available GPU features. Individual lamps, lightmaps, interactive states and authored moving meshes are retained where present. |
| Doors and louvers | In Light, authored pivots carry the panels and handles through their keyframes. A reversal starts at the current transform. The rig checks clearance along each stroke and waits when a panel would cross the viewer. Walking and teleportation use the moving geometry. The rain mask updates on settling. Static contact shading excludes moving panels. |
| Snowy Alpine Ridge | Original ridge plates, spruce belts and drifts. A one-dimensional skyline texture separates the mountain from the animated sky. Falling snow, clouds and time of day remain adjustable. |
| Event Horizon | The disc uses tabulated geodesics and time-varying surface radiance. Flow and beaming can be adjusted on both flat and immersive displays. |
| Crescent Shore | The Web edition supplies original land, a surveyed bed, swash and offshore sound layers. Waves break on the graded shore. The reflection probe uses local relief and the shared sky. |
| Endless Colonnade | Four instanced templates follow 75 authored transforms. Each template shares a roof survey, contact shading and lamp circuit across its copies. Distant sections fade into the current sky. Flying and sharing use the full bounds, while seats and stairs retain the original survey. |
| Fireworks | The 78-second Grand Finale uses the native sequence of 28 cues and 105 shells. The same playhead drives the stars, water reflections and original positional effects. Nearby bursts in a volley share a report, with a bounded allowance for device output latency. Pause or scrub to inspect a moment. |
| Photographic motion | Declared video regions play as independent silent loops feathered into their still panorama. The panorama remains readable before decode, on pause and if a browser cannot start playback. |

The catalog exposes features per View. The scene picker only offers compatible sky and weather choices. A sky target can be occluded by the current architecture. Framing it can enter View-only mode. In XR the application leaves head direction under the user's control.

## 4. Runtime boundaries

Free flight crosses furniture and walls inside the exploration bounds. Floor probes recognize adjacent treads when Follow stairs is enabled. Teleport still checks for a clear landing. See [Glide](webxr-and-performance.md#glide). The desktop and immersive cameras share a metric foot position. Hiding the Room removes its roof, prop exclusions, ambient layer and terrain cutouts. Restoring the seat provides a predictable way home. The simulated world beyond the local geometry is a photographic panorama and cannot provide full translational parallax.

The browser loads a 4K panorama first and upgrades to 8K on eligible systems. A failed upgrade preserves the earlier image. Lighting uses image-based reflections, local contact shading, baked light layers and a limited set of live lights. Sun and moon directions pass through the same View-to-world transform as the water, sky and spatial audio. All assets run in one WebGL2 renderer. The viewer does not depend on a server process or native runtime.

The generated `support-matrix.json` records conversion results and remaining approximations. Low Orbit Earth uses a panorama in place of tiled orbital streaming. Event Horizon samples the approved deflection and disc intersection tables in the fragment shader. Two evolving streams share orbital phase and Doppler controls. The orbit tables are required as a set. A failed load follows the ordinary Place loading and retry path. Celestial Cloud Sea uses a procedural deck. These effects and the illustrative astronomy differ from the native simulation. External widgets and arbitrary package downloads are outside the viewer. Room music is an optional local import. A worker checks known digests and decodes the approved track. IndexedDB holds user-imported audio. Removing the music or clearing site data removes browser persistence.

## 5. Arrival and presets

The root link boards Ocean Line at the cab. `arrivalState` resolves short Scene URLs against the installed catalog and respects explicit Room or View parameters. Places shows the featured pairings first and keeps saved Scenes in a separate local list. Desktop, touch and immersive input all use the same Scene state. Locale selection and the VR quality preference stay on this browser.

Time and speed share the Sky or Ride control. With automatic Room lights the setting sun turns lights on at 0° of phase elevation and sunrise turns them off at 2°. Manual On and Off remain explicit until Auto is reselected. A shared URL omits the transient lamp state in Auto mode.

See [WebXR and performance](./webxr-and-performance.md) for profile choices, verification limits and a headset test route.
