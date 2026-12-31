#!/usr/bin/env python3
"""
Checks an Unreal import against what SetView expects: reads the scene that
was imported (a .setview.json or a .setviewpkg) and the import_report.json a
headless UnrealEditor-Cmd run wrote, and compares every spawned camera, actor
(a cylinder, or the person from the package, joint by joint), light, wall, door,
prop (from the package's set, cube proxies, stepped steps and uploaded models)
and piece of set dressing, the scan mesh and its moved furniture, the Photo-mode
original, and what the cameras and actors do when Unreal plays the sequence
(test/unreal-play.py), within tolerance.

  python3 test/check-import-report.py <scene.setview.json|.setviewpkg> <import_report.json>

Expected values come from import_setview.py's pure helpers (sv_to_ue_location,
actor_placeholder_transform, light_spec, wall_box_transforms,
prop_proxy_transform, apply_furniture, prop_import_plan, photo_import_plan,
the recipe transforms and the package readers). test/bridges-test.py checks
those helpers against SetView's own TypeScript (three.js for the recentre,
the node matrices, the PLY reader and setPhoto), so this closes the chain:
SetView's numbers, then the importer's maths, then what Unreal actually built.

The set, models, steps and the Photo original are compared twice: each actor's
transform against the recipe the importer must use, and the world statistics
of what Unreal stored (its StaticMesh LOD 0 read back and placed by the actor:
bounds, area, area-weighted centroid, facing) against the same statistics of
SetView's own transform chain over the packaged bytes (P + Q (S (.) (v - c))
for a prop, M v for the original). A person's joints are compared with the
skeleton and the keys in their file, worked out here by glTF's own rules, on the
actor's path. Facing is judged by winding: Unreal's
windingOutward must be s^3 times SetView's outward term (s = 100 for a glTF
import, SCALE_M_TO_CM for an OBJ the importer wrote), because a file's normals
survive a reversed winding and Unreal culls by winding.

The Photo original is expected whenever photo_import_plan says so, with the
switch as the importer reads it (IMPORT_PHOTO_ORIGINAL and the environment
variable SETVIEW_IMPORT_PHOTO): run the checker with the environment the import
ran with. test/unreal-headless.py removes SETVIEW_IMPORT_PHOTO from both.

Orientation is compared by basis vectors, not Euler angles: Unreal hands
gimbal-locked rotators (a lying actor) back as a different but equal triple.
Exit code 0 when everything matches, 1 with a list of mismatches otherwise.
"""
import bisect
import json
import math
import os
import sys
from typing import Any, Dict, List, Optional, Tuple

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, os.path.join(REPO_ROOT, 'Content', 'Python'))
import import_setview as m  # noqa: E402

Vec3 = Tuple[float, float, float]
Mesh = Tuple[List[Vec3], List[int]]

LOC_TOL_CM = 0.5
AXIS_TOL = 1e-3
# Absolute for the cube proxies (as before P4); relative for the actors of
# models, steps and the Photo original (whose scales run from 0.01 to 20).
SCALE_TOL = 1e-4
COLOR_TOL = 0.005  # linear; one material serves all colors that are the same in 8 bits
BOUNDS_TOL_CM = 1.0
JOINT_TOL_CM = 0.5
CENTROID_TOL_CM = 0.5
AREA_REL_TOL = 1e-3
WINDING_REL_TOL = 1e-2
# A facing term is compared only when it is at least this fraction of the sum
# of its absolute parts: below that its sign says nothing (plan 2e, 11.2).
FACING_MIN_FRACTION = 0.05
TRANSFORM_TOL = 1e-12  # the scene's source transform, echoed in report.photo

# Settled by the pre-build Unreal probe P0 (plan 5.0 and 11.1, UE 5.8 headless,
# 2026-12-10): the textured fixture GLB imported a Texture2D under -nullrhi;
# KHR_materials_unlit materials parent MI_Unlit_Opaque -> M_Unlit; a PLY
# original converted to a GLB keeps its vertex colours.
REQUIRE_TEXTURES = True
REQUIRE_UNLIT_PARENT = True
REQUIRE_VERTEX_COLORS = True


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


def rot_dict(r: Any) -> Optional[Dict[str, float]]:
    """A reported rotator ({pitch, yaw, roll}, or a (pitch, yaw, roll) list) as a dict, or None."""
    if isinstance(r, dict) and all(isinstance(r.get(k), (int, float)) for k in ('pitch', 'yaw', 'roll')):
        return r
    if isinstance(r, (list, tuple)) and len(r) == 3 and all(isinstance(v, (int, float)) for v in r):
        return as_rot(r)
    return None


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _vec3(v: Any) -> Optional[List[float]]:
    if isinstance(v, (list, tuple)) and len(v) == 3 and all(_num(x) for x in v):
        return [float(x) for x in v]
    return None


class Checker:
    def __init__(self):
        self.fails = []
        self.checked = 0
        self.notes = []

    def near(self, a, b, tol, what):
        self.checked += 1
        if not (_num(a) and _num(b)):
            self.fails.append(f'{what}: {a!r} vs {b!r} (not a number)')
        elif not (abs(a - b) <= tol):
            self.fails.append(f'{what}: {a} vs {b} (tolerance {tol})')

    def rel(self, a, b, tol, what):
        """|a - b| <= tol * |b|."""
        self.checked += 1
        if not (_num(a) and _num(b)):
            self.fails.append(f'{what}: {a!r} vs {b!r} (not a number)')
        elif not (abs(a - b) <= tol * abs(b)):
            self.fails.append(f'{what}: {a} vs {b} (relative tolerance {tol})')

    def vec(self, a, b, tol, what):
        if not isinstance(a, (list, tuple)) or len(a) != len(b):
            self.checked += 1
            self.fails.append(f'{what}: {a!r} vs {list(b)!r}')
            return
        for i, (x, y) in enumerate(zip(a, b)):
            self.near(x, y, tol, f'{what}[{i}]')

    def orient(self, got, want, what):
        g = rot_dict(got)
        if g is None:
            self.checked += 1
            self.fails.append(f'{what} rotation: {got!r} is not a rotator')
            return
        gx, gz = basis(g)
        wx, wz = basis(want)
        self.vec(gx, wx, AXIS_TOL, f'{what} forward')
        self.vec(gz, wz, AXIS_TOL, f'{what} up')

    def eq(self, a, b, what):
        self.checked += 1
        if a != b:
            self.fails.append(f'{what}: {a!r} vs {b!r}')

    def note(self, text):
        self.notes.append(text)

    def transform(self, got, want, what):
        """An actor's reported loc/rot/scale against (loc, rot, scale) from a recipe; scale relative."""
        loc, rot, scale = want
        self.vec(got.get('loc'), loc, LOC_TOL_CM, f'{what} location')
        self.orient(got.get('rot'), as_rot(rot), what)
        sc = got.get('scale')
        if not isinstance(sc, (list, tuple)) or len(sc) != 3:
            self.checked += 1
            self.fails.append(f'{what} scale: {sc!r} vs {list(scale)!r}')
            return
        for i, (a, b) in enumerate(zip(sc, scale)):
            self.rel(a, b, SCALE_TOL, f'{what} scale[{i}]')

    def contains(self, outer, inner, what):
        """Unreal's own actor bounds must hold the read-back vertex bounds (within BOUNDS_TOL_CM)."""
        o_lo, o_hi = _vec3((outer or {}).get('min')), _vec3((outer or {}).get('max'))
        i_lo, i_hi = _vec3((inner or {}).get('min')), _vec3((inner or {}).get('max'))
        self.checked += 1
        if not (o_lo and o_hi and i_lo and i_hi):
            self.fails.append(f'{what}: actor bounds {outer!r} or mesh bounds {inner!r} missing')
            return
        if any(o_lo[k] > i_lo[k] + BOUNDS_TOL_CM or o_hi[k] < i_hi[k] - BOUNDS_TOL_CM for k in range(3)):
            self.fails.append(f'{what}: actor bounds {o_lo}..{o_hi} do not contain the mesh {i_lo}..{i_hi}')

    def stats(self, got, want, what) -> bool:
        """Read-back world statistics against SetView's: AABB, area-weighted centroid, area.
        When SetView draws no triangles of it (want bounds None: a model of points or
        lines only) Unreal must have none either, and False is returned so the caller
        skips the comparisons that need triangles (facing, actor bounds)."""
        if want.get('bounds') is None:
            self.eq(got.get('triangles'), 0, f'{what}: triangles in Unreal (SetView draws no triangles of it)')
            return False
        b = got.get('bounds') if isinstance(got.get('bounds'), dict) else {}
        self.vec(b.get('min'), want['bounds']['min'], BOUNDS_TOL_CM, f'{what} bounds min')
        self.vec(b.get('max'), want['bounds']['max'], BOUNDS_TOL_CM, f'{what} bounds max')
        self.vec(got.get('centroid'), want['centroid'], CENTROID_TOL_CM, f'{what} centroid')
        self.rel(got.get('area'), want['area'], AREA_REL_TOL, f'{what} area (cm2)')
        return True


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


