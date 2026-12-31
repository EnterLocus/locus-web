"""Edits in the coordinate system of a reviewed contact mesh, before GLB packing."""

import json
from pathlib import Path
import subprocess


# This particular source has a dilated sky matte around one narrow trunk
# and a single stray patch of floating leaf. Bind only this surveyed version.
PALM_ATLAS = "2ebc9f05aac06c01bd41b7b3a7aea4e63409f695de821da17950bce7e78f3228"


def grounded_triangles(indices, points):
    """Keep connected components meeting the waterline, including small rocks."""
    parent = list(range(len(points)))

    def find(i):
        while i != parent[i]:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(0, len(indices), 3):
        a, b, c = indices[i:i+3]
        root = find(a)
        parent[find(b)] = parent[find(c)] = root
    grounded = {find(i) for i, (_, y, _) in enumerate(points) if y < .02}
    return [i for i in indices if find(i) in grounded]


def seal_sand(indices, points, uv):
    """Fill only the closed, inland gap in the shadow on the low dune.

    Preserve the outline of each grounded rock as well as all natural
    openings high in the palm fronds. Walk manifold boundary edges once.
    """
    border = set()
    for i in range(0, len(indices), 3):
        a, b, c = indices[i:i+3]
        for x, y in ((a, b), (b, c), (c, a)):
            if (y, x) in border:
                border.remove((y, x))
            else:
                border.add((x, y))
    next_vertex = dict(sorted(border))
    if len(next_vertex) != len(border):
        raise ValueError("Non-manifold contact boundary")
    count = 0
    while next_vertex:
        start, step = next_vertex.popitem()
        ring = [start]
        while step != start:
            ring.append(step)
            step = next_vertex.pop(step)
        if not all(.15 < points[k][1] < 2.0 for k in ring):
            continue
        contour = [uv[k] for k in ring]
        result = subprocess.run(["node", str(Path(__file__).with_name("fill_contour.mjs"))],
                                input=json.dumps(contour), text=True,
                                stdout=subprocess.PIPE, check=True)
        faces = json.loads(result.stdout)
        # Earcut returns counter-clockwise faces. Wind them against the
        # existing open boundary so that the new surface has no seam.
        area = sum(q[0]*r[1]-q[1]*r[0] for q, r in zip(contour, contour[1:]+contour[:1]))
        if area > 0:
            faces.reverse()
        indices.extend(ring[k] for k in faces)
        count += 1
    return count


def rig_palm(mesh):
    # Work in atlas texels. Borrow the adjacent palm's shaded strip of
    # bark for the thin stem lost to the edge padding. Keep its lean,
    # widen its silhouette slightly for minification, feather both ends.
    points, uv = mesh['positionsMeters'], mesh['textureUV']
    mesh['indices'] = grounded_triangles(mesh['indices'], points)
    if seal_sand(mesh["indices"], points, uv) != 1:
        raise ValueError("Unexpected contact contour")
    count = 0
    for i, (u, v) in enumerate(uv):
        x, y = u * 4096, v * 556
        if not (258 < y < 295):
            continue
        t = (y - 258) / 37
        axis = 1550 + 7.7 * t
        if abs(x - axis) > 4:
            continue
        weight = min(1., t * 8, (1-t) * 6)
        points[i][0] -= .025 * (x - axis) * weight
        uv[i] = [(1622.8 + t * 4.4 + (x-axis) * .76) / 4096, (268 + 32*t) / 556]
        count += 1
    if not count or not mesh['indices']:
        raise ValueError('Contact proxy does not match the reviewed atlas')
    refine_rise(mesh)


def refine_rise(mesh, max_rise=10./556):
    """Resolve the foreshore curvature without subdividing distant flat areas.

    Adaptive bisection only along the elevation axis. Both neighbours
    of a long edge see the same midpoint and keep their original winding.
    """
    points = mesh["positionsMeters"]
    uv = mesh["textureUV"]
    triangles = mesh["indices"]
    refined = []
    midpoints = {}

    def split(a, b, c):
        va, vb, vc = uv[a][1], uv[b][1], uv[c][1]
        ab, ac, bc = abs(va-vb), abs(va-vc), abs(vb-vc)
        if max(ab, ac, bc) <= max_rise:
            refined.extend((a, b, c))
            return
        if bc > ab and bc >= ac:
            a, b, c = b, c, a
        elif ac > ab:
            a, b, c = c, a, b
        edge = (min(a, b), max(a, b))
        if edge not in midpoints:
            midpoints[edge] = len(points)
            for data in (points, uv):
                data.append([.5*(x + y) for x, y in zip(data[a], data[b])])
        m = midpoints[edge]
        split(a, m, c)
        split(m, b, c)

    for i in range(0, len(triangles), 3):
        split(*triangles[i:i+3])
    mesh["indices"] = refined
