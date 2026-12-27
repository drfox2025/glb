#!/usr/bin/env python3
"""
blender_scene_oracle.py — Deterministic BMesh Topology, Spatial BVHTree Overlap & Auto-Heal Engine.

Provides RAII-guarded BMesh auditing, closed-shell signed-volume normal checks, pairwise BVHTree
interpenetration detection, BFS ground-support propagation, and direct datablock scale/UV healing.
"""
from __future__ import annotations

import contextlib
import math
from pathlib import Path
import time
from typing import Any, Iterator

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import numpy as np

OBJ_PALETTE: tuple[tuple[int, int, int], ...] = (
    (96, 178, 229),
    (112, 204, 176),
    (224, 182, 118),
    (178, 148, 232),
    (138, 206, 132),
    (232, 152, 124),
)


@contextlib.contextmanager
def managed_mesh_bmesh(mesh: bpy.types.Mesh) -> Iterator[bmesh.types.BMesh]:
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        yield bm
    finally:
        bm.free()


@contextlib.contextmanager
def managed_world_bmesh(obj: bpy.types.Object, depsgraph: Any) -> Iterator[bmesh.types.BMesh]:
    bm = bmesh.new()
    eval_obj = obj.evaluated_get(depsgraph)
    eval_mesh = eval_obj.to_mesh()
    try:
        bm.from_mesh(eval_mesh)
    finally:
        eval_obj.to_mesh_clear()
    try:
        bm.transform(obj.matrix_world)
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        bm.normal_update()
        yield bm
    finally:
        bm.free()


def clear_scene_clean() -> None:
    if bpy.context.active_object and bpy.context.active_object.mode != "OBJECT":
        with contextlib.suppress(Exception):
            bpy.ops.object.mode_set(mode="OBJECT")
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for block_coll in (bpy.data.meshes, bpy.data.materials, bpy.data.cameras, bpy.data.lights, bpy.data.armatures):
        for block in list(block_coll):
            if block.users == 0:
                block_coll.remove(block)


def load_scene_file(input_path: str) -> None:
    p = Path(input_path).resolve()
    ext = p.suffix.lower()
    if ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=str(p))
    elif ext in (".glb", ".gltf"):
        clear_scene_clean()
        try:
            bpy.ops.import_scene.gltf(filepath=str(p), merge_vertices=True)
        except TypeError:
            bpy.ops.import_scene.gltf(filepath=str(p))
        for obj in list(bpy.context.scene.objects):
            if obj.type == "MESH" and obj.data.users == 1:
                with managed_mesh_bmesh(obj.data) as bm:
                    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-6)
                    bm.to_mesh(obj.data)
                    obj.data.update()
    elif ext == ".obj":
        clear_scene_clean()
        bpy.ops.wm.obj_import(filepath=str(p))
    elif ext == ".fbx":
        clear_scene_clean()
        bpy.ops.import_scene.fbx(filepath=str(p))
    else:
        raise ValueError(f"Unsupported 3D input extension: {ext}")


