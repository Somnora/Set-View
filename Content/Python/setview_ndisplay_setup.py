# -*- coding: utf-8 -*-
"""
SetView LED volume -> Unreal Engine 5: sets up the stage's nDisplay configuration.

Takes the .ndisplay file of SetView's ICVFX studio (src/icvfxExports.ts writes it; a script downloaded in the
studio has it built in). In Unreal, on Windows or Linux with the nDisplay plugin switched on, it

  1. imports the file as an nDisplay configuration in /Game/SetView/nDisplay. An older one is never replaced:
     the addresses and settings somebody entered there stay, the new one gets the next number;
  2. puts it in the open level at the origin, where the scene importer puts the set. The stage of an earlier run
     is taken out of the level (its asset stays);
  3. adds an ICVFX camera, the inner frustum, that follows the scene's own CineCamera, with the stage's overscan.

Import the scene first (import_setview.py), so that its cameras are in the level.

nDisplay does not exist for the Mac. There, and outside Unreal, the file is checked and described, no more.

Usage in Unreal (Output Log -> Python):
    import setview_ndisplay_setup
    setview_ndisplay_setup.setup_ndisplay_stage("path/to/stage.ndisplay")

Outside Unreal:
    python3 setview_ndisplay_setup.py stage.ndisplay
"""

import json
import math
import os
import re
import sys
import tempfile
from typing import Any, Dict, List, Optional, Tuple

try:
    import unreal  # type: ignore
    UNREAL_AVAILABLE = True
except ImportError:
    unreal = None
    UNREAL_AVAILABLE = False

SETVIEW_TAG = "SetView"
STAGE_TAG = "SetView:nDisplay"
ASSET_FOLDER = "/Game/SetView/nDisplay"
CONFIG_VERSION = "5.00"  # the only one Unreal 5 writes, and it knows no newer one
MAX_WINDOW_PX = 16384  # the widest picture a graphics card holds


def read_stage(path: str) -> Dict[str, Any]:
    """The nDisplay part of a .ndisplay file. Raises ValueError with the reason when it is not one."""
    with open(path, "r", encoding="utf-8-sig") as f:
        text = f.read()
    if text.lstrip().startswith("<"):
        raise ValueError("this file is XML, the form SetView wrote until the end of 2026. Unreal 5 reads JSON only: "
                         "export the stage again in SetView's ICVFX studio.")
    try:
        config = json.loads(text)["nDisplay"]
    except (ValueError, KeyError, TypeError) as e:
        raise ValueError(f"not an nDisplay configuration ({type(e).__name__}: {e})") from e
    if not isinstance(config, dict):
        raise ValueError("not an nDisplay configuration")
    return config


def _viewports(config: Dict[str, Any]) -> List[Tuple[str, str, Dict[str, Any]]]:
    """(render computer, viewport, its settings) of the whole cluster."""
    nodes = (config.get("cluster") or {}).get("nodes") or {}
    return [(node_id, vp_id, vp) for node_id, node in nodes.items() for vp_id, vp in (node.get("viewports") or {}).items()]


def _screen_of(viewport: Dict[str, Any]) -> str:
    policy = viewport.get("projectionPolicy") or {}
    parameters = policy.get("parameters") or {}
    return str(parameters.get("screen") or parameters.get("mesh_component") or "")


def problems(config: Dict[str, Any]) -> List[str]:
    """What would keep the stage from running, in plain words; empty when nothing does."""
    out: List[str] = []
    if config.get("version") != CONFIG_VERSION:
        out.append(f"version {config.get('version')!r}: Unreal 5 reads {CONFIG_VERSION!r} only")
    screens = (config.get("scene") or {}).get("screens") or {}
    cluster = config.get("cluster") or {}
    nodes = cluster.get("nodes") or {}
    if not nodes:
        out.append("no render computer: every LED wall is switched off")
    elif (cluster.get("primaryNode") or {}).get("id") not in nodes:
        out.append("the primary computer is not one of the render computers")
    # Unreal's names do not tell capitals from small letters.
    names = [n.lower() for n in screens] + [vp_id.lower() for _, vp_id, _ in _viewports(config)]
    for name in sorted({n for n in names if names.count(n) > 1}):
        out.append(f"the name {name} is used twice")
    drawn = set()
    for node_id, node in nodes.items():
        window = node.get("window") or {}
        w, h = int(window.get("w", 0)), int(window.get("h", 0))
        if w <= 0 or h <= 0:
            out.append(f"{node_id} has no picture")
        if max(w, h) > MAX_WINDOW_PX:
            out.append(f"{node_id}: {w} x {h} pixels is more than a graphics card can hold ({MAX_WINDOW_PX})")
        taken: List[Tuple[int, int, int, int]] = []
        for vp_id, vp in (node.get("viewports") or {}).items():
            r = vp.get("region") or {}
            x, y, rw, rh = (int(r.get(k, 0)) for k in ("x", "y", "w", "h"))
            if x < 0 or y < 0 or x + rw > w or y + rh > h:
                out.append(f"{vp_id} reaches outside the window of {node_id}")
            if any(x < ox + ow and ox < x + rw and y < oy + oh and oy < y + rh for ox, oy, ow, oh in taken):
                out.append(f"{vp_id} lies over another viewport of {node_id}")
            taken.append((x, y, rw, rh))
            screen = _screen_of(vp)
            if screen not in screens:
                out.append(f"{vp_id} draws on {screen or 'no screen'}, which does not exist")
            drawn.add(screen)
    out.extend(f"nothing is drawn on {s}" for s in screens if s not in drawn)
    return out


