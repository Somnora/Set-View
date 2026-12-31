#!/usr/bin/env python3
"""
Cross-checks the Unreal companion bridges (Content/Python) against the
TypeScript engines they mirror, outside Unreal:

  * DMX: fixture profiles equal src/dmxEngine.ts DMX_FIXTURE_PROFILES; Art-Net
    and sACN packets encoded by TypeScript decode with their universe, subnet
    and net intact; fixture decoding agrees with mapDmxChannelsToLight; the
    patch CSV round-trips through csv.DictReader; buffers are per Port-Address.
  * nDisplay: setview_ndisplay_setup.py finds nothing wrong with the stages that
    icvfxExports.ts writes, and finds what is wrong with broken ones.
  * The studios' downloads for Unreal (src/ue5Scripts.ts: sun, LED stage, boom
    microphones, scene) run as they are, whatever the scene is called.
  * LiveLink: the TCP server answers a ping on loopback, queues packets, drops a
    client whose line passes MAX_LINE_BYTES, and stop() closes live clients.
  * UE importer: actor (all 18 stances), light, camera and prop rotators, wall
    pieces and furniture placement equal src/ueCoords.ts / architecture.ts /
    scan.ts; the set-dressing rotator agrees with the importer's basis solver.
  * UE importer, light: sun, sky, moon, a stage's bounce, white balance and
    floor equal src/solarEngine.ts, sky.ts, daylight.ts, setLight.ts.
  * UE importer, package path (P4), against SetView's REAL renderer code run
    by the oracle: package entry paths (bundle.ts) and prop source types
    (props.ts); the steps blocks (setKit.ts stepBlocks); glTF node matrices
    (Object3D.applyMatrix4, bit exact); uploaded models through
    PropRenderer.createPropMesh: the recentre offset (1e-12), every vertex
    through the placement recipes and simulated Interchange, and the
    checker's SetView chain (test/check-import-report.py); the Photo-mode
    original through parseModelBytes and LocationRenderer.setPhoto, as a GLB
    and as PLY files (reader, colours, the converted GLB, recipe C).

The TypeScript values come from test/bridges-oracle.ts. Run from the repo root:
    python3 test/bridges-test.py
"""
import atexit
import base64
import importlib.util
import io
import json
import math
import os
import errno
import shutil
import socket
import struct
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
        cwd=REPO_ROOT, capture_output=True, text=True,
    )
    if out.returncode != 0:
        sys.stderr.write(out.stderr[-4000:])
        raise SystemExit(f"test/bridges-oracle.ts failed (exit {out.returncode})")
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

def ndisplay_stages_are_sound():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "stage.ndisplay")

        def read(text):
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)
            return nd.read_stage(path)

        for case in T["ndisplayStages"]:
            config = read(case["text"])
            assert nd.problems(config) == [], (case["id"], nd.problems(config))
            custom = config["customParameters"]
            assert custom["setview_stage"] == case["name"] and custom["setview_camera"] == "A Cam", custom
            assert float(custom["setview_overscan_percent"]) == case["overscan"]
            lines = nd.describe(config)
            assert case["name"] in lines[0] and len(lines) == 1 + len(config["cluster"]["nodes"]) + len(config["scene"]["screens"])

        # One fault at a time in a good stage.
        good = T["ndisplayStages"][0]["text"]
        node = next(iter(json.loads(good)["nDisplay"]["cluster"]["nodes"]))

        def broken(change):
            stage = json.loads(good)["nDisplay"]
            change(stage, stage["cluster"]["nodes"][node], list(stage["cluster"]["nodes"][node]["viewports"].values()))
            return nd.problems(stage)

        for change, said in [
            (lambda s, n, v: s.update(version="4.27"), "version"),
            (lambda s, n, v: s["cluster"].update(nodes={}), "no render computer"),
            (lambda s, n, v: s["cluster"]["primaryNode"].update(id="nobody"), "primary"),
            (lambda s, n, v: n["window"].update(w=20000), "graphics card"),
            (lambda s, n, v: v[0]["region"].update(x=n["window"]["w"] - 1), "outside the window"),
            (lambda s, n, v: v[1]["region"].update(x=0), "over another viewport"),
            (lambda s, n, v: v[0]["projectionPolicy"]["parameters"].update(screen="Elsewhere"), "does not exist"),
            (lambda s, n, v: s["scene"]["screens"].update({k.upper(): dict(s["scene"]["screens"][k]) for k in list(s["scene"]["screens"])[:1]}), "used twice"),
        ]:
            assert any(said in line for line in broken(change)), (said, broken(change))
        for text, said in [('<?xml version="1.0"?><nDisplay version="5.0"/>', "XML"), ("{}", "KeyError"), ("[1]", "not an nDisplay"), ("{", "not an nDisplay")]:
            try:
                read(text)
            except ValueError as e:
                assert said in str(e), (said, e)
            else:
                raise AssertionError(f"read {text!r}")

    # nDisplay widens the lens's angle, SetView the picture: 20 percent more picture on either side.
    for fov in (10.0, 40.0, 90.0):
        wide = math.tan(math.radians(fov * nd.overscan_multiplier(fov, 20.0)) / 2)
        close(wide / math.tan(math.radians(fov) / 2), 1.2, 1e-9, f"overscan at {fov} degrees")
    close(nd.overscan_multiplier(40.0, 0.0), 1.0, 1e-12, "no overscan")


