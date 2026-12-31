"""The converted dry shoreline must occlude the animated water in world space."""
import json
from pathlib import Path
import struct
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "pipeline"))
from build_cdn import shoreline_glb
from coast import grounded_triangles, seal_sand, refine_rise


class ContactMeshTests(unittest.TestCase):
    def setUp(self):
        self.triangle = {
            "formatVersion": 1,
            "positionsMeters": [[-1, 3, 0], [1, 0, 0], [0, 0, -1]],
            "textureUV": [[0, 0], [1, 0], [0.5, 1]],
            "indices": [0, 2, 1],
        }

    def test_preserves_metres_uv_origin_and_winding(self):
        glb = shoreline_glb(json.dumps(self.triangle).encode())
        magic, version, total, n, kind = struct.unpack_from("<4sIII4s", glb)
        self.assertEqual((magic, version, total, kind, n % 4), (b"glTF", 2, len(glb), b"JSON", 0))
        desc = json.loads(glb[20:20+n])
        self.assertEqual(desc["accessors"][0]["min"], [-1, 0, -1])
        self.assertEqual(desc["accessors"][0]["max"], [1, 3, 0])
        self.assertEqual(struct.unpack_from("<I4s", glb, 20+n), (72, b"BIN\0"))
        for view, fmt, values in zip(desc["bufferViews"], ["<9f", "<6f", "<3I"],
                                     [(-1, 3, 0, 1, 0, 0, 0, 0, -1), (0, 0, 1, 0, 0.5, 1), (0, 2, 1)]):
            self.assertEqual(struct.unpack_from(fmt, glb, 28+n+view["byteOffset"]), values)

    def test_rejects_invalid_geometry(self):
        for key, invalid in [
            ("formatVersion", 2), ("indices", [0, 2, 3]), ("indices", [1, 2]),
            ("indices", [0, -1, 1]), ("textureUV", [[0, 1]] * 2),
            ("textureUV", [[1, float("nan")]] * 3), ("positionsMeters", [[1, 2]] * 3),
        ]:
            with self.subTest(key=key, value=invalid), self.assertRaises(ValueError):
                shoreline_glb(json.dumps({**self.triangle, key: invalid}).encode())


    def test_coast_removes_disconnected_canopy_but_preserves_shore_and_rocks(self):
        points = [[0, y, 8] for y in [0, 2, 3, 7, 8, 9, .01, .5, .1, 10]]
        edges = [1,2,9, 3,4,5, 6,7,8, 0,1,2]
        self.assertEqual(grounded_triangles(edges,points),[1,2,9, 6,7,8, 0,1,2])

    def test_shadow_gap_is_sealed_without_erasing_sky_between_branches(self):
        outer = [(0,0),(1,0),(1,1),(0,1)]
        inner = [(.2,.2),(.8,.2),(.8,.8),(.2,.8)]
        uv = outer+inner
        faces = [0,1,5,0,5,4, 1,2,6,1,6,5, 2,3,7,2,7,6, 3,0,4,3,4,7]
        def geometry(y):
            return [[a,0 if k<4 else y,b] for k,(a,b) in enumerate(uv)]
        self.assertEqual(seal_sand(faces,geometry(4),uv),0)
        self.assertEqual(seal_sand(faces,geometry(1),uv),1)
        self.assertEqual(len(faces),30)
        self.assertEqual(set(faces[-6:]),{4,5,6,7})
        self.assertEqual(seal_sand(faces,geometry(1),uv),0)


class BeachSlopeTests(unittest.TestCase):
    def test_long_edges_are_bisected_once_across_both_faces(self):
        uv = [[0,0],[1,0],[1,1],[0,1]]
        mesh = dict(indices=[0,1,2, 0,2,3], textureUV=uv,
                    positionsMeters=[[x,y,2*y] for x,y in uv])
        refine_rise(mesh, .55)
        self.assertEqual(len(uv), 7)
        self.assertEqual(len(mesh['indices']), 18)
        self.assertEqual(uv.count([.5,.5]), 1)
        self.assertEqual(mesh['positionsMeters'][uv.index([.5,.5])], [.5,.5,1])
        for i in range(0,len(mesh['indices']),3):
            a,b,c = (uv[k] for k in mesh['indices'][i:i+3])
            self.assertGreater((b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]), 0)
            self.assertLessEqual(max(v[1] for v in (a,b,c))-min(v[1] for v in (a,b,c)), .55)
