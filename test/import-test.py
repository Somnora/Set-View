"""
Verification script for import_setview.py and import_people.py JSON compatibility.
"""

import os
import re
import sys
import json
import math
import shutil
import tempfile
import zipfile
import subprocess

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "Content", "Python"))

import import_setview  # noqa: E402


# --- Independent Unreal oracle ------------------------------------------------

def ue_rotation_matrix(pitch_deg, yaw_deg, roll_deg):
    """
    Unreal's own FRotationMatrix, written out independently of import_setview so
    the coordinate tests below have an oracle they do not share code with.
    Returns (forward, right, up) — the three matrix rows.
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
    assert len(ts_stances) == 16, f"expected 16 stances in pose.ts, parsed {len(ts_stances)}"
    assert set(ts_stances) == set(m.STANCES), f"stance ids differ: {sorted(set(ts_stances) ^ set(m.STANCES))}"
    for sid, (rot, lift) in ts_stances.items():
        py = m.STANCES[sid]
        assert all(abs(a - b) < 1e-9 for a, b in zip(rot, py["bodyRot"])), f"{sid} bodyRot differs from pose.ts"
        assert abs(lift - py["bodyLift"]) < 1e-9, f"{sid} bodyLift differs from pose.ts"
    print("  [ok] the importer's 16 stances match src/pose.ts")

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
    fb = m.camera_filmback("anamorphic35", "2.39:1")
    assert abs(fb["sensorWidthMm"] - 49.78) < 1e-9 and abs(fb["sensorHeightMm"] - 49.78 / 2.39) < 1e-9
    assert m.camera_filmback("super35", "16:9")["sensorWidthMm"] == 24.89
    actors = {"a": {"id": "a", "position": {"x": 0, "y": 0, "z": -3}, "heightM": 1.7}}
    assert m.camera_focus_cm({"focusDistanceM": 2.5}, actors) == 250.0
    d = m.camera_focus_cm({"position": {"x": 0, "y": 1.581, "z": 0}, "focusTargetActorId": "a"}, actors)
    assert abs(d - 300.0) < 0.01, f"focus on the target's eyes, got {d}"
    assert m.camera_focus_cm({}, actors) == 300.0
    print("  [ok] cameras: desqueezed anamorphic filmback, focus distance and focus target")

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


def run_report_checker_tests(sample_json):
    """
    test/check-import-report.py, without Unreal: a report built from the
    importer's own helpers (what a correct import reads back) passes, and each
    kind of real failure is caught: a mirrored scan (the 2026-12-10 bug), a
    light moved 2 cm, faces turned inside out, a lost prop, an unexpected
    warning. The live comparison against Unreal is npm run verify:unreal.
    """
    import copy
    import importlib.util
    spec = importlib.util.spec_from_file_location("check_import_report", os.path.join(REPO_ROOT, "test", "check-import-report.py"))
    chk = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(chk)
    m = import_setview
    scene = m.load_scene_file(sample_json)

    def rot(t):
        return {"pitch": t[0], "yaw": t[1], "roll": t[2]}

    spawned = [
        {"label": c["name"], "class": "CineCameraActor", "loc": list(m.sv_to_ue_location(c["position"])), "rot": rot(m.sv_quat_to_ue_rotator(c["rotation"]))}
        for c in scene["cameras"]
    ]
    for a in scene["actors"]:
        loc, r = m.actor_placeholder_transform(a["position"], a.get("rotationY", 0.0), a.get("stance", "standing"), float(a.get("heightM") or m.ACTOR_HEIGHT_M_DEFAULT))
        spawned.append({"label": a["name"], "class": "StaticMeshActor", "loc": list(loc), "rot": rot(r)})
    lights = []
    for l in scene["lights"]:
        sp = m.light_spec(l)
        e = {"label": l["name"], "class": sp["class"], "type": sp["type"], "loc": list(sp["location"]), "rot": rot(sp["rotator"]),
             "intensity": sp["candela"], "intensityUnits": "<LightUnits.CANDELAS: 1>", "useTemperature": True, "kelvin": sp["kelvin"]}
        if sp["class"] == "SpotLight":
            e.update({"outerConeDeg": sp["outerConeDeg"], "innerConeDeg": sp["innerConeDeg"]})
        lights.append(e)
    walls = scene["architecture"]["walls"]
    per_wall = []
    all_boxes = []
    for w in walls:
        boxes = [chk.piece_aabb(*t) for t in m.wall_box_transforms(w)]
        all_boxes += boxes
        lo, hi = chk.union(boxes)
        per_wall.append({"name": w["name"], "id": w["id"], "pieces": len(boxes), "openings": len(w.get("doors") or []) + len(w.get("windows") or []), "bounds": {"min": lo, "max": hi}})
    lo, hi = chk.union(all_boxes)
    dims = scene.get("propDimensionsM") or {}
    props = []
    for p in scene["props"]:
        loc, r, sc, _ = m.prop_proxy_transform(p, dims)
        props.append({"label": p["name"], "id": p["id"], "assetId": p["assetId"], "loc": list(loc), "rot": rot(r), "scale": list(sc)})
    meshes = m.decode_scan_data(scene["scanData"])
    placements = scene["scan"]["furniture"]
    moved = m.apply_furniture(meshes, placements)
    slo, shi = chk.scan_aabb(moved)
    sv_area = [0.0, 0.0, 0.0]
    for mesh in moved:
        pts = [tuple(mesh["positions"][i:i + 3]) for i in range(0, len(mesh["positions"]) - 2, 3)]
        sv_area = [a + b for a, b in zip(sv_area, m.vector_area(pts, list(mesh["indices"])))]
    report = {
        "counts": {"cameras": len(scene["cameras"]), "actors": len(scene["actors"]), "lights": len(lights), "props": len(props), "wallPieces": len(all_boxes)},
        "spawned": spawned,
        "lights": lights,
        "walls": {"count": len(walls), "pieces": len(all_boxes), "openings": sum(w["openings"] for w in per_wall), "bounds": {"min": lo, "max": hi}, "walls": per_wall},
        "props": props,
        "scan": {"imported": True, "bounds": {"min": slo, "max": shi}, "facing": {"vectorArea": [0, 0, 0], "normalSum": list(m.sv_direction_to_ue(tuple(sv_area)))}},
        "furniture": m.furniture_ground_truth(moved, placements),
        "warnings": [],
    }
    good = chk.check(scene, report)
    assert not good.fails, good.fails
    assert good.checked > 150, good.checked

    def broken(edit):
        r = copy.deepcopy(report)
        edit(r)
        return chk.check(scene, r).fails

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

    for name, edit, needle in (
        ("mirrored scan", mirror_scan, "scan mesh bounds"),
        ("light moved 2 cm", move_light, "location"),
        ("faces inside out", inside_out, "scan faces point"),
        ("a prop lost", lose_prop, "prop"),
        ("an unexpected warning", warn, "importer warnings"),
    ):
        fails = broken(edit)
        assert any(needle in f for f in fails), f"{name} was not caught: {fails}"
    print(f"  [ok] check-import-report.py: an ideal report passes ({good.checked} values); a mirrored scan, a moved light, inside-out faces, a lost prop and a stray warning are each caught")


def run_tests():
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

    print("\n--- The Unreal report checker, without Unreal ---")
    run_report_checker_tests(sample_json)

    print("\n--- Root launcher: python3 import_setview.py ---")
    res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "import_setview.py"), sample_json, "-v"], capture_output=True, text=True)
    print(res.stdout[-1500:])
    if res.stderr:
        print("STDERR:", res.stderr)
    assert res.returncode == 0, f"import_setview.py failed with code {res.returncode}"
    assert "8 wall pieces" in res.stdout and "1 moved furniture" in res.stdout

    print("\n--- Root launcher: import import_setview with the repo root on sys.path ---")
    probe = (
        "import sys; sys.path.insert(0, sys.argv[1]); import import_setview as m; "
        "assert m.__file__.endswith('import_setview.py'); "
        "assert callable(m.light_spec) and callable(m.import_scene) and callable(m.main); print('imported', len(m.__all__), 'names')"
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
    with tempfile.TemporaryDirectory() as tmp:
        legacy_path = os.path.join(tmp, "legacy.setview.json")
        with open(legacy_path, "w", encoding="utf-8") as fh:
            json.dump(legacy, fh)
        res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "Content", "Python", "import_setview.py"), legacy_path], capture_output=True, text=True)
    assert res.returncode == 0, res.stdout + res.stderr
    assert "4 props (4 without a catalog size)" in res.stdout
    print("  [ok] {x,y,z} lights and a file without propDimensionsM verify")

    print("\n--- A .setviewpkg from the app's exporter opens like the .setview.json ---")
    if shutil.which("node"):
        with tempfile.TemporaryDirectory() as tmp:
            pkg = os.path.join(tmp, "sample.setviewpkg")
            res = subprocess.run(
                ["node", "--experimental-strip-types", os.path.join(REPO_ROOT, "test", "make-sample-package.ts"), pkg],
                capture_output=True, text=True, cwd=REPO_ROOT,
            )
            assert res.returncode == 0, "make-sample-package.ts failed: " + res.stdout + res.stderr
            with zipfile.ZipFile(pkg) as zf:
                assert zf.testzip() is None, "a packaged entry fails its CRC"
                infos = zf.infolist()
                names = [i.filename for i in infos]
                assert names[0] == "scene.json", f"scene.json must come first (got {names[0]})"
                assert all(i.compress_type == zipfile.ZIP_STORED for i in infos), "packages are stored, not compressed"
                kinds = sorted(item["kind"] for item in json.loads(zf.read("manifest.json"))["items"])
                assert kinds == ["blob", "prop", "scan"], kinds
                assert any(n.startswith("blobs/") and n.endswith(".splat") for n in names), names
                assert "props/custom-model-1.glb" in names, names
            sys.path.insert(0, os.path.join(REPO_ROOT, "Content", "Python"))
            import import_setview as importer  # noqa: E402  (Content/Python, as inside Unreal)
            from_pkg = importer.load_scene_file(pkg)
            from_json = importer.load_scene_file(sample_json)
            assert importer.is_scene_package(pkg) and not importer.is_scene_package(sample_json)
            assert from_pkg["scan"]["id"] == from_json["scan"]["id"]
            assert from_pkg["scanData"] == from_json["scanData"], "the packaged scan is not the same geometry"
            assert importer.decode_scan_data(from_pkg["scanData"]) == importer.decode_scan_data(from_json["scanData"])
            assert "apiKey" not in json.dumps(from_pkg)
            res = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "import_setview.py"), pkg, "-v"], capture_output=True, text=True)
            assert res.returncode == 0, res.stdout + res.stderr
            assert "8 wall pieces" in res.stdout and "1 moved furniture" in res.stdout, res.stdout[-1500:]
            # Not a package: any other ZIP is refused with a clear message, not imported.
            other = os.path.join(tmp, "other.zip")
            with zipfile.ZipFile(other, "w") as zf:
                zf.writestr("readme.txt", "hello")
            assert not importer.is_scene_package(other)
            try:
                importer.read_scene_package(other)
                raise AssertionError("a ZIP without scene.json was read as a package")
            except ValueError:
                pass
        print("  [ok] the package's scene, scan geometry, splats and prop model; the CLI verifies it")
    else:
        print("  (node not found: skipped the package test)")

    print("\n--- Testing import_people.py CLI ---")
    res_people = subprocess.run([sys.executable, os.path.join(REPO_ROOT, "Content", "Python", "import_people.py"), "--help"], capture_output=True, text=True)
    print(res_people.stdout)
    assert res_people.returncode == 0, f"import_people.py failed with code {res_people.returncode}"

    print("\nAll verification tests passed!")


if __name__ == "__main__":
    run_tests()
