#!/usr/bin/env python3
"""Blender headless converter: Locus USDZ -> web-optimized GLB + exact metric metadata.

Invoked via:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/pipeline/usdz_to_glb.py -- \
    --input scene.usdz --output scene.glb --meta scene.meta.json [--baked-entities ...] [--max-tex 2048]
"""

from __future__ import annotations

import argparse
import json
import math
import os
import struct
import sys
from typing import Any, Dict, List, Set

import bpy
import mathutils


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--meta", required=True)
    parser.add_argument("--baked-entities", default="[]", help="JSON array of bakedIndirect entity names")
    parser.add_argument("--anchor-entities", default="[]", help="JSON array of anchor entity names to record world poses")
    parser.add_argument("--room", action="store_true", help="Measure the horizontal footprint used by seat anchors")
    parser.add_argument("--atelier", action="store_true")
    parser.add_argument("--cab-profile", default="null")
    parser.add_argument("--ambient-animations", default="[]")
    parser.add_argument("--strip-baked-emissive", action="store_true")
    parser.add_argument("--max-tex", type=int, default=2048)
    parser.add_argument("--max-triangles", type=int, default=0, help="Optional target max triangle budget for oversized midgrounds")
    parser.add_argument("--image-quality", type=int, default=82)
    return parser.parse_args(argv)


def zup_to_yup(vec: mathutils.Vector) -> List[float]:
    """Convert Blender Z-up right-handed coordinates to glTF/Locus Y-up right-handed coordinates."""
    return [round(float(vec.x), 5), round(float(vec.z), 5), round(float(-vec.y), 5)]


def collect_descendants(root_names: Set[str]) -> Set[bpy.types.Object]:
    selected: Set[bpy.types.Object] = set()
    by_name = {obj.name: obj for obj in bpy.data.objects}

    def add_subtree(obj: bpy.types.Object) -> None:
        if obj in selected:
            return
        selected.add(obj)
        for child in obj.children:
            add_subtree(child)

    for name in root_names:
        if name in by_name:
            add_subtree(by_name[name])
    return selected


def reorder_uv_layers() -> int:
    """Guarantee TEXCOORD_0 == 'st' and TEXCOORD_1 == 'LocusIndirectUV' wherever both exist."""
    reordered = 0
    for mesh in bpy.data.meshes:
        names = [u.name for u in mesh.uv_layers]
        if "LocusIndirectUV" in names and "st" in names:
            if names[0] != "st" or names[1] != "LocusIndirectUV":
                n_loops = len(mesh.loops)
                st_data = [0.0] * (n_loops * 2)
                ind_data = [0.0] * (n_loops * 2)
                mesh.uv_layers["st"].data.foreach_get("uv", st_data)
                mesh.uv_layers["LocusIndirectUV"].data.foreach_get("uv", ind_data)

                extras_uvs = []
                for uv_name in names:
                    if uv_name not in ("st", "LocusIndirectUV"):
                        buf = [0.0] * (n_loops * 2)
                        mesh.uv_layers[uv_name].data.foreach_get("uv", buf)
                        extras_uvs.append((uv_name, buf))

                while len(mesh.uv_layers) > 0:
                    mesh.uv_layers.remove(mesh.uv_layers[0])

                u0 = mesh.uv_layers.new(name="st")
                u0.data.foreach_set("uv", st_data)
                u1 = mesh.uv_layers.new(name="LocusIndirectUV")
                u1.data.foreach_set("uv", ind_data)
                for uv_name, buf in extras_uvs:
                    ux = mesh.uv_layers.new(name=uv_name)
                    ux.data.foreach_set("uv", buf)

                mesh.uv_layers.active_index = 0
                u0.active = True
                u0.active_render = True
                reordered += 1
        elif "st" in names and names[0] != "st":
            n_loops = len(mesh.loops)
            st_data = [0.0] * (n_loops * 2)
            mesh.uv_layers["st"].data.foreach_get("uv", st_data)
            others = []
            for uv_name in names:
                if uv_name != "st":
                    buf = [0.0] * (n_loops * 2)
                    mesh.uv_layers[uv_name].data.foreach_get("uv", buf)
                    others.append((uv_name, buf))
            while len(mesh.uv_layers) > 0:
                mesh.uv_layers.remove(mesh.uv_layers[0])
            u0 = mesh.uv_layers.new(name="st")
            u0.data.foreach_set("uv", st_data)
            for uv_name, buf in others:
                ux = mesh.uv_layers.new(name=uv_name)
                ux.data.foreach_set("uv", buf)
            mesh.uv_layers.active_index = 0
            u0.active = True
            u0.active_render = True
            reordered += 1
    return reordered


