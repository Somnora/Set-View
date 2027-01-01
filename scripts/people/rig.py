"""Rotations and the skeleton, for whole clips at once (numpy arrays: frames x bones x 4)."""
import numpy as np


def norm(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def qmul(a, b):
    ax, ay, az, aw = np.moveaxis(np.asarray(a, float), -1, 0)
    bx, by, bz, bw = np.moveaxis(np.asarray(b, float), -1, 0)
    return np.stack([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz], -1)


def qinv(q):
    return np.asarray(q, float) * np.array([-1, -1, -1, 1.0])


def qrot(q, v):
    q, v = np.asarray(q, float), np.asarray(v, float)
    u, w = q[..., :3], q[..., 3:]
    t = 2 * np.cross(u, v)
    return v + w * t + np.cross(u, t)


def axis(x, y, z, degrees):
    """A turn of so many degrees about an axis."""
    a = np.radians(degrees) / 2
    v = np.array([x, y, z], float) / np.linalg.norm([x, y, z])
    return np.array([*(v * np.sin(a)), np.cos(a)])


def between(a, b):
    """The shortest turn that takes direction a to direction b."""
    a, b = norm(np.asarray(a, float)), norm(np.asarray(b, float))
    q = np.concatenate([np.cross(a, b), 1 + np.sum(a * b, -1, keepdims=True)], -1)
    return norm(q)


def slerp(a, b, k):
    a, b, k = np.asarray(a, float), np.asarray(b, float), np.asarray(k, float)[..., None]
    d = np.sum(a * b, -1, keepdims=True)
    b = np.where(d < 0, -b, b)
    t = np.arccos(np.clip(np.abs(d), 0, 1))
    s = np.sin(t)
    near = s < 1e-5
    s = np.where(near, 1, s)
    return norm(np.where(near, a * (1 - k) + b * k, a * (np.sin((1 - k) * t) / s) + b * (np.sin(k * t) / s)))


class Rig:
    """One body's bones: names, parents, and how each sits in its parent at rest."""

    def __init__(self, npz):
        self.names = [str(n) for n in npz['names']]
        self.parents = [int(p) for p in npz['parents']]
        self.rest_q, self.rest_p = npz['rest_q'].astype(float), npz['rest_p'].astype(float)
        self.n = len(self.names)

    def i(self, name):
        return self.names.index(name)

    def world(self, q, hips, spine=None):
        """World rotations and positions of every bone. q: frames x bones x 4; hips (and spine): frames x 3."""
        f = len(q)
        wq, wp = np.zeros((f, self.n, 4)), np.zeros((f, self.n, 3))
        for i, p in enumerate(self.parents):
            if p < 0:
                wq[:, i], wp[:, i] = q[:, i], hips
            else:
                at = spine if (spine is not None and self.names[i] == 'Spine') else np.broadcast_to(self.rest_p[i], (f, 3))
                wq[:, i] = norm(qmul(wq[:, p], q[:, i]))
                wp[:, i] = wp[:, p] + qrot(wq[:, p], at)
        return wq, wp

    def local(self, wq):
        """Back from world rotations to rotations in the parent."""
        q = wq.copy()
        for i, p in enumerate(self.parents):
            if p >= 0:
                q[:, i] = norm(qmul(qinv(wq[:, p]), wq[:, i]))
        return q
