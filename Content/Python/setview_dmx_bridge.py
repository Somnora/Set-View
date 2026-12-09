# -*- coding: utf-8 -*-
"""
SetView DMX512, Art-Net 4 & ANSI E1.31 sACN Virtual Production Lighting Bridge for Unreal Engine 5
--------------------------------------------------------------------------------------------------
Receives real-time DMX512 packets over Art-Net 4 (UDP 6454) or sACN (UDP 5568) streamed from SetView,
decodes fixture channel profiles, and drives Unreal Engine Cine Lights, Rect Lights, Spot Lights,
and DMX Fixture Actors in real time during virtual production stage playback.

Features:
  - Art-Net 4 (OpDmx 0x5000) and ANSI E1.31 sACN packet decoding.
  - Multi-universe buffer support (Universes 0 to 15, 512 channels each).
  - 8-bit and 16-bit fixture parameter mappings: intensity, CCT, RGB, pan, tilt, beam angle.
  - Automatic Cine Light actor creation and binding based on SetView patch manifests.
  - Locked universe buffers filled by a network thread and read on the game thread (Slate post-tick).
  - Standalone verification mode for running outside Unreal Engine.

Usage in Unreal Engine 5 (Output Log -> Python console):
    import setview_dmx_bridge as dmx_bridge
    server = dmx_bridge.start_dmx_bridge(protocol='artnet', port=6454, patch_file='/path/scene.setview.json')

Usage via Command Line / Standalone Mode:
    python3 Content/Python/setview_dmx_bridge.py [--protocol artnet|sacn] [--port 6454]
        [--bind 127.0.0.1] [--net 0] [--subnet 0] [--universe-offset 0] [--patch scene.setview.json]

Binds 127.0.0.1 by default (SetView's bridge on the same computer). To take
packets from a console or another machine, pass --bind 0.0.0.0 (or a LAN
address) and allow UDP 6454 / 5568 through the firewall.

Channel layouts come from FIXTURE_PROFILES, a copy of src/dmxEngine.ts
DMX_FIXTURE_PROFILES (test/bridges-test.py fails if they drift apart).
"""

import os
import io
import csv
import sys
import time
import math
import json
import socket
import struct
import select
import threading
import argparse
from typing import Dict, Any, Optional, List, Tuple

try:
    import unreal  # type: ignore
    IN_UNREAL = True
except ImportError:
    unreal = None
    IN_UNREAL = False


ARTNET_PORT = 6454
SACN_PORT = 5568
ARTNET_HEADER = b"Art-Net\x00"
ARTNET_OP_DMX = 0x5000
SACN_ROOT_VECTOR = 0x00000004
SACN_FRAME_VECTOR = 0x00000002
SACN_DMP_VECTOR = 0x02


def kelvin_to_rgb(kelvin: float) -> Tuple[float, float, float]:
    """Planckian locus approximation converting CCT Kelvin (1000K-40000K) to linear RGB (0.0-1.0)."""
    k = max(1000.0, min(40000.0, kelvin)) / 100.0
    
    if k <= 66.0:
        r = 255.0
        g = 99.4708025861 * math.log(max(1.0, k)) - 161.1195681661
        if k <= 19.0:
            b = 0.0
        else:
            b = 138.5177312231 * math.log(k - 10.0) - 305.0447927307
    else:
        r = 329.698727446 * math.pow(k - 60.0, -0.1332047592)
        g = 288.1221695283 * math.pow(k - 60.0, -0.0755148492)
        b = 255.0

    return (
        max(0.0, min(1.0, r / 255.0)),
        max(0.0, min(1.0, g / 255.0)),
        max(0.0, min(1.0, b / 255.0)),
    )


