#!/usr/bin/env python3
"""
Cross-checks the Unreal companion bridges (Content/Python) against the
TypeScript engines they mirror, outside Unreal:

  * DMX: fixture profiles equal src/dmxEngine.ts DMX_FIXTURE_PROFILES; Art-Net
    and sACN packets encoded by TypeScript decode with their universe, subnet
    and net intact; fixture decoding agrees with mapDmxChannelsToLight; the
    patch CSV round-trips through csv.DictReader; buffers are per Port-Address.
  * nDisplay: parse_ndisplay_config reads what generateNDisplayConfigXml writes.
  * LiveLink: the TCP server answers a ping on loopback, queues packets, drops a
    client whose line passes MAX_LINE_BYTES, and stop() closes live clients.
  * UE importer: actor (all 16 stances), light, camera and prop rotators, wall
    pieces and furniture placement equal src/ueCoords.ts / architecture.ts /
    scan.ts; the set-dressing rotator agrees with the importer's basis solver.

The TypeScript values come from test/bridges-oracle.ts. Run from the repo root:
    python3 test/bridges-test.py
"""
import json
import math
import os
import errno
import socket
import subprocess
import sys
import tempfile
import time

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "Content", "Python"))

import import_setview as imp  # noqa: E402
import setview_dmx_bridge as dmx  # noqa: E402
import setview_livelink_server as ll  # noqa: E402
import setview_ndisplay_setup as nd  # noqa: E402
import setview_setdressing_bridge as sd  # noqa: E402

PASSED = 0
SKIPPED = 0


class SkipCheck(Exception):
    """A check that cannot run in this environment (not a failure)."""


# errno values that mean "this sandbox does not allow loopback sockets".
LOOPBACK_DENIED = {errno.EPERM, errno.EACCES, errno.EADDRNOTAVAIL}


def require_loopback_tcp():
    """Skips the calling check where a loopback TCP bind or connect is refused.

    Some sandboxes allow bind() on 127.0.0.1 but refuse connect() with EPERM.
    """
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        socket.create_connection(srv.getsockname(), timeout=2).close()
    except OSError as e:
        if isinstance(e, PermissionError) or e.errno in LOOPBACK_DENIED:
            raise SkipCheck(f"loopback TCP is not allowed here ({e})")
        raise
    finally:
        srv.close()


def check(name, fn):
    global PASSED, SKIPPED
    try:
        fn()
    except SkipCheck as why:
        SKIPPED += 1
        print(f"  skip {name}: {why}")
        return
    except Exception:
        print(f"  FAIL {name}")
        raise
    PASSED += 1
    print(f"  ok   {name}")


def oracle():
    out = subprocess.run(
        ["node", "--experimental-strip-types", "--no-warnings", os.path.join(REPO_ROOT, "test", "bridges-oracle.ts")],
        cwd=REPO_ROOT, capture_output=True, text=True, check=True,
    )
    return json.loads(out.stdout)


def close(a, b, eps, what):
    assert abs(a - b) <= eps, f"{what}: {a} != {b}"


def rotator_close(py, ts, what, eps=1e-6):
    """py: (pitch, yaw, roll) tuple or dict; ts: {pitch, yaw, roll}. Yaw/roll compared mod 360."""
    if isinstance(py, dict):
        py = (py["pitch"], py["yaw"], py["roll"])
    for got, key in zip(py, ("pitch", "yaw", "roll")):
        d = (got - ts[key] + 180.0) % 360.0 - 180.0
        assert abs(d) <= eps, f"{what} {key}: {got} != {ts[key]}"


T = oracle()


# --- DMX ----------------------------------------------------------------------

def dmx_profiles_match():
    ts = {p["id"]: p for p in T["dmxProfiles"]}
    assert set(ts) == set(dmx.FIXTURE_PROFILES), f"profile ids differ: {set(ts) ^ set(dmx.FIXTURE_PROFILES)}"
    for pid, prof in dmx.FIXTURE_PROFILES.items():
        assert prof["totalChannels"] == ts[pid]["totalChannels"], pid
        assert [list(m) for m in prof["mappings"]] == ts[pid]["mappings"], f"{pid} mappings drifted from dmxEngine.ts"


def dmx_artnet_decode():
    pkt = bytes.fromhex(T["artnetHex"])
    d = dmx.ArtNetCodec.decode(pkt)
    assert d is not None
    assert (d["net"], d["subnet"], d["universe"]) == (2, 3, 5), d
    assert d["portAddress"] == (2 << 8) | (3 << 4) | 5
    assert bytes(d["channels"]) == bytes.fromhex(T["universeHex"])
    assert d["sequence"] == 9
    # A length past 512 is refused, not read past the slots.
    bad = bytearray(pkt)
    bad[16:18] = (513).to_bytes(2, "big")
    assert dmx.ArtNetCodec.decode(bytes(bad)) is None


def dmx_sacn_decode():
    d = dmx.SacnCodec.decode(bytes.fromhex(T["sacnHex"]))
    assert d is not None and d["universe"] == 7 and d["sequence"] == 4
    assert bytes(d["channels"]) == bytes.fromhex(T["universeHex"])


