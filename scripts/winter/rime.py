"""Grow wind-packed snow shelves on the procedural spruce ribbons."""
from __future__ import annotations

import io
import json
from pathlib import Path
import struct

from PIL import Image
import numpy as np
from scipy.ndimage import gaussian_filter, maximum_filter, map_coordinates


def settle(sheet: Image.Image):
    # Each row is a different degree of exposure. The right column also
    # feeds the more distant levels, where individual needles are subpixel.
    w, h = sheet.size
    assert (w, h) == (2048, 2048) and sheet.mode == "RGBA"
    rgba = np.asarray(sheet, dtype=np.float32) / 255.
    y, x = np.indices((h, w), dtype=np.float32)
    rng = np.random.default_rng(4278)

    def field(n):
        a = rng.standard_normal((n, n), dtype=np.float32)
        return map_coordinates(a, [y*(n/h), x*(n/w)], mode="wrap", order=3)

    wind = field(28)*.73 + field(89)*.40 + field(202)*.18
    grain = field(536)
    ice = np.clip(field(64)*.043 + grain*.036, -.09, .12)
    weight = np.choose(np.minimum(2, (y*3/h).astype(int)), [-.81, .28, 1.24]).astype("f")
    load = np.clip(.53 + .52*weight + .53*wind, 0., 1.)
    green = rgba[..., 3]
    twig = gaussian_filter(green, 1.6)
    bank = gaussian_filter(green, 7.1)
    # A tuft carries weight only when it has neighbours at two scales.
    # Grow over its upper lip. Do not fill the gaps between sprays.
    shelter = np.clip((bank-.085)*4.4, 0., 1.)
    crest = maximum_filter(twig, (10, 9), origin=(-4, 0))
    mass = crest*(.75 + .46*load)*(.73+.56*shelter) + .032*grain
    clumps = np.clip((mass-.242)*8., 0., 1.)*np.minimum(load*1.45,1.)
    snow = np.clip(clumps+.075*load, 0., 1.)
    edge = np.clip((bank-.062)*5.4, 0., 1.) * clumps
    closed = np.maximum(green, np.clip(green*1.23+.22*twig, 0., 1.))
    rgba[..., 3] = np.maximum(closed, edge)
    # A cushion sees cool skylight on top and green needles below.
    overhang = np.roll(bank,6,axis=0) - np.roll(bank,-6,axis=0)
    light = .78+.104*load-.159*bank - .32*overhang + ice
    pigment = light[..., None] * np.array([.91, .965, 1.02], dtype="f")
    rgba[..., :3] += (pigment-rgba[..., :3])*snow[..., None]
    return Image.fromarray(np.rint(255.*np.clip(rgba, 0, 1)).astype("uint8"))


def bow(content, body):
    """Give the canopy some snow weight, deforming the wood and attached
    sprays together. No new cards or polygons in the distant forest."""
    def array(k):
        row = content['accessors'][k]
        view = content['bufferViews'][row['bufferView']]
        assert 'byteStride' not in view and row['componentType'] == 5126
        offset = view.get('byteOffset',0)+row.get('byteOffset',0)
        return np.frombuffer(body,'<f4',count=3*row['count'],offset=offset).reshape(-1,3)

    rng = np.random.default_rng(3710)
    for mesh in content['meshes']:
        if not mesh['name'].startswith('Tree_'):
            continue
        group = [p['attributes'] for p in mesh['primitives']]
        height = max(array(a['POSITION'])[:,1].max() for a in group)
        width = rng.uniform(1.02,1.17)
        stretch = rng.uniform(.86,1.01)
        lean = rng.uniform(-.037,.037)
        for a in group:
            p, n = array(a['POSITION']), array(a['NORMAL'])
            x,h,z = p.T
            t = h / height
            radius = np.sqrt(x*x+z*z+.028)
            # Broad, loaded lower tiers and a more slender leader.
            f = width - .132*t*t
            x0 = x.copy()
            dz = .166*(radius-.167)
            h[:] = stretch*h*(.78+.22*t) - dz
            x[:] = x*f+lean*height*t*t
            z *= f
            # Inverse transpose via the deformed tangent frame.
            dx = -.166*x0/radius
            dy = stretch*(.78+.44*t)
            dw = -.166*z/(f*radius)
            ax = 2*t*(lean-.132*x0/height)
            az = -.264*t*z/(f*height)
            n[:,1] = (f*n[:,1]-ax*n[:,0]-az*n[:,2])/(f*dy-ax*dx-az*dw)
            n[:,0] = (n[:,0]-dx*n[:,1])/f
            n[:,2] = (n[:,2]-dw*n[:,1])/f
            n /= np.maximum(np.linalg.norm(n,axis=1,keepdims=True),1.e-6)
            content['accessors'][a['POSITION']].update(min=p.min(0).tolist(),max=p.max(0).tolist())


def shelter(path: Path):
    """Bake into the disposable generation copy, never the input asset."""
    raw = path.read_bytes()
    length = struct.unpack_from("<I", raw, 12)[0]
    content = json.loads(raw[20:20+length])
    body = bytearray(raw[28+length:])
    bow(content,body)
    img, = (t for t in content["images"] if t["name"] == "needles")
    src = content["bufferViews"][img["bufferView"]]
    offset = src["byteOffset"]
    data = body[offset:offset+src["byteLength"]]
    stream = io.BytesIO()
    with Image.open(io.BytesIO(data)) as original:
        settle(original).save(stream, "PNG", compress_level=3)
    layer = stream.getvalue()
    src.update(byteOffset=len(body), byteLength=len(layer))
    body += layer + bytes(-len(layer) % 4)
    content["buffers"][0]["byteLength"] = len(body)
    header = json.dumps(content, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    with path.open("wb") as stream:
        stream.write(struct.pack("<4sIIII", b"glTF", 2, 28+len(header)+len(body), len(header), 0x4E4F534A))
        stream.write(header)
        stream.write(struct.pack("<II", len(body), 0x004E4942))
        stream.write(body)