# --- SetView's own transform chain (what the read-back statistics must equal) ---------

class StatsUnavailable(Exception):
    """SetView's side of a model's statistics cannot be computed here (Draco or meshopt
    compressed data): its actors' transforms are still compared."""


def _concat(meshes: List[Mesh]) -> Mesh:
    pts: List[Vec3] = []
    tris: List[int] = []
    for p, t in meshes:
        base = len(pts)
        pts.extend(p)
        tris.extend(base + i for i in t)
    return pts, tris


def _per_mesh_node(prims: List[Dict[str, Any]]) -> List[Mesh]:
    """glb_mesh_triangles primitives grouped per mesh node (one Unreal StaticMesh each), in order."""
    groups: Dict[int, Mesh] = {}
    order: List[int] = []
    for prim in prims:
        node = prim['node']
        if node not in groups:
            groups[node] = ([], [])
            order.append(node)
        pts, tris = groups[node]
        base = len(pts)
        pts.extend(tuple(p) for p in prim['points'])
        tris.extend(base + i for i in prim['triangles'])
    return [groups[k] for k in order]


def _obj_text(data: bytes) -> str:
    """An OBJ upload's text as propRenderer reads it (TextDecoder: UTF-8, BOM dropped, bad bytes replaced)."""
    return data.decode('utf-8-sig', errors='replace')


def setview_prop_points(prop: Dict[str, Any], points: List[Vec3], offset: Vec3) -> List[Vec3]:
    """Where SetView draws model-frame points of a prop, in metres: P + Q (S (.) (v - c)).
    c is three's recentre offset (propRenderer.ts parseCustomModel), Q the 'YXZ'
    rotation and S the clamped scale of the prop root (propsManager.ts buildObject)."""
    q = m.sv_prop_quat(prop)
    sx, sy, sz = m.sv_prop_scale(prop)
    pos = m.sv_vec(prop.get('position'))
    out = []
    for v in points:
        r = m._quat_rotate(q, (sx * (v[0] - offset[0]), sy * (v[1] - offset[1]), sz * (v[2] - offset[2])))
        out.append((pos['x'] + r[0], pos['y'] + r[1], pos['z'] + r[2]))
    return out


def setview_photo_points(transform: List[float], points: List[Vec3]) -> List[Vec3]:
    """Where setPhoto draws points of the location's original: M v (column-major M,
    the scene's scan.source.transform; Vector3.applyMatrix4, so M3 v + t for an affine M)."""
    t = [float(x) for x in transform]
    out = []
    for x, y, z in points:
        w = t[3] * x + t[7] * y + t[11] * z + t[15]
        w = 1.0 / w if w else 1.0
        out.append(((t[0] * x + t[4] * y + t[8] * z + t[12]) * w,
                    (t[1] * x + t[5] * y + t[9] * z + t[13]) * w,
                    (t[2] * x + t[6] * y + t[10] * z + t[14]) * w))
    return out


def setview_steps_mesh(prop: Dict[str, Any]) -> Tuple[List[Vec3], List[int], List[Vec3]]:
    """A steps prop as setKit.ts stepBlocks makes it: world points (metres),
    triangles (CCW outward) and world normals (the inverse-transpose of the prop's scale,
    then its rotation)."""
    pts, tris, normals = m.steps_mesh(str(prop.get('assetId')))
    world = setview_prop_points(prop, pts, (0.0, 0.0, 0.0))
    q = m.sv_prop_quat(prop)
    sx, sy, sz = m.sv_prop_scale(prop)
    out_n = []
    for n in normals:
        r = m._quat_rotate(q, (n[0] / sx, n[1] / sy, n[2] / sz))
        ln = math.sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2]) or 1.0
        out_n.append((r[0] / ln, r[1] / ln, r[2] / ln))
    return world, list(tris), out_n


def model_source(package_path: str, key: str) -> Tuple[List[Mesh], Vec3, str, List[str]]:
    """A packaged model as SetView reads it: per Unreal StaticMesh (glTF: per mesh node,
    its primitives together; OBJ: one) the model-frame points and triangles, three's
    recentre offset, the file type, and which meshes one can see through. Raises
    StatsUnavailable for compressed data."""
    idx = m.read_package_index(package_path)
    ent = m.package_prop_entry(idx, key)
    if not ent:
        raise ValueError(f'model {key} is not in {package_path}')
    data = m.read_package_bytes(package_path, ent['entry'])
    file_type = ent['fileType']
    if file_type in ('glb', 'gltf'):
        doc, buffers = m.gltf_document(data, file_type)
        try:
            prims = m.glb_mesh_triangles(doc, buffers)
        except m.ModelFormatError as e:  # Draco / meshopt: Unreal decodes them, this checker cannot
            raise StatsUnavailable(str(e))
        meshes = _per_mesh_node(prims)
        looks = doc.get('materials') or []
        glass = [p['name'] for p in prims if p['material'] is not None and looks[p['material']].get('alphaMode') == 'BLEND']
        bounds = m.gltf_model_bounds(doc, buffers)
    elif file_type == 'obj':
        geom = m.parse_obj_geometry(_obj_text(data))
        p = geom['positions']
        meshes = [([(p[i], p[i + 1], p[i + 2]) for i in range(0, len(p) - 2, 3)], list(geom['triangles']))]
        bounds, glass = m.obj_model_bounds(geom), []
    else:
        raise ValueError(f'model {key} is a {file_type!r} file, which the importer does not import')
    if bounds is None:
        raise StatsUnavailable(f'model {key}: no bounds')
    return meshes, tuple(m.recentre_offset(bounds)), file_type, glass


def photo_source(package_path: str, plan: Dict[str, Any]) -> List[Mesh]:
    """The location's original as setPhoto draws it, per Unreal StaticMesh, in its own
    (model) frame: a GLB per mesh node with node transforms applied, a PLY as one mesh.
    Raises StatsUnavailable for mesh data this checker cannot decode (Draco or meshopt,
    which Unreal and SetView's Photo loader decode), as model_source does."""
    data = m.read_package_bytes(package_path, plan['entry'])
    if plan.get('route') == 'glb':
        doc, buffers = m.gltf_document(data, 'glb')
        try:
            prims = m.glb_mesh_triangles(doc, buffers)
        except m.ModelFormatError as e:  # Draco / meshopt: Unreal decodes them, this checker cannot
            raise StatsUnavailable(str(e))
        return _per_mesh_node(prims)
    if plan.get('route') == 'ply':
        pts, tris = m.ply_mesh_points(m.read_ply_mesh(data))
        return [([tuple(p) for p in pts], list(tris))]
    raise ValueError(f"no import route for the original's format {plan.get('format')!r}")