def optimize_materials(baked_objs: Set[bpy.types.Object], strip_baked_emissive: bool) -> Dict[str, int]:
    """Convert expensive refractive transmission glass to clean alpha-blended PBR glass,
    and strip redundant fallback baked-indirect emissive atlases when runtime composites them."""
    stats = {"glass_converted": 0, "baked_emissive_stripped": 0, "baked_tagged": 0}

    baked_mats: Set[bpy.types.Material] = set()
    for obj in baked_objs:
        obj["locusBakedIndirect"] = True
        stats["baked_tagged"] += 1
        if obj.type == "MESH" and obj.data:
            for mat in obj.data.materials:
                if mat is not None:
                    baked_mats.add(mat)

    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue

        # 1. Baked indirect receiver material handling
        is_baked = mat in baked_mats or "__LocusIndirect__" in mat.name
        if is_baked:
            mat["locusBakedIndirect"] = True
            if strip_baked_emissive:
                em = bsdf.inputs.get("Emission Color")
                if em and em.is_linked:
                    for link in list(em.links):
                        mat.node_tree.links.remove(link)
                    em.default_value = (0.0, 0.0, 0.0, 1.0)
                    stats["baked_emissive_stripped"] += 1
                es = bsdf.inputs.get("Emission Strength")
                if es:
                    es.default_value = 0.0

        # 2. Architectural glass: USD opacity < 1 often imports with Transmission Weight ~0.9 & Alpha=1.0.
        # In WebGL2 / WebXR, KHR_materials_transmission triggers a second full-scene render pass every frame
        # and blocks/distorts sky shaders behind windows. Convert to clean alpha-blended reflective glass.
        tw_in = bsdf.inputs.get("Transmission Weight")
        alpha_in = bsdf.inputs.get("Alpha")
        rough_in = bsdf.inputs.get("Roughness")
        if tw_in and not tw_in.is_linked and alpha_in and not alpha_in.is_linked:
            tw = float(tw_in.default_value)
            alpha = float(alpha_in.default_value)
            rough = float(rough_in.default_value) if (rough_in and not rough_in.is_linked) else 0.05
            if tw > 0.25 and alpha > 0.92:
                # Preserve frosted glass vs clear architectural glass
                if rough > 0.18:
                    target_alpha = max(0.24, min(0.55, 1.0 - tw * 0.65))
                else:
                    target_alpha = max(0.08, min(0.22, 1.0 - tw * 0.88))
                tw_in.default_value = 0.0
                alpha_in.default_value = target_alpha
                if hasattr(mat, "blend_method"):
                    mat.blend_method = "BLEND"
                mat["locusArchitecturalGlass"] = True
                stats["glass_converted"] += 1

        # 3. Clean up overly dark clearcoat/unused specular issues on uncoated transparent glass
        if alpha_in and not alpha_in.is_linked and float(alpha_in.default_value) < 0.95:
            if hasattr(mat, "blend_method"):
                mat.blend_method = "BLEND"

    return stats


