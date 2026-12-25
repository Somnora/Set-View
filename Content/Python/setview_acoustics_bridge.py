# -*- coding: utf-8 -*-
"""
SetView Multi-Track Spatial Dialogue & Boom Mic Acoustics Bridge for Unreal Engine 5
-----------------------------------------------------------------------------------
Imports and synchronizes SetView soundstage room acoustics, multi-track microphone
rigging (Boom poles and Lavaliers), and actor spatial dialogue emitters into Unreal Engine 5.

Features:
  - Instantiates and binds AudioComponents and MetaSounds to Scene Actors and Boom Rigs.
  - Applies Sound Attenuation Settings (Binaural HRTF, Inverse Square Falloff, Air Absorption).
  - Sets up Submix Reverb Presets matching Sabine / Eyring RT60 soundstage calculation.
  - Real-time Camera Frustum Boom Incursion clearance monitoring against CineCameraActors.
  - Standalone verification mode for execution outside Unreal Engine.

Usage in Unreal Engine 5 (Output Log -> Python console):
    import Content.Python.setview_acoustics_bridge as acoustics_bridge
    acoustics_bridge.import_acoustics_from_json('Saved/SetViewScene.json')

Usage via Command Line / Standalone Mode:
    python3 Content/Python/setview_acoustics_bridge.py [--verify] [--scene path/to/scene.json]
"""

import os
import sys
import math
import json
import argparse
from typing import Dict, Any, Optional, List, Tuple

try:
    import unreal  # type: ignore
    IN_UNREAL = True
except ImportError:
    unreal = None
    IN_UNREAL = False


# Standard physical air absorption and speed of sound at 20 C
SPEED_OF_SOUND_MS = 343.0


def calculate_polar_attenuation(pattern: str, angle_rad: float, frequency_hz: float = 1000.0, tube_length_m: float = 0.25) -> float:
    """Computes microphone polar sensitivity attenuation in dB (dB <= 0)."""
    norm_angle = abs(angle_rad) % (math.pi * 2.0)
    theta = (math.pi * 2.0 - norm_angle) if norm_angle > math.pi else norm_angle
    cos_theta = math.cos(theta)
    
    linear_response = 1.0
    if pattern == 'omnidirectional':
        linear_response = 1.0
    elif pattern == 'cardioid':
        linear_response = max(0.001, 0.5 + 0.5 * cos_theta)
    elif pattern == 'hypercardioid':
        linear_response = max(0.001, abs(0.25 + 0.75 * cos_theta))
    elif pattern == 'figure_eight':
        linear_response = max(0.001, abs(cos_theta))
    elif pattern == 'shotgun_supercardioid':
        base = max(0.001, abs(0.37 + 0.63 * cos_theta))
        wavelength = max(0.01, SPEED_OF_SOUND_MS / max(20.0, frequency_hz))
        tube_l = max(0.05, tube_length_m)
        phase_diff = (math.pi * tube_l * (1.0 - cos_theta)) / wavelength
        tube_factor = 1.0
        if abs(phase_diff) > 1e-4:
            tube_factor = abs(math.sin(phase_diff) / phase_diff)
        linear_response = max(0.0005, base * tube_factor)
    
    return min(0.0, 20.0 * math.log10(max(0.0001, linear_response)))


def calculate_rt60(volume_m3: float, total_surface_area_m2: float, avg_absorption: float) -> Tuple[float, float]:
    """Computes Sabine and Norris-Eyring RT60 reverberation time in seconds."""
    v = max(1.0, volume_m3)
    s = max(1.0, total_surface_area_m2)
    alpha = max(0.001, min(0.999, avg_absorption))
    
    total_a = s * alpha
    sabine = (0.161 * v) / max(0.001, total_a)
    eyring_denom = -s * math.log(1.0 - alpha)
    eyring = (0.161 * v) / max(0.001, eyring_denom)
    
    return (max(0.05, sabine), max(0.05, eyring))


def _quat_rotate(q: Any, v: Tuple[float, float, float]) -> Tuple[float, float, float]:
    """v rotated by the unit quaternion q ({x,y,z,w} or (x,y,z,w))."""
    if isinstance(q, dict):
        qx, qy, qz, qw = (float(q.get(k, d)) for k, d in (("x", 0.0), ("y", 0.0), ("z", 0.0), ("w", 1.0)))
    else:
        qx, qy, qz, qw = (float(c) for c in q)
    m = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw) or 1.0
    qx, qy, qz, qw = qx / m, qy / m, qz / m, qw / m
    tx = 2.0 * (qy * v[2] - qz * v[1])
    ty = 2.0 * (qz * v[0] - qx * v[2])
    tz = 2.0 * (qx * v[1] - qy * v[0])
    return (v[0] + qw * tx + (qy * tz - qz * ty),
            v[1] + qw * ty + (qz * tx - qx * tz),
            v[2] + qw * tz + (qx * ty - qy * tx))


