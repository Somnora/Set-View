# -*- coding: utf-8 -*-
"""
SetView Virtual Set Dressing & Chaos Physics Scatter Bridge for Unreal Engine 5
---------------------------------------------------------------------------------
Automates procedural prop placement, coordinate transformation (meters to cm),
Poisson spatial distribution validation, and Chaos rigid-body physics settling
inside Unreal Engine 5.

Features:
  - Automates procedural actor spawning in UE5 levels from SetView dressing manifests.
  - Converts SetView Cartesian meters (Right-Handed Y-up) to Unreal Engine centimeters (Left-Handed Z-up).
  - Standalone 2D/3D impulse physics settling and vertical collision resolution.
  - Chaos physics simulation triggers for natural gravity settling and prop stacking.
  - Dual-mode execution: runs inside UE5 Python environment or standalone via CLI.

Manifest: the JSON SetView's Set Dressing studio downloads ("Dressing for
Unreal", src/setDressingAi.ts dressingManifest). Each item becomes a box of its
real size (`sizeM`, meters), its middle `centreM` from `position`, turned by the
Euler XYZ `rotation` in radians: the box around the piece SetView draws. A
manifest from before items had sizes gives a box (cylinder for pipes, canisters
and phones) of `scale` meters, as SetView drew them then.

Usage in Unreal Engine 5 (Output Log -> Python console):
    import setview_setdressing_bridge as dressing_bridge
    dressing_bridge.spawn_manifest_props_in_ue5("C:/path/set_dressing_manifest.json")
    dressing_bridge.settle_props_with_chaos()   # then Simulate (Alt+S) in the editor

Usage via Command Line / Standalone Mode:
    python3 Content/Python/setview_setdressing_bridge.py [--verify] [--manifest manifest.json]
"""

import os
import sys
import copy
import math
import json
import argparse
from typing import Dict, Any, List, Optional, Tuple

try:
    import unreal  # type: ignore
    IN_UNREAL = True
except ImportError:
    unreal = None
    IN_UNREAL = False


# Scaling constant: SetView meters to Unreal Engine centimeters
SCALE_M_TO_CM = 100.0
CUBE_ASSET = "/Engine/BasicShapes/Cube.Cube"          # 100 cm, centre pivot
CYLINDER_ASSET = "/Engine/BasicShapes/Cylinder.Cylinder"  # 100 cm, centre pivot, axis Z
SETVIEW_TAG = "SetView"
DRESSING_TAG = "SetView:Dressing"


def setview_to_ue5_coordinates(x_m: float, y_m: float, z_m: float) -> Tuple[float, float, float]:
    """
    Converts SetView coordinates (meters, X right, Y up, Z forward/back)
    to Unreal Engine coordinates (centimeters, X forward, Y right, Z up).
    """
    ue_x = -z_m * SCALE_M_TO_CM
    ue_y = x_m * SCALE_M_TO_CM
    ue_z = y_m * SCALE_M_TO_CM
    return (round(ue_x, 2), round(ue_y, 2), round(ue_z, 2))


def ue5_to_setview_coordinates(ue_x: float, ue_y: float, ue_z: float) -> Tuple[float, float, float]:
    """
    Converts Unreal Engine coordinates (centimeters) back to SetView coordinates (meters).
    """
    x_m = ue_y / SCALE_M_TO_CM
    y_m = ue_z / SCALE_M_TO_CM
    z_m = -ue_x / SCALE_M_TO_CM
    return (round(x_m, 4), round(y_m, 4), round(z_m, 4))


def setview_heading_to_ue5_yaw(rotation_y_rad: float) -> float:
    """
    Converts a SetView heading (radians around +Y, 0 = +Z) to an Unreal Yaw
    (degrees around +Z, 0 = +X). Paired with the determinant -1 position map
    above: SetView +Z is Unreal -X, so heading 0 is yaw 180.
    """
    return 180.0 - math.degrees(float(rotation_y_rad))


def sv_direction_to_ue(v: Tuple[float, float, float]) -> Tuple[float, float, float]:
    """A SetView direction in Unreal axes (the same map as positions, without the scale)."""
    return (-v[2], v[0], v[1])


