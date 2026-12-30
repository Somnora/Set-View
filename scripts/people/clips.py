"""Cuts, loops, centers and packs captured movement. See moves.json for what is cut from where."""
import struct

import numpy as np

from rig import norm, qinv, qmul, qrot, slerp

FPS = 30
LANDMARKS = ['Head', 'LeftHand', 'RightHand', 'LeftHandMiddle3', 'RightHandMiddle3', 'LeftForeArm', 'RightForeArm', 'LeftFoot', 'RightFoot', 'LeftLeg', 'RightLeg', 'LeftToeBase', 'RightToeBase']


class Move:
    """q: frames x bones x 4, hips and spine: frames x 3. A looping move does not repeat its first frame at the end."""

    def __init__(self, q, hips, spine, travel=0.0):
        self.q, self.hips, self.spine, self.travel = q, hips, spine, travel

    def __len__(self):
        return len(self.q)


def same_side(q):
    """Flips signs so that each frame's rotation is on the same side as the one before."""
    q = q.copy()
    for f in range(1, len(q)):
        flip = np.sum(q[f] * q[f - 1], -1) < 0
        q[f][flip] *= -1
    return q


def best_loop(points, seconds, fade):
    """The stretch of about `seconds` whose two ends look most alike (position and speed of the landmarks)."""
    flat = points.reshape(len(points), -1)
    speed = np.gradient(flat, axis=0) * 6
    look = np.concatenate([flat, speed], 1)
    want = int(seconds * FPS)
    best = None
    for start in range(fade, len(points) - want * 3 // 4, 3):
        for end in range(start + want * 3 // 4, min(len(points), start + want * 5 // 4), 3):
            cost = np.sqrt(np.mean((look[start] - look[end]) ** 2))
            if best is None or cost < best[0]:
                best = (cost, start, end)
    return best[1], best[2]


def cut(rig, raw, spec, seconds=None, travels=False):
    q, p = same_side(norm(raw['q'].astype(float))), raw['p'].astype(float)
    hips, spine = p[:, 0].copy(), p[:, rig.i('Spine')].copy()
    n = len(q)
    if travels:
        # One stride cycle. Its average speed comes out of the hips and becomes `travel`; what is left of their sway stays.
        travel = hips[-1, 2] - hips[0, 2]
        hips[:, 2] -= hips[0, 2] + travel * np.arange(n) / (n - 1)
        hips[:, 0] -= hips[:-1, 0].mean()
        return Move(q[:-1], hips[:-1], spine[:-1], travel)
    whole = 'from' not in spec and (seconds is None or n <= seconds * FPS * 1.25)
    if whole:
        start, end, fade = 0, n - 1, 0
    else:
        fade = 18
        if 'from' in spec:
            start, end = spec['from'], spec['to']
        else:
            wp = rig.world(q, hips, spine)[1]
            start, end = best_loop(wp[:, [rig.i(b) for b in LANDMARKS]], seconds, fade)
    out = Move(q[start:end].copy(), hips[start:end].copy(), spine[start:end].copy())
    if fade:
        # The last frames melt into the ones that lead up to the first, so the loop has no seam.
        k = np.arange(1, fade + 1) / (fade + 1)
        k = k * k * (3 - 2 * k)
        a, b = slice(end - fade, end), slice(start - fade, start)
        out.q[-fade:] = slerp(q[a], q[b], np.repeat(k[:, None], rig.n, 1))
        for track, src in ((out.hips, hips), (out.spine, spine)):
            track[-fade:] = src[a] * (1 - k[:, None]) + src[b] * k[:, None]
    out.q = same_side(out.q)
    return out


def stand_on_spot(rig, move, feet_at=None):
    """Centers a standing move over its feet and puts the soles on the floor."""
    wp = rig.world(move.q, move.hips, move.spine)[1]
    feet = wp[:, [rig.i('LeftFoot'), rig.i('RightFoot')]].mean(axis=(0, 1))
    move.hips[:, 0] -= feet[0]
    move.hips[:, 2] -= feet[2] + 0.03
    return move


def thin(rig, move, limit=0.006):
    """The fewest frames a second that keep every landmark within `limit` meters of the capture, nearly always."""
    n = len(move)
    full = rig.world(move.q, move.hips, move.spine)[1][:, [rig.i(b) for b in LANDMARKS]]
    for step in (4, 3, 2, 1):
        count = max(2, round(n / step))
        at = np.arange(count) * n / count
        kept = resample(move, at, n)
        if step == 1:
            return kept, count * FPS / n
        back = resample(kept, np.arange(n) * count / n, count)
        seen = rig.world(back.q, back.hips, back.spine)[1][:, [rig.i(b) for b in LANDMARKS]]
        if np.percentile(np.linalg.norm(seen - full, axis=-1).max(1), 98) < limit:
            return kept, count * FPS / n


def resample(move, at, n):
    a = np.floor(at).astype(int) % n
    b, k = (a + 1) % n, at - np.floor(at)
    kk = np.repeat(k[:, None], move.q.shape[1], 1)
    mix = lambda t: t[a] * (1 - k[:, None]) + t[b] * k[:, None]
    return Move(slerp(move.q[a], move.q[b], kk), mix(move.hips), mix(move.spine), move.travel)


def pack(rig, move, fps):
    """The file: a 20-byte header, every bone's first rotation, the list of bones that move, hips and spine, rotations.

    All numbers little-endian. Rotations are 4 x int16 (over 32767); positions int16 in tenths of a millimeter.
    """
    q = same_side(norm(move.q))
    turned = 2 * np.degrees(np.arccos(np.clip(np.abs(np.sum(q * q[:1], -1)), 0, 1))).max(0)
    moving = np.where(turned > 0.35)[0]
    still = q[0].copy()
    ints = lambda v, k: np.round(v * k).astype('<i2').tobytes()
    head = struct.pack('<4sHHffHH', b'SVMV', 1, len(q), fps, move.travel, rig.n, len(moving))
    places = np.concatenate([move.hips, move.spine], 1)
    assert np.abs(places).max() < 3.2
    return head + ints(still, 32767) + moving.astype('<u2').tobytes() + ints(places, 10000) + ints(q[:, moving], 32767), len(moving)
