"""Step 3 of 4, run inside Blender: read bodies and captured movement out of the library's FBX files.

    blender -b --factory-startup -P scripts/people/read_fbx.py -- <work dir> [person:<avatar> ...] [clip:<name> ...]

Reads those, or everybody and everything step 1 fetched. Writes <work>/raw/person_<avatar>.npz and <work>/raw/clip_<name>.npz in SetView's space: meters, y up, the figure faces
+Z with its feet at the origin. Rotations are quaternions (x, y, z, w) relative to the parent bone, in the library's own
bone axes, which bodies and clips share, so a clip plays on any body as it is.
"""
import json
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix

# SetView's names (the ones BVH files and src/movement.ts use) for the library's bones, parents first.
FINGERS = [('Thumb', '0'), ('Index', '1'), ('Middle', '2'), ('Ring', '3'), ('Pinky', '4')]
BONES = [
    ('Hips', 'Pelvis'), ('Spine', 'Spine'), ('Spine1', 'Spine1'), ('Spine2', 'Spine2'), ('Neck', 'Neck'), ('Head', 'Head'),
    ('LeftEye', 'LEye'), ('RightEye', 'REye'),
    ('LeftLidTop', 'LEyeBlinkTop'), ('RightLidTop', 'REyeBlinkTop'),
    ('LeftLidBottom', 'LEyeBlinkBottom'), ('RightLidBottom', 'REyeBlinkBottom'), ('Jaw', 'MJaw'),
]
for side, s in (('Left', 'L'), ('Right', 'R')):
    BONES += [(side + 'Shoulder', s + ' Clavicle'), (side + 'Arm', s + ' UpperArm'), (side + 'ForeArm', s + ' Forearm'), (side + 'Hand', s + ' Hand')]
    for finger, n in FINGERS:
        BONES += [(f'{side}Hand{finger}{i + 1}', f'{s} Finger{n}{joint}') for i, joint in enumerate(('', '1', '2'))]
for side, s in (('Left', 'L'), ('Right', 'R')):
    BONES += [(side + 'UpLeg', s + ' Thigh'), (side + 'Leg', s + ' Calf'), (side + 'Foot', s + ' Foot'), (side + 'ToeBase', s + ' Toe0')]
NAMES = [a for a, _ in BONES]
SOURCE = ['Bip01 ' + b for _, b in BONES]

# The library hangs the thighs on the spine and the collarbones on the neck, then moves them back into place in every
# frame. Hung on the hips and the upper back they stay put, so a pose is rotations only (and the hips' own position).
REHANG = {'LeftUpLeg': 'Hips', 'RightUpLeg': 'Hips', 'LeftShoulder': 'Spine2', 'RightShoulder': 'Spine2'}

# Blender is z up and imports these figures facing -Y; SetView is y up, facing +Z.
TO_SETVIEW = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=path)
    arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    return arm, [o for o in bpy.data.objects if o.type == 'MESH']


def unscaled(m):
    """The matrix without its scale: rotation and position in meters."""
    loc, rot, _ = m.decompose()
    return Matrix.Translation(loc) @ rot.to_matrix().to_4x4()


def parents(arm):
    out = []
    for ours, name in zip(NAMES, SOURCE):
        p = arm.data.bones[name].parent
        out.append(NAMES.index(REHANG[ours]) if ours in REHANG else SOURCE.index(p.name) if p else -1)
        assert out[-1] < len(out) - 1, f'{name} comes before its parent'
    return out


def quat(m):
    q = m.to_quaternion()
    return (q.x, q.y, q.z, q.w)


