# Snowy Alpine Ridge on the Web

The site serves a first-party edition under the familiar View ID
`destination.snowy-alpine-ridge`. Its private working Place is
`destination.snowy-alpine-ridge-web` 1.1.6. The Gallery importer still
excludes the App package. This edition has its own [receipt](../scripts/winter/reviewed.json).
The owner can distribute the work and its editable inputs. Visitors receive
the Web edition under the [content notice](../CONTENT_LICENSES.md). No
general permission to extract or redistribute the artwork is granted.

## Input record

The [input list](../scripts/winter/inputs.json) pins 14 files. The private
owner archive is `Locus Web/Current/destination.snowy-alpine-ridge-web/1.1.6-79918096bf`.
The following files in its `Source/Treeline` folder can be inspected and
replanted independently of a Library build.

* Locus Treeline, seed **3710**, supplies the editable terrain and distant
  ribbon geometry, placements, repaint instructions and the original
  procedural tree, granite and talus meshes. See the planting and rock
  records in [EnterLocus/locus at 1f568c7da](https://github.com/EnterLocus/locus/tree/1f568c7da/generator/woodland)
  and the [portable landscape input description](https://github.com/EnterLocus/locus/blob/1f568c7da/generator/views/free-forest-1228/README.md).
  The Web variants of `scarp.py` and `horizons.py` are included and hashed.
  The source retains the original terrain grid. All surface textures,
  branches, tree silhouettes and contact shadows come from this planting
  and original procedural material work.
* A Locus destination JSON supplies the scale, environment settings, cue
  positions, localized descriptions and filenames. Only those metadata
  fields are selected. The preparation step never traverses a Library
  archive or copies the template's images, sound, materials or provenance.
* [Drifts](../scripts/winter/drifts.py) changes the slope, normals and burial
  at the bases of the stones. [Firn](../scripts/winter/firn.py) creates the
  surface layers. [Rime](../scripts/winter/rime.py) adjusts the crown atlas.
  Six distant belts and 152 small projected saplings extend the 216 trees
  and six moving saplings around the landing.
* [Massif](../scripts/winter/massif.cpp) generates the directional terrain,
  glaciated faces, atmosphere and separate day and night exposures at
  12,288 × 6,144. The sky, sun and weather remain adjustable. Browser
  captures are used for the thumbnail only.
* [Wind](../scripts/winter/wind.py) generates a 43 s stereo bed, a 33 s
  conifer layer and two occasional gusts from filtered noise. No sampled
  recordings, music, third-party model packs, paid generations or native
  panorama pixels are included.

## Owner rebuild

Use the archived inputs with Python 3.12, NumPy, SciPy, Pillow, PyPNG,
usd-core, clang++, ffmpeg, Blender and the Node dependencies from the lockfile.
`TOOLKIT` points to Locus Studio for Mac toolkit `c6e428090e53`. Use new
output paths. Keep the authoring material and the private Place off the CDN.

```sh
python3 -B scripts/winter/prepare.py "$RIDGE/Source/Treeline" "$WORK/plot"
python3 -B scripts/winter/build.py "$WORK/plot" "$TOOLKIT" "$WORK/render" --cover "$RIDGE/Source/cover.png"
python3 -B scripts/winter/web.py "$WORK/render/"*.locusplace "$WORK/transfer"
python3 -B scripts/winter/verify.py "$RIDGE/Web" --private "$RIDGE/Place"
```

For a release use the reviewed transfer. Re-encoding or changing the
planting can change bytes. Review every changed digest before updating a
receipt. Follow the [site assembly steps](../README.md#option-a-single-origin-cloudflare-pages)
to include the two owner editions and exclude the retired lagoon. The
[release lock](web-content.lock.json) checks the final asset set.

## Review notes

* The private Place passed package checks, View quality and USD checks.
  The terrain overlap scan checked 80,171 triangles and found zero
  coplanar conflicts. The snowbank and forest were inspected in multiple
  directions at dawn, daylight, twilight and night. Native captures were
  made in Studio, with and without a Room.
* The browser conversion takes 1,637,952 source triangles to 976,468 across
  324 meshes. It bakes the contact mask into a second UV set and reduces
  distant detail. The packed GLB is 21,758,580 bytes. The skyline has one
  edge per column and fits into a 16 KiB angular profile.
* A blue sliver in the near bank traced to an inverted triangle. Protecting
  narrow edges in the simplifier kept all 94,186 snow faces aligned after
  compression. [The Gallery run](../scripts/verify_gallery.mjs) checks that
  alignment on the decoded WebGL geometry. The final release review also
  checked the joins within the first 24 m, close crops and consecutive
  snowfall frames.
* The spruce belts are projected farther away and lose volume if approached.
  The panorama beyond the walkable terrain has no translational parallax.
  Studio, browsers and a simulated XR session do not establish physical
  headset comfort or a sustained refresh rate.
