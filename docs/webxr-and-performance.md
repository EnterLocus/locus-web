# Locus Web in a headset

Use a secure origin and a browser that offers an immersive VR session. The flat WebGL2 viewer also works without WebXR. A phone or desktop session cannot establish headset tracking quality, stereo comfort, or thermal performance. The 72 Hz target corresponds to 13.89 ms per presented frame.

## Enter, move and return

Set VR quality under **Settings → VR quality** before starting a session. The value is saved on this browser. A link can override it with `quality=smooth`, `quality=balanced` or `quality=detail`.

| Preset | Requested framebuffer scale | Requested fixed foveation |
| --- | ---: | ---: |
| Smooth | 0.78 | 1.00 |
| Balanced | 0.90 | 0.80 |
| Detail | 1.00 | 0.00 |

The browser determines the effective framebuffer and whether it supports foveation. The renderer sets the scale before attaching a session. A browser can accept a change in foveation during a session. A requested change to the framebuffer size takes effect on the next entry.

**Smooth** and **Balanced** also use [dynamic viewports](https://www.w3.org/TR/webxr/#dom-xrview-requestviewportscale) where supported. A sustained cadence shortfall or a lower runtime recommendation can request 92%, 84% or 76% of the session viewport in both eyes. A final 68% step is reserved for either a lower runtime recommendation or two more sampling windows at 76% with over 20% late frames in each. All steps are relative to the framebuffer size above. Both eyes use the more conservative recommendation. The viewer waits about nine steady seconds before asking for the next sharper step and backs off after a failed recovery. Loading and interruptions reset the measurement window. Detail uses the fixed size throughout. The browser can ignore or clamp the requests. The diagnostic field `xrRequestedScale` records the request only.

- Use the left stick to start along your current heading and the right stick to snap by 22.5°. Looking around during travel does not steer. The right stick’s vertical axis changes altitude. A single right-hand controller combines forward and reverse travel with snap turns. A lone left stick preserves strafing. Push forward while looking up or down to climb or descend with just one stick. The first 12° either way keep the flight level. Press the stick to return to the seat.
- The first spatial bar stays visible until acted on. It links to Places, Seat, Light, Sky and Controls. On the train it also offers Ride. Press A or X to open the menu. If you turn away, the shortcut brings the panel back in front of you and leaves your heading alone. Touch uses B or Y to go back. Index uses A and B on both controllers. A trigger-only wand can summon the panel with the trigger.
- Point and press the trigger or pinch with a tracked hand. A gaze pointer uses look and pinch. Aiming in the menu suspends stick travel. A controller button alone never cycles Rooms or Views. A lost controller ray cannot select the card under your gaze. After a controller reconnects, release a held button before pressing it again.
- **Explore → Teleport** enables the aiming arc. Point at a clear landing spot on the same floor. Confirm with the aiming hand. The path and foot clearance account for the Room's geometry. A dashed segment indicates occlusion. Aim away to cancel.
- **Explore → Move** offers six directions. Choose a step of 25 cm, 75 cm or 2 m. Each press moves once along the panel axes. The heading stays fixed. Use **Back to seat** to return.
- Ending a session restores the flat camera and retains the chosen direction. The browser can fall back from `local-floor` to `local`. Use the headset system controls to leave VR if tracking is unavailable.

### Glide

Open **Controls → Glide** while immersed or **Settings → Glide** on the flat screen. The browser saves these choices. Flight works throughout the Room and in the landscape alone. Walls and furniture do not stop flight. **Follow stairs** adjusts the floor reference near connected steps. Raising yourself leaves you in control of altitude. **Back to seat** restores the seat height. A held new direction steers in 15° steps. A reversal stops and starts in the new direction directly. **Locked** holds the first course until you release. Turning your head still looks freely. A right-stick turn changes the view without changing travel.

The continuous speeds are 0.30, 0.80 and 1.80 m/s at full input. Fast is the initial pace. Existing stored choices take precedence. In Steps, the horizontal increments are 35, 65 and 110 cm. The smaller vertical increments are 25, 45 and 75 cm. Releasing stops travel. Peripheral shading follows motion with a short dip for a turn. It is centred separately for each eye. Reduced motion selects Steps on first use. Explore's directional buttons work independently of these increments.

### Device controls

- In Safari on Vision Pro, look at an item and pinch. The target comes from the start of the [transient pointer](https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/). A cancelled selection does nothing. A short pinch away from a button opens the panel. With a usable grip pose, pinch in open space and push or pull to glide. Slide sideways to turn once, then relax the hand to rearm. Lift or lower in flight. The panel still offers Teleport and Move when the browser does not provide grip positions.
- A Windows browser needs an immersive session from its active OpenXR runtime. With SteamVR running, confirm that the headset is connected and recognized before opening **VR**. On Windows, the flat viewer waits for the VR button before it contacts WebXR. Even a support query can launch SteamVR. If the headset was offline, connect it and press VR again. The site does not switch runtimes. The [Index](https://github.com/immersive-web/webxr-input-profiles/blob/main/packages/registry/profiles/valve/valve-index.json) opener is A on either hand. For a [Vive wand](https://github.com/immersive-web/webxr-input-profiles/blob/main/packages/registry/profiles/htc/htc-vive.json) use the trigger for the panel and press the trackpad to move or turn. Merely touching the pad does nothing. Use Places to change Rooms or Views.
- If the tracking origin resets, the rig preserves the last horizontal eye position and heading at the first valid new pose. The physical floor still determines standing height. A held stick must return to neutral. Choose **Back to seat** to move back deliberately.

## Rendering and input

`WebXRSessionManager` owns the session and input lifecycle. The rig resolves the eye midpoint and head direction before moving the user or sky. Turns pivot around that midpoint. The static Room remains in world space and the sky follows the head without acquiring translational scenery parallax. `SpatialMenu` draws in stereo without relying on a DOM overlay. In-world movement remains distinct from physical head tracking.

A radial stick dead zone of 0.25 filters drift. Snap turns use an activation threshold of 0.65 and a 0.50 s cooldown. Button edges follow the source across reordering. The controls panel adapts to a single remote, a pair of sticks, hands and transient pointers. Five target rays allow hands and gaze to coexist with both controllers. When another device sleeps and a held stick would change roles, release it to neutral before moving again. The same guard applies on leaving the menu or a system overlay. Input slots are cleared on disconnect and session exit. The menu uses thumbnail pages and retains a bounded set of images.

The sky renders after opaque Room geometry at the far clip depth, independent of the runtime's far plane. At initialization, test both regular and layered floating-point render attachments. Where half-float filtering cannot render a complete environment, use linear RGBA8 for the environment and its blur targets. If the separate illumination image fails to load, derive lighting from the panorama. This preserves furniture shading without forcing a single brightness onto all devices.

Clear glazing measures connected panels separately even when an exporter packed several railings into a single mesh. The cut edge uses the width of a pixel in the material to limit shimmer. Curved rain carriers are left on their authored coordinates.
Cached lightmaps are recomposed on lighting-group changes. The reef uses both eyes for visibility and a compact mesh path for constrained devices. Landscape batches preserve each plant pivot, and heavy batches split into smaller cells to limit off-screen triangles. Route playback, water and weather share the simulation clock but stopping the journey leaves environmental motion running.

The painted Ocean Line coast follows the time of day. Windows, the turning lighthouse lens, the beam on the rails and the sea reflections have separate light masks. Water transparency along the track is independent of the distant seabed fade. Mesh export retains both visible sides of the etched transom, curtains and thin fittings. Selected solids cull back faces for the eye but keep two-sided shadows. The cab's optional initial pitch frames the instruments on flat screens. Entering VR always leaves pitch to tracking.

## Entering a space on a slow connection

Room and midground model transfers start together. Each model is parsed only when its stage needs it. Completion of a download does not commit a scene. The current seat and landscape remain visible until both stages are ready. First entry shows the two catalog thumbnails and the transferred model bytes. During immersive switches a small, world-anchored strip appears after a short delay.

Static Rooms over 12 MiB and large route midgrounds use meshopt. Room export keeps both UV channels in mesh coordinates, including coordinates referenced only by lighting shaders, and checks that per-node material and instrumentation bindings survive packing. The complete texture payload is preserved.

For GLBs of at least 6 MiB that shrink by at least 10%, the static build includes optional `gzipParts` in the corresponding Room or midground manifest. Concatenating the ordered parts and decompressing yields the original GLB exactly. The client requests at most two parts per model at a time, leaving capacity for the environment. No server-side compression or Range requests are required. Older catalogs, browsers without gzip streams, and failed part transfers use the canonical GLB. The current Ocean Line pair transfers 23.4 MB of models (previously 28.6 MB with gzip only and 46.7 MB before transfer compression). Textures outside the GLB and audio are additional.

Flexible motion fields use the same optional compression per profile. Consecutive LFM batches retain their original alignment, order and coefficients. The room and field start together, report a combined byte count and cancel together on a new selection. The daytime Sunvault link with Cloud Promenade Terrace transferred 20.7 MB instead of 34.3 MB in desktop Chrome. At a fixed 675 kB/s and 80 ms latency it reached the first rendered frame in 31.9 s compared to 52 s in the previous build. Cold network timings vary.

Daytime arrivals defer the shared stellar, lunar and galactic surveys. Night links request the maps immediately and can enter without waiting for them. During a cycle, the sky starts fetching detail above the local horizon. A jump into night shows the lunar silhouette immediately and blends in the terrain and stars as the maps arrive. Each texture stays shared between the eyes and subsequent Views.

Sky details and desktop 8K panoramas decode in a worker where supported. One decoder works at a time to keep peak storage down and avoid stalled concurrent decodes. A short canvas limits extra storage during the vertical flip. A decoder timeout retries the downloaded bytes using the bitmap path. On older browsers the bitmap or image element path reuses the download. When night first falls, each presentation frame can prepare one of the three surveys before fading in the set together. The sun keeps its shadow binding through dusk to avoid changing every terrain and room shader at the same time.

During a scene switch, the destination seat and sky determine which textures to upload first. The current scene still accepts input between batches. Everything outside that initial frustum can upload lazily. This matters on the moving railway, where loading all the line's materials before entering the cab wastes memory and delays boarding.

## Reproduce browser checks

Prepare the full asset bundle and run the following commands from the repository root. Each script starts its own local preview by default.

```bash
pnpm run build
pnpm run test
node scripts/verify_browser.mjs
node scripts/verify_failure_recovery.mjs
node scripts/verify_cdn.mjs
node scripts/verify_gallery.mjs scratch/gallery
XR_CAPTURE_DIR=scratch/stereo node scripts/verify_webxr_mock.mjs
for ENGINE in chrome webkit firefox; do
  ENGINE="$ENGINE" node scripts/verify_glide.mjs
  ENGINE="$ENGINE" node scripts/verify_exploration.mjs
  ENGINE="$ENGINE" node scripts/verify_journey.mjs
done
FULL_RIDE=1 node scripts/verify_journey.mjs
```

The XR harness runs the real renderer with a synthetic browser session, stereo views, head offsets and controller inputs. It exercises entry, recovery, aiming, turns, controller and hand actions, train travel, underwater and above-water views, menu controls, exit and repeated entry. The ordinary browser checks exercise input, navigation and live WebGL rendering. Journey and exploration checks accept a base URL as their first argument. The journey check verifies the cab dial from rendered pixels.

### Coverage and gaps for the cross-device pass

- In the visionOS 27.2 Simulator Safari presented a single 3840 × 2160 immersive view. An XR far plane of 1,000 m clipped the 1,600 m sky. Disabling float render targets reproduced black furniture. The same views rendered with the repaired sky and 8-bit lighting. We also forced an incomplete attachment and a missing lighting image. The simulator reported initial GL errors before the first app draw. Simulated gaze sometimes supplied invalid coordinates. The gesture checks used injected poses. This does not establish the cause on the physical headset.
- Windows Chrome and Edge used Direct3D 11 on an RTX 2080 SUPER. The installed active OpenXR runtime was SteamVR. The driver reported no connected wireless headset. Real desktop rendering and synthetic stereo sessions covered the input profiles, including pad clicks, menu return, gaze cancellation and holding a heading while turning. The test never proved presentation in a physical Windows headset.
- The QA route for a headset is to turn away from the track, check the seat upholstery, return to the bar, select a place and try each Glide mode. Turn in place while leaning off centre. Hold a stick through opening a menu, resuming from a system overlay and recentering. Check both eyes, hand accuracy, frame pacing, heat and comfort on hardware before making performance or comfort claims.

## Observations in development

These numbers describe particular desktop scenes, machine and camera positions. Browser frame callbacks are distinct from displayed headset frames.

| Check | Result on Mac Studio in Chrome |
| --- | --- |
| Full Ocean Line loop at 1360 × 810, 1× | 14,400 callbacks in 239.99 s. Observed p95 16.7 ms, p99 16.8 ms, largest trip clock step 30.6 ms. |
| Moonlit Silvergrass Ridge at 1440 × 900, seated View only, pitch −11° | Draw calls dropped from 407 to 93. Submitted triangles rose from 186,811 to 196,403. A coarser batch had 48 draws but submitted 342,113 triangles. |
| Same landscape benchmark in Ancient Forest, Jungle Terraces and Cloud Garden Isles | Draw calls went from 171 to 62, 149 to 56 and 183 to 44, respectively. |
| Controlled wind comparisons across all four Views | Four wind times and a window view each. At most 29 of 1,296,000 pixels per comparison differed by more than 15 values in any 8-bit channel. |
| Alpine Ridge outside Lakeside Cabin, desk, View only at 1600 × 900, pitch 0°, vertical FOV 62° | The existing slope and blades submitted 585,139 triangles. Curved stems and extra tillers raised that to 672,287. Keeping the contiguous visible index range from either eye brought that to 402,652. The final near shoots bring it to 505,174 in 199 calls. |
| Conservative bounds and near shoots | Compared 56 poses in each of the two ground configurations to a complete draw of the same vegetation and slopes. Identical RGBA8 readbacks across all 112 pairs. The vegetation follows both the foundation cut and the actual low floor survey. |
| Alpine Ridge snow and clear weather, Lakeside Cabin, 1600 × 900 | Compared 192 camera poses per weather condition with and without terrain and stem culling. All 384 pairs had identical RGBA8 readbacks. Changing the buried surface to magenta revealed no pixels in the 268 frames in which it was present. |
| Same landscape, synthetic stereo framebuffer, 2880 × 1440 | Compared 36 head poses each in the snowy Room, clear Room and snowy View only. Conservative subsoil occlusion reduced the mean submitted triangles from 1,013,954 to 727,006 and draw calls from 458 to 314. Both eyes were pixel-identical in all 108 pairs. These are browser measurements, with no headset timing implied. |

## Physical verification

The connected Quest 3 remained asleep during the browser checks. No on-head rendering, sustained device frame rate, hand tracking, interaction latency, comfort or thermals were measured. An authorized tester can use the HTTPS preview directly.

1. Start with Balanced. Enter from a seat with visible nearby windows and a distant skyline. Verify that the seat height feels correct and that the horizon stays fixed under head rotation and translation.
2. Test flight through a wall, stairs in both directions, turning while leaning off-centre, a blocked teleport, a clear teleport, return to seat and a second entry. Repeat with one controller or hands if available.
3. Travel a complete Ocean Line loop in the cab and change seats at speed. Stop at the window, verify moving water, switch to rain, and open the menu. Check rail parallax, window depth and the needle at each speed.
4. Enter Sunvault and cross the surface. Compare both eyes at grazing angles and check that no reef tiles disappear on head turns. Try a fire, dense meadow, daytime shadow, eclipse and night sky.
5. Record the device, browser, preset, refresh rate, sustained frame intervals and missed frames after warm-up. Repeat heavy combinations in Smooth and compare with Balanced. Exit and confirm that the flat viewer remains usable.

### Quest 3 GPU spot checks, December 29

For profiling, we captured a pair of eye draws in Chrome and replayed the same draw commands with the corresponding meshes, uniforms and texture bytes on the Quest 3 GPU. Each trial repeated one frame 32–40 times in an offscreen GLES 3 framebuffer with 4× multisampled render to texture, a 24-bit depth buffer and no foveation. The times below include command submission through `glFinish`. Each cell gives the median and 95th percentile in milliseconds during development.

| Scene | 2880 × 1440 stereo | 2418 × 1209 stereo |
| --- | --- | --- |
| Ocean Line, driver facing forward | 11.33 / 12.36 | — |
| Ocean Line, through the rainy window | 12.14 / 12.29 | 9.95 / 10.19 |
| Ocean Line, looking back into the carriage | 16.68 / 16.89 | 14.12 / 14.33 |
| Lakeside Cabin in heavy snow | 15.13 / 15.47 | 12.76 / 14.61 |
| Aurora over the sea | 13.55 / 13.66 | — |
| Solar eclipse | 12.81 / 12.95 | — |
| Lunar eclipse | 11.94 / 12.14 | — |

The inward carriage view and heavy snow can exceed the 13.89 ms frame interval at 72 Hz even in a short replay. This informed the viewport policy. The test excludes scene updates, JavaScript, browser validation, tracking, presentation and compositor overhead. Foveation, real eye projections and thermal conditions will also affect timings. Use the procedure above to check an actual immersive session.

After the train interior and water changes, we repeated 36 timed draws after warm-up on the same GPU. These runs use the revised assets. The 2188 × 1094 stereo target approximates the 76% viewport in the Balanced profile. The two controllers and poses were simulated in the browser.

| Scene | Median (ms) | 95th percentile (ms) |
| --- | ---: | ---: |
| Forward cab, daytime | 8.57 | 8.94 |
| Forward cab, night | 9.34 | 9.49 |
| Inside the carriage, daytime | 13.05 | 13.24 |
| Inside the carriage, evening | 12.67 | 12.83 |
| Window desk looking out to sea | 11.13 | 11.49 |
| Over the water at the terrace edge | 12.86 | 13.00 |
| Beside the lit table lantern | 9.92 | 10.09 |
| Alpine snow | 11.62 | 12.89 |
| Aurora | 10.15 | 10.32 |

At 2418 × 1209 the revised daytime inward view still took 14.29 / 14.51 ms. The same direction at 2188 × 1094 had taken 13.74 / 14.11 ms before selective culling. Culling all opaque back faces cut the median to 11.32 ms but left holes in the carriage. A fallback at the smaller scale helps only if the runtime supports it. A short offscreen replay cannot certify a headset frame rate.

### Crescent Shore and fireworks, December 29

The mobile / stereo path keeps nearby trees in full geometry and caches four radial layers of distant foliage. The shore uses 184 × 136 grid cells instead of 320 × 208. The second coverage attachment stores how much snow the leaf normals can catch so snowfall settles on upward-facing branches. With four headings in a synthetic stereo session, the shore submitted 317,112 to 655,896 triangles. The corresponding command counts ranged from 68 to 298.

On a sleeping Quest 3 with Adreno 740, a controlled sequence replayed 40 identical pairs of eye draws per case. Measurements below are in milliseconds at 2880 × 1440 with 4× MSAA, no foveation and no browser compositor. Counts include instanced primitives. Both versions used the same approved coastline.

| Heading | Version | Draws | Triangles | Median | p95 |
| --- | --- | ---: | ---: | ---: | ---: |
| Sea | Full trees and original water grid | 66 | 508,986 | 27.47 | 29.74 |
| Sea | Compact | 68 | 317,112 | 23.07 | 26.18 |
| Forest | Full trees and original water grid | 390 | 1,226,222 | 44.75 | 47.44 |
| Forest | Compact | 298 | 655,896 | 36.68 | 39.05 |

In a separate 32-frame run at the same dimensions, the four-tap fireworks glow gave 22.13 ms median and 25.81 ms p95 for the two eyes with a precomputed burst at 94.1% of the show. The earlier single-sample glow gave 21.86 and 25.75 ms and introduced a visible square at the brightest flashes. Individual runs varied with GPU power state. These costs exceed the 72 Hz frame budget in this setup. Eye replays omit changing offscreen maps and simulation. They cannot establish an on-head frame rate or comfort level. Check the shore facing inland and turn through a full burst in the headset route above.

### Hardware snapshot from 2026-12-28

No APKs were installed, no device settings were modified, and the headset was **not** woken or disturbed. Real device serial and USB transport values are intentionally omitted (replaced with generic placeholders).

| Field | Observed Value |
| --- | --- |
| Serial / Transport | `<QUEST3_DEVICE_SERIAL>` (`<USB_TRANSPORT>`) |
| Device / Model | `Quest 3` (`product:eureka`, `device:eureka`) |
| OS / SDK / Horizon OS | Android `14` (SDK `34`), Build `UP1A.231005.007.A1`, `ro.vros.build.version=210` |
| Meta Quest Browser (`com.oculus.browser`) | `versionName=158.0.0.43.14.1137530722` (`versionCode=571100521`, updated `2026-12-14`) |
| Power / Wakefulness | `mWakefulness=Asleep`, `mHoldingDisplaySuspendBlocker=false`, `mIsPowered=true` (AC) |
| Display | `Built-in Screen`, `4128 × 2208` (`2064 × 2208` per eye), `modeId=137`, `renderFrameRate=72.00001 Hz`, **`state=OFF`** |
| Battery | `100%`, `status=5` (Full), `30.0 °C` (`temperature: 300`), AC powered |
| Active `adb reverse` tunnels | *(none)* |

### Flight, snow and Event Horizon, December 30

On the static release build, Chrome, WebKit and Firefox crossed the desk at the Atlas seat by keyboard and standard gamepad. The same check climbed and descended four 65 cm strides at Hilltop Villa and Crossbeam House. Disabling Follow stairs held altitude. A synthetic stereo session covered controller, transient hand and step controls, binocular placement, the snowfield, disc motion, room changes and return to the browser. The iPhone Simulator Safari run covered the first speaker press, interruption, long-press ascent, touch turning and descent.

An engineering comparison replayed captured stereo GL draws on the Quest 3 Adreno 740. Each row uses 32 iterations per build at 2880 × 1440 with 4× MSAA. The rows compare the fourth and eighth development captures with the reported clock bands below. Numbers are median / p95 milliseconds per GPU replay.

| Camera | Earlier | Later | Clock band |
| --- | ---: | ---: | ---: |
| Summit | 23.96 / 24.29 | 20.89 / 21.30 | 350 → 317 MHz |
| Reverse snowfield | 22.88 / 23.19 | 19.39 / 19.54 | 421 MHz |
| Firs | 35.41 / 35.88 | 33.09 / 33.42 | 421 MHz |
| Reef | 23.04 / 26.41 | 21.28 / 24.22 | Dynamic, 545–690 MHz |

These measurements isolate drawing work. The Quest disconnected before the final snow topology pass. The test excludes the browser compositor, headset tracking, thermal soak and foveation. Device clocks were free to vary. In particular, the fir view remains expensive. A steady 72 Hz in-headset session is unverified. Start with Smooth when testing a constrained device.
