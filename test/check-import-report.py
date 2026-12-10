#!/usr/bin/env python3
"""
Checks an Unreal import against what SetView expects: reads the scene that
was imported (a .setview.json or a .setviewpkg) and the import_report.json a
headless UnrealEditor-Cmd run wrote, and compares every spawned camera, actor,
light, wall, prop, the scan mesh and its moved furniture, within tolerance.

  python3 test/check-import-report.py <scene.setview.json|.setviewpkg> <import_report.json>

Expected values come from import_setview.py's pure helpers (sv_to_ue_location,
actor_placeholder_transform, light_spec, wall_box_transforms,
prop_proxy_transform, apply_furniture). test/bridges-test.py checks those
helpers against SetView's own TypeScript, so this closes the chain: SetView's
numbers, then the importer's maths, then what Unreal actually built.

Orientation is compared by basis vectors, not Euler angles: Unreal hands
gimbal-locked rotators (a lying actor) back as a different but equal triple.
Exit code 0 when everything matches, 1 with a list of mismatches otherwise.
"""
import json
import math
import os
import sys

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, os.path.join(REPO_ROOT, 'Content', 'Python'))
import import_setview as m  # noqa: E402

LOC_TOL_CM = 0.5
AXIS_TOL = 1e-3
SCALE_TOL = 1e-4
BOUNDS_TOL_CM = 1.0


def basis(rot):
    """Unreal's FRotationMatrix axes (X forward, Z up) for a rotator in degrees."""
    p, y, r = (math.radians(rot[k]) for k in ('pitch', 'yaw', 'roll'))
    cp, sp, cy, sy, cr, sr = math.cos(p), math.sin(p), math.cos(y), math.sin(y), math.cos(r), math.sin(r)
    x = (cp * cy, cp * sy, sp)
    z = (-(cr * sp * cy + sr * sy), cy * sr - cr * sp * sy, cr * cp)
    return x, z


def as_rot(t):
    """A (pitch, yaw, roll) tuple from the importer's helpers as a rotator dict."""
    return {'pitch': t[0], 'yaw': t[1], 'roll': t[2]}


class Checker:
    def __init__(self):
        self.fails = []
        self.checked = 0

    def near(self, a, b, tol, what):
        self.checked += 1
        if not (abs(a - b) <= tol):
            self.fails.append(f'{what}: {a} vs {b} (tolerance {tol})')

    def vec(self, a, b, tol, what):
        for i, (x, y) in enumerate(zip(a, b)):
            self.near(x, y, tol, f'{what}[{i}]')

    def orient(self, got, want, what):
        gx, gz = basis(got)
        wx, wz = basis(want)
        self.vec(gx, wx, AXIS_TOL, f'{what} forward')
        self.vec(gz, wz, AXIS_TOL, f'{what} up')

    def eq(self, a, b, what):
        self.checked += 1
        if a != b:
            self.fails.append(f'{what}: {a!r} vs {b!r}')


def piece_aabb(loc, rot, scale):
    """Axis-aligned bounds (cm) of a 100 cm engine cube at loc, turned by yaw, scaled in metres."""
    yaw = math.radians(rot[1])
    hx, hy, hz = scale[0] * 50.0, scale[1] * 50.0, scale[2] * 50.0
    ex = abs(math.cos(yaw)) * hx + abs(math.sin(yaw)) * hy
    ey = abs(math.sin(yaw)) * hx + abs(math.cos(yaw)) * hy
    return [loc[0] - ex, loc[1] - ey, loc[2] - hz], [loc[0] + ex, loc[1] + ey, loc[2] + hz]


def union(boxes):
    lo = [min(b[0][i] for b in boxes) for i in range(3)]
    hi = [max(b[1][i] for b in boxes) for i in range(3)]
    return lo, hi


def scan_aabb(meshes):
    pts = []
    for mesh in meshes:
        p = mesh['positions']
        for i in range(0, len(p) - 2, 3):
            pts.append(m.sv_to_ue_location({'x': p[i], 'y': p[i + 1], 'z': p[i + 2]}))
    lo = [min(q[i] for q in pts) for i in range(3)]
    hi = [max(q[i] for q in pts) for i in range(3)]
    return lo, hi


