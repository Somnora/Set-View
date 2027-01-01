"""Poses the library has no performance for, built on the performances it does have.

A pose starts from a captured movement (usually plain standing), so the person keeps breathing, blinking and shifting
their eyes. Arms and legs are then put where they belong with two-bone reaching. Everything is in the actor's own space:
y up, the actor faces +Z, and the actor's left is +X.
"""
import numpy as np

from clips import Move
from rig import axis, norm, qinv, qmul, qrot, slerp

X, Y, Z = np.eye(3)
FINGERS = [f'Hand{f}{k}' for f in ('Thumb', 'Index', 'Middle', 'Ring', 'Pinky') for k in (1, 2, 3)]


def from_axes(a, b, c):
    """The rotations whose columns are these three directions."""
    m = np.stack([a, b, c], -1)
    # The largest of the four is always well away from zero.
    t = np.stack([m[..., 0, 0] - m[..., 1, 1] - m[..., 2, 2], m[..., 1, 1] - m[..., 0, 0] - m[..., 2, 2], m[..., 2, 2] - m[..., 0, 0] - m[..., 1, 1], m[..., 0, 0] + m[..., 1, 1] + m[..., 2, 2]], -1)
    d = {(i, j): m[..., i, j] for i in range(3) for j in range(3)}
    rows = [
        [1 + t[..., 0], d[1, 0] + d[0, 1], d[0, 2] + d[2, 0], d[2, 1] - d[1, 2]],
        [d[1, 0] + d[0, 1], 1 + t[..., 1], d[2, 1] + d[1, 2], d[0, 2] - d[2, 0]],
        [d[0, 2] + d[2, 0], d[2, 1] + d[1, 2], 1 + t[..., 2], d[1, 0] - d[0, 1]],
        [d[2, 1] - d[1, 2], d[0, 2] - d[2, 0], d[1, 0] - d[0, 1], 1 + t[..., 3]],
    ]
    q = np.stack([np.stack(r, -1) for r in rows], -2)
    pick = np.argmax(t, -1)[..., None, None]
    return norm(np.take_along_axis(q, np.broadcast_to(pick, (*pick.shape[:-1], 4)), -2)[..., 0, :])


def limb(direction, hinge):
    """The rotation of a limb that points along `direction` and bends about `hinge`."""
    direction, hinge = np.broadcast_arrays(np.asarray(direction, float), np.asarray(hinge, float))
    d = norm(direction)
    h = norm(hinge - d * np.sum(hinge * d, -1, keepdims=True))
    return from_axes(h, d, np.cross(h, d))