def dmx_fixture_decode_matches_ts():
    universe = bytes.fromhex(T["universeHex"])
    for row in T["dmxLights"]:
        got = dmx.decode_fixture(universe, row["profileId"], row["start"])
        what = f'{row["profileId"]} @ {row["start"]}'
        # TypeScript rounds intensity to two places.
        close(round(got["intensity"] * 100) / 100, row["intensity"], 1e-9, f"{what} intensity")
        if row["hasCct"]:
            assert got["kelvin"] == row["kelvin"], f'{what} kelvin {got["kelvin"]} != {row["kelvin"]}'
        if row["hasRgb"]:
            hexed = "#" + "".join(f"{round(c * 255):02x}" for c in got["color"])
            assert hexed == row["colorHex"].lower(), f"{what} colour {hexed} != {row['colorHex']}"


def dmx_csv_round_trip():
    patches = dmx.read_patch_csv(T["patchCsv"])
    assert len(patches) == len(T["patches"])
    for got, want in zip(patches, T["patches"]):
        assert got["lightName"] == want["lightName"].strip(), got
        assert got["universe"] == want["universe"] and got["startAddress"] == want["startAddress"], got
        assert got["fixtureProfileId"] == want["fixtureProfileId"], got
        assert got["enabled"] == want["enabled"], got


def dmx_buffers_keep_subnets_apart():
    server = dmx.SetViewDmxBridgeServer(protocol="artnet", net=0, subnet=1)
    assert server.bind_ip == "127.0.0.1", "the bridge listens on loopback by default"
    a = {"protocol": "artnet", "portAddress": (0 << 8) | (0 << 4) | 2, "channels": bytes([10] * 512)}
    b = {"protocol": "artnet", "portAddress": (0 << 8) | (1 << 4) | 2, "channels": bytes([200] * 512)}
    assert server.ingest(a) and server.ingest(b)
    assert server.wire_universe(2) == (1 << 4) | 2
    fx = server.read_fixture({"universe": 2, "startAddress": 1, "fixtureProfileId": "generic-dimmer"})
    close(fx["intensity"], 200 / 255, 1e-9, "subnet 1 universe 2 reads its own buffer")
    assert server.read_fixture({"universe": 2, "startAddress": 513, "fixtureProfileId": "generic-dimmer"}) is None
    sacn = dmx.SetViewDmxBridgeServer(protocol="sacn", universe_offset=3)
    assert sacn.wire_universe(0) == 4, "sACN universes are 1-based on the wire"
    # A 16-bit channel whose low byte would sit past slot 512 is read as 8-bit, never out of range.
    last = dmx.decode_fixture(bytes([255] * 512), "aputure-600d-16bit", 512)
    close(last["intensity"], 1.0, 1e-9, "16-bit at the last slot")


# --- nDisplay ---------------------------------------------------------------------

def ndisplay_parses_ts_xml():
    with tempfile.NamedTemporaryFile("w", suffix=".ndisplay", delete=False, encoding="utf-8") as f:
        f.write(T["ndisplayXml"])
        path = f.name
    try:
        stage = nd.parse_ndisplay_config(path)
    finally:
        os.unlink(path)
    assert len(stage["screens"]) == T["ndisplayEnabledWalls"], (len(stage["screens"]), T["ndisplayEnabledWalls"])
    assert stage["nodes"], "cluster nodes are read"
    assert any(vp["width"] > 0 for n in stage["nodes"] for vp in n["viewports"]), "viewport sizes are read"
    for s in stage["screens"]:
        assert s["size_cm"][0] > 0 and s["size_cm"][1] > 0, s
        assert s["resolution_px"][0] > 0, s
    assert [c["focal_length_mm"] for c in stage["cameras"]] == [35.0], stage["cameras"]
    assert sum(1 for n in stage["nodes"] if n["primary"]) == 1, "exactly one primary node"


# --- LiveLink ------------------------------------------------------------------------

def _recv_until_closed(sock, timeout=3.0):
    sock.settimeout(timeout)
    end = time.time() + timeout
    while time.time() < end:
        try:
            if sock.recv(65536) == b"":
                return True
        except (ConnectionResetError, BrokenPipeError):
            return True
        except socket.timeout:
            return False
    return False


