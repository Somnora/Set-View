"""
SetView Unreal Engine 5 nDisplay Stage Automation Companion Script
===================================================================

Reads the .ndisplay XML SetView's ICVFX studio exports (src/icvfxEngine.ts
generateNDisplayConfigXml) and lays the stage out in the open level: an
nDisplay root actor, a thin proxy panel per LED screen at its location and
heading, and a CineCamera for tracking, sized to the exported focal length.

Schema read (what icvfxEngine.ts writes):
  <nDisplay version>
    <cluster><nodes><node id name address port master>
      <window ...><viewport id x y width height projection [camera] /></window>
    </node></nodes></cluster>
    <scene>
      <screens><screen id name>
        <size width height /> (cm)  <resolution width height /> (px)
        <location x y z /> (cm, Unreal axes)  <rotation pitch yaw roll />
        <geometry type radius arc pitch_mm nits />
      </screen></screens>
      <cameras><camera id name tracking_device tracking_entity focal_length /></cameras>
    </scene>
    <projection><policy id type [screen] [camera] [overscan] /></projection>
    <icvfx><stage name enabled lut white_point overscan_percent /></icvfx>
  </nDisplay>
The flat layout an earlier version of this script expected (<screens> and
<cameras> at the root, size="w,h" attributes) is still read.

Usage in Unreal Engine 5 (nDisplay plugin enabled), Output Log -> Python:
    import setview_ndisplay_setup
    setview_ndisplay_setup.setup_ndisplay_stage("path/to/stage.ndisplay")

Outside the editor it validates the file and prints the stage:
    python3 setview_ndisplay_setup.py stage.ndisplay
"""

import os
import sys
import xml.etree.ElementTree as ET
from typing import Any, Dict, List, Optional

try:
    import unreal  # type: ignore
    UNREAL_AVAILABLE = True
except ImportError:
    unreal = None
    UNREAL_AVAILABLE = False

SETVIEW_TAG = "SetView"
STAGE_TAG = "SetView:nDisplay"
CUBE_ASSET = "/Engine/BasicShapes/Cube.Cube"
PANEL_THICKNESS_CM = 5.0


def _f(el: Optional[ET.Element], attr: str, default: float = 0.0) -> float:
    if el is None:
        return default
    try:
        return float(el.attrib.get(attr, default))
    except (TypeError, ValueError):
        return default


def _csv_floats(text: str, count: int, default: float = 0.0) -> List[float]:
    parts = [p for p in str(text).replace("x", ",").split(",") if p.strip()]
    out = []
    for i in range(count):
        try:
            out.append(float(parts[i]))
        except (IndexError, ValueError):
            out.append(default)
    return out


