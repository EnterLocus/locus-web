"""Integration test for Blender's actual pxr/mathutils transform path."""
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

PIPELINE = Path(__file__).resolve().parents[2] / "scripts" / "pipeline"
sys.path.insert(0, str(PIPELINE))
from usd_motion import MotionGLB

from build_cdn import BLENDER_BIN

BLENDER = str(BLENDER_BIN) if BLENDER_BIN.is_file() else (shutil.which("blender") or "")


class MotionTests(unittest.TestCase):
    @unittest.skipUnless(Path(BLENDER).is_file(), "needs Blender with USD support")
    def test_travel_siblings_scope_and_continuous_spin(self):
        # The USD import drops untyped scopes, renames colliding siblings
        # and may keep only the default time. Reproduce the GLB boundary.
        nodes = [dict(name='World', children=[1]), dict(name='Trip', children=[2, 4]),
                 dict(name='East', children=[3]), dict(name='Wing'),
                 dict(name='West', children=[5]), dict(name='Wing.001'),
                 dict(name='Mast')]
        doc = dict(asset=dict(version='2.0'), nodes=nodes, scenes=[dict(nodes=[0, 6])],
                   scene=0, buffers=[dict(byteLength=4)])
        js = json.dumps(doc).encode('utf-8')
        js += b' ' * (-len(js) % 4)
        with tempfile.TemporaryDirectory() as folder:
            src, dst = Path(folder)/'test.usda', Path(folder)/'test.glb'
            src.write_text('''#usda 1.0
(
    startTimeCode = 10
    endTimeCode = 58
    timeCodesPerSecond = 24
    upAxis = "Y"
)
def Xform "World" {
    def Xform "Trip" {
        double3 xformOp:translate.timeSamples = { 10: (0, 0, 0), 58: (-18, 0, 0) }
        uniform token[] xformOpOrder = ["xformOp:translate"]
        def "Copies" {
            def Xform "Mast" {}
        }
        def Xform "East" {
            def Xform "Wing" {
                float xformOp:rotateY.timeSamples = { 10: 0, 58: -360 }
                uniform token[] xformOpOrder = ["xformOp:rotateY"]
            }
        }
        def Xform "West" {
            def Xform "Wing" {
                float xformOp:rotateY.timeSamples = { 10: -30, 34: 20, 58: -30 }
                uniform token[] xformOpOrder = ["xformOp:rotateY"]
            }
        }
    }
}''', encoding="utf-8")
            dst.write_bytes(struct.pack('<4sIII4s', b'glTF', 2, 32+len(js), len(js), b'JSON') +
                            js + struct.pack('<I4sI', 4, b'BIN\0', 0))
            script = ("import sys;sys.path.insert(0,%r);from usd_motion import add_subtree_clips;"
                      "add_subtree_clips(%r,%r,[dict(entityName='Trip',id='move')])" %
                      (str(PIPELINE), str(src), str(dst)))
            result = subprocess.run([BLENDER, '-b', '--factory-startup', '--python-exit-code', '1',
                                     '--python-expr', script], text=True, capture_output=True, timeout=45)
            self.assertEqual(result.returncode, 0, result.stdout[-600:] + result.stderr[-600:])
            out = MotionGLB(dst)
        self.assertEqual(out.doc['scenes'][0]['nodes'], [0])
        self.assertEqual(out.nodes[1]['children'], [2, 4, 6])
        clip, = out.doc['animations']
        self.assertEqual(clip['name'], 'move')
        tracks = {c['target']['node']: clip['samplers'][c['sampler']] for c in clip['channels']}
        self.assertEqual(set(tracks), {1, 3, 5})
        for node, count in ((1,2), (3,5), (5,3)):
            times = out.doc['accessors'][tracks[node]['input']]
            self.assertEqual((times['min'], times['max'], times['count']), ([0], [2], count))

        def values(node):
            a = out.doc['accessors'][tracks[node]['output']]
            v = out.doc['bufferViews'][a['bufferView']]
            return struct.unpack_from('<%df' % (v['byteLength']//4), out.buffer, v['byteOffset'])

        self.assertEqual(values(1), (0, 0, 0, -18, 0, 0))
        # A quaternion on the opposite hemisphere without intermediate
        # keys would interpolate to a stationary rotor.
        q = values(3)
        self.assertAlmostEqual(abs(q[10]), 1, places=5)
        for i in range(0, 16, 4):
            self.assertGreater(sum(a*b for a, b in zip(q[i:i+4],q[i+4:i+8])), 0)
