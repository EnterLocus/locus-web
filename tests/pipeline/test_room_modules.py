"""Repeatable tiles are public parts of a reviewed Room, never extra Rooms."""
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "pipeline"))

import build_cdn
from arcade_deck import FOUR_TIERS, join_deck
from usd_motion import MotionGLB


class RoomModulesTests(unittest.TestCase):
    def test_leading_joint_preserves_neighbouring_attributes_and_positions(self):
        raw = struct.pack("<8f", .003, .01, -.05, 99, .78, -.2, 0, 107)
        glb = dict(
            nodes=[], materials=[dict(name="MAT_Jade_Floor__shared", pbrMetallicRoughness={})],
            meshes=[dict(primitives=[dict(material=0, attributes=dict(POSITION=0))])],
            buffers=[dict(byteLength=len(raw))],
            bufferViews=[dict(byteLength=len(raw), byteStride=16, buffer=0)],
            accessors=[dict(componentType=5126, bufferView=0, type="VEC3", count=2, min=[.003, -.2, -.05])],
        )
        desc = json.dumps(glb).encode()
        desc += b" " * (-len(desc) % 4)
        with tempfile.TemporaryDirectory() as folder:
            model = Path(folder) / "test.glb"
            model.write_bytes(struct.pack("<4sIII4s", b"glTF", 2, 28+len(desc)+len(raw), len(desc), b"JSON")
                              + desc + struct.pack("<I4s",len(raw),b"BIN\0") + raw)
            join_deck(model, 0)
            out = MotionGLB(model)
            self.assertEqual(out.buffer[4:], raw[4:])
            self.assertAlmostEqual(struct.unpack_from("<f",out.buffer)[0], -.00305)
            self.assertAlmostEqual(out.doc["accessors"][0]["min"][0], -.00305)
            self.assertIn("locusPlanarXZ",out.doc["materials"][0]["extras"])
            with self.assertRaisesRegex(ValueError, "Missing deck joint"):
                join_deck(model, 0)

    def test_missing_declared_light_layer_does_not_create_a_silent_partial_tile(self):
        with tempfile.TemporaryDirectory() as folder, zipfile.ZipFile(io.BytesIO(),"w") as archive:
            store = build_cdn.AssetStore(Path(folder))
            layers = dict(entities=["floor"], layers=[dict(luminaireGroupID="main",image="missing.png")])
            with self.assertRaises(KeyError):
                build_cdn.convert_baked_layers(layers,"test",archive,"room",store)
            self.assertFalse(store.written)

    def test_published_templates_each_carry_one_geometry_and_one_shared_lamp_layer(self):
        cdn=ROOT / "public" / "cdn"
        if not (cdn / "catalog.json").is_file():
            self.skipTest("No built catalog")
        entries=json.loads((cdn / "attributions.json").read_bytes())["items"]
        item=next((a for a in entries if a["packageSHA256"]==FOUR_TIERS),None)
        if item is None:
            self.skipTest("Slice does not contain the approved arcade")
        rooms=json.loads((cdn / "catalog.json").read_bytes())["rooms"]
        room=next(r for r in rooms if r["id"]==item["packageID"])
        self.assertIn("repeatable-modules",room["support"]["supported"])
        tiles=room["repeatableModules"]
        self.assertEqual([len(m["poses"]) for m in tiles],[14,5,1,55])
        self.assertEqual(len({m["sceneUrl"] for m in tiles}),4)
        circuits={c["id"] for c in room["lighting"]["luminaireGroups"]}
        for tier in tiles:
            self.assertEqual((cdn/tier["sceneUrl"]).stat().st_size,tier["stats"]["glbByteCount"])
            layer,=tier["bakedIndirect"]["layers"]
            self.assertTrue((cdn/layer["url"]).is_file())
            self.assertIn(layer["luminaireGroupID"],circuits)
            self.assertEqual(layer["luminaireGroupID"],tier["luminaireBindings"][0]["luminaireGroupID"])
