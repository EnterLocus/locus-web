"""Prepare Locus Package v2 black-hole lookup tables for WebGL 2.

PNG image decoders in browsers lose the low byte, can premultiply by the
frequency shift, and may apply a transfer function. Read raw codes here.
Keep the signed coverage vector intact across the azimuth wrap. No
executable code, original archive or full precision source travels with it.
"""
import gzip
import io
import math


def _read_png(data, channels, max_width, max_height):
    import numpy as np
    import png

    w, h, rows, info = png.Reader(bytes=data).read()
    if (not 0 < w <= max_width or not 0 < h <= max_height or
            info['planes'] != channels or info['bitdepth'] != 16 or info['interlace']):
        raise ValueError("Unexpected black-hole table format")
    result = np.empty((h, w * channels), dtype=np.uint16)
    for i, row in enumerate(rows):
        result[i] = row
    return result.reshape(h, w, channels)


def _filtered(codes, max_width, max_height):
    # Box-filter exact multiples in code space. Preserve the 16-bit linear
    # data even for dimensions that aren't powers of two.
    import numpy as np

    h, w, c = codes.shape
    sx, sy = max(1, math.ceil(w / max_width)), max(1, math.ceil(h / max_height))
    if sx == sy == 1:
        pixels = codes.astype(np.float32)
    elif w % sx == 0 and h % sy == 0:
        pixels = codes.reshape(h // sy, sy, w // sx, sx, c).mean((1, 3), dtype=np.float32)
    else:
        from PIL import Image
        size = (w // sx, h // sy)
        pixels = np.stack([np.asarray(Image.fromarray(codes[:, :, i].astype(np.float32))
                                      .resize(size, Image.Resampling.BOX)) for i in range(c)], axis=2)
    return pixels / 65535.0


def _deflection(lens):
    # Table index is logarithmic in distance from the capture cone.
    r, g = lens[0, :, 0].astype('float64'), lens[0, :, 1]
    return ((r * 65536 + g) * (8.0 * math.pi / 4294967295)).astype('<f4')


def _crossings(data, width, height):
    import numpy as np

    hits = _filtered(data, width, height)
    hits[:, :, 1:3] = hits[:, :, 1:3] * 2 - 1
    hits[:, :, 3] *= 2
    # Drop unmapped texels but retain one texel of radius & frequency
    # padding for the entire bilinear footprint, wrapping around the pole.
    covered = np.abs(hits[:, :, 1:3]).max(axis=2) > .0001
    covered = covered | np.roll(covered, 1, 1) | np.roll(covered, -1, 1)
    keep = covered.copy()
    keep[1:] |= covered[:-1]
    keep[:-1] |= covered[1:]
    hits[~keep] = 0
    return hits.astype('<f2')


def convert_hole(spec, member, store, slug):
    import numpy as np

    if spec['version'] != 1:
        raise ValueError('Unsupported black-hole revision')
    lens = _deflection(_read_png(member(spec['lensTable']), 3, 8192, 1))
    disc = _read_png(member(spec['discMap']), 4, 8192, 4096)
    noise = _read_png(member(spec['discTexture']), 1, 8192, 8192)
    radiance = _read_png(member(spec['glowTexture']), 3, 4096, 2048) if spec.get('glowTexture') else None

    def variant(compact):
        polar = _crossings(disc, 2048, 1024 if compact else 2048)
        n = _filtered(noise, 1024 if compact else 2048, 1024)
        n = np.rint(n * 255).astype('uint8')
        if radiance is not None:
            halo = _filtered(radiance, 1024, 512)
            halo = np.rint(255 * np.sqrt(halo)).astype('uint8')
        else:
            halo = np.zeros((1, 1, 3), dtype='uint8')
        # Single fetch and inflate. Largest alignment first so all typed
        # arrays can share the output buffer without padding or copies.
        data = io.BytesIO()
        with gzip.GzipFile(fileobj=data, mode='wb', mtime=0, compresslevel=6) as f:
            for field in (lens, polar, n, halo):
                f.write(np.ascontiguousarray(field).data)
        url = store.put_bytes(slug + ('-orbit-small' if compact else '-orbit'), 'bin', data.getvalue())
        return dict(url=url, lensWidth=len(lens), polar=list(polar.shape[1::-1]),
                    noise=list(n.shape[1::-1]), halo=list(halo.shape[1::-1]))

    out = {key: spec[key] for key in ('yawDegrees', 'elevationDegrees', 'disc', 'drift',
                                      'observerRadius', 'discMapMaxAngleDegrees', 'flares',
                                      'doppler', 'glow') if key in spec}
    # Grade the Web rendition for SDR. Keep the approaching side legible,
    # leave room for individual hot spots and avoid clipping the pale core.
    source = spec['disc']
    out['disc'] = dict(source, exposure=source['exposure']*.9,
                       peakTemperatureKelvin=source['peakTemperatureKelvin']*.88,
                       contrast=min(3, source['contrast']*1.45))
    out['glow'] = spec.get('glow', 0)*.64
    out['doppler'] = spec.get('doppler') or .65
    out.update(tables=variant(False), compact=variant(True))
    return out