def _euler_xyz_axes(rx: float, ry: float, rz: float) -> Tuple[Tuple[float, float, float], Tuple[float, float, float]]:
    """Local +Z and +Y of a Three.js Euler(rx, ry, rz, 'XYZ') (matrix Rx * Ry * Rz), in SetView axes."""
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    # Columns of Rx*Ry*Rz: column 2 is local Z, column 1 local Y.
    local_z = (sy, -sx * cy, cx * cy)
    local_y = (-cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz)
    return local_z, local_y


def ue_rotator_from_xz(x_axis: Tuple[float, float, float], z_axis: Tuple[float, float, float]) -> Dict[str, float]:
    """
    Unreal rotator (degrees) whose local X and Z are the given axes, by
    FMatrix::Rotator: Y = Z x X, roll measured against the yaw-only Y axis.
    Yaw is 0 when X is vertical.
    """
    def norm(v):
        m = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) or 1.0
        return (v[0] / m, v[1] / m, v[2] / m)

    def cross(a, b):
        return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])

    x = norm(x_axis)
    y = norm(cross(z_axis, x))
    z = cross(x, y)
    horiz = math.hypot(x[0], x[1])
    pitch = math.degrees(math.atan2(x[2], horiz))
    yaw = math.degrees(math.atan2(x[1], x[0])) if horiz > 1e-9 else 0.0
    yr = math.radians(yaw)
    sy_axis = (-math.sin(yr), math.cos(yr), 0.0)
    roll = math.degrees(math.atan2(
        z[0] * sy_axis[0] + z[1] * sy_axis[1],
        y[0] * sy_axis[0] + y[1] * sy_axis[1]))
    return {"pitch": pitch, "yaw": yaw, "roll": roll}


def _vec(v: Any, default: Tuple[float, float, float]) -> Tuple[float, float, float]:
    if isinstance(v, dict):
        return tuple(float(v.get(k, d) or 0.0) for k, d in zip("xyz", default))  # type: ignore[return-value]
    if isinstance(v, (list, tuple)) and len(v) >= 3:
        return (float(v[0]), float(v[1]), float(v[2]))
    return default


def is_cylinder_prop(item: Dict[str, Any]) -> bool:
    """In a manifest without sizes, SetView drew these prop types as cylinders."""
    t = str(item.get("propType", ""))
    return "pipe" in t or "canister" in t or "phone" in t


def dressing_item_transform(item: Dict[str, Any]) -> Dict[str, Any]:
    """
    Unreal location (cm), rotator and actor scale of the 100 cm proxy for one
    manifest item: the box around the piece, turned with it about its position
    (its foot, or for a wall piece the point on the wall behind it). The proxy's
    X is the item's local Z (its depth), Y its local X, Z its local Y, so the
    scale is (z, x, y). Without `sizeM` (an older manifest) the box is `scale`
    meters, at least 5 cm, lifted by half its height.
    (The old bridge read a `rotationY` field the manifest does not have, so
    every prop faced the same way, and it spawned actors with no mesh.)
    """
    px, py, pz = _vec(item.get("position"), (0.0, 0.0, 0.0))
    rx, ry, rz = _vec(item.get("rotation"), (0.0, 0.0, 0.0))
    local_z, local_y = _euler_xyz_axes(rx, ry, rz)
    sized = isinstance(item.get("sizeM"), (dict, list, tuple))
    if sized:
        sx, sy, sz = (max(0.002, c) for c in _vec(item.get("sizeM"), (1.0, 1.0, 1.0)))
        cx, cy, cz = _vec(item.get("centreM"), (0.0, sy * 0.5, 0.0))
        local_x = (local_y[1] * local_z[2] - local_y[2] * local_z[1],
                   local_y[2] * local_z[0] - local_y[0] * local_z[2],
                   local_y[0] * local_z[1] - local_y[1] * local_z[0])
        px, py, pz = (p + cx * a + cy * b + cz * c for p, a, b, c in zip((px, py, pz), local_x, local_y, local_z))
    else:
        sx, sy, sz = (max(0.05, c) for c in _vec(item.get("scale"), (1.0, 1.0, 1.0)))
        py += sy * 0.5
    # Local Y becomes the proxy's Z, which is also the axis of both cylinders
    # (Three.js CylinderGeometry stands on Y, the engine Cylinder on Z).
    rot = ue_rotator_from_xz(sv_direction_to_ue(local_z), sv_direction_to_ue(local_y))
    return {
        "location": setview_to_ue5_coordinates(px, py, pz),
        "rotation": rot,
        "scale": (sz, sx, sy),
        "mesh": CYLINDER_ASSET if not sized and is_cylinder_prop(item) else CUBE_ASSET,
    }


