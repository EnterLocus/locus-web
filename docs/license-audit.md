# Locus Web — Asset Boundary & License Audit

- **Upstream baseline**: `../locus-support` `origin/main` commit `ad7f433` (`data/gallery.json`, `data/place-examples.json`, `.github/place-redistribution.json`, `LICENSE.md`, `LICENSES/LicenseRef-EnterLocus-Example.txt`, `asset-rights/index.html`)
- The owner release contains 20 Rooms and 21 Views. It includes 39 public Gallery downloads and two independently reviewed first-party Web editions, [Crescent Shore](crescent-shore.md) and [Snowy Alpine Ridge](snowy-alpine-ridge.md). Their [Crescent](../scripts/crescent/reviewed.json) and [Ridge](../scripts/winter/reviewed.json) receipts cover the private inputs and distributable transfers. Neither original App archive, the retired mangrove lagoon nor the withdrawn Pergola is published.
- The [release lock](web-content.lock.json) covers `catalog.json`, `attributions.json`, `support-matrix.json`, 425 files in `cdn/assets` (608,069,894 bytes), and 18 images rendered from 17 Scene presets. The extra image is the full-size Ocean Line opening. Both the exterior lighthouse image and the eclipse at totality use alternate framing or timing of the same approved Room and View as their arrivals. Run `python3 scripts/pipeline/verify_static.py dist` on the complete release before publishing. It checks the allowlist, content links, reassembled transfers and audio role validation.
- The Web previews for Tropical Shallow Bay and Chalk Dune Dawn are [single frames from the Web viewer](../scripts/render_view_thumbnails.mjs). They use the reviewed downloads below, with the Room hidden. These two photographs replace the split day/night cards. The Gallery audio and package revisions are unchanged.
- Room lightmaps use lossless WebP after resizing. The 103 lamp layers are decoded from the same pinned Gallery downloads. This avoids amplifying chroma block artefacts in night interiors.
- Endless Colonnade uses all four architectural templates and four lamp layers from the reviewed Cloud Promenade Terrace 2.0.10 archive (`b91788707fa4`). The Web export closes the paving joints, aligns marble maps and adjusts the lantern bake. The 75 placements reuse those eight files (5,027,564 bytes).
- The 425 assets comprise 244 WebP, 75 AAC clips (64 ambient or effect + 11 owner-generated free-room music tracks at 128 kbps), 34 GLB, 63 binary files including transfer parts, motion and orbital data, five PNGs and four silent H.264 video regions. The largest file is 23,649,884 bytes. The four shared sky textures have separate [source records](../scripts/pipeline/sky_maps.py). Firework visuals, explosion sounds and rain layers are generated at runtime.
- All eight Gallery version differences are locked to the reviewed public archive. The eleven original fal.ai-generated Room music tracks from all free Locus Rooms (including `cloud-terrace` from Cloud Promenade Terrace 2.0.12 and `winter-celesta-waltz` from Christmas Cabin Living Room 1.4.5) are transcoded to AAC and served under `LicenseRef-EnterLocus-Example`, separate from the Apache-2.0 code license. A browser can save the files it receives.

## 1. Eligibility Counts & Exclusion Breakdown

| Source / Filter Stage | Rooms | Views | Total | Notes |
| --- | ---: | ---: | ---: | --- |
| `data/gallery.json` (all places) | 41 | 78 | **119** | `75` free (`24` Rooms, `51` Views) + `44` supporter (`17` Rooms, `27` Views) |
| `data/place-examples.json` (all examples) | 21 | 21 | **42** | `3` `CC-BY-4.0`, `39` `LicenseRef-EnterLocus-Example`, `0` `upcoming` revisions (`space.coastal-pergola-patio` withdrawn upstream in `b52d718`) |
| `.github/place-redistribution.json` | — | — | **66** | `42` `role: "package"` + `24` `role: "source"` (`6` `CC-BY-4.0`, `60` `LicenseRef-EnterLocus-Example`) |
| **Eligible Gallery inputs** | **20** | **20** | **40** | Public examples with Free status and matching package reviews. The site omits the lagoon in this set, then adds the two separately audited works listed in `webEditions`. |
| **Excluded (logged by `filter_catalog.py`)** | **22** | **59** | **81** | Exact match with `support-matrix.json` `boundaryExcludedCount: 81` |

### Exclusion breakdown for the Gallery pipeline (`81` total)

