#!/usr/bin/env python3
"""
Headless Unreal ground truth for the SetView importer: imports the sample
scene (test/sample_scene.setview.json) and a .setviewpkg of it (built by
test/make-sample-package.ts) with UnrealEditor-Cmd, and checks each run's
import_report.json with test/check-import-report.py.

  npm run verify:unreal
  python3 test/unreal-headless.py [--engine <UnrealEditor-Cmd>] [--project <.uproject>]

Needs Unreal Engine 5.8 and a project with PythonScriptPlugin and
SequencerScripting enabled (defaults: the /Volumes/Unreal paths, or
SETVIEW_UE_EDITOR and SETVIEW_UE_PROJECT). Not part of CI. Each import
replaces the previous one of the same scene in that project
(/Game/SetView/Unreal_Handoff_Verification_Scene); nothing else is touched.
Exit 0 when both imports match, 1 otherwise, 2 when Unreal is not found.
"""
import argparse
import os
import shutil
import subprocess
import sys
import tempfile

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DEFAULT_ENGINE = '/Volumes/Unreal/UE_5.8/Engine/Binaries/Mac/UnrealEditor-Cmd'
DEFAULT_PROJECT = '/Volumes/Unreal/SetView/SetView/SetView.uproject'


def run_import(engine, project, scene_path, log_path):
    env = dict(os.environ, SETVIEW_JSON=scene_path)
    # The -script path must be absolute: UE resolves relative ones against Engine/Binaries/Mac.
    cmd = [engine, project, '-run=pythonscript', f"-script={os.path.join(REPO, 'Content', 'Python', 'import_setview.py')}",
           '-nullrhi', '-unattended', '-nosplash', '-stdout']
    with open(log_path, 'w', encoding='utf-8') as log:
        res = subprocess.run(cmd, env=env, stdout=log, stderr=subprocess.STDOUT, cwd=os.path.dirname(log_path), timeout=900)
    summary = ''
    with open(log_path, encoding='utf-8', errors='replace') as log:
        for line in log:
            if "[SetView] Imported '" in line:
                summary = line.strip().split('[SetView] ', 1)[-1]
    return res.returncode, summary


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--engine', default=os.environ.get('SETVIEW_UE_EDITOR', DEFAULT_ENGINE))
    ap.add_argument('--project', default=os.environ.get('SETVIEW_UE_PROJECT', DEFAULT_PROJECT))
    args = ap.parse_args()
    if not (os.path.exists(args.engine) and os.path.exists(args.project)):
        print(f'Unreal not found (engine {args.engine}, project {args.project}): nothing checked.')
        sys.exit(2)
    report = os.path.join(os.path.dirname(args.project), 'Saved', 'SetViewTemp', 'import_report.json')
    ok = True
    with tempfile.TemporaryDirectory() as tmp:
        pkg = os.path.join(tmp, 'sample.setviewpkg')
        res = subprocess.run(['node', '--experimental-strip-types', '--no-warnings', os.path.join(REPO, 'test', 'make-sample-package.ts'), pkg],
                             capture_output=True, text=True, cwd=REPO)
        if res.returncode != 0:
            print('make-sample-package.ts failed:', res.stdout, res.stderr)
            sys.exit(1)
        for scene in (os.path.join(REPO, 'test', 'sample_scene.setview.json'), pkg):
            name = os.path.basename(scene)
            if os.path.exists(report):
                os.remove(report)
            code, summary = run_import(args.engine, args.project, scene, os.path.join(tmp, f'{name}.log'))
            print(f'{name}: UnrealEditor-Cmd exit {code}; {summary or "no import summary in the log"}')
            if code != 0 or not os.path.exists(report):
                shutil.copy(os.path.join(tmp, f'{name}.log'), os.path.join(REPO, f'unreal-{name}.log'))
                print(f'  FAILED: see unreal-{name}.log')
                ok = False
                continue
            check = subprocess.run([sys.executable, os.path.join(REPO, 'test', 'check-import-report.py'), scene, report], capture_output=True, text=True)
            print('  ' + check.stdout.strip().replace('\n', '\n  '))
            ok = ok and check.returncode == 0
    print('Unreal ground truth: PASS' if ok else 'Unreal ground truth: FAIL')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
