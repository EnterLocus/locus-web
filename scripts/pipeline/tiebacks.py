"""Swept window cords and turned buttons for the reviewed Ocean Line car.

The twelve tiebacks use the same two surfaces. Work on complete solids in
the source frame, before mesh packing. X runs along the windows, Y is up.
The reference dimensions below are in millimetres from a stud at Y=1200.
"""
from math import cos, dist, hypot, sin, tau

# Signed direction from a stud into the gathered linen.
STUDS = ((-3.877, 1), (-2.743, -1), (-2.497, 1),
         (-.543, -1), (-.057, 1), (1.897, -1))


def _path():
    # Slip from behind the button to the face of the curtain, go right
    # around the hem and return behind the folds. Shorter spans on the bend.
    a = (3, 2, 1336)
    for steps, b, c, d in (
        (11, (19, -5, 1326), (31, -14, 1327), (63, -15, 1326)),
        (10, (95, -16, 1325), (109, -7, 1325), (120, -4, 1331)),
        (8, (131, -1, 1337), (131, 0, 1342), (131, 0, 1350)),
        (8, (131, 0, 1358), (130, -3, 1367), (118, -6, 1371)),
        (12, (106, -9, 1375), (40, -12, 1376), (4, 0, 1365)),
    ):
        for i in range(steps):
            s = i / steps
            u = 1-s
            yield tuple(a[k]*u**3 + 3*b[k]*s*u*u + 3*c[k]*s*s*u + d[k]*s**3 for k in range(3))
        a = d
    yield a


def _cord():
    curve = list(_path())
    length = 0.
    rings = []
    for i, center in enumerate(curve):
        a, b = curve[max(i-1, 0)], curve[min(i+1, len(curve)-1)]
        x, y, z = ((q-p)/dist(a, b) for p, q in zip(a, b))
        h = hypot(x, z)
        up, front = (-x*y/h, h, -z*y/h), (-z/h, 0, x/h)
        length += dist(a, center)
        # Advance the crown through a stationary section. Rotating the
        # ring itself creates a faceted silhouette on a tight lay.
        v = length / 56.
        ring = []
        for j in range(16):
            t = tau * j/16
            radius = 7.34 + .36*cos(tau*3*(j/16 + v))
            point = tuple(center[k] + radius*(up[k]*cos(t)+front[k]*sin(t)) for k in range(3))
            ring.append((point, (j/16, v)))
        rings.append(ring)
    return rings


def _button():
    # The back lip stops just shy of the linen. Form the bead, a shallow
    # cove and a polished central boss on a single revolved profile.
    rings = []
    for r, z in (
        (8.5, 1341), (9.5, 1338), (9.4, 1329), (10.8, 1327), (15.8, 1326),
        (17.6, 1324), (17.9, 1322), (17.1, 1320.4), (16.0, 1319.7),
        (14.9, 1320.4), (14.3, 1321.8), (13.6, 1321.6), (13.1, 1320.7),
        (12.5, 1321.1), (11.9, 1322.2), (10., 1322.5), (7.1, 1322),
        (5.7, 1321.1), (5.2, 1322), (4.4, 1321.4), (4., 1319.5),
        (2.7, 1318.3), (1.3, 1318),
    ):
        ring = []
        for j in range(32):
            t = tau*j/32
            x, y = r*cos(t), r*sin(t)
            ring.append(((x, y, z), (.5+x/38, .5+y/38)))
        rings.append(ring)
    return rings