class Figure:
    """A movement being posed."""

    def __init__(self, rig, move):
        self.rig, self.q, self.hips, self.spine = rig, move.q.copy(), move.hips.copy(), move.spine.copy()
        rq, rp = rig.world(rig.rest_q[None], rig.rest_p[:1])
        self.rest_q, self.rest_p = rq[0], rp[0]

    def __len__(self):
        return len(self.q)

    def world(self):
        return self.rig.world(self.q, self.hips, self.spine)

    def at(self, name):
        return self.world()[1][:, self.rig.i(name)]

    def set(self, name, world_q):
        """Gives a bone this rotation in the figure's space; what hangs on it comes along."""
        i, p = self.rig.i(name), self.rig.parents[self.rig.i(name)]
        world_q = np.broadcast_to(world_q, (len(self), 4))
        self.q[:, i] = norm(world_q if p < 0 else qmul(qinv(self.world()[0][:, p]), world_q))

    def turn(self, name, q):
        """Turns a bone about its joint, in the figure's axes."""
        self.set(name, qmul(q, self.world()[0][:, self.rig.i(name)]))

    def bend(self, q, names=('Spine', 'Spine1', 'Spine2')):
        """Shares a turn out over several bones, one on top of the other."""
        part = slerp(np.array([0, 0, 0, 1.0]), q, np.array(1 / len(names)))
        for n in names:
            self.turn(n, part)

    def tilt(self, q, about=(0, 0, 0)):
        """Turns the whole figure about a point."""
        about = np.asarray(about, float)
        self.hips = about + qrot(q, self.hips - about)
        self.q[:, 0] = norm(qmul(q, self.q[:, 0]))

    def rest(self, names):
        """Bones back to how the body was modeled."""
        for n in names:
            self.q[:, self.rig.i(n)] = self.rig.rest_q[self.rig.i(n)]

    def calm(self, share, names=None):
        """Keeps only a share of the movement, about its middle."""
        for i in [self.rig.i(n) for n in names] if names else range(self.rig.n):
            q = self.q[:, i] * np.sign(np.sum(self.q[:, i] * self.q[:1, i], -1, keepdims=True))
            middle = norm(q.mean(0))
            self.q[:, i] = slerp(np.broadcast_to(middle, q.shape), q, np.full(len(q), share))
        self.hips = self.hips.mean(0) + (self.hips - self.hips.mean(0)) * share

    def reach(self, side, kind, target, pole):
        """Puts a hand or a foot at `target`, with the elbow or knee toward `pole`."""
        upper, lower, end = [side + n for n in (('Arm', 'ForeArm', 'Hand') if kind == 'arm' else ('UpLeg', 'Leg', 'Foot'))]
        iu, il, ie = [self.rig.i(n) for n in (upper, lower, end)]
        ru, rl = self.rest_p[il] - self.rest_p[iu], self.rest_p[ie] - self.rest_p[il]
        long_u, long_l = np.linalg.norm(ru), np.linalg.norm(rl)
        start = self.at(upper)
        to = np.broadcast_to(np.asarray(target, float), start.shape) - start
        far = np.clip(np.linalg.norm(to, axis=-1, keepdims=True), 0.05, 0.998 * (long_u + long_l))
        d = norm(to)
        pole = np.broadcast_to(np.asarray(pole, float), start.shape)
        out = norm(pole - d * np.sum(pole * d, -1, keepdims=True))
        along = (long_u**2 - long_l**2 + far**2) / (2 * far)
        joint = d * along + out * np.sqrt(np.maximum(long_u**2 - along**2, 0))
        hinge = np.cross(norm(joint), -out)
        # At rest a knee bends about the actor's left-right axis, an elbow about the axis that brings the hand forward.
        rest_hinge = X if kind == 'leg' else np.cross(norm(ru), Z)
        self.set(upper, qmul(limb(joint, hinge), qmul(qinv(limb(ru, rest_hinge)), self.rest_q[iu])))
        self.set(lower, qmul(limb(d * far - joint, hinge), qmul(qinv(limb(rl, rest_hinge)), self.rest_q[il])))

    def hand(self, side, fingers, palm):
        """Points a hand: where its fingers go and where its palm faces. Half of the turn at the wrist is the forearm's."""
        i = lambda n: self.rig.i(side + n)
        p = self.rest_p
        along = p[i('HandMiddle1')] - p[i('Hand')]
        faces = np.cross(along, p[i('HandIndex1')] - p[i('HandPinky1')]) * (1 if side == 'Left' else -1)
        want = qmul(limb(fingers, palm), qmul(qinv(limb(along, faces)), self.rest_q[i('Hand')]))
        want = np.broadcast_to(want, (len(self), 4))
        wq, wp = self.world()
        arm = norm(wp[:, i('Hand')] - wp[:, i('ForeArm')])
        # How far the wrist would be twisted about the forearm, against how it is at rest.
        natural = qmul(wq[:, i('ForeArm')], qmul(qinv(self.rest_q[i('ForeArm')]), self.rest_q[i('Hand')]))
        off = qmul(want, qinv(natural))
        off = off * np.where(off[:, 3:] < 0, -1, 1)
        half = np.arctan2(np.sum(off[:, :3] * arm, -1), off[:, 3])  # half of the whole turn
        self.turn(side + 'ForeArm', np.concatenate([arm * np.sin(half / 2)[:, None], np.cos(half / 2)[:, None]], -1))
        self.set(side + 'Hand', want)

    def foot(self, side, toes, up, sole=True):
        """Points a foot: where its sole goes and where its upper side faces. Without `sole`, where the toes are seen
        from the ankle: the same in flat shoes and in heels."""
        i = self.rig.i(side + 'Foot')
        along = self.rest_p[self.rig.i(side + 'ToeBase')] - self.rest_p[i]
        if sole:
            along[1] = 0
        self.set(side + 'Foot', qmul(limb(toes, up), qmul(qinv(limb(along, Y)), self.rest_q[i])))
        self.rest([side + 'ToeBase'])

    def fingers(self, side, shape):
        for n, q in shape.items():
            self.q[:, self.rig.i(side + n)] = q

    def parts(self, body, names):
        """Which of the body's surface points go mostly with these bones."""
        most = np.take_along_axis(body['joints'], np.argmax(body['weights'], 1)[:, None], 1)[:, 0]
        return np.isin(most, [self.rig.i(n) for n in names])

    def settle(self, body, sink, without):
        """Moves the figure up or down until its lowest point is `sink` under the floor (the middle of what it does).
        Bones whose names end in one of `without` do not count."""
        some = np.linspace(0, len(self) - 1, 6).astype(int)
        wq, wp = self.rig.world(self.q[some], self.hips[some], self.spine[some])
        counts = ~self.parts(body, [n for n in self.rig.names if n.endswith(without)])
        self.hips[:, 1] -= np.median([skinned(self.rig, body, wq[k], wp[k])[counts, 1].min() for k in range(len(some))]) + sink

    def lay(self, side, body, foot, pole, toes, up, over=0.0, sole=True):
        """Lays a leg down: the foot that far (x, z) from the hip, and as low as the floor, or what is `over` it, lets it."""
        own = self.parts(body, [side + n for n in ('Leg', 'Foot', 'ToeBase')])
        hip, middle, height = self.at(side + 'UpLeg').mean(0), len(self) // 2, over + 0.1
        for _ in range(5):
            self.reach(side, 'leg', (hip[0] + foot[0], height, hip[2] + foot[1]), pole)
            self.foot(side, toes, up, sole)
            wq, wp = self.world()
            height -= skinned(self.rig, body, wq[middle], wp[middle])[own, 1].min() - over

    def leg(self):
        """The length of a leg from hip to ankle, just short of straight."""
        up, knee, ankle = [self.rest_p[self.rig.i('Left' + n)] for n in ('UpLeg', 'Leg', 'Foot')]
        return 0.985 * (np.linalg.norm(knee - up) + np.linalg.norm(ankle - knee))

    def move(self):
        return Move(self.q, self.hips, self.spine)