def check(scene, report):
    c = Checker()
    counts = report.get('counts', {})
    cams = scene.get('cameras', [])
    actors = scene.get('actors', [])
    lights = [l for l in scene.get('lights', []) if isinstance(l, dict)]
    walls = [w for w in (scene.get('architecture') or {}).get('walls', []) if isinstance(w, dict)]
    props = [p for p in scene.get('props') or [] if isinstance(p, dict) and p.get('visible') is not False]
    dims = scene.get('propDimensionsM') or {}

    c.eq(counts.get('cameras'), len(cams), 'camera count')
    c.eq(counts.get('actors'), len(actors), 'actor count')
    c.eq(counts.get('lights'), len(lights), 'light count')
    c.eq(counts.get('props'), len(props), 'prop count')

    spawned = report.get('spawned', [])
    for i, cam in enumerate(cams):
        got = spawned[i] if i < len(spawned) else None
        if not got:
            c.fails.append(f'camera {cam.get("name")} missing from the report')
            continue
        c.eq(got['class'], 'CineCameraActor', f'camera {i} class')
        c.vec(got['loc'], m.sv_to_ue_location(cam.get('position', {})), LOC_TOL_CM, f'camera {cam.get("name")} location')
        c.orient(got['rot'], as_rot(m.sv_quat_to_ue_rotator(cam.get('rotation', {}))), f'camera {cam.get("name")}')
    for j, a in enumerate(actors):
        got = spawned[len(cams) + j] if len(cams) + j < len(spawned) else None
        if not got:
            c.fails.append(f'actor {a.get("name")} missing from the report')
            continue
        loc, rot = m.actor_placeholder_transform(
            a.get('position', {}), a.get('rotationY', 0.0), a.get('stance', 'standing'),
            float(a.get('heightM') or m.ACTOR_HEIGHT_M_DEFAULT))
        c.vec(got['loc'], loc, LOC_TOL_CM, f'actor {a.get("name")} location')
        c.orient(got['rot'], as_rot(rot), f'actor {a.get("name")} ({a.get("stance", "standing")})')

    got_lights = report.get('lights', [])
    c.eq(len(got_lights), len(lights), 'lights reported')
    for l, got in zip(lights, got_lights):
        spec = m.light_spec(l)
        name = l.get('name', 'light')
        c.eq(got['class'], spec['class'], f'light {name} class')
        c.vec(got['loc'], spec['location'], LOC_TOL_CM, f'light {name} location')
        c.orient(got['rot'], as_rot(spec['rotator']), f'light {name}')
        c.near(got.get('intensity', -1), spec['candela'], 0.5, f'light {name} intensity (cd)')
        c.near(got.get('kelvin', -1), spec['kelvin'], 0.5, f'light {name} temperature (K)')
        c.eq(got.get('useTemperature'), True, f'light {name} uses temperature')
        c.eq('CANDELAS' in str(got.get('intensityUnits')), True, f'light {name} intensity in candelas')
        if spec['class'] == 'SpotLight':
            c.near(got.get('outerConeDeg', -1), spec['outerConeDeg'], 0.01, f'light {name} outer cone')
            c.near(got.get('innerConeDeg', -1), spec['innerConeDeg'], 0.01, f'light {name} inner cone')

    gw = report.get('walls') or {}
    pieces = [m.wall_box_transforms(w) for w in walls]
    c.eq(gw.get('count'), len(walls), 'wall count')
    c.eq(gw.get('pieces'), sum(len(p) for p in pieces), 'wall piece count')
    c.eq(counts.get('wallPieces'), sum(len(p) for p in pieces), 'wall pieces in counts')
    c.eq(gw.get('openings'), sum(len(w.get('doors') or []) + len(w.get('windows') or []) for w in walls), 'opening count')
    all_boxes = []
    for w, ps, got in zip(walls, pieces, gw.get('walls', [])):
        boxes = [piece_aabb(*t) for t in ps]
        all_boxes += boxes
        c.eq(got['pieces'], len(ps), f'wall {w.get("name")} pieces')
        c.eq(got['openings'], len(w.get('doors') or []) + len(w.get('windows') or []), f'wall {w.get("name")} openings')
        if boxes and got.get('bounds'):
            lo, hi = union(boxes)
            c.vec(got['bounds']['min'], lo, BOUNDS_TOL_CM, f'wall {w.get("name")} bounds min')
            c.vec(got['bounds']['max'], hi, BOUNDS_TOL_CM, f'wall {w.get("name")} bounds max')
    if all_boxes and gw.get('bounds'):
        lo, hi = union(all_boxes)
        c.vec(gw['bounds']['min'], lo, BOUNDS_TOL_CM, 'all walls bounds min')
        c.vec(gw['bounds']['max'], hi, BOUNDS_TOL_CM, 'all walls bounds max')

    got_props = report.get('props', [])
    c.eq(len(got_props), len(props), 'props reported')
    for p, got in zip(props, got_props):
        loc, rot, scale, _sized = m.prop_proxy_transform(p, dims)
        name = p.get('name', 'prop')
        c.vec(got['loc'], loc, LOC_TOL_CM, f'prop {name} location')
        c.orient(got['rot'], as_rot(rot), f'prop {name}')
        c.vec(got['scale'], scale, SCALE_TOL, f'prop {name} scale')

    scan_b64 = scene.get('scanData')
    if scan_b64:
        meshes = m.decode_scan_data(scan_b64)
        placements = (scene.get('scan') or {}).get('furniture')
        moved = m.apply_furniture(meshes, placements)
        gs = report.get('scan') or {}
        c.eq(gs.get('imported'), True, 'scan imported')
        if gs.get('bounds'):
            lo, hi = scan_aabb(moved)
            c.vec(gs['bounds']['min'], lo, BOUNDS_TOL_CM, 'scan mesh bounds min')
            c.vec(gs['bounds']['max'], hi, BOUNDS_TOL_CM, 'scan mesh bounds max')
            if placements:
                # The move must reach the geometry: the unmoved scan has different bounds.
                ulo, uhi = scan_aabb(meshes)
                differs = any(abs(a - b) > BOUNDS_TOL_CM for a, b in zip(ulo + uhi, lo + hi))
                c.eq(differs, True, 'fixture: moved furniture changes the scan bounds')
                if differs:
                    unmoved = all(abs(a - b) <= BOUNDS_TOL_CM for a, b in zip(gs['bounds']['min'] + gs['bounds']['max'], ulo + uhi))
                    c.eq(unmoved, False, 'Unreal got the moved furniture, not the scan as captured')
        facing = gs.get('facing')
        if isinstance(facing, dict):
            # Unreal's own normals must point the way SetView's faces do (right-handed
            # vector area of the scan as captured, mapped into Unreal).
            sv = [0.0, 0.0, 0.0]
            for mesh in moved:
                pts = [tuple(mesh['positions'][i:i + 3]) for i in range(0, len(mesh['positions']) - 2, 3)]
                sv = [a + b for a, b in zip(sv, m.vector_area(pts, list(mesh['indices'])))]
            want = m.sv_direction_to_ue(tuple(sv))
            got = facing.get('normalSum', [0, 0, 0])
            dot = sum(a * b for a, b in zip(got, want))
            norm = math.sqrt(sum(a * a for a in got)) * math.sqrt(sum(b * b for b in want))
            c.eq(norm > 0 and dot / norm > 0.5, True, f'scan faces point the way SetView has them (Unreal normals {got}, expected along {want})')
        else:
            c.fails.append(f'scan facing not read back from Unreal: {facing}')
        want_f = m.furniture_ground_truth(moved, placements)
        got_f = report.get('furniture', [])
        c.eq(len(got_f), len(want_f), 'moved furniture reported')
        for gf, wf in zip(got_f, want_f):
            c.eq(gf['meshIndex'], wf['meshIndex'], 'furniture mesh index')
            c.vec(gf['centerUe'], wf['centerUe'], LOC_TOL_CM, f'furniture {wf["label"]} centre')

    # The only warning a good import may carry: props with no catalog size
    # (an uploaded model), placed as 1 m cubes. Anything else is a mismatch.
    unsized = sum(1 for p in props if not m.prop_proxy_transform(p, dims)[3])
    expected_warnings = [f'{unsized} prop(s) had no catalog size in the file (propDimensionsM): placed as 1 m cubes'] if unsized else []
    c.eq(report.get('warnings'), expected_warnings, 'importer warnings')
    return c


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    scene = m.load_scene_file(sys.argv[1])
    with open(sys.argv[2], encoding='utf-8') as f:
        report = json.load(f)
    c = check(scene, report)
    print(f'{os.path.basename(sys.argv[1])}: {c.checked} values checked against Unreal, {len(c.fails)} mismatched')
    for f in c.fails:
        print('  MISMATCH', f)
    sys.exit(1 if c.fails else 0)


if __name__ == '__main__':
    main()