class Acting:
    """A person's file from the package: where the joints are at a moment, by glTF's rules
    (the skeleton, its keys, and between two keys what lies between them)."""

    def __init__(self, glb: bytes):
        doc, buffers = m.gltf_document(glb, 'glb')
        self.pictures = m.gltf_image_count(doc)
        self.cut_out = sorted(look['name'] for look in doc['materials'] if look.get('alphaMode') == 'MASK')
        self.nodes = doc['nodes']
        self.above = {child: i for i, node in enumerate(self.nodes) for child in node.get('children') or []}
        self.index = {node.get('name'): i for i, node in enumerate(self.nodes)}
        self.keys: Dict[int, Dict[str, Any]] = {}
        for channel in doc['animations'][0]['channels']:
            sampler, target = doc['animations'][0]['samplers'][channel['sampler']], channel['target']
            times = [t for t, in m._accessor_tuples(doc, buffers, sampler['input'], 'no times')]
            self.keys.setdefault(target['node'], {})[target['path']] = (times, m._accessor_tuples(doc, buffers, sampler['output'], 'no keys'))
        self.seconds = max(times[-1] for paths in self.keys.values() for times, _values in paths.values())

    def _local(self, i: int, seconds: float) -> List[float]:
        node = dict(self.nodes[i])
        for path, (times, values) in self.keys.get(i, {}).items():
            after = min(bisect.bisect_left(times, seconds - 1e-6), len(times) - 1)
            before = max(after - 1, 0) if times[after] > seconds + 1e-6 else after
            u = (seconds - times[before]) / (times[after] - times[before]) if after != before else 0.0
            value = [a + (b - a) * u for a, b in zip(values[before], values[after])]
            long = math.hypot(*value) if path == 'rotation' else 1.0
            node[path] = [v / long for v in value]
        return m.gltf_node_local_matrix(node)

    def joint(self, name: str, seconds: float) -> Vec3:
        """In the figure's own space, metres: feet at the origin, facing +Z."""
        i: Optional[int] = self.index[name]
        at = (0.0, 0.0, 0.0)
        while i is not None:
            at = m.mat4_point(self._local(i, seconds), at)
            i = self.above.get(i)
        return at

    def joints_ue(self, actor: Dict[str, Any], scale: float, seconds: float) -> Dict[str, Vec3]:
        """In Unreal's world (cm), for the actor standing where `actor` says."""
        p, heading = m.sv_vec(actor.get('position')), float(actor.get('rotationY') or 0.0)
        c, s = math.cos(heading), math.sin(heading)
        out = {}
        for name in m.REPORT_JOINTS:
            x, y, z = self.joint(name, min(seconds, self.seconds))
            out[name] = m.sv_to_ue_location({'x': p['x'] + scale * (x * c + z * s), 'y': p['y'] + scale * y, 'z': p['z'] + scale * (z * c - x * s)})
        return out


def expected_world_stats(points_m: List[Vec3], triangles: List[int]) -> Dict[str, Any]:
    """m.triangle_stats over sv_to_ue_location(points) (cm), plus 'vectorArea': the
    right-handed vector area in SetView space mapped into Unreal (the way the faces point)."""
    ue = [m.sv_to_ue_location({'x': p[0], 'y': p[1], 'z': p[2]}) for p in points_m]
    st = dict(m.triangle_stats(ue, triangles))
    st['vectorArea'] = list(m.sv_direction_to_ue(tuple(m.vector_area(points_m, triangles))))
    return st


def expected_outward(meshes: List[Mesh]) -> Tuple[float, float]:
    """SetView's outward winding term (plan 2e) summed over meshes, model frame, with the
    sum of its absolute parts: Unreal's windingOutward must be s^3 times the first."""
    total = absolute = 0.0
    for pts, tris in meshes:
        s, a = m.model_frame_outward(pts, tris)
        total += s
        absolute += a
    return total, absolute


def expected_normal_outward(meshes: List[Mesh]) -> Tuple[float, float]:
    """SetView's counterpart of Unreal's normalOutward: over every triangle corner, the
    face's unit normal (right-handed, CCW front) dotted with (corner - c_box), c_box the
    centre of the mesh's corner bounds; summed over meshes, with the sum of absolute parts.
    Unreal's term is s times this when its normals follow the faces."""
    total = absolute = 0.0
    for pts, tris in meshes:
        used = [pts[i] for i in tris]
        if not used:
            continue
        cb = [(min(p[k] for p in used) + max(p[k] for p in used)) / 2.0 for k in range(3)]
        for i in range(0, len(tris) - 2, 3):
            a, b, c = pts[tris[i]], pts[tris[i + 1]], pts[tris[i + 2]]
            ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
            vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
            n = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
            ln = math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])
            if ln == 0.0:
                continue
            for p in (a, b, c):
                t = (n[0] * (p[0] - cb[0]) + n[1] * (p[1] - cb[1]) + n[2] * (p[2] - cb[2])) / ln
                total += t
                absolute += abs(t)
    return total, absolute


def _meaningful(value: float, absolute: float) -> bool:
    return absolute > 0.0 and abs(value) >= FACING_MIN_FRACTION * absolute


def _stats_usable(c: Checker, stats: Any, what: str) -> bool:
    """True when a reported stats block can be compared; 'skipped: <n> vertices' (a mesh
    over REPORT_STATS_MAX_VERTICES) is a note, anything else that is not a dict a mismatch."""
    if isinstance(stats, dict):
        return True
    if isinstance(stats, str) and stats.startswith('skipped'):
        c.note(f'{what}: statistics {stats}: only the transforms were compared')
        return False
    c.checked += 1
    c.fails.append(f'{what}: no statistics read back from Unreal ({stats!r})')
    return False


def _closed_facing(c: Checker, stats: Dict[str, Any], want: float, scale: float, what: str) -> None:
    """Facing of a closed, outward shape (steps, the fixture's models): windingOutward
    positive and s^3 times SetView's term, normalOutward positive."""
    w = stats.get('windingOutward')
    c.eq(_num(w) and w > 0, True, f'{what} faces wound outward (Unreal windingOutward {w!r})')
    c.rel(w, scale ** 3 * want, WINDING_REL_TOL, f'{what} windingOutward against SetView x {scale:g}^3')
    n = stats.get('normalOutward')
    c.eq(_num(n) and n > 0, True, f'{what} normals point outward (Unreal normalOutward {n!r})')


def _actors(c: Checker, got: Dict[str, Any], what: str) -> List[Dict[str, Any]]:
    actors = got.get('actors')
    if not isinstance(actors, list) or not all(isinstance(a, dict) for a in actors):
        c.checked += 1
        c.fails.append(f'{what}: no actors reported ({actors!r})')
        return []
    return actors


def _first_actor_matches(c: Checker, got: Dict[str, Any], actors: List[Dict[str, Any]], what: str) -> None:
    """The prop entry's own loc/rot/scale are its first actor's (report 4.2)."""
    if not actors:
        return
    a0 = actors[0]
    c.vec(got.get('loc'), _vec3(a0.get('loc')) or [math.nan] * 3, 1e-6, f'{what} location is its first actor\'s')
    c.vec(got.get('scale'), _vec3(a0.get('scale')) or [math.nan] * 3, 1e-9, f'{what} scale is its first actor\'s')


def _check_proxy(c: Checker, p: Dict[str, Any], got: Dict[str, Any], plan: Dict[str, Any], dims: Dict[str, Any], name: str) -> None:
    loc, rot, scale, _sized = m.prop_proxy_transform(p, dims, plan.get('dims'))
    c.vec(got.get('loc'), loc, LOC_TOL_CM, f'prop {name} location')
    c.orient(got.get('rot'), as_rot(rot), f'prop {name}')
    c.vec(got.get('scale'), scale, SCALE_TOL, f'prop {name} scale')
    c.vec(got.get('color'), m.linear_rgb(p.get('colorHex') or m.STAND_IN_COLOR), COLOR_TOL, f'prop {name} color')
    if 'fallback' in got:
        c.eq(got.get('fallback'), plan.get('problem'), f'prop {name} fallback reason')