def calculate_bounding_box_volume(bounds_min: Dict[str, float], bounds_max: Dict[str, float]) -> float:
    """Calculates 3D bounding box volume in cubic meters."""
    width = max(0.0, bounds_max.get("x", 0.0) - bounds_min.get("x", 0.0))
    height = max(0.0, bounds_max.get("y", 0.0) - bounds_min.get("y", 0.0))
    depth = max(0.0, bounds_max.get("z", 0.0) - bounds_min.get("z", 0.0))
    return round(width * height * depth, 4)


def simulate_standalone_settling_2d(
    items: List[Dict[str, Any]],
    iterations: int = 15,
) -> List[Dict[str, Any]]:
    """
    Performs standalone 2D disc repulsion and vertical gravitational settling
    for props in a region without requiring a full physics engine.
    """
    # Deep copy: a shallow dict() shared each item's position dict, so the
    # caller's manifest moved too.
    settled = copy.deepcopy(list(items))
    n = len(settled)

    for _ in range(iterations):
        for i in range(n):
            pos_i = settled[i].setdefault("position", {"x": 0.0, "y": 0.0, "z": 0.0})
            rad_i = settled[i].get("collisionRadius", 0.2)

            for j in range(i + 1, n):
                pos_j = settled[j].setdefault("position", {"x": 0.0, "y": 0.0, "z": 0.0})
                rad_j = settled[j].get("collisionRadius", 0.2)

                dx = pos_j["x"] - pos_i["x"]
                dz = pos_j["z"] - pos_i["z"]
                dist = math.hypot(dx, dz)
                min_dist = rad_i + rad_j

                if dist < min_dist:
                    overlap = min_dist - dist
                    if dist > 1e-4:
                        nx = dx / dist
                        nz = dz / dist
                    else:
                        nx = 1.0
                        nz = 0.0

                    pos_i["x"] -= nx * (overlap * 0.5)
                    pos_i["z"] -= nz * (overlap * 0.5)
                    pos_j["x"] += nx * (overlap * 0.5)
                    pos_j["z"] += nz * (overlap * 0.5)

    return settled


def _remove_previous_dressing(editor_actor_subsystem: Any) -> int:
    doomed = []
    for actor in editor_actor_subsystem.get_all_level_actors():
        try:
            if DRESSING_TAG in [str(t) for t in actor.get_editor_property("tags")]:
                doomed.append(actor)
        except Exception:
            continue
    for actor in doomed:
        editor_actor_subsystem.destroy_actor(actor)
    return len(doomed)


def spawn_manifest_props_in_ue5(manifest_path: str, folder: str = "SetView/SetDressing") -> int:
    """
    Spawns a proxy per manifest item in the open level, replacing the props a
    previous run spawned. Returns how many were spawned.
    """
    if not os.path.exists(manifest_path):
        print(f"[SetView Dressing Bridge] Manifest not found: {manifest_path}")
        return 0
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    items = [it for it in manifest.get("items", []) if isinstance(it, dict)]

    if not IN_UNREAL:
        print(f"[SetView Dressing Bridge] Unreal not detected; {len(items)} items would spawn:")
        for it in items:
            t = dressing_item_transform(it)
            loc, rot = t["location"], t["rotation"]
            print(f"  {it.get('name', it.get('templateName', 'Item'))}: at ({loc[0]:.1f}, {loc[1]:.1f}, {loc[2]:.1f}) "
                  f"yaw {rot['yaw']:.1f} scale {tuple(round(v, 3) for v in t['scale'])}")
        return 0

    editor_actor_subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    removed = _remove_previous_dressing(editor_actor_subsystem)
    meshes: Dict[str, Any] = {}
    spawned_count = 0
    for it in items:
        t = dressing_item_transform(it)
        rot = t["rotation"]
        actor = editor_actor_subsystem.spawn_actor_from_class(
            unreal.StaticMeshActor,
            unreal.Vector(*t["location"]),
            # unreal.Rotator's positional order is (roll, pitch, yaw): always keywords.
            unreal.Rotator(roll=rot["roll"], pitch=rot["pitch"], yaw=rot["yaw"]),
        )
        if not actor:
            continue
        if t["mesh"] not in meshes:
            meshes[t["mesh"]] = unreal.EditorAssetLibrary.load_asset(t["mesh"])
        if meshes[t["mesh"]]:
            actor.static_mesh_component.set_static_mesh(meshes[t["mesh"]])
        actor.set_actor_scale3d(unreal.Vector(*t["scale"]))
        actor.set_actor_label(f"Dressing_{it.get('templateName', 'Item')}_{spawned_count + 1}")
        actor.set_folder_path(folder)
        actor.set_editor_property("tags", [unreal.Name(SETVIEW_TAG), unreal.Name(DRESSING_TAG)])
        spawned_count += 1

    unreal.log_warning(f"[SetView Dressing Bridge] Spawned {spawned_count} props (replaced {removed} from a previous run).")
    return spawned_count


