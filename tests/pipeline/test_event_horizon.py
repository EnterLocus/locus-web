"""Check the numeric Web transfer, including texels a colour decoder would lose."""
import gzip
import io
import math
from importlib.util import find_spec
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/pipeline"))
from build_cdn import AssetStore
import event_horizon as orbit


@unittest.skipUnless(find_spec("numpy"), "Conversion requires NumPy")
class OrbitTests(unittest.TestCase):
    def test_lens_reads_both_words_and_does_not_use_the_spare_channel(self):
        import numpy as np
        decoded = orbit._deflection(np.array([[[0, 0, 65535], [0, 1, 0], [1, 0, 1],
                                                 [65535, 65535, 0]]], dtype=np.uint16))
        self.assertEqual(decoded.dtype, np.dtype("<f4"))
        self.assertEqual(decoded[0], 0)
        self.assertGreater(decoded[1], 0)
        self.assertEqual(decoded[2], decoded[1] * 65536.)
        self.assertAlmostEqual(decoded[3], 8 * math.pi, places=5)

    def test_crossings_keep_signed_components_and_one_wrapped_border(self):
        import numpy as np
        raw = np.full((4, 8, 4), 32768, dtype=np.uint16)
        raw[0, 0] = [65535, 0, 65535, 0]
        packed = orbit._crossings(raw, 8, 4)
        self.assertEqual(packed.dtype, np.dtype("<f2"))
        self.assertEqual(list(packed[0, 0]), [1., -1., 1., 0.])
        self.assertGreater(packed[1, -1, 0], 0)
        self.assertFalse(packed[0, 2].any())
        self.assertFalse(packed[-1, 0].any())
        small = orbit._crossings(raw, 4, 2)
        self.assertEqual(small.shape, (2, 4, 4))
        self.assertAlmostEqual(small[0, 0, 1], -.25, places=4)
        self.assertAlmostEqual(small[0, 0, 2], .25, places=4)

    @unittest.skipUnless(find_spec("png"), "PNG16 conversion requires PyPNG")
    def test_compact_and_desktop_layout_and_invalid_input(self):
        import png

        def pixels(count, depth=16):
            stream = io.BytesIO()
            png.Writer(2, 1, greyscale=count == 1, alpha=count == 4, bitdepth=depth).write(
                stream, [[0] * count + [2**depth - 1] * count])
            return stream.getvalue()

        members = {"d": pixels(4), "n": pixels(1), "l": pixels(3)}
        spec = dict(version=1, discMap="d", lensTable="l", discTexture="n",
                    disc=dict(contrast=1., exposure=1., peakTemperatureKelvin=5000))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = orbit.convert_hole(spec, members.__getitem__, AssetStore(root), "ring")
            for table in [out["tables"], out["compact"]]:
                payload = gzip.decompress((root / table["url"]).read_bytes())
                self.assertEqual(len(payload), 2 * 4 + 2 * 8 + 2 + 3)
                self.assertEqual(payload[-5:], bytes([0, 255, 0, 0, 0]))
                self.assertEqual(table["halo"], [1, 1])
            for invalid in [pixels(3, 8), pixels(4)]:
                members["l"] = invalid
                with self.assertRaisesRegex(ValueError, "table format"):
                    orbit.convert_hole(spec, members.__getitem__, AssetStore(root), "ring")
            with self.assertRaisesRegex(ValueError, "revision"):
                orbit.convert_hole(dict(spec, version=3), members.__getitem__, AssetStore(root), "ring")
