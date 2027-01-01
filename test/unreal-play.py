"""
Runs inside Unreal for npm run verify:unreal (test/unreal-headless.py): imports
the scene named by SETVIEW_JSON through import_setview.py, as a headless import
does, then plays the sequence it made with Unreal's own player and adds what the
cameras and actors do there to import_report.json (`played`). Nothing is saved
after the import. test/check-import-report.py compares it with SetView's moves,
and test/import-test.py runs this file against its fake `unreal`.
"""
import json
import os
import runpy
import sys

import unreal  # type: ignore

IMPORTER = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'Content', 'Python', 'import_setview.py')
MOMENTS = 12


def _xyz(v):
    return [v.x, v.y, v.z]


def play(report):
    """Every camera and actor of the report, in its order, at MOMENTS + 1 frames from the first to the last."""
    sequence = unreal.EditorAssetLibrary.load_asset(report['sequencePath'])
    world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    player, _actor = unreal.LevelSequencePlayer.create_level_sequence_player(world, sequence, unreal.MovieSceneSequencePlaybackSettings())
    placed = {str(a.get_actor_label()): a for a in unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors()}
    moments = []
    for i in range(MOMENTS + 1):
        frame = round(i * report['endFrame'] / MOMENTS)
        at = unreal.MovieSceneSequencePlaybackParams()
        at.set_editor_property('position_type', unreal.MovieScenePositionType.FRAME)
        at.set_editor_property('frame', unreal.FrameTime(unreal.FrameNumber(frame)))
        at.set_editor_property('update_method', unreal.UpdatePositionMethod.SCRUB)
        player.set_playback_position(at)
        rows = []
        for spawned in report['spawned']:
            actor = placed[spawned['label']]
            rot = actor.get_actor_rotation()
            row = {'loc': _xyz(actor.get_actor_location()), 'rot': {'pitch': rot.pitch, 'yaw': rot.yaw, 'roll': rot.roll},
                   'scale': _xyz(actor.get_actor_scale3d())}
            if spawned['class'] == 'CineCameraActor':
                lens = actor.get_cine_camera_component()
                row.update(focalLengthMm=lens.current_focal_length, focusCm=lens.focus_settings.manual_focus_distance)
            elif spawned['class'] == 'SkeletalMeshActor':
                row['joints'] = {}
                for name in spawned['person']['joints']:
                    row['joints'][name] = _xyz(actor.skeletal_mesh_component.get_socket_location(name))
            rows.append(row)
        moments.append({'frame': frame, 'spawned': rows})
    return moments


def add_played():
    path = os.path.join(unreal.Paths.project_saved_dir(), 'SetViewTemp', 'import_report.json')
    with open(path, encoding='utf-8') as f:
        report = json.load(f)
    report['played'] = play(report)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=2)


if __name__ == '__main__':
    sys.argv = [IMPORTER]
    try:
        runpy.run_path(IMPORTER, run_name='__main__')
    except SystemExit as done:
        if done.code:
            raise
    add_played()
