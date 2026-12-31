"""Fine geometry, joins and contact in the reviewed Atelier conversion.

The six source cases use the shelf atlas, whose projection collapses on
the ends. Form the boards, hinged spine and recessed leaves in the original
footprint. Reuse their baked-light charts and one small procedural atlas.
Ground the potted plants, small table pieces and lamp feet in the same pass.
"""
import math


# Three colours on the same loom. Each full-width board gets a 512px row
# and each spine gets 112px. The last 176px are shared by the cut leaves.
W, H = 1024, 2048
COLOURS = ((143, 84, 57), (58, 75, 98), (73, 121, 102))


def _cloth():
    import bpy
    import numpy as np
    rng = np.random.default_rng(791)
    data = np.ones((H, W, 4), dtype=np.float32)
    y, x = np.ogrid[:H, :W]
    warp = .90 + .092 * np.cos(3.06 * x) * np.sin(3.073 * y)
    warp += rng.normal(0, .025, (H, 1)) + rng.normal(0, .019, (1, W))
    warp += rng.normal(0, .056, (H, W))
    for number, colour in enumerate(COLOURS):
        board = slice(number * 512, (number + 1) * 512)
        spine = slice(1536 + number * 112, 1648 + number * 112)
        data[board, :, :3] = warp[board, :, None] * colour
        data[spine, :, :3] = warp[spine, :, None] * colour
        # Fine blocked rules and an edition mark. The cover carries an
        # original motif of sun and water, not a photographed book cover.
        yy, xx = np.ogrid[:112, :W]
        rules = ((abs(xx - 112) < 2) | (abs(xx - 923) < 2) |
                 (abs(xx - 120) < 1) | (abs(xx - 915) < 1))
        foil = rules & (abs(yy - 56) < 42)
        for k in range(number + 1):
            foil |= (abs(xx - 841 + 13 * k) < 3) & (abs(yy - 56) < 15)
        # Original crests for mountain, moon and tide.
        a, b = (xx - 515) * .25, (yy - 56) * .355
        if number == 0:
            ridge = 6.8 - abs(a + 2) * 1.33
            foil |= (abs(b - np.maximum(ridge, 2.5 - abs(a - 4) * 1.17)) < .65) & (b > -5)
            foil |= (abs(b + 5) < .48) & (abs(a) < 11)
        elif number == 1:
            disc = np.hypot(a, b)
            foil |= (disc < 7) & (np.hypot(a - 3, b - 1.9) > 6.4)
            foil |= (abs(a - 6) + abs(b - 2) < 1.8)
        else:
            foil |= (abs(np.hypot(a, b) - 5) < .54) & (b > 0)
            for k in range(3):
                foil |= (abs(b + .55 + 2.25 * k) < .5) & (abs(a) < 10 - 2 * k)
        foil_colour = np.array([222, 187, 125])

        data[spine, :, :3][foil] = foil_colour
        u = (x - 512) * .26
        v = (261 - y[:512]) * .40
        edges = (abs(np.hypot(u, v - 4) - 14) < .35) & (v > 4)
        for k, radius in enumerate((26, 21, 14, 8)):
            edges |= (abs(v - 3.4 + 3.25 * k) < .38) & (abs(u) < radius)
        if number == 1:
            radius = np.hypot(u, v)
            crescent = (radius < 13) & (np.hypot(u-5, v-4.5) > 12)
            star = abs(u-11) + abs(v-8) < 2.65
            data[board, :, :3][crescent | star] = foil_colour
        elif number == 2:
            data[board, :, :3][edges] = foil_colour
        else:
            # On the mountain covers only a little lip protrudes from the
            # volume above. Its thickness casts a soft occlusion gradient.
            dx = np.maximum(abs(u) - 119, 0)
            dy = np.maximum(abs(v) - 92, 0)
            shade = .48 + .51 * (1 - np.exp(-np.hypot(dx, dy) / 7))
            data[board, :, :3] *= shade[:, :, None]

    # Slightly uneven signatures and warmer paper in the shade of the boards.
    rows = H - 1872
    r = np.arange(rows)
    grain = 1 + rng.normal(0, .046, (rows, 1)) + rng.normal(0, .012, (rows, W))
    grain[r % 13 == 0] -= .134
    grain *= .72 + .28 * (1 - np.exp(-(W - 1 - x) / 26))
    grain *= np.clip(.46 + .022 * np.minimum(r, rows - 1 - r), 0, 1)[:, None]
    data[1872:, :, :3] = grain[:, :, None] * (223, 211, 185)
    data[:, :, :3] = np.clip(data[:, :, :3] / 255, 0, 1)
    # Integrate the analytic weave at four samples per texel. At 512 ×
    # 1024 the complete mip chain costs less than 2.7 MiB for both stacks.
    data = data.reshape(H // 2, 2, W // 2, 2, 4).mean((1, 3))
    img = bpy.data.images.new("Woven bindings", width=W // 2, height=H // 2, alpha=False)
    img.pixels.foreach_set(data.reshape(-1))
    img.update()
    img.pack()
    return img


def _charts(mesh):
    """Corner indices use the source's xyz bit order (4, 2, 1)."""
    uv = mesh.uv_layers['LocusIndirectUV'].data
    side = {}
    for poly in mesh.polygons:
        indices = set(poly.vertices)
        key = next(mask for mask in (1, 2, 4) if len({i & mask for i in indices}) == 1)
        edge = key if poly.vertices[0] & key else -key
        for i in poly.loop_indices:
            side.setdefault(edge, {})[mesh.loops[i].vertex_index] = uv[i].uv.copy()

    def project(edge, coords):
        chart = side.get(edge) or side[1]  # the source omits its lower face
        u, v = {4: (2, 1), 2: (4, 1), 1: (4, 2)}[abs(edge)]
        a = min(chart)
        s, t = coords[u], coords[v]
        return ((1 - t) * ((1 - s) * chart[a] + s * chart[a + u])
                + t * ((1 - s) * chart[a + v] + s * chart[a + u + v]))
    return project


def case_geometry(w, d, h):
    """Closed cross sections. Dimensions are metres along the authored axes."""
    board = .0027
    hinge = d - .010
    # Cross section in (fore-edge to spine, height). A pinched joint
    # meets a gently rounded back. Keep the original contact planes.
    bottom = [(0, .0005), (.0005, 0), (hinge - .003, 0),
              (hinge - .001, .0007), (hinge, .00085),
              (hinge + .001, .0007), (hinge + .003, 0), (d - .004, 0)]
    back = [(d - .002, .0005), (d - .001, .0017), (d - .00046, .004),
            (d - .0001, .009)]
    half = bottom + back
    inner = [(0, board - .0004), (.0005, board), (d - .004, board),
             (d - .00245, board + .001)]
    case = half + [(d, h / 2)] + [(y, h - z) for y, z in reversed(half)]
    case += [(y, h - z) for y, z in inner] + list(reversed(inner))
    leaves = [(.003, board), (d - .004, board),
              (d - .004, h - board), (.003, h - board)]
    for k in range(1, 7):
        leaves.append((.003 + .001 * math.sin(math.pi * k / 7), h - board - (h - 2 * board) * k / 7))

    # Extrude across the length. The atlas coordinates for the cloth
    # and those for room lighting are independent throughout the sweep.
    local, polygons, faces = [], [], []
    for is_leaf, outline in ((False, case), (True, leaves)):
        start = len(local)
        count = len(outline)
        lo = .003 if is_leaf else 0
        for x in (lo, w - lo):
            local.extend((x, y, z) for y, z in outline)
        for i in range(count):
            j = (i + 1) % count
            polygons.append(tuple(start + v for v in (i, j, count + j, count + i)))
            dy, dz = (a - b for a, b in zip(outline[j], outline[i]))
            edge = (2 if dz > 0 else -2) if abs(dz) > abs(dy) else (1 if dy < 0 else -1)
            faces.append((edge, is_leaf))
        polygons.append(tuple(reversed(range(start, start + count))))
        polygons.append(tuple(range(start + count, start + 2 * count)))
        faces.extend(((-4, is_leaf), (4, is_leaf)))

    return board, local, polygons, faces


def _bind(obj, number, cloth):
    import bpy
    source = obj.data
    if source.users != 1 or len(source.vertices) != 8 or len(source.polygons) != 10:
        raise ValueError("Binding no longer matches reviewed case: " + obj.name)
    origin = source.vertices[0].co
    axes = [source.vertices[i].co - origin for i in (4, 2, 1)]
    w, d, h = (a.length for a in axes)
    if not (.18 < w < .30 and .15 < d < .23 and .024 < h < .044):
        raise ValueError("Unexpected case dimensions")
    transform = [a.normalized() for a in axes]
    project = _charts(source)
    board, local, polygons, faces = case_geometry(w, d, h)
    mat = source.materials[0]
    node = mat.node_tree
    bsdf = next(n for n in node.nodes if n.type == 'BSDF_PRINCIPLED')
    for name in ('Base Color', 'Roughness', 'Metallic', 'Normal'):
        for link in list(bsdf.inputs[name].links):
            node.links.remove(link)
    bsdf.inputs['Roughness'].default_value = .78
    bsdf.inputs['Metallic'].default_value = 0
    sampler = node.nodes.new('ShaderNodeTexImage')
    sampler.image = cloth
    node.links.new(sampler.outputs['Color'], bsdf.inputs['Base Color'])
    mesh = bpy.data.meshes.new('Casebound')
    mesh.from_pydata([origin + transform[0] * x + transform[1] * y + transform[2] * z
                      for x, y, z in local], [], polygons)
    mesh.materials.append(mat)
    mesh.uv_layers.new(name='st')
    mesh.uv_layers.new(name='LocusIndirectUV')
    uv = mesh.uv_layers['st'].data
    bake = mesh.uv_layers['LocusIndirectUV'].data
    for poly, (edge, paper) in zip(mesh.polygons, faces):
        for i in poly.loop_indices:
            x, y, z = local[mesh.loops[i].vertex_index]
            s, t, r = x / w, y / d, z / h
            bake[i].uv = project(edge, {4: s, 2: t, 1: r})
            if paper:
                u = t if abs(edge) == 4 else s
                v = 1877 + 166 * (z - board) / (h - 2 * board)
            elif edge == 2:
                u, v = 1 - s, 1541 + number * 112 + 102 * r
            else:
                u, v = (s if abs(edge) != 4 else .064 + .16 * r), 6 + number * 512 + 500 * t
            uv[i].uv = (.01 + .98 * u, v / H)
    mesh.update()
    obj.data = mesh
    name = source.name
    bpy.data.meshes.remove(source)
    mesh.name = name


def _contact(surface, stack=(), round_bases=()):
    """Embed contact in a planar receiving surface, preserving their
    outer edges and both UV sets. Avoid another 3k lightmap on mobile."""
    import bpy
    from mathutils import Vector, geometry
    from collections import Counter
    mesh = surface.data
    z = max(v.co.z for v in mesh.vertices)
    top = [f for f in mesh.polygons if f.normal.z > .9999
           and all(abs(mesh.vertices[v].co.z - z) < 1e-5 for v in f.vertices)]
    if mesh.users != 1 or not top:
        raise ValueError('Unrecognised receiving surface: ' + surface.name)
    # The source is in metres in a common coordinate system.
    corners = sorted({i for f in top for i in f.vertices})
    points = [mesh.vertices[i].co.xy for i in corners]
    fill = [1.] * len(points)

    for bottom, assembly in round_bases:
        foot = bottom.data.vertices
        floor = min(v.co.z for v in foot)
        rim = [v.co.xy for v in foot if abs(v.co.z-floor) < 1e-5]
        center = Vector((min(p[i] for p in rim) + max(p[i] for p in rim)) / 2 for i in range(2))
        radius = max((p-center).length for p in rim)
        gap = floor - z
        if abs(gap) > .0031 or not .04 < radius < .18:
            raise ValueError('Unexpected foot or clearance: ' + bottom.name)
        if assembly:
            for part in assembly:
                for v in part.data.vertices:
                    v.co.z -= gap
        else:
            # Extend the foot alone to keep the lamp on its emitter.
            for v in foot:
                if abs(v.co.z-floor) < 1e-5:
                    v.co.z = z
        scale = min(radius, .084)
        for d, shade in ((0, .19), (.11,.33), (.37,.58), (.84,.84), (1.7,1)):
            for j in range(24):
                angle = math.tau * j / 24
                points.append(center + Vector((math.cos(angle), math.sin(angle))) * (radius + d*scale))
                fill.append(shade)

    base = []
    if stack:
        verts = stack[0].data.vertices
        gap = verts[0].co.z - z
        if abs(gap) > .0031:
            raise ValueError('Unexpected placement: ' + stack[0].name)
        for obj in stack:
            for vertex in obj.data.vertices:
                vertex.co.z -= gap
        base = [verts[i].co.xy for i in (0, 4, 6, 2)]
    # Cosine-weighted visibility falls off most quickly near contact.
    # Round the outer contours to follow the open solid angle at corners.
    for distance, shade in ((0, .25), (.004, .39), (.017, .67), (.046, .89), (.093, 1.)):
        for i, p in enumerate(base):
            a = (p - base[(i + 1) % 4]).normalized()
            b = (p - base[i - 1]).normalized()
            for j in range(4 if distance else 1):
                angle = j * math.pi / 6
                points.append(p + distance * (a * math.cos(angle) + b * math.sin(angle)))
                fill.append(shade)
    # Keep the original concave outline, especially on the return
    # of the deck where a convex hull would fill the entire floor.
    edges = Counter(edge for f in top for edge in f.edge_keys)
    boundary = [(corners.index(i), corners.index(j)) for (i,j), count in edges.items() if count == 1]
    pts, _, tris, indices, _, _ = geometry.delaunay_2d_cdt(points, boundary, [], 1, 1e-6)
    ids = [s[0] for s in indices]
    if len(ids) != len(points) or sorted(ids) != list(range(len(points))):
        raise ValueError('Contact point collision')
    # Replacing a plane must not change its footprint.
    if len({i for tri in tris for i in tri}) != len(points):
        raise ValueError("Contact would land outside " + surface.name)
    if abs(sum(geometry.area_tri(*(pts[i] for i in tri)) for tri in tris)
           - sum(poly.area for poly in top)) > .00003:
        raise ValueError('Invalid contact surface')
    vertices = [v.co.copy() for v in mesh.vertices]
    to_vert = corners + list(range(len(vertices), len(vertices) + len(points) - len(corners)))
    vertices.extend(Vector((p.x, p.y, z)) for p in points[len(corners):])
    inset = {f.index for f in top}
    faces = [f for f in mesh.polygons if f.index not in inset]
    polys = [tuple(f.vertices) for f in faces]
    flat = [tuple(to_vert[ids[i]] for i in tri) for tri in tris]
    new = bpy.data.meshes.new('Contact')
    new.from_pydata(vertices, [], polys + flat)
    for material in mesh.materials:
        new.materials.append(material)
    normals = [mesh.corner_normals[i].vector.copy() for f in faces for i in f.loop_indices]
    normals.extend([(0, 0, 1)] * (3 * len(flat)))
    new.normals_split_custom_set(normals)
    for layer in mesh.uv_layers:
        uv = new.uv_layers.new(name=layer.name).data
        samples = [layer.data[i].uv for f in faces for i in f.loop_indices]
        # Extrapolate the same planar parameterization over the insert.
        f = max(top, key=lambda f: f.area)
        transform = [vertices[k] for k in f.vertices] + [layer.data[i].uv.to_3d() for i in f.loop_indices]
        samples.extend(geometry.barycentric_transform(vertices[k], *transform).xy for tri in flat for k in tri)
        uv.foreach_set('uv', [value for p in samples for value in p])
    colors = new.color_attributes.new(name='Visibility', type='BYTE_COLOR', domain='POINT')
    for c in colors.data:
        c.color = (1, 1, 1, 1)
    for index, shade in zip(to_vert, fill):
        colors.data[index].color = (shade, shade, shade, 1)
    new.color_attributes.active_color = colors
    new.update()
    surface.data = new
    name = mesh.name
    bpy.data.meshes.remove(mesh)
    new.name = name


def lantern_layers():
    # Fixed under the lid and on the bottom rail. Incoming daylight picks
    # up the frame shadow. At night light from the low, opal source blooms
    # through the paper. Keep both maps in the same panel coordinates.
    import numpy as np
    w, h = 256, 512
    y, x = np.ogrid[:h, :w]
    s, t = (x + .5) / w, (y + .5) / h
    gen = np.random.default_rng(128)

    def pulp(n):
        a = gen.normal(size=(h // n + 2, w // n + 2))
        u, v = (x % n) / n, (y % n) / n
        i, j = x // n, y // n
        return ((1-u)*a[j,i] + u*a[j,i+1])*(1-v) + ((1-u)*a[j+1,i] + u*a[j+1,i+1])*v

    fibre = (1. + .031*pulp(1) + .019*pulp(2) + .014*pulp(5)
             + .019*pulp(19) + .013*pulp(49)
             + gen.normal(0, .010, (h,1)) + gen.normal(0, .014, (1,w)))
    post = np.minimum(s, 1-s)
    rim = np.minimum(t, 1-t)
    contact = ((1-.53*np.exp(-post*24))*(1-.75*np.exp(-rim*42)) *
               (1-.112*(np.exp(-t*7)+np.exp((t-1)*5))))
    day = contact*fibre*(.99+.022*np.cos((s-.47)*4))
    falloff = (1.+1.72*(s-.5)**2+5.72*(t-.381)**2)**(-1.52)
    glow = (.122+.892*falloff)*fibre**1.44 * (.31 + .69*contact)
    paper = day[..., None]*(.85, .834, .777)
    lamp = glow[..., None]*(1., .395, .094)
    lamp[:, :, 2] *= .70+.78*falloff
    return paper, lamp


def _lantern_paper(material):
    import bpy
    import numpy as np
    paper, lamp = lantern_layers()
    h, w, _ = paper.shape
    nodes = material.node_tree
    bsdf = next(b for b in nodes.nodes if b.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = .47
    bsdf.inputs['Emission Strength'].default_value = 3.36
    for slot, values in [('Base Color', paper), ('Emission Color', lamp)]:
        image = bpy.data.images.new('Opal lantern ' + slot, width=w, height=h, alpha=False)
        rgba = np.ones((h, w, 4), np.float32)
        rgba[:, :, :3] = np.clip(1.055*values**(1/2.4)-.055, 0, 1)
        image.pixels.foreach_set(rgba.reshape(-1))
        image.update()
        image.pack()
        node = nodes.nodes.new("ShaderNodeTexImage")
        node.image = image
        nodes.links.new(node.outputs["Color"], bsdf.inputs[slot])


def _lanterns(objects):
    import bmesh
    # The terrace uses five identical fittings in two sizes. The inner
    # sleeve must disappear into the channels, including below eye level.
    material = objects['Terrace_Lantern_0_Glow'].data.materials[0]
    _lantern_paper(material)
    for n in range(5):
        prefix = f'Terrace_Lantern_{n}_'
        mesh = objects[prefix+'Glow'].data
        # Extend each skirt to its own support. Keep the 3 mm lower
        # bevel intact and the emitter aligned with the original light.
        foot = objects[prefix+'Foot'].data.vertices
        bottom = min(v.co.z for v in foot)
        top = max(v.co.z for v in foot)
        support = objects['Terrace_Deck' if n < 4 else 'Terrace_Side_Table_Top']
        gap = bottom - max(v.co.z for v in support.data.vertices)
        if abs(gap) > .009:
            raise ValueError('Unexpected lantern support height')
        for v in foot:
            if v.co.z < (bottom + top) * .5:
                v.co.z -= gap
        lo = top - .0006
        hi = min(v.co.z for v in objects[prefix+'Roof'].data.vertices) + .0006
        x0, y0 = [min(v.co[i] for v in mesh.vertices) for i in (0,1)]
        x1, y1 = [max(v.co[i] for v in mesh.vertices) for i in (0,1)]
        for v in mesh.vertices:
            v.co.z = lo if v.co.z < (lo + hi)*.5 else hi
        panel = mesh.uv_layers.active
        for face in mesh.polygons:
            a, b = face.normal.x, face.normal.y
            for i in face.loop_indices:
                v = mesh.vertices[mesh.loops[i].vertex_index].co
                x, y = (v.x-x0)/(x1-x0), (v.y-y0)/(y1-y0)
                z = (v.z-lo)/(hi-lo)
                # Mirror adjoining panels around the corner.
                u = (1-y if a > 0 else y) if abs(a) > .5 else (1-x if b > 0 else x)
                panel.data[i].uv = (u, z) if abs(face.normal.z) < .5 else (x, y)

        # Chamfer only the uprights and the bail. The square-cut ends
        # must still meet the foot and cap without revealing the sky.
        for part in ('Post_1', 'Post_2', 'Post_3', 'Post_4', 'Handle'):
            geo = objects[prefix+part].data
            bm = bmesh.new()
            bm.from_mesh(geo)
            bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=.00001)
            bm.normal_update()
            edges = [e for e in bm.edges if e.is_manifold and e.calc_face_angle() > .54
                     and (part == 'Handle' or abs((e.verts[1].co-e.verts[0].co).z) > .20)]
            bmesh.ops.bevel(bm, geom=edges, segments=1,
                            offset=.00093 if part == 'Handle' else .00104,
                            clamp_overlap=True, affect='EDGES')
            for f in bm.faces:
                f.smooth = False
            bm.normal_update()
            bm.to_mesh(geo)
            bm.free()


def finish_atelier():
    import bpy
    from atelier_plants import finish_plants
    # Anchor IDs are stable even when Blender suffixes the mesh data.
    objects = {obj.parent.name: obj for obj in bpy.data.objects if obj.type == 'MESH' and obj.parent}
    finish_plants(objects)
    cloth = _cloth()

    def vessel(prefix):
        group = [objects[prefix + '_' + key] for key in ('Pot', 'Soil', 'desk_plant')]
        return group[0], group

    lamp = objects['Desk_Lamp_Base']
    desk = [objects['Desk_Books_' + str(i)] for i in range(3)]
    coffee = [objects['Coffee_Table_Books_' + str(i)] for i in range(3)]
    _contact(objects['Work_Desk_Top'], desk, [vessel('Desk_Plant'), (lamp, ())])
    bowl = objects['Coffee_Table_Bowl_Body']
    _contact(objects['Coffee_Table_Top'], coffee, [(bowl, (bowl,))])
    _contact(objects['Terrace_Cafe_Table'], round_bases=[vessel('Terrace_Cafe_Plant')])
    # Keep the rug clear of the round feet on the window side.
    rug = objects['Lounge_Rug']
    for v in rug.data.vertices:
        if v.co.x > 4.84:
            v.co.x = 4.84
    _contact(objects['Interior_Floor_Finish'], round_bases=[
        (objects['Floor_Lamp_Base'], ()), (objects['Armchair_Side_Table_Foot'], ()),
        (objects['Spine_Plant_indoor_dracaena'], ()), (objects['Indoor_Focus_Plant_fiddle_leaf_fig'], ())])
    bases = [(objects['Terrace_Plant_' + side + '_indoor_dracaena'], ()) for side in ('East', 'West', 'Right')]
    bases.append((objects['Terrace_Side_Table_Foot'], ()))
    _contact(objects['Terrace_Deck'], round_bases=bases)
    for number, obj in enumerate(desk):
        _bind(obj, number, cloth)
    for number, obj in zip((2, 0, 1), coffee):
        _bind(obj, number, cloth)

    # Each tapered handle intersects the pitched metal lid. Preserve the
    # thickness and orientation of the wire on both sizes of lantern.
    for n in range(5):
        handle = objects[f'Terrace_Lantern_{n}_Handle'].data.vertices
        roof = objects[f'Terrace_Lantern_{n}_Roof'].data.vertices
        top = max(v.co.z for v in roof)
        lift = max(v.co.z for v in handle) - top
        for v in handle:
            if v.co.z < top+.5*lift:
                v.co.z -= .24*lift
    _lanterns(objects)
