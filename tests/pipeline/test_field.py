"""The browser receives only complete, bounded, decodable LFM1 batches."""
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

PIPELINE = Path(__file__).resolve().parents[2] / "scripts" / "pipeline"


def patch(indices=(0, 1, 2), classes=(3, 3, 3)):
    vertices = []
    for x, kind in enumerate(classes):
        values = [float(x), 0, 1, 0, 0, 1, 0, kind] + [0]*16
        vertices.append(struct.pack("<24f", *values))
    return (struct.pack("<4I", len(vertices), len(indices), 2, 0) +
            b"".join(vertices) + struct.pack("<%dI" % len(indices), *indices))


class MotionFieldTests(unittest.TestCase):
    def encode(self, payload, *mode):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp)/"actor.lfm"
            src.write_bytes(b"LFM1" + struct.pack("<3I", 1, 0, 0) + payload)
            result = subprocess.run(["node", str(PIPELINE / "pack_field.mjs"), str(src), tmp, *mode],
                                    capture_output=True, text=True, timeout=15)
            batch = Path(tmp)/"field-0.bin"
            return result, batch.read_bytes() if batch.is_file() else b""

    def test_surface_split_alignment_and_bounds(self):
        proc, batch = self.encode(patch((0, 1, 2, 3, 4, 5), (2, 2, 2, 1, 1, 1)))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(json.loads(proc.stdout), {"files": 1, "triangles": 2})
        offset = 0
        for lo in (0.0, 3.0):
            verts, indices, vbytes, ibytes, placement = struct.unpack_from("<5I", batch, offset)
            self.assertEqual((verts, indices, placement), (3, 3, 2))
            self.assertEqual(struct.unpack_from("<f", batch, offset+20)[0], lo)
            self.assertEqual(struct.unpack_from("<f", batch, offset+116)[0], 2)
            offset += (212 + vbytes + ibytes + 3) & ~3
        self.assertEqual(offset, len(batch))

    def test_compact_profile_keeps_wave_grid_and_simplifies_the_bed(self):
        size = 13
        cells = []
        for i in range((size - 1) * size):
            if i % size < size - 1:
                cells.extend([i, i+1, i+size, i+1, i+size+1, i+size])
        for kind in (1, 2):
            points = []
            for i in range(size * size):
                xyz = [i % size, 16 if kind == 1 else 0, i // size]
                points.append(struct.pack("<24f", *(xyz + [0, 0, 1, 0, kind] + [0]*16)))
            data = (struct.pack("<4I", len(points), len(cells), 1, 0) +
                    b"".join(points) + struct.pack("<%dI" % len(cells), *cells))
            proc, body = self.encode(data, "--compact")
            self.assertEqual(proc.returncode, 0, proc.stderr)
            count = struct.unpack_from("<I", body, 4)[0]
            if kind == 1:
                self.assertEqual(count, len(cells))
            else:
                self.assertGreater(count, 0)
                self.assertLess(count, len(cells) // 4)
            self.assertEqual(count // 3, json.loads(proc.stdout)["triangles"])

    def test_bad_geometry_cannot_ship(self):
        for data, reason in [(patch()[:-1], "Truncated"),
                             (patch((0, 1, 3)), "outside patch"),
                             (patch(classes=(1, 0, 0)), "Mixed water"),
                             (patch()+bytes(4), "length mismatch")]:
            with self.subTest(reason=reason):
                result, _ = self.encode(data)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(reason, result.stderr)
