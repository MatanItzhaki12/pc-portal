#!/usr/bin/env python3
"""Fake tailscale and streaming engine, chosen by the file name they are linked as.
State lives in the directory named by FAKE_DIR."""
import json
import os
import sys
import time

d = os.environ["FAKE_DIR"]
name = os.path.basename(sys.argv[0])
args = sys.argv[1:]


def load():
    try:
        with open(os.path.join(d, "state.json")) as f:
            return json.load(f)
    except OSError:
        return {}


def save(**changes):
    s = load()
    s.update(changes)
    with open(os.path.join(d, "state.json.tmp"), "w") as f:
        json.dump(s, f)
    os.replace(os.path.join(d, "state.json.tmp"), os.path.join(d, "state.json"))


with open(os.path.join(d, "calls.log"), "a") as f:
    f.write(json.dumps([name, *args]) + "\n")
s = load()

if name == "tailscale":
    state = s.get("ts", "Stopped")
    if args[:1] == ["status"]:
        print(json.dumps({"BackendState": state, "AuthURL": ""}))
    elif args[:2] == ["debug", "prefs"]:
        print(json.dumps({"RouteAll": s.get("routes", False)}))
    elif args == ["ip", "-4"]:
        print("100.64.0.7")
    elif args == ["version"]:
        print("1.2.3\n  go")
    elif args == ["logout"]:
        save(ts="NeedsLogin")
    elif args[:1] == ["up"]:
        if state == "NeedsLogin":
            print("\nTo authenticate, visit:\n\n\thttps://login.tailscale.com/a/fake123\n", file=sys.stderr, flush=True)
            for y in range(20 if s.get("qr") else 0):
                print("████" + "".join("█▀▄ "[(x * 7 + y * 5 + x * y) % 4] for x in range(33)) + "████", file=sys.stderr)
            print("▀" * 41 if s.get("qr") else "", file=sys.stderr, flush=True)
            while load().get("ts") == "NeedsLogin":
                time.sleep(0.05)
        save(ts="Running")
    elif args == ["down"]:
        if s.get("downFails"):
            sys.exit(1)
        save(ts="Stopped")
    elif args[:1] == ["set"]:
        save(routes=args[1] == "--accept-routes=true")
    else:
        sys.exit(2)
    sys.exit(0)

# pc-portal-engine <action> ...
action = args[0]
say = lambda event, **more: print(json.dumps({"event": event, **more}), flush=True)
if action == "list":
    if not s.get("paired", True):
        print("Computer PC has not been paired. Please open Moonlight to pair before retrieving games list.", file=sys.stderr)
        sys.exit(255)
    print("Name, ID, HDR Support, App Collection Game, Hidden, Direct Launch, Boxart URL")
    for app in s.get("apps", []):
        art = "file://" + app[2] if len(app) > 2 else "qrc:/res/no_app_image.png"
        print(f'"{app[0]}",{app[1]},false,false,false,false,"{art}"')
elif action == "pair":
    time.sleep(s.get("pairSeconds", 0.2))
    if not s.get("pairFails"):
        save(paired=True)
elif action == "stream":
    if s.get("streamFails"):
        say("failed", text="Starting RTSP handshake failed")
        sys.exit(1)
    for step in ({"event": "searching"}, {"event": "session"}, {"event": "stage", "name": "RTSP handshake"}, {"event": "stage", "name": "control stream establishment"}):
        say(**step)
        time.sleep(s.get("stepSeconds", 0))
    say("connected")
    end = time.time() + s.get("streamSeconds", 0.5)
    while time.time() < end:
        time.sleep(0.05)
elif action == "quit":
    save(currentGame=0)