def auto_heal_scene(snap_to_ground: bool = False) -> list[str]:
    actions: list[str] = []
    if bpy.context.active_object and bpy.context.active_object.mode != "OBJECT":
        with contextlib.suppress(Exception):
            bpy.ops.object.mode_set(mode="OBJECT")

    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH" and not o.hide_get()]
    for obj in meshes:
        sx, sy, sz = float(obj.scale.x), float(obj.scale.y), float(obj.scale.z)
        has_neg_det = obj.matrix_world.determinant() < 0.0
        has_non_unit_scale = (abs(sx - 1.0) > 1e-4) or (abs(sy - 1.0) > 1e-4) or (abs(sz - 1.0) > 1e-4)
        if (has_non_unit_scale or has_neg_det) and obj.data.users == 1:
            scale_mat = Matrix.Diagonal((sx, sy, sz, 1.0))
            obj.data.transform(scale_mat)
            obj.scale = (1.0, 1.0, 1.0)
            obj.data.update()
            actions.append(f"{obj.name}:applied_scale({sx:.3f},{sy:.3f},{sz:.3f})")

        with managed_mesh_bmesh(obj.data) as bm:
            changed = False
            v_before = len(bm.verts)
            bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-5)
            if len(bm.verts) < v_before:
                actions.append(f"{obj.name}:merged_duplicate_verts({v_before - len(bm.verts)})")
                changed = True

            loose_v = [v for v in bm.verts if len(v.link_faces) == 0]
            if loose_v:
                bmesh.ops.delete(bm, geom=loose_v, context="VERTS")
                actions.append(f"{obj.name}:removed_loose_verts({len(loose_v)})")
                changed = True

            bm.faces.ensure_lookup_table()
            zero_faces = [f for f in bm.faces if f.calc_area() < 1e-8]
            if zero_faces:
                bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=list(bm.edges))
                actions.append(f"{obj.name}:dissolved_zero_area_faces({len(zero_faces)})")
                changed = True

            bm.edges.ensure_lookup_table()
            bm.faces.ensure_lookup_table()
            bm.normal_update()

            if len(bm.faces) >= 4:
                center = sum((f.calc_center_median() for f in bm.faces), Vector((0.0, 0.0, 0.0))) / len(bm.faces)
                signed_vol = 0.0
                for f in bm.faces:
                    if len(f.verts) >= 3:
                        v0 = f.verts[0].co
                        for k in range(1, len(f.verts) - 1):
                            signed_vol += v0.dot(f.verts[k].co.cross(f.verts[k + 1].co))
                inward_dots = sum(1 for f in bm.faces if (f.calc_center_median() - center).dot(f.normal) < -1e-6)
                is_closed = all(len(e.link_faces) == 2 for e in bm.edges)
                if (is_closed and signed_vol < -1e-7) or (inward_dots > len(bm.faces) * 0.65):
                    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
                    actions.append(f"{obj.name}:recalculated_outward_normals")
                    changed = True

            if changed:
                bm.to_mesh(obj.data)
                obj.data.update()

        if len(obj.data.uv_layers) == 0 and len(obj.data.polygons) > 0:
            uv_layer = obj.data.uv_layers.new(name="UVMap")
            for poly in obj.data.polygons:
                n = poly.normal
                ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
                for loop_idx in poly.loop_indices:
                    co = obj.data.vertices[obj.data.loops[loop_idx].vertex_index].co
                    if az >= ax and az >= ay:
                        u, v = co.x * 0.5 + 0.5, co.y * 0.5 + 0.5
                    elif ax >= ay:
                        u, v = co.y * 0.5 + 0.5, co.z * 0.5 + 0.5
                    else:
                        u, v = co.x * 0.5 + 0.5, co.z * 0.5 + 0.5
                    uv_layer.data[loop_idx].uv = (u % 1.0, v % 1.0)
            actions.append(f"{obj.name}:created_box_uv_map")

    if snap_to_ground and meshes:
        bpy.context.view_layer.update()
        deps = bpy.context.evaluated_depsgraph_get()
        min_z = float("inf")
        for obj in meshes:
            with managed_world_bmesh(obj, deps) as bm:
                for v in bm.verts:
                    if v.co.z < min_z:
                        min_z = v.co.z
        if math.isfinite(min_z) and abs(min_z) > 1e-4:
            for root_obj in (o for o in meshes if o.parent is None):
                root_obj.location.z -= min_z
            bpy.context.view_layer.update()
            actions.append(f"scene:snapped_to_ground_z0(delta={-min_z:+.4f}m)")

    return actions


