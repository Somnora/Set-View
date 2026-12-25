// ---------------------------------------------------------------------------
// LiveLink studio helpers: protocol labels, VCam smoothing presets and the
// Unreal LiveLink receiver Python script the LiveLink modal downloads. PURE
// DOMAIN MODULE - ZERO Three.js or DOM imports. Split from livelink.ts, which
// keeps the packet codec and config the streamer uses, so only the LiveLink
// modal (loaded on demand) pulls this in.
// ---------------------------------------------------------------------------

import { escapePyString } from './escape.ts';
import { isLoopbackHost } from './bridgeUrl.ts';
import { liveLinkConfiguredHost } from './livelink.ts';
import { createLiveLinkConfig, normalizeLiveLinkConfig } from './livelinkConfig.ts';
import type { LiveLinkConfig, LiveLinkProtocolMode } from './livelinkConfig.ts';

export const LIVELINK_PROTOCOL_LABELS: Record<LiveLinkProtocolMode, string> = {
  tcp_relay: 'Bridge to TCP: setview_livelink_server.py (default port 8088)',
  udp_relay: 'Bridge to UDP: ASetViewLiveLinkReceiver C++ actor (default port 8000)',
  websocket: 'Direct WebSocket to your own server (the bundled receivers are not WebSocket servers)',
  osc: 'OSC (not implemented)',
};

/**
 * The UE5 receiver for SetView's LiveLink stream: Content/Python/setview_livelink_server.py,
 * byte for byte, with the port, subject and bind address from this config (a test
 * keeps the two identical). It LISTENS for the bridge's TCP relay; the old generated
 * script dialled out to serverUrl as a client, which nothing in SetView answers.
 */
