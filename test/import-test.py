"""
Verification script for import_setview.py and import_people.py JSON compatibility,
and for the package import paths (uploaded models, stepped steps, the
Photo-mode original): package entries and plans, the exception boundary,
glTF, node transforms, the OBJ and steps writers, the PLY reader, the
placement recipes, a simulation of Unreal's import maps against SetView's
transform chain, and the Unreal report checker (test/check-import-report.py)
on ideal and corrupted reports. Stdlib only; node builds the sample packages.
"""

import io
import os
import re
import sys
import copy
import json
import math
import time
import types
import zlib
import base64
import random
import shutil
import struct
import tempfile
import zipfile
import itertools
import contextlib
import subprocess
import functools
import importlib.util
from array import array

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "Content", "Python"))

import import_setview  # noqa: E402

m = import_setview


# --- Independent Unreal oracle ------------------------------------------------

def ue_rotation_matrix(pitch_deg, yaw_deg, roll_deg):
    """
    Unreal's own FRotationMatrix, written out independently of import_setview so
    the coordinate tests below have an oracle they do not share code with.
    Returns (forward, right, up), the three matrix rows.
    """
    sp, cp = math.sin(math.radians(pitch_deg)), math.cos(math.radians(pitch_deg))
    sy, cy = math.sin(math.radians(yaw_deg)), math.cos(math.radians(yaw_deg))
    sr, cr = math.sin(math.radians(roll_deg)), math.cos(math.radians(roll_deg))
    forward = (cp * cy, cp * sy, sp)
    right = (sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, -sr * cp)
    up = (-(cr * sp * cy + sr * sy), cy * sr - cr * sp * sy, cr * cp)
    return forward, right, up


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def run_coordinate_tests():
    """
    Locks the SetView -> Unreal handedness contract.

    SetView is right-handed (Y-up, camera looks down -Z); Unreal is left-handed
    (Z-up, +X forward, +Y right). The conversion therefore needs a determinant -1
    basis map. A determinant +1 permutation such as (x, y, z) -> (z, x, y) is a
    pure rotation: it mirrors the scene, so every screen direction reverses while
    the export still looks internally consistent.
    """
    print("\n--- Testing SetView -> Unreal coordinate handedness ---")

    m = import_setview

    # 1. Determinant of the position basis map must be -1.
    ex = m.sv_to_ue_location({"x": 1.0, "y": 0.0, "z": 0.0})
    ey = m.sv_to_ue_location({"x": 0.0, "y": 1.0, "z": 0.0})
    ez = m.sv_to_ue_location({"x": 0.0, "y": 0.0, "z": 1.0})
    s = m.SCALE_M_TO_CM
    col = lambda v: (v[0] / s, v[1] / s, v[2] / s)
    a, b, c = col(ex), col(ey), col(ez)
    det = (
        a[0] * (b[1] * c[2] - b[2] * c[1])
        - b[0] * (a[1] * c[2] - a[2] * c[1])
        + c[0] * (a[1] * b[2] - a[2] * b[1])
    )
    assert abs(det - (-1.0)) < 1e-9, f"basis map determinant must be -1 (right-handed -> left-handed), got {det}"
    print(f"  [ok] position basis map determinant = {det:.1f}")

    # 2. Up stays up: SetView +Y -> Unreal +Z.
    assert col(ey) == (0.0, 0.0, 1.0), f"SetView +Y must map to Unreal +Z, got {col(ey)}"
    assert col(ex) == (0.0, 1.0, 0.0), f"SetView +X must map to Unreal +Y, got {col(ex)}"
    assert col(ez) == (-1.0, 0.0, 0.0), f"SetView +Z must map to Unreal -X, got {col(ez)}"
    print("  [ok] up stays up (+Y_sv -> +Z_ue), +X_sv -> +Y_ue, +Z_sv -> -X_ue")

    # 3. Screen direction: identity camera at the origin, actor 5m in front and
    #    1m to the camera's RIGHT must still be in front and to the RIGHT.
    cam_ue = m.sv_to_ue_location({"x": 0.0, "y": 0.0, "z": 0.0})
    actor_ue = m.sv_to_ue_location({"x": 1.0, "y": 0.0, "z": -5.0})
    pitch, yaw, roll = m.sv_quat_to_ue_rotator({"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0})
    fwd, right, up = ue_rotation_matrix(pitch, yaw, roll)
    rel = sub(actor_ue, cam_ue)
    assert abs(dot(rel, fwd) - 500.0) < 1e-6, f"actor must stay 5m in front, got {dot(rel, fwd)}cm"
    assert dot(rel, right) > 0.0, "MIRRORED: actor 1m to camera right came out on the left"
    assert abs(dot(rel, right) - 100.0) < 1e-6, f"actor must stay 1m to the right, got {dot(rel, right)}cm"
    assert abs(dot(rel, up)) < 1e-6
    print("  [ok] screen direction preserved (5m front / 1m camera-right survives the handoff)")

    # 4. Heading round-trip: the yaw-derived facing direction must equal the
    #    SetView facing vector pushed through the position map.
    for deg in (0.0, 90.0, 180.0, 270.0, 37.5, -60.0):
        rot_y = math.radians(deg)
        facing_sv = {"x": math.sin(rot_y), "y": 0.0, "z": math.cos(rot_y)}
        facing_ue = col(m.sv_to_ue_location(facing_sv))
        yaw_deg = m.sv_heading_to_ue_yaw(rot_y)
        from_yaw = (math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg)), 0.0)
        for got, want, axis in zip(from_yaw, facing_ue, "xyz"):
            assert abs(got - want) < 1e-9, f"heading {deg}deg: yaw facing {axis} mismatch ({got} vs {want})"
    assert abs(m.sv_heading_to_ue_yaw(0.0) - 180.0) < 1e-9
    assert abs(m.sv_heading_to_ue_yaw(math.radians(90.0)) - 90.0) < 1e-9
    assert abs(m.sv_heading_to_ue_yaw(math.radians(180.0)) - 0.0) < 1e-9
    assert abs(m.sv_heading_to_ue_yaw(math.radians(270.0)) - (-90.0)) < 1e-9
    print("  [ok] heading yaw agrees with the position map for 0/90/180/270 and off-axis headings")

    # 5. Roll sign: a Three.js camera rolled +alpha about its own local +Z (which
    #    points BACKWARD) must come out as Unreal roll -alpha; the handedness flip
    #    reverses roll. Unreal roll is positive when up leans toward +Y.
    for alpha_deg in (30.0, -30.0, 12.5):
        a_rad = math.radians(alpha_deg)
        q = {"x": 0.0, "y": 0.0, "z": math.sin(a_rad / 2), "w": math.cos(a_rad / 2)}
        pitch, yaw, roll = m.sv_quat_to_ue_rotator(q)
        assert abs(pitch) < 1e-9, f"pure roll leaked into pitch: {pitch}"
        assert abs(yaw) < 1e-9, f"pure roll leaked into yaw: {yaw}"
        assert abs(roll - (-alpha_deg)) < 1e-9, f"roll sign wrong: expected {-alpha_deg}, got {roll}"
        _, _, up_v = ue_rotation_matrix(pitch, yaw, roll)
        assert math.copysign(1.0, up_v[1]) == math.copysign(1.0, -alpha_deg), "up vector leans the wrong way"
    print("  [ok] roll sign is negated by the handedness flip (three.js +30 -> Unreal -30)")

    # 6. Full rotator parity: the extracted rotator must rebuild exactly the
    #    Unreal basis you get by pushing the SetView camera basis through the map.
    for q in (
        {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0},
        {"x": 0.0, "y": 0.7071067811865476, "z": 0.0, "w": 0.7071067811865476},
        {"x": 0.1830127, "y": 0.6830127, "z": 0.1830127, "w": 0.6830127},
        {"x": -0.2705981, "y": 0.6532815, "z": 0.2705981, "w": 0.6532815},
    ):
        qn = math.sqrt(sum(v * v for v in q.values()))
        qx, qy, qz, qw = q["x"] / qn, q["y"] / qn, q["z"] / qn, q["w"] / qn
        f_sv = (-2.0 * (qx * qz + qw * qy), -2.0 * (qy * qz - qw * qx), -(1.0 - 2.0 * (qx * qx + qy * qy)))
        u_sv = (2.0 * (qx * qy - qw * qz), 1.0 - 2.0 * (qx * qx + qz * qz), 2.0 * (qy * qz + qw * qx))
        r_sv = (1.0 - 2.0 * (qy * qy + qz * qz), 2.0 * (qx * qy + qw * qz), 2.0 * (qx * qz - qw * qy))
        want = (
            m.sv_direction_to_ue(f_sv),
            m.sv_direction_to_ue(r_sv),
            m.sv_direction_to_ue(u_sv),
        )
        got = ue_rotation_matrix(*m.sv_quat_to_ue_rotator(q))
        for g_vec, w_vec in zip(got, want):
            for g, w in zip(g_vec, w_vec):
                assert abs(g - w) < 1e-9, f"rotator basis mismatch: {got} vs {want}"
    print("  [ok] quaternion -> rotator -> Unreal basis is exact for yaw/pitch/roll combinations")

    # 7. The OBJ scan writer shares the helper, but writes Y negated: Unreal's
    #    OBJ import (Interchange) flips Y on the way in. A headless UE 5.8 import
    #    (2026-12-10, test/check-import-report.py) showed the scan landing
    #    mirrored across Y before this; the faces' facing was already right.
    import tempfile

    mesh = {
        "label": "winding",
        "positions": [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0],
        "indices": [0, 1, 2],
    }
    with tempfile.TemporaryDirectory() as tmp:
        obj_path = os.path.join(tmp, "scan.obj")
        assert m.export_scan_to_obj([mesh], obj_path)
        with open(obj_path, "r", encoding="utf-8") as fh:
            lines = [ln.strip() for ln in fh if ln.strip()]
    verts = [tuple(float(t) for t in ln.split()[1:]) for ln in lines if ln.startswith("v ")]
    faces = [ln for ln in lines if ln.startswith("f ")]
    for got, sv in zip(verts, ({"x": 0, "y": 0, "z": 0}, {"x": 1, "y": 0, "z": 0}, {"x": 0, "y": 0, "z": 1})):
        ue = m.sv_to_ue_location(sv)
        want = (ue[0], -ue[1], ue[2])  # what Interchange turns back into sv_to_ue_location
        assert all(abs(g - w) < 1e-6 for g, w in zip(got, want)), (
            f"OBJ vertex map diverged from sv_to_ue_location with Y negated: {got} vs {want}"
        )
    # Each corner may carry a /uv reference (Unreal's Interchange OBJ translator
    # fires a per-corner ensure on faces with no texture coordinate at all).
    # SetView's winding is kept: SetView to Unreal (det -1) and the import's Y
    # flip (det -1) cancel for facing; Unreal's built normals confirm it
    # (import_report.json scan.facing.normalSum).
    face_verts = [corner.split("/")[0] for corner in faces[0].split()[1:]]
    assert face_verts == ["1", "2", "3"], (
        f"OBJ winding must be SetView's own, got '{faces[0]}'"
    )
    uv_lines = [ln for ln in lines if ln.startswith("vt ")]
    assert uv_lines, "OBJ must declare at least one vt: faces without UVs trip Interchange"
    print("  [ok] scan OBJ writer: shared map with Y negated for the import, SetView's winding, UVs declared")

    # --- Actor stance orientation ------------------------------------------
    # The oracle is the body itself: the stance's whole-body Euler (pose.ts
    # bodyRot) under the heading gives the body's forward (+Z) and up (+Y) in
    # SetView; pushed through the position map they are what Unreal must show.
    # The rotator the importer writes must rebuild exactly those two vectors.
    # (The first version of this test asserted lean-left roll -11.46, the sign
    # the old extraction produced: it read roll against local +X, which is the
    # body's LEFT side for a body facing +Z, so every rolled stance imported
    # mirrored, and lying flat at any heading but 0 came out wrong.)
    def body_vectors(heading, stance):
        bx, by, bz = m.STANCES[stance]["bodyRot"]
        q = m._quat_mul(m._quat_from_euler_xyz(0.0, heading, 0.0), m._quat_from_euler_xyz(bx, by, bz))
        return (
            m.sv_direction_to_ue(m._quat_rotate(q, (0.0, 0.0, 1.0))),
            m.sv_direction_to_ue(m._quat_rotate(q, (0.0, 1.0, 0.0))),
        )

    worst = 0.0
    for stance in m.STANCES:
        for heading_deg in (0.0, 37.5, 90.0, 180.0, -135.0, 270.0):
            heading = math.radians(heading_deg)
            want_f, want_u = body_vectors(heading, stance)
            got_f, _, got_u = ue_rotation_matrix(*m.sv_actor_rotator(heading, stance))
            err = max(abs(g - w) for g, w in zip(got_f + got_u, want_f + want_u))
            worst = max(worst, err)
            assert err < 1e-9, f"{stance} at heading {heading_deg}: imported body is off by {err}"
    print(f"  [ok] all {len(m.STANCES)} stances rebuild the SetView body exactly at 6 headings (worst {worst:.1e})")

    supine = m.sv_actor_rotator(0.0, "lying-up")
    prone = m.sv_actor_rotator(0.0, "lying-down")
    assert abs(supine[0] - 90.0) < 1e-6, f"lying-up must pitch +90 (face up), got {supine[0]}"
    assert abs(prone[0] + 90.0) < 1e-6, f"lying-down must pitch -90 (face down), got {prone[0]}"
    left = m.sv_actor_rotator(0.0, "lean-left")
    right = m.sv_actor_rotator(0.0, "lean-right")
    assert abs(left[2] - 11.46) < 0.01 and abs(right[2] + 11.46) < 0.01, f"lean rolls must be +/-11.46, got {left[2]} / {right[2]}"
    print("  [ok] lying-up faces up, lying-down faces down, lean-left rolls +11.46")

    # The stance table must match src/pose.ts (ids, bodyRot, bodyLift).
    pose_ts = open(os.path.join(REPO_ROOT, "src", "pose.ts"), encoding="utf-8").read()
    body = pose_ts[pose_ts.index("export const STANCES"):]
    half_pi = math.pi / 2

    def num(tok):
        tok = tok.strip()
        sign = -1.0 if tok.startswith("-") else 1.0
        tok = tok.lstrip("-").strip()
        return sign * (half_pi if tok == "HALF_PI" else float(tok))

    ts_stances = {}
    for block in re.finditer(r"id: '([^']+)'.*?bodyRot: \{ x: ([^,]+), y: ([^,]+), z: ([^}]+) \},\s*bodyLift: ([^,\n]+),", body, re.S):
        ts_stances[block.group(1)] = ((num(block.group(2)), num(block.group(3)), num(block.group(4))), num(block.group(5)))
    assert len(ts_stances) == 18, f"expected 18 stances in pose.ts, parsed {len(ts_stances)}"
    assert set(ts_stances) == set(m.STANCES), f"stance ids differ: {sorted(set(ts_stances) ^ set(m.STANCES))}"
    for sid, (rot, lift) in ts_stances.items():
        py = m.STANCES[sid]
        assert all(abs(a - b) < 1e-9 for a, b in zip(rot, py["bodyRot"])), f"{sid} bodyRot differs from pose.ts"
        assert abs(lift - py["bodyLift"]) < 1e-9, f"{sid} bodyLift differs from pose.ts"
    print("  [ok] the importer's 18 stances match src/pose.ts")

    # --- Lights --------------------------------------------------------------
    # A light aims down its local -Z with Euler (rotationX, rotationY, 0, 'YXZ').
    for ry_deg, rx_deg in ((0.0, 0.0), (34.0, -28.0), (180.0, -17.0), (-90.0, 45.0)):
        ry, rx = math.radians(ry_deg), math.radians(rx_deg)
        aim_sv = (-math.sin(ry) * math.cos(rx), math.sin(rx), -math.cos(ry) * math.cos(rx))
        want = m.sv_direction_to_ue(aim_sv)
        got, _, _ = ue_rotation_matrix(*m.sv_light_rotator(ry, rx))
        assert all(abs(g - w) < 1e-9 for g, w in zip(got, want)), f"light aim {ry_deg}/{rx_deg}: {got} vs {want}"
    spec = m.light_spec({"type": "area", "position": [1, 2, 3], "rotationY": 0, "rotationX": 0, "intensity": 2, "colorKelvin": 3200, "coneAngleDeg": 60})
    assert spec["class"] == "RectLight" and spec["location"] == m.sv_to_ue_location({"x": 1, "y": 2, "z": 3})
    assert abs(spec["rotator"][1]) < 1e-9, "a light at heading 0 aims at Unreal +X (yaw 0)"
    assert spec["candela"] == 2 * m.LIGHT_CANDELA_PER_UNIT and spec["kelvin"] == 3200
    legacy = m.light_spec({"type": "rect", "position": {"x": 1, "y": 2, "z": 3}})
    assert legacy["class"] == "RectLight" and legacy["location"] == spec["location"], "old {x,y,z} files still import"
    print("  [ok] lights: [x,y,z] position, aim, area -> RectLight, candelas and Kelvin")

    # --- Cameras: anamorphic filmback and focus ---------------------------------
    fb = m.camera_filmback({"formatId": "anamorphic35", "aspect": "2.39:1"})
    assert abs(fb["sensorWidthMm"] - 18.66 * 2.39) < 1e-9 and abs(fb["sensorHeightMm"] - 18.66) < 1e-9
    assert m.camera_filmback({"formatId": "super35", "aspect": "16:9"})["sensorWidthMm"] == 24.89
    assert m.camera_filmback({})["sensorWidthMm"] == 24.89
    # A 2x lens: the whole sensor height, desqueezed. A spherical or broken one changes nothing.
    fb = m.camera_filmback({"formatId": "super35", "aspect": "2.39:1", "lensProfile": {"anamorphicSqueeze": 2}})
    assert abs(fb["sensorWidthMm"] - 18.66 * 2.39) < 1e-9 and abs(fb["sensorHeightMm"] - 18.66) < 1e-9 and fb["squeeze"] == 2.0
    for lens in (None, {}, {"anamorphicSqueeze": 1.0}, {"anamorphicSqueeze": "2"}, {"anamorphicSqueeze": float("nan")}):
        assert m.camera_filmback({"formatId": "super35", "aspect": "2.39:1", "lensProfile": lens})["sensorWidthMm"] == 24.89
    import setview_acoustics_bridge as acoustics
    vfov, aspect = acoustics.camera_vfov_and_aspect({"lensFocalLength": 50, "aspect": "2.39:1", "lensProfile": {"anamorphicSqueeze": 2}})
    assert abs(vfov - math.degrees(2 * math.atan(18.66 / 100))) < 1e-9 and abs(aspect - 2.39) < 1e-9, "the boom check frames as the importer does"
    # Focus: the set distance, else the eyes of whoever the shot is about (test/bridges-test.py holds the rule to the app's).
    actors = [{"id": "a", "person": "m-tee", "position": {"x": 0, "y": 0, "z": -3}, "heightM": 1.7, "scale": 1.1}]
    assert m.camera_focus_cm({"focusDistanceM": 2.5}, actors) == 250.0
    d = m.camera_focus_cm({"position": {"x": 0, "y": 1.7 * 1.1 * 0.932, "z": 0}, "focusTargetActorId": "a"}, actors)
    assert abs(d - math.hypot(3 - 0.035 * 1.87, 0.01 * 1.87) * 100) < 0.01, f"focus on the target's eyes, got {d}"
    assert m.camera_focus_cm({}, []) == 300.0
    print("  [ok] cameras: desqueezed anamorphic filmback (format and lens), focus on the subject's eyes")

    # --- Walls, props, furniture ---------------------------------------------------
    wall = {
        "start": {"x": -3, "y": 0, "z": 6}, "end": {"x": 3, "y": 0, "z": 6}, "heightM": 2.8, "thicknessM": 0.15,
        "windows": [{"offsetAlongWallM": 1, "heightFromFloorM": 0.9, "widthM": 1.2, "heightM": 1.2}],
        "doors": [{"offsetAlongWallM": 4, "widthM": 0.9, "heightM": 2.1}],
    }
    pieces = m.wall_pieces(wall)
    want_pieces = [(0, 1, 0, 2.8), (1, 2.2, 2.1, 2.8), (1, 2.2, 0, 0.9), (2.2, 4, 0, 2.8), (4, 4.9, 2.1, 2.8), (4.9, 6, 0, 2.8)]
    got_pieces = [(p["x0"], p["x1"], p["y0"], p["y1"]) for p in pieces]
    assert len(got_pieces) == len(want_pieces) and all(
        all(abs(a - b) < 1e-9 for a, b in zip(g, w)) for g, w in zip(got_pieces, want_pieces)
    ), f"wall pieces {got_pieces}"
    boxes = m.wall_box_transforms(wall)
    loc, rot, scale = boxes[0]
    assert all(abs(a - b) < 1e-9 for a, b in zip(loc, m.sv_to_ue_location({"x": -2.5, "y": 1.4, "z": 6})))
    assert abs(scale[0] - 1) < 1e-9 and abs(scale[1] - 0.15) < 1e-9 and abs(scale[2] - 2.8) < 1e-9
    # The wall runs along SetView +X = Unreal +Y: yaw 90.
    assert abs(rot[1] - 90.0) < 1e-9, f"wall yaw {rot[1]}"
    loc, rot, scale, sized = m.prop_proxy_transform(
        {"assetId": "apple_box_full", "position": {"x": 1, "y": 0, "z": 1}, "rotationY": 0, "scale": {"x": 1, "y": 2, "z": 1}},
        {"apple_box_full": {"width": 0.3, "height": 0.2, "depth": 0.5}},
    )
    assert sized and all(abs(a - b) < 1e-9 for a, b in zip(scale, (0.5, 0.3, 0.4)))
    assert all(abs(a - b) < 1e-9 for a, b in zip(loc, m.sv_to_ue_location({"x": 1, "y": 0.2, "z": 1})))
    assert not m.prop_proxy_transform({"assetId": "custom"}, {})[3], "an unknown prop is reported as unsized"
    table = {"label": "table", "positions": [0, 0.75, 0, 1, 0.75, 0, 1, 0.75, 1, 0, 0.75, 1], "indices": [0, 2, 1]}
    moved = m.apply_furniture([table], [{"meshIndex": 0, "dx": 0.5, "dz": -0.25, "rotY": math.pi / 2}])[0]["positions"]
    assert abs(moved[0] - 0.5) < 1e-9 and abs(moved[1] - 0.75) < 1e-9 and abs(moved[2] - 0.75) < 1e-9, moved[:3]
    assert m.apply_furniture([table], [{"meshIndex": 5}])[0] is table, "a placement past the mesh list is ignored"
    print("  [ok] walls cut around windows and doors, sized prop proxies, moved furniture")

    with tempfile.TemporaryDirectory() as tmp:
        obj_path = os.path.join(tmp, "scan.obj")
        pieces = [
            {"label": "plane:floor", "positions": [0, 0, 0, 1, 0, 0, 0, 0, 1], "indices": [0, 1, 2]},
            {"label": "table\nhack", "positions": [0, 1, 0, 1, 1, 0, 0, 1, 1], "indices": [0, 1, 2]},
        ]
        assert m.export_scan_to_obj(pieces, obj_path)
        with open(obj_path, encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    # Interchange makes one static mesh per `o`/`g` and then ignores the
    # task's destination name, so the whole scan is one object.
    assert [ln for ln in lines if ln.startswith(("o ", "g "))] == ["o SetViewScan"], lines
    assert "# piece 1: table hack" in lines, "labels survive as one-line comments"
    faces = [ln for ln in lines if ln.startswith("f ")]
    # Offsets continue across pieces; SetView's winding is kept (the two mirrors,
    # SetView to Unreal and the OBJ import's Y flip, cancel for facing).
    assert faces == ["f 1/1 2/1 3/1", "f 4/1 5/1 6/1"], faces
    # Y is written negated: Unreal's OBJ import flips it back (verified headless 2026-12-10).
    verts = [tuple(float(x) for x in ln.split()[1:]) for ln in lines if ln.startswith("v ")]
    want = m.sv_to_ue_location({"x": 1, "y": 0, "z": 0})
    assert verts[1] == (round(want[0], 4), -round(want[1], 4), round(want[2], 4)), verts[1]
    print("  [ok] scan OBJ is one object (one Unreal mesh), labels kept as comments, Y written for the import's flip")

    print("Coordinate handedness tests passed.")


# --- P4 shared helpers ------------------------------------------------------------

SAMPLE_GLB_KEY = "custom-model-1"
SAMPLE_OBJ_KEY = "custom-model-2"
SAMPLE_PHOTO_BLOB = "blob-photo-1"
SAMPLE_PROP_RECENTRE = (0.3, 0.2, -0.15)
SAMPLE_OBJ_RECENTRE = (0.6, 0.1, 0.25)
# The data-URI glTF below through SetView's real createPropMesh (plan I7).
DATA_URI_RECENTRE = (0.4499999947845936, 0.05000000074505806, 0.05000000447034836)
IDENTITY = [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0]
CUBE_MESH = "/Engine/BasicShapes/Cube.Cube"
UNLIT_PARENTS = ["/InterchangeAssets/gltf/MaterialInstances/MI_Unlit_Opaque.MI_Unlit_Opaque", "/InterchangeAssets/gltf/M_Unlit.M_Unlit"]

# The pinned package props (test/helpers/sampleAssets.ts samplePackageProps, plan 4.3).
SAMPLE_PROPS = {
    "prop-5": {"id": "prop-5", "name": "Sample upload", "assetId": SAMPLE_GLB_KEY, "customModelKey": SAMPLE_GLB_KEY,
               "sourceType": "indexeddb", "category": "custom", "position": {"x": 1.6, "y": 0, "z": -1.2},
               "rotationX": 0, "rotationY": math.pi / 2, "rotationZ": 0, "scale": {"x": 1.5, "y": 1, "z": 0.8}},
    "prop-6": {"id": "prop-6", "name": "Sample upload (tilted)", "assetId": SAMPLE_GLB_KEY, "customModelKey": SAMPLE_GLB_KEY,
               "sourceType": "indexeddb", "category": "custom", "position": {"x": -1.2, "y": 0.3, "z": -1.5},
               "rotationX": 0.3, "rotationY": -2.0, "rotationZ": -0.2, "scale": {"x": 0.5, "y": 0.5, "z": 0.5}},
    "prop-7": {"id": "prop-7", "name": "Sample wedge", "assetId": SAMPLE_OBJ_KEY, "customModelKey": SAMPLE_OBJ_KEY,
               "sourceType": "indexeddb", "category": "custom", "position": {"x": 0.6, "y": 0, "z": -1.8},
               "rotationX": 0, "rotationY": -math.pi / 2, "rotationZ": 0, "scale": {"x": 1, "y": 1.5, "z": 1}},
}
STEPS_PROP = {"id": "prop-4", "name": "Steps", "assetId": "steps_16", "position": {"x": -2, "y": 0, "z": 2.9},
              "rotationX": 0, "rotationY": math.pi, "rotationZ": 0, "scale": {"x": 1, "y": 1, "z": 1}}

# test/helpers/sampleAssets.ts buildSampleObjText (the packaged custom-model-2).
SAMPLE_WEDGE_OBJ = """# SetView sample wedge
o Wedge
v 0.2 0.1 0
v 1 0.1 0
v 1 0.5 0
v 0.2 0.1 0.5
v 1 0.1 0.5
v 1 0.5 0.5
vt 0 0
# bottom (y 0.1), end (x 1), slope (relative indices), sides at z 0 and z 0.5
f 1 2 5 4
f 2/1 3/1 6/1 5/1
f -6 -3 -1 -4
f 1 3 2
f 4 5 6
"""


def f32(x):
    return struct.unpack("<f", struct.pack("<f", x))[0]


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def unit(v):
    n = math.sqrt(dot(v, v))
    return (v[0] / n, v[1] / n, v[2] / n) if n > 0 else (0.0, 0.0, 0.0)


def close(a, b, tol):
    return len(a) == len(b) and all(abs(x - y) <= tol for x, y in zip(a, b))


def le_bytes(typecode, values):
    arr = array(typecode, values)
    if sys.byteorder != "little":
        arr.byteswap()
    return arr.tobytes()


def make_raw_glb(json_bytes, bin_chunk=None):
    """A GLB around an arbitrary JSON chunk (space padded) and an optional BIN chunk (zero padded)."""
    js = bytes(json_bytes) + b" " * ((-len(json_bytes)) % 4)
    body = struct.pack("<II", len(js), 0x4E4F534A) + js
    if bin_chunk is not None:
        b = bytes(bin_chunk) + b"\0" * ((-len(bin_chunk)) % 4)
        body += struct.pack("<II", len(b), 0x004E4942) + b
    return struct.pack("<III", 0x46546C67, 2, 12 + len(body)) + body


def make_glb(doc, bin_chunk=None):
    return make_raw_glb(json.dumps(doc, separators=(",", ":")).encode("utf-8"), bin_chunk)


def build_gltf(meshes, nodes, scene_nodes=(0,), minmax=True):
    """(doc, BIN) of float32 triangle meshes: meshes = [[(positions, indices or None), ...], ...]."""
    binb = bytearray()
    views, accessors, out_meshes = [], [], []

    def view(data, target):
        binb.extend(b"\0" * ((-len(binb)) % 4))
        views.append({"buffer": 0, "byteOffset": len(binb), "byteLength": len(data), "target": target})
        binb.extend(data)
        return len(views) - 1

    for prims in meshes:
        out = []
        for pos, idx in prims:
            p32 = [f32(v) for v in pos]
            acc = {"bufferView": view(le_bytes("f", p32), 34962), "componentType": 5126, "count": len(pos) // 3, "type": "VEC3"}
            if minmax:
                acc["min"] = [min(p32[k::3]) for k in range(3)]
                acc["max"] = [max(p32[k::3]) for k in range(3)]
            accessors.append(acc)
            prim = {"attributes": {"POSITION": len(accessors) - 1}}
            if idx is not None:
                accessors.append({"bufferView": view(le_bytes("I", idx), 34963), "componentType": 5125, "count": len(idx), "type": "SCALAR"})
                prim["indices"] = len(accessors) - 1
            out.append(prim)
        out_meshes.append({"primitives": out})
    doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": list(scene_nodes)}], "nodes": nodes,
           "meshes": out_meshes, "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(binb)}]}
    return doc, bytes(binb)


TRI = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
# A closed box (12 triangles, CCW outward) as one indexed primitive: 0.6 x 0.4 x 0.2 m.
BOX_POS = [x for p in itertools.product((-0.3, 0.3), (0.0, 0.4), (-0.1, 0.1)) for x in p]


def box_tris():
    """Outward CCW triangles over BOX_POS (index = 4 i + 2 j + k for x_i, y_j, z_k)."""
    def v(i, j, k):
        return 4 * i + 2 * j + k
    quads = [
        (v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)),  # +x
        (v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)),  # -x
        (v(0, 1, 0), v(0, 1, 1), v(1, 1, 1), v(1, 1, 0)),  # +y
        (v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)),  # -y
        (v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)),  # +z
        (v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)),  # -z
    ]
    return [i for a, b, c, d in quads for i in (a, b, c, a, c, d)]


def write_package(path, scene, items, entries, manifest_bytes=None):
    """A STORED .setviewpkg: scene.json first, then manifest.json, then (name, bytes) entries."""
    manifest = {"format": "setviewpkg", "version": 1, "generator": "import-test", "sceneId": scene.get("id", "s"),
                "sceneName": scene.get("name", ""), "exportedAt": 0, "items": items}
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as zf:
        zf.writestr("scene.json", json.dumps(scene))
        zf.writestr("manifest.json", manifest_bytes if manifest_bytes is not None else json.dumps(manifest))
        for name, data in entries:
            zf.writestr(name, data)


def repackage(src, dst, replace, drop=()):
    """A copy of the .setviewpkg `src` (same entries, same order, STORED) with the bytes of the entries named in `replace` swapped, without those in `drop`."""
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_STORED) as zout:
        for info in zin.infolist():
            data = replace.get(info.filename)
            if info.filename not in drop:
                zout.writestr(info.filename, zin.read(info.filename) if data is None else data)
    return dst


def with_models(src, dst, edit):
    """A copy of a package whose model items (the set, then the people) are what `edit` makes of them; what no item names is not in it."""
    with zipfile.ZipFile(src) as zf:
        manifest = json.loads(zf.read("manifest.json"))
    models = [i for i in manifest["items"] if i["kind"] == "model"]
    was = {i["path"] for i in models}
    models = edit(copy.deepcopy(models))
    manifest["items"] = [i for i in manifest["items"] if i["kind"] != "model"] + models
    return repackage(src, dst, {"manifest.json": json.dumps(manifest)}, was - {i["path"] for i in models})


def draco_flagged(glb):
    """The GLB as a Draco encoder leaves it (review PAR-4): KHR_draco_mesh_compression used and required,
    on every primitive; the POSITION and index accessors keep their min/max and lose their bufferView (the
    extension carries the data). Unreal and SetView's Photo loader decode it; the checker cannot."""
    doc, binb = m.parse_glb(glb)
    doc = copy.deepcopy(doc)
    for key in ("extensionsUsed", "extensionsRequired"):
        doc[key] = sorted(set(doc.get(key) or []) | {"KHR_draco_mesh_compression"})
    prims = [prim for mesh in doc["meshes"] for prim in mesh["primitives"]]
    views = [doc["accessors"][prim["attributes"]["POSITION"]]["bufferView"] for prim in prims]
    for prim, view in zip(prims, views):
        prim["extensions"] = dict(prim.get("extensions") or {}, KHR_draco_mesh_compression={"bufferView": view, "attributes": {"POSITION": 0}})
        for a in [prim["attributes"]["POSITION"]] + ([prim["indices"]] if prim.get("indices") is not None else []):
            doc["accessors"][a].pop("bufferView", None)
    return make_glb(doc, bytes(binb or b""))


def prop_item(key, path, file_type):
    return {"kind": "prop", "path": path, "assetId": key, "name": key, "fileName": os.path.basename(path), "fileType": file_type,
            "category": "custom", "dimensions": {"width": 1, "height": 1, "depth": 1}, "uploadedAt": 0}