The 81 exclusions apply to original packages. Both `destination.sunlit-bay` and `destination.snowy-alpine-ridge` are excluded here. Counting the two Web editions and removing one curated omission brings owner-site coverage to 41 of 75 Free Places. The remaining four Free Rooms and 30 Free Views are outside that site.

| Exclusion Category | Rooms | Views | Total | Details |
| --- | ---: | ---: | ---: | --- |
| Supporter-only in `gallery.json` (`access: "supporter"`) | 17 | 27 | **44** | Zero Supporter items exist in `place-examples.json`; all rejected |
| Free in `gallery.json` but not published in `place-examples.json` | 4 | 31 | **35** | Rooms: `space.open-air-onsen`, `space.starlight-campsite`, `space.canopy-stargazing-deck`, and withdrawn `space.coastal-pergola-patio` (`locus-support` PR #292 / `d2d0163`); 31 Views (incl. built-in `destination.autumn-hill-view`) |
| In `place-examples.json` but unlisted in `gallery.json` | 1 | 1 | **2** | Technical previews `space.sakura-express` and `destination.sakura-coast` — excluded by Gallery free-listing rule |
| Paid / `upcoming` / unreviewed / hash-mismatch | 0 | 0 | **0** | Covered by strict unit tests in `tests/pipeline/test_filter_and_integrity.py` |

---

## 2. Download-vs-App Version Differences (8 Items — All Locked to Reviewed Download)

All **8** eligible packages whose public download version (`place-examples.json`) trails the native App Gallery version (`gallery.json` `contentVersion`) are strictly locked to the reviewed public download archive & SHA-256:

| # | `packageID` | Kind | Download Version (Used) | App Gallery Version | Reviewed Download SHA-256 Prefix |
| ---: | --- | --- | --- | --- | --- |
| 1 | `space.hilltop-villa` | room | `1.1.2` | `1.1.3` | `29e79b415fe9` |
| 2 | `space.alpine-scriptorium` | room | `1.1.9` | `1.1.10` | `14b6fa879302` |
| 3 | `space.christmas-cabin-living-room` | room | `1.4.3` | `1.4.5` | `f2e4deda87b9` |
| 4 | `space.cloud-promenade-terrace` | room | `2.0.10` | `2.0.11` | `b91788707fa4` |
| 5 | `destination.tropical-shallow-bay` | view | `1.1.1` | `2.0.13` | `2ebc9f05aac0` |
| 6 | `destination.chalk-dune-dawn` | view | `1.4.0` | `1.4.1` | `8a8fa5e92366` |
| 7 | `destination.alpine-ridge` | view | `1.5.0` | `1.5.1` | `e15ce497201f` |
| 8 | `destination.celestial-cloud-sea` | view | `1.0.4` | `1.0.14` | `d5fbe5af694f` |

---

## 3. Verified Rooms Table (20 Rooms)

| # | `packageID` | Title | DL Ver | App Diff | Distribution License | Third-Party Credits & Licenses | Audio Status | SHA-256 Prefix |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `space.atrium-loft` | Atrium Loft | `1.2.3` | No | `CC-BY-4.0` | Poly Haven & ambientCG CC0 1.0 textures (`asset-rights/#demo-room-notices`) | None | `1fce91a8746c` |
| 2 | `space.courtyard-gallery` | Courtyard Gallery | `1.2.2` | No | `CC-BY-4.0` | Poly Haven CC0 1.0 textures (`asset-rights/#demo-room-notices`) | None | `5ee5343fa58c` |
| 3 | `space.horizon-atelier` | Horizon Atelier | `1.2.4` | No | `CC-BY-4.0` | Poly Haven CC0 1.0 textures (`asset-rights/#demo-room-notices`) | None | `2c5612a0d955` |
| 4 | `space.cloud-fan-pavilion` | Cloud Fan Pavilion | `1.0.20` | No | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 textures: Rob Tuytel, Charlotte Baglioni, Dario Barresi (`#experimental-animation-demo-notices`) | Kept `above-the-clouds` (`music`, 1 clip) | `c7bc0a638c91` |
| 5 | `space.winter-garden-breeze` | Winter Garden | `1.0.18` | No | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 plants & materials | Kept `glasshouse` (`music`, 1 clip) | `e24ca661f996` |
| 6 | `space.cloudvault-retreat` | Cloudvault Retreat | `1.0.9` | No | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 textures: Dimitrios Savva, Rico Cilliers, Charlotte Baglioni, Dario Barresi, Rob Tuytel | None | `d4a4b4e73ed0` |
| 7 | `space.mediterranean-loggia` | Mediterranean Loggia | `1.0.17` | No | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 plaster & wood maps | Kept `loggia-afternoon` (`music`, 1 clip) | `663fb4d7ca32` |
| 8 | `space.sunlit-cafe` | Olive & Oak Café | `1.0.16` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-assisted) | Kept `cafe-diffuse-conversations` (`background`, 1 clip) + `cafe-soft-jazz` (`music`, 1 clip) | `52cf4393a330` |
| 9 | `space.lakeside-cabin` | Lakeside Cabin | `1.0.22` | No | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 models (side table, bistro set, desk plant) | Kept `cabin-fire` (`background`) + `cabin-fire-pops` (`effect`, 5 clips) + `cabin-music` (`music`, 1 clip) | `0ec657a3e7c4` |
| 10 | `space.free-capsule` | Free Capsule | `1.0.10` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-assisted) | None | `42305c5bdb17` |
| 11 | `space.hilltop-villa` | Hilltop Villa | `1.1.2` | **Yes** (`1.1.3`) | `LicenseRef-EnterLocus-Example` | Poly Haven & ambientCG (`Travertine009`) CC0 1.0 textures | Kept `villa-afternoon` (`music`, 1 clip) | `29e79b415fe9` |
| 12 | `space.cloud-garden-cabin` | Cloud Garden Cabin | `1.0.13` | No | `LicenseRef-EnterLocus-Example` | None (procedural / AI-assisted) | Kept `fern-terrace` (`music`, 1 clip) | `dd4139554abf` |
| 13 | `space.tidal-veranda` | Tidal Veranda | `1.0.15` | No | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 PBR maps & potted aloe | Kept `veranda-music` (`music`, 1 clip) | `f68498a94aae` |
| 14 | `space.crossbeam-house` | Crossbeam House | `1.1.12` | No | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 textures | None | `407a2b62a47f` |
| 15 | `space.alpine-scriptorium` | Alpine Scriptorium | `1.1.9` | **Yes** (`1.1.10`) | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 models: `Gothic Coffee Table` (Ulan Cabanilla), `Sofa 02` (Kirill Sannikov); separate CC BY-SA 3.0 View not bundled | None | `14b6fa879302` |
| 16 | `space.christmas-cabin-living-room` | Christmas Cabin Living Room | `1.4.3` | **Yes** (`1.4.5`) | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 PBR textures | Kept `winter-celesta-waltz` (`music`, 1 clip, from `1.4.5`) | `f2e4deda87b9` |
| 17 | `space.moon-viewing-tea-deck` | Moonlit Tea Deck | `1.0.2` | No | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 2K PBR scans (internal `provenance.json` names `LicenseRef-EnterLocus-Proprietary`; overridden by public Example License grant) | Kept `tsukubai-trickle` (`background`, 1 clip) | `2134a88bc7ee` |
| 18 | `space.cloud-promenade-terrace` | Cloud Promenade Terrace | `2.0.10` | **Yes** (`2.0.11`) | `LicenseRef-EnterLocus-Example` | Poly Haven CC0 1.0 scans | Kept `cloud-terrace` (`music`, 1 clip, from `2.0.12`) | `b91788707fa4` |
| 19 | `space.lighthouse-lantern-room` | Lighthouse Lantern Room | `1.0.8` | No | `LicenseRef-EnterLocus-Example` | None (procedural / AI-assisted) | None | `bcc0a35e50f5` |
| 20 | `space.ocean-line-car` | Shiokaze | `1.0.4` | No | `LicenseRef-EnterLocus-Example` | None (procedural railcar & synthesized carriage audio) | Kept `rail-journey`, `woodwork`, `china` (`background`, 10 clips) + `window-on-the-sea` (`music`, 1 clip) | `57ebe0f99a87` |

