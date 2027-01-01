#!/usr/bin/env python3
"""PC Portal helper for the NAS. GET /ping, GET /speed?mb=N, GET /library/<file>, GET /info, POST /wake,
POST /rescan (remembers the time; GET /rescan tells it to whatever keeps the game list).

PC_PORTAL_BIND: comma separated addresses to listen on (LAN and Tailscale).
PC_PORTAL_PC_MAC: the PC to wake. PC_PORTAL_BROADCAST: the LAN's broadcast address.
"""
import ipaddress
import json
import os
import re
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

PORT = 47900
PACKET = b""  # set by configure()
BROADCASTS = [("255.255.255.255", 9)]
MAX_MB = 16
LIBRARY = os.environ.get("PC_PORTAL_LIBRARY", "/library")
LIBRARY_FILE = re.compile(r"/library/(library\.json|rescan\.json|[0-9a-f]{16}\.jpg|\d{1,10}\.png)")
CHUNK = 64 * 1024

speed_lock = threading.Lock()
wake_lock = threading.Lock()
last_wake = 0.0
asked = 0.0  # when a rescan of the games was asked for


def configure(env):
    global PACKET, BROADCASTS
    mac = env.get("PC_PORTAL_PC_MAC", "").strip()
    if not re.fullmatch(r"([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}", mac):
        sys.exit("Set PC_PORTAL_PC_MAC to the PC's MAC address.")
    broadcast = env.get("PC_PORTAL_BROADCAST", "").strip()
    try:
        ipaddress.IPv4Address(broadcast)
    except ValueError:
        sys.exit("Set PC_PORTAL_BROADCAST to the LAN's broadcast address.")
    PACKET = b"\xff" * 6 + bytes.fromhex(re.sub("[:-]", "", mac)) * 16
    BROADCASTS = [("255.255.255.255", 9), (broadcast, 9)]


def send_wake():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sent = 0
        for target in BROADCASTS:
            try:
                s.sendto(PACKET, target)
                sent += 1
            except OSError:
                pass
        if not sent:
            raise OSError("no broadcast could be sent")


def bound():
    return [a.strip() for a in os.environ.get("PC_PORTAL_BIND", "").split(",") if a.strip()]


class Handler(BaseHTTPRequestHandler):
    timeout = 15  # a stuck client must not hold the speed test

    def reply(self, code, body=b""):
        self.send_response(code)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/ping":
            return self.reply(200, b"pong")
        if url.path == "/info":  # the setup screen fills in both addresses with this
            return self.reply(200, json.dumps({"app": "pc-portal", "addresses": bound()}).encode())
        if url.path == "/rescan":
            return self.reply(200, str(asked).encode())
        wanted = LIBRARY_FILE.fullmatch(url.path)
        if wanted:
            try:
                with open(os.path.join(LIBRARY, wanted[1]), "rb") as f:
                    return self.reply(200, f.read())
            except OSError:
                return self.reply(404)
        if url.path != "/speed":
            return self.reply(404)
        try:
            mb = int(parse_qs(url.query).get("mb", ["4"])[0])
        except ValueError:
            return self.reply(400)
        if not 1 <= mb <= MAX_MB:
            return self.reply(400)
        if not speed_lock.acquire(blocking=False):
            return self.reply(429, b"busy")
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(mb << 20))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            block = os.urandom(CHUNK)
            deadline = time.monotonic() + 20
            for _ in range((mb << 20) // CHUNK):
                if time.monotonic() > deadline:
                    break
                self.wfile.write(block)
        except OSError:
            pass  # the app stops reading once it has measured enough
        finally:
            speed_lock.release()

    def do_POST(self):
        global last_wake, asked
        if self.path == "/rescan":
            if time.time() - asked > 10:
                asked = time.time()
            return self.reply(200, str(asked).encode())
        if self.path != "/wake":
            return self.reply(404)
        with wake_lock:
            if time.monotonic() - last_wake < 5 and last_wake:
                return self.reply(429, b"wait")
            last_wake = time.monotonic()
        try:
            send_wake()
        except OSError:
            return self.reply(500, b"failed")
        self.reply(200, b"sent")

    def log_message(self, fmt, *args):
        if self.command == "POST":
            print(f"{self.client_address[0]} {fmt % args}", flush=True)


class Server(ThreadingHTTPServer):
    daemon_threads = True


def serve(address, port=PORT, retry=10, ready=None):
    """Listen on one address, waiting for it to exist (Tailscale may come up late)."""
    while True:
        try:
            server = Server((address, port), Handler)
            break
        except OSError as error:
            print(f"cannot listen on {address}:{port} yet: {error}", flush=True)
            time.sleep(retry)
    print(f"listening on {address}:{port}", flush=True)
    if ready:
        ready(server)
    server.serve_forever()


def main():
    configure(os.environ)
    addresses = bound()
    if not addresses or any(a in ("0.0.0.0", "::") for a in addresses):
        sys.exit("Set PC_PORTAL_BIND to the LAN and Tailscale addresses (not 0.0.0.0).")
    threads = [threading.Thread(target=serve, args=(a,), daemon=True) for a in addresses]
    for t in threads:
        t.start()
    for t in threads:
        t.join()


if __name__ == "__main__":
    main()
