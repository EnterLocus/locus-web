# Crescent Shore on the Web

This is a first-party Web edition of `destination.sunlit-bay`. Its working Place is
`destination.sunlit-bay-web` 1.8.18, separate from the App and from the Gallery.
Only the owner may release this edition. The owner can distribute the finished
work and editable assets on the evidence below. Visitors receive the Web
experience under its own notice. No general right to copy or redistribute
the artwork is conferred. The repository's code license does not cover it.

## Scope of the review

The audit covers the 11 static files in the Web edition and its selected
editable source. The historical archive contains other material and must
stay private. The [source list](../scripts/crescent/inputs.json) records all
49 existing raster and field inputs individually, with SHA-256. The
[review receipt](../scripts/crescent/reviewed.json) records the source and
edition IDs, private archive digests, every package member, all 49 nested
USD files (one layer and 48 images), capture digest, the three standalone
catalog records and every Web asset. Review the enclosing site's separate
inventory for its shared renderer, fonts, sky effects and other Places.

The owner records below use the native repository at `5fe97bddc` and its
private generation and project logs. The input is the 154,735,211-byte
`destination.sunlit-bay-1.8.17.locusplace` from the coastal replacement crop,
registered in `_shared-botany/2026-12-28-opus-pine/README.md` and
`Views/sunlit-bay/Source/README.md`. The subsequent treeline study is for
snowy mountain species. No historical App package or catalog entry was
promoted to the Web.

| Material | Provenance and changes | Basis for distribution |
| --- | --- | --- |
| Woodland, 28 images | `generator/woodland/{README.md,alpine/README.md}`, `forest.py` and `horizons.py`. Procedural coastal conifers, three alders, ferns, grass, berry and sorrel patches, mossy granite and the forest log. The four distant forest bands were rendered from that procedural kit. The old snag is a generated branching form in `export_midground.py`, with replacement bark. Local crown shape, height, placement and additional grasses were edited for this edition. | Locus original geometry and textures. Botanical references supplied anatomical information only. No downloaded commercial trees, textures or baked vendor renderings. |
| Sand and grass, 8 images | Native `docs/generation-log.md` entries of 16 November for the 1.6 orthophotos and West headland grass source. OpenAI gravel and coastal grass use the project's own palette. See `generator/views/crescent-shore-170-20261116/build_textures.py`, the 1.8 `build_textures.py` and `bake_grass_detail.py`. These include tile detail, gradients and normals. | Owner images and GPT Image output under the customer terms below. The old two beach textures were dropped. |
| Humus, 3 images | `generator/views/crescent-shore-180-20261116/build_textures.py` mixes two Poly Haven 1K color and normal sets with Locus's generated 1.7 forest floor. Shade in the upland bake is analytical. | Original terrain and GPT Image output, plus CC0. The public credit and links name both assets. |
| Terrain fades, 3 images | The authored gravel, grass and forest blend factors. Web export packs them into alpha, avoiding the exporter's glass material interpretation. | Procedurally drawn by Locus. |
| Lighting and sky, 6 files | Owner draft `84a7d07a340a550fd10531ee8b593b78c17374e6e023fb3e09d6611dede26689` and edits documented under the 14 November full reconstruction and 1.4 day/night entries, followed by 16 November 1.7 clean sky sectors. The 1.8 `extract_skybox_standees.py` horizon cleanup uses the clean sky. Includes the IBL, mask, aligned day and night maps and native encodings. No external HDRI. | Owner source and OpenAI and Google image outputs. No foreground render or commercial tree image used in the sky. |
| Water depth, 1 file | Native `build_surf_alignment.py` authored a 16-bit elevation field. [strand.py](../scripts/crescent/strand.py) regrades the mesh and field together, accounting for the changed waterline. | Locus procedural survey and modifications. |
| Geological and timber relief, 6 new images | [model.py](../scripts/crescent/model.py) creates headlands, tide rocks, sand deposits, beach wood and torn branches in Blender. [headlands.py](../scripts/crescent/headlands.py) and [strand.py](../scripts/crescent/strand.py) synthesize basalt, silvered cedar and shell sand color and normal maps. | Locus originals built from seeded numerical fields and geometry. No model, scan or photographic texture input. |
| Sound | [surf.py](../scripts/crescent/surf.py) makes independent seamless stereo swash and distant-sea PCM layers from seeded noise and filtered envelopes. The Web conversion uses AAC. The separate [reef.py](../scripts/crescent/reef.py) export for Tropical Shallow Bay has its own receipt. | Locus procedural synthesis without recordings, samples or music. |
| Cover | A clean full-resolution Chrome render of the rebuilt coast with advancing white water. A subsequent edit moves nearly coincident needles in the opposite direction from the camera. | First-party render of the reviewed layers above. |