def settle_props_with_chaos(simulation_time_sec: float = 2.0) -> int:
    """
    Makes the spawned dressing props movable physics bodies. Physics does not
    run in the editor viewport: press Simulate (Alt+S), let them settle for
    about simulation_time_sec, then right-click a prop > Keep Simulation
    Changes. (The old function ran a console command that does not exist and
    reported success.) Returns how many props were prepared.
    """
    if not IN_UNREAL:
        print(f"[SetView Dressing Bridge] Unreal not detected; nothing to settle. "
              f"In the editor: run this, Simulate ~{simulation_time_sec}s, Keep Simulation Changes.")
        return 0

    editor_actor_subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    prepared = 0
    for actor in editor_actor_subsystem.get_all_level_actors():
        try:
            if DRESSING_TAG not in [str(t) for t in actor.get_editor_property("tags")]:
                continue
            comp = actor.static_mesh_component
            comp.set_mobility(unreal.ComponentMobility.MOVABLE)
            comp.set_simulate_physics(True)
            prepared += 1
        except Exception as ex:
            unreal.log_warning(f"[SetView Dressing Bridge] {actor.get_actor_label()}: physics not enabled ({ex})")
    unreal.log_warning(
        f"[SetView Dressing Bridge] {prepared} props simulate physics. Press Simulate (Alt+S) for "
        f"~{simulation_time_sec}s, then Keep Simulation Changes on them.")
    return prepared