def upload_prop(pid, name, key, x=0.0, z=0.0):
    return {"id": pid, "name": name, "assetId": key, "customModelKey": key, "sourceType": "indexeddb", "category": "custom",
            "position": {"x": x, "y": 0, "z": z}, "rotationY": 0, "scale": {"x": 1, "y": 1, "z": 1}}


def mat_mul(a, b):
    """Column-major a * b, summed in sceneImport.ts multiplyMat4's order (bit for bit)."""
    out = [0.0] * 16
    for c in range(4):
        for r in range(4):
            out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]
    return out


def rigid_delta(dx, dy, dz, rot_y):
    """registration.ts rigidDeltaMatrix."""
    c, s = math.cos(rot_y), math.sin(rot_y)
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, dx, dy, dz, 1]


CONVENTIONS = {
    "RUB": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    "RDF": [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1],
    "ZUP": [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1],
}


def uniform(u):
    return [u, 0, 0, 0, 0, u, 0, 0, 0, 0, u, 0, 0, 0, 0, 1]


def translation(x, y, z):
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]


def sample_photo_transform():
    """sampleAssets.ts samplePhotoTransform: Align(pi/2) * Recentre * cm * ZUP (plan 2b)."""
    return mat_mul(rigid_delta(0.4, 0, -0.3, math.pi / 2), mat_mul(translation(0.25, 0, -0.5), mat_mul(uniform(0.01), CONVENTIONS["ZUP"])))


def yxz_matrix(rx, ry, rz):
    """Rows of three's Euler 'YXZ' rotation, Ry * Rx * Rz, written independently."""
    def mm(a, b):
        return [[sum(a[r][k] * b[k][c] for k in range(3)) for c in range(3)] for r in range(3)]
    cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
    Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]
    Rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]]
    Rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]]
    return mm(mm(Ry, Rx), Rz)


def oracle_prop_point(prop, v, c):
    """SetView's prop chain written independently: P + Ry Rx Rz (S (.) (v - c)), metres."""
    R = yxz_matrix(prop.get("rotationX", 0) or 0, prop.get("rotationY", 0) or 0, prop.get("rotationZ", 0) or 0)
    s = m.sv_prop_scale(prop)
    w = [s[k] * (v[k] - c[k]) for k in range(3)]
    p = prop["position"]
    return (p["x"] + sum(R[0][k] * w[k] for k in range(3)), p["y"] + sum(R[1][k] * w[k] for k in range(3)),
            p["z"] + sum(R[2][k] * w[k] for k in range(3)))


def ue_of(p):
    return m.sv_to_ue_location({"x": p[0], "y": p[1], "z": p[2]})


def read_obj_double(path):
    """An OBJ the importer wrote, in double precision (no float32 rounding): its v lines,
    faces as 0-based vertex indices per corner, normal indices per corner, and the other lines."""
    out = {"v": [], "f": [], "fn": [], "vt": 0, "vn": [], "o": [], "lines": []}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.rstrip("\n")
            out["lines"].append(line)
            t = line.split()
            if not t:
                continue
            if t[0] == "v":
                out["v"].append(tuple(float(x) for x in t[1:4]))
            elif t[0] == "vt":
                out["vt"] += 1
            elif t[0] == "vn":
                out["vn"].append(tuple(float(x) for x in t[1:4]))
            elif t[0] == "o":
                out["o"].append(" ".join(t[1:]))
            elif t[0] == "f":
                corners = [c.split("/") for c in t[1:]]
                out["f"].append([int(c[0]) - 1 for c in corners])
                out["fn"].append([int(c[2]) - 1 if len(c) > 2 and c[2] else -1 for c in corners])
    return out


def per_mesh_node(prims):
    """glb_mesh_triangles primitives grouped per mesh node: [(node, (points, triangles))]."""
    groups, order = {}, []
    for prim in prims:
        if prim["node"] not in groups:
            groups[prim["node"]] = ([], [])
            order.append(prim["node"])
        pts, tris = groups[prim["node"]]
        base = len(pts)
        pts.extend(tuple(p) for p in prim["points"])
        tris.extend(base + i for i in prim["triangles"])
    return [(n, groups[n]) for n in order]


class SimUnreal:
    """
    Unreal's import without Unreal: the measured maps (glTF: m = interchange_gltf_vertex(v)
    for every point of the gltf.scene frame, node transforms baked, one StaticMesh per mesh
    node; an OBJ the importer wrote: m = interchange_obj_vertex(line)), faces stored in file
    order, and normals by Unreal's front-face rule: its front face for a stored triangle
    (a, b, c) points along (c - a) x (b - a) (plan 2e, measured on 52 triangles).
    """

    def __init__(self, tmp):
        self.tmp = tmp

    @staticmethod
    def flat(local, tris):
        pts, nrm, out = [], [], []
        for i in range(0, len(tris) - 2, 3):
            a, b, c = local[tris[i]], local[tris[i + 1]], local[tris[i + 2]]
            n = unit(cross(sub(c, a), sub(b, a)))
            base = len(pts)
            pts += [a, b, c]
            nrm += [n, n, n]
            out += [base, base + 1, base + 2]
        return pts, out, nrm

    def gltf(self, data, file_type="glb"):
        doc, buffers = m.gltf_document(data, file_type)
        meshes = []
        for node, (pts, tris) in per_mesh_node(m.glb_mesh_triangles(doc, buffers)):
            name = doc["nodes"][node].get("name") or f"Node_{node}"
            meshes.append((name, self.flat([m.interchange_gltf_vertex(v) for v in pts], tris)))
        return meshes

    def obj(self, path):
        o = read_obj_double(path)
        tris = [k for f in o["f"] for i in range(1, len(f) - 1) for k in (f[0], f[i], f[i + 1])]
        return [((o["o"] or ["Obj"])[0], self.flat([m.interchange_obj_vertex(v) for v in o["v"]], tris))]

    @staticmethod
    def placed(meshes, transform):
        """(merged stats, Unreal-style actor bounds) of meshes [(name, (pts, tris, normals))] under one transform."""
        loc, rot, scale = transform
        parts, lo, hi = [], [math.inf] * 3, [-math.inf] * 3
        for _name, (pts, tris, nrm) in meshes:
            parts.append(m.placed_mesh_stats(pts, tris, nrm, loc, rot, scale))
            blo = [min(p[k] for p in pts) for k in range(3)]
            bhi = [max(p[k] for p in pts) for k in range(3)]
            for corner in itertools.product(*zip(blo, bhi)):
                w = m.ue_transform_point(loc, rot, scale, corner)
                lo = [min(a, b) for a, b in zip(lo, w)]
                hi = [max(a, b) for a, b in zip(hi, w)]
        return m.merge_stats(parts), {"min": lo, "max": hi}


def rot_d(t):
    return {"pitch": t[0], "yaw": t[1], "roll": t[2]}


def actor_entries(label, mesh_paths, transform):
    loc, rot, scale = transform
    return [{"label": label if i == 0 else f"{label} / {p.rsplit('.', 1)[-1]}", "mesh": p, "loc": list(loc), "rot": rot_d(rot), "scale": list(scale), "nanite": False}
            for i, p in enumerate(mesh_paths)]


def build_packages(tmp):
    """The sample packages (test/make-sample-package.ts), built once: the two of the sample scene, and two of a stage with LED walls. None without node."""
    if not shutil.which("node"):
        return None, None
    runs = {}
    for kind, extra in (("glb", []), ("ply", ["--photo-format", "ply"]), ("picture", ["--leds", "picture"]), ("sky", ["--leds", "sky"])):
        path = os.path.join(tmp, f"sample-{kind}.setviewpkg")
        runs[kind] = path, subprocess.Popen(["node", "--experimental-strip-types", "--no-warnings", os.path.join(REPO_ROOT, "test", "make-sample-package.ts"), path] + extra,
                                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, cwd=REPO_ROOT)
    for _path, run in runs.values():
        said, _ = run.communicate()
        assert run.returncode == 0, "make-sample-package.ts failed: " + said
    return tuple({kind: runs[kind][0] for kind in kinds} for kinds in (("glb", "ply"), ("picture", "sky")))


def older_packages(pkgs, tmp):
    """The same packages as SetView wrote them before 2026-12-31, without the set and the people as models."""
    return pkgs and {kind: with_models(path, os.path.join(tmp, f"older-{kind}.setviewpkg"), lambda models: []) for kind, path in pkgs.items()}


def load_checker():
    import importlib.util
    spec = importlib.util.spec_from_file_location("check_import_report", os.path.join(REPO_ROOT, "test", "check-import-report.py"))
    chk = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(chk)
    return chk


# --- 1. Package entries, plans and expected warnings ---------------------------------

def run_package_helper_tests(tmp):
    print("\n--- Package entries, model plans and expected warnings (synthetic packages) ---")
    crc_id = lambda s: "id-" + format(zlib.crc32(s.encode("utf-8")) & 0xFFFFFFFF, "08x")
    for raw, want in (("ok.id-1", "ok.id-1"), ("custom-model-1", "custom-model-1"), ("x" * 128, "x" * 128),
                      ("a b", crc_id("a b")), ("x/y", "id-9e66110f"), ("café", crc_id("café")), ("a..b", crc_id("a..b")),
                      ("x" * 130, crc_id("x" * 130)), ("-lead", crc_id("-lead")), ("abc\n", crc_id("abc\n")), ("", crc_id(""))):
        got = m.package_path_id(raw)
        assert got == want, f"package_path_id({raw!r}) = {got!r}, want {want!r} (bundle.ts packagePathId)"
    for folder, id_, ext, want in (("blobs", "blob-1", "ply-mesh", "blobs/blob-1.plymesh"), ("blobs", "blob-1", "", "blobs/blob-1.bin"),
                                   ("props", "custom-1", "obj", "props/custom-1.obj"), ("blobs", "blob-1234", "GLB", "blobs/blob-1234.glb"),
                                   ("blobs", "b", "tar.gz!", "blobs/b.targz"), ("blobs", "b", "!!!", "blobs/b.bin"),
                                   ("props", "x/y", "glb", "props/id-9e66110f.glb"), ("blobs", "b", "abcdefghijklmnop", "blobs/b.abcdefghijkl")):
        got = m.package_entry_path(folder, id_, ext)
        assert got == want, f"package_entry_path({folder!r}, {id_!r}, {ext!r}) = {got!r}, want {want!r}"
    # test/unreal-headless.py deletes Content/SetView/Props/custom_model_1 and _2 before a run: these names.
    assert m.MODEL_PROPS_ROOT == "/Game/SetView/Props", m.MODEL_PROPS_ROOT
    for name, want in (("custom-model-1", "custom_model_1"), ("custom-model-2", "custom_model_2"), ("café", None), ("ééé", "Model"), ("a b..c", "a_b_c")):
        got = m.ascii_asset_name(name, "Model")
        assert got and all(ch.isascii() and (ch.isalnum() or ch == "_") for ch in got), f"ascii_asset_name({name!r}) = {got!r} is not ASCII"
        assert want is None or got == want, f"ascii_asset_name({name!r}) = {got!r}, want {want!r}"
    print("  [ok] package_path_id, package_entry_path and ascii_asset_name follow bundle.ts and stay ASCII")

    good_doc, good_bin = build_gltf([[(TRI, [0, 1, 2])]], [{"name": "Tri", "mesh": 0}])
    good = make_glb(good_doc, good_bin)
    meshopt_doc = dict(good_doc, extensionsUsed=["EXT_meshopt_compression"], extensionsRequired=["EXT_meshopt_compression"])
    skin_doc = copy.deepcopy(good_doc)
    skin_doc["nodes"] = [{"name": "Tri", "mesh": 0, "skin": 0}, {"name": "Joint"}]
    skin_doc["scenes"] = [{"nodes": [0, 1]}]
    skin_doc["skins"] = [{"joints": [1]}]
    ext_doc = copy.deepcopy(good_doc)
    ext_doc["buffers"] = [{"byteLength": len(good_bin), "uri": "model.bin"}]
    obj_text = "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"
    scan = {"id": "scan-1"}
    props = [
        upload_prop("p1", "Good", "k-good"),
        upload_prop("p2", "Usdz", "k-usdz", x=1),
        upload_prop("p3", "External", "k-ext", x=2),
        upload_prop("p4", "Meshopt", "k-meshopt", x=3),
        upload_prop("p5", "Skinned", "k-skin", x=4),
        upload_prop("p6", "Fallback OBJ", "k-fallback", x=5),
        upload_prop("p7", "Absent", "k-absent", x=6),
        upload_prop("p8", "Ghost", "k-ghost", x=7),
        {"id": "p9", "name": "Chair", "assetId": "directors_chair", "position": {"x": 8, "y": 0, "z": 0}, "rotationY": 0, "scale": {"x": 1, "y": 1, "z": 1}},
        dict(upload_prop("p10", "Hidden", "k-good"), visible=False),
    ]
    scene = {"version": 1, "id": "syn", "name": "Synthetic", "props": props, "scan": scan,
             "propDimensionsM": {"directors_chair": {"width": 0.6, "height": 1.1, "depth": 0.6}}}
    items = [prop_item("k-good", "props/k-good.glb", "glb"), prop_item("k-usdz", "props/k-usdz.usdz", "usdz"),
             prop_item("k-ext", "props/k-ext.gltf", "gltf"), prop_item("k-meshopt", "props/k-meshopt.glb", "glb"),
             prop_item("k-skin", "props/k-skin.glb", "glb"), prop_item("k-ghost", "props/k-ghost.glb", "glb"),
             {"kind": "blob", "path": "blobs/blob-fbx.fbx", "blobId": "blob-fbx", "format": "fbx", "name": "o.fbx", "role": "location-original"},
             {"kind": "blob", "path": "blobs/blob-obj.obj", "blobId": "blob-obj", "format": "obj", "name": "o.obj", "role": "location-original"},
             {"kind": "blob", "path": "blobs/blob-usdz.usdz", "blobId": "blob-usdz", "format": "usdz", "name": "o.usdz", "role": "location-original"},
             {"kind": "blob", "path": "blobs/blob-glb.glb", "blobId": "blob-glb", "format": "glb", "name": "o.glb", "role": "location-original"}]
    entries = [("props/k-good.glb", good), ("props/k-usdz.usdz", b"PK\x03\x04 not a model SetView reads"),
               ("props/k-ext.gltf", json.dumps(ext_doc).encode("utf-8")), ("props/k-meshopt.glb", make_glb(meshopt_doc, good_bin)),
               ("props/k-skin.glb", make_glb(skin_doc, good_bin)), ("props/k-fallback.obj", obj_text.encode("utf-8")),
               ("blobs/blob-fbx.fbx", b"Kaydara FBX Binary  \0"), ("blobs/blob-obj.obj", obj_text.encode("utf-8")),
               ("blobs/blob-usdz.usdz", b"PK\x03\x04"), ("blobs/blob-glb.glb", good)]
    pkg = os.path.join(tmp, "synthetic.setviewpkg")
    write_package(pkg, scene, items, entries)

    idx = m.read_package_index(pkg)
    assert idx["problem"] is None, idx["problem"]
    assert "props/k-good.glb" in idx["names"] and idx["crc"]["props/k-good.glb"] == zlib.crc32(good) & 0xFFFFFFFF
    assert m.package_prop_entry(idx, "k-good") == {"entry": "props/k-good.glb", "fileType": "glb"}
    assert m.package_prop_entry(idx, "k-fallback") == {"entry": "props/k-fallback.obj", "fileType": "obj"}, "path-rule fallback"
    assert m.package_prop_entry(idx, "k-ghost") is None, "a manifest entry that is not in the ZIP is absent"
    assert m.package_prop_entry(idx, "k-absent") is None
    src = {"blobId": "blob-fbx", "format": "fbx", "textured": True, "transform": IDENTITY}
    assert m.package_photo_entry(idx, src) == {"entry": "blobs/blob-fbx.fbx", "format": "fbx"}
    assert m.package_photo_entry(idx, {"blobId": "blob-glb", "format": "glb"})["entry"] == "blobs/blob-glb.glb"
    assert m.package_photo_entry(idx, {"blobId": "blob-nope", "format": "glb"}) is None
    assert m.read_package_bytes(pkg, "props/k-good.glb") == good
    dest = os.path.join(tmp, "extracted.glb")
    assert m.extract_package_entry(pkg, "props/k-good.glb", dest) == len(good) and open(dest, "rb").read() == good
    jdoc, bin_len = m.read_package_gltf_document(pkg, "props/k-good.glb")
    assert jdoc == good_doc and bin_len >= len(good_bin), (bin_len, len(good_bin))
    print("  [ok] manifest-first entries with the bundle.ts path rules as fallback; streamed extraction; JSON-only GLB reads")

    cache = {}
    plans = {p["id"]: m.prop_import_plan(p, scene["propDimensionsM"], idx, cache) for p in props}
    assert plans["p1"]["kind"] == "model" and plans["p1"]["key"] == "k-good", plans["p1"]
    info = plans["p1"]["model"]
    assert info["entry"] == "props/k-good.glb" and info["fileType"] == "glb" and info["problem"] is None and not info["rewrite"]
    assert close(info["offset"], (0.5, 0.0, 0.0), 1e-12), info["offset"]
    assert plans["p6"]["kind"] == "model" and plans["p6"]["model"]["rewrite"] is True, plans["p6"]
    expected_problems = {
        "p2": "unsupported model type 'usdz'",
        "p3": "external file reference 'model.bin'",
        "p4": "extensionsRequired EXT_meshopt_compression is not supported by Unreal's glTF import",
        "p5": "skinned model (Unreal would make a SkeletalMesh)",
    }
    for pid, problem in expected_problems.items():
        plan = plans[pid]
        assert plan["kind"] == "proxy" and plan["problem"] == problem, (pid, plan)
        bounds = cache[plan["key"]]["bounds"]
        want_shape = "sized box" if bounds else "1 m cube"
        assert plan["shape"] == want_shape, (pid, plan["shape"], bounds)
        if bounds:
            # The model's own size (never the upload's 1 m placeholder), at least 1 mm per axis
            # so Unreal never gets a zero actor scale (this flat triangle is 0 deep).
            size = [max(b - a, 0.001) for a, b in zip(bounds["min"], bounds["max"])]
            d = plan["dims"]
            assert close([d["width"], d["height"], d["depth"]], size, 1e-12), (pid, d, size)
    # min/max in the JSON size the box even when Unreal could not import the file (plan D4).
    for pid in ("p3", "p4", "p5"):
        assert plans[pid]["shape"] == "sized box", (pid, plans[pid])
    assert plans["p2"]["shape"] == "1 m cube", plans["p2"]
    for pid in ("p7", "p8"):
        assert plans[pid]["kind"] == "proxy" and plans[pid]["problem"] is None and plans[pid]["shape"] == "1 m cube", plans[pid]
    assert plans["p9"]["kind"] == "proxy" and plans["p9"]["shape"] == "catalog" and plans["p9"]["problem"] is None, plans["p9"]
    assert m.resolve_prop_source_type("builtin", "k") == "indexeddb" and m.resolve_prop_source_type("custom_url", "k") == "custom_url"
    assert m.resolve_prop_source_type("junk", "") == "builtin" and m.resolve_prop_source_type(None, None, "procedural") == "procedural"
    proc = dict(upload_prop("p11", "Procedural", "k-good"), sourceType="procedural")
    assert m.prop_import_plan(proc, {}, idx, cache)["kind"] == "proxy", "a procedural prop never loads its model (props.ts resolvePropSourceType)"
    print("  [ok] prop_import_plan: model, refused types, extensions, skins and external files as sized boxes, absent uploads as 1 m cubes")

    def warnings_for(sc, index, enabled=True):
        """The warnings a clean import appends, rebuilt from the plans (plan 4.1 expected_static_warnings)."""
        out = []
        if index and index.get("problem"):
            out.append(m.WARN_PACKAGE_INDEX.format(problem=index["problem"]))
        ph = m.photo_import_plan(sc, index, enabled)
        if ph and ph.get("problem"):
            out.append(m.WARN_PHOTO_PROBLEM.format(entry=ph["entry"], problem=ph["problem"]))
        elif ph and ph.get("missing"):
            out.append(m.WARN_PHOTO_MISSING.format(blob=ph["blobId"]))
        models, cubes = {}, 0
        for p in sc.get("props") or []:
            if not isinstance(p, dict) or p.get("visible") is False or not m.INCLUDE_PROPS:
                continue
            plan = m.prop_import_plan(p, sc.get("propDimensionsM") or {}, index, models)
            if plan["kind"] == "proxy" and plan.get("problem"):
                # The catalog shape has its own phrase, checked on its own below.
                assert plan["shape"] in ("sized box", "1 m cube"), plan
                out.append(m.WARN_MODEL_PROBLEM.format(name=p.get("name", "Prop"), key=plan["key"], entry=models[plan["key"]]["entry"],
                                                      problem=plan["problem"], shape=plan["shape"]))
            if plan["kind"] == "proxy" and plan["shape"] == "1 m cube":
                cubes += 1
        if cubes:
            out.append(m.WARN_UNSIZED.format(n=cubes))
        return out

    for fmt, blob, problem in (("fbx", "blob-fbx", "FBX originals are not imported (three's FBXLoader and Interchange read FBX axes and units differently)"),
                               ("obj", "blob-obj", "OBJ originals carry no textures"), ("usdz", "blob-usdz", "unsupported original format 'usdz'")):
        sc = dict(scene, scan={"id": "scan-1", "source": {"blobId": blob, "format": fmt, "textured": True, "transform": IDENTITY}})
        ph = m.photo_import_plan(sc, idx, True)
        assert ph and ph["problem"] == problem and not ph["missing"], (fmt, ph)
        got = m.expected_static_warnings(sc, idx, True)
        assert got == warnings_for(sc, idx), (got, warnings_for(sc, idx))
        assert got[0] == m.WARN_PHOTO_PROBLEM.format(entry=ph["entry"], problem=problem), got[0]
    sc = dict(scene, scan={"id": "scan-1", "source": {"blobId": "blob-glb", "format": "glb", "textured": True, "transform": IDENTITY}})
    ph = m.photo_import_plan(sc, idx, True)
    assert ph and ph["problem"] is None and ph["route"] == "glb" and ph["entry"] == "blobs/blob-glb.glb" and ph["images"] == 0, ph
    assert m.photo_import_plan(sc, idx, False) is None, "switched off"
    assert m.photo_import_plan(sc, None, True) is None, "no package"
    bad_m = dict(sc, scan={"id": "scan-1", "source": dict(sc["scan"]["source"], transform=[1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])})
    assert m.photo_import_plan(bad_m, idx, True)["problem"] == "source transform is not a uniform-scale rotation"
    missing = dict(scene, scan={"id": "scan-1", "source": {"blobId": "blob-gone", "format": "glb", "textured": True, "transform": IDENTITY}})
    ph = m.photo_import_plan(missing, idx, True)
    assert ph and ph["missing"] and ph["problem"] is None and ph["entry"] is None, ph
    got = m.expected_static_warnings(missing, idx, True)
    assert got == warnings_for(missing, idx) and got[0] == m.WARN_PHOTO_MISSING.format(blob="blob-gone"), got
    untextured = dict(scene, scan={"id": "scan-1", "source": {"blobId": "blob-glb", "format": "glb", "textured": False, "transform": IDENTITY}})
    assert m.photo_import_plan(untextured, idx, True) is None, "an untextured source has no Photo mode"
    assert m.photo_import_plan(scene, idx, True) is None, "no scan.source"
    warn = m.expected_static_warnings(scene, idx, True)
    assert warn == warnings_for(scene, idx), (warn, warnings_for(scene, idx))
    assert [w for w in warn if w.startswith("prop '")] == [m.WARN_MODEL_PROBLEM.format(
        name=p["name"], key=p["customModelKey"], entry=cache[p["customModelKey"]]["entry"], problem=expected_problems[p["id"]],
        shape=plans[p["id"]]["shape"]) for p in props if p["id"] in expected_problems], warn
    assert warn[-1] == m.WARN_UNSIZED.format(n=3), warn  # usdz, absent, ghost
    # INCLUDE_PROPS = False (the browser export's switch): no prop warnings at all (plan 11.2 condition 8).
    saved = m.INCLUDE_PROPS
    try:
        m.INCLUDE_PROPS = False
        assert m.expected_static_warnings(scene, idx, True) == [], m.expected_static_warnings(scene, idx, True)
    finally:
        m.INCLUDE_PROPS = saved
    # A model with a problem whose asset id has a catalog size keeps the catalog box, and says so.
    cat = dict(upload_prop("p12", "Catalogued", "k-usdz"), assetId="directors_chair")
    cat_scene = dict(scene, props=[cat])
    plan = m.prop_import_plan(cat, scene["propDimensionsM"], idx, {})
    assert plan["kind"] == "proxy" and plan["shape"] == "catalog" and plan["problem"] == "unsupported model type 'usdz'", plan
    cat_warn = m.expected_static_warnings(cat_scene, idx, True)
    assert len(cat_warn) == 1 and "Catalogued" in cat_warn[0] and "unsupported model type 'usdz'" in cat_warn[0] and "catalog" in cat_warn[0], cat_warn
    print("  [ok] photo_import_plan problems (FBX, OBJ, other formats, a non-similarity), missing, untextured and switched-off originals; "
          "expected_static_warnings text and order; INCLUDE_PROPS honoured")

    # An unreadable manifest: the path rules still find the files, with one warning first.
    bad = os.path.join(tmp, "bad-manifest.setviewpkg")
    write_package(bad, scene, [], [("props/k-good.glb", good)], manifest_bytes=b"{not json")
    bidx = m.read_package_index(bad)
    assert bidx["problem"] and bidx["problem"].startswith("manifest.json unreadable (") and "JSONDecodeError" in bidx["problem"] \
        and bidx["problem"].endswith("): models and the original were looked up by file name"), bidx["problem"]
    assert bidx["manifest"] == {} and m.package_prop_entry(bidx, "k-good") == {"entry": "props/k-good.glb", "fileType": "glb"}
    bw = m.expected_static_warnings(scene, bidx, True)
    assert bw[0] == m.WARN_PACKAGE_INDEX.format(problem=bidx["problem"]), bw
    # The scene still loads from it (review ROB-1: read_scene_package parsed the manifest strictly and raised).
    assert m.load_scene_file(bad)["name"] == "Synthetic"
    gone = m.read_package_index(os.path.join(tmp, "no-such.setviewpkg"))
    assert gone["names"] == set() and gone["problem"].startswith("the package could not be opened again ("), gone["problem"]
    print("  [ok] an unreadable manifest falls back to file names with WARN_PACKAGE_INDEX first; a vanished package is reported, not raised")

    # Meshes in a second glTF scene (review PAR-2): Interchange imports every scene, SetView draws
    # the default one only, so such an upload is a box of the default scene's size with a warning,
    # and such an original is not imported.
    two_doc, two_bin = build_gltf([[(BOX_POS, box_tris())], [(BOX_POS, box_tris())]],
                                  [{"name": "Chair", "mesh": 0}, {"name": "Table", "mesh": 1, "translation": [3, 0, 0]}])
    two_doc["scenes"] = [{"name": "Main", "nodes": [0]}, {"name": "Alt", "nodes": [1]}]
    two = make_glb(two_doc, two_bin)
    scene_rule = "meshes outside the default scene (Unreal would import every scene)"
    ms_scene = {"version": 1, "id": "ms", "name": "Two scenes", "props": [upload_prop("q1", "Two scenes", "k-two")],
                "scan": {"id": "scan-ms", "source": {"blobId": "blob-two", "format": "glb", "textured": True, "transform": IDENTITY}}}
    ms_pkg = os.path.join(tmp, "two-scenes.setviewpkg")
    write_package(ms_pkg, ms_scene, [prop_item("k-two", "props/k-two.glb", "glb"),
                                     {"kind": "blob", "path": "blobs/blob-two.glb", "blobId": "blob-two", "format": "glb", "name": "o.glb", "role": "location-original"}],
                  [("props/k-two.glb", two), ("blobs/blob-two.glb", two)])
    ms_idx = m.read_package_index(ms_pkg)
    plan = m.prop_import_plan(ms_scene["props"][0], {}, ms_idx, {})
    assert plan["kind"] == "proxy" and plan["problem"] == scene_rule and plan["shape"] == "sized box", plan
    assert close([plan["dims"][k] for k in ("width", "height", "depth")], [0.6, 0.4, 0.2], 1e-6), ("the default scene's size", plan["dims"])
    ph = m.photo_import_plan(ms_scene, ms_idx, True)
    assert ph and ph["problem"] == scene_rule and ph["route"] is None, ph
    assert m.expected_static_warnings(ms_scene, ms_idx, True) == [
        m.WARN_PHOTO_PROBLEM.format(entry="blobs/blob-two.glb", problem=scene_rule),
        m.WARN_MODEL_PROBLEM.format(name="Two scenes", key="k-two", entry="props/k-two.glb", problem=scene_rule, shape="sized box")]
    print("  [ok] an upload or an original with meshes in a second glTF scene is refused (box of the default scene's size, warnings)")


# --- 2. Exception boundary --------------------------------------------------------

def corrupt_package(tmp):
    """Uploads and an original that are broken in every way the importer must refuse
    (plan 6.4 item 2): (path, scene, expected model problems and shapes, photo problem)."""
    good_doc, good_bin = build_gltf([[(TRI, [0, 1, 2])]], [{"name": "Tri", "mesh": 0}])
    full = make_glb(good_doc, good_bin)
    bv7 = copy.deepcopy(good_doc)
    bv7["accessors"][0]["bufferView"] = 7
    obj = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nf 1 2 9\n"
    ply_head = b"ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n" \
               b"element face 1\nproperty list uchar int vertex_indices\nend_header\n"
    ply = ply_head + struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)[:30]
    uploads = [
        ("bad-utf8", "glb", make_raw_glb(b'{"asset":{"version":"2.0\xff"}}', good_bin), "unreadable file (UnicodeDecodeError)", "1 m cube"),
        ("bad-json", "glb", make_raw_glb(b'{"asset": not json}', good_bin), "unreadable file (json.decoder.JSONDecodeError)", "1 m cube"),
        ("cut", "glb", full[:len(full) - 6], "truncated GLB chunk", "1 m cube"),
        ("bv7", "glb", make_glb(bv7, good_bin), "accessor 0 refers to bufferView 7 that does not exist", "sized box"),
        ("bad-obj", "obj", obj.encode("utf-8"), "face refers to vertex 9 that does not exist", "1 m cube"),
    ]
    props = [upload_prop(f"c{i}", f"Corrupt {key}", key, x=i) for i, (key, *_rest) in enumerate(uploads)]
    scene = {"version": 1, "id": "corrupt", "name": "Corrupt uploads", "props": props, "locationMode": "photo",
             "scan": {"id": "scan-c", "source": {"blobId": "blob-short", "format": "ply-mesh", "textured": True, "transform": IDENTITY}}}
    items = [prop_item(key, f"props/{key}.{ft}", ft) for key, ft, *_rest in uploads]
    items.append({"kind": "blob", "path": "blobs/blob-short.plymesh", "blobId": "blob-short", "format": "ply-mesh", "name": "s.ply", "role": "location-original"})
    entries = [(f"props/{key}.{ft}", data) for key, ft, data, *_rest in uploads] + [("blobs/blob-short.plymesh", ply)]
    path = os.path.join(tmp, "corrupt.setviewpkg")
    write_package(path, scene, items, entries)
    return path, scene, {key: (problem, shape) for key, _ft, _d, problem, shape in uploads}, "PLY body shorter than its header says"


def run_models_of_a_package_tests(tmp):
    print("\n--- The set and the people a manifest names ---")
    wall = {"what": "wall", "id": "w", "name": "Wall", "mesh": "wall_1", "position": [0, 1, 2], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]}
    a_set = {"kind": "model", "role": "set", "path": "models/set.glb", "things": [wall]}
    person = {"kind": "model", "role": "actor", "path": "models/actor-1.glb", "actorId": "a", "person": "m-suit", "scale": 1.05}

    def index(*items):
        path = os.path.join(tmp, "models.setviewpkg")
        write_package(path, {"id": "s"}, list(items), [("models/set.glb", b"x"), ("models/actor-1.glb", b"x")])
        return m.read_package_index(path)

    good = index(a_set, person)
    assert good["set"] == {"entry": "models/set.glb", "things": [wall], "leds": None, "problem": None}, good["set"]
    assert good["people"] == {"a": {"entry": "models/actor-1.glb", "person": "m-suit", "scale": 1.05, "problem": None}}, good["people"]
    assert index()["set"] is None and index()["people"] == {}
    no_name, no_place = "the manifest lists something without a kind, an id or a mesh", "the manifest has no place for wall_1"
    for change, problem in (({"what": "ghost"}, no_name), ({"id": 5}, no_name), ({"mesh": ""}, no_name), ({"position": [0, 1]}, no_place),
                            ({"position": [0, 1, "2"]}, no_place), ({"position": [0, 1, math.nan]}, no_place), ({"rotation": [0, 0, 0, 0]}, no_place),
                            ({"rotation": [1, 1, 0, 0]}, no_place), ({"scale": [1, 0, 1]}, no_place), ({"scale": None}, no_place)):
        got = index(dict(a_set, things=[wall, dict(wall, **change)]))["set"]["problem"]
        assert got == problem, (change, got)
    assert index(dict(a_set, things=[7]))["set"]["problem"] == no_name
    led, light = dict(wall, what="led", level=0.6), {"to": [0, 0, -1], "color": [1, 1, 1], "level": 0.5, "around": 0}
    picture = {"name": "led_picture", "turn": [0, 1], "span": [-1, -1, 2, 2]}
    for things, leds, problem in (
        ([led], {"picture": picture, "light": light}, None),
        ([led], {"picture": dict(picture, span=None), "light": light}, None),
        ([led], {"picture": None, "light": None}, None),
        ([wall], None, None),  # a set without LED walls has nothing to say about them
        ([dict(led, level=None)], {"picture": None, "light": None}, "the manifest does not say how bright wall_1 is"),
        *(([led], leds, "the manifest does not say what the LED walls show") for leds in (
            None, 5, [], {"picture": 5, "light": light}, {"picture": picture, "light": 5}, {"picture": dict(picture, name=None), "light": light},
            {"picture": dict(picture, turn=[0]), "light": light}, {"picture": dict(picture, span=[0, 0, 0, 1]), "light": light}, {"picture": dict(picture, span=[0, 0, 1]), "light": light},
            {"picture": picture, "light": dict(light, color=[0, 0, 0])}, {"picture": picture, "light": dict(light, level=None)}, {"picture": picture, "light": dict(light, to=[0, 1])})),
    ):
        got = index(dict(a_set, things=things, leds=leds))["set"]
        assert got["problem"] == problem, (things, leds, got["problem"])
        assert m.led_light(got) == (leds["light"] if problem is None and leds else None), got
    for path in ("models/other.glb", None, 5, ["models/set.glb"]):
        assert index(dict(a_set, path=path))["set"]["problem"] == "not in the package", path
        assert index(dict(person, path=path))["people"]["a"]["problem"] == "not in the package", path
    for scale in (0, -1, "1", None, math.inf, True):
        assert index(dict(person, scale=scale))["people"]["a"]["problem"] == "the manifest does not say how tall", scale
    assert index(dict(person, actorId=5), dict(person, role="extra"))["people"] == {}
    names = m.people_file_names([{"id": i, "name": n} for i, n in enumerate(("Mara Lind", "mara lind", "Zoë", "Mara_Lind", "", None))])
    assert len({n.lower() for n in names.values()}) == 6 and names[0] == "Mara_Lind" and all(re.fullmatch(r"\w+", n, re.ASCII) for n in names.values()), names
    print("  [ok] a set with a part that says too little, and a person without a file or a height, is refused with the reason; "
          "everybody's files have names of their own")