def describe(config: Dict[str, Any]) -> List[str]:
    """The stage in a few lines: what it is, its render computers and its screens."""
    custom = config.get("customParameters") or {}
    nodes = (config.get("cluster") or {}).get("nodes") or {}
    screens = (config.get("scene") or {}).get("screens") or {}
    lines = [f"[SetView] LED stage '{custom.get('setview_stage') or config.get('description', '')}': "
             f"{len(screens)} screen(s) on {len(nodes)} render computer(s)"]
    for node_id, node in nodes.items():
        window = node.get("window") or {}
        lines.append(f"  {node_id} ({node.get('host')}): {window.get('w')} x {window.get('h')} px, {len(node.get('viewports') or {})} viewport(s)")
    for name, s in screens.items():
        at, turned, size = s["location"], s["rotation"], s["size"]
        lines.append(f"    {name}: {size['width']:.0f} x {size['height']:.0f} cm at ({at['x']:.0f}, {at['y']:.0f}, {at['z']:.0f}), "
                     f"yaw {turned['yaw']:.1f}, pitch {turned['pitch']:.0f}")
    return lines


def overscan_multiplier(fov_deg: float, percent: float) -> float:
    """
    What nDisplay multiplies the lens's angle by so that the picture is `percent` wider on each side of its middle,
    as SetView draws it: SetView widens the picture (the tangent), nDisplay the angle.
    """
    half = math.radians(min(170.0, max(1.0, fov_deg))) / 2.0
    return math.atan(math.tan(half) * (1.0 + max(0.0, percent) / 100.0)) / half


# --- In Unreal -------------------------------------------------------------------

def _tags(actor: Any) -> List[str]:
    try:
        return [str(t) for t in actor.get_editor_property("tags")]
    except Exception:
        return []


def _import_config(path: str, stage_name: str) -> Optional[Any]:
    """The file as a new asset; None when Unreal did not take it."""
    base = "nDisplay_" + (re.sub(r"[^A-Za-z0-9]+", "_", stage_name).strip("_") or "Stage")
    name, n = base, 2
    while unreal.EditorAssetLibrary.does_asset_exist(f"{ASSET_FOLDER}/{name}"):
        name, n = f"{base}_{n}", n + 1
    task = unreal.AssetImportTask()
    task.set_editor_property("filename", os.path.abspath(path))
    task.set_editor_property("destination_path", ASSET_FOLDER)
    task.set_editor_property("destination_name", name)
    task.set_editor_property("automated", True)
    task.set_editor_property("save", True)
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    return unreal.EditorAssetLibrary.load_asset(f"{ASSET_FOLDER}/{name}")


def add_component(blueprint: Any, component_class: Any, name: str) -> None:
    """A new component in a Blueprint asset, compiled and saved. Raises when Unreal refuses."""
    subobjects = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem)
    handles = subobjects.k2_gather_subobject_data_for_blueprint(blueprint)
    handle, reason = subobjects.add_new_subobject(unreal.AddNewSubobjectParams(
        parent_handle=handles[0], new_class=component_class, blueprint_context=blueprint))
    if str(reason):
        raise RuntimeError(str(reason))
    subobjects.rename_subobject(handle, unreal.Text(name))
    unreal.BlueprintEditorLibrary.compile_blueprint(blueprint)
    unreal.EditorAssetLibrary.save_loaded_asset(blueprint)


def _follow_camera(stage: Any, camera: Any, percent: float) -> None:
    """Ties the stage's ICVFX camera to a CineCamera of the level."""
    component = stage.get_components_by_class(unreal.DisplayClusterICVFXCameraComponent)[0]
    settings = component.get_editor_property("camera_settings")
    settings.set_editor_property("external_camera_actor", camera)
    frustum = settings.get_editor_property("custom_frustum")
    fov = camera.get_cine_camera_component().get_editor_property("field_of_view")
    frustum.set_editor_property("enable", percent > 0)
    frustum.set_editor_property("field_of_view_multiplier", overscan_multiplier(float(fov), percent))
    settings.set_editor_property("custom_frustum", frustum)
    component.set_editor_property("camera_settings", settings)


