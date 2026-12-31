"""Offline, synthetic tests for the public sky and re-rigging boundaries."""
import json
import math
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "pipeline"))
from instruments import (
    CAB_DIALS, FIREWOOD, clear_saucer_footprint, bind_firewood, instrument_room,
    split_dial, weather_windows, mark_illuminated_panels, journey_sky, orient_fittings,
)
from usd_motion import MotionGLB
from sky_maps import MAPS, verified_inputs


class ConversionTests(unittest.TestCase):
    def test_solid_fittings_keep_shadow_casters_and_do_not_cull_window_backs(self):
        solids = [{"name": name, "doubleSided": True, "extras": {"before": 1}} for name in
                  ("M_moquette", "M_celadon", "M_walnut", "M_opal", "Rose", "Twill", "Bottle green braid")]
        thin = [{"name": name, "doubleSided": True} for name in ("M_etched", "M_linen", "M_petal", "M_china")]
        glb = SimpleNamespace(doc={"materials": solids + thin})
        solids[0]["alphaMode"] = "BLEND"
        with self.assertRaisesRegex(ValueError, "fittings"):
            orient_fittings(glb)
        self.assertTrue(all(x["doubleSided"] for x in solids))
        del solids[0]["alphaMode"]
        orient_fittings(glb)
        for mat in solids:
            self.assertFalse(mat["doubleSided"])
            self.assertEqual(mat["extras"], {"before": 1, "locusTwoSidedShadow": True})
        self.assertTrue(all(x["doubleSided"] and "extras" not in x for x in thin))


    def test_sky_preserves_the_painted_plate_and_calibrates_only_the_day_path(self):
        env = {"directSun": {"enabled": True, "illuminanceLux":5500}, "imageBasedLight": "original.jpg"}
        sky = journey_sky(env)
        self.assertTrue(sky["paintedHorizon"])
        self.assertEqual(env["imageBasedLight"], "original.jpg")
        stops = env["sunPath"]["panoramaGrade"]["stops"]
        alt = [s["elevationDegrees"] for s in stops]
        self.assertEqual(alt, sorted(set(alt)))
        self.assertEqual(stops[-1]["color"], [1, 1, 1])
        with self.assertRaises(ValueError):
            journey_sky(env)

    def test_coastal_panels_do_not_light_the_paint_and_signage(self):
        def panel(name):
            return dict(name=name, emissiveTexture={"index": 1})
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "view.glb"
            glb = MotionGLB.__new__(MotionGLB)
            glb.path, glb.buffer = path, bytearray(4)
            names = ["station_0", "hermit_0", "lamp_0", "stop_0", "stilts_0", "shrine_0"]
            names.extend("house%d_5" % i for i in range(1, 7))
            names.extend(["Signs", "Caustics", "lighthouse_10"])
            glb.doc = dict(buffers=[{}], nodes=[], materials=list(map(panel, names)))
            glb.save()
            mark_illuminated_panels(path)
            materials = MotionGLB(path).doc["materials"]
            self.assertTrue(all(m["extras"]["locusWindowLight"] for m in materials[:12]))
            self.assertNotIn("extras", materials[12])
            self.assertEqual(materials[13]["extras"], {"locusCausticWidth": 48})
            self.assertEqual(materials[14]["extras"]["locusLens"], [3.5, 0, -21.2])
            glb.doc["materials"][2] = panel("other")
            glb.save()
            before = path.read_bytes()
            with self.assertRaisesRegex(ValueError, "lamp_0"):
                mark_illuminated_panels(path)
            self.assertEqual(path.read_bytes(), before)

    def test_fittings_keep_their_winding_on_both_walls(self):
        import tiebacks
        def normal(points, face):
            a, b, c = (points[i] for i in face[:3])
            x = [v-w for v, w in zip(b, a)]
            y = [v-w for v, w in zip(c, a)]
            return [x[i-2]*y[i-1]-x[i-1]*y[i-2] for i in range(3)]
        for cord, rings in [(True, tiebacks._cord()), (False, tiebacks._button())]:
            points, faces, uv = tiebacks.shape(rings, cord)
            count = len(tiebacks.STUDS)*2
            size = len(points)//count
            self.assertEqual(len(points), size*count)
            self.assertEqual(sum(map(len, faces)), len(uv))
            self.assertTrue(all(len({v//size for v in f}) == 1 for f in faces))
            self.assertTrue(all(0 <= u <= 1 for u, v in uv))
            edges = {(a,b) for f in faces for a,b in zip(f, f[1:]+f[:1])}
            self.assertEqual(len(edges), len(uv))
            # The cord tucks both ends into fabric, the stud has a closed face.
            boundaries = sum((b,a) not in edges for a,b in edges)
            self.assertEqual(boundaries, count*(2 if cord else 1)*len(rings[0]))
            for i in range(count):
                ring = faces[(i+1)*len(faces)//count-1]
                if not cord:
                    self.assertLess(normal(points, ring)[2]*points[ring[0]][2], 0)
        points, faces = tiebacks.welting([(-1., 1.), (1., -1.)])
        self.assertEqual(len(points), len(faces))
        directed = {(a, b) for f in faces for a, b in zip(f, f[1:]+f[:1])}
        self.assertEqual(len(directed), 4*len(faces))
        self.assertTrue(all((b,a) in directed for a,b in directed))
        self.assertTrue(all(math.hypot(*normal(points, face)) > 1e-7 for face in faces))

    def test_cup_light_correction_respects_the_console_island(self):
        from PIL import Image
        chart = next(iter(CAB_DIALS.values()))["console"]
        lit, shade = (141, 91, 43), (4, 3, 2)
        original = Image.new("RGB", (2048, 2048), lit)
        original.paste(shade, (137, 592, 150, 593))
        original.putpixel((144, 593), (157, 91, 23))
        clear_saucer_footprint(original, chart)
        self.assertEqual(original.getpixel((144, 592)), lit)
        self.assertEqual(original.getpixel((140, 592)), shade)
        self.assertEqual(original.getpixel((144, 593)), (157, 91, 43))
        with self.assertRaisesRegex(ValueError, "radiance grid"):
            clear_saucer_footprint(Image.new("RGB", (256, 256)), chart)

    def test_sky_sources_need_recognized_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            with self.assertRaises(FileNotFoundError):
                list(verified_inputs(folder))
            for _, url, _ in MAPS:
                (folder / url.rsplit("/", 1)[1]).write_bytes(b"wrong revision")
            with self.assertRaisesRegex(ValueError, "Unrecognized sky map"):
                list(verified_inputs(folder))

    def dial(self, indices):
        # Vertices are interleaved and triangles share an index buffer with
        # a leading offset. The first triangle is the detached pointer.
        buf = bytearray()
        for x in (1, 1.02, 1.01, 1.2, 1.3, 1.4):
            buf += struct.pack("<4f", 42, x, 2, 3)
        offset = len(buf)
        buf += struct.pack("<8H", 88, 88, *indices)
        doc = {
            "accessors": [
                dict(bufferView=0, byteOffset=4, count=6, componentType=5126, type="VEC3"),
                dict(bufferView=1, byteOffset=4, count=6, componentType=5123, type="SCALAR"),
            ],
            "bufferViews": [dict(byteStride=16), dict(byteOffset=offset)],
            "meshes": [dict(primitives=[dict(attributes={"POSITION": 0}, material=3, indices=1)])],
        }
        glb = SimpleNamespace(doc=doc, nodes=[dict(name="Face", mesh=0)], buffer=buf)
        dial = dict(surface="Face", center=[1, 2, 3], axis=[0, 0, 1], radius=.06,
                    restAngle=-47.52, startAngle=-135, degreesPerKmh=2.7)
        split_dial(glb, dial)
        return glb

    def test_needle_separates_without_losing_material_or_changing_rest_pose(self):
        glb = self.dial([0, 1, 2, 3, 4, 5])
        self.assertEqual(struct.unpack("<8H", glb.buffer[-16:]), (88, 88, 3, 4, 5, 0, 1, 2))
        self.assertEqual(glb.doc["accessors"][2]["byteOffset"], 10)
        self.assertEqual(glb.doc["meshes"][1]["primitives"][0]["material"], 3)
        self.assertEqual(glb.nodes[-1]["translation"], [-1, -2, -3])
        rig = glb.nodes[1]["extras"]["locusSpeedometer"]
        self.assertAlmostEqual(rig["zero"] + 32.4 * rig["radiansPerKmh"], 0)

    def test_never_apply_calibration_to_another_revision_or_split_a_solid(self):
        self.assertFalse(instrument_room("unrelated.glb", "changed"))
        with self.assertRaisesRegex(ValueError, "boundary cuts"):
            self.dial([0, 1, 3, 2, 4, 5])

    def test_weather_pane_follows_a_curved_window_frame_with_meter_uvs(self):
        n = 84
        data = b''.join(struct.pack('<3f', 2*math.cos(i*math.tau/n), math.sin(i*math.tau/n), -2)
                        for i in range(n))
        doc = {
            'asset': {'version': '2.0'}, 'buffers': [{'byteLength': len(data)}],
            'nodes': [{'children': [1]}, {'name': 'Band', 'mesh': 0}], 'materials': [],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
            'bufferViews': [{'buffer': 0, 'byteLength': len(data)}],
            'accessors': [dict(bufferView=0, componentType=5126, type='VEC3', count=n)],
        }
        meta = json.dumps(doc).encode()
        meta += b' ' * (-len(meta) % 4)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'synthetic.glb'
            path.write_bytes(struct.pack('<4s4I', b'glTF', 2, 28+len(data)+len(meta), len(meta), 0x4E4F534A)
                             + meta + struct.pack('<I4s', len(data), b'BIN\0') + data)
            glb = MotionGLB(path)
            spec = dict(header='Band', top=2, low=.5, inset=.05)
            with self.assertRaisesRegex(ValueError, 'Incomplete'):
                weather_windows(glb, dict(spec, top=2.2))
            weather_windows(glb, spec)
            glb.save()
            result = MotionGLB(path)
            attrs = result.doc['accessors']
            self.assertEqual(attrs[-1]['count'], n*6)
            self.assertEqual(attrs[-1]['type'], 'VEC2')
            self.assertAlmostEqual(attrs[1]['max'][0], 1.95)
            self.assertEqual(attrs[1]['max'][2], -.5)
            self.assertEqual(result.nodes[0]['children'], [1, 2])
            path_meters, height = struct.unpack_from('<2f', result.buffer, len(result.buffer)-8)
            self.assertGreater(path_meters, 9)
            self.assertEqual(height, 2)

    def test_burner_material_requires_matching_revision_and_fire(self):
        self.assertFalse(bind_firewood("unrelated.glb", "changed", []))
        sha, (name, fire_id) = next(iter(FIREWOOD.items()))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'scene.glb'
            glb = MotionGLB.__new__(MotionGLB)
            glb.path, glb.buffer = path, bytearray(4)
            glb.doc = dict(buffers=[{}], nodes=[], materials=[{"name":"grate"},{"name":name}])
            glb.save()
            with self.assertRaisesRegex(ValueError, "burner"):
                bind_firewood(path, sha, [{"id":fire_id, "preset":"snow"}])
            self.assertTrue(bind_firewood(path, sha, [{"id":fire_id, "preset":"fire"}]))
            grate, log = MotionGLB(path).doc["materials"]
            self.assertNotIn("extras",grate)
            self.assertEqual(log["extras"]["locusCharredFuel"],fire_id)