def _check_steps(c: Checker, p: Dict[str, Any], got: Dict[str, Any], plan: Dict[str, Any], kit: Dict[str, Any], name: str) -> None:
    what = f'steps {name}'
    actors = _actors(c, got, what)
    c.eq(len(actors), 1, f'{what}: one actor')
    want_t = m.body_local_actor_transform(p)
    for i, a in enumerate(actors):
        c.transform(a, want_t, f'{what} actor {i}')
    _first_actor_matches(c, got, actors, what)
    kit_id = plan.get('kitId') or p.get('assetId')
    entry = kit.get(kit_id) if isinstance(kit, dict) else None
    if not isinstance(entry, dict):
        c.checked += 1
        c.fails.append(f'{what}: no kit entry for {kit_id} in the report')
    else:
        c.eq(entry.get('error'), None, f'{what}: kit mesh {kit_id} error')
        c.eq(entry.get('mesh'), actors[0].get('mesh') if actors else None, f'{what}: actor shows the kit mesh {kit_id}')
        piece = m.steps_kit_piece(str(kit_id))
        c.eq(entry.get('blocks'), piece['count'] if piece else None, f'{what}: kit mesh {kit_id} block count')
    stats = got.get('stats')
    if not _stats_usable(c, stats, what):
        return
    world, tris, _normals = setview_steps_mesh(p)
    if not c.stats(stats, expected_world_stats(world, tris), what):
        return
    pts, model_tris, _n = m.steps_mesh(str(p.get('assetId')))
    want, _abs = expected_outward([(pts, list(model_tris))])
    _closed_facing(c, stats, want, m.SCALE_M_TO_CM, what)
    c.contains(got.get('actorBounds'), stats.get('bounds'), f'{what}: Unreal actor bounds')


def _check_shape(c: Checker, got: Dict[str, Any], meshes: List[Mesh], place: Any, scale: float, what: str) -> None:
    """What Unreal stored of a shape and its actor placed, against the same shape where SetView draws it:
    `place` moves its points (m) there. `scale`: Unreal's units a metre in the stored mesh."""
    stats = got.get('stats')
    if not _stats_usable(c, stats, what):
        return
    if not c.stats(stats, expected_world_stats(*_concat([(place(pts), tris) for pts, tris in meshes])), what):
        return
    want, absolute = expected_outward(meshes)
    if want > 0 and _meaningful(want, absolute):
        _closed_facing(c, stats, want, scale, what)
    else:
        c.note(f'{what}: an open shape (SetView outward term {want:.6g} of {absolute:.6g}): facing not compared')
    c.contains(got.get('actorBounds'), stats.get('bounds'), f'{what}: Unreal actor bounds')


def picture_size(data: bytes) -> List[int]:
    """How many pixels a PNG or a JPEG has across and down."""
    if data[:8] == b'\x89PNG\r\n\x1a\n':
        return [int.from_bytes(data[at:at + 4], 'big') for at in (16, 20)]
    at = 2
    while data[at] == 0xFF:
        if 0xC0 <= data[at + 1] <= 0xCF and data[at + 1] not in (0xC4, 0xC8, 0xCC):
            return [int.from_bytes(data[at + k:at + k + 2], 'big') for k in (7, 5)]
        at += 2 + int.from_bytes(data[at + 2:at + 4], 'big')
    raise StatsUnavailable('neither a PNG nor a JPEG')


def _check_led(c: Checker, got: Any, thing: Dict[str, Any], picture: Optional[Dict[str, Any]], size: Optional[List[int]], white: Vec3,
               safe: str, what: str) -> None:
    """An LED wall shows the package's picture where SetView has it, right for every camera, as bright as SetView shows it."""
    home = f'/Game/SetView/{safe}'
    if not isinstance(got, dict) or got.get('error'):
        c.eq(got, 'what it shows', f'{what}: read back')
        return
    c.eq(got.get('lumen'), False, f'{what}: its light is a light of its own, Lumen does not add it')
    c.eq(len(got.get('materials') or []), 2, f'{what}: a lit side and cabinets')
    c.eq([p for p in got['materials'] if m._mesh_asset_name(p) == 'led_cabinet' and p.startswith(f'{home}/Set/')] != [], True, f"{what}: dark cabinets ({got['materials']})")
    shows = got.get('shows')
    if picture is None:
        c.eq(shows, None, f'{what}: shows a test grid')
        return
    if not isinstance(shows, dict):
        c.eq(shows, picture['name'], f'{what}: shows')
        return
    c.eq(str(shows.get('parent')).split('.')[0], f'{home}/LED/{m.LED_MATERIAL}', f'{what}: material')
    c.eq('UNLIT' in str(shows.get('shading')), True, f"{what}: glows and takes no light ({shows.get('shading')})")
    c.vec(shows.get('turn'), picture['turn'], 1e-6, f'{what}: where the middle of the picture is')
    c.vec(shows.get('span'), picture['span'] or [0.0] * 4, 1e-5, f'{what}: how far the picture reaches')
    c.vec(shows.get('light'), [thing['level'] * k for k in white], 1e-5 * max(white), f'{what}: brightness (cd/m2)')
    path = str(shows.get('picture'))
    c.eq((path.startswith(f'{home}/Set/'), m._mesh_asset_name(path).lower()), (True, picture['name'].lower()), f'{what}: picture {path}')
    c.eq(shows.get('size'), size, f'{what}: the picture is whole')
    for key, value in (('srgb', True), ('virtual_texture_streaming', False), ('never_stream', True)):
        c.eq(shows.get(key), value, f'{what}: {key}')
    for key, value in (('mip_gen_settings', 'TMGS_SIMPLE_AVERAGE'), ('compression_settings', 'TC_BC7'), ('address_y', 'TA_CLAMP'),
                       ('address_x', 'TA_CLAMP' if picture['span'] else 'TA_WRAP')):
        c.eq(value in str(shows.get(key)), True, f'{what}: {key} is {value}, got {shows.get(key)}')


def _check_led_boxes(c: Checker, got: Any, scene: Dict[str, Any], lit: List[str]) -> None:
    """Dark boxes stand where SetView has the LED walls that no package brings."""
    want = [(w, f"{w.get('name', 'LED wall')}_{i + 1}", mesh, box) for w, mesh, boxes in m.led_boxes(scene) if w.get('id') not in lit for i, box in enumerate(boxes)]
    c.eq([(g.get('id'), g.get('label'), g.get('mesh')) for g in got or []], [(w.get('id'), label, mesh) for w, label, mesh, _box in want], 'dark LED walls')
    for g, (_w, label, _mesh, box) in zip(got or [], want):
        c.transform(g, box, f'dark LED wall {label}')
        c.vec(g.get('color'), m.linear_rgb(m.LED_CABINET), COLOR_TOL, f'dark LED wall {label}: color')