def read_person(work, avatar):
    arm, meshes = load(f'{work}/src/{avatar}/{avatar}.fbx')
    arm.animation_data_clear()
    for pb in arm.pose.bones:
        pb.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()
    par = parents(arm)
    rest = [unscaled(TO_SETVIEW @ arm.matrix_world @ arm.data.bones[n].matrix_local) for n in SOURCE]
    local = [m if p < 0 else rest[p].inverted() @ m for m, p in zip(rest, par)]
    assert len(meshes) == 1
    ob = meshes[0]
    me = ob.data
    to_sv = TO_SETVIEW @ ob.matrix_world
    # Every bone this app does not keep (the rest of the face) hands its weight to the nearest one it does: the head.
    keep = {}
    for g in ob.vertex_groups:
        b = arm.data.bones[g.name]
        while b.name not in SOURCE:
            b = b.parent
        keep[g.index] = SOURCE.index(b.name)
    n = len(me.vertices)
    co = np.array([tuple(to_sv @ v.co) for v in me.vertices], np.float32)
    joints, weights = np.zeros((n, 4), np.uint8), np.zeros((n, 4), np.float32)
    for v in me.vertices:
        w = {}
        for g in v.groups:
            if g.weight > 0:
                w[keep[g.group]] = w.get(keep[g.group], 0.0) + g.weight
        top = sorted(w.items(), key=lambda kv: -kv[1])[:4]
        total = sum(x for _, x in top)
        for i, (j, x) in enumerate(top):
            joints[v.index, i], weights[v.index, i] = j, x / total
    me.calc_loop_triangles()
    normal_to_sv = to_sv.to_3x3().inverted().transposed()
    uv = me.uv_layers.active.data
    tri_v = np.array([t.vertices[:] for t in me.loop_triangles], np.int32)
    tri_l = np.array([t.loops[:] for t in me.loop_triangles], np.int32)
    tri_m = np.array([t.material_index for t in me.loop_triangles], np.int32)
    loop_n = np.array([tuple((normal_to_sv @ c.vector).normalized()) for c in me.corner_normals], np.float32)
    loop_uv = np.array([tuple(d.uv) for d in uv], np.float32)
    mats = []
    for m in me.materials:
        pics = [os.path.basename(x.image.filepath.replace('\\', '/')) for x in m.node_tree.nodes if x.type == 'TEX_IMAGE' and x.image]
        mats.append({'name': m.name.split('.')[0], 'texture': next(p for p in pics if '_color' in p)[:-4]})
    np.savez_compressed(
        f'{work}/raw/person_{avatar}.npz', names=NAMES, parents=par, rest=np.array([np.array(m) for m in rest], np.float32),
        rest_q=np.array([quat(m) for m in local], np.float32), rest_p=np.array([tuple(m.to_translation()) for m in local], np.float32),
        co=co, joints=joints, weights=weights, tri_v=tri_v, tri_l=tri_l, tri_m=tri_m, loop_n=loop_n, loop_uv=loop_uv, mats=json.dumps(mats),
    )
    print('@@ person', avatar, len(tri_v), 'triangles, height', round(float(co[:, 1].max()), 3))


def read_clip(work, name):
    arm, _ = load(f'{work}/anim/{name}.fbx')
    par = parents(arm)
    f0, f1 = (int(v) for v in arm.animation_data.action.frame_range)
    q, p = [], []
    for f in range(f0, f1 + 1):
        bpy.context.scene.frame_set(f)
        root = TO_SETVIEW @ arm.matrix_world
        pose = [arm.pose.bones[n].matrix for n in SOURCE]
        row = [unscaled(root @ m) if i < 0 else unscaled(pose[i].inverted() @ m) for m, i in zip(pose, par)]
        q.append([quat(m) for m in row])
        # Bone positions inside the parent are in the library's centimeters.
        p.append([tuple(m.to_translation() * (1.0 if i < 0 else 0.01)) for m, i in zip(row, par)])
    np.savez_compressed(f'{work}/raw/clip_{name}.npz', names=NAMES, parents=par, fps=bpy.context.scene.render.fps, q=np.array(q, np.float32), p=np.array(p, np.float32))
    print('@@ clip', name, f1 - f0, 'frames')


def main():
    args = sys.argv[sys.argv.index('--') + 1:]
    work = args[0]
    os.makedirs(f'{work}/raw', exist_ok=True)
    fetched = [f'person:{a}' for a in sorted(os.listdir(f'{work}/src'))] + [f'clip:{f[:-4]}' for f in sorted(os.listdir(f'{work}/anim'))]
    for job in args[1:] or fetched:
        kind, name = job.split(':', 1)
        (read_person if kind == 'person' else read_clip)(work, name)


main()