def run_exception_boundary_tests(tmp, pkgs):
    print("\n--- Exception boundary: corrupt uploads and originals are refused, never raised ---")
    path, scene, want, photo_problem = corrupt_package(tmp)
    idx = m.read_package_index(path)
    assert idx["problem"] is None, idx["problem"]
    for key, (problem, shape) in want.items():
        info = m.model_info(idx, key)
        assert info["problem"] == problem, (key, info["problem"], problem)
    models = {}
    for p in scene["props"]:
        plan = m.prop_import_plan(p, {}, idx, models)
        problem, shape = want[p["customModelKey"]]
        assert plan["kind"] == "proxy" and plan["problem"] == problem and plan["shape"] == shape, (p["customModelKey"], plan)
    ph = m.photo_import_plan(scene, idx, True)
    assert ph["problem"] == photo_problem and ph["route"] is None and ph["entry"] == "blobs/blob-short.plymesh", ph
    warn = m.expected_static_warnings(scene, idx, True)
    assert warn[0] == m.WARN_PHOTO_PROBLEM.format(entry="blobs/blob-short.plymesh", problem=photo_problem), warn
    assert len(warn) == 1 + len(want) + 1 and warn[-1] == m.WARN_UNSIZED.format(n=4), warn
    for e, cls in ((ValueError("x"), None), (struct.error("y"), "unreadable file (struct.error)"), (IndexError(), "unreadable file (IndexError)"),
                   (zipfile.BadZipFile(), "unreadable file (zipfile.BadZipFile)"), (zlib.error(), "unreadable file (zlib.error)")):
        if cls:
            assert m.describe_problem(e) == cls, (m.describe_problem(e), cls)
    assert m.describe_problem(m.ModelFormatError("not a GLB 2.0 file")) == "not a GLB 2.0 file"
    assert issubclass(m.ModelFormatError, ValueError)
    res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "Content", "Python", "import_setview.py"), path], capture_output=True, text=True)
    assert res.returncode == 0, res.stdout + res.stderr
    lines = [ln for ln in res.stdout.splitlines() if ln.startswith("[Package] Warning:")]
    assert len(lines) == len(warn), (lines, warn)
    for w in warn:
        assert f"[Package] Warning: {w}" in res.stdout, (w, res.stdout[-2000:])
    print(f"  [ok] {len(want)} corrupt uploads and a short PLY body: exact problem texts, 'sized box' only when bounds are known, "
          f"and the CLI prints {len(warn)} [Package] Warning lines without raising")
    run_glue_tests(tmp, pkgs)


class FakeMesh:
    def __init__(self, path, local, info):
        self.path, self.local, self.info, self.nanite = path, local, info, True


class FakeActor:
    def __init__(self, mesh, loc, rot, scale, label, attach_to=None):
        self.mesh, self.loc, self.rot, self.scale, self.label, self.attach_to = mesh, tuple(loc), tuple(rot), tuple(scale), label, attach_to
        self.visible = True


class FakeOps:
    """
    UeOps without Unreal (plan 4.1): import_into simulates Interchange on the very
    file the importer wrote (SimUnreal's maps; the textures, material parents and
    vertex colours that file would give), and readback places the simulated mesh
    by the actor's transform. fail: import_into raises RuntimeError(fail);
    empty: it imports nothing; fail_spawn: 'second' raises for the second mesh of
    an attempt, 'all' for every spawn; fail_readback raises in readback.
    """

    def __init__(self, sim, fail=None, empty=False, fail_spawn=None, fail_readback=False):
        self.sim, self.fail, self.empty, self.fail_spawn, self.fail_readback = sim, fail, empty, fail_spawn, fail_readback
        self.folders = {}
        self.imports = []
        self.spawned, self.destroyed, self.deleted = [], [], []

    def import_into(self, file_path, folder):
        self.imports.append({"file": file_path, "folder": folder, "existed": os.path.isfile(file_path)})
        if self.fail:
            raise RuntimeError(self.fail)
        if self.empty:
            return []
        with open(file_path, "rb") as fh:
            data = fh.read()
        stem, ext = os.path.splitext(os.path.basename(file_path))
        info = {"textures": 0, "parents": [], "vertexColors": False}
        if ext in (".glb", ".gltf"):
            doc, _bufs = m.gltf_document(data, ext[1:])
            mats = doc.get("materials") or []
            unlit = bool(mats) and all("KHR_materials_unlit" in (mt.get("extensions") or {}) for mt in mats)
            info["textures"] = m.gltf_image_count(doc)
            info["parents"] = [{"path": f"{folder}/{stem}/Materials/{mt.get('name') or i}",
                                "parents": list(UNLIT_PARENTS) if unlit else ["/InterchangeAssets/gltf/Substrate/M_GLTF.M_GLTF"]}
                               for i, mt in enumerate(mats)]
            info["vertexColors"] = any("COLOR_0" in (p.get("attributes") or {}) for mesh in doc.get("meshes") or [] for p in mesh.get("primitives") or [])
            made = [(f"{folder}/{stem}/StaticMeshes/{name}.{name}", local) for name, local in self.sim.gltf(data, ext[1:])]
        else:
            made = [(f"{folder}/{name}.{name}", local) for name, local in self.sim.obj(file_path)]
        out = [FakeMesh(path, local, info) for path, local in made]
        self.folders.setdefault(folder, []).extend(out)
        return out

    def draw_exactly(self, mesh, always=False):
        mesh.nanite = False

    def static_meshes_in(self, folder):
        return sorted(self.folders.get(folder, []), key=lambda x: x.path)

    def delete_folder(self, folder):
        self.deleted.append(folder)
        self.folders.pop(folder, None)

    def spawn_mesh_actor(self, mesh, loc, rot, scale, label, attach_to=None):
        if self.fail_spawn == "all" or (self.fail_spawn == "second" and attach_to is not None):
            raise RuntimeError("spawn failed")
        actor = FakeActor(mesh, loc, rot, scale, label, attach_to)
        self.spawned.append(actor)
        return actor

    def destroy(self, actor):
        self.destroyed.append(actor)

    def set_visible(self, actor, visible):
        actor.visible = bool(visible)

    def mesh_path(self, mesh):
        return mesh.path

    def readback(self, mesh, actor):
        if self.fail_readback:
            raise RuntimeError("readback failed")
        stats, bounds = SimUnreal.placed([(mesh.path, mesh.local)], (actor.loc, actor.rot, actor.scale))
        return {"label": actor.label, "loc": list(actor.loc), "rot": rot_d(actor.rot), "scale": list(actor.scale), "visible": actor.visible,
                "actorBounds": bounds, "stats": stats, "vertexColors": mesh.info["vertexColors"], "nanite": mesh.nanite, "textures": mesh.info["textures"],
                "materials": len(mesh.info["parents"]), "parents": mesh.info["parents"]}


def box_color(prop):
    return list(m.linear_rgb(prop.get("colorHex") or m.STAND_IN_COLOR))


def fake_spawn_proxy(dims_by_asset, calls):
    """ctx['spawn_proxy'] as import_scene_to_unreal builds it: today's cube, sized by the catalog or by dims."""
    def spawn(prop, dims=None):
        loc, rot, sc, sized = m.prop_proxy_transform(prop, dims_by_asset, dims)
        calls.append({"id": prop.get("id"), "dims": dims, "sized": sized})
        label = prop.get("name", "Prop")
        actor = {"label": label, "mesh": CUBE_MESH, "loc": list(loc), "rot": rot_d(rot), "scale": list(sc)}
        return {"label": label, "id": prop.get("id"), "assetId": prop.get("assetId"), "loc": list(loc), "rot": rot_d(rot), "scale": list(sc),
                "kind": "proxy", "modelKey": prop.get("customModelKey") or None, "fallback": None, "color": box_color(prop),
                "actors": [actor], "stats": None, "actorBounds": None}
    return spawn


def glue_ctx(scene, pkg, temp_root, scan_actor, spawn_proxy):
    safe = m.sanitize_asset_name(str(scene.get("name", "SetViewScene")).strip())
    return {"safe": safe, "package_path": f"/Game/SetView/{safe}", "temp_root": temp_root, "scene_package": pkg,
            "locationMode": scene.get("locationMode"), "warnings": [], "scan_actor": scan_actor,
            "dims_by_asset": scene.get("propDimensionsM") or {}, "spawn_proxy": spawn_proxy}


def glue_import(chk, sim, scene, pkg, temp_root, ops):
    """Steps 2b and 3 of import_scene_to_unreal through the real glue and a fake UeOps, with the
    report sections assembled as the importer assembles them."""
    idx = m.read_package_index(pkg) if pkg else None
    dims = scene.get("propDimensionsM") or {}
    scan = FakeActor(None, (0, 0, 0), (0, 0, 0), (1, 1, 1), "Scan")
    calls = []
    spawn = fake_spawn_proxy(dims, calls)
    ctx = glue_ctx(scene, pkg, temp_root, scan, spawn)
    photo_report = m.import_photo_original(ops, m.photo_import_plan(scene, idx, m.photo_import_enabled(), keep_parsed=True), ctx)
    state = {"models": {}, "kits": {}}
    cache = {}
    props = []
    for p in scene.get("props") or []:
        if p.get("visible") is False:
            continue
        plan = m.prop_import_plan(p, dims, idx, cache)
        if plan["kind"] in ("model", "steps"):
            entry = m.place_model_prop(ops, p, plan, state, ctx)
        else:
            if plan["problem"]:
                ctx["warnings"].append(m.WARN_MODEL_PROBLEM.format(name=p.get("name", "Prop"), key=plan["key"], entry=plan["entry"],
                                                                  problem=plan["problem"], shape=m._shape_phrase(plan["shape"])))
            entry = spawn(p, plan["dims"])
            entry["modelKey"], entry["fallback"] = plan["key"], plan["problem"]
        props.append(entry)
    unsized = sum(1 for c in calls if not c["sized"])
    if unsized:
        ctx["warnings"].append(m.WARN_UNSIZED.format(n=unsized))
    report = base_report(chk, scene)
    report["props"] = props
    report["models"] = {key: {k: rec[k] for k in ("entry", "fileType", "crc", "folder", "meshes", "textures", "materials", "materialParents",
                                                  "importedThisRun", "rewritten", "error")} for key, rec in state["models"].items()}
    report["kit"] = {kid: {"mesh": rec["mesh"], "blocks": rec["blocks"], "error": rec["error"]} for kid, rec in state["kits"].items()}
    report["photo"] = photo_report
    report["scan"]["visible"] = scan.visible
    kinds = [e["kind"] for e in props]
    report["counts"].update({"props": len(props), "propModels": kinds.count("model"), "propSteps": kinds.count("steps"),
                             "propProxies": kinds.count("proxy"), "photoImported": bool(photo_report and photo_report.get("imported"))})
    report["warnings"] = ctx["warnings"]
    # JSON round trip: the report the importer writes is json.dump'ed.
    return json.loads(json.dumps(report)), state, scan


def run_glue_tests(tmp, pkgs):
    """The Unreal glue (place_model_prop, import_photo_original) driven by a fake UeOps (plan 6.4 item 2, 11.2 condition 8)."""
    if not pkgs:
        print("  (node not found: skipped the UeOps glue tests)")
        return
    chk = load_checker()
    sim = SimUnreal(tmp)
    pkg = pkgs["glb"]
    scene = m.load_scene_file(pkg)
    idx = m.read_package_index(pkg)
    dims = scene["propDimensionsM"]
    props = {p["id"]: p for p in scene["props"]}
    model = m.model_info(idx, SAMPLE_GLB_KEY)
    box = {k: max(model["bounds"]["max"][i] - model["bounds"]["min"][i], 0.001) for i, k in enumerate(("width", "height", "depth"))}
    # placing: Unreal's import gave the meshes and placing them failed (review ROB-3): the
    # warning and the fallback say so, and the model's record keeps the imported meshes.
    for n, (label, kwargs, error, placing) in enumerate((
        ("import_into raises", {"fail": "import exploded"}, "RuntimeError: import exploded", False),
        ("import_into returns nothing", {"empty": True}, "no StaticMesh", False),
        ("spawn_mesh_actor raises on the second mesh", {"fail_spawn": "second"}, "RuntimeError: spawn failed", True),
        ("readback raises after the actors were placed", {"fail_readback": True}, "RuntimeError: readback failed", True),
    )):
        ops = FakeOps(sim, **kwargs)
        temp_root = os.path.join(tmp, f"glue-fail-{n}")
        calls = []
        scan = FakeActor(None, (0, 0, 0), (0, 0, 0), (1, 1, 1), "Scan")
        ctx = glue_ctx(scene, pkg, temp_root, scan, fake_spawn_proxy(dims, calls))
        state, cache, entries = {"models": {}, "kits": {}}, {}, {}
        for pid in ("prop-5", "prop-6", "prop-4"):
            entries[pid] = m.place_model_prop(ops, props[pid], m.prop_import_plan(props[pid], dims, idx, cache), state, ctx)
        model_imports = [i for i in ops.imports if i["folder"].startswith(m.MODEL_PROPS_ROOT + "/")]
        assert len(model_imports) == 1, (label, model_imports)  # prop-6 reuses prop-5's outcome, failure included
        assert all(i["existed"] for i in ops.imports), (label, ops.imports)
        assert all(not os.path.exists(i["file"]) for i in ops.imports), f"{label}: a temp file was left behind"
        steps_failed = kwargs.get("fail_spawn") != "second"  # the steps are one mesh: a second-mesh spawn failure misses them
        failed = ("Sample upload", "Steps") if steps_failed else ("Sample upload",)
        assert {id(a) for a in ops.destroyed} == {id(a) for a in ops.spawned if a.label.startswith(failed)}, f"{label}: spawned actors not destroyed"
        why = "unreal-place-failed" if placing else "unreal-import-failed"
        for pid in ("prop-5", "prop-6"):
            e = entries[pid]
            assert e["kind"] == "proxy" and e["fallback"] == f"{why}: {error}" and e["modelKey"] == SAMPLE_GLB_KEY, (label, pid, e)
        rec = state["models"][SAMPLE_GLB_KEY]
        if placing:
            assert rec["error"] is None and rec["importedThisRun"] is True and len(rec["meshes"]) == 2, (label, rec)
        else:
            assert rec["error"] == error and not rec["meshes"], (label, rec)
        fallback_dims = [c["dims"] for c in calls if c["id"] in ("prop-5", "prop-6")]
        assert len(fallback_dims) == 2 and all(close([d[k] for k in ("width", "height", "depth")], [box[k] for k in ("width", "height", "depth")], 1e-12)
                                               for d in fallback_dims), (label, fallback_dims, box)
        model_text = m.WARN_MODEL_PLACE_FAILED if placing else m.WARN_MODEL_IMPORT_FAILED
        want = [model_text.format(name=props[pid]["name"], key=SAMPLE_GLB_KEY, entry=model["entry"], error=error, shape="sized box")
                for pid in ("prop-5", "prop-6")]
        if not steps_failed:
            assert entries["prop-4"]["kind"] == "steps", (label, entries["prop-4"])
        else:
            assert entries["prop-4"]["kind"] == "proxy" and entries["prop-4"]["fallback"] == f"{why}: {error}", (label, entries["prop-4"])
            want.append((m.WARN_STEPS_PLACE_FAILED if placing else m.WARN_STEPS_IMPORT_FAILED).format(name="Steps", kit="steps_16", error=error))
        assert ctx["warnings"] == want, (label, ctx["warnings"], want)
        assert all(("did not import" in w) != placing and ("could not" in w or "imported but" in w) == placing for w in want), want
        assert scan.visible is True
    print("  [ok] place_model_prop with an import that raises, an import with no StaticMesh, a spawn that fails on the second mesh "
          "and a readback that fails: nothing escapes, the runtime warning names the error and says whether the import or the "
          "placing failed, spawned actors are destroyed, the box takes the model's size, temp files are gone, and the second "
          "prop of the key does not retry")

    for n, (label, kwargs, error, placing) in enumerate((
        ("import_into raises", {"fail": "import exploded"}, "RuntimeError: import exploded", False),
        ("import_into returns nothing", {"empty": True}, "no StaticMesh", False),
        ("spawn_mesh_actor raises", {"fail_spawn": "all"}, "RuntimeError: spawn failed", True),
        ("readback raises after the scan was hidden", {"fail_readback": True}, "RuntimeError: readback failed", True),
    )):
        for with_scan in (True, False):
            ops = FakeOps(sim, **kwargs)
            temp_root = os.path.join(tmp, f"glue-photo-{n}-{with_scan}")
            scan = FakeActor(None, (0, 0, 0), (0, 0, 0), (1, 1, 1), "Scan") if with_scan else None
            ctx = glue_ctx(scene, pkg, temp_root, scan, fake_spawn_proxy(dims, []))
            plan = m.photo_import_plan(scene, idx, True, keep_parsed=True)
            rep = m.import_photo_original(ops, plan, ctx)
            assert rep["imported"] is False and rep["error"] == error and rep["visible"] is False and not rep["actors"], (label, rep)
            text = m.WARN_PHOTO_PLACE_FAILED if placing else m.WARN_PHOTO_IMPORT_FAILED
            assert ctx["warnings"] == [text.format(entry=plan["entry"], error=error)], (label, ctx["warnings"])
            folder = f"/Game/SetView/{ctx['safe']}/Photo"
            if placing:  # the imported meshes stay in the project and in the report
                want_meshes = [x.path for x in ops.static_meshes_in(folder)]
                assert want_meshes and rep["folder"] == folder and rep["meshes"] == want_meshes, (label, rep["folder"], rep["meshes"])
            else:
                assert rep["folder"] is None and rep["meshes"] == [], (label, rep["folder"], rep["meshes"])
            assert scan is None or scan.visible is True, f"{label}: the scan must stay visible"
            assert {id(a) for a in ops.destroyed} == {id(a) for a in ops.spawned}, f"{label}: spawned photo actors not destroyed"
            assert not os.path.exists(os.path.join(temp_root, "photo", "location_original.glb")), f"{label}: temp file left behind"
            assert folder in ops.deleted, "the scene's Photo folder is replaced"
    print("  [ok] import_photo_original under the same failures, and a readback failure after the scan was hidden: report imported False "
          "with the error, WARN_PHOTO_IMPORT_FAILED or (meshes imported, not placed) WARN_PHOTO_PLACE_FAILED with the folder and meshes "
          "kept, the scan visible again (or no scan actor at all), actors destroyed, temp file gone")

    ops = FakeOps(sim)
    for kind in ("glb", "ply"):
        pkg = pkgs[kind]
        pscene = m.load_scene_file(pkg)
        temp_root = os.path.join(tmp, f"glue-ok-{kind}")
        report, state, scan = glue_import(chk, sim, pscene, pkg, temp_root, ops)
        res = chk.check(pscene, report, pkg)
        assert not res.fails, (kind, res.fails)
        assert report["photo"]["route"] == kind and report["photo"]["visible"] is True and scan.visible is False
        assert all(rec["importedThisRun"] is (kind == "glb") for rec in state["models"].values()), \
            "the GLB package imports the models, the PLY package (same project, same bytes) reuses them"
        files = sorted(os.path.relpath(i["file"], temp_root) for i in ops.imports if i["file"].startswith(temp_root))
        want_files = ["kit/steps_16.obj", "photo/location_original.glb"] + (["models/custom_model_1.glb", "models/custom_model_2.obj"] if kind == "glb" else [])
        assert files == sorted(want_files), files
        assert not [f for f in files if os.path.exists(os.path.join(temp_root, f))], "temp files left behind"
        assert not [d for d in ops.deleted if d.startswith(m.MODEL_PROPS_ROOT)], "shared model folders are never deleted"
        print(f"  [ok] the {kind.upper()}-original package through the real glue and a fake Unreal: check() accepts the report "
              f"({res.checked} values); models {'imported' if kind == 'glb' else 'reused'}; Kit and Photo folders replaced, model folders kept")
    json_scene = m.load_scene_file(os.path.join(REPO_ROOT, "test", "sample_scene.setview.json"))
    ops = FakeOps(sim)
    temp_root = os.path.join(tmp, "glue-ok-json")
    report, _state, scan = glue_import(chk, sim, json_scene, None, temp_root, ops)
    res = chk.check(json_scene, report)
    assert not res.fails and report["photo"] is None and scan.visible is True, res.fails
    print(f"  [ok] the JSON scene through the same glue: steps as stepped geometry, no photo, the scan visible ({res.checked} values)")


# --- 2b. The real import_scene_to_unreal, against a fake `unreal` module -----------------------

PLAIN_MATERIAL = "/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"


