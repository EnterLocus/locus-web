import ast
import math
import pathlib
import shutil
import subprocess
import unittest


def _mat_mul_3x3(a, b):
    return [
        [sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)]
        for i in range(3)
    ]


class AnchorPoseConversionTests(unittest.TestCase):
    def test_room_seat_extent_uses_mesh_after_rotation(self):
        blender = pathlib.Path("/Applications/Blender.app/Contents/MacOS/Blender")
        if not blender.is_file():
            command = shutil.which("blender")
            if not command:
                self.skipTest("needs Blender")
            blender = pathlib.Path(command).resolve()
        pipeline = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "pipeline"
        # A 45° triangle lacks the far corner of its local bounding box.
        script = f"""
import bpy, math, sys
sys.path.insert(0, {str(pipeline)!r})
from usdz_to_glb import compute_yup_bounds
bpy.ops.wm.read_factory_settings(use_empty=True)
mesh = bpy.data.meshes.new("corner")
mesh.from_pydata([(0,0,0),(2,0,0),(0,2,3)], [], [(0,1,2)])
obj = bpy.data.objects.new("corner", mesh)
bpy.context.collection.objects.link(obj)
obj.rotation_euler.z = math.pi / 4
bpy.context.view_layer.update()
room = compute_yup_bounds(room=True)
assert room["min"] == [-1.41421, 0, -1.41421], room
assert room["max"] == [1.41421, 3, 0], room
assert compute_yup_bounds()["min"][2] == -2.82843
"""
        result = subprocess.run(
            [str(blender), "-b", "--factory-startup", "--python-exit-code", "1", "--python-expr", script],
            text=True, capture_output=True, timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_usdz_to_glb_extract_anchor_poses_avoids_basis_conjugation(self):
        script_path = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "pipeline" / "usdz_to_glb.py"
        src = script_path.read_text(encoding="utf-8")
        tree = ast.parse(src, filename=str(script_path))

        fn = next(
            (node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef) and node.name == "extract_anchor_poses"),
            None,
        )
        self.assertIsNotNone(fn, "extract_anchor_poses must exist in usdz_to_glb.py")
        # Inspect executable AST (ignoring comments) to confirm m_yup = basis @ obj.matrix_world without .inverted()
        m_yup_assign = next(
            (
                node for node in ast.walk(fn)
                if isinstance(node, ast.Assign)
                and any(isinstance(t, ast.Name) and t.id == "m_yup" for t in node.targets)
            ),
            None,
        )
        self.assertIsNotNone(m_yup_assign, "extract_anchor_poses must assign m_yup")
        self.assertIsInstance(m_yup_assign.value, ast.BinOp)
        self.assertIsInstance(m_yup_assign.value.op, ast.MatMult)
        called_attrs = [
            node.func.attr for node in ast.walk(m_yup_assign.value)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
        ]
        self.assertNotIn("inverted", called_attrs, "Must not conjugate Y-up USD anchor poses by basis.inverted()")

    def test_left_multiply_recovers_identity_for_usd_upright_anchor(self):
        # Blender USD import stores Y-up USD prims rotated +90° around X into Blender's Z-up world:
        # M_blender = Rx(+90°). Converting back to glTF Y-up via left-multiply Rx(-90°) @ M_blender yields I.
        rx_plus_90 = [
            [1.0, 0.0, 0.0],
            [0.0, 0.0, -1.0],
            [0.0, 1.0, 0.0],
        ]
        rx_minus_90 = [
            [1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, -1.0, 0.0],
        ]
        recovered = _mat_mul_3x3(rx_minus_90, rx_plus_90)
        for i in range(3):
            for j in range(3):
                expected = 1.0 if i == j else 0.0
                self.assertAlmostEqual(recovered[i][j], expected, places=6)

        # Verify diagonal yaw (45° around USD +Y -> rotated into Blender Z-up as Rx(+90°) @ Ry(45°))
        c = math.cos(math.pi / 4.0)
        s = math.sin(math.pi / 4.0)
        ry_45 = [
            [c, 0.0, s],
            [0.0, 1.0, 0.0],
            [-s, 0.0, c],
        ]
        m_blender_diag = _mat_mul_3x3(rx_plus_90, ry_45)
        recovered_diag = _mat_mul_3x3(rx_minus_90, m_blender_diag)
        for i in range(3):
            for j in range(3):
                self.assertAlmostEqual(recovered_diag[i][j], ry_45[i][j], places=6)


if __name__ == "__main__":
    unittest.main()
