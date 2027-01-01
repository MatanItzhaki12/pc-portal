#!/usr/bin/env python3
"""Add or remove Tailscale as an extension of PC Portal: tailscale_setup.py install | remove

PC Portal does not ship Tailscale. `install` takes the newest build from Tailscale's own server, checks its SHA-256 and
puts it in /opt/pc-portal-tailscale with a systemd service; SteamOS keeps both through its updates. It needs root, so
the user's password comes in on stdin, goes to sudo and is stored nowhere. An existing Tailscale is never touched.
Prints one JSON line per step; the last one is {"ok": true} or {"error": ...}.
"""
import getpass
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

from updater import Rejected, download

SERVER = os.environ.get("PCP_TAILSCALE_SERVER", "https://pkgs.tailscale.com/stable/")
ROOT = os.environ.get("PCP_ROOT", "")  # only the tests set these two
NAME = re.compile(r"tailscale_\d{1,3}\.\d{1,3}\.\d{1,3}_amd64\.tgz")

INSTALL = r"""
set -eu
src="$1" user="$2" d="$3/opt/pc-portal-tailscale" unit="$3/etc/systemd/system/pc-portal-tailscale.service"
mkdir -p "$d/state" "$(dirname "$unit")"
chmod 755 "$d"; chmod 700 "$d/state"
for f in tailscale tailscaled; do install -m 755 "$src/$f" "$d/$f.new"; mv -f "$d/$f.new" "$d/$f"; done
cat >"$unit" <<EOF
[Unit]
Description=Tailscale, added by PC Portal
Wants=network-pre.target
After=network-pre.target NetworkManager.service systemd-resolved.service

[Service]
ExecStart=/opt/pc-portal-tailscale/tailscaled --statedir=/opt/pc-portal-tailscale/state --socket=/run/tailscale/tailscaled.sock
ExecStopPost=/opt/pc-portal-tailscale/tailscaled --cleanup
Restart=on-failure
RuntimeDirectory=tailscale
Type=notify

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable pc-portal-tailscale.service
systemctl restart pc-portal-tailscale.service
"$d/tailscale" set --operator="$user"
"""
REMOVE = r"""
set -u
d="$3/opt/pc-portal-tailscale" unit="$3/etc/systemd/system/pc-portal-tailscale.service"
timeout 15 "$d/tailscale" logout
systemctl disable --now pc-portal-tailscale.service
rm -f "$unit"
rm -rf "$d"
systemctl daemon-reload
[ ! -e "$d" ]
"""


class Failed(Exception):
    pass


def say(**line):
    print(json.dumps(line), flush=True)


def sudo(password, *command):
    # -k: always ask, so a password is never left unread; one line of input means one try.
    return subprocess.run(["sudo", "-S", "-k", "-p", "", *command], input=password + "\n", capture_output=True, text=True, timeout=180, check=False)


def as_root(password, script, *args):
    r = sudo(password, "/bin/bash", "-c", script, "pc-portal", *args)
    if r.returncode:
        raise Failed("It did not work: " + (r.stderr.strip().splitlines() or ["no reason given"])[-1][:200])


def fetch(folder):
    """Download, check and unpack the two programs."""
    with urllib.request.urlopen(SERVER + "?mode=json", timeout=30) as f:
        name = str(json.load(f)["Tarballs"]["amd64"])
    if not NAME.fullmatch(name):
        raise Rejected("unexpected file name")
    with urllib.request.urlopen(SERVER + name + ".sha256", timeout=30) as f:
        digest = f.read(200).decode().split()[0]
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise Rejected("no checksum")
    download(SERVER + name, folder / "tailscale.tgz", digest)
    with tarfile.open(folder / "tailscale.tgz", "r:gz") as tar:
        for program in ("tailscale", "tailscaled"):
            member = tar.getmember(f"{name.removesuffix('.tgz')}/{program}")
            if not member.isfile():
                raise Rejected("not a program")
            (folder / program).write_bytes(tar.extractfile(member).read())
            (folder / program).chmod(0o755)


def main():
    what = sys.argv[1]
    password = sys.stdin.readline().rstrip("\n")
    say(step="Checking your password")
    if sudo(password, "true").returncode:
        raise Failed("password")
    if what == "remove":
        say(step="Removing Tailscale")
        return as_root(password, REMOVE, "", "", ROOT)
    with tempfile.TemporaryDirectory(dir=Path.home()) as tmp:  # /tmp is memory on the Deck
        say(step="Downloading Tailscale")
        fetch(Path(tmp))
        say(step="Installing it")
        as_root(password, INSTALL, tmp, getpass.getuser(), ROOT)


if __name__ == "__main__":
    try:
        main()
        say(ok=True)
    except Failed as e:
        say(error=str(e))
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        say(error="Tailscale's server did not answer. Check your connection.")
    except Exception as e:  # the app must always get an answer
        say(error=f"It did not work: {e}")
