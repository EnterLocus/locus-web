"""Source isolation and offline review guard for Crescent Shore's dedicated Web assets."""
import hashlib
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from crescent import verify


class CrescentReviewTests(unittest.TestCase):
    def test_input_list_covers_every_inherited_texture(self):
        receipt = json.loads((verify.ROOT / 'reviewed.json').read_text())
        layers = json.loads((verify.ROOT / 'inputs.json').read_text())
        self.assertEqual(layers, receipt["sourceTextures"])
        maps = {key: value for group in layers.values() for key, value in group.items()}
        self.assertEqual(len(maps), 49)
        self.assertFalse(any(name.endswith((".m4a", ".wav", ".mp3")) for name in maps))
        derived = {'midground.usdc', 'textures/tex_beach_normal.png', 'textures/tex_beach_albedo.jpg'}
        for name in ('silver_cedar', 'basalt'):
            derived.update({'textures/' + name + '.jpg', 'textures/' + name + '_n.png'})
        usd = receipt["inventory"]["usdzMembers"]
        self.assertEqual(set(usd) - derived, {k for k in maps if k.startswith("textures/")})
        for path in set(usd) - derived:
            self.assertEqual(usd[path], maps[path])
        self.assertEqual(len(receipt["webHashes"]), 11)
        self.assertEqual(receipt["identity"], verify.VIEW + "-web")

    def test_equal_length_replacement_or_extra_payload_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            content = b"shore"
            digest = hashlib.sha256(content).hexdigest()
            rel = f"assets/view-sunlit-bay-bed.{digest[:10]}.bin"
            path = folder / rel
            path.parent.mkdir()
            path.write_bytes(content)
            verify.check_assets(folder, {rel: digest})
            path.write_bytes(b"chalk")
            with self.assertRaisesRegex(ValueError, "Unexpected bytes"):
                verify.check_assets(folder, {rel: digest})
            path.write_bytes(content)
            (path.parent / "extra.wav").touch()
            with self.assertRaisesRegex(ValueError, "inventory"):
                verify.check_assets(folder, {rel: digest})

    def test_self_signed_bundle_is_not_a_review(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "receipt.json").write_text('{"status":"candidate"}')
            with self.assertRaisesRegex(ValueError, "Not the reviewed edition"):
                verify.verify(folder)

    def test_external_texture_reference_is_not_an_embedded_payload(self):
        def encode(image):
            text = json.dumps({"buffers": [{}], "images": [image]}).encode()
            return struct.pack("<4sIII4s", b"glTF", 2, 20+len(text), len(text), b"JSON") + text
        verify.check_embedded(encode({"bufferView": 0}))
        with self.assertRaisesRegex(ValueError, "External"):
            verify.check_embedded(encode({"uri": "other.webp"}))