def _check_set(c: Checker, got: Any, want: Optional[Dict[str, Any]], package_path: Optional[str], safe: str, white: Vec3) -> None:
    """The set of a package: every thing in it an actor of its own where SetView has it, showing the shape SetView draws."""
    if want is None or package_path is None:
        c.eq(got, None, 'set: none expected')
        return
    if not isinstance(got, dict):
        c.eq(got, want['entry'], 'set in the report')
        return
    c.eq(got.get('entry'), want['entry'], 'set package entry')
    c.eq(got.get('error'), want['problem'], 'set error')
    c.eq(got.get('imported'), want['problem'] is None, 'set imported')
    things = m.set_things(want) if got.get('imported') and not want['problem'] else []
    c.eq([(g.get('what'), g.get('id')) for g in got.get('things') or []], [(t['what'], t['id']) for t in things], 'things of the set')
    if not things:
        return
    folder = f'/Game/SetView/{safe}/Set'
    doc, buffers = m.gltf_document(m.read_package_bytes(package_path, want['entry']), 'glb')
    shapes: Dict[str, List[Mesh]] = {}
    colored, glass = set(), set()
    for prim in m.glb_mesh_triangles(doc, buffers):
        shapes.setdefault(prim['name'], []).append(([tuple(p) for p in prim['points']], list(prim['triangles'])))
    for mesh in doc['meshes']:
        looks = [doc['materials'][p['material']] for p in mesh['primitives']]
        colored.update([mesh['name']] if any('COLOR_0' in p['attributes'] for p in mesh['primitives']) else [])
        glass.update([mesh['name']] if any(look.get('alphaMode') == 'BLEND' for look in looks) else [])
    c.eq(got.get('folder'), folder, 'set asset folder')
    c.eq(len(got.get('meshes') or []), len(shapes), 'set: a StaticMesh for each shape')
    c.eq(got.get('textures'), m.gltf_image_count(doc), 'set textures')
    names = {t['id']: t['name'] for t in things if t['what'] == 'wall'}
    picture, pixels = (want['leds'] or {}).get('picture'), None
    for image in doc.get('images') or []:
        if picture and image.get('name') == picture['name']:
            view = doc['bufferViews'][image['bufferView']]
            pixels = picture_size(buffers[view['buffer']][view.get('byteOffset', 0):][:view['byteLength']])
    seen: Dict[str, Any] = {}
    for t, g in zip(things, got['things']):
        what = f"{t['what']} {t['name']} of the set"
        q, size, at = dict(zip('xyzw', t['rotation'])), t['scale'], t['position']

        def place(points: List[Vec3]) -> List[Vec3]:
            return [tuple(at[k] + r[k] for k in range(3)) for r in (m._quat_rotate(q, tuple(size[k] * v[k] for k in range(3))) for v in points)]
        c.eq(g.get('label'), t['name'], f'{what}: label')
        c.eq(g.get('on'), names.get(t.get('on')), f'{what}: hangs on')
        c.transform(g, m.thing_actor_transform(t), what)
        c.eq(str(g.get('mesh')).startswith(folder + '/'), True, f"{what}: mesh {g.get('mesh')} inside {folder}")
        c.eq(g.get('nanite'), False, f"{what}: Unreal draws every triangle{', and its glass as glass' if t['mesh'] in glass else ''} (no Nanite)")
        c.eq(g.get('vertexColors'), t['mesh'] in colored, f'{what}: keeps its colours')
        if t['what'] == 'led':
            _check_led(c, g.get('led'), t, picture, pixels, white, safe, what)
        if t['mesh'] in seen:
            c.eq(g.get('mesh'), seen[t['mesh']], f'{what}: shares its mesh')
            continue
        seen[t['mesh']] = g.get('mesh')
        # One mesh in Unreal, whatever it is made of: only together are the parts of an LED wall closed.
        _check_shape(c, g, [_concat(shapes[t['mesh']])], place, m.GLTF_IMPORT_CM_PER_M, what)


def _check_model(c: Checker, p: Dict[str, Any], got: Dict[str, Any], plan: Dict[str, Any], package_path: Optional[str],
                 models: Dict[str, Any], sources: Dict[str, Any], name: str) -> None:
    info = plan.get('model') or {}
    key = plan.get('key') or info.get('key')
    what = f'model prop {name} ({key})'
    actors = _actors(c, got, what)
    c.eq(len(actors) >= 1, True, f'{what}: at least one actor')
    rewritten = bool(info.get('rewrite'))
    want_t = m.body_local_actor_transform(p) if rewritten else m.gltf_prop_actor_transform(p, tuple(info.get('offset') or (0.0, 0.0, 0.0)))
    for i, a in enumerate(actors):
        c.transform(a, want_t, f'{what} actor {i}')
    _first_actor_matches(c, got, actors, what)
    c.eq(got.get('fallback'), None, f'{what}: imported, not replaced by a box')
    entry = models.get(key) if isinstance(models, dict) else None
    if not isinstance(entry, dict):
        c.checked += 1
        c.fails.append(f'{what}: no models[{key!r}] entry in the report')
    else:
        meshes = entry.get('meshes') if isinstance(entry.get('meshes'), list) else []
        got_meshes = [a.get('mesh') for a in actors]
        c.eq(sorted(map(str, got_meshes)), sorted(map(str, meshes)),
             f'{what}: one actor per mesh of the model, every one from models[{key}] (one mesh set per key)')
    if package_path is None:
        c.note(f'{what}: no package given: statistics not compared')
        return
    if key not in sources:
        try:
            sources[key] = model_source(package_path, key)
        except StatsUnavailable as e:
            sources[key] = e
        except Exception as e:  # the plan read this model, so this is a broken package, not a note
            sources[key] = RuntimeError(f'{type(e).__name__}: {e}')
    src = sources[key]
    if isinstance(src, StatsUnavailable):
        c.note(f'{what}: SetView-side statistics unavailable ({src}): only the transforms were compared')
        return
    if isinstance(src, Exception):
        c.checked += 1
        c.fails.append(f'{what}: the packaged model could not be read for the statistics ({src})')
        return
    meshes, offset, file_type, glass = src
    _check_shape(c, got, meshes, lambda pts: setview_prop_points(p, pts, offset),
                 m.GLTF_IMPORT_CM_PER_M if file_type in ('glb', 'gltf') else m.SCALE_M_TO_CM, what)
    for a in actors:
        if m._mesh_asset_name(str(a.get('mesh'))) in glass:
            c.eq(a.get('nanite'), False, f"{what}: glass in {a.get('mesh')} is drawn as glass (no Nanite)")


def _check_models_section(c: Checker, models: Any, plans: List[Tuple[Dict[str, Any], Dict[str, Any]]]) -> None:
    """One models[key] entry per uploaded model the props use, imported without error."""
    infos: Dict[str, Dict[str, Any]] = {}
    for _p, plan in plans:
        if plan.get('kind') == 'model':
            infos.setdefault(plan.get('key'), plan.get('model') or {})
    if not infos:
        return
    if not isinstance(models, dict):
        c.checked += 1
        c.fails.append(f'no models section in the report ({models!r})')
        return
    for key, info in infos.items():
        entry = models.get(key)
        what = f'models[{key}]'
        if not isinstance(entry, dict):
            c.checked += 1
            c.fails.append(f'{what}: missing')
            continue
        c.eq(entry.get('error'), None, f'{what} error')
        c.eq(entry.get('entry'), info.get('entry'), f'{what} package entry')
        c.eq(entry.get('fileType'), info.get('fileType'), f'{what} file type')
        c.eq(bool(entry.get('rewritten')), bool(info.get('rewrite')), f'{what} rewritten as a centimetre OBJ')
        folder = str(entry.get('folder') or '')
        root = f"{m.MODEL_PROPS_ROOT}/{m.ascii_asset_name(key, 'Model')}/v"
        c.eq(folder.startswith(root), True, f'{what} folder {folder!r} under {root}<crc>')
        meshes = entry.get('meshes') if isinstance(entry.get('meshes'), list) else []
        c.eq(len(meshes) >= 1, True, f'{what}: at least one StaticMesh')
        c.eq(all(str(p).startswith(folder.rstrip('/') + '/') for p in meshes), True, f'{what}: every mesh inside {folder}')
        if REQUIRE_TEXTURES and int(info.get('images') or 0) > 0:
            t = entry.get('textures')
            c.eq(_num(t) and t >= 1, True, f'{what}: textures imported ({t!r}; the file has {info.get("images")} image(s))')