def decimate_oversized_scene(max_triangles: int) -> int:
    if max_triangles <= 0:
        return 0
    total_tris = 0
    mesh_objs = []
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.data and len(obj.data.polygons) > 0:
            tris = sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)
            total_tris += tris
            mesh_objs.append((obj, tris))
    if total_tris <= max_triangles:
        return 0
    ratio = max(0.08, min(0.85, float(max_triangles) / float(total_tris)))
    decimated = 0
    for obj, tris in mesh_objs:
        if tris < 1500:
            continue
        mod = obj.modifiers.new(name="LocusWebDecimate", type="DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = ratio
        mod.use_collapse_triangulate = True
        decimated += 1
    return decimated


def downscale_oversized_images(max_dim: int) -> int:
    resized = 0
    for img in bpy.data.images:
        if img.source not in ("FILE", "GENERATED"):
            continue
        w, h = img.size[0], img.size[1]
        if w <= 0 or h <= 0:
            continue
        if max(w, h) > max_dim:
            scale = max_dim / float(max(w, h))
            nw = max(4, int(round(w * scale)))
            nh = max(4, int(round(h * scale)))
            img.scale(nw, nh)
            resized += 1
    return resized


def compute_yup_bounds(*, room: bool = False) -> Dict[str, Any]:
    min_y = [math.inf, math.inf, math.inf]
    max_y = [-math.inf, -math.inf, -math.inf]
    mesh_count = 0
    tri_count = 0

    for obj in bpy.data.objects:
        if obj.type != "MESH" or not obj.data or len(obj.data.vertices) == 0:
            continue
        mesh_count += 1
        # Estimate triangle count cleanly
        for poly in obj.data.polygons:
            tri_count += max(1, len(poly.vertices) - 2)
        world = obj.matrix_world
        corners = [zup_to_yup(world @ mathutils.Vector(c)) for c in obj.bound_box]
        for axis in range(3):
            low = min(p[axis] for p in corners)
            high = max(p[axis] for p in corners)
            if low >= min_y[axis] and high <= max_y[axis]:
                continue
            # anchorXZ is normalized against the actual horizontal footprint.
            # A rotated local box can extend well beyond the mesh (1.36 m in
            # the study). Keep the authored visual-bounds Y for floor offsets.
            if room and axis != 1:
                lo, hi = math.inf, -math.inf
                for v in obj.data.vertices:
                    p = world @ v.co
                    value = p.x if axis == 0 else -p.y
                    lo, hi = min(lo, value), max(hi, value)
                low, high = round(lo, 5), round(hi, 5)
            min_y[axis] = min(min_y[axis], low)
            max_y[axis] = max(max_y[axis], high)

    if mesh_count == 0 or not math.isfinite(min_y[0]):
        min_y = [0.0, 0.0, 0.0]
        max_y = [0.0, 0.0, 0.0]

    return {
        "min": min_y,
        "max": max_y,
        "meshCount": mesh_count,
        "triangleCount": tri_count,
        "materialCount": len(bpy.data.materials),
        "animationCount": len(bpy.data.actions),
    }


def extract_anchor_poses(anchor_names: Set[str]) -> Dict[str, Any]:
    poses: Dict[str, Any] = {}
    # Basis transform M from Blender Z-up world space to USD Y-up world space:
    #   x' = x, y' = z, z' = -y  (Rx(-90°))
    # USD-imported anchors already carry Y-up local axes (Blender's usd_import adds Rx(+90°)
    # on the left when mapping USD Y-up into Blender Z-up), so left-multiplying by `basis`
    # alone recovers the exact USD Y-up world transform (e.g. identity [0,0,0,1] for upright
    # fire anchors instead of a spurious +90° X pitch from conjugating by `basis.inverted()`).
    basis = mathutils.Matrix((
        (1.0, 0.0, 0.0, 0.0),
        (0.0, 0.0, 1.0, 0.0),
        (0.0, -1.0, 0.0, 0.0),
        (0.0, 0.0, 0.0, 1.0),
    ))
    for name in sorted(anchor_names):
        obj = bpy.data.objects.get(name)
        if obj is None:
            continue
        m_yup = basis @ obj.matrix_world
        ly, ry, sy = m_yup.decompose()
        poses[name] = {
            "position": [round(float(ly.x), 5), round(float(ly.y), 5), round(float(ly.z), 5)],
            "quaternionXYZW": [round(float(ry.x), 6), round(float(ry.y), 6), round(float(ry.z), 6), round(float(ry.w), 6)],
            "scale": [round(float(sy.x), 5), round(float(sy.y), 5), round(float(sy.z), 5)],
        }
    return poses


def sanitize_glb_broken_textures(glb_path: str) -> int:
    """Strip dangling texture references that have neither `source` nor `EXT_texture_webp.source`.

    Blender 5.3's glTF exporter can emit an empty texture slot (e.g. on KHR_materials_transmission
    when an authored USD opacity input had no resolvable image), causing Three.js GLTFLoader to throw
    `Cannot read properties of undefined (reading 'uri')`.
    """
    with open(glb_path, "rb") as f:
        data = f.read()
    if len(data) < 20 or data[:4] != b"glTF":
        return 0
    magic, version, _total_len = struct.unpack("<III", data[:12])
    json_len, json_type = struct.unpack("<II", data[12:20])
    if json_type != 0x4E4F534A:
        return 0
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))
    rest = data[20 + json_len :]

    images = gltf.get("images") or []
    textures = gltf.get("textures") or []
    invalid_tex_indices: Set[int] = set()
    for idx, tex in enumerate(textures):
        src = tex.get("source")
        wsrc = (tex.get("extensions") or {}).get("EXT_texture_webp", {}).get("source")
        valid_src = isinstance(src, int) and 0 <= src < len(images)
        valid_wsrc = isinstance(wsrc, int) and 0 <= wsrc < len(images)
        if not valid_src and not valid_wsrc:
            invalid_tex_indices.add(idx)

    if not invalid_tex_indices:
        return 0

    def prune_refs(obj: Any) -> int:
        removed = 0
        if isinstance(obj, dict):
            for k in list(obj.keys()):
                v = obj[k]
                if isinstance(v, dict) and isinstance(v.get("index"), int) and v["index"] in invalid_tex_indices and (
                    k.endswith("Texture") or k == "texture"
                ):
                    del obj[k]
                    removed += 1
                else:
                    removed += prune_refs(v)
        elif isinstance(obj, list):
            for item in obj:
                removed += prune_refs(item)
        return removed

    removed_refs = prune_refs(gltf.get("materials") or [])
    if removed_refs <= 0:
        return 0

    new_json = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    pad = (4 - (len(new_json) % 4)) % 4
    new_json += b" " * pad
    new_total = 12 + 8 + len(new_json) + len(rest)
    with open(glb_path, "wb") as f:
        f.write(struct.pack("<III", magic, version, new_total))
        f.write(struct.pack("<II", len(new_json), 0x4E4F534A))
        f.write(new_json)
        f.write(rest)
    return removed_refs


