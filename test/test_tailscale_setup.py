"""tailscale_setup.py against a local server, with a fake sudo and systemctl. Nothing outside a temp folder changes."""
import functools
import hashlib
import http.server
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from pathlib import Path

SCRIPT = Path(__file__).parent.parent / "app/tailscale_setup.py"
NAME = "tailscale_1.2.3_amd64.tgz"


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Setup(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        for d in ("bin", "www", "root", "home"):
            (self.dir / d).mkdir()
        self.program("sudo", 'read -r pw; [ "$pw" = "pa ss" ] || exit 1; while [ "${1#-}" != "$1" ] || [ -z "$1" ]; do shift; done; exec "$@" </dev/null')
        self.program("systemctl", f'echo "$*" >>"{self.dir}/systemctl.log"')
        self.publish()
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=self.dir / "www"))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}/"
        self.ours = self.dir / "root/opt/pc-portal-tailscale"
        self.unit = self.dir / "root/etc/systemd/system/pc-portal-tailscale.service"

    def program(self, name, text):
        (self.dir / "bin" / name).write_text(f"#!/bin/bash\n{text}\n")
        (self.dir / "bin" / name).chmod(0o755)

    def publish(self, name=NAME, digest=None):
        out = io.BytesIO()
        with tarfile.open(fileobj=out, mode="w:gz") as tar:
            for p in ("tailscale", "tailscaled"):
                data = f'#!/bin/bash\necho "$*" >>"{self.dir}/ts.log"\n'.encode()
                info = tarfile.TarInfo(f"{name.removesuffix('.tgz')}/{p}")
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
        www = self.dir / "www"
        (www / NAME).write_bytes(out.getvalue())
        (www / (NAME + ".sha256")).write_text(digest or hashlib.sha256(out.getvalue()).hexdigest())
        (www / "index.html").write_text(json.dumps({"Tarballs": {"amd64": name}}))

    def run_it(self, what, password="pa ss"):
        env = {**os.environ, "PATH": f"{self.dir}/bin:{os.environ['PATH']}", "HOME": str(self.dir / "home"), "PCP_ROOT": str(self.dir / "root"),
               "PCP_TAILSCALE_SERVER": self.url, "PYTHONDONTWRITEBYTECODE": "1"}
        r = subprocess.run([sys.executable, str(SCRIPT), what], input=password + "\n", capture_output=True, text=True, env=env, timeout=60, check=False)
        self.assertNotIn(password, r.stdout + r.stderr)
        return json.loads(r.stdout.splitlines()[-1])

    def test_install_again_and_remove(self):
        for _ in range(2):
            self.assertEqual(self.run_it("install"), {"ok": True})
        self.assertTrue(os.access(self.ours / "tailscaled", os.X_OK))
        self.assertEqual((self.ours / "state").stat().st_mode & 0o777, 0o700)
        self.assertIn("ExecStart=/opt/pc-portal-tailscale/tailscaled", self.unit.read_text())
        self.assertIn("set --operator=", (self.dir / "ts.log").read_text())
        self.assertEqual(list((self.dir / "home").iterdir()), [])
        self.assertEqual(self.run_it("remove"), {"ok": True})
        self.assertFalse(self.ours.exists() or self.unit.exists())
        self.assertIn("disable --now pc-portal-tailscale.service", (self.dir / "systemctl.log").read_text())

    def test_nothing_changes_when_something_is_wrong(self):
        self.assertEqual(self.run_it("install", "nope"), {"error": "password"})
        self.publish(digest="0" * 64)
        self.assertIn("error", self.run_it("install"))
        self.publish(name="../evil_amd64.tgz")
        self.assertIn("error", self.run_it("install"))
        self.url = "http://127.0.0.1:1/"
        self.assertIn("did not answer", self.run_it("install")["error"])
        self.assertFalse(self.ours.exists())


if __name__ == "__main__":
    unittest.main()