# --- The studios' downloads for Unreal ----------------------------------------------

def studio_scripts_run():
    scripts = T["studioScripts"]
    said = {}
    with tempfile.TemporaryDirectory() as folder:
        for what in ("sun", "ndisplay", "sound", "scene"):
            script = scripts[what]
            assert script["file"].startswith("bob_s_set_import_os_") and script["file"].endswith(f"_{what}_ue5.py"), script["file"]
            assert not os.path.exists(os.path.join(REPO_ROOT, "Content", "Python", script["file"])), "a download must not replace a script of the project"
            path = os.path.join(folder, script["file"])
            with open(path, "w", encoding="utf-8") as f:
                f.write(script["text"])
            run = subprocess.run([sys.executable, "-I", "-B", path], capture_output=True, text=True, timeout=120, encoding="utf-8",
                                 env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"})
            assert run.returncode == 0, (what, run.returncode, run.stdout[-800:], run.stderr[-800:])
            said[what] = run.stdout
        assert os.listdir(folder) and all(f.endswith("_ue5.py") for f in os.listdir(folder)), os.listdir(folder)
    assert "outdoors, the sun" in said["sun"], said["sun"]
    assert "12 screen(s) on 1 render computer(s)" in said["ndisplay"] and "Problem" not in said["ndisplay"], said["ndisplay"]
    assert "1 boom mic(s)" in said["sound"], said["sound"]
    for cam in scripts["cameras"]:
        assert f'Boom "1" vs {cam["name"]}: ' in said["sound"], said["sound"]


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
    assert len(T["actorRotators"]) == 18
    for row in T["actorRotators"]:
        rotator_close(imp.sv_actor_rotator(row["heading"], row["stance"]), row["rot"], f'stance {row["stance"]}', 1e-5)
    for row in T["lightRotators"]:
        rotator_close(imp.sv_light_rotator(row["ry"], row["rx"]), row["rot"], f'light {row["ry"]},{row["rx"]}', 1e-5)
    for row in T["cameraRotators"]:
        rotator_close(imp.sv_quat_to_ue_rotator(row["q"]), row["rot"], f'camera {row["q"]}', 1e-5)
    for row in T["propRotators"]:
        rotator_close(imp.sv_body_rotator(imp.sv_prop_quat(row["prop"])), row["rot"], f'prop {row["prop"]}', 1e-5)


def importer_filmbacks_match_ts():
    assert len(T["filmbacks"]) == 4 * 3 * 6
    for row in T["filmbacks"]:
        got = imp.camera_filmback(row["cam"])
        close(got["sensorWidthMm"], row["width"], 1e-9, f'filmback width {row["cam"]}')
        close(got["sensorHeightMm"], row["height"], 1e-9, f'filmback height {row["cam"]}')
        assert got["squeeze"] == row["squeeze"], row["cam"]


def importer_shots_match_ts():
    rows = T["shots"]
    assert len(rows) == 160 and sum(1 for r in rows if len(r["actors"]) > 1 and r["cam"].get("focusTargetActorId") is None) > 60
    for i, row in enumerate(rows):
        who = imp.camera_subject(row["cam"], row["actors"])
        assert (who["id"] if who else None) == row["subject"], f"shot {i}: another subject"
        close(imp.camera_focus_cm(row["cam"], row["actors"]), row["focusM"] * 100, 1e-6, f"shot {i} focus")


def importer_moves_match_ts():
    rows, frames = T["moves"], 0
    for i, row in enumerate(rows):
        got, want = imp.scene_frames(row["scene"], row["fps"]), row["frames"]
        frames += len(got)
        assert len(got) == max(len(one) for one in want["actors"] + want["cameras"]), f"move {i}: {len(got)} frames"
        assert imp.sequence_seconds(row["scene"]) == row["seconds"], f"move {i}: a sequence of {row['seconds']} s"
        for f, (cast, films) in enumerate(got):
            where = f"move {i} frame {f}"
            for a, w in zip(cast, want["actors"]):
                w = w[min(f, len(w) - 1)]
                for k in "xyz":
                    close(a["position"][k], w["position"][k], 1e-9, f"{where} actor {k}")
                close(a["rotationY"], w["rotationY"], 1e-9, f"{where} heading")
                assert (a.get("stance") or "standing") == w["stance"], (where, a.get("stance"), w["stance"])
            for (view, focus), w in zip(films, want["cameras"]):
                w = w[f]
                for k in "xyz":
                    close(view["position"][k], w["position"][k], 1e-9, f"{where} camera {k}")
                q, r = view["rotation"], w["rotation"]
                close(abs(sum(q[k] * r[k] for k in "xyzw")), 1, 1e-9, f"{where} rotation")
                close(view["lensFocalLength"], w["focalMm"], 1e-9, f"{where} lens")
                close(focus, w["focusM"] * 100, 1e-6, f"{where} focus")
    follows = sum(1 for r in rows for c in r["scene"]["cameras"] if c.get("lookAtTargetActorId") and len(c["keyframes"]) > 1)
    assert frames > 5000 and follows > 10, (frames, follows)
    assert len({r["seconds"] for r in rows}) > 6, [r["seconds"] for r in rows]


def importer_light_matches_ts():
    """The sun, the sky, the moon and the lamps beside them, and a stage's bounce and floor."""
    rows = T["daylight"]
    seen = {(r["height"] > 0, r["moon"], r["solar"]["weather"]["cloudCoveragePercent"]) for r in rows}
    assert len(rows) == 24 * 9 and len(seen) > 14, (len(rows), len(seen))
    for r in rows:
        solar, what = r["solar"], f'{r["solar"]["location"].get("locationName")} {r["solar"]["timeOfDayHours"]:.2f}'
        height, compass = imp.sun_position(solar)
        close(height, r["height"], 1e-6, f"{what}: height")
        close((compass - r["compass"] + 180) % 360, 180, 1e-6, f"{what}: compass")
        for got, want, lux in zip(imp.daylight_lux(height, solar), (r["direct"], r["diffuse"]), ("sun", "sky")):
            close(got, want, 1e-6 * max(1, want), f"{what}: lux of the {lux}")
        level = imp.outdoor_levels(height, solar)
        assert bool(level["moon"]) == r["moon"], what
        for k in ("key", "sky", "lamps"):
            close(level[k], r[k], 1e-3 * max(0.05, r[k]), f"{what}: {k}")
        # Unreal's lamp shines the way SetView's sun does, and the moon's the other way round.
        light = imp.surroundings({"solar": solar})["things"][0]
        to_light = [-c for c in imp.ue_rotation_axes(light["rot"])[0]]
        want = [c * (-1 if r["moon"] else 1) for c in imp.sv_direction_to_ue((r["toSun"]["x"], r["toSun"]["y"], r["toSun"]["z"]))]
        if r["moon"] or height > imp.LOWEST_SUN_DEG:
            vec_close(to_light, want, 1e-6, f"{what}: direction")
    assert T["stageFloor"] == imp.STAGE_FLOOR
    for r in T["whiteBalance"]:
        close(imp.white_balance_k(r["k"], r["share"]), r["white"], 1e-6, f"white balance {r}")
    assert len(T["stageLight"]) == 4 * 3
    for r in T["stageLight"]:
        around, what = imp.surroundings({"lights": r["lights"]}, leds=r["leds"]), f'{len(r["lights"])} lamps, LED walls {r["leds"]}'
        # A color of 8 bits is a color of SetView's times the white of the picture.
        white = [c / around["whiteNits"] for c in around["white"]]

        def seen(settings, of_white):
            return [settings["intensity"] * of_white / imp.LUX_PER_UNIT * imp.srgb_to_linear(c / 255) / w for c, w in zip(settings.get("light_color", (255,) * 3), white)]
        gray = around["things"][0]["settings"]
        got = seen(gray, imp.GRAY_SKY_IS * math.pi)
        close(imp.brightness(tuple(got)), imp.brightness(tuple(r["all"])), 0.01 * imp.brightness(tuple(r["all"])), f"{what}: light from all around a stage")
        vec_close(got, r["all"], 0.03 * max(r["all"]), f"{what}: its color")  # Unreal's lamps are as bright as their level before the white balance, SetView's after it
        above = [t for t in around["things"] if t["class"] == "DirectionalLight"]
        assert len(above) == (0 if r["lights"] and not r["leds"] else 1), (what, above)
        for light in above:
            vec_close(seen(light["settings"], 1), r["above"], 0.01 * max(r["above"]), f"{what}: light from one side")
            far = math.sqrt(sum(c * c for c in r["from"]))
            vec_close([-c for c in imp.ue_rotation_axes(light["rot"])[0]], imp.sv_direction_to_ue(tuple(c / far for c in r["from"])), 1e-6, f"{what}: where it comes from")
        assert [t["label"] for t in above] == (["SetView LED Light"] if r["leds"] else ["SetView Work Light Above"])[:len(above)], (what, above)


def importer_led_walls_match_ts():
    """The dark boxes for LED walls: their fronts are where SetView has the lit side, facing the stage."""
    assert len(T["ledStages"]) == 5 * 3
    kinds = set()
    for r in T["ledStages"]:
        got = imp.led_boxes({"icvfx": r["icvfx"]})
        assert [w["id"] for w, _mesh, _boxes in got] == [w["id"] for w in r["walls"]], r["icvfx"]["stageName"]
        for (wall, mesh, boxes), want in zip(got, r["walls"]):
            disc, what = wall["type"] == "ceiling_canopy" and wall["radiusM"] > 0, f'{r["icvfx"]["stageName"]}, {wall["id"]}'
            kinds.add((wall["type"], disc))
            assert mesh == (imp.CYLINDER_ASSET if disc else imp.CUBE_ASSET) and len(boxes) == len(want["panels"]), (what, len(boxes), len(want["panels"]))
            for (loc, rot, scale), p in zip(boxes, want["panels"]):
                normal, up, front = (imp.sv_direction_to_ue((p[k]["x"], p[k]["y"], p[k]["z"])) for k in ("normal", "up", "center"))
                ahead, _right, top = imp.ue_rotation_axes(rot)
                if disc:  # a cylinder stands on its flat side
                    vec_close([abs(c) for c in top], [abs(c) for c in normal], 1e-6, f"{what}: lies flat")
                    size = (p["widthM"], p["heightM"], imp.LED_DEPTH_M)
                else:
                    vec_close(ahead, normal, 1e-6, f"{what}: faces")
                    vec_close(top, up, 1e-6, f"{what}: stands")
                    size = (imp.LED_DEPTH_M, p["widthM"], p["heightM"])
                vec_close(scale, size, 1e-9, f"{what}: size")
                vec_close([c + 50 * imp.LED_DEPTH_M * n for c, n in zip(loc, normal)], [100 * c for c in front], 1e-6, f"{what}: front")
    assert kinds == {("curved_perimeter", False), ("ceiling_canopy", True), ("ceiling_canopy", False), ("wild_wall", False), ("flat_wall", False), ("floor_panel", False)}, kinds
    assert imp.led_boxes({}) == [] == imp.led_boxes({"icvfx": {"enabled": False, "walls": r["icvfx"]["walls"]}})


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


def setdressing_boxes_hold_the_drawn_pieces():
    # The turned box Unreal gets holds the piece SetView draws, and no more: seen
    # along the piece's own axes both are the same size. Checked by the box's
    # middle and by the axis-aligned bounds of its corners against the drawn mesh.
    assert len(T["dressing"]) > 20, len(T["dressing"])
    walls = 0
    for row in T["dressing"]:
        item, lo, hi = row["item"], row["min"], row["max"]
        t = sd.dressing_item_transform(item)
        assert t["mesh"] == sd.CUBE_ASSET
        yaw = math.radians(t["rotation"]["yaw"])
        assert abs(t["rotation"]["pitch"]) < 1e-6 and abs(t["rotation"]["roll"]) < 1e-6
        cx, cy, cz = t["location"]
        sx, sy, sz = (50.0 * s for s in t["scale"])
        xs, ys = [], []
        for a in (-1, 1):
            for b in (-1, 1):
                xs.append(cx + a * sx * math.cos(yaw) - b * sy * math.sin(yaw))
                ys.append(cy + a * sx * math.sin(yaw) + b * sy * math.cos(yaw))
        # SetView x is Unreal y, y is z, z is -x.
        want = [(-hi[2], -lo[2]), (lo[0], hi[0]), (lo[1], hi[1])]
        got = [(min(xs), max(xs)), (min(ys), max(ys)), (cz - sz, cz + sz)]
        for axis, (g, w) in enumerate(zip(got, want)):
            assert g[0] <= w[0] * 100 + 0.1 and g[1] >= w[1] * 100 - 0.1, (item["propType"], axis, g, w)
        close(got[2][0], want[2][0] * 100, 0.1, f"{item['propType']} base")
        close(got[2][1], want[2][1] * 100, 0.1, f"{item['propType']} top")
        close(max(item["sizeM"].values()) * 100, 2 * max(sx, sy, sz), 0.02, f"{item['propType']} size")
        if abs(math.sin(2 * item["rotation"]["y"])) < 1e-6:
            walls += 1
            for g, w in zip(got, want):
                close(g[0], w[0] * 100, 0.12, f"{item['propType']} box")
                close(g[1], w[1] * 100, 0.12, f"{item['propType']} box")
    assert walls > 5, walls


# --- UE importer, package path (P4): SetView's real renderer as the oracle ------------------

_CHECKER = []
_PACKAGE = {}


def checker():
    """test/check-import-report.py, loaded as test/import-test.py loads it (its SetView chain)."""
    if not _CHECKER:
        spec = importlib.util.spec_from_file_location("check_import_report", os.path.join(REPO_ROOT, "test", "check-import-report.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _CHECKER.append(mod)
    return _CHECKER[0]


def sample_package():
    """The GLB-original sample package (test/make-sample-package.ts), built once into a temp folder."""
    if "path" not in _PACKAGE:
        tmp = tempfile.mkdtemp(prefix="setview-bridges-")
        atexit.register(shutil.rmtree, tmp, True)
        path = os.path.join(tmp, "sample.setviewpkg")
        res = subprocess.run(
            ["node", "--experimental-strip-types", "--no-warnings", os.path.join(REPO_ROOT, "test", "make-sample-package.ts"), path],
            cwd=REPO_ROOT, capture_output=True, text=True,
        )
        assert res.returncode == 0, "make-sample-package.ts failed: " + res.stdout + res.stderr
        _PACKAGE["path"] = path
    return _PACKAGE["path"]


def triples(flat):
    return [(flat[i], flat[i + 1], flat[i + 2]) for i in range(0, len(flat) - 2, 3)]


def to_ue(p):
    """A SetView point (metres) where Unreal has it (cm)."""
    return imp.sv_to_ue_location({"x": p[0], "y": p[1], "z": p[2]})


def scaled_tol(eps, points):
    """eps * (1 + max |coordinate|): double arithmetic at the points' magnitude."""
    return eps * (1.0 + max((abs(c) for p in points for c in p), default=0.0))


def obj_text_tol(sigma):
    """tol_B (plan 2d): '%.6f' cm text, at most 5e-7 per coordinate, through an actor scale sigma."""
    return 1e-9 + 5e-7 * math.sqrt(3.0) * max(abs(v) for v in sigma)


def vec_close(a, b, eps, what):
    assert len(a) == len(b), f"{what}: {len(a)} vs {len(b)} components"
    for k, (x, y) in enumerate(zip(a, b)):
        close(x, y, eps, f"{what}[{k}]")


def points_close(got, want, eps, what):
    assert len(got) == len(want), f"{what}: {len(got)} points vs {len(want)}"
    worst = max((abs(x - y) for p, q in zip(got, want) for x, y in zip(p, q)), default=0.0)
    assert worst <= eps, f"{what}: worst difference {worst} > {eps}"


def nearest_both_ways(got, want, eps, what):
    """Every point within eps (max norm) of some target, and every target of some point."""
    def far(p, pool):
        return min(max(abs(x - y) for x, y in zip(p, q)) for q in pool)
    worst = max(max(far(p, want) for p in got), max(far(q, got) for q in want))
    assert worst <= eps, f"{what}: worst nearest-vertex distance {worst} > {eps}"


def concat(meshes):
    points, tris = [], []
    for pts, t in meshes:
        base = len(points)
        points.extend(tuple(p) for p in pts)
        tris.extend(base + i for i in t)
    return points, tris


def stats_close(got, want, eps, what):
    """triangle_stats dicts: bounds and centroid within eps, area within eps relative, same triangle count."""
    assert got["triangles"] == want["triangles"], f'{what}: {got["triangles"]} triangles vs {want["triangles"]}'
    for k in ("min", "max"):
        vec_close(got["bounds"][k], want["bounds"][k], eps, f"{what} bounds {k}")
    vec_close(got["centroid"], want["centroid"], eps, f"{what} centroid")
    close(got["area"], want["area"], eps * max(1.0, abs(want["area"])), f"{what} area")


def package_paths_match_bundle():
    rows = T["packagePaths"]
    assert len(rows) == 40, len(rows)
    for r in rows:
        assert imp.package_path_id(r["id"]) == r["pathId"], (r["id"], imp.package_path_id(r["id"]), r["pathId"])
        assert imp.package_entry_path("blobs", r["id"], r["ext"]) == r["blob"], (r, imp.package_entry_path("blobs", r["id"], r["ext"]))
        assert imp.package_entry_path("props", r["id"], r["ext"]) == r["prop"], (r, imp.package_entry_path("props", r["id"], r["ext"]))


def prop_source_types_match_props():
    rows = T["propSourceTypes"]
    assert len(rows) == 18, len(rows)
    for r in rows:
        got = imp.resolve_prop_source_type(r["sourceType"], r["key"])
        assert got == r["out"], f'resolvePropSourceType({r["sourceType"]!r}, {r["key"]!r}) is {r["out"]!r}, importer says {got!r}'


def steps_blocks_match_renderer():
    chk = checker()
    assert [s["id"] for s in T["steps"]] == ["steps_8", "steps_16", "steps_24"], [s["id"] for s in T["steps"]]
    for s in T["steps"]:
        kit = imp.steps_kit_piece(s["id"])
        assert kit is not None, s["id"]
        for k in ("widthM", "heightM", "depthM"):
            close(kit[k], s[k], 1e-12, f'{s["id"]} {k}')
        assert kit["count"] == s["count"], (s["id"], kit["count"], s["count"])
        blocks = imp.steps_blocks(s["id"])
        assert len(blocks) == len(s["blocks"]), (s["id"], len(blocks), len(s["blocks"]))
        for i, (got, want) in enumerate(zip(blocks, s["blocks"])):
            vec_close(got["min"], want["min"], 1e-12, f'{s["id"]} block {i} min')
            vec_close(got["max"], want["max"], 1e-12, f'{s["id"]} block {i} max')
    assert imp.steps_kit_piece("steps_12") is None and imp.steps_blocks("apple_box_full") == []
    # A placed flight (prop-4, and a tilted, scaled steps_24): the checker's SetView chain against
    # three's world vertices (BoxGeometry stores float32), statistics in metres, and the outward
    # winding term (closed blocks: three times their volume, whatever the triangulation).
    for name in ("stepsProp", "stepsPropTilted"):
        row = T[name]
        pts, tris, _normals = chk.setview_steps_mesh(row["prop"])
        three = triples(row["world"])
        stats_close(imp.triangle_stats(pts, tris), imp.triangle_stats(three, row["index"]), 1e-6, f"{name} statistics (m)")
        got, _ = imp.model_frame_outward(pts, tris)
        want, _ = imp.model_frame_outward(three, row["index"])
        assert got > 0, f"{name}: the steps face inward ({got})"
        close(got, want, 1e-6 * abs(want), f"{name} outward winding term")


def node_matrices_match_three():
    rows = T["nodeMatrices"]
    kinds = {}
    for r in rows:
        kinds[r["kind"]] = kinds.get(r["kind"], 0) + 1
        node = r["node"] if r["kind"] == "trs-node" else {"matrix": r["m"]}
        got = imp.gltf_node_local_matrix(node)
        worst = max(abs(a - b) for a, b in zip(got, r["local"]))
        assert got == r["local"], f'{r["kind"]} node: local matrix differs from three by {worst} (must be bit exact)'
        if r["kind"] in ("trs", "trs-mirror", "branch"):
            assert imp.matrix_is_trs(r["m"]), f'{r["kind"]}: a TRS matrix judged not TRS'
        elif r["kind"] in ("shear", "projective"):
            assert not imp.matrix_is_trs(r["m"]), f'{r["kind"]}: judged TRS'
    assert kinds == {"trs": 20, "trs-mirror": 10, "shear": 10, "projective": 5, "branch": 4, "trs-node": 5}, kinds


def custom_models_match_renderer():
    chk = checker()
    rows = T["customModels"]
    assert [r["name"] for r in rows] == ["prop-5", "prop-6", "prop-7", "data-uri-gltf", "node-turn", "quantized", "obj-irregular", "strip-fan"], [r["name"] for r in rows]
    pkg = sample_package()
    idx = imp.read_package_index(pkg)
    assert idx["problem"] is None, idx["problem"]
    for r in rows:
        name, prop, file_type = r["name"], r["prop"], r["fileType"]
        data = base64.b64decode(r["bytesB64"])
        key = prop["customModelKey"]
        assert imp.resolve_prop_source_type(prop.get("sourceType"), key) == "indexeddb", name
        # three's vertices per triangle corner: the model frame (node matrices applied) and the world.
        three_model, three_world = [], []
        for mesh in r["meshes"]:
            model, world = triples(mesh["model"]), triples(mesh["world"])
            three_model.extend(model[i] for i in mesh["index"])
            three_world.extend(world[i] for i in mesh["index"])
        want_ue = [to_ue(w) for w in three_world]
        if file_type in ("glb", "gltf"):
            doc, buffers = imp.gltf_document(data, file_type)
            problem = imp.gltf_import_problem(doc, file_type, [None if b is None else len(b) for b in buffers])
            assert problem is None, f"{name}: the importer would refuse it ({problem})"
            offset = imp.recentre_offset(imp.gltf_model_bounds(doc, buffers))
            prims = imp.glb_mesh_triangles(doc, buffers)
            corners = [p["points"][i] for p in prims for i in p["triangles"]]
            if name == "strip-fan":
                # Every draw mode is in it, and three drew the strips and fans as these triangles, corner for corner.
                modes = sorted({p.get("mode", 4) for mesh in doc["meshes"] for p in mesh["primitives"]})
                assert modes == [1, 4, 5, 6], modes
                assert len(corners) == 3 * (8 + 2 + 2 + 4 + 4), len(corners)
        else:
            geom = imp.parse_obj_geometry(data.decode("utf-8"))
            offset = imp.recentre_offset(imp.obj_model_bounds(geom))
            pts = triples(geom["positions"])
            corners = [pts[i] for i in geom["triangles"]]
        vec_close(offset, r["offset"], 1e-12, f"{name} recentre offset")
        points_close(corners, three_model, scaled_tol(1e-12, three_model), f"{name} model-frame vertices (reader vs three)")
        if file_type in ("glb", "gltf"):
            loc, rot, scale = imp.gltf_prop_actor_transform(prop, offset)
            got_ue = [imp.ue_transform_point(loc, rot, scale, imp.interchange_gltf_vertex(v)) for v in three_model]
            points_close(got_ue, want_ue, scaled_tol(1e-9, want_ue), f"{name} recipe A through Interchange (cm)")
        else:
            loc, rot, scale = imp.body_local_actor_transform(prop)
            exact = [imp.body_local_obj_line((v[0] - offset[0], v[1] - offset[1], v[2] - offset[2])) for v in three_model]
            got_ue = [imp.ue_transform_point(loc, rot, scale, imp.interchange_obj_vertex(v)) for v in exact]
            points_close(got_ue, want_ue, scaled_tol(1e-9, want_ue), f"{name} recipe B, unrounded (cm)")
            with tempfile.TemporaryDirectory() as tmp:
                path = os.path.join(tmp, f"{imp.ascii_asset_name(key, 'Model')}.obj")
                assert imp.write_body_local_obj(path, pts, geom["triangles"], offset=offset, per_corner=True), name
                with open(path, encoding="utf-8") as fh:
                    written = [tuple(float(x) for x in ln.split()[1:4]) for ln in fh if ln.startswith("v ")]
            got_ue = [imp.ue_transform_point(loc, rot, scale, imp.interchange_obj_vertex(v)) for v in written]
            points_close(got_ue, want_ue, obj_text_tol(scale), f"{name} recipe B through the written OBJ (cm)")
        # The checker's SetView chain (packaged models: model_source, as verify:unreal reads them).
        if name in ("prop-5", "prop-6", "prop-7"):
            entry = imp.package_prop_entry(idx, key)
            assert entry and imp.read_package_bytes(pkg, entry["entry"]) == data, f"{name}: the package does not carry the oracle's bytes"
            meshes, chk_offset, chk_type, _glass = chk.model_source(pkg, key)
            assert chk_type == file_type, (name, chk_type)
            vec_close(chk_offset, r["offset"], 1e-12, f"{name} checker recentre")
        elif file_type in ("glb", "gltf"):
            meshes, chk_offset = [(p["points"], p["triangles"]) for p in prims], offset
        else:
            meshes, chk_offset = [(pts, geom["triangles"])], offset
        sv_pts, sv_tris = concat((chk.setview_prop_points(prop, p, chk_offset), t) for p, t in meshes)
        three_pts, three_tris = concat((triples(m["world"]), m["index"]) for m in r["meshes"])
        stats_close(chk.expected_world_stats(sv_pts, sv_tris), imp.triangle_stats([to_ue(p) for p in three_pts], three_tris),
                    1e-6, f"{name} checker statistics vs three (cm)")


def photo_glb_matches_setphoto():
    chk = checker()
    m = T["photo"]["transform"]
    row = T["photo"]["glb"]
    data = base64.b64decode(row["bytesB64"])
    doc, buffers = imp.gltf_document(data, "glb")
    assert imp.gltf_import_problem(doc, "glb", [None if b is None else len(b) for b in buffers]) is None
    prims = imp.glb_mesh_triangles(doc, buffers)
    model_pts = [p for prim in prims for p in prim["points"]]
    three_world = [w for part in row["parts"] for w in triples(part["world"])]
    loc, rot, scale = imp.photo_actor_transform(m)
    nearest_both_ways([imp.ue_transform_point(loc, rot, scale, imp.interchange_gltf_vertex(p)) for p in model_pts],
                      [to_ue(w) for w in three_world], 1e-3, "recipe C through Interchange vs setPhoto (cm)")
    nearest_both_ways(chk.setview_photo_points(m, model_pts), three_world, 1e-5, "the checker's setview_photo_points vs setPhoto (m)")
    # The packaged original: same bytes, the Photo plan, and photo_source (what verify:unreal compares).
    pkg = sample_package()
    idx = imp.read_package_index(pkg)
    plan = imp.photo_import_plan(imp.load_scene_file(pkg), idx, True)
    assert plan and plan["route"] == "glb" and plan["problem"] is None and not plan["missing"], plan
    assert plan["transform"] == m, "the package's source transform is not the oracle's"
    assert imp.read_package_bytes(pkg, plan["entry"]) == data, "the package does not carry the oracle's GLB"
    meshes = chk.photo_source(pkg, plan)
    sv_pts, sv_tris = concat((chk.setview_photo_points(m, p), t) for p, t in meshes)
    three_pts, three_tris = [], []
    for part in row["parts"]:
        world = triples(part["world"])
        base = len(three_pts)
        three_pts.extend(world)
        three_tris.extend(base + i for i in (part["index"] if part["index"] is not None else range(len(world))))
    assert len(sv_tris) == len(three_tris), f"{len(sv_tris) // 3} triangles vs setPhoto's {len(three_tris) // 3}"
    stats_close(chk.expected_world_stats(sv_pts, sv_tris), imp.triangle_stats([to_ue(p) for p in three_pts], three_tris),
                1e-3, "photo statistics vs setPhoto (cm)")


def _color_0(doc, bin_chunk):
    """The converted GLB's COLOR_0 as floats (float32, tightly packed: what ply_mesh_to_glb writes)."""
    prim = doc["meshes"][0]["primitives"][0]
    if "COLOR_0" not in prim["attributes"]:
        return None, 0
    acc = doc["accessors"][prim["attributes"]["COLOR_0"]]
    assert acc["componentType"] == 5126 and acc["type"] in ("VEC3", "VEC4"), acc
    n = 3 if acc["type"] == "VEC3" else 4
    view = doc["bufferViews"][acc["bufferView"]]
    start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    values = struct.unpack_from(f"<{acc['count'] * n}f", bin_chunk, start)
    return values, n


def photo_ply_matches_setphoto():
    m = T["photo"]["transform"]
    loc, rot, scale = imp.photo_actor_transform(m)
    cases = [("sample photo PLY", T["photo"]["ply"]["bytesB64"], True, T["photo"]["ply"]["parts"])]
    cases += [(v["name"], v["bytesB64"], v["textured"], v["parts"]) for v in T["photo"]["plyVariants"]]
    assert len(cases) == 7, len(cases)
    for name, b64, textured, parts in cases:
        mesh = imp.read_ply_mesh(base64.b64decode(b64))
        assert len(parts) == 1, f"{name}: setPhoto drew {len(parts)} parts"
        part = parts[0]
        assert list(mesh["positions"]) == part["baked"], f"{name}: positions differ from PLYLoader's"
        if part["index"] is None:
            assert mesh["indices"] is None, f"{name}: three's geometry is not indexed"
        else:
            assert mesh["indices"] is not None and list(mesh["indices"]) == part["index"], f"{name}: indices differ from PLYLoader's"
        assert (mesh["colors"] is not None) == textured == part["vertexColors"], (name, textured, part["vertexColors"])
        if part["color"] is None:
            assert mesh["colors"] is None, name
        else:
            assert len(mesh["colors"]) == len(part["color"]), name
            for i, (a, b) in enumerate(zip(mesh["colors"], part["color"])):
                close(a, b, 1e-7 * max(1.0, abs(b)), f"{name} colour {i}")
        # The GLB the importer writes for Interchange holds the same geometry and colours.
        out = io.BytesIO()
        assert imp.ply_mesh_to_glb(mesh, out) == len(out.getvalue()), name
        doc, bin_chunk = imp.parse_glb(out.getvalue())
        prims = imp.glb_mesh_triangles(doc, imp.gltf_buffers(doc, bin_chunk, True))
        pts, tris = imp.ply_mesh_points(mesh)
        assert len(prims) == 1 and prims[0]["points"] == pts and prims[0]["triangles"] == tris, f"{name}: the converted GLB differs"
        colors, n = _color_0(doc, bin_chunk)
        if mesh["colors"] is None:
            assert colors is None, f"{name}: COLOR_0 without PLY colours"
        else:
            assert colors is not None and n == imp.PLY_COLOR_COMPONENTS, (name, n)
            got = [colors[i * n + k] for i in range(len(colors) // n) for k in range(3)]
            assert got == list(mesh["colors"]), f"{name}: COLOR_0 differs from the PLY colours"
        want_ue = [to_ue(w) for w in triples(part["world"])]
        got_ue = [imp.ue_transform_point(loc, rot, scale, imp.interchange_gltf_vertex(p)) for p in prims[0]["points"]]
        points_close(got_ue, want_ue, scaled_tol(1e-9, want_ue), f"{name}: recipe C through Interchange vs setPhoto (cm)")


if __name__ == "__main__":
    print("SetView bridge cross-checks (Python vs TypeScript)")
    for name, fn in [
        ("DMX profiles equal dmxEngine.ts", dmx_profiles_match),
        ("Art-Net decode keeps net, subnet and universe", dmx_artnet_decode),
        ("sACN decode", dmx_sacn_decode),
        ("fixture decoding equals mapDmxChannelsToLight", dmx_fixture_decode_matches_ts),
        ("patch CSV round-trips with commas, quotes and newlines", dmx_csv_round_trip),
        ("DMX buffers are per Port-Address; slot 512 guard", dmx_buffers_keep_subnets_apart),
        ("nDisplay stages are sound, and faults in one are found", ndisplay_stages_are_sound),
        ("the studios' scripts for Unreal run as they are downloaded", studio_scripts_run),
        ("LiveLink loopback: ping, packets, oversize line, stop closes clients", livelink_loopback),
        ("importer rotators equal ueCoords (18 stances, lights, cameras, tilted props)", importer_rotators_match_ts),
        ("importer filmbacks equal cameraFormat (4 formats, 3 aspects, with and without a lens)", importer_filmbacks_match_ts),
        ("importer subject and focus of a camera equal cameraSubject.ts (160 shots, 18 stances)", importer_shots_match_ts),
        ("importer walks, camera moves, zooms, focus pulls and follows equal sceneFrames.ts, frame by frame (36 scenes)", importer_moves_match_ts),
        ("importer sun, sky, moon, bounce and floor equal solarEngine.ts, sky.ts, setLight.ts, stageFloor.ts (216 hours, 9 places; a stage with and without LED walls)", importer_light_matches_ts),
        ("importer's dark boxes stand where icvfxEngine.ts has the LED walls (5 stages, 3 ways round, every kind of wall)", importer_led_walls_match_ts),
        ("importer wall pieces and furniture equal architecture.ts / scan.ts", importer_walls_and_furniture_match_ts),
        ("set-dressing rotator equals the importer basis solver", setdressing_rotator_matches_importer),
        ("set-dressing boxes hold the pieces as SetView draws them", setdressing_boxes_hold_the_drawn_pieces),
        ("package paths equal bundle.ts", package_paths_match_bundle),
        ("prop source types equal props.ts", prop_source_types_match_props),
        ("steps blocks equal setKit.ts stepBlocks", steps_blocks_match_renderer),
        ("node matrices equal three (applyMatrix4)", node_matrices_match_three),
        ("custom models: recentre and placement equal propRenderer", custom_models_match_renderer),
        ("Photo original (GLB): recipe C and the checker's chain equal setPhoto", photo_glb_matches_setphoto),
        ("Photo original (PLY): reader, colours, conversion and recipe C equal parseModelBytes + setPhoto", photo_ply_matches_setphoto),
    ]:
        check(name, fn)
    print(f"{PASSED} bridge checks passed" + (f", {SKIPPED} skipped" if SKIPPED else ""))
