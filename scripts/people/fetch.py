#!/usr/bin/env python3
"""Step 1 of 4: download the people in cast.json and the captured movement in moves.json from the library.

    python3 scripts/people/fetch.py <work dir> [people] [moves]

Writes <work>/src/<avatar>/, <work>/thumbs/ (the library's picture of each, for the portraits) and <work>/anim/. Files
that are already there, or already read (<work>/raw), are skipped.
"""
import concurrent.futures
import json
import os
import sys
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def get(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return r.read()


def clips(moves):
    names = {m[body]['clip'] for m in moves['moves'].values() for body in ('m', 'w') if 'clip' in m.get(body, {})}
    return sorted(names)


def main():
    work = sys.argv[1]
    what = sys.argv[2:] or ['people', 'moves']
    cast = json.load(open(f'{HERE}/cast.json'))
    source = cast['source']
    tree = json.loads(get(f"https://api.github.com/repos/{source['repo']}/git/trees/{source['commit']}?recursive=1"))
    assert not tree['truncated']
    files = [e['path'] for e in tree['tree'] if e['type'] == 'blob']
    jobs = []
    if 'people' in what:
        for avatar in [p['avatar'] for p in cast['people']]:
            for path in files:
                parts = path.split('/')
                if parts[:2] != ['Assets', 'Avatars'] or avatar not in parts:
                    continue
                if parts[-1] == avatar + '.png':
                    jobs.append((path, f'{work}/thumbs/{parts[-1]}'))
                elif parts[-1] == avatar + '.fbx' or ('_color' in parts[-1] and parts[-1].endswith('.tga')):
                    jobs.append((path, f'{work}/src/{avatar}/{parts[-1]}'))
    if 'moves' in what:
        by_name = {p.split('/')[-1]: p for p in files if p.startswith('Assets/Animations/')}
        for clip in clips(json.load(open(f'{HERE}/moves.json'))):
            if not os.path.exists(f'{work}/raw/clip_{clip}.npz'):
                jobs.append((by_name[clip + '.max.fbx'], f'{work}/anim/{clip}.fbx'))
    jobs = [j for j in jobs if not os.path.exists(j[1])]

    def save(job):
        path, out = job
        data = get(f"https://raw.githubusercontent.com/{source['repo']}/{source['commit']}/{urllib.parse.quote(path)}")
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, 'wb') as f:
            f.write(data)
        return len(data)

    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        total = sum(pool.map(save, jobs))
    print(f'{len(jobs)} files, {total / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