def skinned(rig, body, wq, wp):
    """The body's surface points for one frame's bone rotations and places."""
    rest = body['rest'].astype(float)
    out = np.zeros((len(body['co']), 3))
    co = body['co'].astype(float)
    for k in range(4):
        j, w = body['joints'][:, k], body['weights'][:, k, None].astype(float)
        local = np.einsum('nji,nj->ni', rest[j, :3, :3], co - rest[j, :3, 3])
        out += w * (qrot(wq[j], local) + wp[j])
    return out


def shape(rig, move, side, frame):
    """How the fingers of one hand are held in one frame of a movement."""
    return {n: move.q[frame, rig.i(side + n)].copy() for n in FINGERS}


def akimbo(fig):
    """Hands on the hips, elbows out."""
    fig.calm(0.8)
    for side, s in (('Left', 1), ('Right', -1)):
        fig.turn(side + 'Shoulder', axis(0, 0, 1, s * 4))
        fig.reach(side, 'arm', fig.at('Hips') + [s * 0.2, 0.095, 0.025], (s * 1, 0.1, -0.55))
        fig.hand(side, (-s * 0.3, -0.62, 0.72), (-s * 1, 0, -0.35))


def lean(fig, body, side):
    """Shoulder against a wall, arms crossed, ankles crossed. `side` is where the wall is: -1 or +1 along x."""
    near, far = ('Right', 'Left') if side < 0 else ('Left', 'Right')
    fig.calm(0.5)
    fig.tilt(axis(0, 0, 1, -side * 9))
    # The hips hang away from the wall a little, and the head comes back upright.
    fig.bend(axis(0, 0, 1, -side * 3))
    fig.bend(axis(0, 0, 1, side * 11), ('Neck', 'Head'))
    fig.hips += [-side * 0.015, -0.012, 0]
    # The foot away from the wall carries the weight; the other one crosses in front of it, up on its toes.
    fig.reach(far, 'leg', (-side * 0.1, 0.102, -0.03), (-side * 0.15, 0, 1))
    fig.foot(far, (-side * 0.3, 0, 1), Y)
    hip = fig.at(near + 'UpLeg').mean(0)
    fig.lay(near, body, (-side * 0.235 - hip[0], 0.1 - hip[2]), (side * 0.1, 0, 1), (-side * 0.35, -0.75, 0.75), (-side * 0.2, 0.72, 0.7))