---

## 4. Verified Gallery Views (20 Views)

| # | `packageID` | Title | DL Ver | App Diff | Distribution License | Third-Party Credits & Licenses | Audio Status | SHA-256 Prefix |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `destination.emerald-grotto` | Emerald Grotto | `1.8.1` | No | `LicenseRef-EnterLocus-Example` | Greg Zaal — Poly Haven `Blue Grotto` HDRI (`CC0-1.0`, `polyhaven.com/a/blue_grotto`) | Kept `waterfall`, `birds` (`background`, 4 clips) | `72cd05d20718` |
| 2 | `destination.desert-canyon-oasis` | Hidden Oasis in a Desert Canyon | `1.10.3` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-generated) | Kept `waterfall`, `birds` (`background`, 4 clips) | `148901689be2` |
| 3 | `destination.graniteperch` | Granite Perch | `1.0.13` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-generated) | None (video surf audio omitted with deferred video regions) | `1b5a6d1c53a9` |
| 4 | `destination.bioluminescent-mangrove-lagoon` | Bioluminescent Mangrove Lagoon (retired on Web) | `1.2.10` | No | `LicenseRef-EnterLocus-Example` | Excluded from release by editorial choice |
| 5 | `destination.tropical-shallow-bay` | Tropical Shallow Bay | `1.1.1` | **Yes** (`2.0.13`) | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-generated) | Replaced `soft-surf` with the [procedural reef recording](../scripts/crescent/reef.py) (1 clip) | `2ebc9f05aac0` |
| 6 | `destination.cloud-garden-isles` | Cloud Garden Isles | `1.1.6` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-generated) | Kept `creek`, `forest-birds` (`background`, 4 clips) | `9c476f696836` |
| 7 | `destination.ancient-forest` | Ancient Forest | `1.1.9` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / procedural / AI-generated) | Kept `creek`, `forest-birds` (`background`, 4 clips) | `ea09c70983a6` |
| 8 | `destination.jungle-terraces` | Jungle Terraces | `1.0.9` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / procedural / AI-generated) | Kept `forest-air`, `distant-falls`, `forest-birds` (`background`, 5 clips) | `f22ba1b5b4ec` |
| 9 | `destination.sunlit-cloud-walkway` | Sunlit Cloud Walkway | `1.4.4` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-generated) | Kept `wind`, `birds` (`background`, 2 clips) | `3b36c7424df3` |
| 10 | `destination.earth-from-space` | Earth from Space | `1.1.7` | No | `LicenseRef-EnterLocus-Example` | NASA Blue Marble NG & Black Marble 2016 (Joshua Stevens; NASA Media Guidelines, no endorsement); Yale Bright Star Cat. 5th ed. via NASA HEASARC; Blauw Films Earth Digital clouds (`Copyright (c) 2023 Blauw Films`, MIT) | None | `5fa14a0c54b7` |
| 11 | `destination.low-orbit-earth` | Low Orbit Earth | `2.1.2` | No | `LicenseRef-EnterLocus-Example` | NASA Blue Marble NG & Black Marble 2016 (no endorsement); Yale Bright Star Cat. via NASA HEASARC; Blauw Films Earth Digital clouds (`Copyright (c) 2023 Blauw Films`, MIT); NOAA NCEI ETOPO 2022 (`DOI 10.25921/fd45-gt74`, U.S. Gov. work); Natural Earth 10m (PD) | None | `c33abd6e09a3` |
| 12 | `destination.black-hole-ring` | Event Horizon: Ring | `1.0.6` | No | `LicenseRef-EnterLocus-Example` | Tarantula Nebula (`weic2212a`) & Southern Ring Nebula (`weic2207b`): NASA, ESA, CSA, and STScI (`CC-BY-4.0`, `esawebb.org/copyright/`); margins outpainted via Bria Expand | None | `0dfbb680c833` |
| 13 | `destination.galactic-ledge` | Galactic Ledge | `1.0.4` | No | `LicenseRef-EnterLocus-Example` | NASA/Goddard SVS (`svs.gsfc.nasa.gov/4851/`, PD, no NASA endorsement); Gaia DR2: ESA/Gaia/DPAC | None | `78376e01500b` |
| 14 | `destination.aurora-black-ice-shore` | Black Ice Shore Under the Aurora | `1.1.4` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-generated) | None | `df43ea1d1680` |
| 15 | `destination.moonlit-silvergrass-ridge` | Moonlit Silvergrass Ridge | `1.0.3` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored / procedural / AI-generated) | None | `2d297d725aa5` |
| 16 | `destination.chalk-dune-dawn` | Chalk Dune Dawn | `1.4.0` | **Yes** (`1.4.1`) | `LicenseRef-EnterLocus-Example` | None (Blender Cycles procedural / AI-assisted) | None | `8a8fa5e92366` |
| 17 | `destination.alpine-ridge` | Alpine Ridge | `1.5.0` | **Yes** (`1.5.1`) | `LicenseRef-EnterLocus-Example` | None (Locus-authored / AI-generated) | None | `e15ce497201f` |
| 18 | `destination.celestial-cloud-sea` | Celestial Cloud Sea | `1.0.4` | **Yes** (`1.0.14`) | `LicenseRef-EnterLocus-Example` | None (Locus-authored pure 3D Cloud Sea) | None | `d5fbe5af694f` |
| 19 | `destination.ocean-line` | Ocean Line | `1.0.4` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored procedural coast & sky) | Kept `sea`, `gulls` (`background`, 7 clips) | `b16c27dfdb4a` |
| 20 | `destination.sunvault` | Sunvault | `1.2.11` | No | `LicenseRef-EnterLocus-Example` | None (Locus-authored procedural reef + generated specimens & audio) | Kept `current`, `canopy`, `shoal`, `pearls`, `distant` (`background`, 10 clips) | `dafa48562cd2` |

