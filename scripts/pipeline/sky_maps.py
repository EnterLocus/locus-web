"""Prepare one reusable set of sky maps. Offline input only, from NASA SVS.

The files are independent of Gallery packages. An explicit, complete set with
matching checksums is required when --sky-sources is used.
"""
import hashlib
import subprocess
from pathlib import Path

SVS = "https://assets.science.nasa.gov/content/dam/science/cds/svs/a000000/"
STAR_MAPS = SVS + "a004800/a004851/"
LUNAR = SVS + "a004700/a004720/"
RIGHTS = "https://www.nasa.gov/nasa-brand-center/images-and-media/"
MAPS = (
    ("galaxy", STAR_MAPS + "milkyway_2020_8k_gal.exr",
     "d319113f35e45f7f66f2844f088639cc07cda74a5049299a6098d41e2ade3d28"),
    ("stars", STAR_MAPS + "hiptyc_2020_8k_gal.exr",
     "2c60e46b90e213b3165dcacb348e2c66e5842741abcac0c24102ae772bc53e0c"),
    ("elevation", LUNAR + "ldem_16_uint.tif",
     "45a2b32d56e81ed30db07fead8abc842b249b6511219d9ca2c53f81bc2dc5d62"),
    ("moon", LUNAR + "lroc_color_16bit_srgb_4k.tif",
     "9731fa8af425b6c2f88f277ecca82bf8c603f3743894f64ed7b25c5bfefa22ff"),
)


def verified_inputs(directory: Path):
    for key, url, expected in MAPS:
        path = directory / url.rsplit("/", 1)[1]
        with path.open("rb") as stream:
            digest = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest() != expected:
            raise ValueError(f"Unrecognized sky map: {path.name}")
        yield key, path


def convert_maps(directory, store, encode):
    # Downsample in linear light before encoding the two EXRs. The stellar
    # layer stores integrated flux, the galaxy stores a power-law signal.
    paths = list(verified_inputs(directory))
    urls = {}
    for key, path in paths:
        if key == "elevation":
            # The lit disc samples the near hemisphere alone, longitude
            # -90..+90. Pack elevations in metres as (z + 6928) / 16384.
            # Original LOLA unsigned samples are (z + 10000) / 0.5.
            height = subprocess.check_output([
                "ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1",
                "-vf", "crop=iw/2:ih:iw/4:0,scale=1536:1536:flags=lanczos,"
                "format=gray16le,lut=y='clip(2*(val-6144),0,65535)',format=gray",
                "-c:v", "png", "-f", "image2pipe", "-",
            ])
            height, _, _ = encode(height, 1536, 1536, fmt="PNG", grayscale=True)
            urls["elevationUrl"] = store.put_bytes("sky-lunar-elevation", "png", height)
            continue
        width = 2048 if key == "moon" else 4096
        scale = f"scale={width}:{width//2}:flags={'area' if key == 'stars' else 'lanczos'}"
        if key == "galaxy":
            scale += ",format=gbrp16le,lutrgb=r=gammaval(0.45455):g=gammaval(0.45455):b=gammaval(0.45455)"
        if key == "stars":
            # A linear grayscale plate gives a stable PSF when filtered down
            # in stereo. Disable quantisation of isolated points.
            scale += ",format=gbrp16le,format=gray"
        raw = subprocess.check_output([
            "ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1",
            "-vf", scale, "-pix_fmt", "gray" if key == "stars" else "rgb24",
            "-c:v", "png", "-f", "image2pipe", "-",
        ])
        ext = "png" if key == "stars" else "webp"
        if ext == "webp":
            raw, _, _ = encode(raw, width, width//2, quality=92)
        else:
            # These R8 samples represent flux. Discard ancillary source
            # gamma metadata which some PNG readers apply even to data.
            raw, _, _ = encode(raw, width, width//2, fmt="PNG", grayscale=True)
        urls[key + "Url"] = store.put_bytes("sky-" + key, ext, raw)
    notes = {
        "credit": "Ernie Wright, NASA/Goddard Space Flight Center Scientific Visualization Studio",
        "sources": [
            {"label": "Deep Star Maps 2020", "url": "https://science.nasa.gov/svs/deep-star-maps-2020/",
             "data": "Gaia DR2 (ESA/Gaia/DPAC), Hipparcos and Tycho-2"},
            {"label": "CGI Moon Kit", "url": "https://science.nasa.gov/svs/cgi-moon-kit/",
             "data": "LRO Camera (NASA/GSFC/Arizona State University), LRO Laser Altimeter (NASA/GSFC)"},
        ],
        "rightsURL": RIGHTS,
        "changes": "Resampled to WebP and PNG. Stellar flux converted to luminance. Near-side terrain rescaled to 8-bit. Color, orientation, lighting, "
                   "apparent scale, phases and eclipse timing are artistic simulations.",
        "files": [{"key": key, "url": url, "sha256": sha} for key, url, sha in MAPS],
    }
    return urls, notes
