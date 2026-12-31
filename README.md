# Locus Web

A static WebGL2 and WebXR viewer for public **Locus Package v2** Rooms and Views. It implements the published format independently of the native app. The source is licensed under Apache 2.0. Each Place has its own distribution terms, described in [CONTENT_LICENSES.md](./CONTENT_LICENSES.md).

Visitors arrive in the moving cab of [Ocean Line](https://web.enterlocus.com/). Open **Places** for 17 curated Scenes. The drawer and VR menu remember your last tab on this device. You can compose a different Room and View and save up to 24 Scenes on this browser. A Share link carries the selected Place and controls. Saved photos and imported music stay on the device.

**Settings** offers eight languages, independent ambient and music volume controls, and **Import music** for locally held, recognized Room archives or your own music ZIP. The public EnterLocus release ships with 11 original free-room music tracks alongside environmental audio (see [CONTENT_LICENSES.md](./CONTENT_LICENSES.md)); any locally imported tracks stay on your device.

Try **J** to board the Ocean Line, **K** to adjust the sky or the ride, **O** to see the landscape without the Room, or **?** for controls. A phone or laptop with WebGL2 can explore in a normal browser tab (phones stay muted until you tap **Sound on**). A compatible headset browser can enter a stereoscopic session from **VR** on a secure origin.

The viewer needs only static files. There are no accounts, private API keys, functions, embedded browsers, downloadable widgets or runtime package conversion. See the [architecture and supported effects](./docs/support-and-architecture.md) and [headset checks](./docs/webxr-and-performance.md).

## Quick Start (Local Development)

### Fastest way to run the viewer (no Blender or asset pipeline required)

Only Node.js 20+ and `pnpm` are needed to run the viewer locally against the public static CDN:

```bash
pnpm install
pnpm run dev:remote
```

Open the URL printed by Vite (defaults to `http://127.0.0.1:5173/`).

### Full offline asset pipeline (optional)

Required only if you want to convert public Gallery `.locusplace` packages locally instead of pointing at the public CDN:

- Node.js 20+ and `pnpm`
- Python 3.9+ with Pillow (`PIL`), NumPy and PyPNG (`pypng`)
- Blender 5.3+ at `/Applications/Blender.app/Contents/MacOS/Blender` (for offline USDZ → GLB conversion)
- `ffmpeg` for offline audio, video and sky map conversion. The full build also uses the pinned meshoptimizer and gltfpack packages installed by pnpm.
- Read-only local checkout of `../locus-support` (for `.github/place-redistribution.json` audit records)

### 1. Install dependencies

```bash
pnpm install
```

### 2. Prepare local content

The Gallery pipeline checks Free status, published example revision and the matching redistribution record. The checks cover file sizes and digests, ZIP envelope, provenance, restricted-asset markers and audio role validation. The [license audit](./docs/license-audit.md) explains the difference between an eligible Gallery input and this site's release. Use a fresh checkout or separate output. A Gallery refresh replaces a composed catalog.

```bash
# Development subset, or the full reviewed Gallery input
pnpm run assets:sync:slice
pnpm run assets:sync:all
```

To enable the high-detail night sky, supply the four original maps listed in [sky_maps.py](./scripts/pipeline/sky_maps.py) via `--sky-sources /path/to/sky-maps`. Keep the names and bytes unchanged. The converter checks the SHA-256 digests. Open the site locally and capture covers for the installed Scenes with `node scripts/render_scene_covers.mjs http://127.0.0.1:5173/`. The code checkout contains no Place artwork. Only compositions whose two dependencies are installed are available.

### 3. Run locally

```bash
pnpm run dev
# or build & preview the production static bundle:
pnpm run build
pnpm run preview
```

Open the address printed by Vite. The preview defaults to `http://127.0.0.1:4173/`.

The flat viewer zooms from a wide 84° vertical field of view to 18° for close studies of the Moon and eclipses. XR uses the optical projections supplied by the headset.

## Static Deployment (Cloudflare Pages + Custom-Domain R2 CDN)

### Option A: Single-origin Cloudflare Pages

The EnterLocus release has one origin, static files and no runtime service. The [Crescent Shore](./docs/crescent-shore.md) and [Snowy Alpine Ridge](./docs/snowy-alpine-ridge.md) Web editions are for owner publication. Start with a fresh 40-package Gallery conversion including the Event Horizon tables. The second composition step removes the retired lagoon and copies only referenced assets. Use distinct directories and an absent output path. Restore the approved Scene covers to `public/places` from the private release archive. A fresh capture also requires review of its new digest.

```bash
python3 scripts/pipeline/compose_coast.py "$GALLERY_CDN" "$WEB_SOURCE/Web" "$WEB_SOURCE/Reef" "$STAGE/coast"
python3 scripts/pipeline/compose_ridge.py "$STAGE/coast" "$WINTER/Web" public/cdn
node scripts/render_view_thumbnails.mjs "$REVIEWED_DIST/cdn" public/cdn
pnpm run build
python3 scripts/pipeline/verify_static.py dist
```

Set `REVIEWED_DIST` to the extracted private release. The thumbnail step restores the two approved Web photographs in a staged CDN and updates their content-addressed filenames. To take new photographs for review, run `node scripts/render_view_thumbnails.mjs http://127.0.0.1:5173/ public/cdn` against a local dev server using that catalog. The command replaces the staged thumbnails in place. Keep the reviewed release untouched.

Review the Gallery withdrawal list and the release tests before upload. Publish only the verified `dist/`. The content lock covers the metadata, creative assets and covers. A changed lock needs an independent source review. A browser can save delivered bytes. Cache headers, compression and minification provide no access control. Keep original packages, music, local caches and private source archives outside the deployment.

### Option B: Cloudflare Pages + Standalone Custom-Domain R2 Bucket

1. Complete the single-origin build and verify the assembled content first.
2. For a split deployment, copy just the verified `dist/cdn/` contents to a custom-domain R2 origin such as `https://cdn.example.com/locus-web`. Enable CORS for the client origin, revalidate the JSON catalogs and use long-lived caching only for hashed assets.
3. Build the static web app pointing at your CDN (without bundling assets into `dist/`):
   ```bash
   VITE_CDN_BASE_URL=https://cdn.example.com/locus-web pnpm run build
   ```
4. Deploy `dist/` to Cloudflare Pages.

## Controls

| Device | Move and look | Other controls |
| --- | --- | --- |
| Keyboard and mouse | WASD to fly, Shift for faster motion, arrows for stepped turns, drag for free look, scroll to zoom, double-click to reset zoom without changing direction | E rises, Q descends, R returns to the seat. |
| Touch | Use the left pad, drag elsewhere to look, pinch to zoom | Tap the right arrows for height or hold to continue. Tap the seat again to return. |
| Standard gamepad | Left stick to move, right to turn in steps, press the left stick for speed. RT rises, LT descends. | A cycles seats, B returns, X toggles lights. Use Places to change the Room or View. |
| VR | Left stick to move, right stick to turn 22.5° or adjust height in flight. Choose Explore → Teleport for a same-floor jump. | A/X opens the controls. Point and use the trigger or pinch to choose. B/Y goes back. Click a stick to return to your seat. Select Places to change scenery. |
| Vision Pro | Look at a control and pinch. With hand position available, pinch in open space and push to move or slide sideways for one turn. Release to stop. | A short pinch in open space recalls the panel. Explore offers Teleport on the ground and directional steps in flight. |

Fly through walls and furniture. **Glide** defaults to Fast and holds your course while you look around. **Follow stairs** tracks nearby steps until you adjust height manually. Open **Settings → Glide** or **Controls → Glide** in VR to choose short steps, lock the direction until release, change pace or disable peripheral shading. On a system requesting reduced motion, the first visit uses steps. See [device guidance and test limits](docs/webxr-and-performance.md).

Use `1`–`9` or `,` and `.` to change seat, `[` and `]` to switch View, `L` for lights, `M` for sound, `P` to pause motion, `F` for fullscreen, `H` for the interface and Escape to dismiss a panel. Sound starts after browser permission or interaction.

## Scenes to try

Append a query to the viewer URL. Each curated Scene opens with its Room visible. Choose **View only** for an unobstructed panorama. Older Scene links follow the revised selections. Explicit Room and View parameters still take priority.

Where daylight is available, a full day takes ten minutes by default. The sun sets ahead of the opening seat. Change the pace in **Sky** or choose **Still** to hold a moment. Links with `cycle=0` also keep that time.

The Ocean Line takes four minutes at 1×. Choose **Ride** to set the speed, seek or pause just the train. **P** pauses the environment too. Select **Original** after visiting a sky event to restore your lighting, time and weather. If you changed direction or moved, the camera keeps your new position. VR keeps your tracked view.

| Scene | Query |
| --- | --- |
| Horizon Atelier on Crescent Shore | `?scene=crescent-shore` |
| Atrium Loft over the clouds | `?scene=atrium-clouds` |
| Hanabi over the sea, Grand Finale | `?scene=fireworks` |
| Eclipse from the tea deck, starting at first contact | `?scene=totality` |
| Rain on the Courtyard windows | `?scene=rainy-crescent` |
| Villa in the Clouds | `?scene=cloud-villa` |
| Lit lantern room above the shallow bay | `?scene=shallow-bay-lighthouse` |
| Endless Colonnade at sunset | `?scene=cloud-promenade` |
| The accretion disc from Horizon Atelier | `?scene=event-horizon` |
| Moving driver's cab | `?room=space.ocean-line-car&view=destination.ocean-line&seat=cab&at=2.1` |
| Night train and headlights | `?room=space.ocean-line-car&view=destination.ocean-line&seat=cab&at=2.1&hour=23&lights=1` |
| Rain at the train window | `?room=space.ocean-line-car&view=destination.ocean-line&seat=sea&yaw=-73&pitch=-4&at=31&weather=rain&amount=.85` |
| Breaking surf | `?room=space.horizon-atelier&view=destination.tropical-shallow-bay&seat=terrace-chair&surf=1&vista=1&pos=0,.22,6&yaw=12&pitch=-13&hour=12` |
| Solar eclipse | `?room=space.horizon-atelier&view=destination.tropical-shallow-bay&sky=solar&progress=.36&vista=1&pitch=32` |
| Lunar eclipse | `?room=space.horizon-atelier&view=destination.tropical-shallow-bay&sky=lunar&progress=.37&vista=1&pitch=27&yaw=-6&fov=23` |
| Fireside Snow | `?scene=winter` |
| Event Horizon | `?scene=event-horizon&flow=1&doppler=0.65` |
| Aurora | `?room=space.horizon-atelier&view=destination.tropical-shallow-bay&sky=aurora&hour=0&vista=1&pitch=21` |
| Reef from the Horizon terrace | `?scene=reef` |

Share captures the selected pair and seat, optional foot position and manual height, direction and field of view, global light and sound switches, exposure, motion, weather, astronomical scene, time cycle and train position. Live scenes resume from that point. Lamp overrides, audio volume and headset quality are local settings. These scenes simulate light and weather. Eclipse timing and apparent size are illustrative.

## Testing

```bash
# Pipeline hard-boundary, bad-package, provenance, and music-exclusion tests
pnpm run test:pipeline

# TypeScript coordinate, sunPath, and share-URL unit tests
pnpm run test

# Production build + headless Chrome WebGL2 E2E verification
pnpm run build
node scripts/verify_places.mjs
node scripts/verify_glide.mjs
node scripts/verify_touch.mjs
node scripts/verify_motion.mjs
node scripts/verify_browser.mjs
node scripts/verify_cdn.mjs
node scripts/verify_failure_recovery.mjs
node scripts/verify_exploration.mjs
node scripts/verify_sky_upload.mjs
node scripts/verify_journey.mjs
node scripts/verify_webxr_mock.mjs
node scripts/verify_gallery.mjs scratch/gallery
# With pnpm run preview running in another terminal
node scripts/verify_openings.mjs http://127.0.0.1:4173/
```

The browser checks require Playwright and a locally installed Chrome. For the journey, sky upload and exploration checks, set `ENGINE=webkit` or `ENGINE=firefox` after installing the matching Playwright browser. Use `FULL_RIDE=1` for a real-time loop. Stereo test doubles exercise the application and shaders without measuring a physical headset.

## License & Acknowledgements

Source code is licensed under [Apache License 2.0](./LICENSE) (see also [`NOTICE`](./NOTICE)). Brand marks, app icons, social preview images, and Place content assets retain their separate rights and licenses documented in [`CONTENT_LICENSES.md`](./CONTENT_LICENSES.md) and surfaced at runtime in the viewer's Credits & Licenses panel.

Third-party libraries, adapted shader references (including Three.js `webgpu_volume_fire`, `threejs-easyfire`, `caustic-volume`, and `coastal-simulation`), authoring-tool notices (`Matsynth / MapSynth`), and Special Thanks (`shuya-tamaru/volmetric_cloud`) are listed in [`THIRD_PARTY_NOTICES.txt`](./THIRD_PARTY_NOTICES.txt).