def point(fig, made):
    """The right arm straight ahead, forefinger out."""
    fig.bend(axis(0, 1, 0, 14))
    fig.bend(axis(0, 1, 0, -12), ('Neck', 'Head'))
    fig.turn('RightShoulder', axis(0, 1, 0, 9))
    shoulder = fig.at('RightArm')
    fig.reach('Right', 'arm', shoulder + [0.07, 0.03, 0.525], (-0.55, -1, 0))
    fig.hand('Right', (0.06, 0.02, 1), (0.45, -1, 0))
    fist = shape(fig.rig, made['knock'], 'Right', fist_frame(fig.rig, made['knock'], 'Right'))
    straight = {n: fig.rig.rest_q[fig.rig.i('Right' + n)] for n in FINGERS if 'Index' in n}
    straight['HandIndex2'] = straight['HandIndex3'] = np.array([0, 0, 0, 1.0])
    fig.fingers('Right', {**fist, **straight})


def fist_frame(rig, move, side):
    """The frame in which a hand is most closed: its fingertips nearest its wrist."""
    wp = rig.world(move.q, move.hips, move.spine)[1]
    tips = [rig.i(side + f'Hand{f}3') for f in ('Index', 'Middle', 'Ring', 'Pinky')]
    return int(np.argmin(np.linalg.norm(wp[:, tips] - wp[:, [rig.i(side + 'Hand')]], axis=-1).sum(1)))


def reach(fig, made):
    """The right hand up to a high shelf, eyes on it."""
    fig.bend(axis(1, 0, 0, -5))
    fig.bend(axis(0, 0, 1, 7))
    fig.bend(axis(1, 0, 0, -26), ('Neck', 'Head'))
    fig.turn('RightShoulder', axis(0, 0, 1, -24))
    shoulder = fig.at('RightArm')
    fig.reach('Right', 'arm', shoulder + [0.04, 0.47, 0.25], (-1, -0.2, -0.5))
    fig.hand('Right', (0.02, 1, 0.5), (0, -0.5, 1))


#: How far cloth and flesh give when somebody sits or lies on them.
SINK = 0.03
SHINS = ('LeftLeg', 'RightLeg', 'Foot', 'ToeBase')


def sit_floor(fig, body):
    """Cross-legged on the floor, hands on the knees."""
    fig.calm(0.6)
    fig.hips[:] = fig.hips.mean(0) * [0, 0, 0]
    # The pelvis rolls back until the seat is what is lowest, and the back rounds to stay over it.
    fig.tilt(axis(1, 0, 0, -25))
    fig.bend(axis(1, 0, 0, 40))
    fig.bend(axis(1, 0, 0, -12), ('Neck', 'Head'))
    legs = [(side, s, fig.at(side + 'UpLeg').mean(0), front, (s * 1, 0.3, 0.55)) for side, s, front in (('Left', 1, 0.27), ('Right', -1, 0.17))]
    for side, s, hip, front, knee in legs:
        fig.reach(side, 'leg', (-s * 0.05, hip[1] - 0.05, front), knee)
    fig.settle(body, SINK, (*SHINS, 'Arm', 'Hand', *FINGERS))
    for side, s, hip, front, knee in legs:  # the feet on their outer edges
        fig.lay(side, body, (-s * 0.05 - hip[0], front - hip[2]), knee, (-s * 0.85, 0, 0.5), (s * 0.5, 0.12, 0.85))
    for side, s in (('Left', 1), ('Right', -1)):
        knee = fig.at(side + 'Leg').mean(0)
        fig.reach(side, 'arm', knee + [-s * 0.06, 0.085, -0.03], (s * 1, -0.2, -0.6))
        fig.hand(side, (-s * 0.25, -0.35, 1), (0, -1, -0.3))


#: The seat of a car over the floor under one's heels, against 0.46 m of a chair; how far one leans back in it; and the
#: middle and radius of its steering wheel, from the driver's place on that floor (src/outdoorShapes.ts has the car).
CAR_SEAT, CAR_LEAN, WHEEL, WHEEL_R = 0.30, 17, np.array([0, 0.685, 0.34]), 0.18