def parse_ndisplay_config(config_path: str) -> Dict[str, Any]:
    """
    Parses a SetView .ndisplay file into nodes, screens, cameras, projection
    policies and the ICVFX stage settings. Raises on a missing or malformed file.
    """
    if not os.path.exists(config_path):
        raise FileNotFoundError(f"Config file not found: {config_path}")
    root = ET.parse(config_path).getroot()

    stage_el = root.find("icvfx/stage")
    stage: Dict[str, Any] = {
        "name": (stage_el.attrib.get("name") if stage_el is not None else None) or root.attrib.get("name", "SetView_LED_Volume"),
        "version": root.attrib.get("version", "5.0"),
        "lut": stage_el.attrib.get("lut", "") if stage_el is not None else "",
        "white_point": stage_el.attrib.get("white_point", "") if stage_el is not None else "",
        "overscan_percent": _f(stage_el, "overscan_percent", 10.0),
        "nodes": [],
        "screens": [],
        "cameras": [],
        "policies": [],
    }

    for node in root.findall("cluster/nodes/node"):
        viewports = []
        for vp in node.findall("window/viewport") + node.findall("viewports/viewport"):
            if "width" in vp.attrib:
                x, y, w, h = _f(vp, "x"), _f(vp, "y"), _f(vp, "width"), _f(vp, "height")
            else:  # legacy pos="x,y" size="WxH"
                x, y = _csv_floats(vp.attrib.get("pos", "0,0"), 2)
                w, h = _csv_floats(vp.attrib.get("size", "1920x1080"), 2)
            viewports.append({
                "id": vp.attrib.get("id", ""),
                "screen": vp.attrib.get("screen", ""),
                "camera": vp.attrib.get("camera", ""),
                "projection": vp.attrib.get("projection", ""),
                "x": x, "y": y, "width": w, "height": h,
            })
        stage["nodes"].append({
            "id": node.attrib.get("id", ""),
            "name": node.attrib.get("name", ""),
            "ip": node.attrib.get("address", node.attrib.get("addr", "127.0.0.1")),
            "port": int(_f(node, "port", 41000)),
            "primary": (node.attrib.get("master", node.attrib.get("primary", "false"))).lower() == "true",
            "viewports": viewports,
        })

    for screen in root.findall("scene/screens/screen"):
        geo = screen.find("geometry")
        stage["screens"].append({
            "id": screen.attrib.get("id", ""),
            "name": screen.attrib.get("name", screen.attrib.get("id", "")),
            "size_cm": [_f(screen.find("size"), "width"), _f(screen.find("size"), "height")],
            "resolution_px": [int(_f(screen.find("resolution"), "width")), int(_f(screen.find("resolution"), "height"))],
            "location_cm": [_f(screen.find("location"), "x"), _f(screen.find("location"), "y"), _f(screen.find("location"), "z")],
            "rotation": {
                "pitch": _f(screen.find("rotation"), "pitch"),
                "yaw": _f(screen.find("rotation"), "yaw"),
                "roll": _f(screen.find("rotation"), "roll"),
            },
            "geometry": {
                "type": geo.attrib.get("type", "flat") if geo is not None else "flat",
                "radius_cm": _f(geo, "radius"),
                "arc_deg": _f(geo, "arc"),
                "pitch_mm": _f(geo, "pitch_mm"),
                "nits": _f(geo, "nits"),
            },
        })
    for screen in root.findall("screens/screen"):  # legacy flat layout
        w, h = _csv_floats(screen.attrib.get("size", "10,5"), 2)
        pos = _csv_floats(screen.attrib.get("pos", "0,0,0"), 3)
        rot = _csv_floats(screen.attrib.get("rot", "0,0,0"), 3)
        stage["screens"].append({
            "id": screen.attrib.get("id", ""),
            "name": screen.attrib.get("id", ""),
            "size_cm": [w * 100.0, h * 100.0],
            "resolution_px": [0, 0],
            "location_cm": [v * 100.0 for v in pos],
            "rotation": {"pitch": rot[0], "yaw": rot[1], "roll": rot[2]},
            "geometry": {"type": screen.attrib.get("type", "flat"), "radius_cm": 0.0, "arc_deg": 0.0, "pitch_mm": 0.0, "nits": 0.0},
        })

    for cam in root.findall("scene/cameras/camera") + root.findall("cameras/camera"):
        stage["cameras"].append({
            "id": cam.attrib.get("id", ""),
            "name": cam.attrib.get("name", cam.attrib.get("id", "")),
            "tracking_device": cam.attrib.get("tracking_device", ""),
            "tracking_entity": cam.attrib.get("tracking_entity", cam.attrib.get("tracking_subject", "")),
            "focal_length_mm": _f(cam, "focal_length", 35.0),
        })

    for policy in root.findall("projection/policy"):
        stage["policies"].append(dict(policy.attrib))

    return stage


def _remove_previous_stage(editor_actor_subsystem: Any) -> int:
    doomed = []
    for actor in editor_actor_subsystem.get_all_level_actors():
        try:
            if STAGE_TAG in [str(t) for t in actor.get_editor_property("tags")]:
                doomed.append(actor)
        except Exception:
            continue
    for actor in doomed:
        editor_actor_subsystem.destroy_actor(actor)
    return len(doomed)