def main() -> None:
    args = parse_args()
    baked_names = set(json.loads(args.baked_entities))
    anchor_names = set(json.loads(args.anchor_entities))

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.usd_import(
        filepath=os.path.abspath(args.input),
        import_materials=True,
        import_usd_preview=True,
        merge_parent_xform=False,
        import_cameras=False,
        import_lights=False,
    )

    # Update depsgraph so matrix_world is fully resolved
    bpy.context.view_layer.update()

    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    cab_profile = json.loads(args.cab_profile)
    if cab_profile:
        from cab_finish import finish_console, bake_contact
        finish_console()

    if args.atelier:
        from casebinding import finish_atelier
        finish_atelier()

    bounds_info = compute_yup_bounds(room=args.room)
    anchors = extract_anchor_poses(anchor_names)
    uv_reordered = reorder_uv_layers()
    baked_objs = collect_descendants(baked_names)
    mat_stats = optimize_materials(baked_objs, strip_baked_emissive=args.strip_baked_emissive)
    decimated_meshes = decimate_oversized_scene(args.max_triangles)
    resized_imgs = downscale_oversized_images(args.max_tex)

    # Purge unused images (e.g. stripped fallback lightmaps) so GLB stays compact
    bpy.ops.outliner.orphans_purge(do_local_ids=True, do_linked_ids=True, do_recursive=True)

    out_path = os.path.abspath(args.output)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_texcoords=True,
        export_vertex_color="ACTIVE" if (args.atelier or cab_profile) else "MATERIAL",
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=args.image_quality,
        export_extras=True,
        export_animations=True,
        export_apply=(decimated_meshes > 0),
    )
    sanitized_tex_refs = sanitize_glb_broken_textures(out_path)
    from usd_motion import add_subtree_clips
    animation_names = add_subtree_clips(args.input, out_path, json.loads(args.ambient_animations))


    if decimated_meshes > 0:
        # Recompute effective triangle count estimate after decimation modifier
        depsgraph = bpy.context.evaluated_depsgraph_get()
        eval_tris = 0
        for obj in bpy.data.objects:
            if obj.type == "MESH":
                ev = obj.evaluated_get(depsgraph)
                me = ev.to_mesh()
                eval_tris += sum(max(1, len(p.vertices) - 2) for p in me.polygons)
                ev.to_mesh_clear()
        bounds_info["triangleCount"] = eval_tris

    meta = {
        "bounds": {"min": bounds_info["min"], "max": bounds_info["max"]},
        "stats": {
            "meshCount": bounds_info["meshCount"],
            "triangleCount": bounds_info["triangleCount"],
            "materialCount": bounds_info["materialCount"],
            "animationCount": len(animation_names),
            "glbByteCount": os.path.getsize(out_path),
            "uvReordered": uv_reordered,
            "imagesDownscaled": resized_imgs,
            "decimatedMeshes": decimated_meshes,
            "sanitizedBrokenTextures": sanitized_tex_refs,
            **mat_stats,
        },
        "anchors": anchors,
        "animationNames": animation_names,
    }

    if cab_profile:
        bake_contact(os.path.join(os.path.dirname(out_path), "contact.png"), cab_profile)

    meta_path = os.path.abspath(args.meta)
    os.makedirs(os.path.dirname(meta_path), exist_ok=True)
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)


if __name__ == "__main__":
    main()
