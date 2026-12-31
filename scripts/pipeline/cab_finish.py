"""Finish a reviewed cab before exporting, then bake its small contact shadows.

All measurements refer to the source revision selected in instruments.py.
The merged meshes have no material slots for the individual objects. Work
only on whole solids, while the original (unquantised) data are available.
"""
import math

import bmesh
import bpy


def _solid(name, contains, count):
    mesh = bpy.data.objects[name].data
    points = {v.index for v in mesh.vertices if contains(v.co)}
    if len(points) != count or any((a in points) != (b in points) for a, b in
                                   (edge.vertices for edge in mesh.edges)):
        raise ValueError("Cab component calibration no longer matches " + name)
    return mesh, points


def _project(mesh, points, projection):
    # Only base colour/roughness coordinates. Preserve authored lightmap UVs.
    uv = mesh.uv_layers["st"].data
    for loop in mesh.loops:
        if loop.vertex_index in points:
            uv[loop.index].uv = projection(*mesh.vertices[loop.vertex_index].co)


def _remove(mesh, indices):
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        bm.verts.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[bm.verts[i] for i in indices], context="VERTS")
        bm.to_mesh(mesh)
    finally:
        bm.free()


def _finish_cushions():
    """Unroll the eight upper panels over the front of each bench.

    The millwork, loose backrest and footstools share this mesh. A panel
    is a separate piece of fabric, with its own uninterrupted grain.
    Small triangles on its turned edge were split off into sub-texel UV
    islands. Extend the panel chart only over that lip, before baking AO.
    """
    import numpy as np

    mesh = bpy.data.objects['Car_moquette'].data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    pieces = []
    for seed in bm.verts:
        if seed.tag:
            continue
        seed.tag = True
        patch = [seed]
        for v in patch:
            for edge in v.link_edges:
                other = edge.other_vert(v)
                if not other.tag:
                    other.tag = True
                    patch.append(other)
        if len(patch) == 615 and all(.444 < v.co.y < .492 for v in patch):
            pieces.append({v.index for v in patch})
    bm.free()
    if len(pieces) != 8:
        raise ValueError("Seat panel calibration no longer matches carriage")

    uv = mesh.uv_layers['LocusIndirectUV'].data
    fabric = mesh.uv_layers['st'].data
    seats = []
    for indices in pieces:
        loops = [l for l in mesh.loops if l.vertex_index in indices]
        points = np.array([mesh.vertices[l.vertex_index].co[:] for l in loops])
        coords = np.array([uv[l.index].uv[:] for l in loops])
        # Reconstruct each original atlas placement from the flat centre.
        plane = np.c_[points[:, 0], points[:, 2], np.ones(len(loops))]
        core = points[:, 1] > .482
        chart = np.linalg.lstsq(plane[core], coords[core], rcond=None)[0]
        mapped = np.einsum('ij,jk->ik', plane, chart)
        if np.max(abs(mapped[core]-coords[core])) > .0001 or np.max(np.abs(mapped)) > 1:
            raise ValueError("Unexpected seating lightmap")
        x0, _, z0 = .5*(np.min(points, axis=0)+np.max(points, axis=0))
        seats.append((x0,z0))
        # Respect the direction of the original thread on facing benches.
        warp = np.array([fabric[l.index].uv.y for l in loops])
        front = math.copysign(1, np.dot(points[core,0]-x0, warp[core]-warp[core].mean()))
        for l, light, (x, y, z) in zip(loops, mapped, points):
            uv[l.index].uv = light
            # Warp length follows the roll to meet the vertical panel.
            run = .23389 - front*(x-x0)
            arc = run + .012*min(1., run/.021)
            fabric[l.index].uv = (front*(z0-z)/.52, (.45139+arc)/.52)
    mesh.update()
    from tiebacks import install_welt
    install_welt(bpy.data.objects['Car_moquette'], seats)