class ArtNetCodec:
    """Decoder for Art-Net 4 OpDmx packets."""

    @staticmethod
    def decode(packet: bytes) -> Optional[Dict[str, Any]]:
        if len(packet) < 18:
            return None
        if not packet.startswith(ARTNET_HEADER):
            return None

        opcode = struct.unpack("<H", packet[8:10])[0]
        if opcode != ARTNET_OP_DMX:
            return None

        prot_ver = struct.unpack(">H", packet[10:12])[0]
        sequence = packet[12]
        physical = packet[13]
        sub_uni = packet[14]
        net = packet[15] & 0x7F
        length = struct.unpack(">H", packet[16:18])[0]
        if length > 512 or len(packet) < 18 + length:
            return None

        # 15-bit Port-Address = Net (7) | SubNet (4) | Universe (4). The old
        # decode dropped the SubNet nibble, so subnet 1 universe 0 landed on
        # the buffer of subnet 0 universe 0.
        return {
            "protocol": "artnet",
            "version": prot_ver,
            "sequence": sequence,
            "physical": physical,
            "net": net,
            "subnet": (sub_uni >> 4) & 0x0F,
            "universe": sub_uni & 0x0F,
            "portAddress": (net << 8) | sub_uni,
            "channels": packet[18:18 + length],
        }


class SacnCodec:
    """Encoder and decoder for ANSI E1.31 sACN packets."""

    @staticmethod
    def decode(packet: bytes) -> Optional[Dict[str, Any]]:
        if len(packet) < 126:
            return None

        preamble_size = struct.unpack(">H", packet[0:2])[0]
        if preamble_size != 0x0010:
            return None

        acn_pid = packet[4:16]
        if acn_pid != b"ASC-E1.17\x00\x00\x00":
            return None

        root_vector = struct.unpack(">I", packet[18:22])[0]
        if root_vector != SACN_ROOT_VECTOR:
            return None

        frame_vector = struct.unpack(">I", packet[40:44])[0]
        if frame_vector != SACN_FRAME_VECTOR:
            return None

        source_name = packet[44:108].decode("utf-8", errors="ignore").rstrip("\x00")
        priority = packet[108]
        sequence = packet[111]
        universe = struct.unpack(">H", packet[113:115])[0]

        dmp_vector = packet[117]
        if dmp_vector != SACN_DMP_VECTOR:
            return None

        prop_count = struct.unpack(">H", packet[123:125])[0]
        start_code = packet[125]
        if start_code != 0x00:
            return None

        slot_count = prop_count - 1
        if slot_count < 0 or slot_count > 512 or len(packet) < 126 + slot_count:
            return None

        return {
            "protocol": "sacn",
            "sourceName": source_name,
            "priority": priority,
            "sequence": sequence,
            # The universe number on the wire (1-63999), not a 0-based index.
            "universe": universe,
            "channels": packet[126:126 + slot_count],
        }


# --- Fixture profiles (copy of src/dmxEngine.ts DMX_FIXTURE_PROFILES) --------
# (channelOffset, parameter, bitDepth, minValue, maxValue) per mapping.

