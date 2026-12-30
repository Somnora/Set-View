#!/usr/bin/env python3
"""Step 4 of 4: write public/people from what steps 1 to 3 made (needs numpy and Pillow).

    python3 scripts/people/build.py <work dir> <out dir> [people] [moves] [portraits]
"""
import json
import os
import sys

import numpy as np
from PIL import Image

import clips
import glb
import poses
from rig import Rig

HERE = os.path.dirname(os.path.abspath(__file__))
#: Whose body stands for all the men (m) and all the women (w): within each group every skeleton is the same.
MODEL = {'m': 'Male_Adult_07', 'w': 'Business_Female_01'}


def load(work, kind, name):
    return np.load(f'{work}/raw/{kind}_{name}.npz')


def people(work, out, cast):
    for p in cast['people']:
        person = load(work, 'person', p['avatar'])
        model = load(work, 'person', MODEL[p['id'][0]])
        assert np.abs(person['rest_p'] - model['rest_p']).max() < 0.0005 and np.abs(np.abs(np.sum(person['rest_q'] * model['rest_q'], -1)) - 1).max() < 1e-4, p['avatar']

        def texture(name):
            with open(f"{work}/tex/{p['avatar']}/{name}.webp", 'rb') as f:
                return f.read(), 'opacity' in name

        size, vertices = glb.write_person(f"{out}/{p['id']}.glb", person, texture, {'avatar': p['avatar']})
        print(f"{p['id']:12} {size / 1024:5.0f} KB  {vertices} vertices  {len(person['tri_v'])} triangles")


def moves(work, out, table):
    models = {body: load(work, 'person', avatar) for body, avatar in MODEL.items()}
    rigs = {body: Rig(model) for body, model in models.items()}
    os.makedirs(f'{out}/moves', exist_ok=True)
    made, total = {}, 0
    for body, rig in rigs.items():
        posed = {}
        for name, spec in table['moves'].items():
            own = spec if 'pose' in spec else spec[body]
            if 'pose' in own:
                posed[name] = own['pose']
                continue
            made[body, name] = clip = clips.cut(rig, load(work, 'clip', own['clip']), own, spec.get('seconds'), spec.get('travels', False))
            other = own['clip'][0] != {'m': 'm', 'w': 'f'}[body]
            if other:
                # Danced by the other body: the hips ride as much higher or lower as the legs are longer or shorter.
                k = rig.rest_p[0, 1] / rigs['w' if body == 'm' else 'm'].rest_p[0, 1]
                clip.hips *= k
                clip.spine *= k
            if not spec.get('travels') and not name.startswith('sit'):
                clips.stand_on_spot(rig, clip)
        captured = {k: v for (b, k), v in made.items() if b == body}
        for name, pose in posed.items():
            made[body, name] = poses.make(pose, rig, captured, models[body])
    for (body, name), move in made.items():
        kept, fps = clips.thin(rigs[body], move)
        data, moving = clips.pack(rigs[body], kept, fps)
        with open(f'{out}/moves/{name}-{body}.bin', 'wb') as f:
            f.write(data)
        total += len(data)
        print(f'{name + "-" + body:16} {len(move) / clips.FPS:5.1f} s {fps:5.1f} fps {moving:3} bones {len(data) / 1024:5.0f} KB' + (f'  {move.travel * clips.FPS / len(move):.2f} m/s' if move.travel else ''))
    print(f'{len(made)} movements, {total / 1e6:.2f} MB')


def portraits(work, out, cast):
    """Head and shoulders, cut from the library's own pictures."""
    for p in cast['people']:
        im = Image.open(f"{work}/thumbs/{p['avatar']}.png").convert('RGB')
        a = np.asarray(im).max(-1) > 24
        rows = np.where(a.sum(1) > 6)[0]
        top = rows[0]
        middle = int(np.mean(np.where(a[top:top + 60].any(0))[0]))
        w, h = 176, 208
        box = (middle - w // 2, max(0, top - 14), middle + w // 2, max(0, top - 14) + h)
        im.crop(box).resize((132, 156), Image.LANCZOS).save(f"{out}/{p['id']}.webp", 'WEBP', quality=80, method=6)


def main():
    work, out = sys.argv[1:3]
    what = sys.argv[3:] or ['people', 'moves', 'portraits']
    cast = json.load(open(f'{HERE}/cast.json'))
    os.makedirs(out, exist_ok=True)
    if 'people' in what:
        people(work, out, cast)
    if 'moves' in what:
        moves(work, out, json.load(open(f'{HERE}/moves.json')))
    if 'portraits' in what:
        portraits(work, out, cast)


if __name__ == '__main__':
    main()
