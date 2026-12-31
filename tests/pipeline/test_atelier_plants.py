"""Keep rooted bases and metric wind behaviour through the Blender handoff."""
import math
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'pipeline'))
from atelier_plants import Form


class PlantTests(unittest.TestCase):
    def test_parameters_are_coherent_and_within_one_opaque_draw(self):
        for method, args in (('lyrata', ()), ('zamioculcas', (1.42,)), ('dracaena', (1.89,))):
            with self.subTest(method=method):
                plant = Form(104)
                getattr(plant, method)(*args)
                count = len(plant.points)
                self.assertEqual(len(plant.uvs), count)
                self.assertEqual(len(plant.wind), count)
                self.assertEqual(len(plant.tint), count)
                self.assertLess(len(plant.faces) * 2, 8000)
                self.assertEqual({k for face in plant.faces for k in face}, set(range(count)))
                self.assertEqual([i for lo, hi in plant.parts for i in range(lo, hi)], list(range(len(plant.faces))))
                self.assertTrue(all(0 < v < 1 for uv in plant.uvs for v in uv))
                self.assertTrue(all(0 <= v <= 1 for tint in plant.tint for v in tint))
                self.assertTrue(all(math.isfinite(v) for p in plant.points for v in p))
                low = min(p[2] for p in plant.points)
                if method == 'zamioculcas':
                    self.assertLess(low, 0)  # anchored in the separate pot's soil
                    self.assertGreater(low, -.011)
                else:
                    self.assertAlmostEqual(low, 0)
                    self.assertLess(max(math.hypot(x, y) for x, y, z in plant.points if z < .32), .151)

    def test_only_tips_bend_and_both_edges_travel_together(self):
        for method in ('dracaena', 'zamioculcas'):
            plant = Form(360)
            getattr(plant, method)(.22)
            flexible = 0
            for start, stop in plant.parts:
                surface = plant.faces[start:stop]
                first = plant.wind[surface[0][-1]]
                last = plant.wind[surface[-1][0]]
                peak = max(plant.wind[i][0] for q in surface for i in q)
                self.assertLess(peak, .015)
                if not peak:
                    continue
                flexible += 1
                self.assertEqual(first[0], 0)
                self.assertLess(first[1], .98)
                self.assertEqual(last[0], peak)
                # Clockwise strip about the central rib.
                for d, c, b, a in surface:
                    self.assertEqual(plant.wind[a], plant.wind[b])
                    self.assertEqual(plant.wind[c], plant.wind[d])
                    self.assertEqual(plant.wind[a][1], plant.wind[d][1])
                    self.assertLess(plant.wind[a][0], plant.wind[d][0])
            self.assertGreater(flexible, 20)