FIXTURE_PROFILES: Dict[str, Dict[str, Any]] = {
    "arri-skypanel-s60c-m6": {"totalChannels": 8, "mappings": [
        (0, "dimmer", 8, 0, 255), (1, "cct", 8, 2800, 10000), (2, "tint", 8, -100, 100),
        (3, "red", 8, 0, 255), (4, "green", 8, 0, 255), (5, "blue", 8, 0, 255),
        (6, "white", 8, 0, 255), (7, "strobe", 8, 0, 255)]},
    "arri-skypanel-s60c-m1": {"totalChannels": 6, "mappings": [
        (0, "dimmer", 16, 0, 65535), (2, "cct", 16, 2800, 10000), (4, "tint", 8, -100, 100),
        (5, "strobe", 8, 0, 255)]},
    "astera-titan-m4": {"totalChannels": 5, "mappings": [
        (0, "dimmer", 8, 0, 255), (1, "red", 8, 0, 255), (2, "green", 8, 0, 255),
        (3, "blue", 8, 0, 255), (4, "white", 8, 0, 255)]},
    "astera-titan-m2": {"totalChannels": 3, "mappings": [
        (0, "dimmer", 8, 0, 255), (1, "cct", 8, 1750, 20000), (2, "tint", 8, -100, 100)]},
    "aputure-600d-16bit": {"totalChannels": 5, "mappings": [
        (0, "dimmer", 16, 0, 65535), (2, "cct", 16, 2700, 6500), (4, "strobe", 8, 0, 255)]},
    "litepanels-gemini-2x1": {"totalChannels": 8, "mappings": [
        (0, "dimmer", 8, 0, 255), (1, "cct", 8, 2700, 10000), (2, "tint", 8, -100, 100),
        (3, "red", 8, 0, 255), (4, "green", 8, 0, 255), (5, "blue", 8, 0, 255),
        (6, "white", 8, 0, 255), (7, "strobe", 8, 0, 255)]},
    "generic-dimmer": {"totalChannels": 1, "mappings": [(0, "dimmer", 8, 0, 255)]},
    "generic-rgb": {"totalChannels": 3, "mappings": [
        (0, "red", 8, 0, 255), (1, "green", 8, 0, 255), (2, "blue", 8, 0, 255)]},
    "generic-rgbw": {"totalChannels": 5, "mappings": [
        (0, "dimmer", 8, 0, 255), (1, "red", 8, 0, 255), (2, "green", 8, 0, 255),
        (3, "blue", 8, 0, 255), (4, "white", 8, 0, 255)]},
    "generic-rgbaw": {"totalChannels": 6, "mappings": [
        (0, "dimmer", 8, 0, 255), (1, "red", 8, 0, 255), (2, "green", 8, 0, 255),
        (3, "blue", 8, 0, 255), (4, "amber", 8, 0, 255), (5, "white", 8, 0, 255)]},
    "generic-cct": {"totalChannels": 3, "mappings": [
        (0, "dimmer", 8, 0, 255), (1, "cct", 8, 2700, 6500), (2, "tint", 8, -100, 100)]},
    "generic-moving-spot": {"totalChannels": 8, "mappings": [
        (0, "pan", 16, 0, 65535), (2, "tilt", 16, 0, 65535), (4, "dimmer", 8, 0, 255),
        (5, "strobe", 8, 0, 255), (6, "zoom", 8, 0, 255), (7, "focus", 8, 0, 255)]},
}
DEFAULT_PROFILE_ID = "arri-skypanel-s60c-m6"  # findFixtureProfile's fallback


def decode_fixture(buf: Any, profile_id: str, start_address: int) -> Dict[str, Any]:
    """
    Intensity (0-1), Kelvin and RGB (0-1) of one patched fixture from a
    512-slot universe, the way src/dmxEngine.ts mapDmxChannelsToLight reads
    it: CCT only -> colour from Kelvin; RGB only -> colour as sent; both ->
    both kept; neither read (say every colour channel sits past slot 512) ->
    white. Channels past slot 512 are never read.
    """
    profile = FIXTURE_PROFILES.get(profile_id, FIXTURE_PROFILES[DEFAULT_PROFILE_ID])
    base = max(0, int(start_address) - 1)
    intensity, kelvin = 1.0, 5600.0
    rgb = [255, 255, 255]
    has_rgb = has_cct = False
    for offset, param, bits, lo, hi in profile["mappings"]:
        ch = base + offset
        if ch < 0 or ch >= 512:
            continue
        wide = bits == 16 and ch + 1 < 512
        raw = ((buf[ch] << 8) | buf[ch + 1]) / 65535.0 if wide else buf[ch] / 255.0
        if param == "dimmer":
            intensity = raw
        elif param == "cct":
            kelvin = float(round(lo + raw * (hi - lo)))
            has_cct = True
        elif param in ("red", "green", "blue"):
            rgb["rgb".index(param[0])] = buf[ch]
            has_rgb = True
    color = kelvin_to_rgb(kelvin) if has_cct and not has_rgb else tuple(c / 255.0 for c in rgb)
    return {"intensity": intensity, "kelvin": kelvin, "color": color, "hasRgb": has_rgb, "hasCct": has_cct}