export function generateUe5LiveLinkReceiverPythonScript(config?: LiveLinkConfig): string {
  const cfg = config ? normalizeLiveLinkConfig(config) : createLiveLinkConfig();
  const port = Number.isFinite(cfg.port) && cfg.port >= 1 && cfg.port <= 65535 ? Math.round(cfg.port) : 8088;
  // User-typed, and it lands inside a Python string literal: a `"` used to
  // close the literal and run the rest as code in the editor.
  const subjectName = escapePyString(cfg.subjectName);
  // Loopback unless the configured Unreal host is another machine, which the
  // bridge can only reach when the receiver listens on the LAN.
  const ueHost = liveLinkConfiguredHost(cfg.serverUrl);
  const bindIp = !ueHost || isLoopbackHost(ueHost) ? '127.0.0.1' : '0.0.0.0';

  return `# -*- coding: utf-8 -*-
"""
SetView LiveLink VCam Receiver for Unreal Engine 5
--------------------------------------------------
Drives a CineCameraActor from the camera SetView streams: position,
rotation, focal length, T-stop, focus distance and the record tally.

Wire format: newline-delimited JSON over TCP, one SetView LiveLink packet
(src/livelink.ts encodeLiveLinkCameraPacket) per line. A browser cannot open
a TCP socket, so SetView reaches this server through its local bridge:
run \`npm run bridge\` next to the dev server and pick "TCP relay" in the
LiveLink panel, with this machine's address and the port below. The bridge
relays TCP only to port 8088 and only lines that are one JSON object; for
another port, start it with \`--allow-port <port>\`.

Threads: network threads only read sockets and queue packets and log lines.
Everything that touches Unreal runs on the game thread, in a Slate
post-tick callback.

Usage in Unreal Engine 5 (Output Log -> Python console):
    import setview_livelink_server as livelink
    server = livelink.start_server(port=8088)
    livelink.stop_server()

Standalone (no Unreal; prints what arrives):
    python3 setview_livelink_server.py [--port 8088] [--subject SetView_VCam] [--bind 127.0.0.1]

Binds 127.0.0.1 by default: the bridge runs on this computer. When the bridge
runs on another machine, bind 0.0.0.0 (or this machine's LAN address) and
allow the port through the firewall; anyone who can reach it can move the camera.
"""

import json
import math
import queue
import socket
import sys
import threading
import time
import argparse
from typing import Any, Dict, Optional, Tuple

try:
    import unreal  # type: ignore
    IN_UNREAL = True
except ImportError:
    unreal = None
    IN_UNREAL = False


# --- Settings (SetView's LiveLink panel export fills these three in) ---------
DEFAULT_PORT = ${port}
DEFAULT_SUBJECT = "${subjectName}"
DEFAULT_BIND = "${bindIp}"

MAX_LINE_BYTES = 64 * 1024   # a packet is ~1 KB; a longer line is not SetView
MAX_CLIENTS = 4
PACKET_QUEUE_SIZE = 240      # ~3 s at 72 fps; the oldest is dropped when full
LOG_QUEUE_SIZE = 200


def _finite(value: Any) -> Optional[float]:
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def camera_pose_from_packet(packet: Dict[str, Any]) -> Optional[Tuple[Tuple[float, float, float], Dict[str, float]]]:
    """
    ((x, y, z) cm, {roll, pitch, yaw} deg) from a packet's transform.unreal,
    or None when any value is missing or not finite (a NaN would wreck the actor).
    """
    transform = packet.get("transform")
    ue = transform.get("unreal") if isinstance(transform, dict) else None
    if not isinstance(ue, dict):
        return None
    loc, rot = ue.get("location"), ue.get("rotation")
    if not isinstance(loc, dict) or not isinstance(rot, dict):
        return None
    xyz = tuple(_finite(loc.get(k)) for k in ("x", "y", "z"))
    angles = {k: _finite(rot.get(k, 0.0)) for k in ("roll", "pitch", "yaw")}
    if any(v is None for v in xyz) or any(v is None for v in angles.values()):
        return None
    return (xyz[0], xyz[1], xyz[2]), angles  # type: ignore[return-value]


class SetViewLiveLinkServer:
    """TCP JSON-lines receiver for SetView camera packets."""

    def __init__(self, port: int = DEFAULT_PORT, subject_name: str = DEFAULT_SUBJECT,
                 bind_ip: str = DEFAULT_BIND, auto_spawn_camera: bool = True):
        self.port = int(port)
        self.subject_name = subject_name
        self.bind_ip = bind_ip
        self.auto_spawn_camera = auto_spawn_camera

        self.running = False
        self.server_socket: Optional[socket.socket] = None
        self.listener_thread: Optional[threading.Thread] = None
        self._clients_lock = threading.Lock()
        self._clients: Dict[socket.socket, threading.Thread] = {}
        self.message_queue: "queue.Queue[Dict[str, Any]]" = queue.Queue(maxsize=PACKET_QUEUE_SIZE)
        self._log_queue: "queue.Queue[Tuple[str, bool]]" = queue.Queue(maxsize=LOG_QUEUE_SIZE)

        self.cine_camera_actor = None
        self.cine_camera_component = None
        self.tick_handle = None

        self.is_recording = False
        self.current_take = 1
        self.total_frames_received = 0
        self.last_packet: Optional[Dict[str, Any]] = None

    # --- lifecycle (game thread) ---------------------------------------------

    def start(self) -> bool:
        """Opens the listening socket and, in Unreal, binds the camera and the tick."""
        if self.running:
            self._log("Server is already running.")
            return True

        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((self.bind_ip, self.port))
            sock.listen(MAX_CLIENTS)
            sock.settimeout(0.5)
        except OSError as e:
            self._log(f"Failed to listen on {self.bind_ip}:{self.port}: {e}", is_error=True)
            return False

        self.server_socket = sock
        self.running = True
        self.listener_thread = threading.Thread(target=self._accept_loop, name="SetViewLiveLinkListener", daemon=True)
        self.listener_thread.start()

        if IN_UNREAL:
            self._bind_or_spawn_cine_camera()
            self.tick_handle = unreal.register_slate_post_tick_callback(self._on_unreal_tick)
        self._log(f"Listening on {self.bind_ip}:{self.port} for subject '{self.subject_name}'.")
        return True

    def stop(self) -> None:
        """Stops listening, closes every client socket and removes the tick. Safe to call twice."""
        self.running = False

        if IN_UNREAL and self.tick_handle is not None:
            try:
                unreal.unregister_slate_post_tick_callback(self.tick_handle)
            except Exception as e:
                self._log(f"Error removing the tick callback: {e}", is_error=True)
            self.tick_handle = None

        server, self.server_socket = self.server_socket, None
        if server:
            try:
                server.close()
            except OSError:
                pass

        with self._clients_lock:
            clients = list(self._clients.items())
            self._clients.clear()
        for client_sock, _thread in clients:
            try:
                client_sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                client_sock.close()
            except OSError:
                pass

        current = threading.current_thread()
        if self.listener_thread and self.listener_thread.is_alive() and self.listener_thread is not current:
            self.listener_thread.join(timeout=1.5)
        self.listener_thread = None
        for _sock, thread in clients:
            if thread.is_alive() and thread is not current:
                thread.join(timeout=1.0)

        self._drain_logs()
        self._log("Stopped.")

    @property
    def client_count(self) -> int:
        with self._clients_lock:
            return len(self._clients)

    # --- logging ---------------------------------------------------------------

    def _log(self, message: str, is_error: bool = False) -> None:
        """Game thread (or standalone) only: unreal.log is not safe from other threads."""
        text = f"[SetView LiveLink] {message}"
        if IN_UNREAL:
            (unreal.log_error if is_error else unreal.log)(text)
        else:
            print(text, flush=True)

    def _thread_log(self, message: str, is_error: bool = False) -> None:
        """From network threads: queued for the game thread in Unreal, printed standalone."""
        if not IN_UNREAL:
            self._log(message, is_error)
            return
        try:
            self._log_queue.put_nowait((message, is_error))
        except queue.Full:
            pass

    def _drain_logs(self) -> None:
        while True:
            try:
                message, is_error = self._log_queue.get_nowait()
            except queue.Empty:
                return
            self._log(message, is_error)

    # --- network threads -------------------------------------------------------

    def _accept_loop(self) -> None:
        while self.running:
            server = self.server_socket
            if server is None:
                break
            try:
                client_sock, client_addr = server.accept()
            except socket.timeout:
                continue
            except OSError:
                break  # closed by stop()

            with self._clients_lock:
                full = len(self._clients) >= MAX_CLIENTS or not self.running
                if not full:
                    thread = threading.Thread(target=self._client_handler, args=(client_sock, client_addr),
                                              name="SetViewLiveLinkClient", daemon=True)
                    self._clients[client_sock] = thread
            if full:
                self._thread_log(f"Refused {client_addr[0]}:{client_addr[1]}: {MAX_CLIENTS} clients already connected.")
                try:
                    client_sock.close()
                except OSError:
                    pass
                continue
            self._thread_log(f"Client connected from {client_addr[0]}:{client_addr[1]}")
            thread.start()

    def _client_handler(self, client_sock: socket.socket, client_addr: Tuple[Any, ...]) -> None:
        client_sock.settimeout(1.0)
        pending = bytearray()
        reason = "closed"
        try:
            while self.running:
                try:
                    data = client_sock.recv(65536)
                except socket.timeout:
                    continue
                except OSError:
                    reason = "socket closed"
                    break
                if not data:
                    break
                pending += data
                while True:
                    nl = pending.find(b"\\n")
                    if nl < 0:
                        break
                    line = bytes(pending[:nl])
                    del pending[:nl + 1]
                    self._handle_line(client_sock, line)
                if len(pending) > MAX_LINE_BYTES:
                    reason = f"a line passed {MAX_LINE_BYTES} bytes without a newline"
                    break
        finally:
            with self._clients_lock:
                self._clients.pop(client_sock, None)
            try:
                client_sock.close()
            except OSError:
                pass
            self._thread_log(f"Client {client_addr[0]}:{client_addr[1]} disconnected ({reason}).")

    def _handle_line(self, client_sock: socket.socket, line: bytes) -> None:
        line = line.strip()
        if not line or len(line) > MAX_LINE_BYTES:
            return
        try:
            packet = json.loads(line.decode("utf-8", errors="replace"))
        except ValueError:
            return
        if not isinstance(packet, dict):
            return

        if packet.get("type") == "ping":
            pong = json.dumps({"type": "pong", "payload": packet.get("payload", {}),
                               "timestamp": int(time.time() * 1000)}) + "\\n"
            try:
                client_sock.sendall(pong.encode("utf-8"))
            except OSError:
                pass
            return

        self.total_frames_received += 1
        self.last_packet = packet
        while True:
            try:
                self.message_queue.put_nowait(packet)
                return
            except queue.Full:
                try:
                    self.message_queue.get_nowait()  # drop the oldest
                except queue.Empty:
                    pass

    # --- game thread -------------------------------------------------------------

    def _on_unreal_tick(self, delta_seconds: float) -> None:
        self._drain_logs()
        latest = None
        while True:
            try:
                latest = self.message_queue.get_nowait()
            except queue.Empty:
                break
        if latest is not None:
            self._apply_telemetry_to_cine_camera(latest)

    def _bind_or_spawn_cine_camera(self) -> None:
        editor_subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
        for actor in editor_subsystem.get_all_level_actors():
            if isinstance(actor, unreal.CineCameraActor) and actor.get_actor_label() == self.subject_name:
                self.cine_camera_actor = actor
                self.cine_camera_component = actor.get_cine_camera_component()
                self._log(f"Bound to the existing CineCameraActor '{self.subject_name}'.")
                return

        if self.auto_spawn_camera:
            # unreal.Rotator's positional order is (roll, pitch, yaw): always keywords.
            actor = editor_subsystem.spawn_actor_from_class(
                unreal.CineCameraActor, unreal.Vector(0.0, 0.0, 160.0),
                unreal.Rotator(roll=0.0, pitch=0.0, yaw=0.0))
            if actor:
                actor.set_actor_label(self.subject_name)
                self.cine_camera_actor = actor
                self.cine_camera_component = actor.get_cine_camera_component()
                self._log(f"Spawned CineCameraActor '{self.subject_name}' at the origin.")

    def _apply_telemetry_to_cine_camera(self, packet: Dict[str, Any]) -> None:
        if not IN_UNREAL or not self.cine_camera_actor or not self.cine_camera_component:
            return

        pose = camera_pose_from_packet(packet)
        if pose is not None:
            (x, y, z), rot = pose
            self.cine_camera_actor.set_actor_location_and_rotation(
                unreal.Vector(x, y, z),
                unreal.Rotator(roll=rot["roll"], pitch=rot["pitch"], yaw=rot["yaw"]),
                False, False)

        cam = packet.get("camera")
        if isinstance(cam, dict):
            focal = _finite(cam.get("focalLengthMm"))
            if focal is not None and focal > 0:
                self.cine_camera_component.set_editor_property("current_focal_length", focal)
            stop = _finite(cam.get("apertureTStop"))
            if stop is not None and stop > 0:
                self.cine_camera_component.set_editor_property("current_aperture", stop)
            focus = _finite(cam.get("focusDistanceCm"))
            if focus is not None and focus > 0:
                focus_settings = self.cine_camera_component.get_editor_property("focus_settings")
                focus_settings.set_editor_property("manual_focus_distance", focus)
                self.cine_camera_component.set_editor_property("focus_settings", focus_settings)

        status = packet.get("status")
        rec_state = bool(status.get("isRecording", False)) if isinstance(status, dict) else self.is_recording
        if rec_state != self.is_recording:
            self.is_recording = rec_state
            if rec_state:
                self._log(f"TALLY: take {self.current_take} recording")
            else:
                self._log(f"TALLY: take {self.current_take} stopped")
                self.current_take += 1


_active_server_instance: Optional[SetViewLiveLinkServer] = None


def start_server(port: int = DEFAULT_PORT, subject: str = DEFAULT_SUBJECT,
                 bind_ip: str = DEFAULT_BIND) -> Optional[SetViewLiveLinkServer]:
    """Starts the receiver, replacing one already running from this module."""
    global _active_server_instance
    if _active_server_instance:
        _active_server_instance.stop()
        _active_server_instance = None
    server = SetViewLiveLinkServer(port=port, subject_name=subject, bind_ip=bind_ip)
    if server.start():
        _active_server_instance = server
        return server
    return None


def stop_server() -> None:
    """Stops the receiver started by start_server()."""
    global _active_server_instance
    if _active_server_instance:
        _active_server_instance.stop()
        _active_server_instance = None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="SetView LiveLink VCam receiver (TCP, newline-delimited JSON)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"port to listen on (default {DEFAULT_PORT})")
    parser.add_argument("--subject", type=str, default=DEFAULT_SUBJECT, help=f"camera actor label (default {DEFAULT_SUBJECT})")
    parser.add_argument("--bind", type=str, default=DEFAULT_BIND, help=f"address to listen on (default {DEFAULT_BIND})")
    args = parser.parse_args()

    srv = start_server(port=args.port, subject=args.subject, bind_ip=args.bind)
    if not srv:
        sys.exit(1)
    if IN_UNREAL:
        # Run from the editor's command line: the Slate tick keeps it alive.
        pass
    else:
        print("Press Ctrl+C to stop.", flush=True)
        seen = 0
        try:
            while True:
                time.sleep(1.0)
                if srv.total_frames_received != seen:
                    seen = srv.total_frames_received
                    pose = camera_pose_from_packet(srv.last_packet or {})
                    where = f" camera at {pose[0]} rot {pose[1]}" if pose else ""
                    print(f"[SetView LiveLink] {seen} packets from {srv.client_count} client(s).{where}", flush=True)
        except KeyboardInterrupt:
            stop_server()
`;
}
