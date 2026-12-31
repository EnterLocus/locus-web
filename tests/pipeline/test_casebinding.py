"""Checks for the desk and terrace details in the Web conversion."""
from collections import Counter
from pathlib import Path
import sys
from importlib.util import find_spec
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'pipeline'))
from casebinding import case_geometry, lantern_layers


class BindingTests(unittest.TestCase):
    @unittest.skipUnless(find_spec('numpy'), 'Blender conversion requires NumPy')
    def test_diffuser_and_incident_light_share_a_panel(self):
        import numpy as np
        paper, lamp = lantern_layers()
        self.assertEqual(paper.shape, lamp.shape)
        for layer in (paper, lamp):
            self.assertTrue(np.isfinite(layer).all())
            self.assertTrue((layer > 0).all())
            self.assertLess(layer[:6].mean(), layer[200:300].mean())
            self.assertLess(layer[:, :7].mean(), layer[:, 100:156].mean())
        # The light starts below centre. It should still reach the cap.
        bands = lamp[:, :, 0].reshape(8, -1).mean(axis=1)
        self.assertIn(bands.argmax(), (2, 3))
        self.assertGreater(bands[-1], .1)
        self.assertTrue(np.all(lamp[:, :, 0] > lamp[:, :, 2]))

    def test_hinged_case_and_paper_close_inside_authored_box(self):
        for dimensions in ((.22, .17, .02606), (.28, .22, .04237)):
            with self.subTest(dimensions=dimensions):
                board, points, polys, charts = case_geometry(*dimensions)
                self.assertEqual(len(charts), len(polys))
                for axis, maximum in enumerate(dimensions):
                    self.assertEqual(min(p[axis] for p in points), 0)
                    self.assertAlmostEqual(max(p[axis] for p in points), maximum)
                # Two distinct closed solids, no paper peeking through a board.
                for paper in (False, True):
                    edges = Counter()
                    for polygon, (face, leaves) in zip(polys, charts):
                        if leaves != paper:
                            continue
                        self.assertIn(abs(face), (1, 2, 4))
                        for i, a in enumerate(polygon):
                            b = polygon[(i + 1) % len(polygon)]
                            self.assertNotEqual(points[a], points[b])
                            edges[a, b] += 1
                            if paper:
                                x, y, z = points[a]
                                self.assertTrue(board <= z <= dimensions[2] - board)
                                self.assertTrue(.0029 < x < dimensions[0] - .0029)
                                self.assertTrue(.0029 < y < dimensions[1] - .0029)
                    self.assertTrue(edges)
                    for (a, b), count in edges.items():
                        self.assertEqual(count, 1)
                        self.assertEqual(edges[b, a], 1)
