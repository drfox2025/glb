#!/usr/bin/env python3
"""
blender_copilot_sidecar — Pure BMesh & Blueprint Scene Step Evaluator for Blender 5.x.

Evaluates geometry steps with RAII temporary `.blend` checkpoint rollback, delegates
mesh/BVH topology verification to `blender_scene_oracle`, and writes 4-view PNG sheets.
"""
from __future__ import annotations

import argparse
import contextlib
import functools
import importlib.util
import json
import math
from pathlib import Path
import shutil
import sys
import tempfile
import time
import traceback
from typing import Any, Iterator

import bmesh
import bpy
from mathutils import Matrix, Vector
import numpy as np


@contextlib.contextmanager
def managed_temp_checkpoint_dir() -> Iterator[Path]:
    tmpdir = Path(tempfile.mkdtemp(prefix="mcp_blender_step_"))
    try:
        yield tmpdir
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


@functools.lru_cache(maxsize=2)
def load_sibling_component(module_name: str, filename: str) -> Any:
    mod_path = Path(__file__).resolve().parent / filename
    spec = importlib.util.spec_from_file_location(module_name, str(mod_path))
    if spec is None or spec.loader is None:
        raise ImportError(f"Missing component: {mod_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def create_evaluation_context(tmpdir: Path) -> dict[str, Any]:
    oracle = load_sibling_component("blender_scene_oracle", "blender_scene_oracle.py")
    renderer = load_sibling_component("blender_blueprint_renderer", "blender_blueprint_renderer.py")
    has_skill = (
        Path(__file__).resolve().parent.parent / "skills" / "blender" / "scripts" / "blender_qa_oracle.py"
    ).is_file()
    env: dict[str, Any] = {
        "__name__": "__copilot_step__",
        "bpy": bpy,
        "bmesh": bmesh,
        "Vector": Vector,
        "Matrix": Matrix,
        "np": np,
        "math": math,
        "clear_scene_clean": oracle.clear_scene_clean,
    }
    return {
        "oracle": oracle,
        "renderer": renderer,
        "has_skill": has_skill,
        "checkpoint": tmpdir / "prev_step.blend",
        "step_seq": 0,
        "env": env,
    }


def evaluate_scene_request(ctx: dict[str, Any], req: dict[str, Any]) -> dict[str, Any]:
    oracle = ctx["oracle"]
    renderer = ctx["renderer"]
    req_id = req.get("id", 0)
    op = str(req.get("op", "ping"))
    t0 = time.perf_counter()

    if op == "ping":
        return {
            "id": req_id,
            "ok": True,
            "blenderVersion": bpy.app.version_string,
            "pythonVersion": sys.version.split()[0],
            "numpyVersion": np.__version__,
            "hasSkillOracle": bool(ctx["has_skill"]),
        }
    if op == "reset_scene":
        oracle.clear_scene_clean()
        ctx["step_seq"] = 0
        return {"id": req_id, "ok": True, "stepSeq": 0}
    if op not in ("exec_step", "audit"):
        return {"id": req_id, "ok": False, "error": f"unknown_op:{op}"}

    code_str = str(req.get("code", "") or "")
    input_path = str(req.get("inputPath", "") or "")
    auto_heal = bool(req.get("autoHeal", False))
    snap_ground = bool(req.get("snapToGround", False))
    rb_exc = bool(req.get("rollbackOnException", True))
    rb_def = bool(req.get("rollbackOnCriticalDefect", False))
    glb_out = str(req.get("exportGlbPath", "") or "")
    sheet_out = str(req.get("contactSheetPath", "") or "")
    ckpt: Path = ctx["checkpoint"]

    has_ckpt = False
    if op == "exec_step" and (code_str or input_path) and (rb_exc or rb_def):
        with contextlib.suppress(Exception):
            bpy.ops.wm.save_as_mainfile(filepath=str(ckpt), copy=True)
            has_ckpt = ckpt.is_file()

    logs: list[str] = []
    errs: list[str] = []
    exec_err: str | None = None
    rolled_back = False

    if input_path:
        try:
            oracle.load_scene_file(input_path)
        except Exception as exc:
            exec_err = f"{type(exc).__name__}: {exc}"

    if op == "exec_step" and code_str and exec_err is None:
        ctx["env"]["print"] = lambda *v, sep=" ", end="\n", **_k: logs.append(sep.join(str(x) for x in v) + end)
        te0 = time.perf_counter()
        try:
            compiled = compile(code_str, f"<step_{int(ctx['step_seq']) + 1}>", "exec")
            exec(compiled, ctx["env"])  # noqa: S102
            ctx["step_seq"] = int(ctx["step_seq"]) + 1
        except BaseException as exc:
            exec_err = f"{type(exc).__name__}: {exc}"
            errs.append(traceback.format_exc())
            if rb_exc and has_ckpt:
                with contextlib.suppress(Exception):
                    bpy.ops.wm.open_mainfile(filepath=str(ckpt))
                    rolled_back = True
        finally:
            ctx["env"].pop("print", None)
        exec_ms = round((time.perf_counter() - te0) * 1000.0, 2)
    else:
        exec_ms = 0.0

    ta0 = time.perf_counter()
    healed = oracle.auto_heal_scene(snap_to_ground=snap_ground) if (exec_err is None and (auto_heal or snap_ground)) else []
    report, items = oracle.audit_active_scene(has_skill_oracle=bool(ctx["has_skill"]))
    audit_ms = round((time.perf_counter() - ta0) * 1000.0, 2)

    try:
        if exec_err is None and rb_def and not report.get("passed") and has_ckpt:
            with contextlib.suppress(Exception):
                bpy.ops.wm.open_mainfile(filepath=str(ckpt))
                rolled_back = True
                report["rolledBackOnCriticalDefect"] = True
        glb_info = (
            oracle.export_glb_clean(glb_out)
            if (glb_out and exec_err is None and not rolled_back and report.get("meshCount", 0) > 0)
            else None
        )
        sheet_info = (
            renderer.render_4view_blueprint_sheet(sheet_out, report, items)
            if (sheet_out and report.get("meshCount", 0) > 0)
            else None
        )
    finally:
        items.clear()

    return {
        "id": req_id,
        "ok": exec_err is None,
        "stepSeq": int(ctx["step_seq"]),
        "error": exec_err,
        "rolledBack": rolled_back,
        "stdout": "".join(logs)[-8000:],
        "stderr": "".join(errs)[-8000:],
        "autoHealedActions": healed,
        "audit": report,
        "exportedGlb": glb_info,
        "contactSheet": sheet_info,
        "timingsMs": {
            "execMs": exec_ms,
            "auditMs": audit_ms,
            "exportGlbMs": glb_info["exportMs"] if glb_info else 0.0,
            "renderSheetMs": sheet_info["renderMs"] if sheet_info else 0.0,
            "totalMs": round((time.perf_counter() - t0) * 1000.0, 2),
        },
    }


def evaluate_jsonl_stream(ctx: dict[str, Any]) -> int:
    with contextlib.suppress(Exception):
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as exc:
            err = json.dumps({"id": 0, "ok": False, "error": f"invalid_json:{exc}"})
            sys.stdout.write(f"<<<COPILOT_JSON:{err}>>>\n")
            sys.stdout.flush()
            continue
        resp = evaluate_scene_request(ctx, req)
        sys.stdout.write("<<<COPILOT_JSON:" + json.dumps(resp, separators=(",", ":")) + ">>>\n")
        sys.stdout.flush()
    return 0


def main() -> int:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(description="Blender BMesh & Blueprint Scene Evaluator")
    ap.add_argument("--daemon", dest="stdio_jsonl", action="store_true")
    ap.add_argument("--input", default="")
    ap.add_argument("--auto-heal", action="store_true")
    ap.add_argument("--snap-ground", action="store_true")
    ap.add_argument("--export-glb", default="")
    ap.add_argument("--contact-sheet", default="")
    ap.add_argument("--json-marker", action="store_true")
    args = ap.parse_args(argv)

    with managed_temp_checkpoint_dir() as tmpdir:
        ctx = create_evaluation_context(tmpdir)
        if args.stdio_jsonl:
            return evaluate_jsonl_stream(ctx)
        res = evaluate_scene_request(
            ctx,
            {
                "id": 1,
                "op": "audit",
                "inputPath": args.input,
                "autoHeal": args.auto_heal,
                "snapToGround": args.snap_ground,
                "exportGlbPath": args.export_glb,
                "contactSheetPath": args.contact_sheet,
            },
        )
        out_p = json.dumps(res, separators=(",", ":")) if args.json_marker else json.dumps(res, indent=2)
        print(("@@JSON@@" + out_p) if args.json_marker else out_p, flush=True)
        is_valid = bool(res.get("audit", {}).get("passed"))
        return 0 if is_valid else 2


if __name__ == "__main__":
    raise SystemExit(main())
