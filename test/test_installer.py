"""The installer in a pretend home folder, with a local release and a pretend Steam."""
import functools
import hashlib
import http.server
import io
import os
import struct
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).parent.parent
FILE = "pc-portal-1.2.3-linux-x64.tar.gz"


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Installer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.home = self.dir / "my home"
        self.vdf = self.home / ".local/share/Steam/userdata/1/config/shortcuts.vdf"
        self.vdf.parent.mkdir(parents=True)
        self.vdf.write_bytes(b"\x00shortcuts\x00\x00" + b"0\x00\x02appid\x00" + struct.pack("<I", 7) + b"\x01Exe\x00/other\x00\x08\x08\x08")
        (self.dir / "bin").mkdir()
        # Steam takes the name and the program from the entry it is given
        (self.dir / "bin/steam").write_text(rf"""#!{sys.executable}
import struct, sys, urllib.parse
entry = urllib.parse.unquote(sys.argv[1].split("addnonsteamgame/")[1])
exe = next(l[5:] for l in open(entry).read().splitlines() if l.startswith("Exec="))
with open({str(self.vdf)!r}, "ab") as f:
    f.write(b"1\x00\x02appid\x00" + struct.pack("<I", 3000000000) + b"\x01AppName\x00PC Portal\x00\x01Exe\x00" + exe.encode() + b"\x00")
""")
        (self.dir / "bin/steam").chmod(0o755)
        (self.dir / "www").mkdir()
        self.publish()
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=self.dir / "www"))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}/"

    def publish(self, extra=None, digest=None, version="1.2.3"):
        out = io.BytesIO()
        with tarfile.open(fileobj=out, mode="w:gz") as tar:
            files = {"pc-portal/pc-portal.sh": "#!/bin/bash\n", "pc-portal/resources/app/package.json": f'{{"version": "{version}"}}',
                     "pc-portal/resources/app/updater.py": """import os, pathlib
asked = pathlib.Path(os.environ["HOME"], "engine-asked")
print("Downloading, 50%")
if asked.exists():  # the first time the connection breaks
    engine = pathlib.Path(os.environ["HOME"], ".config/pc-portal/engine/pc-portal-engine")
    engine.parent.mkdir(exist_ok=True)
    engine.touch()
else:
    asked.touch()
    print("The download stopped. Try again")
""",
                     **{f"pc-portal/art/{n}.png": n for n in ("tall", "wide", "hero", "logo", "icon")}, **(extra or {})}
            for name, text in files.items():
                info = tarfile.TarInfo(name)
                info.size = len(text)
                info.mode = 0o755
                tar.addfile(info, io.BytesIO(text.encode()))
        (self.dir / "www" / FILE).write_bytes(out.getvalue())
        (self.dir / "www/SHA256SUMS").write_text(f"{digest or hashlib.sha256(out.getvalue()).hexdigest()}  {FILE}\n")

    def run_it(self, *args, text=None):
        env = {k: v for k, v in os.environ.items() if k not in ("DISPLAY", "WAYLAND_DISPLAY", "XDG_CONFIG_HOME")}
        env.update(HOME=str(self.home), PATH=f"{self.dir}/bin:{env['PATH']}", PCP_RELEASE=self.url, PCP_STEAM_WAIT="5")
        return subprocess.run([sys.executable, str(ROOT / "install/pc-portal-installer.py"), *args], input=text, capture_output=True, text=True, env=env, timeout=60, check=False)

    def test_install_update_and_remove(self):
        r = self.run_it(text="\n")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("PC Portal 1.2.3 is installed", r.stdout)
        self.assertIn("in your Steam library", r.stdout)
        self.assertNotIn("not here yet", r.stdout)
        app, grid = self.home / "pc-portal", self.vdf.parent / "grid"
        self.assertTrue(os.access(app / "pc-portal.sh", os.X_OK) and (self.home / "engine-asked").exists())
        self.assertEqual({f.name: f.read_text() for f in grid.iterdir()}, {"3000000000p.png": "tall", "3000000000.png": "wide", "3000000000_hero.png": "hero", "3000000000_logo.png": "logo"})
        # again, over a changed install: settings stay, Steam gets no second entry
        config = self.home / ".config/pc-portal"
        (config / "settings.json").write_text("mine")
        (app / "pc-portal.sh").unlink()
        size = self.vdf.stat().st_size
        self.assertEqual(self.run_it("--yes").returncode, 0)
        self.assertTrue((app / "pc-portal.sh").exists())
        self.assertEqual(((config / "settings.json").read_text(), self.vdf.stat().st_size), ("mine", size))
        self.assertEqual(self.run_it("--uninstall", "--yes", "--keep-settings").returncode, 0)
        self.assertEqual((app.exists(), (config / "settings.json").exists(), list(grid.iterdir())), (False, True, []))
        self.run_it("--uninstall", "--yes")
        self.assertFalse(config.exists())
        self.assertEqual([p for p in self.home.iterdir() if "portal" in p.name], [])

    def test_a_bad_download_changes_nothing(self):
        self.assertEqual(self.run_it("--yes").returncode, 0)
        for bad in ({"digest": "0" * 64}, {"extra": {"../evil": "x"}}, {"extra": {"pc-portal/../../evil": "x"}}):
            self.publish(version="6.6.6", **bad)
            self.assertEqual(self.run_it("--yes").returncode, 1)
            self.assertIn("1.2.3", (self.home / "pc-portal/resources/app/package.json").read_text())
        self.assertFalse((self.home / "evil").exists() or (self.dir / "evil").exists())
        self.assertEqual([p.name for p in self.home.iterdir() if p.name.startswith(".pc-portal-")], [])

    def test_open_app_and_no_network_are_explained(self):
        lock = self.home / ".config/pc-portal/lock"
        lock.parent.mkdir(parents=True)
        with open(lock, "w") as f:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX)
            self.assertIn("Close it first", self.run_it("--yes").stderr)
        self.url = "http://127.0.0.1:1/"
        self.assertIn("internet connection", self.run_it("--yes").stderr)
        self.assertFalse((self.home / "pc-portal").exists())

    def test_no_means_no(self):
        self.run_it(text="n\n")
        self.assertFalse((self.home / "pc-portal").exists())


if __name__ == "__main__":
    unittest.main()