def make_fake_unreal(saved_dir, sim, fail_import=None, fail_attach=None, fail_visibility=None, fail_light=None, substrate=True):
    """
    Enough of Unreal's `unreal` module for the real import_scene_to_unreal (review ROB-4): an asset
    registry, actors (transform, label, outliner folder, tags, attachment, bounds, a mesh component
    with visibility), light and audio components, a camera component, and Interchange simulated with
    SimUnreal's measured maps. A glTF gives one StaticMesh per mesh node,
    <folder>/<file stem>/StaticMeshes/<node> (named after the file when there is one), a
    MaterialInstanceConstant per material (unlit ones parented to MI_Unlit_Opaque -> M_Unlit), a
    Texture2D per image, named after it, and vertex colours for COLOR_0, with Nanite on; one with a skeleton gives a
    SkeletalMesh and an AnimSequence, both named after the file, and a SkeletalMeshActor's sockets
    are where the file has the joints at the moment it shows; an OBJ gives <folder>/<destination
    name or file stem>; an asset that exists is never imported over. A LevelSequence keeps its
    bindings, tracks and keys, and its player moves the actors by them, as measured on UE 5.8
    (2026-12-30: a scale without keys plays as 1; 2026-12-31: an animation shorter than its section
    starts over in the moment it ends). get_editor_subsystem returns None for
    StaticMeshEditorSubsystem, as the headless commandlet does. `substrate`: the project draws with
    Substrate, as new ones do, where pictures with holes are imported see-through and glass has a
    blend mode of its own (measured 2026-12-31). Injected failures:
    fail_import(file, folder) makes that import give nothing (as a failed AssetImportTask does);
    fail_attach(label) and fail_visibility(label) raise RuntimeError for that actor,
    fail_light(label, property) for that setting of a light or the air.
    """
    u = types.ModuleType("unreal")
    acting = load_checker().Acting
    store, live = {}, []
    u.STORE, u.ACTORS, u.IMPORTS, u.LOG = store, live, [], []

    def package_of(path):
        path = str(path)
        return path.rsplit(".", 1)[0] if "." in path.rsplit("/", 1)[-1] else path

    class Vector:
        def __init__(self, x=0.0, y=0.0, z=0.0):
            self.x, self.y, self.z = float(x), float(y), float(z)

    class Rotator:
        def __init__(self, *args, roll=0.0, pitch=0.0, yaw=0.0):
            if args:
                raise TypeError("unreal.Rotator's positional order is (roll, pitch, yaw): the importer passes keywords")
            self.roll, self.pitch, self.yaw = float(roll), float(pitch), float(yaw)

    class Name(str):
        pass

    class LinearColor:
        def __init__(self, r=0.0, g=0.0, b=0.0, a=1.0):
            self.r, self.g, self.b, self.a = float(r), float(g), float(b), float(a)

    class Color:
        def __init__(self, *, r, g, b, a):
            assert all(isinstance(v, int) and 0 <= v <= 255 for v in (r, g, b, a)), (r, g, b, a)
            self.r, self.g, self.b, self.a = r, g, b, a

    class _Enum:
        def __init__(self, name):
            self._name = name

        def __getattr__(self, key):
            return f"<{self._name}.{key}>"

    class Paths:
        @staticmethod
        def project_saved_dir():
            return saved_dir

    class _Asset:
        def __init__(self, path):
            self.path = path

        def get_path_name(self):
            return self.path

    class _Struct:
        """An Unreal struct: Python gets a copy, so a change counts once it is handed back."""
        def __init__(self, **fields):
            self.fields = fields

        def get_editor_property(self, key):
            return self.fields[key]

        def set_editor_property(self, key, value):
            assert key in self.fields, key
            self.fields[key] = value

    class StaticMesh(_Asset):
        def __init__(self, path, points, tris, normals, colours=False, materials=()):
            super().__init__(path)
            self.points, self.tris, self.normals, self.colours, self.nanite = points, tris, normals, colours, True
            self.static_materials = [types.SimpleNamespace(material_interface=mat) for mat in materials]

        def set_material(self, slot, material):
            assert isinstance(material, MaterialInterface)
            self.static_materials[slot].material_interface = material

        def get_num_vertices(self, lod):
            return len(self.points)

        def get_num_sections(self, lod):
            return 1

    class SkeletalMesh(_Asset):
        def __init__(self, path, materials):
            super().__init__(path)
            self.materials = [types.SimpleNamespace(material_interface=mat) for mat in materials]

    class AnimSequence(_Asset):
        def __init__(self, path, data):
            super().__init__(path)
            self.acting = acting(data)

        def get_play_length(self):
            return self.acting.seconds

    class SingleAnimationPlayData(_Struct):
        def __init__(self):
            super().__init__(anim_to_play=None, saved_looping=True, saved_playing=True, saved_position=0.0)

    class Texture2D(_Asset):
        """A picture as the import of a glTF leaves it in a project with virtual textures (read in the 5.8 source, 2026-12-31). `built`: how often it was made anew."""
        def __init__(self, path, data):
            super().__init__(path)
            self.size, self.built = load_checker().picture_size(data), 0
            odd = any(n & (n - 1) for n in self.size)
            self.props = {"srgb": True, "virtual_texture_streaming": True, "never_stream": odd, "address_x": u.TextureAddress.TA_WRAP, "address_y": u.TextureAddress.TA_WRAP,
                          "mip_gen_settings": u.TextureMipGenSettings.TMGS_NO_MIPMAPS if odd else u.TextureMipGenSettings.TMGS_FROM_TEXTURE_GROUP,
                          "compression_settings": u.TextureCompressionSettings.TC_EDITOR_ICON if any(n % 4 for n in self.size) else u.TextureCompressionSettings.TC_DEFAULT}

        def get_editor_property(self, key):
            return self.props[key]

        def set_editor_property(self, key, value, notify_mode="<PropertyAccessChangeNotifyMode.DEFAULT>"):
            assert key in self.props, key
            self.props[key] = value
            self.built += "NEVER" not in notify_mode

        def blueprint_get_size_x(self):
            return self.size[0]

        def blueprint_get_size_y(self):
            return self.size[1]

    class MaterialInterface(_Asset):
        pass

    class Material(MaterialInterface):
        """A graph of expressions: `wires` says what goes into each input. A Custom node's inputs are those it was given."""
        def __init__(self, path):
            super().__init__(path)
            self.nodes, self.wires, self.shading, self.errors = [], {}, "<MaterialShadingModel.MSM_DEFAULT_LIT>", None

        def get_blend_mode(self):
            return u.BlendMode.BLEND_OPAQUE

        def get_editor_property(self, key):
            assert key == "shading_model", key
            return self.shading

        def set_editor_property(self, key, value):
            assert key == "shading_model" and self.wires, "older versions with Substrate convert the material here, with what is wired"
            self.shading = value

        def default(self, name):
            """What a parameter is where no instance says otherwise."""
            node = next(n for n in self.nodes if n.props.get("parameter_name") == name)
            return node.props["texture" if isinstance(node, MaterialExpressionTextureObjectParameter) else "default_value"]

    class _Expression:
        known, inputs, outputs = (), (), ("",)

        def __init__(self):
            self.props = {}

        def set_editor_property(self, key, value):
            assert key in self.known, f"{type(self).__name__} has no {key}"
            self.props[key] = value

    class MaterialExpressionCameraVectorWS(_Expression):
        pass

    class MaterialExpressionTextureObjectParameter(_Expression):
        known = ("parameter_name", "texture")

    class MaterialExpressionVectorParameter(_Expression):
        known, outputs = ("parameter_name", "default_value"), ("", "RGB", "R", "G", "B", "A", "RGBA")

    class MaterialExpressionMultiply(_Expression):
        inputs = ("A", "B")

    class MaterialExpressionCustom(_Expression):
        known = ("code", "description", "output_type", "inputs")

        @property
        def inputs(self):
            return [i.fields["input_name"] for i in self.props["inputs"]]

    class CustomInput(_Struct):
        def __init__(self):
            super().__init__(input_name="")

    class MaterialInstanceConstant(MaterialInterface):
        """`alpha`: the glTF material's alphaMode, where Substrate draws it."""
        def __init__(self, path, parents=(), alpha=None):
            super().__init__(path)
            self.parents, self.alpha, self.values = list(parents), alpha, {}
            self.base_property_overrides = _Struct(override_blend_mode=alpha is not None)

        def get_blend_mode(self):
            if self.base_property_overrides.fields["override_blend_mode"]:
                return u.BlendMode.BLEND_OPAQUE if self.alpha == "OPAQUE" else u.BlendMode.BLEND_TRANSLUCENT_COLORED_TRANSMITTANCE
            kind = (self.path if "/MaterialInstances/" in self.path else self.parents[0]).split(".")[0].split("_")[-1]
            return {"Mask": u.BlendMode.BLEND_MASKED, "Blend": u.BlendMode.BLEND_TRANSLUCENT}.get(kind, u.BlendMode.BLEND_OPAQUE)

        def get_editor_property(self, key):
            if key == "base_property_overrides":
                return _Struct(**self.base_property_overrides.fields)
            if key != "parent":
                raise RuntimeError(f"no property {key}")
            made = self.parents and store.get(package_of(self.parents[0]))
            return made if isinstance(made, Material) else MaterialInstanceConstant(self.parents[0], self.parents[1:]) if self.parents else None

        def set_editor_property(self, key, value):
            assert key == "base_property_overrides", key
            self.base_property_overrides = value

    class MaterialEditingLibrary:
        @staticmethod
        def get_scalar_parameter_names(material):
            return [Name("AlphaCutoff"), *([Name("AlphaMode")] if "M_GLTF" in material.parents[0] else [])]

        @staticmethod
        def get_material_instance_scalar_parameter_value(material, name):
            assert name == "AlphaMode" and "M_GLTF" in material.parents[0]
            return float(["OPAQUE", "MASK", "BLEND"].index(material.alpha))

        @staticmethod
        def get_material_instance_static_switch_parameter_value(material, name):
            assert name == "bHasDiffuseSpecGloss"
            return False

        @staticmethod
        def set_material_instance_parent(material, parent):
            material.parents = [parent.path, *getattr(parent, "parents", [])]

        # The setters say False even when they worked (measured 2026-12-31): nothing to go by.
        @staticmethod
        def set_material_instance_vector_parameter_value(material, name, value):
            of = material.get_editor_property("parent")
            assert isinstance(value, LinearColor) and (of.default(name) if isinstance(of, Material) else name == "Color" and material.parents == [PLAIN_MATERIAL])
            material.values[name] = value
            return False

        @staticmethod
        def set_material_instance_scalar_parameter_value(material, name, value):
            assert name == "Roughness" and material.parents == [PLAIN_MATERIAL]
            material.values[name] = value
            return False

        @staticmethod
        def get_material_instance_vector_parameter_value(material, name):
            of = material.get_editor_property("parent")
            return material.values.get(name) or (of.default(name) if isinstance(of, Material) else LinearColor())

        @staticmethod
        def get_material_instance_texture_parameter_value(material, name):
            return material.get_editor_property("parent").default(name)

        @staticmethod
        def create_material_expression(material, cls, x, y):
            assert issubclass(cls, _Expression) and isinstance(material, Material)
            material.nodes.append(cls())
            return material.nodes[-1]

        @staticmethod
        def connect_material_expressions(source, pin, target, slot):
            material = next(a for a in store.values() if isinstance(a, Material) and source in a.nodes and target in a.nodes)
            if pin not in source.outputs or slot not in target.inputs:
                return False
            material.wires[id(target), slot] = source, pin
            return True

        @staticmethod
        def connect_material_property(source, pin, prop):
            material = next(a for a in store.values() if isinstance(a, Material) and source in a.nodes)
            material.wires[prop] = source, pin
            return pin in source.outputs

        @staticmethod
        def recompile_material(material):
            open_ends = [f"{type(n).__name__} has nothing in {slot}" for n in material.nodes for slot in n.inputs if (id(n), slot) not in material.wires]
            return [Name(e) for e in (material.errors or open_ends or [])]

        @staticmethod
        def update_material_instance(material):
            pass

    class FrameNumber:
        def __init__(self, value):
            self.value = int(value)

    class FrameTime:
        def __init__(self, frame_number):
            self.frame_number = frame_number

    class FrameRate:
        def __init__(self, numerator, denominator):
            self.fps = numerator / denominator

    class _Channel:
        def __init__(self, without_keys):
            self.without_keys, self.keys = without_keys, {}

        def add_key(self, frame, value, interpolation):
            assert interpolation == "<MovieSceneKeyInterpolation.LINEAR>" and math.isfinite(value), (interpolation, value)
            self.keys[frame.value] = value

        def at(self, frame):
            if not self.keys:
                return self.without_keys
            before = max((k for k in self.keys if k <= frame), default=min(self.keys))
            after = min((k for k in self.keys if k >= frame), default=max(self.keys))
            u = (frame - before) / (after - before) if after != before else 0.0
            return self.keys[before] + (self.keys[after] - self.keys[before]) * u

    class _Section:
        def __init__(self, channels):
            self.channels, self.range, self.camera = channels, None, None

        def set_range(self, start, end):
            self.range = (start, end)

        def get_all_channels(self):
            return self.channels

        def set_camera_binding_id(self, binding):
            self.camera = binding

    class _Track:
        channels = ()

        def __init__(self):
            self.path, self.section = None, None

        def add_section(self):
            self.section = _Section([_Channel(v) for v in self.channels])
            return self.section

        def set_property_name_and_path(self, name, path):
            self.path = path

    class MovieSceneSkeletalAnimationTrack(_Track):
        class _Acting(_Section):
            params = _Struct(animation=None)

            def get_editor_property(self, key):
                return _Struct(**getattr(self, key).fields)

            def set_editor_property(self, key, value):
                setattr(self, key, value)

        def add_section(self):
            self.section = self._Acting([])
            return self.section

        def play(self, actor, _v, frame):
            figure, anim = actor.skeletal_mesh_component, self.section.params.fields["animation"]
            seconds, last = anim.get_play_length(), self.section.range[1] / 30
            figure.anim, figure.moment = anim, frame / 30 if last <= seconds + 1e-4 else math.fmod(frame / 30, seconds)

    class MovieScene3DTransformTrack(_Track):
        channels = (0.0,) * 6 + (1.0,) * 3

        def play(self, actor, v, _frame):
            actor.loc, actor.rot, actor.scale = tuple(v[:3]), (v[4], v[5], v[3]), tuple(v[6:])

    class MovieSceneFloatTrack(_Track):
        channels = (0.0,)

        def play(self, lens, v, _frame):
            if self.path == "CurrentFocalLength":
                lens.current_focal_length = v[0]
            else:
                assert self.path == "FocusSettings.ManualFocusDistance", self.path
                lens.focus_settings.manual_focus_distance = v[0]

    class MovieSceneCameraCutTrack(_Track):
        pass

    class _Binding:
        def __init__(self, bound):
            self.bound, self.tracks = bound, []

        def add_track(self, cls):
            self.tracks.append(cls())
            return self.tracks[-1]

    class LevelSequence(_Asset):
        def __init__(self, path):
            super().__init__(path)
            self.bindings, self.cuts = [], []

        def set_display_rate(self, rate):
            assert rate.fps == 30

        def set_playback_start(self, frame):
            assert frame == 0

        def set_playback_end(self, frame):
            self.end = frame

        def add_possessable(self, bound):
            assert bound not in [b.bound for b in self.bindings], "bound twice"
            self.bindings.append(_Binding(bound))
            return self.bindings[-1]

        def add_track(self, cls):
            self.cuts.append(cls())
            return self.cuts[-1]

        def make_binding_id(self, binding, space):
            return binding

    class LevelSequenceFactoryNew:
        pass

    class MovieSceneSequencePlaybackSettings:
        pass

    class MovieSceneSequencePlaybackParams:
        def set_editor_property(self, key, value):
            setattr(self, key, value)

    class LevelSequencePlayer:
        def __init__(self, sequence):
            self.sequence = sequence

        @staticmethod
        def create_level_sequence_player(world, sequence, settings):
            return LevelSequencePlayer(sequence), None

        def set_playback_position(self, at):
            frame = at.frame.frame_number.value
            for binding in self.sequence.bindings:
                for track in binding.tracks:
                    assert track.section.range == (0, self.sequence.end)
                    track.play(binding.bound, [c.at(frame) for c in track.section.channels], frame)

    def add(asset):
        store[package_of(asset.path)] = asset
        return asset

    corners = [(x, y, z) for x in (-50.0, 50.0) for y in (-50.0, 50.0) for z in (-50.0, 50.0)]
    add(StaticMesh(CUBE_MESH, corners, [], []))
    add(StaticMesh("/Engine/BasicShapes/Cylinder.Cylinder", corners, [], []))
    add(MaterialInterface(PLAIN_MATERIAL))
    add(_Asset(f"{m.GRAY_SKY}.{m.GRAY_SKY.rsplit('/', 1)[-1]}"))

    class EditorAssetLibrary:
        @staticmethod
        def does_asset_exist(path):
            return package_of(path) in store

        @staticmethod
        def load_asset(path):
            return store.get(package_of(path))

        @staticmethod
        def delete_asset(path):
            return store.pop(package_of(path), None) is not None

        @staticmethod
        def list_assets(folder, recursive=True, include_folder=False):
            root = folder.rstrip("/") + "/"
            return [store[k].path for k in sorted(store) if k.startswith(root) and (recursive or "/" not in k[len(root):])]

        @staticmethod
        def does_directory_exist(folder):
            root = folder.rstrip("/") + "/"
            return any(k.startswith(root) for k in store)

        @staticmethod
        def delete_directory(folder):
            root = folder.rstrip("/") + "/"
            for k in [k for k in store if k.startswith(root)]:
                del store[k]
            return True

        @staticmethod
        def save_loaded_asset(asset):
            return True

    class AssetImportTask:
        def __init__(self):
            object.__setattr__(self, "props", {"imported_object_paths": []})

        def __setattr__(self, key, value):
            self.props[key] = value

        def __getattr__(self, key):
            props = object.__getattribute__(self, "props")
            if key in props:
                return props[key]
            raise AttributeError(key)

        def set_editor_property(self, key, value):
            self.props[key] = value

        def get_editor_property(self, key):
            return self.props.get(key)

    def default_parents(alpha):
        name = f"MI_Default_{alpha.title()}"
        return [f"/InterchangeAssets/gltf/MaterialInstances/{name}.{name}", "/InterchangeAssets/gltf/M_Default.M_Default"]

    add(MaterialInstanceConstant(default_parents("MASK")[0], default_parents("MASK")[1:]))

    def interchange(task):
        path, folder = task.props["filename"], task.props["destination_path"].rstrip("/")
        u.IMPORTS.append({"file": path, "folder": folder, "existed": os.path.isfile(path)})
        if fail_import is not None and fail_import(path, folder):
            return
        stem, ext = os.path.splitext(os.path.basename(path))
        ext = ext.lower().lstrip(".")
        made = []
        if ext == "obj":
            name = task.props.get("destination_name") or stem
            (_object, (pts, tris, nrm)), = sim.obj(path)
            if f"{folder}/{name}" not in store:
                made.append(add(StaticMesh(f"{folder}/{name}.{name}", pts, tris, nrm)))
        else:
            with open(path, "rb") as fh:
                data = fh.read()
            doc, _buffers = m.gltf_document(data, ext)
            looks = []
            for i, mat in enumerate(doc.get("materials") or []):
                name = mat.get("name") or f"Material_{i}"
                alpha, at = mat.get("alphaMode") or "OPAQUE", f"{folder}/{stem}/Materials/{name}.{name}"
                if "KHR_materials_unlit" in (mat.get("extensions") or {}):
                    looks.append(add(MaterialInstanceConstant(at, UNLIT_PARENTS)))
                elif substrate:
                    looks.append(add(MaterialInstanceConstant(at, ["/InterchangeAssets/gltf/Substrate/M_GLTF.M_GLTF"], alpha)))
                else:
                    looks.append(add(MaterialInstanceConstant(at, default_parents(alpha))))
            made += looks
            if doc.get("skins"):
                made += [add(SkeletalMesh(f"{folder}/{stem}/SkeletalMeshes/{stem}.{stem}", looks)),
                         add(AnimSequence(f"{folder}/{stem}/SkeletalMeshes/{stem}_Anim.{stem}_Anim", data))]
            else:
                meshes = sim.gltf(data, ext)
                parts = {}
                for node in doc.get("nodes") or []:
                    if "mesh" in node:
                        parts[node.get("name")] = doc["meshes"][node["mesh"]].get("primitives") or []
                for node_name, (pts, tris, nrm) in meshes:
                    name = stem if len(meshes) == 1 else node_name
                    prims = parts.get(node_name) or []
                    if f"{folder}/{stem}/StaticMeshes/{name}" not in store:
                        made.append(add(StaticMesh(f"{folder}/{stem}/StaticMeshes/{name}.{name}", pts, tris, nrm,
                                                   any("COLOR_0" in p["attributes"] for p in prims),
                                                   [looks[p["material"]] for p in prims if "material" in p])))
            for i, image in enumerate(doc.get("images") or []):
                name, view = image.get("name") or f"T_{stem}_{i}", doc["bufferViews"][image["bufferView"]]
                pixels = _buffers[view["buffer"]][view.get("byteOffset", 0):][:view["byteLength"]]
                made.append(add(Texture2D(f"{folder}/{stem}/Textures/{name}.{name}", pixels)))
        task.props["imported_object_paths"] = [a.path for a in made]

    class _AssetTools:
        def import_asset_tasks(self, tasks):
            for task in tasks:
                interchange(task)

        def create_asset(self, name, folder, cls, factory):
            return add(cls(f"{folder}/{name}.{name}"))

    class AssetToolsHelpers:
        @staticmethod
        def get_asset_tools():
            return _AssetTools()

    class ProceduralMeshLibrary:
        @staticmethod
        def get_section_from_static_mesh(mesh, lod, section):
            return [Vector(*p) for p in mesh.points], list(mesh.tris), [Vector(*n) for n in mesh.normals], [], []

    class StaticMeshEditorSubsystem:
        def has_vertex_colors(self, mesh):
            return bool(mesh.colours)

        def get_nanite_settings(self, mesh):
            return _Struct(enabled=mesh.nanite)

        def set_nanite_settings(self, mesh, settings, apply_changes):
            mesh.nanite = settings.fields["enabled"]

    class _Component:
        def __init__(self, owner):
            self.owner, self.props = owner, {}

        def set_editor_property(self, key, value):
            self.props[key] = value

        def get_editor_property(self, key):
            return self.props[key]

    class LightComponent(_Component):
        pass

    class AudioComponent(_Component):
        pass

    class _Known(_Component):
        """A component that takes only what the real one was seen to take (UE 5.8, 2026-12-31)."""
        known = ()

        def set_editor_property(self, key, value):
            if fail_light is not None and fail_light(self.owner.label, key):
                raise RuntimeError(f"{key} not taken")
            assert key in self.known, f"{type(self).__name__} has no {key}"
            super().set_editor_property(key, value)

    class DirectionalLightComponent(_Known):
        known = ("mobility", "intensity", "use_temperature", "temperature", "light_color", "cast_shadows", "atmosphere_sun_light")

    class SkyLightComponent(_Known):
        known = ("mobility", "source_type", "cubemap", "real_time_capture", "intensity", "light_color", "lower_hemisphere_is_black", "lower_hemisphere_color")

    class SkyAtmosphereComponent(_Known):
        known = ("mie_scattering_scale", "mie_absorption_scale", "mie_anisotropy", "mie_exponential_distribution", "ground_albedo", "sky_luminance_factor")

        def get_atmosphere_transmitance_on_ground_at_planet_top(self, sun):
            up = -sun.owner.rot[0]
            haze, km = (self.props[k] for k in ("mie_scattering_scale", "mie_exponential_distribution"))
            return LinearColor(*(m.sun_through_air(up, haze, km) if up > 0 else (0.0, 0.0, 0.0)))

    class _MeshComponent(_Component):
        def __init__(self, owner):
            super().__init__(owner)
            self.static_mesh, self.visible, self.material = None, True, None
            self.props["affect_dynamic_indirect_lighting"] = True

        def set_editor_property(self, key, value):
            assert key in self.props, key
            super().set_editor_property(key, value)

        def set_material(self, slot, material):
            assert slot == 0 and isinstance(material, MaterialInterface)
            self.material = material

        def get_material(self, slot):
            return self.material

        def set_static_mesh(self, mesh):
            self.static_mesh = mesh

        def set_mobility(self, mobility):
            pass

        def set_visibility(self, visible, propagate=False):
            if fail_visibility is not None and fail_visibility(self.owner.label):
                raise RuntimeError("set_visibility failed")
            self.visible = bool(visible)

        def is_visible(self):
            return self.visible

    class _Figure(_Component):
        """A SkeletalMeshComponent: an animation at one moment, at first the one it was told to hold."""
        def __init__(self, owner):
            super().__init__(owner)
            self.mesh, self.mode, self.anim, self.moment = None, None, None, 0.0

        def set_skinned_asset_and_update(self, mesh):
            assert isinstance(mesh, SkeletalMesh)
            self.mesh = mesh

        def set_animation_mode(self, mode):
            self.mode = mode

        def get_socket_location(self, name):
            assert self.mesh and self.mode == "<AnimationMode.ANIMATION_SINGLE_NODE>"
            anim = self.anim or self.props["animation_data"].fields["anim_to_play"]
            x, y, z = anim.acting.joint(name, self.moment)
            return Vector(*self.owner.world((100 * x, 100 * z, 100 * y)))  # as Interchange lays a figure out (measured 2026-12-31)

    class _Class:
        def __init__(self, name):
            self.name = name

        def get_name(self):
            return self.name

    class _Settings:
        pass

    class _Actor:
        def __init__(self, loc, rot):
            self.loc, self.rot, self.scale = (loc.x, loc.y, loc.z), (rot.pitch, rot.yaw, rot.roll), (1.0, 1.0, 1.0)
            self.label, self.folder, self.tags, self.alive, self.parent = "", "", [], True, None
            self.static_mesh_component, self.skeletal_mesh_component = _MeshComponent(self), _Figure(self)
            self.components = {LightComponent: LightComponent(self), AudioComponent: AudioComponent(self)}

        def set_actor_label(self, label):
            self.label = str(label)

        def get_actor_label(self):
            return self.label

        def set_folder_path(self, folder):
            self.folder = str(folder)

        def get_folder_path(self):
            return self.folder

        def set_editor_property(self, key, value):
            if key != "tags":
                raise RuntimeError(f"no property {key}")
            self.tags = [str(t) for t in value]

        def get_editor_property(self, key):
            if key != "tags":
                raise RuntimeError(f"no property {key}")
            return [Name(t) for t in self.tags]

        def set_actor_scale3d(self, v):
            self.scale = (v.x, v.y, v.z)

        def set_actor_rotation(self, rot, teleport):
            self.rot = (rot.pitch, rot.yaw, rot.roll)

        def get_actor_location(self):
            return Vector(*self.loc)

        def get_actor_rotation(self):
            return Rotator(pitch=self.rot[0], yaw=self.rot[1], roll=self.rot[2])

        def get_actor_scale3d(self):
            return Vector(*self.scale)

        def get_class(self):
            return _Class(type(self).__name__)

        def get_component_by_class(self, cls):
            return self.components.get(cls)

        def attach_to_actor(self, parent, socket, location_rule, rotation_rule, scale_rule, weld):
            if fail_attach is not None and fail_attach(self.label):
                raise RuntimeError("attach failed")
            self.parent = parent

        def get_attach_parent_actor(self):
            return self.parent

        def world(self, point):
            """A point of the actor's own space in the level (FRotationMatrix rows, this file's own oracle)."""
            f, r, up = ue_rotation_matrix(*self.rot)
            a, b, d = (s * v for s, v in zip(self.scale, point))
            return [self.loc[k] + f[k] * a + r[k] * b + up[k] * d for k in range(3)]

        def get_actor_bounds(self, only_colliding):
            """The world box of the mesh's local box placed by the actor."""
            mesh = self.static_mesh_component.static_mesh
            if mesh is None or not mesh.points:
                return Vector(*self.loc), Vector()
            lo = [min(p[k] for p in mesh.points) for k in range(3)]
            hi = [max(p[k] for p in mesh.points) for k in range(3)]
            pts = [self.world(c) for c in itertools.product(*zip(lo, hi))]
            mn = [min(p[k] for p in pts) for k in range(3)]
            mx = [max(p[k] for p in pts) for k in range(3)]
            return Vector(*[(mn[k] + mx[k]) / 2 for k in range(3)]), Vector(*[(mx[k] - mn[k]) / 2 for k in range(3)])

    class StaticMeshActor(_Actor):
        pass

    class SkeletalMeshActor(_Actor):
        pass

    class SpotLight(_Actor):
        pass

    class PointLight(_Actor):
        pass

    class RectLight(_Actor):
        pass

    class AmbientSound(_Actor):
        pass

    class DirectionalLight(_Actor):
        def __init__(self, loc, rot):
            super().__init__(loc, rot)
            self.components = {DirectionalLightComponent: DirectionalLightComponent(self)}

    class SkyLight(_Actor):
        def __init__(self, loc, rot):
            super().__init__(loc, rot)
            self.components = {SkyLightComponent: SkyLightComponent(self)}

    class SkyAtmosphere(_Actor):
        def __init__(self, loc, rot):
            super().__init__(loc, rot)
            self.components = {SkyAtmosphereComponent: SkyAtmosphereComponent(self)}

    class PostProcessVolume(_Actor):
        """Its look is a struct: Python changes a copy."""
        def __init__(self, loc, rot):
            super().__init__(loc, rot)
            known = ("auto_exposure_method", "auto_exposure_bias", "auto_exposure_apply_physical_camera_exposure", "temperature_type", "white_temp")
            self.own = {"unbound": False, "settings": _Struct(**{k: None for k in known}, **{f"override_{k}": False for k in known})}

        def get_editor_property(self, key):
            if key not in self.own:
                return super().get_editor_property(key)
            return _Struct(**self.own[key].fields) if key == "settings" else self.own[key]

        def set_editor_property(self, key, value):
            if key in self.own:
                self.own[key] = value
            else:
                super().set_editor_property(key, value)

    class CineCameraActor(_Actor):
        def __init__(self, loc, rot):
            super().__init__(loc, rot)
            self.cine = _Settings()
            self.cine.filmback, self.cine.focus_settings = _Settings(), _Settings()
            self.cine.current_focal_length = self.cine.current_aperture = 0.0

        def get_cine_camera_component(self):
            return self.cine

    class EditorActorSubsystem:
        def spawn_actor_from_class(self, cls, loc, rot):
            actor = cls(loc, rot)
            live.append(actor)
            return actor

        def destroy_actor(self, actor):
            actor.alive = False
            return True

        def get_all_level_actors(self):
            return [a for a in live if a.alive]

    class UnrealEditorSubsystem:
        def get_editor_world(self):
            return None

    class LevelEditorSubsystem:
        def load_level(self, path):
            return True

        def new_level(self, path):
            add(_Asset(f"{path}.{path.rsplit('/', 1)[-1]}"))
            return True

        def save_current_level(self):
            return True

    subsystems = {}

    def get_editor_subsystem(cls):
        if cls is StaticMeshEditorSubsystem:
            return None  # as in the headless commandlet (P0, 2026-12-10); the importer then makes one directly
        return subsystems.setdefault(cls, cls())

    class MaterialInstanceConstantFactoryNew:
        pass

    class MaterialFactoryNew:
        pass

    for value in (Color, DirectionalLight, DirectionalLightComponent, SkyLight, SkyLightComponent, SkyAtmosphere, SkyAtmosphereComponent, PostProcessVolume,
                  MaterialInstanceConstantFactoryNew, Material, MaterialFactoryNew, CustomInput, MaterialExpressionCustom, MaterialExpressionCameraVectorWS,
                  MaterialExpressionTextureObjectParameter, MaterialExpressionVectorParameter, MaterialExpressionMultiply, Vector, Rotator, Name, LinearColor, Paths, StaticMesh, SkeletalMesh, AnimSequence, SingleAnimationPlayData, Texture2D, MaterialInterface, MaterialInstanceConstant,
                  MaterialEditingLibrary, LevelSequence, LevelSequenceFactoryNew, EditorAssetLibrary, AssetImportTask, AssetToolsHelpers,
                  ProceduralMeshLibrary, StaticMeshEditorSubsystem, LightComponent, AudioComponent, StaticMeshActor, SkeletalMeshActor, SpotLight,
                  PointLight, RectLight, AmbientSound, CineCameraActor, EditorActorSubsystem, LevelEditorSubsystem, UnrealEditorSubsystem,
                  FrameNumber, FrameTime, FrameRate, MovieScene3DTransformTrack, MovieSceneFloatTrack, MovieSceneCameraCutTrack,
                  MovieSceneSkeletalAnimationTrack, MovieSceneSequencePlaybackSettings, MovieSceneSequencePlaybackParams, LevelSequencePlayer):
        setattr(u, value.__name__, value)
    for name in ("AnimationMode", "AttachmentRule", "BlendMode", "ComponentMobility", "LightUnits", "CameraFocusMethod", "MovieSceneKeyInterpolation",
                 "MovieSceneObjectBindingSpace", "MovieScenePositionType", "UpdatePositionMethod", "SkyLightSourceType", "AutoExposureMethod", "TemperatureMethod",
                 "TextureAddress", "TextureMipGenSettings", "TextureCompressionSettings", "PropertyAccessChangeNotifyMode", "MaterialShadingModel",
                 "CustomMaterialOutputType", "MaterialProperty"):
        setattr(u, name, _Enum(name))
    u.get_editor_subsystem, u.load_asset = get_editor_subsystem, EditorAssetLibrary.load_asset
    u.log_warning = u.LOG.append
    return u


def load_in(fake, *path):
    """Runs a file of the repository whose `import unreal` finds `fake`."""
    saved = sys.modules.get("unreal")
    sys.modules["unreal"] = fake
    try:
        spec = importlib.util.spec_from_file_location("in_fake_unreal", os.path.join(REPO_ROOT, *path))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    finally:
        if saved is None:
            sys.modules.pop("unreal", None)
        else:
            sys.modules["unreal"] = saved
    return mod


def load_importer_in(fake):
    """A second copy of import_setview with IN_UNREAL True; the copy every other test uses (m) is untouched."""
    mod = load_in(fake, "Content", "Python", "import_setview.py")
    assert mod.IN_UNREAL and mod.unreal is fake and not m.IN_UNREAL
    return mod


def fake_project(tmp, sim, name, **failures):
    """An empty Unreal project of the fake: its `unreal`, the importer in it, and its Saved folder."""
    saved = os.path.join(tmp, name, "Saved") + os.sep
    fake = make_fake_unreal(saved, sim, **failures)
    return fake, load_importer_in(fake), saved


def import_file(ue, saved, path):
    """The report of an import and of playing what it made; its temp files are gone."""
    report_path = os.path.join(saved, "SetViewTemp", "import_report.json")
    if os.path.exists(report_path):
        os.remove(report_path)
    with contextlib.redirect_stdout(io.StringIO()):
        assert ue.import_scene_to_unreal_from_file(path, verbose=False) is True, path
    load_in(ue.unreal, "test", "unreal-play.py").add_played()
    with open(report_path, encoding="utf-8") as fh:
        report = json.load(fh)
    left = [os.path.join(d, f) for d, _s, fs in os.walk(os.path.join(saved, "SetViewTemp")) for f in fs if f != "import_report.json"]
    assert not left, f"{os.path.basename(path)}: temp files left behind: {left}"
    return report


