#!/usr/bin/env python3
"""Step 2 of 4: shrink the library's color textures to WebP (needs Pillow).

    python3 scripts/people/textures.py <work dir>

Reads <work>/src/<avatar>/*_color*.tga, writes <work>/tex/<avatar>/<name>.webp. Body and head keep 1024 px (a head has
to hold up in a close-up); hair, glasses and kit get 512. See scripts/people/README.md.
"""
import concurrent.futures, os, sys

from PIL import Image

BIG, SMALL, QUALITY = 1024, 512, 82


def shrink(job):
    src, out = job
    name = os.path.basename(src)
    side = BIG if ('_body_' in name or '_head_' in name) else SMALL
    im = Image.open(src)
    # Only hair, lashes and glasses are cut out by their alpha; elsewhere the channel is unused.
    im = im.convert('RGBA' if 'opacity' in name else 'RGB')
    if max(im.size) > side:
        im = im.resize((side, side), Image.LANCZOS)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    im.save(out, 'WEBP', quality=QUALITY, method=6, exact=True)
    return os.path.getsize(out)


def main():
    work = sys.argv[1]
    jobs = []
    for avatar in sorted(os.listdir(f'{work}/src')):
        for f in sorted(os.listdir(f'{work}/src/{avatar}')):
            if f.endswith('.tga') and '_color' in f:
                jobs.append((f'{work}/src/{avatar}/{f}', f'{work}/tex/{avatar}/{f[:-4]}.webp'))
    with concurrent.futures.ProcessPoolExecutor(4) as pool:
        sizes = list(pool.map(shrink, jobs))
    print(f'{len(jobs)} textures, {sum(sizes) / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
