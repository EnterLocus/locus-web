"""Coupled beach relief, 16-bit water survey, and procedural tidal sediments."""
from __future__ import annotations

import numpy as np
from PIL import Image
from pxr import UsdGeom, Vt
from scipy.interpolate import LinearNDInterpolator
from scipy.ndimage import gaussian_filter


def smooth(low, high, x):
    a = np.clip((x - low) / (high - low), 0., 1.)
    return a * a * (3. - 2. * a)


def lower_strand(x, y, z):
    """Slope the upper beach gently. Cut tidal channels in the lower slope.

    Y is elevation in metres from still water. Avoid the reefs both far
    offshore and to either side and preserve the lip under the room.
    """
    anchor = 1. - smooth(24., 42., np.abs(x))
    anchor *= smooth(-1.06, -.24, y) * (1. - smooth(.50, .811, y))
    bends = .066 * np.cos(.56*x + .16*z) + .045*np.sin(.245*x-.23*z)
    bends += .018*np.sin(1.33*x+.47*z) + .012*np.cos(2.2*x-.14*z)
    return anchor * (-.113 - .064*smooth(.0, .36, y) + bends)


def grade(stage, bed_path, shore):
    level = shore["frame"]["translationMeters"][1]
    surface = stage.GetPrimAtPath("/root/Root/Terrain_Beach/Terrain_Beach")
    mesh = UsdGeom.Mesh(surface)
    points = np.array(mesh.GetPointsAttr().Get())
    pts = points.T
    x, z, h = pts[0], -pts[1], pts[2]
    h += lower_strand(x, h - level, z)
    vv = Vt.Vec3fArray.FromNumpy(points)
    mesh.GetPointsAttr().Set(vv)
    mesh.GetExtentAttr().Set(UsdGeom.PointBased.ComputeExtent(vv))
    # Vertex normals from the actual triangle fans include the little swales.
    fans = np.asarray(mesh.GetFaceVertexIndicesAttr().Get()).reshape(-1,3)
    a,b,c = points[fans].transpose((1,0,2))
    face = np.cross(b-a, c-a)
    normals = np.zeros_like(points)
    for i in fans.T:
        np.add.at(normals,i,face)
    normals /= np.maximum(1.e-9,np.linalg.norm(normals,axis=1,keepdims=True))
    if np.median(normals[:,2]) < 0.:
        raise ValueError("Beach winding flipped")
    mesh.CreateNormalsAttr().Set(Vt.Vec3fArray.FromNumpy(normals))
    mesh.SetNormalsInterpolation("vertex")

    # Replace only the disturbed part of the original survey. The web and
    # the native renderer sample the same texel centres and same units.
    bed = shore["bed"]
    low, high = bed['heightRangeMeters']
    extent = np.array(bed['sizeMeters'])
    origin = np.array(bed['centerMeters']) - extent*.5
    with Image.open(bed_path) as source:
        source_heights = np.asarray(source, dtype='f8')/65535. * (high-low) + low
    shape = source_heights.shape
    axes = [origin[i] + (np.arange(n) + .5)*extent[i]/n +
            shore['frame']['translationMeters'][i*2] for i,n in enumerate(shape[::-1])]
    u,v = np.meshgrid(*axes)
    near = ((np.abs(u) < 44.) & (np.abs(v+9.) < 12.) &
            (source_heights > -1.35) & (source_heights < .943))
    bed_sample = LinearNDInterpolator(np.column_stack((x,z)), h - level)
    source_heights[near] = bed_sample(u[near],v[near])
    if not np.isfinite(source_heights).all():
        raise ValueError("Incomplete survey")
    codes = np.clip((source_heights-low)/(high-low),0.,1.) * 65535.
    Image.fromarray(codes.round().astype('uint16')).save(bed_path)


def sediment(here):
    """Original 3.8 metre quartz-sand tile. mm-scale shell/rock fragments."""
    rng = np.random.default_rng(70134)
    n = 2048
    def noise():
        return rng.standard_normal((n,n),dtype='f4')
    def wind(length, breadth):
        a = gaussian_filter(noise(), (breadth, length), mode='wrap')
        return a / np.std(a)
    fine = noise()
    scuff = wind(3.7, 1.03)
    wash = wind(11., 4.18)
    spread = wind(29., 15.7)
    rough = 2.84 * spread + 3.7*wash + 6.7*scuff + 12.4*fine
    tone = 2.76*wash - 3.37*spread
    rgb = ([180., 150., 116.] + rough[...,None] +
           np.asarray([1.,.25,-.43])*tone[...,None])
    height = .083 * fine + .055 * wash + .098 * scuff
    # Irregular pockets deposited by draining surf. Keep the maximum
    # individual fleck small so repetitions do not print through on the flat.
    for _ in range(18700):
        x,y = rng.integers(0,n,2)
        if scuff[y,x]*.81 + wash[y,x] < -.51:
            continue
        phi = rng.uniform(-np.pi,np.pi)
        a = rng.uniform(1.3,5.4)
        b = rng.uniform(.28,.98)*a
        edge = int(a*2.1+1.)
        off = np.arange(-edge, edge+1)
        i, j = np.meshgrid(off,off)
        lookup = ((y+j) % n, (x+i) % n)
        r = np.hypot((i*np.cos(phi)+j*np.sin(phi))/a, (j*np.cos(phi)-i*np.sin(phi))/b)
        k = r + .071*scuff[lookup] + .043*fine[lookup]
        opacity = 1.-smooth(.69, 1.09, k)
        h = np.maximum(0., 1.0-k*k)**.63
        gloss = 33.*(h-.25) - 23.*(i+j)/a
        if rng.random() < .59:
            color = np.array([77., 64., 53.]) + rng.uniform(-24.,41.)
        else:
            color = np.array([201., 186., 159.]) + rng.uniform(-24.,34.)
        rgb[lookup] *= (1. - .37*np.exp(-4.*r*r))[...,None]
        rgb[lookup] += opacity[...,None] * (color + gloss[...,None] - rgb[lookup])
        height[lookup] += h * .37*a
    dy,dx = np.gradient(height)
    normals = np.stack((-dx,dy,np.ones_like(dx)),axis=-1)
    normals /= np.linalg.norm(normals,axis=-1,keepdims=True)
    Image.fromarray(np.clip(rgb,0,255).round().astype('uint8')).save(
        here / 'tex_beach_albedo.jpg',quality=91,subsampling=0)
    Image.fromarray((127.5*(1.+normals)).round().astype('uint8')).save(here / 'tex_beach_normal.png')