def car(fig, body, made, drives):
    """In a car: leaning back, the legs out in front. A driver has the hands on the wheel and a foot on the pedal."""
    fig.calm(0.6)
    fig.hips[:, [0, 2]] -= fig.hips.mean(0)[[0, 2]]
    fig.hips[:, 1] -= 0.46 - CAR_SEAT
    fig.tilt(axis(1, 0, 0, -CAR_LEAN), fig.hips.mean(0))
    fig.bend(axis(1, 0, 0, CAR_LEAN - 4), ('Neck', 'Head'))
    legs = ((0.03, 0.62), (-0.01, 0.68)) if drives else ((0.02, 0.62), (0.03, 0.66))
    for (side, s), (out, ahead) in zip((('Left', 1), ('Right', -1)), legs):
        tip = 0.5 if drives and side == 'Right' else 0.3
        fig.lay(side, body, (s * out, ahead), (s * 0.16, 1, 0.25), (s * 0.12, tip, 1), (0, 1, -tip))
    if not drives:
        for side, s in (('Left', 1), ('Right', -1)):
            hip, knee = fig.at(side + 'UpLeg').mean(0), fig.at(side + 'Leg').mean(0)
            fig.reach(side, 'arm', hip * 0.36 + knee * 0.64 + [-s * 0.03, 0.105, 0], (s * 1, -0.4, -0.7))
            fig.hand(side, (-s * 0.42, -0.12, 1), (0, -1, -0.1))
        return
    # Up along the wheel, which leans away from the driver, and where the hands hold it: a little above its middle.
    up = qrot(axis(1, 0, 0, np.degrees(0.4)), Y)
    grip = shape(fig.rig, made['knock'], 'Right', fist_frame(fig.rig, made['knock'], 'Right'))
    for side, s in (('Left', 1), ('Right', -1)):
        a = np.radians(24 if s > 0 else 12)
        rim = WHEEL + WHEEL_R * (np.array([s * np.cos(a), 0, 0]) + up * np.sin(a))
        fingers = norm(np.array([-s * 0.1, 0.3, 1.0]))
        fig.reach(side, 'arm', rim - fingers * 0.085 + [s * 0.028, 0.012, 0], (s * 0.75, -1, -0.15))
        fig.hand(side, fingers, (-s * 1, -0.12, 0.2))
        fig.fingers(side, grip if side == 'Right' else mirrored(fig, grip))


def mirrored(fig, shape):
    """How the left hand holds what the right one does: every finger's turn from rest, mirrored across the body."""
    out = {}
    for n, q in shape.items():
        right, left = fig.rig.i('Right' + n), fig.rig.i('Left' + n)
        to_right, to_left = fig.rest_q[right], fig.rest_q[left]
        turn = qmul(to_right, qmul(qmul(qinv(fig.rig.rest_q[right]), q), qinv(to_right))) * [1, -1, -1, 1]
        out[n] = norm(qmul(fig.rig.rest_q[left], qmul(qinv(to_left), qmul(turn, to_left))))
    return out


def lie_up(fig, body):
    """On the back, one hand on the stomach."""
    fig.calm(0.35)
    fig.hips[:, [0, 2]] = 0
    shoulder = fig.at('RightArm')
    fig.reach('Right', 'arm', shoulder + [-0.13, -0.47, -0.05], (-1, 0, -0.35))
    fig.hand('Right', (-0.12, -1, 0.08), (0.75, 0, -0.6))
    belly = fig.at('Spine')
    fig.reach('Left', 'arm', belly + [0.05, 0.045, 0.165], (1, -0.2, -0.45))
    fig.hand('Left', (-1, -0.2, 0.05), (-0.05, 0, -1))
    fig.tilt(axis(1, 0, 0, -90), fig.hips.mean(0))
    fig.settle(body, SINK, SHINS)
    for side, s in (('Left', 1), ('Right', -1)):
        fig.lay(side, body, (s * 0.06, fig.leg()), (s * 0.5, 1, 0), (s * 0.5, 0.75, 0.45), (s * 0.2, 0.5, -0.7))