---

## 5. Audio Boundary Verification

- The 75 `.m4a` files cover twelve Rooms (17 ambient/effect + 11 original free-room music tracks) and eleven Views (47 ambient/effect). Package reviews cover 68 retained Gallery files (57 ambient/effect + 11 owner-generated free-room music tracks). The replacement for the old reef recording, two Crescent Shore layers and four Snowy Alpine Ridge wind clips use original synthesis.
- **1:1 catalog match**: Every audio file on disk is referenced in `catalog.json` `sound.sources[].clips`, and every referenced clip exists on disk (`0` orphaned, `0` missing).
- **Room music**: All **11** owner-authorized, fal.ai-generated free-room `role: "music"` tracks (`above-the-clouds`, `glasshouse`, `loggia-afternoon`, `cafe-soft-jazz`, `cabin-music`, `villa-afternoon`, `fern-terrace`, `veranda-music`, `window-on-the-sea`, `cloud-terrace`, `winter-celesta-waltz`) are transcoded to 128 kbps stereo AAC and served under `LicenseRef-EnterLocus-Example`. Rooms without an authored track randomly select from this 11-track pool.
- **Role & provenance validation**: `filter_catalog.py`, `build_cdn.py`, and `verify_static.py` allow only `background`, `effect`, and `music` roles from verified packages without restricted markers, and verify every audio hash against `docs/web-content.lock.json`.

