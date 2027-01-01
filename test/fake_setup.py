"""Stands in for app/tailscale_setup.py: the password is "right"."""
import json
import os
import sys
import time

password = sys.stdin.readline().rstrip("\n")
with open(os.path.join(os.environ["FAKE_DIR"], "setup.log"), "a") as f:
    f.write(sys.argv[1] + "\n")
print(json.dumps({"step": "Downloading Tailscale"}), flush=True)
time.sleep(0.3)
print(json.dumps({"ok": True} if password == "Right 1" else {"error": "password"}))