def read_patch_csv(text: str) -> List[Dict[str, Any]]:
    """
    Patches from src/dmxEngine.ts exportDmxPatchListCsv (RFC 4180: every text
    field quoted, CRLF rows). The old reader split lines on commas, so a light
    named "Key, warm" shifted every column after it.
    """
    out: List[Dict[str, Any]] = []
    for row in csv.DictReader(io.StringIO(text)):
        try:
            out.append({
                "patchId": (row.get("Patch ID") or f"patch_{len(out)}").strip(),
                "lightId": (row.get("Light ID") or "").strip(),
                "lightName": (row.get("Light Name") or "Light").strip(),
                "universe": int(row.get("Universe") or 0),
                "startAddress": int(row.get("Start Address") or 1),
                "fixtureProfileId": (row.get("Profile ID") or DEFAULT_PROFILE_ID).strip(),
                "enabled": (row.get("Status") or "ENABLED").strip().upper() == "ENABLED",
            })
        except ValueError:
            continue
    return out


class SetViewDmxBridgeServer:
    """
    UDP DMX receiver: a network thread fills the universe buffers (under a
    lock), and Unreal's Slate post-tick reads them on the game thread.
    """

    def __init__(
        self,
        protocol: str = "artnet",
        port: Optional[int] = None,
        bind_ip: str = "127.0.0.1",
        patch_file: Optional[str] = None,
        net: int = 0,
        subnet: int = 0,
        universe_offset: int = 0,
    ):
        self.protocol = protocol.lower()
        self.port = port if port is not None else (SACN_PORT if self.protocol == "sacn" else ARTNET_PORT)
        self.bind_ip = bind_ip
        self.patch_file = patch_file
        # SetView's bridge config: Art-Net SubNet / Net and the universe offset
        # its streamer adds, so a patch's universe (0-15) finds its packets.
        self.net = max(0, min(127, int(net)))
        self.subnet = max(0, min(15, int(subnet)))
        self.universe_offset = max(0, int(universe_offset))

        self.running = False
        self.sock: Optional[socket.socket] = None
        self.thread: Optional[threading.Thread] = None
        self.tick_handle = None

        # Universe buffers keyed by the wire universe (Art-Net Port-Address or
        # sACN universe number), shared with the network thread under the lock.
        self._lock = threading.Lock()
        self._buffers: Dict[int, bytearray] = {}
        self._dirty = False
        self.max_universes = 64

        self.patches: List[Dict[str, Any]] = []
        self.light_actors: Dict[str, Any] = {}

        # Diagnostics (written by the network thread, read anywhere)
        self.total_packets = 0
        self.total_bytes = 0
        self.dropped_packets = 0
        self.fps = 0.0
        self.last_stat_time = time.time()
        self.stat_frames = 0

        if self.patch_file and os.path.isfile(self.patch_file):
            self.load_patches_from_file(self.patch_file)

    @property
    def universes(self) -> Dict[int, bytes]:
        """A snapshot of every buffer seen so far, by wire universe."""
        with self._lock:
            return {k: bytes(v) for k, v in self._buffers.items()}

    def wire_universe(self, patch_universe: int) -> int:
        """Where the packets for a patch's universe arrive (mirrors src/dmxStreamer.ts)."""
        u = int(patch_universe) + self.universe_offset
        if self.protocol == "sacn":
            return u + 1
        return (self.net << 8) | (self.subnet << 4) | (u & 0x0F)

    def ingest(self, parsed: Dict[str, Any]) -> bool:
        """Stores one decoded packet's slots. Thread-safe; False when refused."""
        key = parsed["portAddress"] if parsed.get("protocol") == "artnet" else parsed.get("universe", 0)
        chans = parsed.get("channels", b"")
        with self._lock:
            buf = self._buffers.get(key)
            if buf is None:
                if len(self._buffers) >= self.max_universes:
                    return False
                buf = self._buffers[key] = bytearray(512)
            n = min(512, len(chans))
            buf[:n] = bytes(chans[:n])
            self._dirty = True
        return True

    def read_fixture(self, patch: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """The decoded state of one patch, or None when nothing arrived for it."""
        start = int(patch.get("startAddress", 1) or 1)
        if not 1 <= start <= 512:
            return None
        with self._lock:
            buf = self._buffers.get(self.wire_universe(int(patch.get("universe", 0) or 0)))
            snapshot = bytes(buf) if buf is not None else None
        if snapshot is None:
            return None
        return decode_fixture(snapshot, str(patch.get("fixtureProfileId", DEFAULT_PROFILE_ID)), start)

    def load_patches_from_file(self, file_path: str) -> None:
        """Loads DMX patches from a SetView scene JSON or the patch-list CSV."""
        try:
            with open(file_path, "r", encoding="utf-8-sig", newline="") as f:
                content = f.read()
            if file_path.lower().endswith(".json"):
                data = json.loads(content)
                if isinstance(data.get("dmxPatches"), list):
                    self.patches = [p for p in data["dmxPatches"] if isinstance(p, dict)]
                    bridge = data.get("dmxBridge") or {}
                    if isinstance(bridge, dict):
                        self.subnet = max(0, min(15, int(bridge.get("subnet", self.subnet) or 0)))
                        self.universe_offset = max(0, int(bridge.get("universeOffset", self.universe_offset) or 0))
                    print(f"[SetView DMX] Loaded {len(self.patches)} patches from scene JSON: {file_path}")
            elif file_path.lower().endswith(".csv"):
                self.patches = read_patch_csv(content)
                print(f"[SetView DMX] Loaded {len(self.patches)} patches from CSV: {file_path}")
        except Exception as e:
            print(f"[SetView DMX] Error loading patch file: {e}")

    def start(self) -> None:
        """Starts the UDP receiver and, in Unreal, the game-thread tick."""
        if self.running:
            return

        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            self.sock.bind((self.bind_ip, self.port))
        except Exception as e:
            print(f"[SetView DMX] Failed to bind UDP socket on {self.bind_ip}:{self.port}: {e}")
            self.sock.close()
            self.sock = None
            return
        print(f"[SetView DMX] Listening for {self.protocol.upper()} on {self.bind_ip}:{self.port}")
        self.running = True

        self.thread = threading.Thread(target=self._network_worker, name="SetViewDmxReceiver", daemon=True)
        self.thread.start()

        if IN_UNREAL:
            self._register_ue5_tick()
            self._initialize_ue5_fixtures()
            print("[SetView DMX] Unreal Engine 5 integration initialized")

    def stop(self) -> None:
        """Stops the receiver and the tick; safe to call twice."""
        self.running = False
        sock, self.sock = self.sock, None
        if sock:
            try:
                sock.close()
            except Exception:
                pass

        if self.thread and self.thread.is_alive() and self.thread is not threading.current_thread():
            self.thread.join(timeout=1.0)
        self.thread = None

        if IN_UNREAL and self.tick_handle:
            try:
                unreal.unregister_slate_post_tick_callback(self.tick_handle)
            except Exception:
                pass
            self.tick_handle = None

        print("[SetView DMX] DMX Bridge server stopped")

    def _network_worker(self) -> None:
        """Network thread: receive, decode, store. Never touches Unreal."""
        decode = SacnCodec.decode if self.protocol == "sacn" else ArtNetCodec.decode
        while self.running:
            sock = self.sock
            if sock is None:
                break
            try:
                rlist, _, _ = select.select([sock], [], [], 0.1)
                if not rlist:
                    continue
                data, _addr = sock.recvfrom(2048)
            except (OSError, ValueError):
                break  # closed by stop()
            if not data:
                continue

            self.total_packets += 1
            self.total_bytes += len(data)
            self.stat_frames += 1
            now = time.time()
            if now - self.last_stat_time >= 1.0:
                self.fps = self.stat_frames / (now - self.last_stat_time)
                self.stat_frames = 0
                self.last_stat_time = now

            parsed = decode(data)
            if parsed is None or not self.ingest(parsed):
                self.dropped_packets += 1

    def _register_ue5_tick(self) -> None:
        """Registers a Slate post-tick callback to update lights on the game thread."""
        def tick_callback(delta_time: float) -> None:
            self._process_packets_ue5()

        self.tick_handle = unreal.register_slate_post_tick_callback(tick_callback)

    def _initialize_ue5_fixtures(self) -> None:
        """Binds each patch to the level light labelled with its light name (or id)."""
        if not IN_UNREAL:
            return
        actor_subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
        for actor in actor_subsystem.get_all_level_actors():
            name = actor.get_actor_label()
            for patch in self.patches:
                if patch.get("lightName") == name or patch.get("lightId") == name:
                    self.light_actors[patch.get("patchId", name)] = actor

    def _process_packets_ue5(self) -> None:
        """Game thread: applies the latest universe state to patched lights."""
        if not IN_UNREAL:
            return
        with self._lock:
            if not self._dirty:
                return
            self._dirty = False

        for patch in self.patches:
            if not patch.get("enabled", True):
                continue
            actor = self.light_actors.get(patch.get("patchId", ""))
            if not actor:
                continue
            state = self.read_fixture(patch)
            if state is None:
                continue
            light_comp = actor.get_component_by_class(unreal.LightComponent)
            if not light_comp:
                continue
            # Previz scale: full dimmer = 50,000 in the light's own units.
            light_comp.set_intensity(state["intensity"] * 50000.0)
            r, g, b = state["color"]
            light_comp.set_light_color(unreal.LinearColor(r, g, b, 1.0))


_active_bridge: Optional[SetViewDmxBridgeServer] = None


def start_dmx_bridge(
    protocol: str = "artnet",
    port: Optional[int] = None,
    bind_ip: str = "127.0.0.1",
    patch_file: Optional[str] = None,
    net: int = 0,
    subnet: int = 0,
    universe_offset: int = 0,
) -> SetViewDmxBridgeServer:
    """Starts the global SetView DMX bridge server instance."""
    global _active_bridge
    if _active_bridge and _active_bridge.running:
        _active_bridge.stop()

    _active_bridge = SetViewDmxBridgeServer(
        protocol=protocol,
        port=port,
        bind_ip=bind_ip,
        patch_file=patch_file,
        net=net,
        subnet=subnet,
        universe_offset=universe_offset,
    )
    _active_bridge.start()
    return _active_bridge


def stop_dmx_bridge() -> None:
    """Stops the global SetView DMX bridge server."""
    global _active_bridge
    if _active_bridge:
        _active_bridge.stop()
        _active_bridge = None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="SetView Soundstage DMX512 & Art-Net / sACN Bridge")
    parser.add_argument("--protocol", choices=["artnet", "sacn"], default="artnet", help="Protocol (artnet or sacn)")
    parser.add_argument("--port", type=int, default=None, help="UDP listening port (default 6454 for Art-Net, 5568 for sACN)")
    parser.add_argument("--bind", default="127.0.0.1", help="Bind IP address (default loopback; 0.0.0.0 for a LAN console)")
    parser.add_argument("--net", type=int, default=0, help="Art-Net Net of SetView's output (default 0)")
    parser.add_argument("--subnet", type=int, default=0, help="Art-Net SubNet of SetView's output (default 0)")
    parser.add_argument("--universe-offset", type=int, default=0, help="Universe offset of SetView's output (default 0)")
    parser.add_argument("--patch", default=None, help="Path to SetView scene JSON or CSV patch manifest")
    args = parser.parse_args()

    print("==================================================================")
    print("SetView DMX512 & Art-Net / sACN Lighting Bridge for Unreal Engine")
    print(f"Protocol: {args.protocol.upper()} | Port: {args.port or (5568 if args.protocol == 'sacn' else 6454)} | Bind: {args.bind}")
    print("==================================================================")

    server = start_dmx_bridge(
        protocol=args.protocol,
        port=args.port,
        bind_ip=args.bind,
        patch_file=args.patch,
        net=args.net,
        subnet=args.subnet,
        universe_offset=args.universe_offset,
    )
    if not server.running:
        sys.exit(1)

    try:
        while True:
            time.sleep(1.0)
            print(
                f"[SetView DMX] Receiving: {server.fps:.1f} FPS | "
                f"Total Packets: {server.total_packets} | Total Bytes: {server.total_bytes}"
            )
    except KeyboardInterrupt:
        print("\nStopping DMX Bridge...")
        stop_dmx_bridge()
        print("Done.")