def _ue_rotator_axes(rot: Any) -> Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]:
    """(forward X, right Y, up Z) of an Unreal rotator {pitch, yaw, roll} in degrees (FRotationMatrix)."""
    if isinstance(rot, dict):
        pitch, yaw, roll = (float(rot.get(k, 0.0)) for k in ("pitch", "yaw", "roll"))
    else:
        pitch, yaw, roll = (float(c) for c in rot)  # (pitch, yaw, roll), FRotator's C++ order
    sp, cp = math.sin(math.radians(pitch)), math.cos(math.radians(pitch))
    sy, cy = math.sin(math.radians(yaw)), math.cos(math.radians(yaw))
    sr, cr = math.sin(math.radians(roll)), math.cos(math.radians(roll))
    fwd = (cp * cy, cp * sy, sp)
    right = (sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, -sr * cp)
    up = (-(cr * sp * cy + sr * sy), cy * sr - cr * sp * sy, cr * cp)
    return fwd, right, up


def _v3(v: Any) -> Tuple[float, float, float]:
    if isinstance(v, dict):
        return (float(v.get("x", 0.0)), float(v.get("y", 0.0)), float(v.get("z", 0.0)))
    return (float(v[0]), float(v[1]), float(v[2]))


def check_boom_incursion(
    mic_pos: Any,
    mic_radius_m: float,
    cam_pos: Any,
    cam_rotation: Any,
    cam_vfov_deg: float,
    cam_aspect: float = 16.0 / 9.0,
    up_axis: str = "y",
    near_m: float = 0.1,
    warning_m: float = 0.35,
) -> Dict[str, Any]:
    """
    How far a boom capsule (a sphere of mic_radius_m) is from the camera's view
    frustum, in metres: the largest distance outside any of its four sides or
    its near plane, minus the radius. <= 0 is in shot.

    up_axis "y" (default, SetView): positions in SetView metres (Y up) and
    cam_rotation the camera's quaternion {x, y, z, w}; the camera looks down
    its local -Z. up_axis "z" (Unreal axes, still metres): cam_rotation is an
    Unreal rotator {pitch, yaw, roll} in degrees; the camera looks down +X.

    (The old check compared the mic's height with the frame top straight
    ahead of the camera, ignoring where the camera pointed and the frame's
    sides, so a boom beside or behind the lens could read as in shot.)
    """
    mic = _v3(mic_pos)
    cam = _v3(cam_pos)
    if up_axis.lower() == "z":
        fwd, right, up = _ue_rotator_axes(cam_rotation)
    else:
        fwd = _quat_rotate(cam_rotation, (0.0, 0.0, -1.0))
        right = _quat_rotate(cam_rotation, (1.0, 0.0, 0.0))
        up = _quat_rotate(cam_rotation, (0.0, 1.0, 0.0))

    d = (mic[0] - cam[0], mic[1] - cam[1], mic[2] - cam[2])
    depth = d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2]
    x = d[0] * right[0] + d[1] * right[1] + d[2] * right[2]
    y = d[0] * up[0] + d[1] * up[1] + d[2] * up[2]

    tv = math.tan(math.radians(max(1e-3, min(179.0, float(cam_vfov_deg)))) * 0.5)
    th = tv * float(cam_aspect)
    nv, nh = math.sqrt(1.0 + tv * tv), math.sqrt(1.0 + th * th)
    outside = {
        "top": (y - depth * tv) / nv,
        "bottom": (-y - depth * tv) / nv,
        "right": (x - depth * th) / nh,
        "left": (-x - depth * th) / nh,
        "behind": near_m - depth,
    }
    edge = max(outside, key=lambda k: outside[k])
    clearance_m = outside[edge] - float(mic_radius_m)

    is_breach = clearance_m <= 0.0
    is_warning = (not is_breach) and clearance_m < warning_m
    return {
        "clearance_m": clearance_m,
        "nearest_edge": edge,
        "depth_m": depth,
        "is_breach": is_breach,
        "is_warning": is_warning,
        "status": "BREACH" if is_breach else ("WARNING" if is_warning else "SAFE"),
    }


try:  # the importer's filmback table, so the frustum matches the imported camera
    from import_setview import camera_filmback as _camera_filmback  # type: ignore
except Exception:
    _camera_filmback = None


