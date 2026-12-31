"""An original set of Dracaena and Zamioculcas for the Atelier.

Rebuild within the footprint of each surveyed pot. A leaf is a ruled
surface. Its central rib and both edges follow the same curved spine.
All seven plants share one small procedural texture and the existing
illumination charts. No cutouts or transparent leaf cards.
"""

import math
from math import cos, sin, pi, tau
import random

# Horizontal packing in a common 512 px wide atlas, including gutters.
BLADE, LEAF, BARK, STONE, SOIL = range(5)
REGIONS = [(5, 121), (135, 312), (327, 408), (423, 478), (492, 508)]
PHI = pi * (3 - math.sqrt(5))


def _atlas():
    import bpy
    import numpy as np

    rng = np.random.default_rng(572)
    atlas = np.ones((512, 512, 4), dtype=np.float32)
    y, x = np.ogrid[:512, :512]
    noise = rng.normal(0, 0.021, x.shape) + rng.normal(0, 0.017, atlas.shape[:2])

    def paint(start, end, rgb):
        atlas[:, start:end, :3] = rgb[:, start:end, :] / 255

    # Long parallel veins with wine-red margins and a pale keel.
    across = (x - 63) / 58
    edge = abs(across)
    stripes = noise + 0.034 * np.cos(across * 43 + 0.23 * np.sin(y * 0.046))
    blade = (
        1.0 + stripes + 0.22 * np.exp(-abs(edge - 0.74) * 13) + 0.63 * np.exp(-edge * 22) + 0.11 * (edge < 0.32)
    )[:, :, None] * (103, 144, 55)
    paint(0, 128, np.where((edge > 0.931)[:, :, None], (129, 51, 36), blade))

    # Ribs on the smaller, waxy leaflets meet the midrib in opposite pairs.
    r = abs((x - 223.5) / 88.5)
    k = y / 512
    branches = k * 8.4 - 1.18 * r - 0.29 * r**2 + 0.039 * np.sin(43 * k + r * 4.7)
    vein = np.maximum(0.0, np.cos(tau * branches)) ** 18
    light = (
        1
        + noise * 0.87
        + 0.18 * vein
        + 0.17 * (r > 0.935)
        + 1.06 * np.exp(-31 * r)
        + 0.067 * np.sin(18 * k + r * 4)
        - 0.15 * (r - 0.52) ** 2
    )
    paint(128, 320, light[:, :, None] * (98, 155, 69))

    # Leaf scars ring the canes. Small breaks suggest old, fibrous sheaths.
    ridges = (
        y * 0.119
        + 0.74 * np.sin(y * 0.062)
        + 0.067 * np.cos(x * 0.76)
        + 1.13 * noise
        + 0.13 * np.sin(tau * (x - 327) / 81 + y * 0.044)
        + 0.05 * np.sin(x * 0.32 + y * 0.13)
    )
    bands = np.cos(tau * ridges)
    surface = 1 + 2.19 * noise - 0.17 * np.maximum(bands, 0.0) ** 4 + 0.10 * np.sin(tau * ridges - 0.4)
    paint(320, 416, surface[:, :, None] * (177, 149, 108))
    stone = 1 + 1.5 * noise - 0.085 * np.cos(y * 0.42) + 0.027 * np.sin(y * 1.34)
    paint(416, 486, stone[:, :, None] * (221, 219, 211))
    paint(486, 512, (1 + 6.7 * noise)[:, :, None] * (114, 82, 55))
    img = bpy.data.images.new('Botanical', width=512, height=512, alpha=False)
    img.pixels.foreach_set(np.clip(atlas, 0, 1).reshape(-1))
    img.update()
    img.pack()
    return img