The [OpenAI Services Agreement, section 4](https://openai.com/policies/services-agreement/)
assigns output rights to the customer where permitted by law. The
[Gemini API generated content terms](https://ai.google.dev/gemini-api/terms#use-generated)
disclaim provider ownership of generated content. The generation records
identify the owner-supplied inputs. These terms alone would not clear
third-party inputs or imply an exclusive copyright in generated images.

[Forest Leaves 03](https://polyhaven.com/a/forest_leaves_03) and
[Brown Mud Leaves 01](https://polyhaven.com/a/brown_mud_leaves_01) use
[Poly Haven's asset license](https://polyhaven.com/license),
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), including
redistribution of editable assets. [Locus asset notices](https://enterlocus.com/asset-rights/)
cover other first-party rights. This edition has no Gallery download or
Locus Example License grant.

## Exclusions

The builder pins the complete private source, then copies only 297 approved
geometry groups and 28 materials into a fresh USD layer. It checks texture
paths and hashes, mesh bindings and the exported scene. It omits legacy
third-party tree libraries and their renderings, the former `Mat_Prop_*`
family of cliff, driftwood and rock props, source thumbnails and the
previous audio files. Rights to share underlying models and sounds acquired
through resellers were not established. No commercial-only substitutes,
stock sounds, Supporter content or original Place archives are served.
The owner-reviewed source identity, rather than a scan for labels alone,
bounds what the builder reads.

## Rebuild and verify

Use a private workstation with the matching input, an approved cover,
Studio toolkit `c6e428090e53`, Python 3.12, NumPy, SciPy, Pillow, usd-core,
Blender 5.3 on PATH, FFmpeg and the repository's locked Node packages.
The cover for this receipt is the 2464 × 1386 capture with yaw −53°,
pitch −6.2°, hour 14.73 and position (0.42, −2.41, −3.51) in View-only mode.
Keep the original capture for exact reproduction.

```sh
pnpm install --frozen-lockfile
python3 scripts/crescent/build.py "$SOURCE" "$FRESH_OUTPUT" --toolkit "$TOOLKIT" --cover "$COVER"
python3 scripts/crescent/verify.py "$FRESH_OUTPUT" --private
python3 scripts/crescent/reef.py "$FRESH_REEF_OUTPUT"
```

A straight re-export of the static edition needs **only** the sanitized
Studio Place and the locked toolchain. It does not open the historical input,
read an external texture directory or rerun any generative service.

```sh
python3 scripts/crescent/build.py "$CLEAN_STUDIO_PLACE" "$FRESH_OUTPUT" --web-only
python3 scripts/crescent/verify.py "$FRESH_OUTPUT"
```

The verifier independently pins the reviewed handoff. It fails on changed
bytes, unlisted files or external glTF references. Changes in encoders,
private archive metadata or content can yield new hashes. Investigate and
review them before updating the reference. A study capture cannot serve
as a release receipt. Only the exact asset files and the fields from
`view.json`, `attribution.json` and `support.json` go into the site. Keep all
other authoring data outside the static root.

## Visual acceptance

The surveyed coast uses coupled rising and receding water, a wet film over
visible sand, broken foam and shore spray. A broad opaque band obscured
the grains and a single straight wave front looked artificial. The
low-angle cloud layer is opt-in and fades for night and sky events. The
tree line and beach deposits use local contact shade. Studio demonstrates
the private geometry and packaging. Its sand and water shader differs
from WebGL, so use browser captures to review the site.

[tree_detail.mjs](../scripts/crescent/tree_detail.mjs) leaves all woodland
groups with a vertex within 22 metres of the central viewpoint untouched.
Each more distant group is assigned an error budget in metres based on
its nearest point, with extra weight on the authored UVs. Changed primitives
get new index lists, preserving the data used by nearby instances.
This yields one 21,254,200-byte GLB for desktop and headset, with 695,191
triangles. Entering XR needs no additional geometry download. The canonical
Studio source retains its original resolution.

In 1440 × 810 Chrome captures the forward sea frame remained identical.
On the forest side, mean absolute color change was 1.90 on a scale of
0–255. The latter view went from 273 draws and 914,202 triangles to 194
draws and 670,012 triangles. These desktop frustum measurements do not
predict frame rate in an actual headset.

A full mesh scan of the Studio source covered 1,080,169 triangles and 220,410 candidate pairs
with zero skipped or degenerate geometry and zero reported coplanar pairs.
The previous Tropical Shallow Bay frame and the updated frame matched
pixel for pixel in a 1440 × 810 static comparison. Verify actual headset
comfort, legibility and performance separately.