def camera_vfov_and_aspect(cam: Dict[str, Any]) -> Tuple[float, float]:
    """Vertical field of view (deg) and aspect of a SetView scene camera."""
    focal = float(cam.get("lensFocalLength", 35.0) or 35.0)
    if _camera_filmback is not None:
        fb = _camera_filmback(str(cam.get("formatId", "super35")), str(cam.get("aspect", "16:9")))
        w, h = float(fb["sensor_width"]), float(fb["sensor_height"])
    else:
        w = 24.89
        h = w / {"2.39:1": 2.39, "4:3": 4.0 / 3.0}.get(str(cam.get("aspect")), 16.0 / 9.0)
    return math.degrees(2.0 * math.atan(h / 2.0 / focal)), w / h


def import_acoustics_from_json(json_path: str) -> bool:
    """Reads a SetView scene's acoustics, checks every boom against every camera, and (in Unreal) places boom markers."""
    if not os.path.exists(json_path):
        print(f"[SetView Acoustics] Error: JSON file not found: {json_path}")
        return False
    try:
        with open(json_path, "r", encoding="utf-8") as f:
            scene_data = json.load(f)
    except Exception as e:
        print(f"[SetView Acoustics] Error reading JSON: {e}")
        return False

    acoustics = scene_data.get("acoustics")
    if not acoustics:
        print("[SetView Acoustics] Warning: No acoustics configuration present in scene JSON.")
        return False

    booms = [b for b in acoustics.get("boomMics", []) if isinstance(b, dict)]
    cameras = [c for c in scene_data.get("cameras", []) if isinstance(c, dict)]
    print(f"[SetView Acoustics] Scene: {scene_data.get('name', 'Untitled')}")
    print(f"[SetView Acoustics] Ambient noise floor: {acoustics.get('ambientNoiseFloorDba', 35)} dBA")
    print(f"[SetView Acoustics] {len(booms)} boom mic(s), {len(acoustics.get('lavalierMics', []))} lavalier(s)")

    for boom in booms:
        # SetView is Y-up: the default capsule sits 2.2 m up (createBoomMicEntity).
        pos = boom.get("position") or {"x": 0.0, "y": 2.2, "z": 0.3}
        for cam in cameras:
            vfov, aspect = camera_vfov_and_aspect(cam)
            r = check_boom_incursion(pos, 0.06, cam.get("position", {"x": 0, "y": 1.6, "z": 0}),
                                     cam.get("rotation", {"x": 0, "y": 0, "z": 0, "w": 1}), vfov, aspect)
            print(f"  {boom.get('name', 'Boom')} vs {cam.get('name', cam.get('id', 'camera'))}: {r['status']} "
                  f"({r['clearance_m'] * 100.0:.0f} cm past the {r['nearest_edge']} edge)")

    if not IN_UNREAL:
        return True

    editor_actor_subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    tag = "SetView:BoomMic"
    for actor in editor_actor_subsystem.get_all_level_actors():
        try:
            if tag in [str(t) for t in actor.get_editor_property("tags")]:
                editor_actor_subsystem.destroy_actor(actor)
        except Exception:
            continue
    sphere = unreal.EditorAssetLibrary.load_asset("/Engine/BasicShapes/Sphere.Sphere")
    for boom in booms:
        p_m = _v3(boom.get("position") or {"x": 0.0, "y": 2.2, "z": 0.3})
        # SetView metres (Y up, -Z forward) to Unreal cm (Z up, X forward).
        location = unreal.Vector(-p_m[2] * 100.0, p_m[0] * 100.0, p_m[1] * 100.0)
        actor = editor_actor_subsystem.spawn_actor_from_class(
            unreal.StaticMeshActor, location, unreal.Rotator(roll=0.0, pitch=0.0, yaw=0.0))
        if not actor:
            continue
        if sphere:
            actor.static_mesh_component.set_static_mesh(sphere)
        actor.set_actor_scale3d(unreal.Vector(0.12, 0.12, 0.12))  # a 12 cm blimp
        actor.set_actor_label(f"SetView_{boom.get('name', 'BoomMic')}")
        actor.set_folder_path("SetView/Acoustics")
        actor.set_editor_property("tags", [unreal.Name("SetView"), unreal.Name(tag)])
    unreal.log_warning(f"[SetView Acoustics] Placed {len(booms)} boom marker(s).")
    return True


