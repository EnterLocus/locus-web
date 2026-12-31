"""Wind-packed surface at 5.8 metres per tile. All fields wrap in U and V."""
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates


def powder(folder: Path, size=2048):
    rng = np.random.default_rng(53561)
    y, x = np.indices((size, size), dtype=np.float32)

    def noise(sx, sy, warp=0.):
        g = rng.standard_normal((sy, sx), dtype=np.float32)
        return map_coordinates(g, [(y+warp)*(sy/size), x*(sx/size)], mode="grid-wrap", order=3)

    # Long, soft asymmetric ridges with a broken lip on the lee side.
    drift = 27*noise(5, 6) + 5*noise(13, 19) + 1.6*noise(45, 35)
    bed = np.zeros_like(x)
    for i in (5, 10, 20, 40, 80, 170, 367):
        strip = noise(i, round(3.3*i), drift * (6/i)**.45)
        bed += (np.tanh(strip*.83)+.16*strip) * (5/i)**.67
    grit = rng.standard_normal(bed.shape, dtype=np.float32)
    chips = np.maximum(grit-2.48, 0.)
    sheltered = .5 + .5*np.tanh(noise(21, 27, drift*.6))
    grit = .9*gaussian_filter(grit, .85, mode="wrap") + .13*grit
    ice = gaussian_filter(chips, 1.55, mode="wrap") * (1.+2.*sheltered)
    depressions = gaussian_filter(np.maximum(noise(118, 190, drift*.12)-2.15, 0.), 2., mode="wrap")
    bed += grit * (.14+.12*sheltered) - 1.27*ice - .36*depressions
    # Keep the global colour neutral. The time of day supplies the blue shadow.
    value = 211 + 3.1*bed + 5*grit - 41*ice - 11*depressions
    albedo = value[:, :, None] + np.array([-3., .3, 4.1], dtype=np.float32)
    dx = np.roll(bed, 1, 1)-np.roll(bed, -1, 1)
    dy = np.roll(bed, -1, 0)-np.roll(bed, 1, 0)
    normal = np.stack((dx*.51, dy*.51, np.ones_like(dx)), -1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    folder.mkdir(parents=True, exist_ok=True)
    Image.fromarray(albedo.clip(0, 255).astype('uint8')).save(
        folder / 'tex_snow_alpine_albedo.jpg', quality=94, subsampling=0)
    Image.fromarray(np.rint(127.5+127.5*normal).astype('uint8')).save(folder / 'tex_snow_alpine_normal.png')