def run_real_import_tests(tmp, pkgs, older, sample_json):
    """
    The real import_scene_to_unreal, UeOps and the ue_* helpers in a second copy of the importer,
    against make_fake_unreal (review ROB-4; the glue tests above re-implement steps 2b to 4): the
    sample scene and its two packages that npm run verify:unreal imports, and a package from before the set and the people
    were in it, pass check() in one project, one after the other (models imported by the GLB
    package, reused by the PLY package; each import replacing the last), and injected failures
    show the wiring of the failure paths: a set or a person that does not import, the steps
    fallback sized by the catalog (ctx dims_by_asset), a model imported but not placed (no actor
    left behind), a Photo original imported but not shown, and a package whose manifest cannot be
    read.
    """
    print("\n--- The real import_scene_to_unreal against a fake `unreal` module ---")
    if not pkgs:
        print("  (node not found: skipped)")
        return
    chk = load_checker()
    sim = SimUnreal(tmp)
    project = functools.partial(fake_project, tmp, sim)

    fake, ue, saved = project("fake-unreal")
    runs = []
    for path in (sample_json, pkgs["glb"], pkgs["ply"], older["glb"]):
        scene = m.load_scene_file(path)
        report = import_file(ue, saved, path)
        res = chk.check(scene, report, path if m.is_scene_package(path) else None)
        assert not res.fails, (os.path.basename(path), res.fails)
        runs.append((report, res.checked))
    (rj, nj), (rg, ng), (rp, np_), (ro, no) = runs
    boxes = ["proxy", "proxy", "proxy", "steps"]
    assert rj["photo"] is None and rj["scan"]["visible"] is True and [p["kind"] for p in rj["props"]] == boxes
    assert all([p["kind"] for p in r["props"]] == ["set"] * 4 + ["model"] * 3 and r["counts"]["people"] == 3 and r["counts"]["setThings"] == 10
               for r in (rg, rp)), "furniture from the set, uploads by themselves, three people and a plain figure"
    assert ro["set"] is None and ro["counts"]["people"] == 0 and [p["kind"] for p in ro["props"]] == boxes + ["model"] * 3
    assert rg["photo"]["route"] == "glb" and rp["photo"]["route"] == "ply" and rp["photo"]["vertexColors"] is True
    assert all(r["importedThisRun"] for r in rg["models"].values()) and not any(r["importedThisRun"] for r in rp["models"].values()), \
        "the GLB package imports the models, the PLY package (same project, same bytes) reuses them"
    assert rg["counts"]["removedFromPreviousImport"] > 0 and rp["counts"]["removedFromPreviousImport"] > 0, "a re-import replaces the last one"
    _fake, ue, saved = project("fake-unreal-classic", substrate=False)
    classic = import_file(ue, saved, pkgs["glb"])
    fails = chk.check(m.load_scene_file(pkgs["glb"]), classic, pkgs["glb"]).fails
    assert not fails and not any("Substrate" in str(classic["models"][k]["materialParents"]) for k in classic["models"]), ("a project without Substrate", fails)
    alive = [a for a in fake.ACTORS if a.alive]
    safe = rj["safeName"]
    assert alive and all(f"SetView:{safe}" in a.tags and a.folder == f"SetView/{safe}" for a in alive), "every actor tagged and in the scene's folder"
    assert all(i["existed"] for i in fake.IMPORTS) and not any(os.path.exists(i["file"]) for i in fake.IMPORTS), "temp files written, then removed"
    print(f"  [ok] the real importer in a fake Unreal: the JSON scene, both packages and one from before the set and the people were in it "
          f"pass check() ({nj}, {ng}, {np_} and {no} values), in a project without Substrate, too; models imported once and reused; "
          f"each import replaced the last; temp files removed")

    # The sequence: what moves has tracks, what stays has none, and each way of playing it wrong is caught.
    json_scene = m.load_scene_file(sample_json)
    assert {k: v > 0 for k, v in rj["sequenceKeyCounts"].items()} == {
        "CAM A": False, "CAM B": True, "CAM C": True, "CAM D": True,  # B: only its focus goes with Actor 1
        "Actor 1 (Director)": True, "Actor 2 (Lead)": False, "Actor 3 (On the floor)": False}, rj["sequenceKeyCounts"]
    keys, frames = rj["sequenceKeyCounts"]["Actor 1 (Director)"], rj["endFrame"] + 1
    assert keys < frames, f"a walk in a straight line takes few keys, not one a frame: {keys} for {frames} frames"

    def moving(r, i):
        return r["played"][3]["spawned"][i]  # frame 75, all of them under way

    for edit, needle in (
        (lambda r: moving(r, 4).update(scale=[1.0, 1.0, 1.0]), "actor Actor 1 (Director) at frame 75: size"),
        (lambda r: moving(r, 4)["loc"].__setitem__(1, 0.0), "actor Actor 1 (Director) at frame 75: location"),
        (lambda r: moving(r, 2).update(focalLengthMm=35.0), "camera CAM C at frame 75: focal length"),
        (lambda r: moving(r, 1).update(focusCm=110.0), "camera CAM B at frame 75: focus"),
        (lambda r: moving(r, 3)["rot"].update(yaw=0.0), "camera CAM D at frame 75 forward"),
        (lambda r: r.update(endFrame=100), "last frame of the sequence"),
    ):
        r = copy.deepcopy(rj)
        edit(r)
        fails = chk.check(json_scene, r).fails
        assert any(needle in f for f in fails), f"{needle!r} not caught: {fails}"
    print(f"  [ok] the sequence played: walk, zoom, focus pull and pan as SetView has them; a straight walk takes {keys} keys for {frames} frames; "
          "a lost size, place, zoom, focus, aim or length is caught")

    # The light around the set, its floor and the picture's exposure.
    def part(r, i):
        return r["surroundings"]["things"][i]

    assert [t["label"] for t in rj["surroundings"]["things"]] == ["SetView Bounce", "SetView Exposure"]
    assert [t["label"] for t in rg["surroundings"]["things"]] == ["SetView Sun", "SetView Air", "SetView Sky Light", "SetView Exposure"]
    assert part(rp, 0)["label"] == "SetView Moon"
    by_day, by_night = m.load_scene_file(pkgs["glb"]), m.load_scene_file(pkgs["ply"])
    for good, of, package, edit, needle in (
        (rj, json_scene, None, lambda r: part(r, 0)["settings"].update(intensity=1.0), "SetView Bounce: intensity"),
        (rj, json_scene, None, lambda r: part(r, 0)["settings"].update(light_color=[255, 255, 255]), "SetView Bounce: light_color[2]"),
        (rj, json_scene, None, lambda r: part(r, 0)["settings"].update(cubemap="None"), "SetView Bounce: cubemap"),
        (rj, json_scene, None, lambda r: part(r, 1).update(applies=False), "SetView Exposure: holds in the whole level"),
        (rj, json_scene, None, lambda r: part(r, 1)["settings"].update(auto_exposure_method="<AutoExposureMethod.AEM_HISTOGRAM: 0>"), "SetView Exposure: auto_exposure_method"),
        (rj, json_scene, None, lambda r: part(r, 1)["settings"].update(white_temp=6500.0), "SetView Exposure: white_temp"),
        (rj, json_scene, None, lambda r: r["surroundings"]["floor"].clear(), "floors"),
        (rj, json_scene, None, lambda r: r["surroundings"]["floor"][0]["loc"].__setitem__(2, -50.0), "SetView Floor: location"),
        (rj, json_scene, None, lambda r: r["surroundings"]["floor"][0].update(color=[0.5, 0.5, 0.5]), "SetView Floor: color"),
        (rj, json_scene, None, lambda r: r["lights"][0].update(reachCm=1000.0), "light Key Spot Light reach"),
        (rj, json_scene, None, lambda r: r["lights"][0].update(mobility="<ComponentMobility.STATIONARY: 1>"), "light Key Spot Light needs no light build"),
        (rj, json_scene, None, lambda r: r["spawned"][4].update(color=None), "actor Actor 1 (Director): color"),
        (rj, json_scene, None, lambda r: r["walls"]["walls"][0].update(color=[0.1, 0.1, 0.1]), "wall Back Wall color"),
        (rj, json_scene, None, lambda r: r.update(surroundings=None), "the light around the set is reported"),
        (rg, by_day, "glb", lambda r: part(r, 0)["rot"].update(yaw=part(r, 0)["rot"]["yaw"] + 180), "SetView Sun forward"),
        (rg, by_day, "glb", lambda r: part(r, 0)["settings"].update(cast_shadows=False), "SetView Sun: cast_shadows"),
        (rg, by_day, "glb", lambda r: r["surroundings"].update(sunOnGround=[c / 2 for c in r["surroundings"]["sunOnGround"]]), "as much sun on what faces it"),
        (rg, by_day, "glb", lambda r: r["surroundings"]["floor"].pop(), "floors"),
        (rp, by_night, "ply", lambda r: part(r, 2)["settings"].update(real_time_capture=False), "SetView Sky Light: real_time_capture"),
    ):
        r = copy.deepcopy(good)
        edit(r)
        fails = chk.check(of, r, package and pkgs[package]).fails
        assert any(needle in f for f in fails), f"{needle!r} not caught: {fails}"

    # What Unreal does not take costs a warning, and nothing half done stays: the rest is there.
    fake, ue, saved = project("fake-unreal-no-air", fail_light=lambda label, key: label == "SetView Air" and key == "mie_anisotropy")
    report = import_file(ue, saved, pkgs["glb"])
    assert report["warnings"] == [m.WARN_SURROUNDINGS.format(label="SetView Air", error="RuntimeError: mie_anisotropy not taken")], report["warnings"]
    assert [t["label"] for t in report["surroundings"]["things"]] == ["SetView Sun", "SetView Sky Light", "SetView Exposure"]
    assert report["surroundings"]["sunOnGround"] is None and not [a for a in fake.ACTORS if a.alive and a.label == "SetView Air"]
    fake, ue, saved = project("fake-unreal-no-color")
    fake.MaterialEditingLibrary.set_material_instance_parent = lambda *a: 1 / 0
    report = import_file(ue, saved, sample_json)
    assert len(report["warnings"]) == 1 + 3 + 8 + 3 and all("could not be colored (ZeroDivisionError" in w for w in report["warnings"]), report["warnings"]
    fails = chk.check(json_scene, dict(report, warnings=[])).fails
    assert fails and all("color" in f for f in fails), fails

    # Without it, as somebody with a lit level of their own wants it.
    fake, ue, saved = project("fake-unreal-unlit")
    ue.INCLUDE_SURROUNDINGS = False
    report = import_file(ue, saved, sample_json)
    assert report["surroundings"] is None and not [a.label for a in fake.ACTORS if a.alive and a.label.startswith("SetView ")]

    # The sun alone, for the level that is open: what it has is set right, what it lacks is added, all else stays.
    fake, ue, saved = project("fake-unreal-sun")
    level = fake.get_editor_subsystem(fake.EditorActorSubsystem)
    own = {}
    for cls, label in ((fake.DirectionalLight, "My sun"), (fake.PostProcessVolume, "My look"), (fake.StaticMeshActor, "My street")):
        own[label] = level.spawn_actor_from_class(cls, fake.Vector(1, 2, 3), fake.Rotator(roll=0, pitch=-45, yaw=0))
        own[label].set_actor_label(label)
    indoors = copy.deepcopy(by_day)
    indoors["solar"]["outdoors"] = False
    for _ in range(2):  # twice: the second time everything is there
        assert ue.light_open_level(indoors) is True
        there = {a.label: a for a in fake.ACTORS if a.alive}
        assert sorted(there) == ["My look", "My street", "My sun", "SetView Air", "SetView Exposure", "SetView Sky Light"], sorted(there)
    want = m.surroundings(by_day)["things"]
    assert close(own["My sun"].rot, want[0]["rot"], 1e-9) and own["My sun"].loc == (1, 2, 3)
    assert own["My sun"].get_component_by_class(fake.DirectionalLightComponent).get_editor_property("intensity") == want[0]["settings"]["intensity"]
    assert own["My look"].get_editor_property("unbound") is False and "the sun 33 degrees high" in fake.LOG[-1] and "white is" in fake.LOG[-1]
    print("  [ok] the light around the set: sun, moon, sky, bounce, floor and exposure; 19 ways of getting them wrong are caught; what Unreal does not take "
          "costs a warning and leaves nothing half done; a level of one's own gets the sun alone")

    # The set and the people: what an import could get wrong about them is caught.
    glb_scene, idx = m.load_scene_file(pkgs["glb"]), m.read_package_index(pkgs["glb"])
    walls, doors, props, dressing, _leds = ([i for i, t in enumerate(idx["set"]["things"]) if t["what"] == what] for what in m.SET_THINGS)
    steps = next(i for i in props if idx["set"]["things"][i]["mesh"] == "steps_16")
    assert (len(walls), len(doors), len(props), len(dressing)) == (3, 1, 4, 2)

    def thing(r, i):
        return r["set"]["things"][i]

    def holds_still(r):
        for moment in r["played"]:
            moment["spawned"][4]["joints"] = r["played"][0]["spawned"][4]["joints"]

    def mirrored(r):
        for moment in r["played"]:
            joints = moment["spawned"][5]["joints"]
            joints.update(LeftHand=joints["RightHand"], RightHand=joints["LeftHand"])

    for edit, needle in (
        (holds_still, "actor Actor 1 (Director) at frame 75: LeftFoot"),
        (mirrored, "actor Actor 2 (Lead) at frame 0: LeftHand"),
        (lambda r: r["spawned"][6]["person"]["joints"]["Head"].__setitem__(2, 180.0), "actor Actor 3 (On the floor): Head[2]"),
        (lambda r: r["spawned"][4].update(scale=[1.0, 1.0, 1.1]), "actor Actor 1 (Director) scale[2]"),
        (lambda r: r["spawned"][4]["person"].update(seconds=10.0), "actor Actor 1 (Director): acts to the end of the sequence's last frame"),
        (lambda r: r["played"][-1]["spawned"][4].update(joints=r["played"][0]["spawned"][4]["joints"]), "actor Actor 1 (Director) at frame 300: Head"),
        (lambda r: r["spawned"][5]["person"].update(cutOut=[]), "actor Actor 2 (Lead): hair is cut out"),
        (lambda r: r["spawned"][7].update({"class": "SkeletalMeshActor"}), "actor Actor 4 (Stand-in): class"),
        (lambda r: thing(r, doors[0]).update(on=None), "door Back Wall door of the set: hangs on"),
        (lambda r: thing(r, walls[0])["stats"]["centroid"].__setitem__(1, 5.0), "wall Back Wall of the set centroid"),
        (lambda r: thing(r, walls[0]).update(nanite=True), "wall Back Wall of the set: Unreal draws every triangle, and its glass as glass"),
        (lambda r: thing(r, steps)["rot"].update(yaw=thing(r, steps)["rot"]["yaw"] + 180), "prop Steps of the set forward"),
        (lambda r: thing(r, dressing[1])["scale"].reverse(), "dressing Dressing lamp_banker of the set scale"),
        (lambda r: thing(r, props[0]).update(vertexColors=False), "prop Director's Chair of the set: keeps its colours"),
        (lambda r: r["set"]["things"].pop(), "things of the set"),
        (lambda r: r["props"][5]["actors"][1].update(nanite=True), "is drawn as glass (no Nanite)"),
    ):
        r = copy.deepcopy(rg)
        edit(r)
        fails = chk.check(glb_scene, r, pkgs["glb"]).fails
        assert any(needle in f for f in fails), f"{needle!r} not caught: {fails}"

    def models_named(name, change):
        return with_models(pkgs["glb"], os.path.join(tmp, f"{name}.setviewpkg"), change)

    # The set does not import, or a door of it cannot be hung: nothing of it stays in the level, boxes
    # stand for all of it as in a package without a set, and one warning says so. The people are there.
    no_set = models_named("no-set", lambda models: models[1:])
    for name, failure, warning in (
        ("import", {"fail_import": lambda path, folder: folder.endswith("/Set")}, m.WARN_SET_IMPORT_FAILED.format(entry="models/set.glb", error="no StaticMesh")),
        ("place", {"fail_attach": lambda label: label == "Back Wall door"}, m.WARN_SET_PLACE_FAILED.format(entry="models/set.glb", error="RuntimeError: attach failed")),
    ):
        fake, ue, saved = project(f"fake-unreal-set-{name}", **failure)
        report = import_file(ue, saved, pkgs["glb"])
        assert report["warnings"] == [warning] and report["set"]["imported"] is False and not report["set"]["things"], (name, report["warnings"])
        assert not [a.label for a in fake.ACTORS if a.alive and "/Set/" in getattr(a.static_mesh_component.static_mesh, "path", "")], f"{name}: parts of the set stay"
        fails = chk.check(m.load_scene_file(no_set), dict(report, set=None, warnings=[]), no_set).fails
        assert not fails and report["counts"]["people"] == 3, (name, fails)

    # One person does not import: a cylinder stands for them, the others act.
    fake, ue, saved = project("fake-unreal-person", fail_import=lambda path, folder: path.endswith("Actor_2_Lead.glb"))
    report = import_file(ue, saved, pkgs["glb"])
    assert report["warnings"] == [m.WARN_PERSON_IMPORT_FAILED.format(name="Actor 2 (Lead)", entry="models/actor-2.glb",
                                                                     error="no SkeletalMesh with an animation, only nothing")], report["warnings"]
    without_her = models_named("no-lead", lambda models: [i for i in models if i.get("actorId") != "act-2"])
    fails = chk.check(m.load_scene_file(without_her), dict(report, warnings=[]), without_her).fails
    assert not fails and report["counts"]["people"] == 2, fails

    # A manifest that says too little: what it says of the set and of a person cannot be used, which costs a warning each.
    def damaged(models):
        del models[0]["things"][4]["mesh"]
        models[1]["path"], models[2]["scale"] = "models/actor-9.glb", 0
        return models
    bad = models_named("damaged-models", damaged)
    fake, ue, saved = project("fake-unreal-damaged")
    report = import_file(ue, saved, bad)
    assert report["warnings"] == [
        m.WARN_SET_PROBLEM.format(entry="models/set.glb", problem="the manifest lists something without a kind, an id or a mesh"),
        m.WARN_PERSON_PROBLEM.format(name="Actor 1 (Director)", entry="models/actor-9.glb", problem="not in the package"),
        m.WARN_PERSON_PROBLEM.format(name="Actor 2 (Lead)", entry="models/actor-2.glb", problem="the manifest does not say how tall")], report["warnings"]
    res = chk.check(m.load_scene_file(bad), report, bad)
    assert not res.fails and report["counts"]["people"] == 1, res.fails
    print("  [ok] the set and the people: 16 ways of getting them wrong are caught, from a hand on the wrong side to glass that is not; "
          "when the set or a person cannot be used, boxes or a cylinder stand there, nothing half done stays, and a warning says why")

    # The steps' import fails and their catalog size is not the kit's: the box takes the catalog's.
    scene = m.load_scene_file(sample_json)
    scene["propDimensionsM"]["steps_16"] = {"width": 1.1, "height": 0.6, "depth": 0.75}
    spath = os.path.join(tmp, "steps-catalog.setview.json")
    with open(spath, "w", encoding="utf-8") as fh:
        json.dump(scene, fh)
    fake, ue, saved = project("fake-unreal-steps", fail_import=lambda path, folder: "/Kit/" in folder)
    report = import_file(ue, saved, spath)
    steps_prop = next(p for p in scene["props"] if p["id"] == "prop-4")
    got = next(e for e in report["props"] if e["id"] == "prop-4")
    _l, _r, catalog_scale, _s = m.prop_proxy_transform(steps_prop, scene["propDimensionsM"])
    kit = m.steps_kit_piece("steps_16")
    _l, _r, kit_scale, _s = m.prop_proxy_transform(steps_prop, {}, {"width": kit["widthM"], "height": kit["heightM"], "depth": kit["depthM"]})
    assert got["kind"] == "proxy" and got["fallback"] == "unreal-import-failed: no StaticMesh", got
    assert close(got["scale"], catalog_scale, 1e-9) and not close(got["scale"], kit_scale, 1e-3), (got["scale"], catalog_scale, kit_scale)
    assert report["kit"]["steps_16"] == {"mesh": None, "blocks": 2, "error": "no StaticMesh"}, report["kit"]
    assert report["warnings"] == [m.WARN_STEPS_IMPORT_FAILED.format(name="Steps", kit="steps_16", error="no StaticMesh")], report["warnings"]
    fails = chk.check(scene, report).fails
    assert sorted(f.split(":")[0] for f in fails) == ["importer warnings", "prop Steps kind", "proxy props in counts", "steps props in counts"], fails

    # A model imported, then its second actor fails to attach: nothing of it stays in the level
    # (UeOps.spawn_mesh_actor removes the actor it could not finish), and the warning says so.
    fake, ue, saved = project("fake-unreal-attach", fail_attach=lambda label: label == "Sample upload / Post")
    report = import_file(ue, saved, pkgs["glb"])
    error = "RuntimeError: attach failed"
    p5 = next(e for e in report["props"] if e["id"] == "prop-5")
    entry = m.model_info(m.read_package_index(pkgs["glb"]), SAMPLE_GLB_KEY)["entry"]
    assert p5["kind"] == "proxy" and p5["fallback"] == f"unreal-place-failed: {error}", p5
    assert report["warnings"] == [m.WARN_MODEL_PLACE_FAILED.format(name="Sample upload", key=SAMPLE_GLB_KEY, entry=entry, error=error,
                                                                   shape="sized box")], report["warnings"]
    rec = report["models"][SAMPLE_GLB_KEY]
    assert rec["error"] is None and rec["importedThisRun"] is True and len(rec["meshes"]) == 2, rec
    assert next(e for e in report["props"] if e["id"] == "prop-6")["kind"] == "model", "the other prop of the key still shows the model"
    alive = [a for a in fake.ACTORS if a.alive]
    assert not [a for a in alive if a.label == "Sample upload / Post"], "the actor that failed to attach stays in the level"
    assert [a.static_mesh_component.static_mesh.path for a in alive if a.label == "Sample upload"] == [CUBE_MESH], "only the box is left of prop-5"

    # The Photo original imported, then its actor cannot be shown: imported False with the folder and
    # meshes kept, WARN_PHOTO_PLACE_FAILED, the scan visible; check() names only those.
    fake, ue, saved = project("fake-unreal-photo", fail_visibility=lambda label: label.startswith("Photo_"))
    report = import_file(ue, saved, pkgs["glb"])
    photo, error = report["photo"], "RuntimeError: set_visibility failed"
    folder = f"/Game/SetView/{report['safeName']}/Photo"
    assert photo["imported"] is False and photo["error"] == error and photo["folder"] == folder and not photo["actors"], photo
    assert photo["meshes"] and all(p.startswith(folder + "/") for p in photo["meshes"]), photo["meshes"]
    assert report["warnings"] == [m.WARN_PHOTO_PLACE_FAILED.format(entry=photo["entry"], error=error)], report["warnings"]
    assert report["scan"]["visible"] is True and not [a for a in fake.ACTORS if a.alive and a.label.startswith("Photo_")]
    fails = chk.check(m.load_scene_file(pkgs["glb"]), report, pkgs["glb"]).fails
    assert len(fails) == 3 and all(f.startswith(("photo imported (error", "photo imported in counts", "importer warnings")) for f in fails), fails

    # A package whose manifest.json is not JSON imports with one warning (review ROB-1): the scan,
    # the models and the original are found by bundle.ts's path rules.
    bad = repackage(pkgs["glb"], os.path.join(tmp, "broken-manifest.setviewpkg"), {"manifest.json": b'{"items": [ not json'})
    fake, ue, saved = project("fake-unreal-manifest")
    report = import_file(ue, saved, bad)
    problem = m.read_package_index(bad)["problem"]
    assert problem and report["warnings"] == [m.WARN_PACKAGE_INDEX.format(problem=problem)], report["warnings"]
    res = chk.check(m.load_scene_file(bad), report, bad)
    assert not res.fails and report["scan"]["imported"] and report["photo"]["imported"] and report["counts"]["propModels"] == 3, res.fails
    print("  [ok] injected failures through the real importer: a failed steps import gives a box of the catalog size; a model "
          "that imports but cannot attach leaves no actor and says it was not placed; a Photo original that imports but cannot "
          "be shown keeps its assets and the scan; a damaged manifest.json is one warning (check() passes)")


def run_led_tests(tmp, pkgs):
    """
    A stage with LED walls of every kind, turned, one dimmer than the others: with a picture whose
    sides are odd, and with the sky. The walls show it right for every camera, their light is a light
    of its own, and where the package has no models of them, dark boxes stand there.
    """
    print("\n--- LED walls: what they show, their light, and dark boxes without a package ---")
    if not pkgs:
        print("  (node not found: skipped)")
        return
    chk = load_checker()
    project = functools.partial(fake_project, tmp, SimUnreal(tmp))

    def fails_of(report, path):
        return chk.check(m.load_scene_file(path), report, path).fails

    def changed(name, path, change):
        return with_models(path, os.path.join(tmp, f"led-{name}.setviewpkg"), lambda models: change(models[0]) or models)

    fake, ue, saved = project("led-stage")
    home, reports = "/Game/SetView/Unreal_Handoff_Verification_Scene", {}
    for kind in ("sky", "picture", "picture"):  # twice: the second import replaces the first
        reports[kind] = report = import_file(ue, saved, pkgs[kind])
        assert not fails_of(report, pkgs[kind]) and not report["warnings"], (kind, fails_of(report, pkgs[kind]), report["warnings"])
        assert report["safeName"] == home.rsplit("/", 1)[-1] and report["counts"]["ledWalls"] == report["counts"]["setThings"] == 4 and not report["ledBoxes"]
        assert "LED walls" in report["surroundings"]["text"] and "4 LED walls" in fake.LOG[-1], report["surroundings"]["text"]
        made = {p[len(home):].split(".")[0]: a for p, a in ((a.path, a) for a in fake.STORE.values()) if "/LED/" in p or "/Textures/" in p}
        assert sorted(made) == ["/LED/LED_Wall", "/LED/LED_Wall_1", "/LED/LED_Wall_2", "/LED/LED_Wall_3", f"/Set/set/Textures/led_{kind}"], sorted(made)
        assert made[f"/Set/set/Textures/led_{kind}"].built == 1, "six settings, but Unreal makes the picture anew once"
        assert next(n for n in made["/LED/LED_Wall"].nodes if "code" in n.props).props["code"] == m.LED_WALL_CODE

    def wall(r, i=0):
        return r["set"]["things"][i]["led"]["shows"]

    def light(r):
        return next(t for t in r["surroundings"]["things"] if t["label"] == "SetView LED Light")
    assert [round(wall(reports["picture"], i)["light"][1] / wall(reports["picture"])["light"][1], 6) for i in range(4)] == [1, 0.6, 0.8, 1]
    ways = [
        (lambda r: wall(r).update(turn=wall(r)["turn"][::-1]), "where the middle of the picture is"),
        (lambda r: wall(r)["span"].__setitem__(1, 0.0), "how far the picture reaches[1]"),
        (lambda r: wall(r, 1).update(light=wall(r, 0)["light"]), "led LED wild wall of the set: brightness"),
        (lambda r: wall(r).update(light=[1.0, 1.0, 1.0]), "led LED curved perimeter of the set: brightness"),
        (lambda r: wall(r).update(size=[256, 128]), "the picture is whole"),
        (lambda r: wall(r).update(picture=f"{home}/Set/set/Textures/other.other"), "of the set: picture"),
        (lambda r: wall(r).update(virtual_texture_streaming=True), "virtual_texture_streaming"),
        (lambda r: wall(r).update(srgb=False), "srgb"),
        (lambda r: wall(r).update(address_x="<TextureAddress.TA_WRAP: 0>"), "address_x is TA_CLAMP"),
        (lambda r: wall(r).update(mip_gen_settings="<TextureMipGenSettings.TMGS_NO_MIPMAPS: 1>"), "mip_gen_settings"),
        (lambda r: wall(r).update(compression_settings="<TextureCompressionSettings.TC_DEFAULT: 0>"), "compression_settings"),
        (lambda r: wall(r).update(shading="<MaterialShadingModel.MSM_DEFAULT_LIT: 1>"), "glows and takes no light"),
        (lambda r: wall(r).update(parent=f"{home}/Set/set/Materials/led_picture.led_picture"), "of the set: material"),
        (lambda r: r["set"]["things"][2]["led"].update(shows=None), "led LED ceiling canopy of the set: shows"),
        (lambda r: r["set"]["things"][3]["led"].update(lumen=True), "Lumen does not add it"),
        (lambda r: r["set"]["things"][3].update(led={"error": "RuntimeError: gone"}), "led LED floor panel of the set: read back"),
        (lambda r: light(r)["rot"].update(yaw=light(r)["rot"]["yaw"] + 180), "SetView LED Light forward"),
        (lambda r: light(r)["settings"].update(light_color=[255, 255, 255]), "SetView LED Light: light_color[1]"),
        (lambda r: light(r)["settings"].update(cast_shadows=True), "SetView LED Light: cast_shadows"),
        (lambda r: r["surroundings"]["things"].remove(light(r)), "lights around the set"),
        (lambda r: r["counts"].update(ledWalls=5), "LED walls in counts"),
    ]
    for edit, needle in ways:
        r = copy.deepcopy(reports["picture"])
        edit(r)
        fails = fails_of(r, pkgs["picture"])
        assert any(needle in f for f in fails), f"{needle!r} not caught: {fails}"

    # A test grid: the walls keep the look they came with, and nothing is said about it.
    grid = changed("grid", pkgs["sky"], lambda whole: whole.update(leds={"picture": None, "light": None}))
    report = import_file(ue, saved, grid)
    assert not fails_of(report, grid) and not report["warnings"] and wall(report) is None and "LED" not in report["surroundings"]["text"], report["warnings"]
    assert not [p for p in fake.STORE if "/LED/" in p], "what the walls showed before is gone"

    # Outdoors nobody sees the light of LED walls beside the sun; the picture is as bright as the day.
    scene = json.loads(m.read_package_bytes(pkgs["sky"], "scene.json"))
    scene["solar"].update(enabled=True, outdoors=True, timeOfDayHours=12.0)
    noon = repackage(pkgs["sky"], os.path.join(tmp, "led-noon.setviewpkg"), {"scene.json": json.dumps(scene).encode()})
    report = import_file(ue, saved, noon)
    assert not fails_of(report, noon) and not [t for t in report["surroundings"]["things"] if "LED" in t["label"]], fails_of(report, noon)
    assert wall(report)["light"][1] > 5 * wall(reports["sky"])["light"][1]

    # Without the models dark boxes stand there, and the lamp lights the stage alone.
    bare = with_models(pkgs["picture"], os.path.join(tmp, "led-bare.setviewpkg"), lambda models: [])
    fake, ue, saved = project("led-boxes")
    report = import_file(ue, saved, bare)
    assert not fails_of(report, bare) and not report["warnings"] and report["counts"]["ledWalls"] == 4 and "LED" not in report["surroundings"]["text"], fails_of(report, bare)
    assert [b["id"] for b in report["ledBoxes"]].count("led-curved_perimeter") == 11 and len(report["ledBoxes"]) == 14
    more = [
        (lambda r: r["ledBoxes"].pop(), "dark LED walls"),
        (lambda r: r["ledBoxes"][0]["rot"].update(yaw=r["ledBoxes"][0]["rot"]["yaw"] + 180), "dark LED wall LED curved perimeter_1 forward"),
        (lambda r: r["ledBoxes"][12]["loc"].__setitem__(2, 0.0), "dark LED wall LED ceiling canopy_1 location"),
        (lambda r: r["ledBoxes"][13].update(color=[1.0, 1.0, 1.0]), "dark LED wall LED floor panel_1: color"),
    ]
    for edit, needle in more:
        r = copy.deepcopy(report)
        edit(r)
        assert any(needle in f for f in fails_of(r, bare)), f"{needle!r} not caught: {fails_of(r, bare)}"
    # So it is, too, when Unreal does not take the file: dark walls throw no light.
    fake, ue, saved = project("led-no-set", fail_import=lambda path, folder: folder.endswith("/Set"))
    report = import_file(ue, saved, pkgs["picture"])
    assert report["warnings"] == [m.WARN_SET_IMPORT_FAILED.format(entry="models/set.glb", error="no StaticMesh")], report["warnings"]
    assert not fails_of(dict(report, set=None, warnings=[]), bare), fails_of(dict(report, set=None, warnings=[]), bare)

    # What Unreal does not take leaves the walls as they came: the picture right from the middle of the stage. One warning says so.
    def lost(fake):
        listed = fake.EditorAssetLibrary.list_assets
        fake.EditorAssetLibrary.list_assets = lambda *a, **k: [p for p in listed(*a, **k) if "/Textures/" not in p]

    def refused(fake):
        fake.MaterialEditingLibrary.recompile_material = lambda material: ["error X3004: undeclared identifier"]

    def unwired(fake):
        fake.MaterialEditingLibrary.connect_material_property = lambda *a: False
    for spoil, error in ((lost, "RuntimeError: the set has no picture led_picture"), (refused, "RuntimeError: LED_Wall: error X3004: undeclared identifier"),
                         (unwired, "RuntimeError: LED_Wall could not be wired")):
        fake, ue, saved = project(f"led-{spoil.__name__}")
        spoil(fake)
        report = import_file(ue, saved, pkgs["picture"])
        assert report["warnings"] == [m.WARN_LED_LOOK.format(error=error)] and report["set"]["imported"] is True, report["warnings"]
        assert [m._mesh_asset_name(p) for p in report["set"]["things"][0]["led"]["materials"]] == ["led_picture", "led_cabinet"], report["set"]["things"][0]
        fails = fails_of(dict(report, warnings=[]), pkgs["picture"])
        assert len([f for f in fails if "shows" in f]) == 4 and len(fails) == 4 + (spoil is lost), fails  # the lost picture is missed, too

    # The command line says the same without Unreal.
    for path, lines in (
        (pkgs["picture"], ("[Light] a stage in the light of 1 lamp and its LED walls; white is 1000 cd/m2 at 4073 K\n", "[LED] 4 LED walls\n",
                           "[Package] set: models/set.glb (4 LED wall(s))\n", "[Package] LED walls show: led_picture, over the standing walls\n")),
        (pkgs["sky"], ("[Package] LED walls show: led_sky, all the way round\n",)),
        (grid, ("[Light] a stage in the light of 1 lamp; white", "[Package] LED walls show: a test grid\n")),
        (bare, ("[Light] a stage in the light of 1 lamp; white", "[LED] 4 LED walls -> 14 dark boxes (a .setviewpkg brings them lit)\n", "[Package] set: none")),
    ):
        with contextlib.redirect_stdout(io.StringIO()) as said:
            assert m.verify_scene_json(path) is True
        assert all(line in said.getvalue() for line in lines), (lines, said.getvalue())

    # A manifest that does not say what it must: boxes for the whole set, and a warning.
    says_nothing = "the manifest does not say what the LED walls show"
    for name, change, problem in (
        ("no-leds", lambda whole: whole.pop("leds") and None, says_nothing),
        ("no-span", lambda whole: whole["leds"]["picture"]["span"].__setitem__(2, 0), says_nothing),
        ("no-turn", lambda whole: whole["leds"]["picture"].update(turn=[0]), says_nothing),
        ("black", lambda whole: whole["leds"]["light"].update(color=[0, 0, 0]), says_nothing),
        ("no-level", lambda whole: whole["things"][1].pop("level") and None, "the manifest does not say how bright led_wall_2 is"),
    ):
        bad = changed(name, pkgs["picture"], change)
        fake, ue, saved = project(f"led-{name}")
        report = import_file(ue, saved, bad)
        assert report["warnings"] == [m.WARN_SET_PROBLEM.format(entry="models/set.glb", problem=problem)] and len(report["ledBoxes"]) == 14, (name, report["warnings"])
        assert not fails_of(report, bad), (name, fails_of(report, bad))
    print(f"  [ok] a picture and the sky on walls of every kind, each as bright as it is, with a light of their own; {len(ways) + len(more)} ways of getting "
          "them wrong are caught; a grid, daylight, dark boxes, a material that Unreal refuses and a damaged manifest each end as they should")


# --- 3. glTF ------------------------------------------------------------------------

def run_gltf_tests(pkgs):
    print("\n--- glTF: GLB chunks, bounds as three.js computes them, data URIs, the unlit rewrite ---")
    doc, binb = build_gltf([[(TRI, [0, 1, 2])]], [{"name": "Tri", "mesh": 0}])
    glb = make_glb(doc, binb)
    d2, b2 = m.parse_glb(glb)
    assert d2 == doc and b2 is not None and bytes(b2[:len(binb)]) == binb, "parse_glb round trip"
    for broken, problem in ((b"glTF\x01\0\0\0" + glb[8:], "not a GLB 2.0 file"), (b"nope" + glb[4:], "not a GLB 2.0 file")):
        try:
            m.parse_glb(broken)
            raise AssertionError(f"parse_glb accepted a file that is {problem}")
        except m.ModelFormatError as e:
            assert str(e) == problem, (str(e), problem)

    # Normalized POSITION (KHR_mesh_quantization) and morph targets, as GLTFLoader computeBounds.
    q = le_bytes("H", [0, 0, 0, 65535, 32767, 13107, 65535, 0, 0]) + b"\0\0"
    qdoc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}], "buffers": [{"byteLength": len(q)}],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 18}],
            "accessors": [{"bufferView": 0, "componentType": 5123, "normalized": True, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [65535, 32767, 13107]}],
            "extensionsUsed": ["KHR_mesh_quantization"], "extensionsRequired": ["KHR_mesh_quantization"]}
    s = 1 / 65535
    b = m.gltf_model_bounds(qdoc, [q])
    assert close(b["min"], (0.0, 0.0, 0.0), 1e-12) and close(b["max"], (65535 * s, 32767 * s, 13107 * s), 1e-12), b
    assert m.gltf_import_problem(qdoc, "glb", [len(q)]) is None, "KHR_mesh_quantization is in Unreal's allow-list"
    tri_b = le_bytes("f", [0, 0, 0, 1, 1, 1, 0, 1, 0]) + le_bytes("f", [0.0] * 9)
    mdoc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "targets": [{"POSITION": 1}, {"POSITION": 2}]}]}],
            "buffers": [{"byteLength": len(tri_b)}], "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 36}, {"buffer": 0, "byteOffset": 36, "byteLength": 36}],
            "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 1]},
                          {"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3", "min": [-0.1, 0, -0.3], "max": [0.2, 0.05, 0.1]},
                          {"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3", "min": [-0.05, -0.02, 0], "max": [0.15, 0.0, 0.25]}]}
    b = m.gltf_model_bounds(mdoc, [tri_b])
    disp = (0.2, 0.05, 0.3)  # per axis the largest |min|, |max| over the targets
    assert close(b["min"], [-d for d in disp], 1e-12) and close(b["max"], [1 + d for d in disp], 1e-12), b

    # A .gltf with two base64 data-URI buffers and no POSITION min/max: three computes the box
    # from the decoded float32 vertices (I7).
    pos = [0.1, 0.05, -0.2, 0.7, 0.05, -0.2, 0.7, 0.45, -0.2, 0.1, 0.05, 0.3]
    ind = [0, 1, 2, 0, 2, 3]
    pb, ib = le_bytes("f", pos), le_bytes("H", ind)
    gltf = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "translation": [0.05, 0, 0]}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
            "buffers": [{"byteLength": len(pb), "uri": "data:application/octet-stream;base64," + base64.b64encode(pb).decode("ascii")},
                        {"byteLength": len(ib), "uri": "data:application/octet-stream;base64," + base64.b64encode(ib).decode("ascii")}],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(pb)}, {"buffer": 1, "byteOffset": 0, "byteLength": len(ib)}],
            "accessors": [{"bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3"}, {"bufferView": 1, "componentType": 5123, "count": 6, "type": "SCALAR"}]}
    gdoc, buffers = m.gltf_document(json.dumps(gltf).encode("utf-8"), "gltf")
    assert buffers[0] == pb and buffers[1] == ib, "gltf_buffers decodes both data URIs"
    assert m.gltf_document(b"\xef\xbb\xbf" + json.dumps(gltf).encode("utf-8"), "glb")[1] == buffers, "the container is sniffed (a BOM is dropped)"
    assert m.gltf_import_problem(gdoc, "gltf", [len(x) for x in buffers]) is None
    off = m.recentre_offset(m.gltf_model_bounds(gdoc, buffers))
    assert close(off, DATA_URI_RECENTRE, 1e-12), (off, DATA_URI_RECENTRE)
    prims = m.glb_mesh_triangles(gdoc, buffers)
    assert len(prims) == 1 and list(prims[0]["triangles"]) == ind, prims
    want_pts = [(f32(pos[i]) + 0.05, f32(pos[i + 1]), f32(pos[i + 2])) for i in range(0, 12, 3)]
    assert all(close(g, w, 1e-15) for g, w in zip(prims[0]["points"], want_pts)), prims[0]["points"]
    raw, is_b64 = m.data_uri_bytes(gltf["buffers"][0]["uri"])
    assert raw == pb and is_b64
    pct = copy.deepcopy(gltf)
    pct["buffers"][1]["uri"] = "data:application/octet-stream," + "".join("%%%02x" % x for x in ib)
    raw, is_b64 = m.data_uri_bytes(pct["buffers"][1]["uri"])
    assert raw == ib and not is_b64, "a percent-encoded data URI decodes (three's fetch reads it)"
    pdoc, pbufs = m.gltf_document(json.dumps(pct).encode("utf-8"), "gltf")
    assert pbufs[1] == ib
    assert m.gltf_import_problem(pdoc, "gltf", [len(x) for x in pbufs]) == "data URI is not base64 (Unreal reads only base64 data URIs)"
    ext = copy.deepcopy(gltf)
    ext["buffers"][1]["uri"] = "indices.bin"
    edoc, ebufs = m.gltf_document(json.dumps(ext).encode("utf-8"), "gltf")
    assert ebufs[1] is None and m.gltf_import_problem(edoc, "gltf", [len(ebufs[0]), None]) == "external file reference 'indices.bin'"
    print("  [ok] parse_glb, normalized and morph-target bounds, two data-URI buffers (bounds from the vertices, recentre exact), "
          "percent-encoded and external URIs refused")

    # Animated props (plan 11.2 condition 4): Interchange makes a SkeletalMesh for a mesh node
    # whose transform (or an ancestor's) is animated, so the import predicts a sized box and a
    # warning; a morph-weight channel animates no transform and stays a static mesh.
    adoc, abin = build_gltf([[(TRI, [0, 1, 2])]], [{"name": "Root", "children": [1]}, {"name": "Tri", "mesh": 0}])
    base = len(abin)
    abin += le_bytes("f", [0.0, 1.0]) + le_bytes("f", [0.0, 0.0, 0.0, 1.0, 0.0, 0.0])
    adoc["buffers"][0]["byteLength"] = len(abin)
    adoc["bufferViews"] += [{"buffer": 0, "byteOffset": base, "byteLength": 8}, {"buffer": 0, "byteOffset": base + 8, "byteLength": 24}]
    nv, na = len(adoc["bufferViews"]), len(adoc["accessors"])
    adoc["accessors"] += [{"bufferView": nv - 2, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0.0], "max": [1.0]},
                          {"bufferView": nv - 1, "componentType": 5126, "count": 2, "type": "VEC3"}]
    assert m.gltf_import_problem(adoc, "glb", [len(abin)]) is None
    for node, path, want in ((1, "translation", "animated model (Unreal would make a SkeletalMesh)"),
                             (0, "rotation", "animated model (Unreal would make a SkeletalMesh)"),
                             (1, "weights", None)):
        d = copy.deepcopy(adoc)
        d["animations"] = [{"samplers": [{"input": na, "output": na + 1}], "channels": [{"sampler": 0, "target": {"node": node, "path": path}}]}]
        got = m.gltf_import_problem(d, "glb", [len(abin)])
        assert got == want, (node, path, got, want)
    print("  [ok] an animated mesh node or ancestor is refused (Unreal would make a SkeletalMesh); a morph-weight channel is not")

    # TRIANGLE_STRIP and TRIANGLE_FAN (review PAR-3): three expands them (BufferGeometryUtils
    # toTrianglesDrawMode) and Interchange imports them (GLTFMesh.cpp TriangleVerts), so the
    # checker's SetView geometry holds them: fan (i0, i(t+1), i(t+2)); strip (it, i(t+1), i(t+2)),
    # odd t (i(t+2), i(t+1), it). Points and lines have no triangles (three draws them, Unreal does not).
    six = [float(v) for k in range(6) for v in (k * 0.1, (k % 2) * 0.2, 0.0)]
    sdoc, sbin = build_gltf([[(six, None), (six, [5, 4, 3, 2]), (six, None), (six, [3, 0, 1, 2]), (six, None), (six[:6], None), (six, None)]],
                            [{"name": "Modes", "mesh": 0}])
    modes = [5, 5, 6, 6, 1, 5, None]
    for prim, mode in zip(sdoc["meshes"][0]["primitives"], modes):
        if mode is not None:
            prim["mode"] = mode
    got = [list(p["triangles"]) for p in m.glb_mesh_triangles(sdoc, [sbin])]
    assert got == [
        [0, 1, 2, 3, 2, 1, 2, 3, 4, 5, 4, 3],  # strip, no indices
        [5, 4, 3, 2, 3, 4],                     # strip over indices [5, 4, 3, 2]
        [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5],  # fan, no indices
        [3, 0, 1, 3, 1, 2],                     # fan over indices [3, 0, 1, 2]
        [],                                     # a strip of 2 vertices (the LINES primitive is skipped)
        [0, 1, 2, 3, 4, 5],                     # TRIANGLES (no mode)
    ], got

    def ue_triangles(mode, idx):
        """GLTFMesh.cpp FPrimitive::TriangleVerts (UE 5.8), written from the engine source."""
        out = []
        for t in range(len(idx) - 2):
            if mode == 5:
                out.append((idx[t], idx[t + 1], idx[t + 2]) if t % 2 == 0 else (idx[t + 1], idx[t], idx[t + 2]))
            else:
                out.append((idx[0], idx[t + 1], idx[t + 2]))
        return out
    for mode, idx, tris in ((5, list(range(6)), got[0]), (5, [5, 4, 3, 2], got[1]), (6, list(range(6)), got[2]), (6, [3, 0, 1, 2], got[3])):
        ours = [tuple(tris[i:i + 3]) for i in range(0, len(tris), 3)]
        theirs = ue_triangles(mode, idx)
        assert len(ours) == len(theirs) and all(q in (p, p[1:] + p[:1], p[2:] + p[:2]) for p, q in zip(ours, theirs)), \
            (mode, idx, ours, theirs, "the same faces, wound the same way, as Unreal imports them")
    print("  [ok] TRIANGLE_STRIP and TRIANGLE_FAN primitives (indexed or not) expand as three draws them, with Unreal's faces "
          "and winding; points and lines have no triangles")

    # Meshes outside the default scene (review PAR-2): three draws only scenes[scene || 0];
    # Interchange walks every scene and makes a StaticMesh per mesh node it reaches (a node
    # listed in two scenes twice). Nodes no scene reaches are not imported (Interchange makes
    # assets only for mesh instances when there are any), so they stay allowed.
    chair_table = [{"name": "Chair", "mesh": 0}, {"name": "Table", "mesh": 1, "translation": [3, 0, 0]}]
    scene_rule = "meshes outside the default scene (Unreal would import every scene)"
    for what, extra, scenes, default, want in (
        ("one scene, an unreached mesh node", [], [{"nodes": [0]}], 0, None),
        ("a second scene of its own", [], [{"name": "Main", "nodes": [0]}, {"name": "Alt", "nodes": [1]}], 0, scene_rule),
        ("scene 1 the default, a mesh in scene 0", [], [{"nodes": [0]}, {"nodes": [1]}], 1, scene_rule),
        ("a node listed in both scenes", [], [{"nodes": [0]}, {"nodes": [0]}], 0, scene_rule),
        ("a mesh under a group of the second scene", [{"name": "Group", "children": [1]}], [{"nodes": [0]}, {"nodes": [2]}], 0, scene_rule),
        ("a second scene without meshes", [{"name": "Empty"}], [{"nodes": [0]}, {"nodes": [2]}], 0, None),
    ):
        d, dbin = build_gltf([[(BOX_POS, box_tris())], [(BOX_POS, box_tris())]], chair_table + extra)
        d["scenes"], d["scene"] = scenes, default
        got = m.gltf_import_problem(d, "glb", [len(dbin)])
        assert got == want, (what, got, want)
    print("  [ok] a glTF whose second scene reaches a mesh (its own, or one of the default scene's) is refused; unreached "
          "nodes and a second scene without meshes are not")

    # The unlit copy of a Photo original: KHR_materials_unlit everywhere, a white default
    # material for primitives without one, BIN chunk untouched (plan D13).
    ldoc, lbin = build_gltf([[(TRI, [0, 1, 2]), (TRI, None)]], [{"mesh": 0}])
    ldoc["materials"] = [{"name": "Lit", "pbrMetallicRoughness": {"metallicFactor": 0}, "doubleSided": True}]
    ldoc["meshes"][0]["primitives"][0]["material"] = 0
    before = copy.deepcopy(ldoc)
    unlit = m.gltf_with_unlit_materials(ldoc)
    assert ldoc == before, "gltf_with_unlit_materials works on a copy"
    assert all("KHR_materials_unlit" in mat.get("extensions", {}) for mat in unlit["materials"]), unlit["materials"]
    assert "KHR_materials_unlit" in unlit.get("extensionsUsed", [])
    prim1 = unlit["meshes"][0]["primitives"][1]
    dflt = unlit["materials"][prim1["material"]]
    assert dflt.get("name") == "SetViewDefault" and dflt.get("pbrMetallicRoughness", {}).get("baseColorFactor", [1, 1, 1, 1]) == [1, 1, 1, 1], dflt
    assert unlit["materials"][0].get("doubleSided") is True, "doubleSided is kept"
    src_glb = make_glb(ldoc, lbin)
    dst = io.BytesIO()
    n = m.rewrite_glb_json(io.BytesIO(src_glb), dst, m.gltf_with_unlit_materials)
    out = dst.getvalue()
    assert n == len(out) and struct.unpack_from("<I", out, 8)[0] == len(out), "GLB header length"
    assert struct.unpack_from("<I", out, 12)[0] % 4 == 0, "JSON chunk padded to 4"
    rdoc, rbin = m.parse_glb(out)
    assert rbin == m.parse_glb(src_glb)[1], "the BIN chunk is copied unchanged"
    assert rdoc == unlit, "the rewritten JSON is the edited document"

    if pkgs:
        with zipfile.ZipFile(pkgs["glb"]) as zf:
            data = zf.read(f"props/{SAMPLE_GLB_KEY}.glb")
        pdoc, pbuf = m.gltf_document(data, "glb")
        b = m.gltf_model_bounds(pdoc, pbuf)
        assert close(b["min"], (0.0, 0.2, -0.35), 1e-6) and close(b["max"], (0.6, 0.8, 0.05), 1e-6), b
        assert close(m.recentre_offset(b), SAMPLE_PROP_RECENTRE, 1e-6), m.recentre_offset(b)
        prims = m.glb_mesh_triangles(pdoc, pbuf)
        assert len(prims) == 2 and all(len(p["points"]) == 24 and len(p["triangles"]) == 36 for p in prims), [(len(p["points"]), len(p["triangles"])) for p in prims]
        assert m.gltf_image_count(pdoc) == 1 and m.gltf_import_problem(pdoc, "glb", [len(x) if x is not None else None for x in pbuf]) is None
        dst = io.BytesIO()
        m.rewrite_glb_json(io.BytesIO(data), dst, m.gltf_with_unlit_materials)
        udoc, ubin = m.parse_glb(dst.getvalue())
        assert ubin == m.parse_glb(data)[1] and all("KHR_materials_unlit" in mt.get("extensions", {}) for mt in udoc["materials"])
        print("  [ok] the sample prop GLB: bounds x [0, 0.6] y [0.2, 0.8] z [-0.35, 0.05], recentre (0.3, 0.2, -0.15), "
              "2 primitives of 24 points and 36 indices, 1 image; the unlit rewrite keeps the BIN bytes")
    else:
        print("  (node not found: the sample prop GLB checks were skipped)")