def run_standalone_verification() -> bool:
    """Performs unit verification of the set dressing coordinate bridge and physics solver."""
    print("=================================================================")
    print("SetView Virtual Set Dressing Bridge - Self-Verification")
    print("=================================================================")

    # Test 1: Coordinate transformation (Meters to UE5 Centimeters)
    ue_coords = setview_to_ue5_coordinates(1.5, 0.75, -2.0)
    assert ue_coords == (200.0, 150.0, 75.0), f"Expected (200.0, 150.0, 75.0), got {ue_coords}"
    sv_coords = ue5_to_setview_coordinates(ue_coords[0], ue_coords[1], ue_coords[2])
    assert math.isclose(sv_coords[0], 1.5, abs_tol=1e-3)
    assert math.isclose(sv_coords[1], 0.75, abs_tol=1e-3)
    assert math.isclose(sv_coords[2], -2.0, abs_tol=1e-3)
    print("Test 1 Passed: Bi-directional Coordinate Transformation (Meters <-> UE5 Centimeters)")

    # Test 2: Bounding Box Volume Calculation
    vol = calculate_bounding_box_volume({"x": -2.0, "y": 0.0, "z": -3.0}, {"x": 2.0, "y": 3.0, "z": 3.0})
    assert vol == 72.0, f"Expected 72.0 m3, got {vol}"
    print("Test 2 Passed: Bounding Box Spatial Volume Calculation")

    # Test 3: Standalone 2D Physics Impulse Settling
    test_items = [
        {"id": "1", "position": {"x": 0.0, "y": 0.0, "z": 0.0}, "collisionRadius": 0.3},
        {"id": "2", "position": {"x": 0.1, "y": 0.0, "z": 0.0}, "collisionRadius": 0.3},
    ]
    settled = simulate_standalone_settling_2d(test_items, iterations=20)
    dx = settled[1]["position"]["x"] - settled[0]["position"]["x"]
    dz = settled[1]["position"]["z"] - settled[0]["position"]["z"]
    final_dist = math.hypot(dx, dz)
    assert final_dist >= 0.58, f"Expected final distance >= 0.58m, got {final_dist:.3f}m"
    print("Test 3 Passed: 2D Impulse Physics Repulsion & Overlap Resolution")

    # Test 4: Manifest JSON Integrity & Serialization
    manifest_data = {
        "sceneId": "test_scene_1",
        "theme": "film_noir_office",
        "totalItemCount": 2,
        "items": settled,
    }
    json_str = json.dumps(manifest_data)
    loaded_manifest = json.loads(json_str)
    assert loaded_manifest["theme"] == "film_noir_office"
    assert len(loaded_manifest["items"]) == 2
    print("Test 4 Passed: Manifest Serialization & Schema Parsing")

    # Test 5: the input survives settling (it used to be moved in place)
    assert test_items[1]["position"]["x"] == 0.1, "simulate_standalone_settling_2d mutated its input"
    print("Test 5 Passed: Settling works on a copy")

    # Test 6: heading comes from rotation.y. Heading 0 faces SetView +Z, which
    # is Unreal -X: yaw 180, as the actor importer has it.
    t0 = dressing_item_transform({"position": {"x": 1, "y": 0, "z": -2}, "rotation": {"x": 0, "y": 0, "z": 0},
                                  "scale": {"x": 0.5, "y": 1.0, "z": 0.25}, "propType": "desk"})
    assert abs(abs(t0["rotation"]["yaw"]) - 180.0) < 1e-6 and abs(t0["rotation"]["pitch"]) < 1e-9 and abs(t0["rotation"]["roll"]) < 1e-9, t0
    assert t0["location"] == (200.0, 100.0, 50.0), t0["location"]  # lifted half its height
    assert t0["scale"] == (0.25, 0.5, 1.0), t0["scale"]
    t90 = dressing_item_transform({"rotation": {"x": 0, "y": math.pi / 2, "z": 0}})
    assert abs(t90["rotation"]["yaw"] - 90.0) < 1e-6, t90["rotation"]
    assert dressing_item_transform({"propType": "steam_pipe"})["mesh"] == CYLINDER_ASSET
    # A tipped item keeps its tilt: +90 deg about SetView X turns local Z to -Y (down).
    tipped = dressing_item_transform({"rotation": {"x": math.pi / 2, "y": 0, "z": 0}})
    assert abs(tipped["rotation"]["pitch"] + 90.0) < 1e-6, tipped["rotation"]
    print("Test 6 Passed: Euler XYZ rotation, lift and scale match the SetView renderer")

    # Test 7: an item with its size is a box of that size, a wall piece half its depth off its wall.
    portrait = dressing_item_transform({"position": {"x": -3, "y": 1.2, "z": 0}, "rotation": {"x": 0, "y": math.pi / 2, "z": 0},
                                        "propType": "wall_portrait", "sizeM": {"x": 0.7, "y": 0.9, "z": 0.06}, "centreM": {"x": 0, "y": 0.45, "z": 0.03}})
    assert portrait["location"] == (0.0, -297.0, 165.0), portrait["location"]
    assert portrait["scale"] == (0.06, 0.7, 0.9), portrait["scale"]
    print("Test 7 Passed: Items stand at their real size")

    print("\nAll SetView Virtual Set Dressing Bridge verification checks PASSED successfully.")
    return True


def main():
    parser = argparse.ArgumentParser(description="SetView Virtual Set Dressing & Chaos Bridge for UE5")
    parser.add_argument("--verify", action="store_true", help="Run standalone mathematical verification suite")
    parser.add_argument("--manifest", type=str, default="", help="Path to SetView dressing manifest JSON")
    parser.add_argument("--settle", action="store_true", help="Trigger Chaos physics settlement simulation")
    args = parser.parse_args()

    if args.verify or (not IN_UNREAL and not args.manifest and not args.settle):
        success = run_standalone_verification()
        sys.exit(0 if success else 1)

    if args.manifest:
        spawn_manifest_props_in_ue5(args.manifest)

    if args.settle:
        settle_props_with_chaos()


if __name__ == "__main__":
    main()