def lie_down(fig, body):
    """On the front, asleep: the head on its side, one arm up beside it."""
    fig.calm(0.3)
    fig.hips[:, [0, 2]] = 0
    fig.bend(axis(1, 0, 0, -6), ('Neck', 'Head'))
    fig.bend(axis(0, 1, 0, 72), ('Spine2', 'Neck', 'Neck', 'Head', 'Head'))
    fig.reach('Left', 'arm', fig.at('LeftArm') + [0.17, 0.3, 0.06], (1, -0.2, -0.05))
    fig.hand('Left', (-0.35, 1, 0.08), (0, 0, 1))
    fig.reach('Right', 'arm', fig.at('RightArm') + [-0.2, -0.45, 0.06], (-1, 0, -0.2))
    fig.hand('Right', (-0.1, -1, 0.12), (0.2, 0, -1))
    fig.tilt(axis(1, 0, 0, 90), fig.hips.mean(0))
    fig.settle(body, SINK, SHINS)
    fig.lay('Right', body, (-0.06, -fig.leg()), (-0.2, -1, 0), (-0.35, -0.25, -1), (0, -1, 0.1), sole=False)
    fig.lay('Left', body, (0.2, -0.82 * fig.leg()), (1, -0.12, 0.1), (0.35, -0.25, -1), (0, -1, 0.1), sole=False)


def lie_side(fig, body, side):
    """On one side with the knees drawn up, the head on the arm. The head ends up at `side` (-1 or +1) along x."""
    low, high = ('Right', 'Left') if side < 0 else ('Left', 'Right')
    s = -side  # toward the upper side of the body
    fig.calm(0.3)
    fig.hips[:, [0, 2]] = 0
    fig.bend(axis(1, 0, 0, 14))
    fig.bend(axis(1, 0, 0, 8), ('Neck', 'Head'))
    fig.bend(axis(0, 0, 1, s * 14), ('Neck', 'Head'))
    fig.turn(low + 'Shoulder', axis(0, 1, 0, s * 18))
    fig.reach(low, 'arm', fig.at('Head') + np.array([-s * 0.13, 0.07, 0.16]), (0, -0.6, 1))
    fig.hand(low, (0, 1, -0.15), (s, 0, 0))
    fig.reach(high, 'arm', fig.at(high + 'Arm') + np.array([-s * 0.3, -0.2, 0.33]), (s * 0.4, -1, 0.2))
    fig.hand(high, (-s * 0.55, 0.25, 0.75), (-s * 0.6, -0.5, -0.4))
    fig.tilt(axis(0, 0, 1, s * 90), fig.hips.mean(0))
    fig.settle(body, SINK, SHINS)
    for leg, foot, over in ((low, (s * 0.46, -0.1), 0), (high, (s * 0.4, 0.02), 0.09)):
        fig.lay(leg, body, foot, (-s * 0.6, 0, 1), (s * 0.85, -0.05, 0.35), (-s * 0.35, 0, 0.85), over)


def make(name, rig, made, body):
    """One posed movement. `made` holds this body's captured ones; `body` is what Blender read, for its surface."""
    fig = Figure(rig, made['crossed' if name.startswith('lean') else 'sit' if name.startswith('car') else 'stand'])
    hips_up = fig.hips[:, 1].mean()
    if name == 'lean-left':
        lean(fig, body, -1)
    elif name == 'lean-right':
        lean(fig, body, 1)
    elif name == 'akimbo':
        akimbo(fig)
    elif name == 'point':
        point(fig, made)
    elif name == 'reach':
        reach(fig, made)
    elif name == 'sit-floor':
        sit_floor(fig, body)
    elif name in ('car-drive', 'car-ride'):
        car(fig, body, made, name == 'car-drive')
    elif name == 'lie-up':
        lie_up(fig, body)
    elif name == 'lie-down':
        lie_down(fig, body)
    elif name == 'lie-left':
        lie_side(fig, body, -1)
    elif name == 'lie-right':
        lie_side(fig, body, 1)
    else:
        raise KeyError(name)
    if name.startswith('lie'):
        # Lying down from the mark, the feet stay on it: where the plain figure, the exporters and the Unreal importer have a lying actor.
        fig.hips += hips_up * {'lie-up': -Z, 'lie-down': Z, 'lie-left': -X, 'lie-right': X}[name]
    return fig.move()