def setup_ndisplay_stage(config_path: str) -> bool:
    """Builds the stage in the open level (a re-run replaces the previous one)."""
    stage = parse_ndisplay_config(config_path)
    name = stage["name"]
    summary = (f"[SetView] nDisplay stage '{name}': {len(stage['nodes'])} node(s), "
               f"{len(stage['screens'])} screen(s), {len(stage['cameras'])} camera(s)")

    if not UNREAL_AVAILABLE:
        print(summary)
        for s in stage["screens"]:
            loc = s["location_cm"]
            print(f"  screen {s['id']}: {s['size_cm'][0]:.0f} x {s['size_cm'][1]:.0f} cm "
                  f"({s['resolution_px'][0]} x {s['resolution_px'][1]} px, {s['geometry']['type']}) "
                  f"at ({loc[0]:.1f}, {loc[1]:.1f}, {loc[2]:.1f}) yaw {s['rotation']['yaw']:.1f}")
        return True

    editor_actor_subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    if not editor_actor_subsystem:
        unreal.log_error("[SetView] EditorActorSubsystem unavailable.")
        return False
    removed = _remove_previous_stage(editor_actor_subsystem)
    folder = f"SetView/nDisplay/{name}"

    def place(actor: Any, label: str) -> Any:
        actor.set_actor_label(label)
        actor.set_folder_path(folder)
        actor.set_editor_property("tags", [unreal.Name(SETVIEW_TAG), unreal.Name(STAGE_TAG)])
        return actor

    root_class = getattr(unreal, "DisplayClusterRootActor", None)
    if root_class is None:
        root_class = unreal.load_class(None, "/Script/DisplayCluster.DisplayClusterRootActor")
    if root_class:
        root_actor = editor_actor_subsystem.spawn_actor_from_class(
            root_class, unreal.Vector(0.0, 0.0, 0.0), unreal.Rotator(roll=0.0, pitch=0.0, yaw=0.0))
        if root_actor:
            place(root_actor, f"NDisplay_{name}")
    else:
        unreal.log_warning("[SetView] DisplayClusterRootActor not found: enable the nDisplay plugin. Screens are still laid out.")

    cube = unreal.EditorAssetLibrary.load_asset(CUBE_ASSET)
    for s in stage["screens"]:
        rot = s["rotation"]
        panel = editor_actor_subsystem.spawn_actor_from_class(
            unreal.StaticMeshActor,
            unreal.Vector(*s["location_cm"]),
            unreal.Rotator(roll=rot["roll"], pitch=rot["pitch"], yaw=rot["yaw"]))
        place(panel, f"LED_{s['id']}")
        if cube:
            panel.static_mesh_component.set_static_mesh(cube)
        # The panel faces along its local X (the screen's heading); the 100 cm
        # cube is scaled to a thin slab. A curved screen is laid out as its chord.
        panel.set_actor_scale3d(unreal.Vector(PANEL_THICKNESS_CM / 100.0, s["size_cm"][0] / 100.0, s["size_cm"][1] / 100.0))

    cam = stage["cameras"][0] if stage["cameras"] else None
    cine_cam = editor_actor_subsystem.spawn_actor_from_class(
        unreal.CineCameraActor,
        unreal.Vector(0.0, -500.0, 150.0),  # 5 m back, 1.5 m up, looking along +Y
        unreal.Rotator(roll=0.0, pitch=0.0, yaw=90.0))  # positional order is (roll, pitch, yaw)
    if cine_cam:
        place(cine_cam, f"Tracking_{cam['id'] if cam else 'CineCamera'}")
        if cam:
            cine_cam.get_cine_camera_component().set_editor_property("current_focal_length", cam["focal_length_mm"])

    unreal.log_warning(f"{summary}; replaced {removed} actor(s) from a previous run.")
    return True


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else "stage.ndisplay"
    if not os.path.exists(target):
        print(f"[SetView] Configuration file not found at: {target}")
        sys.exit(1)
    try:
        ok = setup_ndisplay_stage(target)
    except ET.ParseError as e:
        print(f"[SetView] Not a valid .ndisplay XML file: {e}")
        sys.exit(1)
    sys.exit(0 if ok else 1)