def shape(rings, cord):
    points, faces, corners = [], [], []
    n = len(rings[0])
    for side in (1, -1):
        for stud, along in STUDS:
            base = len(points)
            for i, ring in enumerate(rings):
                for j, ((x, y, z), uv) in enumerate(ring):
                    points.append((stud + x*.001*along, 1.2 + y*.001, z*.001*side))
                    if not i:
                        continue
                    a = (i-1)*n
                    b = (j+1) % n
                    ids = (a+j, a+b, a+n+b, a+n+j)
                    if (along*side < 0) == cord:
                        ids = ids[::-1]
                    faces.append(tuple(base+k for k in ids))
                    for k in ids:
                        u, v = rings[k//n][k % n][1]
                        corners.append((1. if cord and not b and k % n == 0 else u, v))
            # A stud occludes the back of the dome and both cord ends.
            if not cord:
                end = len(points)-n
                face = tuple(range(end, end+n))
                if along*side > 0:
                    face = face[::-1]
                faces.append(face)
                corners.extend(rings[-1][j-end][1] for j in face)
    return points, faces, corners


def welting(seats):
    """Sweep a 5.6 mm fabric cord around the sewn edge of each pad.

    Control points follow the quarter of the seam measured at the meeting
    of the original five fabric panels. +Y is up in the source mesh.
    """
    import math
    radius = .0028
    corner = [(.23389, .3124, .4514), (.23389, .3464, .4514),
              (.23330, .3624, .4507), (.23055, .3749, .4480),
              (.22605, .3815, .4458), (.22050, .3863, .4458),
              (.20820, .3903, .4502), (.17860, .3914, .4514),
              (.1400, .3914, .4514)]
    edge = corner + [(-x, z, y) for x, z, y in reversed(corner)]
    edge += [(-x, -z, y) for x, z, y in edge]
    sides, rows = 8, len(edge)
    points, faces = [], []
    for x0, z0 in seats:
        base = len(points)
        for j, (x, z, y) in enumerate(edge):
            a, b = edge[j-1], edge[(j+1) % rows]
            # Normal in the plane of the closed seam.
            tilt = math.atan2(a[0]-b[0], b[1]-a[1])
            for i in range(sides):
                theta = math.tau*i/sides
                width = radius * math.cos(theta)
                points.append((x0+x+width*math.cos(tilt), y+radius*math.sin(theta),
                               z0+z+width*math.sin(tilt)))
                u, v = base+j*sides, base+((j+1) % rows)*sides
                k = (i+1) % sides
                faces.append((u+i, u+k, v+k, v+i))
    return points, faces


def install_welt(source, seats):
    import bpy
    mesh = bpy.data.meshes.new('Welt')
    points, faces = welting(seats)
    mesh.from_pydata(points, [], faces)
    for p in mesh.polygons:
        p.use_smooth = True
    fabric = bpy.data.materials.new('Bottle green braid')
    if fabric.node_tree is None:
        fabric.use_nodes = True
    bsdf = next(n for n in fabric.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs['Base Color'].default_value = (.042, .175, .089, 1)
    bsdf.inputs['Roughness'].default_value = .86
    mesh.materials.append(fabric)
    obj = bpy.data.objects.new('Welt', mesh)
    source.users_collection[0].objects.link(obj)
    obj.parent = source.parent
    obj.matrix_world = source.matrix_world
    obj["locusStud"] = True
    bpy.context.view_layer.update()


def _finish(name, cord):
    import bpy
    import numpy as np
    mat = bpy.data.materials.new(name)
    if mat.node_tree is None:
        mat.use_nodes = True
    node = mat.node_tree
    bsdf = next(n for n in node.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs['Metallic'].default_value = .0 if cord else .71
    bsdf.inputs['Roughness'].default_value = .74 if cord else .38
    rng = np.random.default_rng(8853)
    size = 256
    y, x = (np.indices((size, size))+.5)/size
    noise = rng.normal(0, 1, size=x.shape)
    if cord:
        # Bias-cut yarn following the lay. A narrow ochre strand runs
        # through the deep green cotton, with three shaded interstices.
        x = (x+y) % 1
        crown = np.cos(tau*3*x)
        twist = np.sin(tau*(21*x - 41*y)+.11*noise)
        fibrils = np.sin(tau*(48*x - 92*y)+.44*noise)
        light = (.87+.13*crown-.40*np.maximum(-crown, 0.)**4)
        light *= 1+.153*twist+.109*fibrils+.079*noise
        base = (51, 121, 95)
        trim = (192, 156, 91)
        strand = np.clip(1.4-32*abs(x-1/3),0,1)
        color = np.array(base)+(np.subtract(trim,base)*strand[:, :, None])
    else:
        radius = np.hypot(x-.5, y-.5)*38
        light = 1+.038*noise+.036*np.sin(tau*radius*1.57)
        for cut in (5.2, 12, 14.3):
            light *= 1-.50*np.exp(-((radius-cut)/.43)**2)
        color = (224, 177, 111)
    rgba = np.ones((size, size, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(color * light[:, :, None] / 255., 0., 1.)
    img = bpy.data.images.new(name, width=size, height=size, alpha=False)
    img.pixels.foreach_set(rgba.reshape(-1))
    img.update()
    img.pack()
    tex = node.nodes.new("ShaderNodeTexImage")
    tex.image = img
    node.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    return mat


def _shade_folds(mesh):
    # The original visibility chart fits less than a single texel across
    # some folds. Store a softer contact lobe in the linen vertices.
    from math import exp
    path = list(_path())
    colors = mesh.color_attributes.new(name='Gather', type='BYTE_COLOR', domain='POINT')
    for v, c in zip(mesh.vertices, colors.data):
        x, y, z = v.co
        shade = 1.
        if abs(y-1.2) < .085 and 1.31 < abs(z) < 1.38:
            for stud, along in STUDS:
                u = (x-stud)*along
                if 0 < u < .139:
                    q = (1000*u, 1000*(y-1.2), 1000*abs(z))
                    gap = max(0., min(dist(q,p) for p in path) - 7.4)
                    shade -= .64 * exp(-gap*gap/(2*13**2))
                    break
        c.color = (shade, shade, shade, 1)
    mesh.color_attributes.active_color = colors


def install():
    import bpy
    source = bpy.data.objects['Car_linen']
    _shade_folds(source.data)
    for name, rings, cord in (('Twill', _cord(), True), ('Rose', _button(), False)):
        mesh = bpy.data.meshes.new(name)
        points, faces, uv = shape(rings, cord)
        mesh.from_pydata(points, [], faces)
        chart = mesh.uv_layers.new(name='st').data
        for corner, coord in zip(chart, uv):
            corner.uv = coord
        for poly in mesh.polygons:
            poly.use_smooth = True
        mesh.materials.append(_finish(name, cord))
        obj = bpy.data.objects.new(name, mesh)
        source.users_collection[0].objects.link(obj)
        obj.parent = source.parent
        obj.matrix_world = source.matrix_world
        obj['locusStud'] = True
    bpy.context.view_layer.update()