def _check_photo(c: Checker, scene: Dict[str, Any], report: Dict[str, Any], plan: Optional[Dict[str, Any]],
                 package_path: Optional[str], scan_expected: bool) -> None:
    gp = report.get('photo')
    gs = report.get('scan') if isinstance(report.get('scan'), dict) else {}
    if plan is None:
        c.checked += 1
        if gp is not None:
            got = f"{gp.get('entry')} (imported {gp.get('imported')})" if isinstance(gp, dict) else repr(gp)
            c.fails.append(f'photo: none expected (no package, switched off, or no textured original), got {got}')
        if scan_expected:
            c.eq(gs.get('visible'), True, 'scan visible (no Photo original stands in for it)')
        return
    if not isinstance(gp, dict):
        c.checked += 1
        c.fails.append(f'photo: expected a report entry for {plan.get("entry") or plan.get("blobId")}, got {gp!r}')
        return
    if plan.get('problem') or plan.get('missing'):
        c.eq(gp.get('imported'), False, 'photo: not imported (static problem or not in the package)')
        c.eq(gp.get('problem'), plan.get('problem'), 'photo problem')
        c.eq(gp.get('visible'), False, 'photo not visible when not imported')
        if scan_expected:
            c.eq(gs.get('visible'), True, 'scan visible when the Photo original did not import')
        return
    c.eq(gp.get('imported'), True, f'photo imported (error {gp.get("error")!r})')
    if gp.get('imported') is not True:
        c.eq(gp.get('visible'), False, 'photo not visible when not imported')
        if scan_expected:
            c.eq(gs.get('visible'), True, 'scan visible when the Photo original did not import')
        return
    c.eq(gp.get('entry'), plan.get('entry'), 'photo package entry')
    c.eq(gp.get('route'), plan.get('route'), 'photo import route')
    c.eq(bool(gp.get('converted')), plan.get('route') == 'ply', 'photo converted to GLB (PLY route only)')
    want_m = [float(v) for v in ((scene.get('scan') or {}).get('source') or {}).get('transform') or []]
    got_m = gp.get('transform')
    if isinstance(got_m, list) and len(got_m) == 16 and len(want_m) == 16:
        c.vec(got_m, want_m, TRANSFORM_TOL, 'photo transform (the scene\'s source transform)')
    else:
        c.checked += 1
        c.fails.append(f'photo transform: {got_m!r} vs {want_m!r}')
    actors = _actors(c, gp, 'photo')
    c.eq(len(actors) >= 1, True, 'photo: at least one actor')
    try:
        want_t = m.photo_actor_transform(want_m)
    except Exception as e:  # photo_import_plan validated it; this only guards the checker
        c.checked += 1
        c.fails.append(f'photo: the scene transform gives no actor transform ({e})')
        return
    for i, a in enumerate(actors):
        c.transform(a, want_t, f'photo actor {i}')
    meshes = gp.get('meshes') if isinstance(gp.get('meshes'), list) else []
    c.eq(sorted(map(str, (a.get('mesh') for a in actors))), sorted(map(str, meshes)), 'photo: one actor per imported mesh')
    safe = m.sanitize_asset_name(str(scene.get('name', 'SetViewScene')).strip())
    folder = f'/Game/SetView/{safe}/Photo'
    c.eq(str(gp.get('folder') or '').rstrip('/'), folder, 'photo asset folder')
    c.eq(bool(meshes) and all(str(p).startswith(folder + '/') for p in meshes), True, f'photo: every mesh inside {folder}')
    if REQUIRE_TEXTURES and plan.get('route') == 'glb' and int(plan.get('images') or 0) > 0:
        t = gp.get('textures')
        c.eq(_num(t) and t >= 1, True, f'photo textures imported ({t!r}; the original has {plan.get("images")} image(s))')
    if REQUIRE_VERTEX_COLORS and plan.get('route') == 'ply' and plan.get('vertexColors'):
        c.eq(gp.get('vertexColors'), True, 'photo keeps the PLY vertex colours')
    if REQUIRE_UNLIT_PARENT:
        parents = gp.get('materialParents') if isinstance(gp.get('materialParents'), list) else []
        c.eq(len(parents) >= 1, True, 'photo: material instances reported')
        for mp in parents:
            chain = [str(x) for x in (mp.get('parents') or [])] if isinstance(mp, dict) else []
            label = mp.get('path') if isinstance(mp, dict) else mp
            c.eq(any('Unlit' in x for x in chain), True, f'photo material {label} is unlit (parents {chain})')
    stats = gp.get('stats')
    src: Optional[List[Mesh]] = None
    if _stats_usable(c, stats, 'photo'):
        if package_path is None:
            c.note('photo: no package given: statistics not compared')
        else:
            try:
                src = photo_source(package_path, plan)
            except StatsUnavailable as e:  # Draco / meshopt: Unreal decodes them, this checker cannot
                c.note(f'photo: SetView-side statistics unavailable ({e}): only the transforms were compared')
            except Exception as e:  # the plan read this original, so this is a broken package, not a note
                c.checked += 1
                c.fails.append(f'photo: the packaged original could not be read for the statistics ({type(e).__name__}: {e})')
    if src is not None:
        world = [(setview_photo_points(want_m, pts), tris) for pts, tris in src]
        exp = expected_world_stats(*_concat(world))
        if not c.stats(stats, exp, 'photo'):
            src = None
    if src is not None:
        s = m.GLTF_IMPORT_CM_PER_M
        want, absolute = expected_outward(src)
        w = stats.get('windingOutward')
        if _meaningful(want, absolute):
            # Plan 11.2 (2): an open room has no "outward"; its winding term
            # must keep SetView's sign and scale by s^3, whatever the sign.
            c.eq(_num(w) and (w > 0) == (want > 0) and w != 0, True,
                 f'photo winding has SetView\'s sign (Unreal windingOutward {w!r}, SetView {want:.6g} x {s:g}^3)')
            c.rel(w, s ** 3 * want, WINDING_REL_TOL, f'photo windingOutward against SetView x {s:g}^3')
        else:
            c.note(f'photo: SetView outward term {want:.6g} of {absolute:.6g}: winding not compared')
        nwant, nabs = expected_normal_outward(src)
        n = stats.get('normalOutward')
        if _meaningful(nwant, nabs):
            c.eq(_num(n) and (n > 0) == (nwant > 0) and n != 0, True,
                 f'photo normals have SetView\'s sign (Unreal normalOutward {n!r}, SetView {nwant:.6g})')
        else:
            c.note(f'photo: SetView normal term {nwant:.6g} of {nabs:.6g}: normal term not compared')
        got_n = _vec3(stats.get('normalSum'))
        va = exp['vectorArea']
        va_len = math.sqrt(sum(b * b for b in va))
        # The faces' summed direction says something only when they do not cancel out
        # (a closed original's vector area is zero): the same 5 percent rule as above.
        if _meaningful(va_len, exp['area'] / m.SCALE_M_TO_CM ** 2):
            dot = sum(a * b for a, b in zip(got_n or [0.0, 0.0, 0.0], va))
            norm = math.sqrt(sum(a * a for a in (got_n or [0.0, 0.0, 0.0]))) * va_len
            c.eq(norm > 0 and dot / norm > 0.5, True, f'photo faces point the way SetView has them (Unreal normals {got_n}, expected along {va})')
        else:
            c.note(f'photo: SetView\'s faces sum to {va_len:.6g} m2 of {exp["area"] / m.SCALE_M_TO_CM ** 2:.6g} m2 (a closed shape): '
                   'their overall direction not compared')
        c.contains(gp.get('actorBounds'), stats.get('bounds'), 'photo: Unreal actor bounds')
    photo_mode = scene.get('locationMode') == 'photo'
    c.eq(gp.get('visible'), photo_mode, f"photo visible only in Photo mode (locationMode {scene.get('locationMode')!r})")
    if scan_expected:
        c.eq(gs.get('visible'), not photo_mode, 'scan hidden exactly when the Photo original stands in for it')