# --- 4. Node transforms (plan 2f) ------------------------------------------------------

def quat_axis(axis, deg):
    h = math.radians(deg) / 2
    return [axis[0] * math.sin(h), axis[1] * math.sin(h), axis[2] * math.sin(h), math.cos(h)]


def hierarchy_doc(parent, child, child_name="Child"):
    """A two-node glTF (parent over a triangle mesh child) for the 2f composition rules."""
    doc, _ = build_gltf([[(TRI, [0, 1, 2])]], [dict(parent, name="Parent", children=[1]), dict(child, name=child_name, mesh=0)])
    return doc


def run_node_transform_tests():
    print("\n--- Node transforms: three's decompose/compose, TRS test, Interchange's composition ---")
    pos, q, s = m.mat4_decompose(IDENTITY)
    assert close(pos, (0, 0, 0), 0) and close(q, (0, 0, 0, 1), 0) and close(s, (1, 1, 1), 0), (pos, q, s)
    turn = [0.0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0.0, 0, 2, 3, 4, 1]  # Ry(90) after a translation (2, 3, 4)
    pos, q, s = m.mat4_decompose(turn)
    h = math.sqrt(0.5)
    assert close(pos, (2, 3, 4), 0) and close(q, (0, h, 0, h), 1e-15) and close(s, (1, 1, 1), 0), (pos, q, s)
    pos, q, s = m.mat4_decompose([1.0, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])  # a mirror, det < 0
    assert close(s, (-1, 1, 1), 0) and close(q, (0, 0, 1, 0), 0), (q, s)
    for diag, want_q in (((1, -1, -1), (1, 0, 0, 0)), ((-1, 1, -1), (0, 1, 0, 0)), ((-1, -1, 1), (0, 0, 1, 0)), ((1, 1, 1), (0, 0, 0, 1))):
        mat = [diag[0], 0, 0, 0, 0, diag[1], 0, 0, 0, 0, diag[2], 0, 0, 0, 0, 1]
        _p, q, s = m.mat4_decompose([float(v) for v in mat])
        assert close(q, want_q, 0) and close(s, (1, 1, 1), 0), (diag, q, s)  # each setFromRotationMatrix branch
    for mat in (turn, [1.0, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
                m.mat4_compose((0.5, -1, 2), quat_axis(unit((1, 2, 3)), 37), (1, 2, 0.5)),
                m.mat4_compose((0.5, -1, 2), quat_axis(unit((1, 2, 3)), 37), (-1, 2, 0.5))):
        back = m.mat4_compose(*m.mat4_decompose(mat))
        assert close(back, mat, 1e-12), (mat, back)
        assert m.matrix_is_trs(mat), mat
    shear = [1.0, 0, 0, 0, 0.5, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    projective = [1.0, 0, 0, 0.1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    assert not m.matrix_is_trs(shear) and not m.matrix_is_trs(projective)
    assert abs(m.mat4_determinant([2.0, 0, 0, 0, 0, 3, 0, 0, 0, 0, -1, 0, 5, 6, 7, 1]) + 6) < 1e-12
    trs_node = {"translation": [1, 2, 3], "rotation": quat_axis((0, 1, 0), 30), "scale": [1, 2, 3]}
    assert m.gltf_node_local_matrix(trs_node) == m.mat4_compose((1, 2, 3), tuple(trs_node["rotation"]), (1, 2, 3))
    assert m.gltf_node_local_matrix({"matrix": turn}) == m.mat4_compose(*m.mat4_decompose(turn))
    assert close(m.mat4_point(turn, (1, 0, 0)), (2, 3, 3), 1e-15), m.mat4_point(turn, (1, 0, 0))
    assert close(m.mat4_mul(turn, IDENTITY), turn, 0)

    doc = hierarchy_doc({}, {"rotation": [0, 0, 0, 2]}, child_name="Bad")
    assert m.gltf_import_problem(doc, "glb", [36 + 12]) == "node Bad rotation is not a unit quaternion"
    doc = hierarchy_doc({"matrix": shear}, {})
    assert m.gltf_import_problem(doc, "glb", [48]) == "node Parent matrix has shear or projection"
    doc = hierarchy_doc({}, {"rotation": [0, 0, 0, 2]}, child_name="")
    del doc["nodes"][1]["name"]
    assert m.gltf_import_problem(doc, "glb", [48]) == "node index 1 rotation is not a unit quaternion"
    cases = [
        ("the fixture's Post (parent translation, child Ry90 S(1,2,1))", {"translation": [0.3, 0.2, -0.15]},
         {"translation": [0.2, 0.1, 0.1], "rotation": [0, 0.7071067811865476, 0, 0.7071067811865476], "scale": [1, 2, 1]}, True),
        ("math-P4's probe (parent yaw 30, child pitch -90 S(1,2,0.5))", {"translation": [1.5, 0.25, -0.5], "rotation": [0, 0.25881904510252074, 0, 0.9659258262890683]},
         {"translation": [0.1, 0.3, 0.2], "rotation": [-0.7071067811865475, 0, 0, 0.7071067811865476], "scale": [1, 2, 0.5]}, True),
        ("parent S(1,3,1) over child Rx30", {"scale": [1, 3, 1]}, {"rotation": quat_axis((1, 0, 0), 30)}, False),
        ("parent S(1,2,1) over child Rz90", {"scale": [1, 2, 1]}, {"rotation": quat_axis((0, 0, 1), 90)}, False),
        ("parent S(2,1,1) over an unrotated S(1,1,3)", {"scale": [2, 1, 1]}, {"scale": [1, 1, 3]}, True),
        ("a mirrored child under a uniform parent", {"scale": [2, 2, 2], "rotation": quat_axis((0, 1, 0), 30)}, {"scale": [-1, 1, 1]}, True),
        ("a mirrored parent over a Ry30 child", {"scale": [-1, 1, 1]}, {"rotation": quat_axis((0, 1, 0), 30)}, True),
    ]
    for label, parent, child, fine in cases:
        chain = [parent, child]
        inter, three = m.interchange_world_linear(chain), m.three_world_linear(chain)
        same = inter is not None and max(abs(inter[r][c] - three[r][c]) for r in range(3) for c in range(3)) <= 1e-6 * max(1.0, max(abs(v) for row in three for v in row))
        assert same == fine, f"{label}: Interchange and three compose {'differently' if fine else 'alike'}"
        got = m.gltf_import_problem(hierarchy_doc(parent, child), "glb", [48])
        mirrored = any(v < 0 for v in (parent.get("scale") or [1]) + (child.get("scale") or [1]))
        if not fine:
            want = "node Child combines a non-uniform scale with a rotation that Unreal composes differently"
        elif mirrored and m.MIRRORED_NODE_IS_PROBLEM:
            want = "node Child is mirrored (Unreal would show it inside out)"
        else:
            want = None
        assert got == want, f"{label}: {got!r}, want {want!r}"
    print(f"  [ok] decompose/compose (identity, a turn, a mirror, every rotation branch), TRS test (shear, projection refused), "
          f"unit rotations, and the 7 hierarchies of plan 2f classified (MIRRORED_NODE_IS_PROBLEM = {m.MIRRORED_NODE_IS_PROBLEM})")


# --- 5. OBJ and steps -------------------------------------------------------------------

def in_to_m(inches):
    return inches * 254 / 10000


def run_obj_and_steps_tests(tmp):
    print("\n--- OBJ reader (OBJLoader rules), the body-local OBJ writer, stepped steps ---")
    text = ("# comment\nv 0.2 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvn 0 0 1\nf 1/1/1 2/1/1 3/1/1 4/1/1\nf -4 -2 -1\nl 1 2\n"
            "v 5 5 5\nv 6 6 6\nl 5 6\np 5\nf 1 2 \\\n 3\n")
    geom = m.parse_obj_geometry(text)
    assert list(geom["triangles"]) == [0, 1, 2, 0, 2, 3, 0, 2, 3, 0, 1, 2], geom["triangles"]
    assert geom["positions"][0] == 0.20000000298023224 and len(geom["positions"]) == 18, geom["positions"][:3]
    assert list(geom["referenced"]) == [0, 1, 2, 3, 4, 5], geom["referenced"]
    assert list(geom["normals"]) == [0.0, 0.0, 1.0] and list(geom["corner_normals"]) == [0] * 6 + [-1] * 6, geom["corner_normals"]
    b = m.obj_model_bounds(geom)
    assert close(b["min"], (0, 0, 0), 0) and close(b["max"], (6, 6, 6), 0), b
    for bad, problem in (("v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nf 1 2 9\n", "face refers to vertex 9 that does not exist"),
                         ("v nan 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "a vertex position is not a finite number"),
                         ("v 0 0 0\nv 1 0 0\nl 1 2\n", "OBJ has no faces")):
        try:
            m.parse_obj_geometry(bad)
            raise AssertionError(f"parse_obj_geometry accepted: {problem}")
        except m.ModelFormatError as e:
            assert str(e) == problem, (str(e), problem)
    wedge = m.parse_obj_geometry(SAMPLE_WEDGE_OBJ)
    assert len(wedge["triangles"]) == 24, len(wedge["triangles"])  # 3 quads and 2 triangles
    assert close(m.recentre_offset(m.obj_model_bounds(wedge)), SAMPLE_OBJ_RECENTRE, 2e-9)
    print("  [ok] fan-triangulated quads, relative indices, v/vt/vn corners, continuation lines, l/p only in the bounds, float32 positions")

    s = m.SCALE_M_TO_CM
    assert close(m.body_local_obj_line((1.0, 2.0, 3.0)), (3 * s, 1 * s, 2 * s), 0)
    pts = [(0.2, 0.1, 0.0), (1.0, 0.1, 0.0), (1.0, 0.5, 0.0), (9.0, 9.0, 9.0)]  # the last one is not referenced
    off = SAMPLE_OBJ_RECENTRE
    path = os.path.join(tmp, "body.obj")
    assert m.write_body_local_obj(path, pts, [0, 1, 2], offset=off)
    o = read_obj_double(path)
    assert [ln for ln in o["lines"] if ln.startswith(("o ", "g "))] == ["o SetViewProp"] and o["vt"] == 1 and not o["vn"], o["lines"]
    assert len(o["v"]) == 3 and o["f"] == [[0, 1, 2]], o
    for got, p in zip(o["v"], pts):
        assert close(got, m.body_local_obj_line(sub(p, off)), 5e-7 + 1e-9), (got, p)
    assert [ln for ln in o["lines"] if ln.startswith("f ")] == ["f 1/1 2/1 3/1"], o["lines"]
    nrm = [(0.0, 0.0, 1.0)] * 4
    assert m.write_body_local_obj(path, pts, [0, 1, 2], offset=off, normals=nrm, object_name="Named")
    o = read_obj_double(path)
    assert o["o"] == ["Named"] and o["vn"] and all(close(n, (1.0, 0.0, 0.0), 1e-9) for n in o["vn"]), o["vn"]
    assert all(k >= 0 for f in o["fn"] for k in f), "every corner names its normal"
    assert m.write_body_local_obj(path, pts, [0, 1, 2, 2, 1, 0], offset=off, per_corner=True, normals=[(0.0, 1.0, 0.0)] * 6)
    o = read_obj_double(path)
    assert len(o["v"]) == 6 and o["f"] == [[0, 1, 2], [3, 4, 5]], o["f"]
    assert close(o["v"][3], m.body_local_obj_line(sub(pts[2], off)), 5e-7 + 1e-9), "per-corner vertices follow the triangle corners"
    assert all(close(n, (0.0, 0.0, 1.0), 1e-9) for n in o["vn"])
    print("  [ok] write_body_local_obj: one object, one vt, '/1' corners, lines = s (w.z, w.x, w.y) of p - offset, SetView winding, "
          "vn only when given, per-corner mode")

    rise_std = in_to_m(8)
    run_std = in_to_m(18) - rise_std
    for inches, count in ((8, 1), (16, 2), (24, 3)):
        kid = f"steps_{inches}"
        piece = m.steps_kit_piece(kid)
        h = in_to_m(inches)
        n = max(1, math.floor(h / rise_std + 0.5))
        depth = n * run_std
        width = 3 * 3048 / 10000
        assert n == count and piece["id"] == kid and piece["count"] == n, piece
        for k, want in (("widthM", width), ("heightM", h), ("depthM", depth), ("riseM", h / n), ("runM", depth / n)):
            assert abs(piece[k] - want) <= 1e-12, (kid, k, piece[k], want)
        blocks = m.steps_blocks(kid)
        assert len(blocks) == n, blocks
        for i, blk in enumerate(blocks):
            run = depth / n
            assert close(blk["min"], (-width / 2, 0.0, depth / 2 - run * (i + 1)), 1e-12), (kid, i, blk)
            assert close(blk["max"], (width / 2, (h / n) * (i + 1), depth / 2 - run * i), 1e-12), (kid, i, blk)
        path = os.path.join(tmp, f"{kid}.obj")
        assert m.write_steps_obj(path, kid)
        o = read_obj_double(path)
        assert len(o["v"]) == 24 * n and len(o["f"]) == 12 * n and o["vt"] == 1 and not o["vn"], (kid, len(o["v"]), len(o["f"]), o["vt"], len(o["vn"]))
        assert o["o"] == ["SetViewSteps"]
        mpts, mtris, mnrm = m.steps_mesh(kid)
        assert len(mpts) == 24 * n and len(mtris) == 36 * n and len(mnrm) == len(mpts)
        for i in range(0, len(mtris), 3):
            a, b2, c = mpts[mtris[i]], mpts[mtris[i + 1]], mpts[mtris[i + 2]]
            assert dot(cross(sub(b2, a), sub(c, a)), mnrm[mtris[i]]) > 0, f"{kid}: triangle {i // 3} is not CCW outward"
    for other in ("apple_box_full", "steps_32", ""):
        assert m.steps_kit_piece(other) is None and m.steps_blocks(other) == [], other
    print("  [ok] steps_8/16/24: 1/2/3 blocks of 8 in rise and 10 in run rising toward -Z; the OBJ has 24n v, 12n f, one vt and no vn")


# --- 6. PLY (plan B1, D24) ------------------------------------------------------------------

PLY_V = [(-200, -200, 0), (200, -200, 0), (200, 200, 0), (-200, 200, 0),
         (-50, 25, 75), (50, 25, 75), (50, 75, 75), (-50, 75, 75),
         (0, 0, 120.125), (10, 0, 120.5), (12, 8, 120), (5, 14, 121), (-3, 7, 119),
         (1.0e-3, -2.5e-1, 3.333333333)]
PLY_C = [((i * 37 + 11) % 256, (i * 91 + 7) % 256, (i * 53 + 200) % 256) for i in range(len(PLY_V))]
PLY_N = [(0, 0, 1 if i % 2 else -1) for i in range(len(PLY_V))]
PLY_F = [[0, 1, 2, 3], [4, 6, 5], [4, 7, 6], [8, 9, 10, 11, 12], [13, 4, 5]]
# PLYLoader keeps triangles, splits quads (a, b, d), (b, c, d) and drops other polygons.
PLY_TRIS = [0, 1, 3, 1, 2, 3, 4, 6, 5, 4, 7, 6, 13, 4, 5]


def srgb_linear(c):
    """three ColorManagement SRGBToLinear, written out independently."""
    return c * 0.0773993808 if c < 0.04045 else (c * 0.9478672986 + 0.0521327014) ** 2.4


def js_num(v):
    return str(v) if isinstance(v, int) else repr(v)


def ply_ascii(eol, order=None, color_names=None, index_name="vertex_indices"):
    props = order or ["x", "y", "z", "nx", "ny", "nz", "red", "green", "blue"]
    cn = color_names or ["red", "green", "blue"]
    name = {"x": "x", "y": "y", "z": "z", "nx": "nx", "ny": "ny", "nz": "nz", "red": cn[0], "green": cn[1], "blue": cn[2]}
    lines = ["ply", "format ascii 1.0", "comment SetView P4 probe", "obj_info synthetic", f"element vertex {len(PLY_V)}"]
    lines += [f"property {'uchar' if p in ('red', 'green', 'blue') else 'float'} {name[p]}" for p in props]
    lines += [f"element face {len(PLY_F)}", f"property list uchar int {index_name}", "element edge 1", "property int vertex1", "property int vertex2", "end_header"]
    for i, (v, c, n) in enumerate(zip(PLY_V, PLY_C, PLY_N)):
        val = {"x": v[0], "y": v[1], "z": v[2], "nx": n[0], "ny": n[1], "nz": n[2], "red": c[0], "green": c[1], "blue": c[2]}
        lines.append(" ".join("1e-3" if (p == "x" and i == 13) else js_num(val[p]) for p in props))
    lines += [" ".join(str(x) for x in [len(f)] + f) for f in PLY_F]
    lines.append("0 1")
    return (eol.join(lines) + eol).encode("ascii")


def ply_binary(little, pos_type="float", col_type="uchar", count_type="uchar", index_type="int"):
    e = "<" if little else ">"
    header = "\n".join(["ply", "format %s 1.0" % ("binary_little_endian" if little else "binary_big_endian"), "comment SetView P4 probe",
                        f"element vertex {len(PLY_V)}", f"property {pos_type} x", f"property {pos_type} y", f"property {pos_type} z",
                        f"property {col_type} red", f"property {col_type} green", f"property {col_type} blue", "property uchar alpha",
                        f"element face {len(PLY_F)}", f"property list {count_type} {index_type} vertex_indices", "end_header", ""])
    body = bytearray()
    for v, c in zip(PLY_V, PLY_C):
        body += struct.pack(e + ("d" if pos_type == "double" else "f") * 3, *[float(x) for x in v])
        body += struct.pack(e + ("H" if col_type == "ushort" else "B") * 3, *[x * 257 if col_type == "ushort" else x for x in c])
        body += b"\xff"
    for f in PLY_F:
        body += struct.pack(e + ("B" if count_type in ("uchar", "uint8") else "I"), len(f))
        body += struct.pack(e + ("i" if index_type == "int" else "I") * len(f), *f)
    return header.encode("ascii") + bytes(body)


def ply_face_colours():
    lines = ["ply", "format ascii 1.0", "element vertex 6", "property float x", "property float y", "property float z",
             "element face 2", "property list uchar int vertex_indices", "property uchar red", "property uchar green", "property uchar blue", "end_header",
             "0 0 0", "100 0 0", "100 100 0", "0 0 10", "100 100 10", "0 100 10", "3 0 1 2 255 0 0", "3 3 4 5 10 128 200"]
    return ("\n".join(lines) + "\n").encode("ascii")


def ply_variants():
    """The six PLY variants of plan 4.3 (byte for byte the files three.js was checked on:
    p4-rev/gen_ply.mjs and sampleAssets.ts samplePlyVariants)."""
    return {
        "ascii_lf": ply_ascii("\n"),
        "ascii_crlf_permuted": ply_ascii("\r\n", ["red", "z", "x", "green", "y", "blue", "nz", "ny", "nx"], ["diffuse_red", "diffuse_green", "diffuse_blue"], "vertex_index"),
        "binary_le": ply_binary(True),
        "binary_be_uint": ply_binary(False, count_type="uint8", index_type="uint32"),
        "binary_le_double_ushort": ply_binary(True, pos_type="double", col_type="ushort"),
        "face_colours": ply_face_colours(),
    }


def run_ply_tests():
    print("\n--- PLY originals: PLYLoader's reading, problems, and the GLB conversion ---")
    for name, data in ply_variants().items():
        mesh = m.read_ply_mesh(data)
        if name == "face_colours":
            want_pos = [f32(x) for x in (0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 0, 10, 100, 100, 10, 0, 100, 10)]
            want_col = [f32(srgb_linear(c / 255.0)) for c in (255, 0, 0) * 3 + (10, 128, 200) * 3]
            want_idx = None
        else:
            want_pos = [f32(float(x)) for v in PLY_V for x in v]
            mul = 257 if name == "binary_le_double_ushort" else 1
            want_col = [f32(srgb_linear(c * mul / 255.0)) for cc in PLY_C for c in cc]
            want_idx = PLY_TRIS
        assert list(mesh["positions"]) == want_pos, (name, list(mesh["positions"])[:6])
        assert mesh["colors"] is not None and close(list(mesh["colors"]), want_col, 1e-7), name
        assert (list(mesh["indices"]) if mesh["indices"] is not None else None) == want_idx, (name, mesh["indices"])
        assert mesh["vertices"] == len(want_pos) // 3 and mesh["triangles"] == (len(want_idx) // 3 if want_idx else len(want_pos) // 9), name
        pts, tris = m.ply_mesh_points(mesh)
        assert len(pts) == mesh["vertices"] and list(tris) == (want_idx or list(range(len(pts)))), name
    assert abs(m.srgb_to_linear(0.5) - srgb_linear(0.5)) < 1e-15 and m.srgb_to_linear(0.01) == srgb_linear(0.01)
    print("  [ok] 6 variants (ascii LF and CRLF with permuted and diffuse_* properties, binary LE and BE, double and ushort, face colours): "
          "float32 positions, sRGB-to-linear colours, quads split (0,1,3),(1,2,3), the pentagon dropped, an edge element read past")

    head = "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n"
    tri_body = "0 0 0\n1 0 0\n0 1 0\n"
    bin_head = (b"ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n"
                b"element face 1\nproperty list uchar int vertex_indices\nend_header\n")
    bin_body = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0) + struct.pack("<B3i", 3, 0, 1, 2)
    for data, problem in (
        (b"plx\n" + head[4:].encode() + tri_body.encode() + b"3 0 1 2\n", "not a PLY file"),
        (b"ply\nformat ascii 1.0\nproperty float x\nelement vertex 1\nend_header\n0\n", "property before any element"),
        (bin_head.replace(b"property float z", b"property float16 z"), "unknown PLY property type 'float16'"),
        (head.replace("vertex_indices", "verts").encode() + tri_body.encode() + b"3 0 1 2\n", "face element without vertex_indices"),
        (head.encode() + tri_body.encode() + b"3 0 1 9\n", "face refers to vertex 9 that does not exist"),
        (head.encode() + b"0 0 0\nnan 0 0\n0 1 0\n3 0 1 2\n", "a vertex position is not a finite number"),
        (bin_head + bin_body[:30], "PLY body shorter than its header says"),
        (bin_head + bin_body[:-6], "PLY body shorter than its header says"),
        (head.replace("element vertex 3", "element vertex 5").encode() + b"0 0 0\n1 0 0\n0 1 0\n1 1 0\n2 2 0\n5 0 1 2 3 4\n",
         "no triangle or quad faces (PLYLoader keeps only 3- and 4-sided faces)"),
    ):
        try:
            m.read_ply_mesh(data)
            raise AssertionError(f"read_ply_mesh accepted: {problem}")
        except m.ModelFormatError as e:
            assert str(e) == problem, (str(e), problem)
    print("  [ok] refused: no ply magic, property before element, unknown type, no vertex_indices, index out of range, NaN, "
          "short bodies (fixed and list elements), only pentagons")

    mesh = m.read_ply_mesh(ply_variants()["binary_le"])
    buf = io.BytesIO()
    n = m.ply_mesh_to_glb(mesh, buf)
    out = buf.getvalue()
    assert n == len(out), (n, len(out))
    doc, binb = m.parse_glb(out)
    assert len(doc["nodes"]) == 1 and len(doc["meshes"]) == 1 and len(doc["meshes"][0]["primitives"]) == 1, doc
    assert "matrix" not in doc["nodes"][0] and not doc["nodes"][0].get("translation") and not doc["nodes"][0].get("rotation")
    prim = doc["meshes"][0]["primitives"][0]
    assert set(prim["attributes"]) == {"POSITION", "COLOR_0"}, prim["attributes"]
    acc = doc["accessors"]
    pa, ca, ia = acc[prim["attributes"]["POSITION"]], acc[prim["attributes"]["COLOR_0"]], acc[prim["indices"]]
    p = list(mesh["positions"])
    assert pa["componentType"] == 5126 and pa["type"] == "VEC3" and pa["min"] == [min(p[k::3]) for k in range(3)] and pa["max"] == [max(p[k::3]) for k in range(3)]
    assert ca["componentType"] == 5126 and ca["type"] == ("VEC4" if m.PLY_COLOR_COMPONENTS == 4 else "VEC3"), ca
    assert ia["componentType"] == 5125 and ia["count"] == len(mesh["indices"]), ia
    mat = doc["materials"][prim["material"]]
    assert "KHR_materials_unlit" in mat.get("extensions", {}) and mat.get("doubleSided", False) is False, mat
    assert "KHR_materials_unlit" in doc.get("extensionsUsed", [])

    def view_bytes(a):
        bv = doc["bufferViews"][a["bufferView"]]
        start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        return bytes(binb[start:start + bv["byteLength"]])

    colors = list(mesh["colors"])
    if m.PLY_COLOR_COMPONENTS == 4:
        colors = [v for i in range(0, len(colors), 3) for v in (colors[i], colors[i + 1], colors[i + 2], 1.0)]
    assert view_bytes(pa) == le_bytes("f", p) and view_bytes(ca) == le_bytes("f", colors) and view_bytes(ia) == le_bytes("I", list(mesh["indices"]))
    gdoc, gbuf = m.gltf_document(out, "glb")
    prims = m.glb_mesh_triangles(gdoc, gbuf)
    rpts, rtris = m.ply_mesh_points(mesh)
    assert len(prims) == 1 and [tuple(q) for q in prims[0]["points"]] == [tuple(q) for q in rpts] and list(prims[0]["triangles"]) == list(rtris)
    nonidx = m.read_ply_mesh(ply_variants()["face_colours"])
    buf = io.BytesIO()
    m.ply_mesh_to_glb(nonidx, buf)
    ndoc, _nb = m.parse_glb(buf.getvalue())
    assert "indices" not in ndoc["meshes"][0]["primitives"][0], "a non-indexed PLY converts without an index"
    print(f"  [ok] ply_mesh_to_glb: one identity node, POSITION with float32 min/max, COLOR_0 x{m.PLY_COLOR_COMPONENTS}, UNSIGNED_INT indices, "
          "unlit single-sided material, BIN bytes equal the arrays, read back exactly")

    # Speed guard: a binary PLY of about 50 k faces reads in under 2 s.
    grid = 160
    verts = bytearray()
    for j in range(grid):
        for i in range(grid):
            verts += struct.pack("<3f3B", i * 0.1, 0.0, j * 0.1, i % 256, j % 256, 128)
    faces = bytearray()
    nf = 0
    for j in range(grid - 1):
        for i in range(grid - 1):
            a = j * grid + i
            faces += struct.pack("<B3i", 3, a, a + grid, a + 1) + struct.pack("<B3i", 3, a + 1, a + grid, a + grid + 1)
            nf += 2
    big = (f"ply\nformat binary_little_endian 1.0\nelement vertex {grid * grid}\nproperty float x\nproperty float y\nproperty float z\n"
           f"property uchar red\nproperty uchar green\nproperty uchar blue\nelement face {nf}\nproperty list uchar int vertex_indices\nend_header\n").encode() + bytes(verts) + bytes(faces)
    t0 = time.perf_counter()
    big_mesh = m.read_ply_mesh(big)
    took = time.perf_counter() - t0
    assert big_mesh["triangles"] == nf and took < 2.0, (big_mesh["triangles"], took)
    print(f"  [ok] a {nf}-face binary PLY reads in {took:.2f} s (under 2 s)")


# --- 7. Recipes and hand goldens (plan 2a, 2b) ------------------------------------------------

def run_recipe_tests():
    print("\n--- Placement recipes A (glTF), B (OBJ the importer writes), C (the Photo original), and their goldens ---")
    ident = {"position": {"x": 0, "y": 0, "z": 0}, "rotationY": 0, "scale": {"x": 1, "y": 1, "z": 1}}
    _l, rot_a, _s = m.gltf_prop_actor_transform(ident, (0.0, 0.0, 0.0))
    _l, rot_cube, _s, _z = m.prop_proxy_transform(ident, {})
    assert close(rot_a, (0, 90, 0), 1e-9) and close(rot_cube, (0, 180, 0), 1e-9), (rot_a, rot_cube)

    def golden(t, loc, rot, scale, what):
        gl, gr, gs = t
        assert close(gl, loc, 1e-9), (what, "loc", gl, loc)
        f1, r1, u1 = ue_rotation_matrix(*gr)
        f2, r2, u2 = ue_rotation_matrix(*rot)
        assert close(f1 + r1 + u1, f2 + r2 + u2, 1e-9), (what, "rot", gr, rot)
        assert close(gs, scale, 1e-12), (what, "scale", gs, scale)

    golden(m.gltf_prop_actor_transform(SAMPLE_PROPS["prop-5"], SAMPLE_PROP_RECENTRE), (75, 172, -20), (0, 0, 0), (1.5, 0.8, 1.0), "prop-5 (GLB)")
    golden(m.body_local_actor_transform(SAMPLE_PROPS["prop-7"]), (180, 60, 0), (0, -90, 0), (1.0, 1.0, 1.5), "prop-7 (OBJ)")
    golden(m.body_local_actor_transform(STEPS_PROP), (-290, -200, 0), (0, 0, 0), (1.0, 1.0, 1.0), "prop-4 (steps_16)")
    M = sample_photo_transform()
    golden(m.photo_actor_transform(M), (55, -10, 0), (0, 0, -90), (0.01, 0.01, 0.01), "the Photo original")
    # A floor corner of the original lands where SetView draws it (plan 2b's hand check).
    v = (145.0, 190.0, 0.0)
    want = m.sv_to_ue_location({"x": -2, "y": 0, "z": -2})
    got = m.ue_transform_point(*m.photo_actor_transform(M), m.interchange_gltf_vertex(v))
    assert close(got, want, 1e-9) and close(want, (200, -200, 0), 1e-12), (got, want)

    def world_aabb(prop, pts, c):
        w = [ue_of(oracle_prop_point(prop, p, c)) for p in pts]
        return [min(q[k] for q in w) for k in range(3)], [max(q[k] for q in w) for k in range(3)]

    box = list(itertools.product((0.0, 0.6), (0.2, 0.8), (-0.35, 0.05)))
    lo, hi = world_aabb(SAMPLE_PROPS["prop-5"], box, SAMPLE_PROP_RECENTRE)
    assert close(lo, (75, 144, 0), 1e-9) and close(hi, (165, 176, 60), 1e-9), (lo, hi)
    wedge = [(0.2, 0.1, 0), (1, 0.1, 0), (1, 0.5, 0), (0.2, 0.1, 0.5), (1, 0.1, 0.5), (1, 0.5, 0.5)]
    lo, hi = world_aabb(SAMPLE_PROPS["prop-7"], wedge, SAMPLE_OBJ_RECENTRE)
    assert close(lo, (140, 35, 0), 1e-9) and close(hi, (220, 85, 60), 1e-9), (lo, hi)
    spts, _t, _n = m.steps_mesh("steps_16")
    lo, hi = world_aabb(STEPS_PROP, spts, (0, 0, 0))
    assert close(lo, (-315.4, -245.72, 0), 1e-9) and close(hi, (-264.6, -154.28, 40.64), 1e-9), (lo, hi)
    # The low block (20.32 cm) toward +X, the tall one (40.64 cm) behind it: you climb from +X.
    for blk, want in zip(m.steps_blocks("steps_16"), ((-290, -264.6, 20.32), (-315.4, -290, 40.64))):
        lo, hi = world_aabb(STEPS_PROP, list(itertools.product(*zip(blk["min"], blk["max"]))), (0, 0, 0))
        assert close((lo[0], hi[0], hi[2]), want, 1e-9), (blk, lo, hi, want)
    print("  [ok] an unturned glTF prop is yaw 90 (the cube proxy 180); goldens: prop-5 loc (75, 172, -20) sigma (1.5, 0.8, 1), "
          "prop-7 yaw -90 sigma (1, 1, 1.5), prop-4 loc (-290, -200, 0) with its low block toward +X, the photo roll -90 sigma 0.01 loc (55, -10, 0)")

    for raw, want in ((-1, 1.0), (0.01, 0.05), (30, 20.0), (float("nan"), 1.0), (0, 1.0), ("2", 2.0), (None, 1.0), (7.5, 7.5)):
        got = m.sv_prop_scale({"scale": {"x": raw, "y": 1, "z": 1}})[0]
        assert got == want, (raw, got, want)
    rnd = random.Random(7)
    for _ in range(50):
        rot = (rnd.uniform(-89, 89), rnd.uniform(-180, 180), rnd.uniform(-180, 180))
        loc = (rnd.uniform(-500, 500), rnd.uniform(-500, 500), rnd.uniform(-500, 500))
        sc = (rnd.uniform(0.05, 20), rnd.uniform(0.05, 20), rnd.uniform(0.05, 20))
        v = (rnd.uniform(-100, 100), rnd.uniform(-100, 100), rnd.uniform(-100, 100))
        f, r, u = ue_rotation_matrix(*rot)
        want = tuple(loc[k] + f[k] * sc[0] * v[0] + r[k] * sc[1] * v[1] + u[k] * sc[2] * v[2] for k in range(3))
        assert close(m.ue_transform_point(loc, rot, sc, v), want, 1e-9), (rot, sc, v)
        assert close(m.ue_rotate_vector(rot, v), tuple(f[k] * v[0] + r[k] * v[1] + u[k] * v[2] for k in range(3)), 1e-9)
        assert close(m.ue_rotation_axes(rot)[0], f, 1e-12) and close(m.ue_rotation_axes(rot)[2], u, 1e-12)
    assert m.interchange_gltf_vertex((1.0, 2.0, 3.0)) == (100.0, 300.0, 200.0) and m.interchange_obj_vertex((1.0, 2.0, 3.0)) == (1.0, -2.0, 3.0)
    for bad in ([1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], [-1.0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
                mat_mul(uniform(0.01), [1, 0, 0, 0, 0.3, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])):
        try:
            m.photo_actor_transform(bad)
            raise AssertionError(f"photo_actor_transform accepted {bad}")
        except m.ModelFormatError as e:
            assert str(e) == "source transform is not a uniform-scale rotation", str(e)
    print("  [ok] the scale clamp (normalizePropData), ue_transform_point and ue_rotate_vector against the independent FRotationMatrix, "
          "the Interchange maps, and non-uniform, mirrored or sheared source transforms refused")


# --- 8. Simulation: recipes plus Unreal's import maps equal SetView's chain (plan 2c link 1) ---

def tol_b(sigma):
    """Plan 2d: '%.6f' cm text, |error| <= 5e-7 per coordinate, scaled by the actor."""
    return 1e-9 + 5e-7 * math.sqrt(3) * max(sigma)


def random_prop(rnd):
    return {"position": {"x": rnd.uniform(-5, 5), "y": rnd.uniform(0, 1), "z": rnd.uniform(-5, 5)},
            "rotationX": rnd.uniform(-1, 1), "rotationY": rnd.uniform(-math.pi, math.pi), "rotationZ": rnd.uniform(-1, 1),
            "scale": {"x": rnd.uniform(0.05, 20), "y": rnd.uniform(0.05, 20), "z": rnd.uniform(0.05, 20)}}


def run_simulation_tests(tmp):
    print("\n--- Simulated Interchange through the recipes equals SetView's chain (200 props, 300 source transforms) ---")
    chk = load_checker()
    rnd = random.Random(20261210)
    worst = {"A": 0.0, "B": 0.0, "Btext": 0.0, "C": 0.0, "steps": 0.0, "ply": 0.0, "chain": 0.0}
    path = os.path.join(tmp, "sim.obj")
    tris = [0, 1, 2, 2, 3, 4, 4, 5, 6, 6, 7, 0]
    for _ in range(200):
        prop = random_prop(rnd)
        pts = [(rnd.uniform(-1, 1), rnd.uniform(0, 1), rnd.uniform(-1, 1)) for _ in range(8)]
        c = (rnd.uniform(-1, 1), rnd.uniform(0, 1), rnd.uniform(-1, 1))
        sv = chk.setview_prop_points(prop, pts, c)
        for p, q in zip(pts, sv):
            worst["chain"] = max(worst["chain"], max(abs(a - b) for a, b in zip(oracle_prop_point(prop, p, c), q)))
        want = [ue_of(q) for q in sv]
        ta = m.gltf_prop_actor_transform(prop, c)
        tb = m.body_local_actor_transform(prop)
        for p, w in zip(pts, want):
            tol = 1e-9 * (1 + max(abs(x) for x in w))
            ga = m.ue_transform_point(*ta, m.interchange_gltf_vertex(p))
            gb = m.ue_transform_point(*tb, m.interchange_obj_vertex(m.body_local_obj_line(sub(p, c))))
            worst["A"] = max(worst["A"], max(abs(a - b) for a, b in zip(ga, w)) / tol)
            worst["B"] = max(worst["B"], max(abs(a - b) for a, b in zip(gb, w)) / tol)
        for per_corner in (False, True):
            assert m.write_body_local_obj(path, pts, tris, offset=c, per_corner=per_corner)
            o = read_obj_double(path)
            assert len(o["f"]) == len(tris) // 3
            for k, face in enumerate(o["f"]):
                for j, vi in enumerate(face):
                    g = m.ue_transform_point(*tb, m.interchange_obj_vertex(o["v"][vi]))
                    w = want[tris[3 * k + j]]
                    worst["Btext"] = max(worst["Btext"], max(abs(a - b) for a, b in zip(g, w)) / tol_b(tb[2]))
    assert worst["chain"] <= 1e-12, f"the checker's SetView chain differs from the independent YXZ chain by {worst['chain']}"
    for k in ("A", "B", "Btext"):
        assert worst[k] <= 1.0, f"recipe {k}: worst error / tolerance {worst[k]}"

    for kid in ("steps_8", "steps_16", "steps_24"):
        path = os.path.join(tmp, f"sim-{kid}.obj")
        assert m.write_steps_obj(path, kid)
        o = read_obj_double(path)
        mpts, mtris, _n = m.steps_mesh(kid)
        for _ in range(20):
            prop = random_prop(rnd)
            tb = m.body_local_actor_transform(prop)
            sv = chk.setview_prop_points(prop, mpts, (0.0, 0.0, 0.0))
            for k, face in enumerate(o["f"]):
                for j, vi in enumerate(face):
                    g = m.ue_transform_point(*tb, m.interchange_obj_vertex(o["v"][vi]))
                    worst["steps"] = max(worst["steps"], max(abs(a - b) for a, b in zip(g, ue_of(sv[mtris[3 * k + j]]))) / tol_b(tb[2]))
    assert worst["steps"] <= 1.0, f"steps: worst error / tolerance {worst['steps']}"

    def random_source(rnd):
        conv = rnd.choice(sorted(CONVENTIONS))
        u = rnd.choice((1.0, 0.01, 0.001))
        rec = translation(rnd.uniform(-3, 3), rnd.uniform(-1, 1), rnd.uniform(-3, 3))
        al = rigid_delta(rnd.uniform(-5, 5), rnd.uniform(-1, 1), rnd.uniform(-5, 5), rnd.uniform(-math.pi, math.pi))
        return mat_mul(al, mat_mul(rec, mat_mul(uniform(u), CONVENTIONS[conv]))), u

    for _ in range(300):
        M, u = random_source(rnd)
        t = m.photo_actor_transform(M)
        for _ in range(4):
            v = tuple(rnd.uniform(-3, 3) / u for _k in range(3))
            w = ue_of(chk.setview_photo_points(M, [v])[0])
            g = m.ue_transform_point(*t, m.interchange_gltf_vertex(v))
            worst["C"] = max(worst["C"], max(abs(a - b) for a, b in zip(g, w)) / (1e-9 * (1 + max(abs(x) for x in w))))
    assert worst["C"] <= 1.0, f"recipe C: worst error / tolerance {worst['C']}"

    mesh = m.read_ply_mesh(ply_variants()["binary_le"])
    buf = io.BytesIO()
    m.ply_mesh_to_glb(mesh, buf)
    gdoc, gbuf = m.gltf_document(buf.getvalue(), "glb")
    conv_pts = m.glb_mesh_triangles(gdoc, gbuf)[0]["points"]
    ply_pts, _t = m.ply_mesh_points(mesh)
    for _ in range(20):
        M, _u = random_source(rnd)
        t = m.photo_actor_transform(M)
        for v, p in zip(conv_pts, ply_pts):
            w = ue_of(chk.setview_photo_points(M, [p])[0])
            g = m.ue_transform_point(*t, m.interchange_gltf_vertex(v))
            worst["ply"] = max(worst["ply"], max(abs(a - b) for a, b in zip(g, w)) / (1e-9 * (1 + max(abs(x) for x in w))))
    assert worst["ply"] <= 1.0, f"PLY through the GLB conversion: worst error / tolerance {worst['ply']}"
    print("  [ok] worst error / tolerance: recipe A {A:.3f}, B unrounded {B:.3f}, B through the '%.6f' OBJ text {Btext:.3f} (tol_B), "
          "steps {steps:.3f}, C {C:.3f}, a PLY through ply_mesh_to_glb {ply:.3f}; checker chain vs independent YXZ {chain:.1e} m".format(**worst))


# --- 9. The report checker on ideal and corrupted reports -------------------------------------

def around_report(scene, scan_low_m):
    """The light around the set, its floor and the exposure, as a correct import reads them back."""
    around = m.surroundings(scene, scan_low_m)

    def back(v):
        if not isinstance(v, str):
            return list(v) if isinstance(v, tuple) else v
        return f"{v}.{v.rsplit('/', 1)[-1]}" if v.startswith("/") else f"<{v}: 1>"
    things = [{"label": t["label"], "class": t["class"], "rot": rot_d(t["rot"]), "settings": {k: back(v) for k, v in t["settings"].items()},
               **({"applies": True} if t["class"] == "PostProcessVolume" else {})} for t in around["things"]]
    air = next((t["settings"] for t in around["things"] if t["class"] == "SkyAtmosphere"), None)
    return {"outdoors": around["outdoors"], "whiteNits": around["whiteNits"], "whiteKelvin": around["whiteKelvin"], "things": things,
            "floor": [{**f, "loc": list(f["loc"]), "scale": list(f["scale"]), "color": list(f["color"])} for f in around["floor"]],
            "sunOnGround": air and list(m.sun_through_air(-around["things"][0]["rot"][0], air["mie_scattering_scale"], air["mie_exponential_distribution"]))}


def base_report(chk, scene):
    """Cameras, actors, lights, walls, the scan and its furniture as a correct import reports them."""
    spawned = []
    for c in scene["cameras"]:
        fb = m.camera_filmback(c)
        spawned.append({"label": c["name"], "class": "CineCameraActor", "loc": list(m.sv_to_ue_location(c["position"])), "rot": rot_d(m.sv_quat_to_ue_rotator(c["rotation"])),
                        "filmbackMm": [fb["sensorWidthMm"], fb["sensorHeightMm"]], "focalLengthMm": float(c["lensFocalLength"]),
                        "focusCm": m.camera_focus_cm(c, scene["actors"])})
    for a in scene["actors"]:
        loc, r = m.actor_placeholder_transform(a)
        spawned.append({"label": a["name"], "class": "StaticMeshActor", "loc": list(loc), "rot": rot_d(r), "color": list(m.linear_rgb(a["color"]))})
    lights = []
    for l in scene["lights"]:
        sp = m.light_spec(l)
        e = {"label": l["name"], "class": sp["class"], "type": sp["type"], "loc": list(sp["location"]), "rot": rot_d(sp["rotator"]),
             "intensity": sp["candela"], "intensityUnits": "<LightUnits.CANDELAS: 1>", "useTemperature": True, "kelvin": sp["kelvin"],
             "mobility": "<ComponentMobility.MOVABLE: 2>", "reachCm": sp["reachCm"]}
        if sp["class"] == "SpotLight":
            e.update({"outerConeDeg": sp["outerConeDeg"], "innerConeDeg": sp["innerConeDeg"]})
        lights.append(e)
    walls = scene["architecture"]["walls"]
    per_wall, all_boxes = [], []
    for w in walls:
        boxes = [chk.piece_aabb(*t) for t in m.wall_box_transforms(w)]
        all_boxes += boxes
        lo, hi = chk.union(boxes)
        per_wall.append({"name": w["name"], "id": w["id"], "kind": "boxes", "color": list(m.linear_rgb(w["tintHex"])),
                         "pieces": len(boxes), "openings": len(w.get("doors") or []) + len(w.get("windows") or []), "bounds": {"min": lo, "max": hi}})
    lo, hi = chk.union(all_boxes)
    meshes = m.decode_scan_data(scene["scanData"])
    placements = scene["scan"]["furniture"]
    moved = m.apply_furniture(meshes, placements)
    slo, shi = chk.scan_aabb(moved)
    sv_area = [0.0, 0.0, 0.0]
    for mesh in moved:
        pts = [tuple(mesh["positions"][i:i + 3]) for i in range(0, len(mesh["positions"]) - 2, 3)]
        sv_area = [a + b for a, b in zip(sv_area, m.vector_area(pts, list(mesh["indices"])))]
    return {
        "counts": {"cameras": len(scene["cameras"]), "actors": len(scene["actors"]), "people": 0, "lights": len(lights), "wallPieces": len(all_boxes),
                   "setThings": 0, "propsOfSet": 0, "ledWalls": 0},
        "spawned": spawned,
        "lights": lights,
        "surroundings": around_report(scene, slo[2] / 100),
        "ledBoxes": [],
        "walls": {"count": len(walls), "pieces": len(all_boxes), "openings": sum(w["openings"] for w in per_wall), "bounds": {"min": lo, "max": hi}, "walls": per_wall},
        "scan": {"imported": True, "bounds": {"min": slo, "max": shi}, "facing": {"vectorArea": [0, 0, 0], "normalSum": list(m.sv_direction_to_ue(tuple(sv_area)))}, "visible": True},
        "furniture": m.furniture_ground_truth(moved, placements),
        "warnings": [],
        "endFrame": m.sequence_seconds(scene) * m.SEQUENCE_FPS,
    }


class IdealImport:
    """An ideal import_report.json for a scene (and its package), built from the importer's
    pure helpers and SimUnreal, plus the simulated meshes so corruptions can re-place them."""

    def __init__(self, chk, sim, scene, package_path=None, photo_enabled=True):
        self.sim = sim
        self.scene = scene
        self.safe = m.sanitize_asset_name(str(scene.get("name", "SetViewScene")).strip())
        report = base_report(chk, scene)
        dims = scene.get("propDimensionsM") or {}
        idx = m.read_package_index(package_path) if package_path else None
        cache = {}
        self.meshes = {}  # model key or kit id -> [(mesh path, (pts, tris, normals))]
        props, models, kit = [], {}, {}
        for p in scene.get("props") or []:
            if p.get("visible") is False:
                continue
            plan = m.prop_import_plan(p, dims, idx, cache)
            if plan["kind"] == "steps":
                kid = plan["kitId"]
                if kid not in kit:
                    path = os.path.join(sim.tmp, f"ideal-{kid}.obj")
                    assert m.write_steps_obj(path, kid)
                    mesh_path = f"/Game/SetView/{self.safe}/Kit/{kid}/SetViewSteps.SetViewSteps"
                    kit[kid] = {"mesh": mesh_path, "blocks": m.steps_kit_piece(kid)["count"], "error": None}
                    self.meshes[kid] = [(mesh_path, mesh) for _n, mesh in sim.obj(path)]
                props.append(self.entry(p, "steps", self.meshes[kid], m.body_local_actor_transform(p)))
            elif plan["kind"] == "model":
                key, info = plan["key"], plan["model"]
                if key not in models:
                    folder = m.model_asset_folder(key, info["crc"], info["rewrite"])
                    stem = m.ascii_asset_name(key, "Model")
                    data = m.read_package_bytes(package_path, info["entry"])
                    if info["rewrite"]:
                        geom = m.parse_obj_geometry(data.decode("utf-8-sig", errors="replace"))
                        pos = geom["positions"]
                        pts = [(pos[i], pos[i + 1], pos[i + 2]) for i in range(0, len(pos), 3)]
                        path = os.path.join(sim.tmp, f"ideal-{stem}.obj")
                        assert m.write_body_local_obj(path, pts, list(geom["triangles"]), offset=tuple(info["offset"]), per_corner=True)
                        sm = [(f"{folder}/{name}.{name}", mesh) for name, mesh in sim.obj(path)]
                    else:
                        sm = [(f"{folder}/{stem}/StaticMeshes/{name}.{name}", mesh) for name, mesh in sim.gltf(data, info["fileType"])]
                    self.meshes[key] = sm
                    models[key] = {"entry": info["entry"], "fileType": info["fileType"], "crc": "%08x" % info["crc"], "folder": folder,
                                   "meshes": [pth for pth, _mesh in sm], "textures": info["images"], "materials": len(sm),
                                   "materialParents": [], "importedThisRun": True, "rewritten": bool(info["rewrite"]), "error": None}
                t = m.body_local_actor_transform(p) if info["rewrite"] else m.gltf_prop_actor_transform(p, tuple(info["offset"]))
                props.append(self.entry(p, "model", self.meshes[key], t))
            else:
                loc, r, sc, _sized = m.prop_proxy_transform(p, dims, plan.get("dims"))
                actor = {"label": p.get("name", "Prop"), "mesh": CUBE_MESH, "loc": list(loc), "rot": rot_d(r), "scale": list(sc)}
                props.append({"label": p.get("name", "Prop"), "id": p.get("id"), "assetId": p.get("assetId"), "loc": list(loc), "rot": rot_d(r),
                              "scale": list(sc), "kind": "proxy", "modelKey": p.get("customModelKey") or None, "fallback": plan.get("problem"), "color": box_color(p),
                              "actors": [actor], "stats": None, "actorBounds": None})
        report["props"] = props
        report["models"] = models
        report["kit"] = kit
        report["warnings"] = m.expected_static_warnings(scene, idx, photo_enabled)
        photo = m.photo_import_plan(scene, idx, photo_enabled)
        self.photo_plan = photo
        if photo is None:
            report["photo"] = None
        elif photo.get("problem") or photo.get("missing"):
            report["photo"] = {"entry": photo.get("entry"), "format": photo.get("format"), "route": photo.get("route"), "converted": False,
                               "transform": photo.get("transform"), "problem": photo.get("problem"), "error": None, "imported": False,
                               "unlit": False, "folder": None, "meshes": [], "textures": 0, "materialParents": [], "vertexColors": None,
                               "actors": [], "visible": False, "stats": None, "actorBounds": None}
        else:
            data = m.read_package_bytes(package_path, photo["entry"])
            if photo["route"] == "ply":
                buf = io.BytesIO()
                m.ply_mesh_to_glb(m.read_ply_mesh(data), buf)
                data = buf.getvalue()
            folder = f"/Game/SetView/{self.safe}/Photo"
            self.meshes["photo"] = [(f"{folder}/location_original/StaticMeshes/{name}.{name}", mesh) for name, mesh in sim.gltf(data, "glb")]
            visible = scene.get("locationMode") == "photo"
            report["photo"] = dict(self.placed_photo(m.photo_actor_transform(photo["transform"])), **{
                "entry": photo["entry"], "format": photo["format"], "route": photo["route"], "converted": photo["route"] == "ply",
                "transform": list(photo["transform"]), "problem": None, "error": None, "imported": True, "unlit": True, "folder": folder,
                "meshes": [pth for pth, _mesh in self.meshes["photo"]], "textures": photo["images"],
                "materialParents": [{"path": f"{folder}/location_original/Materials/Photo.Photo", "parents": list(UNLIT_PARENTS)}],
                "vertexColors": bool(photo["route"] == "ply" and photo["vertexColors"]), "visible": visible})
            report["scan"]["visible"] = not visible
        kinds = [p["kind"] for p in props]
        report["counts"].update({"props": len(props), "propModels": kinds.count("model"), "propSteps": kinds.count("steps"),
                                 "propProxies": kinds.count("proxy"),
                                 "photoImported": bool(report["photo"] and report["photo"]["imported"])})
        self.report = report

    def entry(self, p, kind, meshes, transform):
        stats, bounds = self.sim.placed([(pth, mesh) for pth, mesh in meshes], transform)
        actors = actor_entries(p.get("name", "Prop"), [pth for pth, _mesh in meshes], transform)
        return {"label": p.get("name", "Prop"), "id": p.get("id"), "assetId": p.get("assetId"), "loc": actors[0]["loc"], "rot": actors[0]["rot"],
                "scale": actors[0]["scale"], "kind": kind, "modelKey": p.get("customModelKey") or None, "fallback": None,
                "actors": actors, "stats": stats, "actorBounds": bounds}

    def replaced(self, p, kind, key, transform):
        """The prop entry as an import that placed its meshes at `transform` would report it."""
        return self.entry(p, kind, self.meshes[key], transform)

    def placed_photo(self, transform):
        stats, bounds = self.sim.placed(self.meshes["photo"], transform)
        actors = actor_entries(f"Photo_{self.safe}", [pth for pth, _mesh in self.meshes["photo"]], transform)
        return {"actors": actors, "stats": stats, "actorBounds": bounds}


def run_track_tests():
    """What the sequence's tracks are made of: nine channels a frame, and a key only where a straight line will not do."""
    print("\n--- The channels and keys of a sequence ---")
    turning = [((0.0, 0.0, 0.0), (0.0, 170.0, 0.0)), ((10.0, 0.0, 0.0), (0.0, -175.0, 0.0)), ((20.0, 0.0, 0.0), (0.0, -160.0, 0.0))]
    x, y, z, roll, pitch, yaw, sx, sy, sz = m.transform_channels(turning, (0.35, 0.35, 1.8))
    assert close(yaw, [170.0, 185.0, 200.0], 1e-9), f"on past 180, not back round the long way: {yaw}"
    assert (x, y, z, roll, pitch) == ([0.0, 10.0, 20.0], [0.0] * 3, [0.0] * 3, [0.0] * 3, [0.0] * 3), (x, y, z, roll, pitch)
    assert (sx, sy, sz) == ([0.35] * 3, [0.35] * 3, [1.8] * 3), "the size, which Unreal plays as 1 where it has no key"
    assert m.transform_channels(turning)[6] == [1.0] * 3

    values = [0.0, 1.0, 2.0, 3.0, 3.0, 3.0, 4.0, 6.0]
    keys = list(m.key_frames(values))
    assert keys == [0, 3, 5, 6, 7], keys
    wave = [math.sin(f / 9.0) * 40.0 for f in range(200)]
    keys = list(m.key_frames(wave))
    for f, v in enumerate(wave):
        a = max(k for k in keys if k <= f)
        b = min(k for k in keys if k >= f)
        played = wave[a] if a == b else wave[a] + (wave[b] - wave[a]) * (f - a) / (b - a)
        assert abs(played - v) < 1e-3, (f, played, v)
    assert list(m.key_frames([5.0] * 50))[0] == 0 and len(list(m.key_frames([5.0] * 50))) <= 2
    print("  [ok] angles go on past 180 degrees, the size has keys of its own, and straight stretches need none in between")


def run_report_checker_tests(sample_json, pkgs, tmp):
    """
    test/check-import-report.py, without Unreal: a report built from the
    importer's own helpers and the simulated import maps (what a correct import
    reads back) passes, and each of these failures is caught: a mirrored scan
    (the 2026-12-10 bug), a light moved 2 cm, faces turned inside out, a lost
    prop, an unexpected warning; for P4, a model placed with the wrong rotator,
    without the recentre, with swapped scale axes or with the wrong recipe
    (by the actor transform and, independently, by the read-back statistics);
    read-back geometry that is off while every actor transform is right (a
    model, the steps or the Photo original moved, lowered, resized, inside out,
    with inward normals or with actor bounds that miss the mesh); the steps as
    a cube; the Photo original misplaced, untextured, without vertex colours,
    shown with the scan or left out with the scan hidden; a model imported
    twice or without its texture. In a real Unreal run the actor transforms
    are compared with the importer's own recipes, so only the read-back
    statistics see a placement that differs from SetView's. The live comparison
    against Unreal is npm run verify:unreal.
    """
    chk = load_checker()
    sim = SimUnreal(tmp)
    scene = m.load_scene_file(sample_json)
    ideal = IdealImport(chk, sim, scene)
    report = ideal.report
    assert [p["kind"] for p in report["props"]] == ["proxy", "proxy", "proxy", "steps"], [p["kind"] for p in report["props"]]
    good = chk.check(scene, report)
    assert not good.fails, good.fails
    assert good.checked > 150, good.checked

    def broken(edit, sc=scene, rep=report, pkg=None):
        r = copy.deepcopy(rep)
        edit(r)
        return chk.check(sc, r, pkg).fails

    def expect(cases, sc, rep, pkg=None):
        """Each case's edit must make check() report every one of its needles (a string or a tuple of strings)."""
        for name, edit, needles in cases:
            fails = broken(edit, sc, rep, pkg)
            for needle in (needles if isinstance(needles, tuple) else (needles,)):
                assert any(needle in f for f in fails), f"{name} was not caught (looked for {needle!r}): {fails}"

    def mirror_scan(r):
        b = r["scan"]["bounds"]
        b["min"][1], b["max"][1] = -b["max"][1], -b["min"][1]

    def move_light(r):
        r["lights"][0]["loc"][0] += 2.0

    def inside_out(r):
        r["scan"]["facing"]["normalSum"] = [-v for v in r["scan"]["facing"]["normalSum"]]

    def lose_prop(r):
        r["props"].pop()
        r["counts"]["props"] -= 1

    def warn(r):
        r["warnings"].append("something went wrong")

    steps_i = 3
    steps_prop = [p for p in scene["props"] if p["id"] == "prop-4"][0]

    def steps_as_cube(r):
        loc, rot, sc, _ = m.prop_proxy_transform(steps_prop, scene["propDimensionsM"])
        r["props"][steps_i].update({"kind": "proxy", "loc": list(loc), "rot": rot_d(rot), "scale": list(sc), "color": box_color(scene["props"][steps_i]), "stats": None, "actorBounds": None})
        r["counts"]["propSteps"] -= 1
        r["counts"]["propProxies"] += 1

    def steps_reversed(r):
        r["props"][steps_i]["stats"]["windingOutward"] *= -1.0

    def steps_normals_in(r):
        r["props"][steps_i]["stats"]["normalOutward"] *= -1.0

    def steps_winding_10(r):
        r["props"][steps_i]["stats"]["windingOutward"] *= 1.1

    def scan_hidden(r):
        r["scan"]["visible"] = False

    def lens_ignored(r):
        r["spawned"][0]["filmbackMm"] = [24.89, 24.89 / (16 / 9)]

    def wrong_focal(r):
        r["spawned"][1]["focalLengthMm"] += 1

    expect((
        ("a camera framed without its lens", lens_ignored, "camera CAM A filmback"),
        ("a camera with another focal length", wrong_focal, "camera CAM B focal length"),
        ("mirrored scan", mirror_scan, "scan mesh bounds"),
        ("light moved 2 cm", move_light, "location"),
        ("faces inside out", inside_out, "scan faces point"),
        ("a prop lost", lose_prop, "prop"),
        ("an unexpected warning", warn, "importer warnings"),
        ("steps as one cube (kind proxy)", steps_as_cube, "prop Steps kind"),
        ("steps reversed winding with correct normals", steps_reversed, "steps Steps faces wound outward"),
        ("steps normals inward with correct winding", steps_normals_in, "steps Steps normals point outward"),
        ("steps winding magnitude off by 10 percent", steps_winding_10, "steps Steps windingOutward against SetView"),
        ("photo null but scan hidden", scan_hidden, "scan visible (no Photo original stands in for it)"),
    ), scene, report)
    print(f"  [ok] the JSON scene: an ideal report passes ({good.checked} values); a camera without its lens or with another focal length, a mirrored scan, a moved light, inside-out faces, "
          "a lost prop, a stray warning, steps as a cube, reversed or inward steps, a 10 percent winding error and a hidden scan are each caught")

    if not pkgs:
        print("  (node not found: the package report checks were skipped)")
        return
    for kind in ("glb", "ply"):
        pkg = pkgs[kind]
        pscene = m.load_scene_file(pkg)
        pideal = IdealImport(chk, sim, pscene, pkg)
        prep = pideal.report
        assert [p["kind"] for p in prep["props"]] == ["proxy", "proxy", "proxy", "steps", "model", "model", "model"], [p["kind"] for p in prep["props"]]
        assert prep["photo"]["imported"] and prep["photo"]["route"] == kind and prep["scan"]["visible"] is False
        pgood = chk.check(pscene, prep, pkg)
        assert not pgood.fails, pgood.fails
        assert pgood.checked > good.checked, (pgood.checked, good.checked)
        assert not [n for n in pgood.notes if "not compared" in n and "photo" not in n], pgood.notes
        props = {p["id"]: p for p in pscene["props"]}
        i5, i6, i7 = (next(i for i, e in enumerate(prep["props"]) if e["id"] == pid) for pid in ("prop-5", "prop-6", "prop-7"))
        p5 = props["prop-5"]
        off5 = tuple(m.model_info(m.read_package_index(pkg), SAMPLE_GLB_KEY)["offset"])

        def place5(transform):
            def edit(r):
                r["props"][i5] = pideal.replaced(p5, "model", SAMPLE_GLB_KEY, transform)
            return edit

        loc_a, rot_a, sc_a = m.gltf_prop_actor_transform(p5, off5)
        cube_rot = m.sv_body_rotator(m.sv_prop_quat(p5))
        M = pscene["scan"]["source"]["transform"]
        no_align = mat_mul(translation(0.25, 0, -0.5), mat_mul(uniform(0.01), CONVENTIONS["ZUP"]))

        def photo_without_align(r):
            r["photo"].update(pideal.placed_photo(m.photo_actor_transform(no_align)))

        def photo_mirrored(r):
            st = r["photo"]["stats"]
            st["bounds"]["min"][1], st["bounds"]["max"][1] = -st["bounds"]["max"][1], -st["bounds"]["min"][1]
            st["centroid"][1] = -st["centroid"][1]
            st["normalSum"][1] = -st["normalSum"][1]

        def photo_no_textures(r):
            r["photo"]["textures"] = 0

        def photo_no_colours(r):
            r["photo"]["vertexColors"] = False

        def photo_route_glb(r):
            r["photo"]["route"] = "glb"
            r["photo"]["converted"] = False

        def both_visible(r):
            r["scan"]["visible"] = True

        def photo_failed_scan_hidden(r):
            r["photo"].update({"imported": False, "error": "RuntimeError: boom", "visible": False, "actors": [], "stats": None})
            r["counts"]["photoImported"] = False

        def key_twice(r):
            for a in r["props"][i6]["actors"]:
                a["mesh"] = a["mesh"].replace("/v", "/w", 1)

        def texture_missing(r):
            r["models"][SAMPLE_GLB_KEY]["textures"] = 0

        def stray_warning(r):
            r["warnings"].append("prop 'Sample upload' (custom-model-1): Unreal did not import it")

        def wedge_rotator(r):
            p7 = props["prop-7"]
            r["props"][i7] = pideal.replaced(p7, "model", SAMPLE_OBJ_KEY, m.gltf_prop_actor_transform(p7, SAMPLE_OBJ_RECENTRE))

        # Read-back corruptions (review PAR-1): every actor transform stays at its recipe and only
        # what Unreal read back is off, the case a real run's circular transform check cannot see.
        i4 = next(i for i, e in enumerate(prep["props"]) if e["id"] == "prop-4")

        def on_prop(i, change):
            def edit(r):
                change(r["props"][i])
            return edit

        def on_photo(change):
            def edit(r):
                change(r["photo"])
            return edit

        def rb_moved(e):
            e["stats"]["centroid"][0] += 5.0

        def rb_lowered(e):
            e["stats"]["bounds"]["min"][2] -= 20.0

        def rb_area(e):
            e["stats"]["area"] *= 1.02

        def rb_inside_out(e):
            e["stats"]["windingOutward"] = -e["stats"]["windingOutward"]

        def rb_winding(e):
            e["stats"]["windingOutward"] *= 1.1

        def rb_normals_in(e):
            e["stats"]["normalOutward"] = -e["stats"]["normalOutward"]

        def rb_normal_sum(e):
            e["stats"]["normalSum"] = [-v for v in e["stats"]["normalSum"]]

        def rb_actor_bounds(e):
            e["actorBounds"]["max"][2] -= 5.0

        m5, m7 = f"model prop Sample upload ({SAMPLE_GLB_KEY})", f"model prop Sample wedge ({SAMPLE_OBJ_KEY})"
        cases = [
            # A misplaced model: the actor transform check (circular in a real run) and the statistics both see it.
            ("GLB prop with the cube rotator (stats recomputed)", place5((loc_a, cube_rot, sc_a)), (f"{m5} actor 0 forward", f"{m5} bounds")),
            ("GLB prop without the recentre (stats recomputed)", place5(m.gltf_prop_actor_transform(p5, (0.0, 0.0, 0.0))), (f"{m5} actor 0 location", f"{m5} bounds")),
            ("swapped scale axes (stats recomputed)", place5((loc_a, rot_a, (sc_a[0], sc_a[2], sc_a[1]))), (f"{m5} actor 0 scale", f"{m5} bounds")),
            ("OBJ wedge placed with recipe A (stats recomputed)", wedge_rotator, (f"{m7} actor 0", f"{m7} bounds")),
            ("prop-5 read back 5 cm off, transforms right", on_prop(i5, rb_moved), f"{m5} centroid"),
            ("prop-5 read back 20 cm low, transforms right", on_prop(i5, rb_lowered), f"{m5} bounds min"),
            ("prop-5 area 2 percent off", on_prop(i5, rb_area), f"{m5} area"),
            ("prop-5 inside out (winding negated), transforms right", on_prop(i5, rb_inside_out), f"{m5} faces wound outward"),
            ("prop-5 winding 10 percent off", on_prop(i5, rb_winding), f"{m5} windingOutward against SetView"),
            ("prop-5 normals inward", on_prop(i5, rb_normals_in), f"{m5} normals point outward"),
            ("prop-5 actor bounds miss the mesh", on_prop(i5, rb_actor_bounds), f"{m5}: Unreal actor bounds"),
            ("prop-7 (a rewritten OBJ) read back 5 cm off", on_prop(i7, rb_moved), f"{m7} centroid"),
            ("prop-7 (a rewritten OBJ) inside out", on_prop(i7, rb_inside_out), f"{m7} faces wound outward"),
            ("steps read back 20 cm low, transform right", on_prop(i4, rb_lowered), "steps Steps bounds min"),
            ("steps actor bounds miss the mesh", on_prop(i4, rb_actor_bounds), "steps Steps: Unreal actor bounds"),
            ("photo inside out (winding negated), transform right", on_photo(rb_inside_out), "photo winding has SetView's sign"),
            ("photo winding 10 percent off", on_photo(rb_winding), "photo windingOutward against SetView"),
            ("photo area 2 percent off", on_photo(rb_area), "photo area"),
            ("photo normals summed the wrong way", on_photo(rb_normal_sum), "photo faces point the way SetView has them"),
            ("photo actor bounds miss the mesh", on_photo(rb_actor_bounds), "photo: Unreal actor bounds"),
            ("photo mirrored (Y flipped)", photo_mirrored, "photo centroid"),
            ("photo without the Align yaw (stats recomputed)", photo_without_align, ("photo actor 0 forward", "photo bounds")),
            ("photo and scan both visible", both_visible, "scan hidden exactly when the Photo original stands in for it"),
            ("photo failed (imported False) but scan hidden", photo_failed_scan_hidden, "scan visible when the Photo original did not import"),
            ("a key imported twice (two mesh sets)", key_twice, "one mesh set per key"),
            ("a model texture missing", texture_missing, f"models[{SAMPLE_GLB_KEY}]: textures imported"),
            ("a stray warning", stray_warning, "importer warnings"),
        ]
        if kind == "glb" and chk.REQUIRE_TEXTURES:
            cases.append(("photo without textures", photo_no_textures, "photo textures imported"))
        if kind == "ply":
            cases.append(("photo route glb reported for a PLY original", photo_route_glb, "photo import route"))
            if chk.REQUIRE_VERTEX_COLORS:
                cases.append(("PLY photo without vertex colours", photo_no_colours, "photo keeps the PLY vertex colours"))
        expect(cases, pscene, prep, pkg)
        # The fixture photo is an open room whose outward term is negative (plan 11.2): it passed above.
        src = chk.photo_source(pkg, pideal.photo_plan)
        outward, absolute = chk.expected_outward(src)
        assert outward < 0 and abs(outward) > chk.FACING_MIN_FRACTION * absolute, (outward, absolute)
        assert abs(outward - (-5.625e6)) < 1e-3, outward  # m^3 in the original's centimetres: -5.625 m^3
        print(f"  [ok] the {kind.upper()}-original package: an ideal report passes ({pgood.checked} values, more than the JSON's {good.checked}); "
              f"{len(cases)} corruptions are each caught")
    run_derived_package_checker_tests(chk, sim, sample_json, pkgs, tmp)


def run_derived_package_checker_tests(chk, sim, sample_json, pkgs, tmp):
    """The checker on packages derived from the samples: a closed Photo original (its normal term
    is meaningful, unlike the open fixture room's), Draco-compressed uploads and original (review
    PAR-4), strip and fan uploads (review PAR-3), and a model SetView draws without triangles."""
    pkg = pkgs["glb"]
    photo_entry = f"blobs/{SAMPLE_PHOTO_BLOB}.glb"

    def case(name, report, scene, path, edit, needle):
        r = copy.deepcopy(report)
        edit(r)
        fails = chk.check(scene, r, path).fails
        assert any(needle in f for f in fails), f"{name} was not caught (looked for {needle!r}): {fails}"

    # A closed room as the Photo original: SetView's winding and normal terms are positive and
    # compared, so normals or winding turned inward are each caught.
    room = [v * 300.0 for v in BOX_POS]  # 180 x 120 x 60 cm, in the original's centimetres
    rdoc, rbin = build_gltf([[(room, box_tris())]], [{"name": "Room", "mesh": 0}])
    closed = repackage(pkg, os.path.join(tmp, "closed-photo.setviewpkg"), {photo_entry: make_glb(rdoc, rbin)})
    cscene = m.load_scene_file(closed)
    ideal = IdealImport(chk, sim, cscene, closed)
    res = chk.check(cscene, ideal.report, closed)
    assert not res.fails, res.fails
    # Its faces cancel out (a closed shape has no overall direction): that comparison alone is a note.
    photo_notes = [n for n in res.notes if n.startswith("photo:")]
    assert len(photo_notes) == 1 and "(a closed shape): their overall direction not compared" in photo_notes[0], \
        f"the winding and normal terms compared for a closed original: {res.notes}"
    outward, _abs = chk.expected_outward(chk.photo_source(closed, ideal.photo_plan))
    assert outward > 0, outward

    def photo_normals_in(r):
        r["photo"]["stats"]["normalOutward"] = -r["photo"]["stats"]["normalOutward"]

    def photo_inside_out(r):
        r["photo"]["stats"]["windingOutward"] = -r["photo"]["stats"]["windingOutward"]

    case("closed original with inward normals", ideal.report, cscene, closed, photo_normals_in, "photo normals have SetView's sign")
    case("closed original inside out", ideal.report, cscene, closed, photo_inside_out, "photo winding has SetView's sign")
    print(f"  [ok] a closed Photo original: an ideal report passes ({res.checked} values) with the winding and normal terms compared "
          "(its faces' overall direction, zero for a closed shape, is a note); inward normals and an inside-out winding are each caught")

    # Draco: Unreal and SetView decode it, the checker cannot. A correct import of a Draco upload and
    # a Draco original (the plain package's ideal report: the geometry Interchange decodes) passes,
    # with notes that only the transforms were compared (the original's used to be a mismatch).
    with zipfile.ZipFile(pkg) as zf:
        prop_glb, photo_glb = zf.read(f"props/{SAMPLE_GLB_KEY}.glb"), zf.read(photo_entry)
    draco = repackage(pkg, os.path.join(tmp, "draco.setviewpkg"),
                      {f"props/{SAMPLE_GLB_KEY}.glb": draco_flagged(prop_glb), photo_entry: draco_flagged(photo_glb)})
    dscene = m.load_scene_file(draco)
    didx = m.read_package_index(draco)
    plan = m.photo_import_plan(dscene, didx, True)
    assert plan["route"] == "glb" and plan["problem"] is None and m.expected_static_warnings(dscene, didx, True) == [], plan
    try:
        chk.photo_source(draco, plan)
        raise AssertionError("photo_source decoded a Draco original")
    except chk.StatsUnavailable:
        pass
    plain = IdealImport(chk, sim, m.load_scene_file(pkg), pkg).report
    res = chk.check(dscene, plain, draco)
    assert not res.fails, res.fails
    notes = [n for n in res.notes if "SetView-side statistics unavailable" in n]
    assert len(notes) == 3 and sum(n.startswith("photo:") for n in notes) == 1, res.notes  # prop-5, prop-6 and the photo
    print(f"  [ok] a Draco upload and a Draco Photo original: a correct import passes ({res.checked} values), transforms only, with notes")

    # Strips and fans (review PAR-3): a strip-only quad (the checker used to raise TypeError on it)
    # and a closed box with a fan lid and a strip bottom, in a package of the JSON scene.
    quad, qbin = build_gltf([[([0.0, 0.0, 0.0, 0.6, 0.0, 0.0, 0.0, 0.0, 0.4, 0.6, 0.0, 0.4], None)]], [{"name": "Strip", "mesh": 0}])
    quad["meshes"][0]["primitives"][0]["mode"] = 5
    tris = box_tris()  # 6 faces of 2 triangles: +x, -x, +y, -y, +z, -z (a, b, c), (a, c, d)
    lid = [BOX_POS[3 * i + k] for i in (tris[12], tris[13], tris[14], tris[17]) for k in range(3)]  # +y: a, b, c, d
    a, b, c, d = tris[18], tris[19], tris[20], tris[23]  # -y
    fdoc, fbin = build_gltf([[(BOX_POS, tris[:12] + tris[24:]), (lid, None), (BOX_POS, [b, c, a, d])]], [{"name": "FanBox", "mesh": 0}])
    fdoc["meshes"][0]["primitives"][1]["mode"] = 6
    fdoc["meshes"][0]["primitives"][2]["mode"] = 5
    scene = m.load_scene_file(sample_json)
    scene["props"] = scene["props"] + [
        upload_prop("prop-strip", "Strip quad", "k-strip", x=1.0, z=1.0),
        dict(upload_prop("prop-fanbox", "Fan box", "k-fanbox", x=-1.0, z=1.5), rotationY=0.7, scale={"x": 1.5, "y": 0.8, "z": 1.2}),
    ]
    sf = os.path.join(tmp, "strip-fan.setviewpkg")
    write_package(sf, scene, [prop_item("k-strip", "props/k-strip.glb", "glb"), prop_item("k-fanbox", "props/k-fanbox.glb", "glb")],
                  [("props/k-strip.glb", make_glb(quad, qbin)), ("props/k-fanbox.glb", make_glb(fdoc, fbin))])
    sscene = m.load_scene_file(sf)
    sideal = IdealImport(chk, sim, sscene, sf)
    assert [p["kind"] for p in sideal.report["props"]][-2:] == ["model", "model"], sideal.report["props"]
    res = chk.check(sscene, sideal.report, sf)
    assert not res.fails, res.fails
    assert [n for n in res.notes if "Strip quad" in n and "open shape" in n] and not [n for n in res.notes if "Fan box" in n], res.notes
    fb = next(i for i, e in enumerate(sideal.report["props"]) if e["id"] == "prop-fanbox")

    def fanbox_inside_out(r):
        r["props"][fb]["stats"]["windingOutward"] = -r["props"][fb]["stats"]["windingOutward"]

    case("the fan box inside out", sideal.report, sscene, sf, fanbox_inside_out, "model prop Fan box (k-fanbox) faces wound outward")

    # A model SetView draws without triangles (points or lines only): no exception, and Unreal must have none either.
    nothing = chk.expected_world_stats([], [])
    assert nothing["bounds"] is None
    c = chk.Checker()
    assert c.stats({"triangles": 0, "bounds": None}, nothing, "lines only") is False and not c.fails
    assert c.stats({"triangles": 2, "bounds": {"min": [0, 0, 0], "max": [1, 1, 0]}, "area": 0.5, "centroid": [0.3, 0.3, 0]}, nothing, "lines only") is False
    assert c.fails == ["lines only: triangles in Unreal (SetView draws no triangles of it): 2 vs 0"], c.fails
    print(f"  [ok] strip and fan uploads: a correct import passes ({res.checked} values; the closed fan box's facing compared, "
          "the open strip noted) and the fan box inside out is caught; a model without triangles is compared, not raised on")


def run_photo_switch_tests(pkgs, tmp):
    """The checker reads the Photo switch as the importer does (plan I5, 6.4 item 11)."""
    print("\n--- The checker follows SETVIEW_IMPORT_PHOTO as the importer does ---")
    if not pkgs:
        print("  (node not found: skipped)")
        return
    chk = load_checker()
    sim = SimUnreal(tmp)
    pkg = pkgs["glb"]
    scene = m.load_scene_file(pkg)
    with_photo = IdealImport(chk, sim, scene, pkg, photo_enabled=True).report
    without = IdealImport(chk, sim, scene, pkg, photo_enabled=False).report
    assert without["photo"] is None and without["scan"]["visible"] is True
    saved = os.environ.get("SETVIEW_IMPORT_PHOTO")
    try:
        os.environ["SETVIEW_IMPORT_PHOTO"] = "0"
        assert not m.photo_import_enabled()
        assert not chk.check(scene, without, pkg).fails, chk.check(scene, without, pkg).fails
        assert chk.check(scene, with_photo, pkg).fails, "switched off, a report with the photo must fail"
        os.environ.pop("SETVIEW_IMPORT_PHOTO")
        assert m.photo_import_enabled()
        assert not chk.check(scene, with_photo, pkg).fails, chk.check(scene, with_photo, pkg).fails
        assert chk.check(scene, without, pkg).fails, "switched on, a report without the photo must fail"
        for v in ("false", "no", "off", "OFF"):
            os.environ["SETVIEW_IMPORT_PHOTO"] = v
            assert not m.photo_import_enabled(), v
        os.environ["SETVIEW_IMPORT_PHOTO"] = "1"
        assert m.photo_import_enabled()
    finally:
        if saved is None:
            os.environ.pop("SETVIEW_IMPORT_PHOTO", None)
        else:
            os.environ["SETVIEW_IMPORT_PHOTO"] = saved
    print("  [ok] with SETVIEW_IMPORT_PHOTO=0 a report without the photo passes and one with it fails; without the variable, the reverse")


# --- 10. The sample packages -------------------------------------------------------------------

def check_png(data, what):
    """A real PNG: signature, chunk CRCs (zlib.crc32), an 8 x 8 RGB IHDR, IDAT inflating to 8 * 25 bytes."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"{what}: PNG signature"
    o, idat, types = 8, b"", []
    while o < len(data):
        n, = struct.unpack_from(">I", data, o)
        typ = data[o + 4:o + 8]
        body = data[o + 8:o + 8 + n]
        crc, = struct.unpack_from(">I", data, o + 8 + n)
        assert crc == zlib.crc32(typ + body) & 0xFFFFFFFF, f"{what}: {typ!r} chunk CRC"
        types.append(typ)
        if typ == b"IHDR":
            w, h, depth, colour = struct.unpack_from(">IIBB", body, 0)
            assert (w, h, depth, colour) == (8, 8, 8, 2), f"{what}: IHDR {(w, h, depth, colour)}"
        if typ == b"IDAT":
            idat += body
        o += 12 + n
    assert types[0] == b"IHDR" and types[-1] == b"IEND", types
    assert len(zlib.decompress(idat)) == 8 * 25, f"{what}: IDAT"


def glb_images(data):
    doc, binb = m.parse_glb(data)
    out = []
    for img in doc.get("images") or []:
        bv = doc["bufferViews"][img["bufferView"]]
        out.append(bytes(binb[bv.get("byteOffset", 0):bv.get("byteOffset", 0) + bv["byteLength"]]))
    return out


def run_package_tests(sample_json, pkgs):
    print("\n--- The sample .setviewpkg files from the app's exporter (GLB and PLY originals) ---")
    if not pkgs:
        print("  (node not found: skipped the package test)")
        return
    chk = load_checker()
    from_json = m.load_scene_file(sample_json)
    M = sample_photo_transform()
    stats = {}
    for kind, photo_entry in (("glb", f"blobs/{SAMPLE_PHOTO_BLOB}.glb"), ("ply", f"blobs/{SAMPLE_PHOTO_BLOB}.plymesh")):
        pkg = pkgs[kind]
        with zipfile.ZipFile(pkg) as zf:
            assert zf.testzip() is None, "a packaged entry fails its CRC"
            infos = zf.infolist()
            names = [i.filename for i in infos]
            assert names[0] == "scene.json", f"scene.json must come first (got {names[0]})"
            assert all(i.compress_type == zipfile.ZIP_STORED for i in infos), "packages are stored, not compressed"
            kinds = sorted(item["kind"] for item in json.loads(zf.read("manifest.json"))["items"])
            assert kinds == ["blob", "blob", "model", "model", "model", "model", "prop", "prop", "scan"], kinds
            assert any(n.startswith("blobs/") and n.endswith(".splat") for n in names), names
            for n in (f"props/{SAMPLE_GLB_KEY}.glb", f"props/{SAMPLE_OBJ_KEY}.obj", photo_entry):
                assert n in names, (n, names)
            prop_glb = zf.read(f"props/{SAMPLE_GLB_KEY}.glb")
            assert zf.read(f"props/{SAMPLE_OBJ_KEY}.obj").decode("utf-8") == SAMPLE_WEDGE_OBJ, "the packaged wedge is the pinned OBJ"
            photo_bytes = zf.read(photo_entry)
        check_png(glb_images(prop_glb)[0], "the prop GLB's texture")
        if kind == "glb":
            images = glb_images(photo_bytes)
            assert len(images) == 1
            check_png(images[0], "the Photo GLB's texture")
        assert m.is_scene_package(pkg) and not m.is_scene_package(sample_json)
        from_pkg = m.load_scene_file(pkg)
        assert from_pkg["scan"]["id"] == from_json["scan"]["id"]
        assert from_pkg["scanData"] == from_json["scanData"], "the packaged scan is not the same geometry"
        assert m.decode_scan_data(from_pkg["scanData"]) == m.decode_scan_data(from_json["scanData"])
        assert "apiKey" not in json.dumps(from_pkg)
        assert from_pkg["locationMode"] == "photo"
        src = from_pkg["scan"]["source"]
        assert src["textured"] is True and src["blobId"] == SAMPLE_PHOTO_BLOB and src["format"] == ("glb" if kind == "glb" else "ply-mesh"), src
        assert close(src["transform"], M, 1e-12), (src["transform"], M)
        got_props = {p["id"]: p for p in from_pkg["props"]}
        for pid, want in SAMPLE_PROPS.items():
            p = got_props[pid]
            for k in ("assetId", "customModelKey", "sourceType"):
                assert p[k] == want[k], (pid, k, p[k], want[k])
            assert close([p["position"][a] for a in "xyz"], [want["position"][a] for a in "xyz"], 1e-12), pid
            assert close([p["scale"][a] for a in "xyz"], [want["scale"][a] for a in "xyz"], 1e-12), pid
            assert close([p.get("rotationX", 0), p["rotationY"], p.get("rotationZ", 0)], [want["rotationX"], want["rotationY"], want["rotationZ"]], 1e-12), pid
        # The original under M is the scan as captured: its AABB equals the unmoved scan's and
        # differs from the moved scan's (the table was moved after the capture).
        plan = m.photo_import_plan(from_pkg, m.read_package_index(pkg), True)
        assert plan["route"] == kind and plan["entry"] == photo_entry and plan["problem"] is None, plan
        src_meshes = chk.photo_source(pkg, plan)
        world = [p for pts, _t in src_meshes for p in chk.setview_photo_points(M, pts)]
        lo = [min(p[k] for p in world) for k in range(3)]
        hi = [max(p[k] for p in world) for k in range(3)]
        scan = m.decode_scan_data(from_pkg["scanData"])
        flat = [tuple(mesh["positions"][i:i + 3]) for mesh in scan for i in range(0, len(mesh["positions"]), 3)]
        assert close(lo, [min(p[k] for p in flat) for k in range(3)], 1e-5) and close(hi, [max(p[k] for p in flat) for k in range(3)], 1e-5), (lo, hi)
        moved = m.apply_furniture(scan, from_pkg["scan"]["furniture"])
        mflat = [tuple(mesh["positions"][i:i + 3]) for mesh in moved for i in range(0, len(mesh["positions"]), 3)]
        assert not close(hi, [max(p[k] for p in mflat) for k in range(3)], 1e-3), "the original must differ from the moved scan"
        pts, tris = chk._concat([(chk.setview_photo_points(M, p), t) for p, t in src_meshes])
        stats[kind] = m.triangle_stats(pts, tris)
    a, b = stats["glb"], stats["ply"]
    assert close(a["bounds"]["min"] + a["bounds"]["max"], b["bounds"]["min"] + b["bounds"]["max"], 1e-5), (a["bounds"], b["bounds"])
    assert abs(a["area"] - b["area"]) <= 1e-6 * a["area"] and close(a["centroid"], b["centroid"], 1e-5), (a, b)
    assert abs(a["area"] - 17.0) < 1e-4, a["area"]
    print("  [ok] both packages: stored entries, scene.json first, kinds [blob, blob, 4 models, prop, prop, scan], a splat cloud, both uploads, "
          "real PNGs, the pinned props and source transform; each original under M is the unmoved scan (same AABB, area 17 m2, centroid)")

    env = dict(os.environ)
    env.pop("SETVIEW_IMPORT_PHOTO", None)
    res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "import_setview.py"), pkgs["glb"], "-v"], capture_output=True, text=True, env=env)
    assert res.returncode == 0, res.stdout + res.stderr
    for line in ("8 wall pieces", "1 moved furniture",
                 f"[Package] prop models: {SAMPLE_GLB_KEY} (glb, 2 prop(s)), {SAMPLE_OBJ_KEY} (obj, 1 prop(s))",
                 "[Package] set: models/set.glb (3 wall(s), 1 door(s), 4 prop(s), 2 dressing(s))",
                 "[Package] people: Actor 1 (Director) (m-jacket), Actor 2 (Lead) (w-suit), Actor 3 (On the floor) (m-denim), Actor 4 (Stand-in) (a cylinder)",
                 f"[Package] Photo original: blobs/{SAMPLE_PHOTO_BLOB}.glb (glb), imported beside the scan",
                 "[Set kit] 1 steps unit(s) modelled as stepped geometry: steps_16"):
        assert line in res.stdout, (line, res.stdout[-2500:])
    assert "[Package] Warning:" not in res.stdout, res.stdout[-2500:]
    res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "Content", "Python", "import_setview.py"), pkgs["ply"]], capture_output=True, text=True, env=env)
    assert res.returncode == 0 and f"[Package] Photo original: blobs/{SAMPLE_PHOTO_BLOB}.plymesh (ply-mesh), imported beside the scan (converted to GLB)" in res.stdout, res.stdout[-2500:]
    res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "Content", "Python", "import_setview.py"), pkgs["glb"]], capture_output=True, text=True,
                         env=dict(env, SETVIEW_IMPORT_PHOTO="0"))
    assert res.returncode == 0 and f"[Package] Photo original: blobs/{SAMPLE_PHOTO_BLOB}.glb (glb), not imported (switched off)" in res.stdout, res.stdout[-2500:]

    # A damaged manifest.json (review ROB-1; plan D1): the scene still loads, its scan found by
    # bundle.ts's path rule, and verification prints exactly the expected warnings, the first
    # naming the manifest (none when the manifest is a JSON object, even one whose items are not a list).
    models_line = f"[Package] prop models: {SAMPLE_GLB_KEY} (glb, 2 prop(s)), {SAMPLE_OBJ_KEY} (obj, 1 prop(s))"
    for name, manifest in (("not-json", b'{"items": [ not json'), ("a-list", b"[]"), ("a-string", b'"hello"'),
                           ("items-not-a-list", b'{"items": 5}'), ("not-utf8", b"\xff\xfe{}")):
        bad = repackage(pkgs["glb"], os.path.join(os.path.dirname(pkgs["glb"]), f"manifest-{name}.setviewpkg"), {"manifest.json": manifest})
        bscene = m.load_scene_file(bad)
        assert bscene["scanData"] == from_json["scanData"], (name, "the packaged scan, found by its file name")
        bidx = m.read_package_index(bad)
        want = m.expected_static_warnings(bscene, bidx, True)
        assert (want == [m.WARN_PACKAGE_INDEX.format(problem=bidx["problem"])]) == (name != "items-not-a-list") and len(want) <= 1, (name, want)
        if name == "not-json":
            res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "Content", "Python", "import_setview.py"), bad], capture_output=True, text=True, env=env)
            assert res.returncode == 0, res.stdout + res.stderr
            out = res.stdout
        else:
            with contextlib.redirect_stdout(io.StringIO()) as buf:
                assert m.verify_scene_json(bad, verbose=False) is True, name
            out = buf.getvalue()
        lines = [ln[len("[Package] Warning: "):] for ln in out.splitlines() if ln.startswith("[Package] Warning: ")]
        assert lines == want and models_line in out, (name, lines, want, out[-1500:])
    print("  [ok] a damaged manifest.json (not JSON, not an object, items not a list, not UTF-8): the package still verifies "
          "(exit 0), the scan and the models found by file name, with exactly the expected warnings")
    # Not a package: any other ZIP is refused with a clear message, not imported.
    other = os.path.join(os.path.dirname(pkgs["glb"]), "other.zip")
    with zipfile.ZipFile(other, "w") as zf:
        zf.writestr("readme.txt", "hello")
    assert not m.is_scene_package(other)
    try:
        m.read_scene_package(other)
        raise AssertionError("a ZIP without scene.json was read as a package")
    except ValueError:
        pass
    print("  [ok] the CLI names both models, the Photo original (GLB, PLY converted, switched off) and the stepped steps; "
          "a ZIP that is not a package is refused")


def run_tests():
    # The Photo switch is read from the environment by the importer and the checker alike;
    # these tests set it themselves (run_photo_switch_tests), so a caller's value is put aside.
    saved_switch = os.environ.pop("SETVIEW_IMPORT_PHOTO", None)
    if saved_switch is not None:
        print(f"note: SETVIEW_IMPORT_PHOTO={saved_switch} ignored while testing")
    try:
        run_all_tests()
    finally:
        if saved_switch is not None:
            os.environ["SETVIEW_IMPORT_PHOTO"] = saved_switch


def run_all_tests():
    run_coordinate_tests()

    sample_json = os.path.join(REPO_ROOT, "test", "sample_scene.setview.json")

    print("\n--- Fixture conforms to the SetView schema ---")
    if shutil.which("node"):
        res = subprocess.run(
            ["node", "--experimental-strip-types", os.path.join(REPO_ROOT, "test", "make-sample-scene.ts"), "--check"],
            capture_output=True, text=True, cwd=REPO_ROOT,
        )
        print(res.stdout.strip() or res.stderr.strip())
        assert res.returncode == 0, "test/sample_scene.setview.json is not what the model factories build"
    else:
        print("  (node not found: skipped the fixture regeneration check)")
    with open(sample_json, encoding="utf-8") as fh:
        sample = json.load(fh)
    assert all(isinstance(l["position"], list) and len(l["position"]) == 3 for l in sample["lights"]), "lights must be [x, y, z]"

    with tempfile.TemporaryDirectory() as tmp:
        # The sample packages are built once and shared by every test below.
        pkgs, led_pkgs = build_packages(tmp)
        older = older_packages(pkgs, tmp)
        run_package_helper_tests(tmp)
        run_models_of_a_package_tests(tmp)
        run_exception_boundary_tests(tmp, older)
        run_real_import_tests(tmp, pkgs, older, sample_json)
        run_led_tests(tmp, led_pkgs)
        run_gltf_tests(pkgs)
        run_node_transform_tests()
        run_obj_and_steps_tests(tmp)
        run_ply_tests()
        run_recipe_tests()
        run_simulation_tests(tmp)

        print("\n--- The Unreal report checker, without Unreal ---")
        run_track_tests()
        run_report_checker_tests(sample_json, older, tmp)
        run_photo_switch_tests(older, tmp)

        print("\n--- Root launcher: python3 import_setview.py ---")
        res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "import_setview.py"), sample_json, "-v"], capture_output=True, text=True)
        print(res.stdout[-1500:])
        if res.stderr:
            print("STDERR:", res.stderr)
        assert res.returncode == 0, f"import_setview.py failed with code {res.returncode}"
        assert "8 wall pieces" in res.stdout and "1 moved furniture" in res.stdout
        assert "[Set kit] 1 steps unit(s) modelled as stepped geometry: steps_16" in res.stdout, "steps are stepped geometry in a JSON import too (plan D6)"
        assert "[Package]" not in res.stdout, "a .setview.json has no package lines"

        print("\n--- Root launcher: import import_setview with the repo root on sys.path ---")
        probe = (
            "import sys; sys.path.insert(0, sys.argv[1]); import import_setview as m; "
            "assert m.__file__.endswith('import_setview.py'); "
            "assert callable(m.light_spec) and callable(m.import_scene) and callable(m.main); "
            "assert callable(m.prop_import_plan) and callable(m.read_ply_mesh) and callable(m.photo_import_plan); "
            "print('imported', len(m.__all__), 'names')"
        )
        res = subprocess.run([sys.executable, "-I", "-c", probe, REPO_ROOT], capture_output=True, text=True, cwd=REPO_ROOT)
        print(res.stdout.strip(), res.stderr.strip())
        assert res.returncode == 0, "importing the root launcher as a module failed (circular import?)"

        print("\n--- An older file shape still verifies (temp copy, fixture untouched) ---")
        legacy = json.loads(json.dumps(sample))
        for l in legacy["lights"]:
            x, y, z = l["position"]
            l["position"] = {"x": x, "y": y, "z": z}
        legacy.pop("propDimensionsM", None)
        legacy_path = os.path.join(tmp, "legacy.setview.json")
        with open(legacy_path, "w", encoding="utf-8") as fh:
            json.dump(legacy, fh)
        res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "Content", "Python", "import_setview.py"), legacy_path], capture_output=True, text=True)
        assert res.returncode == 0, res.stdout + res.stderr
        assert "4 props (4 without a catalog size)" in res.stdout
        print("  [ok] {x,y,z} lights and a file without propDimensionsM verify")

        run_package_tests(sample_json, pkgs)

    print("\n--- Testing import_people.py CLI ---")
    res_people = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "Content", "Python", "import_people.py"), "--help"], capture_output=True, text=True)
    print(res_people.stdout)
    assert res_people.returncode == 0, f"import_people.py failed with code {res_people.returncode}"

    print("\nAll verification tests passed!")


if __name__ == "__main__":
    run_tests()
