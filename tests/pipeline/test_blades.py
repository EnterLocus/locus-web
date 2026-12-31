"""Preserve surveyed vegetation positions through pre-compression conditioning."""
from pathlib import Path
import struct
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "pipeline"))
from blades import _finish_primitive, _rows, islands, prepare_grass, ribbon
from usd_motion import MotionGLB

STEM = [(-.01, 0., 0.), (.01, 0., 0.), (.006, .14, .05), (.018, .14, .05), (.035, .21, .1)]


class BladeTests(unittest.TestCase):
    def test_root_joint_tip_and_budget(self):
        for steps in [2, 3, 4]:
            vertices, faces = ribbon(STEM, steps)
            self.assertEqual(len(vertices), 2*steps + 1)
            self.assertEqual(len(faces), 3*(2*steps - 1))
            self.assertEqual([p for p, _ in vertices[:2]], STEM[:2])
            self.assertEqual(vertices[-1][0], STEM[-1])
            self.assertEqual([v[1][1] for v in vertices[::2]], [.5+i*.5/steps for i in range(steps+1)])
            self.assertEqual(set(faces), set(range(len(vertices))))
            if steps == 3:
                for k in range(3):
                    self.assertAlmostEqual(vertices[4][0][k]+vertices[5][0][k], STEM[2][k]+STEM[3][k])

    def test_split_normals_and_distinct_triangle_keep_their_data(self):
        points = STEM[:4]+STEM[2:]+[(1, 0, 0), (1, .5, 1), (.5, 0, 1)]
        index = [0,1,2, 1,2,3, 4,5,6, 7,8,9]
        self.assertEqual([len(group) for group in islands(points, index)], [9, 3])
        g = MotionGLB.__new__(MotionGLB)
        g.doc = dict(bufferViews=[dict(buffer=0, byteOffset=0, byteLength=48)],
                     accessors=[dict(type='SCALAR', bufferView=0, count=12, componentType=5125)])
        g.buffer = bytearray(struct.pack("<12I", *index))
        attrs = {"POSITION": g.add_accessor(points,3), "NORMAL": g.add_accessor([(0,1,0)]*10,3),
                 "TEXCOORD_0": g.add_accessor([(0,1)]*7+[(0,0),(1,0),(1,1)],2)}
        part = dict(indices=0, attributes=attrs)
        self.assertEqual(_finish_primitive(g,part,[22,0,0]),1)
        self.assertEqual(_rows(g,attrs["POSITION"])[-3:], points[-3:])
        self.assertEqual(_rows(g,attrs["TEXCOORD_0"])[-3:], [(0,0),(1,0),(1,1)])
        self.assertEqual(_rows(g,attrs["COLOR_0"])[-3:], [(1.,1.,1.)]*3)
        self.assertEqual(_rows(g,part["indices"])[-3:], (5,6,7))

    def test_other_archives_are_not_opened(self):
        self.assertEqual(prepare_grass(None, "a"*64), 0)