def _check_surroundings(c: Checker, got: Any, want: Dict[str, Any], solar: Any) -> None:
    """
    The light around the set, the floor and the exposure: every setting as the importer meant it, a volume
    that holds everywhere, and by day as much sun on the ground, by Unreal's own word, as SetView shows.
    """
    c.eq(isinstance(got, dict), m.INCLUDE_SURROUNDINGS, 'the light around the set is reported')
    if not isinstance(got, dict):
        return
    c.eq(got.get('outdoors'), want['outdoors'], 'outdoors')
    c.near(got.get('whiteNits', -1), want['whiteNits'], 1e-3 * want['whiteNits'], 'white of the picture')
    c.eq([t.get('label') for t in got.get('things') or []], [t['label'] for t in want['things']], 'lights around the set')
    for thing, there in zip(want['things'], got.get('things') or []):
        what = thing['label']
        c.eq(there.get('class'), thing['class'], f'{what}: class')
        c.orient(there['rot'], as_rot(thing['rot']), what)
        if thing['class'] == 'PostProcessVolume':
            c.eq(there.get('applies'), True, f'{what}: holds in the whole level')
        for key, value in thing['settings'].items():
            back = there['settings'].get(key)
            if back is None:
                c.eq(back, value, f'{what}: {key}')
            elif isinstance(value, tuple):
                for k in range(3):
                    c.near(back[k], value[k], 0.5 if isinstance(value[k], int) else 1e-5 + 1e-5 * abs(value[k]), f'{what}: {key}[{k}]')
            elif isinstance(value, bool):
                c.eq(back, value, f'{what}: {key}')
            elif isinstance(value, str):
                c.eq((value if value.startswith('/') else value.split('.')[1]) in str(back), True, f'{what}: {key} is {value}, got {back}')
            else:
                c.near(back, value, 1e-5 + 1e-5 * abs(value), f'{what}: {key}')
    c.eq(len(got.get('floor') or []), len(want['floor']), 'floors')
    for slab, there in zip(want['floor'], got.get('floor') or []):
        c.vec(there['loc'], slab['loc'], LOC_TOL_CM, f'{slab["label"]}: location')
        c.vec(there['scale'], slab['scale'], SCALE_TOL, f'{slab["label"]}: size')
        c.vec(there['color'], slab['color'], COLOR_TOL, f'{slab["label"]}: color')
    if want['outdoors'] and want['sunDeg'] > 2:
        sun = want['things'][0]['settings']['intensity']
        levels = m.outdoor_levels(want['sunDeg'], solar)
        c.near(m.brightness(tuple(got.get('sunOnGround') or (0, 0, 0))) * sun / want['whiteNits'], levels['key'], 0.02 + 0.05 * levels['key'],
               'as much sun on what faces it as in SetView')