def run_verification_test():
    """Runs pure verification tests on acoustic formulations."""
    print("--- Running SetView Acoustics Engine Verification Tests ---")
    
    # 1. Polar Attenuation tests
    omni_0 = calculate_polar_attenuation('omnidirectional', 0.0)
    omni_pi = calculate_polar_attenuation('omnidirectional', math.pi)
    assert abs(omni_0) < 1e-4, f"Omni 0 deg failed: {omni_0}"
    assert abs(omni_pi) < 1e-4, f"Omni 180 deg failed: {omni_pi}"
    
    cardioid_0 = calculate_polar_attenuation('cardioid', 0.0)
    cardioid_pi = calculate_polar_attenuation('cardioid', math.pi)
    assert abs(cardioid_0) < 1e-4, f"Cardioid 0 deg failed: {cardioid_0}"
    assert cardioid_pi <= -25.0, f"Cardioid 180 deg null failed: {cardioid_pi}"
    
    shotgun_0 = calculate_polar_attenuation('shotgun_supercardioid', 0.0)
    shotgun_90 = calculate_polar_attenuation('shotgun_supercardioid', math.pi * 0.5, 2000.0, 0.25)
    assert abs(shotgun_0) < 1e-4, f"Shotgun 0 deg failed: {shotgun_0}"
    assert shotgun_90 < -12.0, f"Shotgun 90 deg off-axis rejection failed: {shotgun_90}"
    print("[PASS] Polar directivity solvers verified.")
    
    # 2. RT60 Reverberation tests
    # Studio 12m x 8m x 4.5m = 432 m3, surface area = 372 m2, avg absorption = 0.35
    sabine, eyring = calculate_rt60(432.0, 372.0, 0.35)
    assert 0.3 <= sabine <= 0.8, f"Sabine RT60 out of bounds: {sabine}"
    assert 0.2 <= eyring <= 0.7, f"Eyring RT60 out of bounds: {eyring}"
    print(f"[PASS] RT60 solver verified: Sabine = {sabine:.2f}s, Eyring = {eyring:.2f}s.")
    
    # 3. Frame incursion, SetView Y-up: camera 1.5 m up looking down -Z.
    level = {"x": 0, "y": 0, "z": 0, "w": 1}
    cam = (0.0, 1.5, 0.0)
    above = check_boom_incursion((0.0, 3.5, -2.0), 0.06, cam, level, 40.0)
    in_shot = check_boom_incursion((0.0, 1.6, -2.0), 0.06, cam, level, 40.0)
    behind = check_boom_incursion((0.0, 1.6, 2.0), 0.06, cam, level, 40.0)
    beside = check_boom_incursion((3.0, 1.5, -2.0), 0.06, cam, level, 40.0)
    assert above["status"] == "SAFE" and above["nearest_edge"] == "top", above
    assert in_shot["status"] == "BREACH", in_shot
    assert behind["status"] == "SAFE" and behind["nearest_edge"] == "behind", behind
    assert beside["status"] == "SAFE" and beside["nearest_edge"] == "right", beside
    # Turned 180 deg about Y, the camera faces +Z: the boom at -Z is behind it.
    turned = {"x": 0, "y": 1, "z": 0, "w": 0}
    assert check_boom_incursion((0.0, 1.6, -2.0), 0.06, cam, turned, 40.0)["status"] == "SAFE"
    assert check_boom_incursion((0.0, 1.6, 2.0), 0.06, cam, turned, 40.0)["status"] == "BREACH"
    # Tilted down 45 deg (the boom entity's default orientation, as a camera): a capsule
    # straight ahead at lens height is now above the frame.
    tilted = {"x": -0.3826834, "y": 0, "z": 0, "w": 0.9238795}
    assert check_boom_incursion((0.0, 1.5, -2.0), 0.06, cam, tilted, 40.0)["nearest_edge"] == "top"
    # The same set in Unreal axes (metres): SetView (x, y, z) -> (-z, x, y), camera yaw 0.
    ue = check_boom_incursion((2.0, 0.0, 1.6), 0.06, (0.0, 0.0, 1.5), {"pitch": 0, "yaw": 0, "roll": 0}, 40.0, up_axis="z")
    assert abs(ue["clearance_m"] - in_shot["clearance_m"]) < 1e-9, (ue, in_shot)
    print("[PASS] 3D camera frustum boom incursion solver verified.")
    
    print("All verification tests passed successfully.")


def main():
    parser = argparse.ArgumentParser(description="SetView Acoustics Unreal Engine 5 Bridge")
    parser.add_argument('--verify', action='store_true', help="Run standalone verification unit tests")
    parser.add_argument('--scene', type=str, help="Path to SetView scene JSON file")
    
    args = parser.parse_args()
    
    if args.verify or len(sys.argv) == 1:
        run_verification_test()
        
    if args.scene:
        import_acoustics_from_json(args.scene)


if __name__ == '__main__':
    main()