def finish_console():
    from tiebacks import STUDS, install
    # The original studs stay in place. Remove only the twelve faceted
    # green arcs and flat end caps. New cords also occlude the fabric bake.
    _remove(*_solid('Car_green', lambda p: 1.17 < p.y < 1.21 and
                    1.29 < abs(p.z) < 1.35, 12*56))

    def cap(p):
        # The narrower 9 mm posts share the cap's rear plane.
        return 1.331 < abs(p.z) < 1.339 and any(
            abs(math.hypot(p.x-x, p.y-1.2) - .017) < .0001 for x, _ in STUDS)

    _remove(*_solid('Car_brass', cap, 12*28))
    install()
    _finish_cushions()

    # A 128 mm saucer on the curved console. At the new centre (3.965, .574)
    # a full rim fits, with clearance from both the bell and the brass edging.
    def by_cup(p):
        return 3.78 <= p.x <= 3.92 and .53 <= p.z <= .67 and .635 <= p.y <= .70

    cup, ceramic = _solid("Car_celadon", by_cup, 2032)
    tea, liquid = _solid("Car_leather", by_cup, 64)
    _project(cup, ceramic, lambda x, h, z: (x - .33*z, h + .39*z))
    for mesh, indices in ((cup, ceramic), (tea, liquid)):
        for i in indices:
            mesh.vertices[i].co.x += .115
            mesh.vertices[i].co.z -= .026
        mesh.update()

    # The original box mapping split the bell plinth across the front face.
    # A single oblique cut through the board keeps grain continuous at bevels.
    foot, ring = _solid("Car_walnut", lambda p: 3.939 <= p.x <= 4.061 and
                        .359 <= p.z <= .481 and .6399 <= p.y <= .6581, 180)
    _project(foot, ring, lambda x, h, z: (-.0913 + .22*(x-4) - 1.14*(z-.42),
                                          4.806 + 1.14*(x-4) + .22*(z-.42) + 1.9*(h-.658)))
    # Four tiny disconnected quarter turns of the rim received different
    # subpixel samples in the original lightmap. Reuse the front quarter's
    # profile around the whole circular foot. Keep the cap UVs independent.
    sides = [p for p in foot.polygons if p.vertices[0] in ring and
             abs(p.normal.y) < .08 and .641 < p.center.y < .651]
    uv = foot.uv_layers["LocusIndirectUV"].data
    loops = [i for p in sides for i in p.loop_indices]
    segment = [uv[i].uv[:] for i in loops if uv[i].uv.x > .98]
    if not sides or not segment:
        raise ValueError("Missing plinth lighting chart")
    u, v = zip(*segment)
    for i in loops:
        _, h, z = foot.vertices[foot.loops[i].vertex_index].co
        lift = (h-.6405)/.0115
        turn = .5 + (z-.42)*6.5
        uv[i].uv = (min(u) + (max(u)-min(u))*lift, min(v) + (max(v)-min(v))*turn)
    foot.update()

    # Thin printed decals sit directly on top of their backing. They take
    # part in the original radiance bake but the paper must not occlude
    # itself against a coincident support in the new visibility atlas.
    bpy.data.objects['Car_prints']['locusDecal'] = True


def _remove_hand(dial):
    # Called AFTER GLB export. Leave no static ghost at the source speed.
    def contains(p):
        return math.dist((p.x, p.z, -p.y), dial["center"]) < dial["radius"]

    _remove(*_solid(dial["surface"], contains, 8))


def bake_contact(path, dial):
    _remove_hand(dial)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.max_bounces = 1
    scene.render.threads_mode = 'FIXED'
    scene.render.threads = 8
    side = 3072
    img = bpy.data.images.new('Contact', side, side, alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    material = bpy.data.materials.new('Visibility')
    if material.node_tree is None:
        material.use_nodes = True
    nodes = material.node_tree.nodes
    nodes.clear()
    tex = nodes.new('ShaderNodeTexImage')
    tex.image = img
    ao = nodes.new('ShaderNodeAmbientOcclusion')
    ao.inputs['Distance'].default_value = .235
    ao.samples = 80
    out = nodes.new('ShaderNodeOutputMaterial')
    em = nodes.new('ShaderNodeEmission')
    material.node_tree.links.new(ao.outputs['Color'], em.inputs['Color'])
    material.node_tree.links.new(em.outputs[0], out.inputs['Surface'])
    nodes.active = tex
    tex.select = True
    bpy.ops.object.select_all(action='DESELECT')
    for obj in scene.objects:
        if obj.type != 'MESH':
            continue
        if obj.get('locusDecal'):
            obj.hide_render = True
            continue
        if obj.get('locusStud'):
            # New geometry shares the local illumination volume, not
            # the UV charts from the exported car. Only cast visibility.
            continue
        mesh = obj.data
        mesh.materials.clear()
        mesh.materials.append(material)
        mesh.uv_layers.active = mesh.uv_layers['LocusIndirectUV']
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
    result = bpy.ops.object.bake(type='EMIT', width=side, height=side, margin=6,
                                margin_type='EXTEND', use_clear=True, uv_layer='LocusIndirectUV')
    if 'FINISHED' not in result:
        raise RuntimeError("Cab contact bake cancelled")
    img.file_format = 'PNG'
    img.filepath_raw = path
    img.save()