class Form:
    def __init__(self, seed):
        self.rng = random.Random(seed)
        self.points = []
        self.uvs = []
        self.tint = []
        self.faces = []
        self.parts = []
        self.wind = []
        self.shoots = []

    def pt(self, x, y, z, part, u, t, tint, amp=0.0, phase=0.0):
        a, b = REGIONS[part]
        self.points.append((x, y, z))
        self.uvs.append(((a + u * (b - a)) / 512, 0.015 + 0.97 * t))
        self.tint.append((*tint, 1.0))
        # glTF flips TEXCOORD.y. Zero there denotes an opaque support.
        self.wind.append((amp, 0.95 - phase * 0.94 if part in (BLADE, LEAF) else 1.0))

    def stitch(self, width, rings, outside=True):
        """Wrap adjacent rows of a grid and keep its chart separate."""
        self.parts.append((len(self.faces), len(self.faces) + (width - 1) * (rings - 1)))
        start = len(self.points) - width * rings
        for j in range(rings - 1):
            for i in range(start + width * j, start + width * j + width - 1):
                face = (i, i + 1, i + width + 1, i + width)
                self.faces.append(face if outside else face[::-1])

    def tube(self, rings, part, num):
        # Duplicate just the seam for a continuous cylindrical unwrap.
        for x, y, z, radius, t, colour in rings:
            for i in range(num + 1):
                a = tau * i / num
                self.pt(x + radius * cos(a), y + radius * sin(a), z, part, i / num, t, colour)
        self.stitch(num + 1, len(rings))

    def pebble(self, x, y, z, size, albedo):
        self.tube(
            [
                (x, y, z - size * 0.6, size, 0.28, (albedo * 0.42,) * 3),
                (x + size * 0.32, y, z + size * 0.3, size * 0.81, 0.44, (albedo * 0.79,) * 3),
                (x + size * 0.1, y, z + size * 0.61, size * 0.03, 0.47, (albedo,) * 3),
            ],
            SOIL,
            5,
        )

    def planter(self, white=False):
        # Turned charcoal stoneware with recessed foot and rolled lip.
        profile = [
            (0.100, 0.0, 0.22),
            (0.104, 0.004, 0.32),
            (0.105, 0.014, 0.46),
            (0.111, 0.016, 0.62),
            (0.116, 0.026, 0.69),
            (0.144, 0.236, 0.93),
            (0.149, 0.339, 0.97),
            (0.149, 0.355, 0.98),
            (0.147, 0.358, 1.0),
            (0.138, 0.358, 1.0),
            (0.135, 0.355, 0.67),
            (0.134, 0.323, 0.36),
        ]
        if white:
            profile = [
                (0.127, 0.0, 0.35),
                (0.131, 0.006, 0.6),
                (0.133, 0.014, 0.8),
                (0.147, 0.292, 0.97),
                (0.148, 0.348, 0.97),
                (0.147, 0.353, 1.0),
                (0.137, 0.353, 1.0),
                (0.134, 0.346, 0.71),
                (0.134, 0.318, 0.42),
            ]
        rgb = (1.0, 1.0, 1.0) if white else (0.112, 0.127, 0.139)
        self.tube([(0, 0, h, r, h * 2.76, tuple(k * v for k in rgb)) for r, h, v in profile], STONE, 32)
        self.tube(
            [
                (0, 0, 0.335, 0.135, 0.01, (0.18,) * 3),
                (0, 0, 0.340, 0.104, 0.24, (0.54,) * 3),
                (0, 0, 0.341, 0.062, 0.45, (0.61,) * 3),
                (0, 0, 0.338, 0.0001, 1.0, (0.27,) * 3),
            ],
            SOIL,
            32,
        )
        for i in range(27):
            a, r = i * PHI, self.rng.uniform(0.048, 0.114)
            self.pebble(cos(a) * r, sin(a) * r, 0.34, self.rng.uniform(0.005, 0.012), self.rng.uniform(0.36, 1.0))

    def rosette(self, x, y, z, size, angle, count):
        rand = self.rng.uniform
        for n in range(count):
            # From newly furled, upright spears to mature arching leaves.
            age = (n + 0.5) / count
            az = angle + PHI * n + rand(-0.095, 0.095)
            ca, sa = cos(az), sin(az)
            length = size * (0.193 + 0.154 * sin(2.24 * age + 0.08)) * rand(0.84, 1.11)
            tilt = 0.047 + 0.962 * age + rand(-0.09, 0.09)
            bend = 0.08 + 1.856 * age**1.42 + rand(-0.14, 0.14)
            twist = rand(-0.84, 0.84)
            width = rand(0.009, 0.014) * (0.74 + 0.32 * age) * size
            value = rand(0.58, 0.96)
            xx, yy, zz = x, y, z - age * 0.046 * size
            segments = 7 + int(8 * age)
            for j in range(segments + 1):
                t = j / segments
                if j:
                    incline = tilt + bend * (t - 0.5 / segments) ** 1.4
                    xx += ca * length / segments * sin(incline)
                    yy += sa * length / segments * sin(incline)
                    zz += length / segments * cos(incline)
                rad = width * max(0.01, (1 - t) ** 0.76 * (0.75 + 1.05 * t))
                inc = tilt + bend * t**1.4
                light = value * (0.29 + 0.7 * min(1.0, t * 2.7))
                for i in (-1, 0, 1):
                    crown = rad * (0.29 * abs(i) + i * sin(twist * t))
                    d, h = rad * i * cos(twist * t), -crown * cos(inc)
                    self.pt(
                        xx - sa * d + ca * h,
                        yy + ca * d + sa * h,
                        zz + crown * sin(inc),
                        BLADE,
                        (i + 1) * 0.5,
                        t,
                        (light * (1.0 - 0.27 * age), light, light * (0.6 + 0.38 * age)),
                        t * t * length * 0.034,
                        (az / tau) % 1,
                    )
            self.stitch(3, segments + 1, False)

    def dracaena(self, orientation):
        self.planter()
        for index, (height, reach, radius, angle, size, count) in enumerate(
            (
                (0.863, 0.095, 0.014, 0.0, 1.0, 53),
                (0.588, 0.156, 0.012, 2.03, 0.92, 42),
                (0.442, 0.145, 0.011, 4.38, 0.78, 35),
            )
        ):
            height += self.rng.uniform(-0.027, 0.017)
            a = orientation + angle + self.rng.uniform(-0.25, 0.25)
            ca, sa = cos(a), sin(a)
            rings = []
            for t in (0, 0.029, 0.09, 0.20, 0.51, 0.74, 0.89, 0.945, 0.973, 1):
                d = 0.031 + (reach - 0.031) * (t + 0.113 * sin(1.68 * pi * t))
                h = 0.011 * sin(t * 4.9)
                x, y, z = ca * d - sa * h, sa * d + ca * h, 0.319 + height * t
                r = radius * (1.03 + 0.36 * math.exp(-27 * t) - 0.23 * t + 0.1 * sin(16 * t) - 0.61 * t**19)
                tint = (0.39 + 0.61 * min(1.0, t * 7)) * (1.0 - 0.52 * max(0.0, (t - 0.79) * 4.76))
                rings.append((x, y, z, r, (t * 0.91 + 0.027 * index) * height / 0.9, (tint,) * 3))
            self.tube(rings, BARK, 10)
            self.rosette(x, y, z, size, a + index, count)

    def lyrata(self):
        """A broad crown. Wave the outer margins around a stiffer midrib."""
        self.planter(white=True)
        rand = self.rng.uniform
        fork = (0.006, -0.012, 0.794)
        self.tube(
            [
                (0.0, 0.0, 0.32, 0.020, 0.01, (0.29,) * 3),
                (0.002, -0.003, 0.362, 0.017, 0.06, (0.77,) * 3),
                (-0.018, 0.003, 0.607, 0.016, 0.49, (0.81,) * 3),
                (*fork, 0.015, 0.78, (0.84,) * 3),
            ],
            BARK,
            11,
        )
        branches = ((1.31, 0.058, 2.04, 13), (1.103, 0.148, -0.48, 9), (0.963, 0.107, 3.85, 8))
        for h, reach, az, count in branches:

            def axis(t):
                r = reach * t + 0.033 * sin(pi * t)
                return fork[0] + r * cos(az), fork[1] + r * sin(az), fork[2] + (h - fork[2]) * t

            self.tube([(*axis(i * 0.125), 0.013 - i * 0.00115, 0.09 * i, (0.65,) * 3) for i in range(9)], BARK, 8)
            for j in range(count):
                u = j / (count - 1)
                x, y, z = axis(0.27 + 0.73 * u)
                a = az + (j * PHI if reach < 0.1 else 1.51 * sin(j * 2.38) + rand(-0.24, 0.24))
                f, g = cos(a), sin(a)
                incline = (0.53 + 0.72 * u if reach < 0.1 else 0.16 + 0.95 * u) + rand(-0.26, 0.19)
                roll = rand(-0.53, 0.53)
                length = rand(0.216, 0.28) * (1.0 - 0.24 * u)
                width = length * rand(0.27, 0.39)
                px, py, pz = x + f * 0.036 * cos(incline), y + g * 0.036 * cos(incline), z + 0.036 * sin(incline)
                start = len(self.faces)
                self.tube([(x, y, z, 0.0032, 0.27, (0.73,) * 3), (px, py, pz, 0.0024, 0.36, (0.83,) * 3)], BARK, 6)
                v = rand(0.62, 0.89)
                hue = (0.81, 0.91, 0.52) if u > 0.9 else (0.46, 0.63, 0.68)
                colour = tuple(c * v for c in hue)
                for k in range(13):
                    t = k / 12
                    r = width * (0.037 + sin(pi * t) ** 0.53 * (1 - 0.35 * sin(2 * pi * t) ** 2 * (1 - t)))
                    theta = incline - (0.94 - 0.54 * u) * t + 0.08 * sin(tau * t)
                    if k:
                        px += f * length * cos(theta) / 12
                        py += g * length * cos(theta) / 12
                        pz += length * sin(theta) / 12
                    for w in (-1, -0.72, -0.34, 0, 0.34, 0.72, 1):
                        # Mature blades have a broad lobed end and a
                        # smaller second lobe either side of the petiole.
                        margin = 0.164 * sin(21 * t + 3.5 * w + a) - 0.06 * cos(15 * t + a)
                        bank = roll + 0.22 * sin(4.1 * t + az)
                        q = r * (w * sin(bank) + 0.38 * abs(w) + (margin - 0.29) * w * w)
                        s = -0.33 * r * w * w * cos(pi * t)
                        ahead = s * cos(theta) - q * sin(theta)
                        cross = r * w * cos(bank)
                        self.pt(
                            px + f * ahead - g * cross,
                            py + g * ahead + f * cross,
                            pz + q * cos(theta) + s * sin(theta),
                            LEAF,
                            0.5 + w * 0.5,
                            t,
                            colour,
                        )
                self.stitch(7, 13, False)
                self.shoots.append((start, len(self.faces), (x, y, z), a))

    def zamioculcas(self, orientation):
        rand = self.rng.uniform
        for i in range(23):
            r = rand(0.019, 0.04)
            a = PHI * i
            self.pebble(r * cos(a), r * sin(a), -0.0004, rand(0.0025, 0.0054), rand(0.47, 0.91))
        for stem in range(5):
            a = orientation + PHI * stem
            ca, sa = cos(a), sin(a)
            height = (0.202, 0.177, 0.166, 0.14, 0.121)[stem] * rand(0.93, 1.06)
            reach = (0.019, 0.061, 0.091, 0.076, 0.066)[stem]
            young = stem == 2

            def axis(t):
                r = 0.009 + 0.0076 * stem + reach * (0.53 * t + 0.47 * t * t)
                h = 0.006 * sin(3.8 * t)
                return (r * ca - h * sa, r * sa + h * ca, height * t - 0.008)

            rings = []
            for j in range(11):
                t = j * 0.1
                c = min(1.0, 0.38 + 1.3 * t)
                radius = (0.008 - 0.007 * t) * (1 + 0.22 * math.exp(-160 * (t - 0.16) ** 2))
                rings.append((*axis(t), radius, t, (c, 0.95 * c, 0.65 * c)))
            self.tube(rings, LEAF, 8)
            pairs = (4, 4, 3, 3, 2)[stem]
            for j in range(2 * pairs + 1):
                u = (j // 2) / pairs
                t = 0.243 + 0.757 * u + 0.021 * (j % 2)
                x, y, z = axis(t)
                start = len(self.faces)
                terminal = j == 2 * pairs
                spread = 0 if terminal else (-1 if j % 2 else 1) * (1.18 - 0.21 * u)
                az = a + spread + rand(-0.074, 0.074)
                f, g = cos(az), sin(az)
                length = (0.049 + 0.015 * (1 - u)) * rand(0.93, 1.13) * (1 - 0.044 * stem)
                width = length * rand(0.217, 0.271)
                incline = 0.60 + 0.27 * u - 0.067 * stem + (0.16 if terminal else 0)
                twist = rand(-0.32, 0.32) + spread * 0.31
                value = rand(0.67, 0.92)
                # The lower pairs are sheltered by the crown.
                sway = 0.002 * (0.14 + 0.86 * u)
                for k in range(9):
                    s = k / 8
                    r = width * max(0.018, sin(pi * s) ** 0.81) * (0.76 + s * 0.51)
                    theta = incline + 0.38 - s * 0.9
                    run = length * (sin(incline + 0.38) - sin(theta)) / 0.9
                    rise = length * (cos(theta) - cos(incline + 0.38)) / 0.9
                    v = value * (0.48 + 0.52 * min(1.0, s * 3.2))
                    tint = (v, v, 0.58 * v) if young else (0.46 * v, 0.74 * v, 0.71 * v)
                    for w in (-1, -0.18, 0, 0.18, 1):
                        tilt = twist + 0.37 * s
                        q = r * (w * sin(tilt) + 0.31 * abs(w) ** 0.67 - 0.19 * w * w)
                        ahead, across = run - q * sin(theta), r * w * cos(tilt)
                        self.pt(
                            x + f * ahead - g * across,
                            y + g * ahead + f * across,
                            z + rise + q * cos(theta),
                            LEAF,
                            0.5 + w * 0.5,
                            s,
                            tint,
                            s * s * sway,
                            (az / tau) % 1,
                        )
                self.stitch(5, 9, False)
                self.shoots.append((start, len(self.faces), (x, y, z), az))

    def open_leaves(self):
        """Turn a crowded leaf about the stem until it has space to grow.

        Test the actual lamina, with its petiole, before chart assignment.
        Start at the base of the main branch, then open lateral shoots. The
        final asset contains ordinary vertices and needs no collision solver.
        """
        from mathutils import Vector, Matrix
        from mathutils.bvhtree import BVHTree

        if not self.shoots:
            return
        angles = sorted(
            ((az, tilt) for az in range(-10, 11) for tilt in range(-5, 6)),
            key=lambda x: x[0] * x[0] + 1.67 * x[1] * x[1],
        )
        occupied = []
        for start, stop, root, direction in self.shoots:
            origin = Vector(root)
            across = Vector((-sin(direction), cos(direction), 0))
            # Each new ring is appended contiguously.
            lo, hi = min(self.faces[start]), max(self.faces[stop - 1]) + 1
            vectors = [Vector(p) - origin for p in self.points[lo:hi]]
            quads = [tuple(i - lo for i in face) for face in self.faces[start:stop]]
            # Test both diagonals of each gently twisted quad. The GLB
            # tessellator need not pick the same one as the Blender BVH.
            triangles = [(q[i - 2], q[i - 1], q[i]) for q in quads for i in range(4)]
            margin = 0.0016 if any(p[0] for p in self.wind[lo:hi]) else 0.0
            offsets = [Vector((0, 0, 0))]
            if margin:
                # Reserve some clearance on both sides for the breeze.
                offsets.extend(
                    Vector(axis) * s for axis in ((1, 0, 0), (0, 1, 0), (0, 0, 1)) for s in (-margin, margin)
                )
            for azimuth, incline in angles:
                rotation = Matrix.Rotation(0.098 * azimuth, 3, 'Z') @ Matrix.Rotation(0.072 * incline, 3, across)
                points = [origin + rotation @ v for v in vectors]
                for delta in offsets:
                    tree = BVHTree.FromPolygons([p + delta for p in points], triangles, all_triangles=True)
                    if any(tree.overlap(prior) for prior in occupied):
                        break
                else:
                    self.points[lo:hi] = points
                    occupied.append(BVHTree.FromPolygons(points, triangles, all_triangles=True))
                    break
            else:
                raise ValueError("No clear opening for broad leaf at face %d" % start)


def _place(obj, offset, form, atlas, outside):
    import bpy
    from mathutils import Vector
    from mathutils.kdtree import KDTree

    form.open_leaves()
    original = obj.data
    mat = original.materials[0]
    if original.users != 1 or mat.users != 1:
        raise ValueError('Shared planter geometry or material')
    bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    for name in ('Base Color', 'Roughness', 'Metallic', 'Normal'):
        for link in list(bsdf.inputs[name].links):
            mat.node_tree.links.remove(link)
    img = mat.node_tree.nodes.new('ShaderNodeTexImage')
    img.image = atlas
    mat.node_tree.links.new(img.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.39
    bsdf.inputs['Metallic'].default_value = 0
    mat.use_backface_culling = False
    mesh = bpy.data.meshes.new('Botanical')
    mesh.from_pydata([offset + Vector(pt) for pt in form.points], [], form.faces)
    mesh.materials.append(mat)
    for p in mesh.polygons:
        p.use_smooth = True
    # Sample a single compact irradiance chart per leaf. Interpolating
    # across discontinuous charts would pick up distant furniture light.
    kd = KDTree(len(original.polygons))
    for p in original.polygons:
        kd.insert(p.center, p.index)
    kd.balance()
    bake = original.uv_layers['LocusIndirectUV'].data
    light = mesh.uv_layers.new(name='LocusIndirectUV').data
    for start, stop in form.parts:
        _, face, _ = kd.find(mesh.polygons[(start + stop) // 2].center)
        loops = original.polygons[face].loop_indices
        uv = sum((bake[k].uv for k in loops), Vector((0.0, 0.0))) / len(loops)
        for i in range(start * 4, stop * 4):
            light[i].uv = uv
    uv = mesh.uv_layers.new(name='st').data
    uv.foreach_set('uv', [c for loop in mesh.loops for c in form.uvs[loop.vertex_index]])
    mesh.uv_layers.new(name='Bend').data.foreach_set(
        'uv',
        [
            c
            for loop in mesh.loops
            for c in (form.wind[loop.vertex_index] if outside else (0.0, form.wind[loop.vertex_index][1]))
        ],
    )
    mat['locusFoliage'] = True
    rgb = mesh.color_attributes.new(name='Albedo', type='BYTE_COLOR', domain='POINT')
    rgb.data.foreach_set('color', [c for color in form.tint for c in color])
    mesh.color_attributes.active_color = rgb
    mesh.update()
    obj.data = mesh
    name = original.name
    bpy.data.meshes.remove(original)
    mesh.name = name


def finish_plants(objects):
    from mathutils import Vector

    atlas = _atlas()

    for n, (stem, angle) in enumerate(
        (
            ('Spine_Plant', 0.22),
            ('Terrace_Plant_East', 1.02),
            ('Terrace_Plant_Right', -1.32),
            ('Terrace_Plant_West', 1.89),
        )
    ):
        name = stem + '_indoor_dracaena'
        obj = objects[name]
        vertices = obj.data.vertices
        z = min(v.co.z for v in vertices)
        pot = [v.co for v in vertices if v.co.z < z + 0.37]
        x, y = ((min(p[i] for p in pot) + max(p[i] for p in pot)) * 0.5 for i in (0, 1))
        form = Form(360 + n)
        form.dracaena(angle)
        _place(obj, Vector((x, y, 0.20 if n else 0.22)), form, atlas, n > 0)

    for n, stem in enumerate(('Desk_Plant', 'Terrace_Cafe_Plant')):
        soil = objects[stem + '_Soil'].data.vertices
        center = sum((v.co for v in soil), Vector()) / len(soil)
        form = Form(104 + n)
        form.zamioculcas(0.72 + n * 1.15)
        _place(objects[stem + '_desk_plant'], center, form, atlas, n > 0)

    fig = objects['Indoor_Focus_Plant_fiddle_leaf_fig']
    form = Form(263)
    form.lyrata()
    _place(fig, Vector((5.015, 0.78, 0.22)), form, atlas, False)