def _set_up(path: str, config: Dict[str, Any]) -> bool:
    if not hasattr(unreal, "DisplayClusterRootActor"):
        if sys.platform == "darwin":
            unreal.log_warning("[SetView] nDisplay does not exist for the Mac: the stage was checked, nothing was imported. "
                               "Run this in Unreal on the Windows or Linux computer that drives the wall.")
        else:
            unreal.log_error("[SetView] The nDisplay plugin is off. Switch it on (Edit, Plugins, nDisplay), restart Unreal and run this again.")
        return False
    custom = config.get("customParameters") or {}
    name = custom.get("setview_stage") or "LED stage"
    asset = _import_config(path, name)
    if asset is None:
        unreal.log_error("[SetView] Unreal did not import the stage: the lines above say why.")
        return False

    level = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    there = level.get_all_level_actors()
    cameras = [a for a in there if isinstance(a, unreal.CineCameraActor) and SETVIEW_TAG in _tags(a)]
    wanted = custom.get("setview_camera")
    camera = next((c for c in cameras if str(c.get_actor_label()) == wanted), cameras[0] if cameras else None)
    by_hand = ("Open the asset, add an ICVFX Camera component, and in the level pick your CineCamera in it "
               "(In Camera VFX, Cine Camera Actor).")
    try:
        add_component(asset, unreal.DisplayClusterICVFXCameraComponent, "ICVFX_Camera")
        framed = True
    except Exception as e:
        framed = False
        unreal.log_warning(f"[SetView] The inner frustum could not be added ({e}). {by_hand}")

    for old in [a for a in there if STAGE_TAG in _tags(a)]:
        level.destroy_actor(old)
    # From its class: spawn_actor_from_object crashes an editor without a window (measured on 5.8).
    stage = level.spawn_actor_from_class(unreal.EditorAssetLibrary.load_blueprint_class(f"{ASSET_FOLDER}/{asset.get_name()}"),
                                         unreal.Vector(0.0, 0.0, 0.0), unreal.Rotator(roll=0.0, pitch=0.0, yaw=0.0))
    if stage is None:
        unreal.log_error(f"[SetView] {asset.get_name()} was imported but could not be put in the level: drag it in from {ASSET_FOLDER}.")
        return False
    stage.set_actor_label(f"nDisplay {name}")
    stage.set_folder_path(SETVIEW_TAG)
    stage.set_editor_property("tags", [unreal.Name(SETVIEW_TAG), unreal.Name(STAGE_TAG)])

    follows = "nothing yet: import the scene first (import_setview.py), then run this again"
    if framed and camera is not None:
        try:
            _follow_camera(stage, camera, float(custom.get("setview_overscan_percent") or 0.0))
            follows = str(camera.get_actor_label())
        except Exception as e:
            unreal.log_warning(f"[SetView] The inner frustum could not be tied to {camera.get_actor_label()} ({e}). {by_hand}")
    unreal.log_warning(f"[SetView] {asset.get_name()} is in the level. Its inner frustum follows {follows}. "
                       f"Every render computer still has the address 127.0.0.1: enter the real ones in {ASSET_FOLDER}/{asset.get_name()}.")
    return True


def setup_ndisplay_stage(config_path: str) -> bool:
    """Checks the stage, says what it is, and in Unreal imports it and puts it in the open level."""
    say = unreal.log_warning if UNREAL_AVAILABLE else print
    try:
        config = read_stage(config_path)
    except (OSError, ValueError) as e:
        say(f"[SetView] {config_path}: {e}")
        return False
    for line in describe(config):
        say(line)
    wrong = problems(config)
    for line in wrong:
        say(f"[SetView] Problem: {line}")
    if wrong:
        return False
    return _set_up(config_path, config) if UNREAL_AVAILABLE else True


def setup_ndisplay_text(text: str) -> bool:
    """The same for a stage that comes as text, as it does in the script SetView's ICVFX studio hands out."""
    with tempfile.TemporaryDirectory(prefix="setview_") as folder:
        path = os.path.join(folder, "stage.ndisplay")
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return setup_ndisplay_stage(path)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python3 setview_ndisplay_setup.py /path/to/stage.ndisplay")
        sys.exit(1)
    _ok = setup_ndisplay_stage(sys.argv[1])
    if not UNREAL_AVAILABLE:
        sys.exit(0 if _ok else 1)