def check(scene, report, package_path=None):
    """Every comparison of report against scene; package_path (a .setviewpkg) adds the
    uploaded models and the Photo original, which a .setview.json cannot carry."""
    c = Checker()
    counts = report.get('counts', {})
    cams = scene.get('cameras', [])
    actors = scene.get('actors', [])
    lights = [l for l in scene.get('lights', []) if isinstance(l, dict)]
    walls = [w for w in (scene.get('architecture') or {}).get('walls', []) if isinstance(w, dict)]
    props = [p for p in (scene.get('props') or []) if isinstance(p, dict) and p.get('visible') is not False] if m.INCLUDE_PROPS else []
    dims = scene.get('propDimensionsM') or {}
    idx = m.read_package_index(package_path) if package_path else None
    photo_enabled = m.photo_import_enabled()
    safe = m.sanitize_asset_name(str(scene.get('name', 'SetViewScene')).strip())
    figures = {i: p for i, p in ((idx or {}).get('people') or {}).items() if not p['problem']}
    acting = {i: Acting(m.read_package_bytes(package_path, p['entry'])) for i, p in figures.items()}

    def check_joints(got, a, seconds, what):
        want = acting[a['id']].joints_ue(a, figures[a['id']]['scale'], seconds)
        for joint in m.REPORT_JOINTS:
            c.vec((got.get('joints') or {}).get(joint), want[joint], JOINT_TOL_CM, f'{what}: {joint}')

    c.eq(counts.get('cameras'), len(cams), 'camera count')
    c.eq(counts.get('actors'), len(actors), 'actor count')
    c.eq(counts.get('lights'), len(lights), 'light count')
    c.eq(counts.get('props'), len(props), 'prop count')
    c.eq(counts.get('people'), len([a for a in actors if a.get('id') in figures]), 'people count')

    spawned = report.get('spawned', [])
    for i, cam in enumerate(cams):
        got = spawned[i] if i < len(spawned) else None
        if not got:
            c.fails.append(f'camera {cam.get("name")} missing from the report')
            continue
        c.eq(got['class'], 'CineCameraActor', f'camera {i} class')
        c.vec(got['loc'], m.sv_to_ue_location(cam.get('position', {})), LOC_TOL_CM, f'camera {cam.get("name")} location')
        c.orient(got['rot'], as_rot(m.sv_quat_to_ue_rotator(cam.get('rotation', {}))), f'camera {cam.get("name")}')
        fb = m.camera_filmback(cam)
        c.vec(got.get('filmbackMm'), [fb['sensorWidthMm'], fb['sensorHeightMm']], 1e-3, f'camera {cam.get("name")} filmback')
        c.near(got.get('focalLengthMm'), float(cam.get('lensFocalLength', 35.0)), 1e-3, f'camera {cam.get("name")} focal length')
        c.near(got.get('focusCm'), m.camera_focus_cm(cam, actors), 1e-2, f'camera {cam.get("name")} focus')
    for j, a in enumerate(actors):
        got = spawned[len(cams) + j] if len(cams) + j < len(spawned) else None
        if not got:
            c.fails.append(f'actor {a.get("name")} missing from the report')
            continue
        what = f'actor {a.get("name")}'
        c.eq(got['label'], a.get('name', 'Actor'), f'{what}: label')
        if a.get('id') not in figures:
            loc, rot = m.actor_placeholder_transform(a)
            c.eq(got['class'], 'StaticMeshActor', f'{what}: class')
            c.vec(got['loc'], loc, LOC_TOL_CM, f'{what} location')
            c.orient(got['rot'], as_rot(rot), f'{what} ({a.get("stance", "standing")})')
            c.vec(got.get('color'), m.linear_rgb(a.get('color', '#888888')), COLOR_TOL, f'{what}: color')
            continue
        figure, person = figures[a['id']], got.get('person') or {}
        c.eq(got['class'], 'SkeletalMeshActor', f'{what}: class')
        c.transform(got, m.person_actor_transform(a, figure['scale']), what)
        c.eq((person.get('entry'), person.get('person')), (figure['entry'], a.get('person')), f'{what}: who plays them')
        c.eq(str(person.get('mesh')).startswith(f'/Game/SetView/{safe}/People/'), True, f"{what}: mesh {person.get('mesh')}")
        c.eq(person.get('textures'), acting[a['id']].pictures, f'{what}: textures')
        c.eq(person.get('cutOut'), acting[a['id']].cut_out, f'{what}: hair is cut out')
        c.near(person.get('seconds'), (report.get('endFrame', 0) + 1) / m.SEQUENCE_FPS, 1e-3, f"{what}: acts to the end of the sequence's last frame (s)")
        check_joints(person, a, 0.0, what)

    # The sequence as Unreal's own player plays it (test/unreal-play.py adds that to the report).
    frames = m.scene_frames(scene, m.SEQUENCE_FPS)
    c.eq(report.get('endFrame'), m.sequence_seconds(scene) * m.SEQUENCE_FPS, 'last frame of the sequence')
    c.eq(len(frames) - 1 <= report.get('endFrame', 0), True, 'the sequence lasts until everybody has arrived')
    if not report.get('played'):
        c.note('the sequence was not played: nothing compared but its length')
    for moment in report.get('played') or []:
        f = moment['frame']
        people, films = frames[min(f, len(frames) - 1)]
        for got, (view, focus) in zip(moment['spawned'], films):
            what = f'camera {view.get("name")} at frame {f}'
            loc, rot = m.camera_transform(view)
            c.vec(got['loc'], loc, LOC_TOL_CM, f'{what}: location')
            c.orient(got['rot'], as_rot(rot), what)
            c.near(got.get('focalLengthMm'), float(view.get('lensFocalLength', 35.0)), 1e-3, f'{what}: focal length')
            c.near(got.get('focusCm'), focus, 1e-2, f'{what}: focus')
        for got, a in zip(moment['spawned'][len(cams):], people):
            what = f'actor {a.get("name")} at frame {f}'
            if a.get('id') in figures:
                c.transform(got, m.person_actor_transform(a, figures[a['id']]['scale']), what)
                check_joints(got, a, f / m.SEQUENCE_FPS, what)
                continue
            loc, rot = m.actor_placeholder_transform(a)
            c.vec(got['loc'], loc, LOC_TOL_CM, f'{what}: location')
            c.orient(got['rot'], as_rot(rot), what)
            c.vec(got['scale'], m.actor_placeholder_scale(a), SCALE_TOL, f'{what}: size')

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
        c.eq('MOVABLE' in str(got.get('mobility')), True, f'light {name} needs no light build')
        c.near(got.get('reachCm', -1), spec['reachCm'], 0.5, f'light {name} reach')
        if spec['class'] == 'SpotLight':
            c.near(got.get('outerConeDeg', -1), spec['outerConeDeg'], 0.01, f'light {name} outer cone')
            c.near(got.get('innerConeDeg', -1), spec['innerConeDeg'], 0.01, f'light {name} inner cone')

    scan = m.decode_scan_data(scene['scanData']) if scene.get('scanData') else None
    low = scan_aabb(m.apply_furniture(scan, (scene.get('scan') or {}).get('furniture')))[0][2] / 100 if scan else None
    whole = (idx or {}).get('set')
    around = m.surroundings(scene, low, m.led_light(whole))
    _check_surroundings(c, report.get('surroundings'), around, scene.get('solar'))

    _check_set(c, report.get('set'), whole, package_path, safe, around['white'])
    has_set = bool(whole and not whole['problem'])
    of_set = m.set_things(whole) if has_set else []
    c.eq(counts.get('setThings'), len(of_set), 'things of the set in counts')
    _check_led_boxes(c, report.get('ledBoxes'), scene, [t['id'] for t in of_set if t['what'] == 'led'])
    c.eq(counts.get('ledWalls'), len(m.led_boxes(scene)), 'LED walls in counts')

    gw = report.get('walls') or {}
    boxes_of = [[piece_aabb(*t) for t in m.wall_box_transforms(w)] for w in walls]
    # In the set a wall is one piece, and so is every leaf of its doors.
    n_pieces = [sum(t['what'] in ('wall', 'door') and w.get('id') in (t['id'], t.get('on')) for t in whole['things']) if has_set else len(boxes)
                for w, boxes in zip(walls, boxes_of)]
    c.eq(gw.get('count'), len(walls), 'wall count')
    c.eq(gw.get('pieces'), sum(n_pieces), 'wall piece count')
    c.eq(counts.get('wallPieces'), sum(n_pieces), 'wall pieces in counts')
    c.eq(gw.get('openings'), sum(len(w.get('doors') or []) + len(w.get('windows') or []) for w in walls), 'opening count')
    all_boxes = []
    for w, boxes, n, got in zip(walls, boxes_of, n_pieces, gw.get('walls', [])):
        c.eq(got.get('kind'), 'set' if has_set else 'boxes', f'wall {w.get("name")} kind')
        c.eq(got['pieces'], n, f'wall {w.get("name")} pieces')
        c.eq(got['openings'], len(w.get('doors') or []) + len(w.get('windows') or []), f'wall {w.get("name")} openings')
        if has_set:
            lo, hi = union(boxes)  # as the scene has the wall: frames, skirting and open doors reach a little further
            c.contains(got.get('bounds'), {'min': lo, 'max': hi}, f'wall {w.get("name")} stands where the scene has it')
            continue
        all_boxes += boxes
        if boxes and got.get('bounds'):
            lo, hi = union(boxes)
            c.vec(got.get('color'), m.linear_rgb(w.get('tintHex') or m.STAND_IN_COLOR), COLOR_TOL, f'wall {w.get("name")} color')
            c.vec(got['bounds']['min'], lo, BOUNDS_TOL_CM, f'wall {w.get("name")} bounds min')
            c.vec(got['bounds']['max'], hi, BOUNDS_TOL_CM, f'wall {w.get("name")} bounds max')
    if all_boxes and gw.get('bounds'):
        lo, hi = union(all_boxes)
        c.vec(gw['bounds']['min'], lo, BOUNDS_TOL_CM, 'all walls bounds min')
        c.vec(gw['bounds']['max'], hi, BOUNDS_TOL_CM, 'all walls bounds max')

    # Props, by the kind the importer must have chosen (prop_import_plan with the
    # package's index): cube proxies as before, steps as stepped geometry, and
    # uploaded models from the package at SetView's own placement.
    model_cache: Dict[str, Dict[str, Any]] = {}
    plans = [(p, m.prop_import_plan(p, dims, idx, model_cache)) for p in props]
    got_props = report.get('props', [])
    c.eq(len(got_props), len(props), 'props reported')
    kit = report.get('kit') if isinstance(report.get('kit'), dict) else {}
    models = report.get('models') if isinstance(report.get('models'), dict) else {}
    sources: Dict[str, Any] = {}
    for (p, plan), got in zip(plans, got_props):
        name = p.get('name', 'prop')
        if not isinstance(got, dict) or 'kind' not in got:
            c.checked += 1
            c.fails.append(f"prop {name}: no 'kind' in the report (a report from an importer before P4)")
            continue
        c.eq(got.get('kind'), plan['kind'], f'prop {name} kind')
        c.eq(got.get('modelKey') or None, p.get('customModelKey') or None, f'prop {name} model key')
        if got.get('kind') != plan['kind']:
            continue
        if plan['kind'] == 'steps':
            _check_steps(c, p, got, plan, kit, name)
        elif plan['kind'] == 'model':
            _check_model(c, p, got, plan, package_path, models, sources, name)
        elif plan['kind'] == 'set':
            c.eq((got.get('id'), got.get('label')), (p.get('id'), name), f'prop {name} of the set')
        else:
            _check_proxy(c, p, got, plan, dims, name)
    _check_models_section(c, report.get('models'), plans)

    scan_b64 = scene.get('scanData')
    meshes = m.decode_scan_data(scan_b64) if scan_b64 else None
    scan_expected = bool(meshes)
    if scan_b64 and not meshes:
        c.checked += 1
        c.fails.append('the scene\'s scanData could not be decoded: the scan cannot be checked')
    if meshes:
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

    # The Photo-mode original (plan D7, D8): imported beside the scan when the
    # package carries a textured one, placed by the scene's source transform,
    # and exactly one of the two visible.
    photo_plan = m.photo_import_plan(scene, idx, photo_enabled)
    _check_photo(c, scene, report, photo_plan, package_path, scan_expected)

    kinds = [plan['kind'] for _p, plan in plans]
    c.eq(counts.get('propsOfSet'), kinds.count('set'), 'props of the set in counts')
    c.eq(counts.get('propModels'), kinds.count('model'), 'model props in counts')
    c.eq(counts.get('propSteps'), kinds.count('steps'), 'steps props in counts')
    c.eq(counts.get('propProxies'), kinds.count('proxy'), 'proxy props in counts')
    photo_ok = bool(photo_plan) and not photo_plan.get('problem') and not photo_plan.get('missing')
    c.eq(counts.get('photoImported'), photo_ok, 'photo imported in counts')

    # A good import carries exactly the warnings the importer predicts from the
    # files alone (an unreadable package index, a refused or missing original,
    # a refused model, props with no size): anything else is a mismatch.
    c.eq(report.get('warnings'), m.expected_static_warnings(scene, idx, photo_enabled), 'importer warnings')
    return c


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    path = sys.argv[1]
    scene = m.load_scene_file(path)
    with open(sys.argv[2], encoding='utf-8') as f:
        report = json.load(f)
    pkg = path if m.is_scene_package(path) else None
    c = check(scene, report, pkg)
    print(f'{os.path.basename(path)}: {c.checked} values checked against Unreal, {len(c.fails)} mismatched')
    for n in c.notes:
        print('  note:', n)
    for f in c.fails:
        print('  MISMATCH', f)
    sys.exit(1 if c.fails else 0)


if __name__ == '__main__':
    main()