def livelink_loopback():
    require_loopback_tcp()
    server = ll.SetViewLiveLinkServer(port=0)
    assert server.bind_ip == "127.0.0.1"
    assert server.start()
    try:
        port = server.server_socket.getsockname()[1]
        c = socket.create_connection(("127.0.0.1", port), timeout=2)
        c.sendall(b'{"type":"ping","payload":{"n":1}}\n')
        c.settimeout(2)
        reply = b""
        while not reply.endswith(b"\n"):
            reply += c.recv(4096)
        pong = json.loads(reply)
        assert pong["type"] == "pong" and pong["payload"] == {"n": 1}, pong

        frame = {"type": "camera", "position": {"x": 1, "y": 1.6, "z": -2}, "rotation": {"x": 0, "y": 0, "z": 0, "w": 1}}
        c.sendall((json.dumps(frame) + "\n").encode())
        deadline = time.time() + 2
        while server.total_frames_received < 1 and time.time() < deadline:
            time.sleep(0.01)
        assert server.total_frames_received == 1
        assert server.message_queue.get_nowait()["position"]["x"] == 1

        # A line that never ends is cut off at MAX_LINE_BYTES.
        hog = socket.create_connection(("127.0.0.1", port), timeout=2)
        try:
            hog.sendall(b"x" * (ll.MAX_LINE_BYTES + 70000))
        except (BrokenPipeError, ConnectionResetError):
            pass
        assert _recv_until_closed(hog), "an oversize line must drop the client"
        hog.close()

        # stop() closes the clients that are still connected.
        deadline = time.time() + 2
        while server.client_count != 1 and time.time() < deadline:
            time.sleep(0.01)
        assert server.client_count == 1, server.client_count
        server.stop()
        assert _recv_until_closed(c), "stop() must close live client sockets"
        assert server.client_count == 0
        c.close()
    finally:
        server.stop()


# --- UE importer and set-dressing parity with ueCoords --------------------------------------

def importer_rotators_match_ts():
    assert len(T["actorRotators"]) == 16
    for row in T["actorRotators"]:
        rotator_close(imp.sv_actor_rotator(row["heading"], row["stance"]), row["rot"], f'stance {row["stance"]}', 1e-5)
    for row in T["lightRotators"]:
        rotator_close(imp.sv_light_rotator(row["ry"], row["rx"]), row["rot"], f'light {row["ry"]},{row["rx"]}', 1e-5)
    for row in T["cameraRotators"]:
        rotator_close(imp.sv_quat_to_ue_rotator(row["q"]), row["rot"], f'camera {row["q"]}', 1e-5)
    for row in T["propRotators"]:
        rotator_close(imp.sv_body_rotator(imp.sv_prop_quat(row["prop"])), row["rot"], f'prop {row["prop"]}', 1e-5)


def importer_walls_and_furniture_match_ts():
    got = imp.wall_pieces(T["wall"])
    want = T["wallPieces"]
    assert len(got) == len(want), (got, want)
    for g, w in zip(got, want):
        for k in ("x0", "x1", "y0", "y1"):
            close(g[k], w[k], 1e-9, f"wall piece {k}")
    moved = imp.apply_furniture(T["scan"]["meshes"], T["furniture"])
    for mesh, want in zip(moved, T["movedPositions"]):
        for a, b in zip(mesh["positions"], want):
            close(a, b, 1e-5, "furniture vertex")


def setdressing_rotator_matches_importer():
    # dressing_item_transform builds its rotator from (X, Z) axes; the importer's
    # ue_basis_to_rotator builds one from (forward, up). Same body, same answer.
    for rot in [(0.0, 0.0, 0.0), (0.2, 0.5, -0.4), (1.3, -2.0, 0.7), (-0.6, 3.0, 1.5)]:
        item = {"position": {"x": 0.5, "y": 0, "z": -1}, "rotation": {"x": rot[0], "y": rot[1], "z": rot[2]}, "scale": {"x": 1, "y": 1, "z": 1}}
        got = sd.dressing_item_transform(item)["rotation"]
        q = imp._quat_from_euler_xyz(*rot)
        fwd = imp.sv_direction_to_ue(imp._quat_rotate(q, (0.0, 0.0, 1.0)))
        up = imp.sv_direction_to_ue(imp._quat_rotate(q, (0.0, 1.0, 0.0)))
        want = imp.ue_basis_to_rotator(fwd, None, up)
        rotator_close(got, {"pitch": want[0], "yaw": want[1], "roll": want[2]}, f"dressing {rot}", 1e-6)


if __name__ == "__main__":
    print("SetView bridge cross-checks (Python vs TypeScript)")
    for name, fn in [
        ("DMX profiles equal dmxEngine.ts", dmx_profiles_match),
        ("Art-Net decode keeps net, subnet and universe", dmx_artnet_decode),
        ("sACN decode", dmx_sacn_decode),
        ("fixture decoding equals mapDmxChannelsToLight", dmx_fixture_decode_matches_ts),
        ("patch CSV round-trips with commas, quotes and newlines", dmx_csv_round_trip),
        ("DMX buffers are per Port-Address; slot 512 guard", dmx_buffers_keep_subnets_apart),
        ("nDisplay parser reads generateNDisplayConfigXml", ndisplay_parses_ts_xml),
        ("LiveLink loopback: ping, packets, oversize line, stop closes clients", livelink_loopback),
        ("importer rotators equal ueCoords (16 stances, lights, cameras, tilted props)", importer_rotators_match_ts),
        ("importer wall pieces and furniture equal architecture.ts / scan.ts", importer_walls_and_furniture_match_ts),
        ("set-dressing rotator equals the importer basis solver", setdressing_rotator_matches_importer),
    ]:
        check(name, fn)
    print(f"{PASSED} bridge checks passed" + (f", {SKIPPED} skipped" if SKIPPED else ""))