---

## 6. Third-Party Compliance, Edge Cases & Pipeline Hardening Notes

1. **Internal `LicenseRef-EnterLocus-Proprietary` / reserved-rights overrides**:
   - `space.moon-viewing-tea-deck` retains `provenanceLicense.identifier: "LicenseRef-EnterLocus-Proprietary"` from the native app Library, and several other examples contain reserved-rights text in `provenanceRights.statement`. Per `locus-support/LICENSE.md`, the public download grant (`LicenseRef-EnterLocus-Example` v1.1) governs the downloaded example, while third-party notices retain their own terms. (`space.coastal-pergola-patio` was withdrawn from public example downloads in upstream `locus-support` PR #292 / `d2d0163` and is completely excluded.)
2. **Non-commercial unaltered redistribution & Gallery linking (`LicenseRef-EnterLocus-Example` v1.1)**:
   - Public hosting of converted example assets must respect Locus Example License v1.1 (no commercial redistribution of unaltered examples, no re-uploading original `.locusplace` archives, link back to `https://enterlocus.com/gallery/place/<slug>/`, and no use of Locus trademarks/logos to imply official endorsement).
3. **`space.alpine-scriptorium` companion View note**:
   - Its `modificationNotes` references the historical companion mountain View credited to Hansueli Krapf (`CC BY-SA 3.0`). That photographic View is **not** bundled in `space.alpine-scriptorium-1.1.9.locusplace`; only the Room geometry and two Poly Haven CC0 1.0 furniture models are present.
4. **Generated credits and conversion cache**
   - Each attribution record includes the Gallery link, the package license and any component notices. The viewer links to each notice and its license separately when the URLs differ.
   - The v4 conversion cache stores full SHA-256 digests for converted files. A missing digest or a file mismatch invalidates that package's cache entry.
   - Run `pnpm test:pipeline` on the full catalog to check the generated notices and `node scripts/verify_cdn.mjs` to check them in a browser with separate app and content origins.
5. **Additional `filter_catalog.py` hardening**:
   - Enforces `gallery.type == example.kind`, `packageID` namespace-prefix consistency (`space.*` vs `destination.*`), `package.contentVersion` vs filename version agreement, non-boolean `byteCount`, restricted-marker scanning across **all** archive member filenames (not only `.json` bodies), stricter `provenance.json` `license`/`rights` object validation, and expanded music filename detection (`is_music_clip_path`) for both `sound.json` v1 and v2.
