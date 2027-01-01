#!/usr/bin/env python3
"""
Headless Unreal ground truth for the SetView importer: four imports with
UnrealEditor-Cmd, each checked with test/check-import-report.py against the
import_report.json it wrote, to which test/unreal-play.py adds what the cameras
and actors do when Unreal plays the sequence:
  1. the sample scene (test/sample_scene.setview.json);
  2. a .setviewpkg of a stage with LED walls that show a picture;
  3. a .setviewpkg of the sample scene whose location original is a textured GLB;
  4. a .setviewpkg of it whose original is a vertex-coloured PLY.
The packages are built by test/make-sample-package.ts. The last two carry the
set and three acting people as models (the first with the people's pictures,
which macOS's sips makes readable for Unreal), and on top of the scene a
two-mesh GLB with a picture and some glass placed twice, an OBJ upload, and the
Photo original registered by a centimetre Z-up conversion and an Align.

  npm run verify:unreal
  python3 test/unreal-headless.py [--engine <UnrealEditor-Cmd>] [--project <.uproject>]

Before the first import the importer is compiled with Unreal's own Python
(3.11, beside the editor): syntax newer than that passes CI but breaks inside
Unreal, so a SyntaxError stops the run. SETVIEW_IMPORT_PHOTO is removed from
the environment of every import and every check, so the run always exercises
the Photo original.

Needs Unreal Engine 5.8 and a project with PythonScriptPlugin and
SequencerScripting enabled (defaults: the /Volumes/Unreal paths, or
SETVIEW_UE_EDITOR and SETVIEW_UE_PROJECT). Not part of CI. Each import
replaces the previous one of the same scene in that project
(/Game/SetView/Unreal_Handoff_Verification_Scene, with its Set, People, Kit
and Photo folders). Uploaded models are shared between scenes in
/Game/SetView/Props/<model id>/v<crc>, which the importer never deletes, so
the run leaves /Game/SetView/Props/custom_model_1 and
/Game/SetView/Props/custom_model_2 in the project. This script deletes those
two folders, and nothing else, before its first import, so every run imports
the models afresh (the GLB package imports them, the PLY package reuses them).

An editor that crashes unattended sends its log (file paths, the project's
name) and a memory dump to Epic by itself: that is Unreal's default, and these
imports switch it off (NOTHING_SENT). The crash still counts as a failure here.

Exit 0 when all four imports match, 1 otherwise, 2 when Unreal is not found.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DEFAULT_ENGINE = '/Volumes/Unreal/UE_5.8/Engine/Binaries/Mac/UnrealEditor-Cmd'
DEFAULT_PROJECT = '/Volumes/Unreal/SetView/SetView/SetView.uproject'
IMPORTER = os.path.join(REPO, 'Content', 'Python', 'import_setview.py')
IMPORT_AND_PLAY = os.path.join(REPO, 'test', 'unreal-play.py')
CHECKER = os.path.join(REPO, 'test', 'check-import-report.py')
PHOTO_SWITCH = 'SETVIEW_IMPORT_PHOTO'
# For this run only: no crash report and no usage data to Epic.
NOTHING_SENT = ('-ini:EditorSettings:[/Script/UnrealEd.CrashReportsPrivacySettings]:bSendUnattendedBugReports=False,'
                '[/Script/UnrealEd.AnalyticsPrivacySettings]:bSendUsageData=False')
# The fixture models' folders under the project's Content: MODEL_PROPS_ROOT
# (/Game/SetView/Props) and ascii_asset_name of the pinned upload ids
# custom-model-1 and custom-model-2 (test/import-test.py asserts both names).
FIXTURE_MODEL_FOLDERS = (('SetView', 'Props', 'custom_model_1'), ('SetView', 'Props', 'custom_model_2'))


def unreal_python(engine):
    """Unreal's own interpreter: <Engine>/Binaries/ThirdParty/Python3/Mac/bin/python3, Engine
    being three levels up from UnrealEditor-Cmd (Engine/Binaries/Mac/UnrealEditor-Cmd)."""
    engine_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(engine))))
    return os.path.join(engine_dir, 'Binaries', 'ThirdParty', 'Python3', 'Mac', 'bin', 'python3')


def compile_with_unreal_python(engine):
    """False when the importer does not compile with Unreal's Python; True when it does or
    when that interpreter is not there (the check is then skipped, with a message)."""
    py = unreal_python(engine)
    if not os.path.exists(py):
        print(f"Unreal's Python not found ({py}): the Python 3.11 compile check was skipped.")
        return True
    code = "import sys; compile(open(sys.argv[1], encoding='utf-8').read(), sys.argv[1], 'exec'); print(sys.version.split()[0])"
    res = subprocess.run([py, '-I', '-B', '-c', code, IMPORTER], capture_output=True, text=True, timeout=300)
    if res.returncode != 0:
        print(f"import_setview.py does not compile with Unreal's Python ({py}):")
        print((res.stdout + res.stderr).strip())
        return False
    print(f"import_setview.py compiles with Unreal's Python {res.stdout.strip()}.")
    return True


def environment_without_photo_switch():
    """os.environ without SETVIEW_IMPORT_PHOTO, for the imports and the checks alike."""
    env = dict(os.environ)
    value = env.pop(PHOTO_SWITCH, None)
    if value is not None:
        print(f'note: {PHOTO_SWITCH}={value} ignored: verify:unreal always checks the Photo original')
    return env


def delete_fixture_model_folders(project):
    """Removes the fixture models' asset folders from the project (only those two), so the
    run imports them afresh. Returns the folders it deleted."""
    content = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(project)), 'Content'))
    deleted = []
    for parts in FIXTURE_MODEL_FOLDERS:
        folder = os.path.realpath(os.path.join(content, *parts))
        if not folder.startswith(content + os.sep):
            raise RuntimeError(f'refusing to delete {folder}: not inside {content}')
        if os.path.isdir(folder):
            shutil.rmtree(folder)
            deleted.append(folder)
    return deleted


def run_import(engine, project, scene_path, log_path, env):
    env = dict(env, SETVIEW_JSON=scene_path)
    # The -script path must be absolute: UE resolves relative ones against Engine/Binaries/Mac.
    cmd = [engine, project, '-run=pythonscript', f'-script={IMPORT_AND_PLAY}', '-nullrhi', '-unattended', '-nosplash', '-stdout', NOTHING_SENT]
    with open(log_path, 'w', encoding='utf-8') as log:
        res = subprocess.run(cmd, env=env, stdout=log, stderr=subprocess.STDOUT, cwd=os.path.dirname(log_path), timeout=900)
    summary = ''
    with open(log_path, encoding='utf-8', errors='replace') as log:
        for line in log:
            if "[SetView] Imported '" in line:
                summary = line.strip().split('[SetView] ', 1)[-1]
    return res.returncode, summary


def report_summary(report_path):
    """One line from import_report.json: prop kinds, models imported or reused, the Photo
    original (route, imported, visible, vertex colours) and whether the scan is visible."""
    try:
        with open(report_path, encoding='utf-8') as f:
            r = json.load(f)
    except (OSError, ValueError) as e:
        return f'report unreadable ({e})'
    props = r.get('props') or []
    kinds = [p.get('kind') for p in props if isinstance(p, dict)]
    models = r.get('models') or {}
    model_text = ', '.join(
        f"{key} {'imported' if (entry or {}).get('importedThisRun') else 'reused'}"
        + (f" (error: {entry.get('error')})" if (entry or {}).get('error') else '')
        for key, entry in models.items()) or 'none'
    photo = r.get('photo')
    if not isinstance(photo, dict):
        photo_text = 'none'
    else:
        photo_text = (f"{photo.get('route')}, {'imported' if photo.get('imported') else 'not imported'}, "
                      f"{'visible' if photo.get('visible') else 'hidden'}, vertex colours {photo.get('vertexColors')}")
        if photo.get('problem') or photo.get('error'):
            photo_text += f" ({photo.get('problem') or photo.get('error')})"
    scan = r.get('scan') or {}
    whole = r.get('set')
    people = [a['person'] for a in r.get('spawned') or [] if a.get('person')]
    set_text = 'none' if not whole else f"{len(whole['things'])} things" if whole.get('imported') else f"not imported ({whole.get('error')})"
    leds = [t['led'] for t in (whole or {}).get('things') or [] if t.get('led')]
    if leds:
        set_text += f" ({len(leds)} LED walls, {sum(bool(led.get('shows')) for led in leds)} with the picture right for every camera)"
    return (f"set: {set_text}; people: {', '.join(p['person'] for p in people) or 'none'} ({sum(p.get('textures') or 0 for p in people)} pictures); "
            f"props {len(props)} ({kinds.count('set')} of the set, {kinds.count('model')} models, {kinds.count('steps')} steps, {kinds.count('proxy')} proxies); "
            f"models: {model_text}; photo: {photo_text}; scan visible: {scan.get('visible')}; "
            f"sequence played at {len(r.get('played') or [])} moments; warnings: {len(r.get('warnings') or [])}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--engine', default=os.environ.get('SETVIEW_UE_EDITOR', DEFAULT_ENGINE))
    ap.add_argument('--project', default=os.environ.get('SETVIEW_UE_PROJECT', DEFAULT_PROJECT))
    args = ap.parse_args()
    if not (os.path.exists(args.engine) and os.path.exists(args.project)):
        print(f'Unreal not found (engine {args.engine}, project {args.project}): nothing checked.')
        sys.exit(2)
    if not compile_with_unreal_python(args.engine):
        sys.exit(1)
    env = environment_without_photo_switch()
    report = os.path.join(os.path.dirname(args.project), 'Saved', 'SetViewTemp', 'import_report.json')
    ok = True
    with tempfile.TemporaryDirectory() as tmp:
        scenes, making = [os.path.join(REPO, 'test', 'sample_scene.setview.json')], []
        for name, extra in (('sample-led.setviewpkg', ['--leds', 'picture']), ('sample.setviewpkg', ['--pictures'] if shutil.which('sips') else []),
                            ('sample-ply.setviewpkg', ['--photo-format', 'ply'])):
            scenes.append(os.path.join(tmp, name))
            making.append(subprocess.Popen(['node', '--experimental-strip-types', '--no-warnings', os.path.join(REPO, 'test', 'make-sample-package.ts'), scenes[-1]] + extra,
                                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, cwd=REPO))
        said = [run.communicate()[0] for run in making]
        for run, text in zip(making, said):
            if run.returncode != 0:
                print(f'make-sample-package.ts failed ({os.path.basename(run.args[4])}):', text)
                sys.exit(1)
        for folder in delete_fixture_model_folders(args.project):
            print(f'deleted {folder}: the fixture models import afresh in this run')
        for scene in scenes:
            name = os.path.basename(scene)
            if os.path.exists(report):
                os.remove(report)
            code, summary = run_import(args.engine, args.project, scene, os.path.join(tmp, f'{name}.log'), env)
            print(f'{name}: UnrealEditor-Cmd exit {code}; {summary or "no import summary in the log"}')
            if code != 0 or not os.path.exists(report):
                shutil.copy(os.path.join(tmp, f'{name}.log'), os.path.join(REPO, f'unreal-{name}.log'))
                print(f'  FAILED: see unreal-{name}.log')
                ok = False
                continue
            check = subprocess.run([sys.executable, CHECKER, scene, report], capture_output=True, text=True, env=env)
            print('  ' + check.stdout.strip().replace('\n', '\n  '))
            if check.stderr.strip():
                print('  ' + check.stderr.strip().replace('\n', '\n  '))
            print('  report: ' + report_summary(report))
            ok = ok and check.returncode == 0 and 'the sequence was not played' not in check.stdout
    print('Unreal ground truth: PASS' if ok else 'Unreal ground truth: FAIL')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