def audit_active_scene(has_skill_oracle: bool = False) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    meshes = sorted(
        [o for o in bpy.context.scene.objects if o.type == "MESH" and not o.hide_get()],
        key=lambda x: x.name,
    )
    if not meshes:
        return (
            {
                "ok": True,
                "blenderVersion": bpy.app.version_string,
                "meshCount": 0,
                "score": 0.0,
                "passed": False,
                "defects": ["EMPTY_SCENE: No visible MESH objects in scene"],
                "fixSuggestions": ["Add or unhide at least one MESH object before exporting."],
                "sceneBounds": None,
                "objects": [],
                "spatialRelations": {"penetratingPairs": [], "floatingObjects": [], "groundedObjects": []},
            },
            [],
        )

    obj_reports: list[dict[str, Any]] = []
    render_items: list[dict[str, Any]] = []
    bvh_by_name: dict[str, BVHTree] = {}
    aabb_by_name: dict[str, tuple[Vector, Vector]] = {}
    defects: list[str] = []
    suggestions: list[str] = []
    scene_min = Vector((float("inf"), float("inf"), float("inf")))
    scene_max = Vector((float("-inf"), float("-inf"), float("-inf")))

    for idx, obj in enumerate(meshes):
        with managed_world_bmesh(obj, deps) as bm:
            n_verts, n_faces, n_edges = len(bm.verts), len(bm.faces), len(bm.edges)
            non_manifold_edges = open_boundary_edges = loose_edges = 0
            bad_face_indices: set[int] = set()

            for e in bm.edges:
                lf = len(e.link_faces)
                if lf == 0:
                    loose_edges += 1
                elif lf == 1:
                    open_boundary_edges += 1
                    bad_face_indices.add(e.link_faces[0].index)
                elif lf > 2 or not e.is_contiguous:
                    non_manifold_edges += 1
                    for f in e.link_faces:
                        bad_face_indices.add(f.index)

            loose_verts = sum(1 for v in bm.verts if len(v.link_faces) == 0)
            zero_area_faces = quads = ngons = 0
            for f in bm.faces:
                nv = len(f.verts)
                if nv == 4:
                    quads += 1
                elif nv != 3:
                    ngons += 1
                if f.calc_area() < 1e-8:
                    zero_area_faces += 1
                    bad_face_indices.add(f.index)

            inside_out = False
            if n_faces >= 4 and open_boundary_edges == 0 and non_manifold_edges == 0:
                signed_vol = 0.0
                for f in bm.faces:
                    v0 = f.verts[0].co
                    for k in range(1, len(f.verts) - 1):
                        signed_vol += v0.dot(f.verts[k].co.cross(f.verts[k + 1].co))
                if signed_vol < -1e-7:
                    inside_out = True
                    bad_face_indices.update(range(n_faces))

            if n_verts > 0:
                coords = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float32)
                vmin, vmax = coords.min(axis=0), coords.max(axis=0)
            else:
                coords = np.zeros((0, 3), dtype=np.float32)
                vmin = vmax = np.zeros(3, dtype=np.float32)

            if 0 < n_faces <= 120000:
                bvh_by_name[obj.name] = BVHTree.FromBMesh(bm, epsilon=0.0)

            tri_verts_idx: list[tuple[int, int, int]] = []
            tri_face_orig: list[int] = []
            tri_normals: list[tuple[float, float, float]] = []
            feature_edges: list[tuple[int, int, int]] = []

            for e in bm.edges:
                lf = len(e.link_faces)
                if lf == 1:
                    feature_edges.append((e.verts[0].index, e.verts[1].index, 1))
                elif lf > 2 or (lf == 2 and not e.is_contiguous):
                    feature_edges.append((e.verts[0].index, e.verts[1].index, 2))
                elif lf == 2:
                    n0, n1 = e.link_faces[0].normal, e.link_faces[1].normal
                    if n0.length > 1e-6 and n1.length > 1e-6 and n0.dot(n1) < 0.86:
                        feature_edges.append((e.verts[0].index, e.verts[1].index, 0))

            for f in bm.faces:
                if len(f.verts) < 3:
                    continue
                fn = (float(f.normal.x), float(f.normal.y), float(f.normal.z))
                v0_idx = f.verts[0].index
                for k in range(1, len(f.verts) - 1):
                    tri_verts_idx.append((v0_idx, f.verts[k].index, f.verts[k + 1].index))
                    tri_face_orig.append(f.index)
                    tri_normals.append(fn)

        bmin = Vector((float(vmin[0]), float(vmin[1]), float(vmin[2])))
        bmax = Vector((float(vmax[0]), float(vmax[1]), float(vmax[2])))
        scene_min = Vector((min(scene_min.x, bmin.x), min(scene_min.y, bmin.y), min(scene_min.z, bmin.z)))
        scene_max = Vector((max(scene_max.x, bmax.x), max(scene_max.y, bmax.y), max(scene_max.z, bmax.z)))
        aabb_by_name[obj.name] = (bmin, bmax)

        sx, sy, sz = obj.scale
        unapplied_scale = (abs(sx - 1.0) > 1e-4) or (abs(sy - 1.0) > 1e-4) or (abs(sz - 1.0) > 1e-4)
        neg_det = obj.matrix_world.determinant() < 0.0
        has_uv = len(obj.data.uv_layers) > 0
        has_mat = any(s.material is not None for s in obj.material_slots)

        if non_manifold_edges > 0:
            defects.append(f"{obj.name}: {non_manifold_edges} non-manifold/flipped-winding edges")
            suggestions.append(f"Run bmesh.ops.recalc_face_normals / weld T-junctions on '{obj.name}'.")
        if open_boundary_edges > 0:
            defects.append(f"{obj.name}: {open_boundary_edges} open boundary edges (non-watertight hole)")
            suggestions.append(f"Cap open boundary loops or bridge holes on '{obj.name}'.")
        if inside_out:
            defects.append(f"{obj.name}: closed mesh normals point inward (negative signed volume)")
            suggestions.append(f"Recalculate outward normals on '{obj.name}'.")
        if zero_area_faces > 0:
            defects.append(f"{obj.name}: {zero_area_faces} degenerate zero-area faces")
        if loose_verts > 0 or loose_edges > 0:
            defects.append(f"{obj.name}: {loose_verts} loose vertices / {loose_edges} loose edges")
        if neg_det:
            defects.append(f"{obj.name}: negative transform determinant")
        elif unapplied_scale:
            defects.append(f"{obj.name}: unapplied object scale ({sx:.3f}, {sy:.3f}, {sz:.3f})")
        if not has_uv and n_faces > 0:
            defects.append(f"{obj.name}: missing UV map")

        obj_reports.append({
            "markId": idx + 1,
            "name": obj.name,
            "vertices": n_verts,
            "edges": n_edges,
            "faces": n_faces,
            "triangles": len(tri_verts_idx),
            "quads": quads,
            "ngons": ngons,
            "quadRatio": round(quads / max(1, n_faces), 4),
            "nonManifoldEdges": non_manifold_edges,
            "openBoundaryEdges": open_boundary_edges,
            "looseVertices": loose_verts,
            "looseEdges": loose_edges,
            "zeroAreaFaces": zero_area_faces,
            "insideOutNormals": inside_out,
            "unappliedScale": unapplied_scale,
            "negativeScaleDeterminant": neg_det,
            "hasUvLayer": has_uv,
            "hasMaterial": has_mat,
            "aabbMin": [round(bmin.x, 4), round(bmin.y, 4), round(bmin.z, 4)],
            "aabbMax": [round(bmax.x, 4), round(bmax.y, 4), round(bmax.z, 4)],
            "dimensions": [round(bmax.x - bmin.x, 4), round(bmax.y - bmin.y, 4), round(bmax.z - bmin.z, 4)],
        })
        render_items.append({
            "markId": idx + 1,
            "name": obj.name,
            "coords": coords,
            "tris": np.array(tri_verts_idx, dtype=np.int32) if tri_verts_idx else np.zeros((0, 3), dtype=np.int32),
            "triFaceOrig": tri_face_orig,
            "triNormals": np.array(tri_normals, dtype=np.float32) if tri_normals else np.zeros((0, 3), dtype=np.float32),
            "featureEdges": feature_edges,
            "badFaces": bad_face_indices,
            "penetratingFaces": set(),
            "aabbMin": bmin,
            "aabbMax": bmax,
            "color": OBJ_PALETTE[idx % len(OBJ_PALETTE)],
        })

    penetrating_pairs: list[dict[str, Any]] = []
    supported_set: set[str] = set()
    grounded_objects: list[str] = []
    for name, (bmin, bmax_v) in aabb_by_name.items():
        if abs(bmin.z) <= 0.015 or (bmin.z <= 0.005 and bmax_v.z >= -0.005):
            grounded_objects.append(name)
            supported_set.add(name)

    names = [o.name for o in meshes]
    adj_contact: dict[str, set[str]] = {n: set() for n in names}
    for i, na in enumerate(names):
        amin, amax = aabb_by_name[na]
        for nb in names[i + 1 :]:
            bmin, bmax = aabb_by_name[nb]
            pad = 0.012
            if (
                amin.x - pad <= bmax.x and amax.x + pad >= bmin.x
                and amin.y - pad <= bmax.y and amax.y + pad >= bmin.y
                and amin.z - pad <= bmax.z and amax.z + pad >= bmin.z
            ):
                adj_contact[na].add(nb)
                adj_contact[nb].add(na)
            ix = min(amax.x, bmax.x) - max(amin.x, bmin.x)
            iy = min(amax.y, bmax.y) - max(amin.y, bmin.y)
            iz = min(amax.z, bmax.z) - max(amin.z, bmin.z)
            if ix > 0.003 and iy > 0.003 and iz > 0.003 and na in bvh_by_name and nb in bvh_by_name:
                overlaps = bvh_by_name[na].overlap(bvh_by_name[nb])
                if overlaps:
                    penetrating_pairs.append({
                        "a": na,
                        "b": nb,
                        "overlapPolygonPairs": len(overlaps),
                        "aabbOverlapMeters": [round(ix, 4), round(iy, 4), round(iz, 4)],
                        "approxOverlapVolumeM3": round(ix * iy * iz, 6),
                    })
                    defects.append(
                        f"BVH_PENETRATION: '{na}' and '{nb}' interpenetrate ({len(overlaps)} overlapping polygon pairs)"
                    )
                    suggestions.append(f"Separate '{na}' and '{nb}' or apply Boolean Union so meshes do not clip.")
                    fa_set, fb_set = {p[0] for p in overlaps}, {p[1] for p in overlaps}
                    for item in render_items:
                        if item["name"] == na:
                            item["penetratingFaces"].update(fa_set)
                        elif item["name"] == nb:
                            item["penetratingFaces"].update(fb_set)

    bvh_by_name.clear()
    queue = list(supported_set)
    while queue:
        cur = queue.pop(0)
        for nxt in adj_contact.get(cur, set()):
            if nxt not in supported_set:
                supported_set.add(nxt)
                queue.append(nxt)

    floating_objects: list[str] = []
    if abs(scene_min.z) > 0.015:
        defects.append(f"SCENE_UNGROUNDED: lowest scene vertex is at Z={scene_min.z:+.4f}m (expected Z=0.000m)")
        suggestions.append("Snap root object(s) to Z=0.0m (pass snapToGround=true).")
    else:
        for n in names:
            if n not in supported_set:
                floating_objects.append(n)
                defects.append(f"FLOATING_PART: '{n}' floats disconnected in mid-air (minZ={aabb_by_name[n][0].z:+.4f}m)")
                suggestions.append(f"Translate '{n}' into contact with its support mesh or snap to ground.")

    penalty = 0.0
    for o in obj_reports:
        if o["nonManifoldEdges"] > 0:
            penalty += min(25.0, 8.0 + o["nonManifoldEdges"] * 0.5)
        if o["openBoundaryEdges"] > 0:
            penalty += min(20.0, 6.0 + o["openBoundaryEdges"] * 0.25)
        if o["insideOutNormals"]:
            penalty += 22.0
        if o["negativeScaleDeterminant"]:
            penalty += 18.0
        elif o["unappliedScale"]:
            penalty += 6.0
        if o["zeroAreaFaces"] > 0:
            penalty += min(10.0, 2.0 + o["zeroAreaFaces"] * 0.5)
        if o["looseVertices"] > 0 or o["looseEdges"] > 0:
            penalty += 4.0
        if not o["hasUvLayer"]:
            penalty += 5.0
    penalty += len(penetrating_pairs) * 14.0 + len(floating_objects) * 10.0 + (8.0 if abs(scene_min.z) > 0.015 else 0.0)
    score = round(max(0.0, 100.0 - penalty), 1)
    critical_bad = any(
        o["nonManifoldEdges"] > 0 or o["openBoundaryEdges"] > 0 or o["insideOutNormals"] or o["negativeScaleDeterminant"]
        for o in obj_reports
    ) or len(penetrating_pairs) > 0

    report = {
        "ok": True,
        "blenderVersion": bpy.app.version_string,
        "hasSkillOracle": has_skill_oracle,
        "meshCount": len(obj_reports),
        "totalVertices": sum(o["vertices"] for o in obj_reports),
        "totalTriangles": sum(o["triangles"] for o in obj_reports),
        "score": score,
        "passed": (score >= 90.0) and (not critical_bad),
        "defects": defects,
        "fixSuggestions": list(dict.fromkeys(suggestions)),
        "sceneBounds": {
            "aabbMin": [round(scene_min.x, 4), round(scene_min.y, 4), round(scene_min.z, 4)],
            "aabbMax": [round(scene_max.x, 4), round(scene_max.y, 4), round(scene_max.z, 4)],
            "dimensions": [
                round(scene_max.x - scene_min.x, 4),
                round(scene_max.y - scene_min.y, 4),
                round(scene_max.z - scene_min.z, 4),
            ],
            "sceneMinZ": round(scene_min.z, 4),
            "isGroundedAtZero": abs(scene_min.z) <= 0.015,
        },
        "spatialRelations": {
            "groundedObjects": grounded_objects,
            "floatingObjects": floating_objects,
            "penetratingPairs": penetrating_pairs,
        },
        "objects": obj_reports,
    }
    return report, render_items


def export_glb_clean(glb_path: str) -> dict[str, Any]:
    t0 = time.perf_counter()
    out_p = Path(glb_path).resolve()
    out_p.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(out_p), export_format="GLB", export_apply=True, export_yup=True)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    is_valid = out_p.is_file() and out_p.stat().st_size > 0
    return {
        "ok": is_valid,
        "path": str(out_p),
        "bytes": out_p.stat().st_size if is_valid else 0,
        "exportMs": elapsed_ms,
    }
