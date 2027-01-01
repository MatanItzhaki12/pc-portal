"""The updater and the swap in pc-portal.sh, with a local bare git repo and fake files. No network."""
import hashlib
import http.server
import io
import json
import os
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "app"))
import updater  # noqa: E402

ELECTRON = "45.0.0"
GOOD = 'touch "$XDG_CONFIG_HOME/pc-portal/loaded"'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fake_app(body):
    return f"#!/bin/bash\necho \"$(cat resources/app/name)\" >> \"$XDG_CONFIG_HOME/runs\"\n{body}\n"


def package(version, name, extra=()):
    """An app-only package as build.sh makes it. `extra` adds (TarInfo, data) entries."""
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        files = {"pc-portal.sh": (ROOT / "app/pc-portal.sh").read_bytes(),
                 "resources/app/package.json": json.dumps({"version": version}).encode(),
                 "resources/app/name": name.encode()}
        for path, data in files.items():
            info = tarfile.TarInfo(path)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        for info, data in extra:
            tar.addfile(info, io.BytesIO(data))
    return out.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.install = self.dir / "pc-portal"
        self.next = self.dir / "pc-portal.next"
        self.previous = self.dir / "pc-portal.previous"
        self.config = self.dir / "xdg/pc-portal"
        self.config.mkdir(parents=True)
        self.remote = self.dir / "remote.git"
        self.git("init", "-q", "--bare", str(self.remote))
        (self.install / "resources/app").mkdir(parents=True)
        (self.install / "resources/app/package.json").write_text('{"version": "1.0.1"}')
        (self.install / "resources/app/name").write_text("old")
        (self.install / "version").write_text(ELECTRON)
        (self.install / "runtime.so").write_text("same runtime")
        (self.install / "pc-portal.sh").write_bytes((ROOT / "app/pc-portal.sh").read_bytes())
        (self.install / "pc-portal.sh").chmod(0o755)
        self.app(GOOD)

    def app(self, body, folder=None):
        path = (folder or self.install) / "pc-portal"
        path.write_text(fake_app(body))
        path.chmod(0o755)

    def git(self, *args, **kwargs):
        env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
               "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}
        return subprocess.run(["git", *args], env=env, check=True, capture_output=True, **kwargs).stdout

    def publish(self, version="1.0.2", name="new", data=None, **change):
        """Force-push a one-commit dist branch, as the release job does."""
        data = data or package(version, name)
        manifest = {"version": version, "commit": "0" * 40, "file": "app.tar.gz", "sha256": digest(data),
                    "electron": ELECTRON, "electron_sha256": "0" * 64, **change}
        work = self.dir / f"work-{time.monotonic_ns()}"
        work.mkdir()
        (work / "app.tar.gz").write_bytes(data)
        (work / "manifest.json").write_text(json.dumps(manifest))
        self.git("init", "-q", "-b", "dist", str(work))
        self.git("-C", str(work), "add", "-A")
        self.git("-C", str(work), "commit", "-qm", version)
        self.git("-C", str(work), "push", "-qf", str(self.remote), "dist")

    def update(self, **kwargs):
        return updater.update(self.install, self.config, f"file://{self.remote}", **kwargs)


class Updater(Base):
    def test_stages_without_touching_the_running_version(self):
        self.publish()
        self.assertEqual(self.update(), "1.0.2")
        self.assertEqual((self.install / "resources/app/name").read_text(), "old")
        self.assertEqual((self.next / "resources/app/name").read_text(), "new")
        self.assertEqual((self.next / "runtime.so").stat().st_ino, (self.install / "runtime.so").stat().st_ino)
        self.assertNotEqual((self.next / "pc-portal.sh").stat().st_ino, (self.install / "pc-portal.sh").stat().st_ino)
        self.assertTrue(os.access(self.next / "pc-portal.sh", os.X_OK))
        self.assertTrue((self.next / "unconfirmed").exists())
        self.assertIsNone(self.update(), "the same staged version is not staged again")

    def test_wrong_hash(self):
        self.publish(sha256="f" * 64)
        with self.assertRaisesRegex(updater.Rejected, "wrong hash"):
            self.update()
        self.assertFalse(self.next.exists())

    def test_malicious_archives(self):
        def entry(name, kind=tarfile.REGTYPE, link=""):
            info = tarfile.TarInfo(name)
            info.type, info.linkname = kind, link
            return info, b""

        bad = [entry("/tmp/pcp-evil"), entry("../evil"), entry("resources/app/../../../evil"), entry("pc-portal"),
               entry("resources/app/link", tarfile.SYMTYPE, "/etc"), entry("resources/app/hard", tarfile.LNKTYPE, "pc-portal.sh"),
               entry("resources/app/fifo", tarfile.FIFOTYPE)]
        for i, member in enumerate(bad):
            with self.subTest(member[0].name):
                self.publish(data=package("1.0.2", "new", [member]))
                with self.assertRaisesRegex(updater.Rejected, "unsafe"):
                    self.update()
                self.assertFalse(self.next.exists())
                self.assertFalse((self.dir / "evil").exists())
                self.assertFalse((self.dir / "pc-portal.tmp").exists())

    def test_bad_manifest_file_name(self):
        self.publish(file="../app.tar.gz")
        with self.assertRaisesRegex(updater.Rejected, "bad file"):
            self.update()

    def test_same_older_or_known_bad_version(self):
        for version in ("1.0.1", "1.0.0", "0.9.9"):
            self.publish(version)
            self.assertIsNone(self.update(), version)
        (self.config / "bad_versions").write_text("1.0.2\n")
        self.publish("1.0.2")
        self.assertIsNone(self.update())
        self.publish("1.0.10")
        self.assertEqual(self.update(), "1.0.10")

    def test_offline_is_quiet(self):
        self.assertIsNone(updater.update(self.install, self.config, f"file://{self.dir}/nowhere.git"))
        self.assertFalse(self.next.exists())

    def test_runtime_change(self):
        archive = self.dir / "electron.zip"
        with zipfile.ZipFile(archive, "w") as z:
            for name in ("electron", "chrome_crashpad_handler", "chrome-sandbox", "locales/en-US.pak",
                         "locales/fr.pak", "resources/default_app.asar"):
                z.writestr(name, "new runtime")
            z.writestr("version", "46.0.0")
        url = f"file://{archive}"
        self.publish(electron="46.0.0", electron_sha256="f" * 64)
        with self.assertRaisesRegex(updater.Rejected, "wrong hash"):
            self.update(electron_url=url)
        self.assertFalse(self.next.exists())
        self.publish(electron="46.0.0", electron_sha256=digest(archive.read_bytes()))
        self.assertEqual(self.update(electron_url=url), "1.0.2")
        self.assertEqual((self.next / "version").read_text(), "46.0.0")
        self.assertTrue(os.access(self.next / "pc-portal", os.X_OK))
        self.assertFalse((self.next / "runtime.so").exists())
        self.assertEqual([p.name for p in (self.next / "locales").iterdir()], ["en-US.pak"])
        self.assertFalse((self.next / "resources/default_app.asar").exists())
        self.assertEqual((self.next / "resources/app/name").read_text(), "new")
        self.assertEqual((self.install / "version").read_text(), ELECTRON)


class Engine(Base):
    """The streaming engine: its own branch, its own download."""

    def offer(self, version="6.2.0-0123abcd", body="exit 2", extra=(), **change):
        out = io.BytesIO()
        with tarfile.open(fileobj=out, mode="w:gz") as tar:
            for name, data in {"engine/pc-portal-engine": f"#!/bin/bash\n{body}\n", "engine/build.txt": version}.items():
                info = tarfile.TarInfo(name)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data.encode()))
            for info, data in extra:
                tar.addfile(info, io.BytesIO(data))
        (self.dir / "engine.tgz").write_bytes(out.getvalue())
        text = json.dumps({"version": version, "url": f"file://{self.dir}/engine.tgz", "sha256": digest(out.getvalue()), **change})
        blob = self.git("--git-dir", str(self.remote), "hash-object", "-w", "--stdin", input=text)
        tree = self.git("--git-dir", str(self.remote), "mktree", input=f"100644 blob {blob}\tengine.json\n")
        commit = self.git("--git-dir", str(self.remote), "-c", "user.name=t", "-c", "user.email=t@t", "commit-tree", tree, "-m", "e")
        self.git("--git-dir", str(self.remote), "update-ref", "refs/heads/engine", commit)

    def git(self, *args, **more):
        return subprocess.run(["git", *args], check=True, capture_output=True, text=True, **more).stdout.strip()

    def get(self):
        return updater.update_engine(self.config, str(self.remote))

    def test_installs_then_says_up_to_date_then_updates(self):
        self.offer()
        self.assertEqual(self.get(), "Updated to 6.2.0-0123abcd")
        self.assertTrue(os.access(self.config / "engine/pc-portal-engine", os.X_OK))
        self.assertEqual(self.get(), "Up to date")
        self.offer("6.3.0-0123abcd")
        self.assertEqual(self.get(), "Updated to 6.3.0-0123abcd")
        self.assertEqual((self.config / "engine.previous/build.txt").read_text(), "6.2.0-0123abcd")
        self.assertFalse((self.config / "engine.tar.gz").exists())

    def test_one_that_does_not_start_or_is_not_what_was_promised_changes_nothing(self):
        self.offer()
        self.get()
        link = tarfile.TarInfo("engine/x")
        link.type, link.linkname = tarfile.SYMTYPE, "/etc/passwd"
        for bad in ({"body": "exit 127"}, {"sha256": "0" * 64}, {"extra": [(link, b"")]}, {"extra": [(tarfile.TarInfo("engine/../x"), b"")]},
                    {"url": "https://example.com/engine.tgz"}):
            self.offer("6.3.0-0123abcd", **bad)
            with self.assertRaises(updater.Rejected):
                self.get()
            self.assertEqual((self.config / "engine/build.txt").read_text(), "6.2.0-0123abcd")
            self.assertFalse((self.config / "engine.tmp").exists())

    def test_offline(self):
        self.assertEqual(updater.update_engine(self.config, str(self.dir / "none")), "No connection to GitHub")


class Download(unittest.TestCase):
    def test_resumes_what_an_earlier_session_left(self):
        data, asked = os.urandom(100000), []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                asked.append(self.headers.get("Range"))
                start = int(asked[-1][6:-1]) if asked[-1] else 0
                self.send_response(206 if start else 200)
                self.send_header("Content-Length", str(len(data) - start))
                self.end_headers()
                self.wfile.write(data[start:])

            def log_message(self, *args):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        with tempfile.TemporaryDirectory() as tmp:
            part = Path(tmp) / "electron.zip"
            part.write_bytes(data[:40000])
            updater.download(f"http://127.0.0.1:{server.server_address[1]}/e", part, digest(data))
            self.assertEqual((part.read_bytes(), asked), (data, ["bytes=40000-"]))


class Launcher(Base):
    """pc-portal.sh for real, with a fake app."""

    def stage(self, body):
        self.publish()
        self.assertEqual(self.update(), "1.0.2")
        (self.next / "resources/app/name").write_text("new")
        self.app(body, self.next)  # its own inode: never write through the hard link

    def env(self):
        return {**os.environ, "XDG_CONFIG_HOME": str(self.dir / "xdg"), "PCP_TRIAL_SECONDS": "2",
                "PCP_LOAD_LIMIT": "3", "PCP_TAILSCALE": "/bin/true"}

    def start(self):
        return subprocess.run([str(self.install / "pc-portal.sh")], env=self.env(), timeout=40).returncode

    def runs(self):
        return (self.dir / "xdg/runs").read_text().split()

    def name(self):
        return (self.install / "resources/app/name").read_text()

    def bad(self):
        path = self.config / "bad_versions"
        return path.read_text().split() if path.exists() else []

    def app(self, body, folder=None):
        path = (folder or self.install) / "pc-portal"
        path.unlink(missing_ok=True)
        super().app(body, folder)

    def test_swaps_at_the_next_start_and_confirms(self):
        self.stage(f"{GOOD}; sleep 3")
        self.assertEqual(self.start(), 0)
        self.assertEqual(self.runs(), ["new"])
        self.assertEqual(self.name(), "new")
        self.assertEqual((self.previous / "resources/app/name").read_text(), "old")
        self.assertFalse((self.install / "unconfirmed").exists())
        self.assertFalse(self.next.exists())

    def test_closed_by_the_user_straight_away_counts_as_working(self):
        self.stage(GOOD)
        self.assertEqual(self.start(), 0)
        self.assertEqual((self.name(), self.bad()), ("new", []))
        self.assertFalse((self.install / "unconfirmed").exists())

    def rolled_back(self, body):
        self.stage(body)
        self.assertEqual(self.start(), 0)
        self.assertEqual(self.runs(), ["new", "old"])
        self.assertEqual((self.name(), self.bad()), ("old", ["1.0.2"]))
        self.assertFalse(self.previous.exists())
        self.assertIsNone(self.update(), "the bad version is not fetched again")

    def test_rolls_back_a_crash(self):
        self.rolled_back("exit 1")

    def test_rolls_back_a_crash_after_loading(self):
        # KILL, not SEGV: a slow core dump keeps the process "alive".
        self.rolled_back(f"{GOOD}; sleep 0.5; kill -KILL $$")

    def test_rolls_back_a_quiet_exit_without_a_window(self):
        self.rolled_back("exit 0")

    def test_rolls_back_a_window_that_never_loads(self):
        self.rolled_back("trap '' TERM; exec sleep 60")

    def test_rolls_back_after_two_unproven_starts(self):
        self.stage("exit 1")
        os.rename(self.install, self.previous)
        os.rename(self.next, self.install)
        (self.install / "unconfirmed").write_text("2\n")
        subprocess.run([str(self.install / "pc-portal.sh")], env=self.env(), timeout=40, check=True)
        self.assertEqual((self.runs(), self.name(), self.bad()), (["old"], "old", ["1.0.2"]))

    def test_stopped_by_steam_before_loading_is_not_a_verdict(self):
        self.stage("trap 'exit 0' TERM; while true; do sleep 0.05; done")
        child = subprocess.Popen([str(self.install / "pc-portal.sh")], env=self.env())
        for _ in range(200):
            if (self.dir / "xdg/runs").exists():
                break
            time.sleep(0.02)
        time.sleep(0.2)
        child.send_signal(signal.SIGTERM)
        child.wait(20)
        self.assertEqual((self.name(), self.bad()), ("new", []))
        self.assertEqual((self.install / "unconfirmed").read_text(), "1\n")

    def test_never_swaps_in_an_older_or_bad_version(self):
        self.stage(GOOD)
        (self.config / "bad_versions").write_text("1.0.2\n")
        self.start()
        self.assertEqual((self.runs(), self.name()), (["old"], "old"))
        self.assertFalse(self.next.exists())

    def test_runs_the_updater_beside_the_app(self):
        (self.install / "resources/app/updater.py").write_text("print('ran')\n")
        self.app("sleep 1")
        self.start()
        self.assertEqual((self.config / "update.log").read_text(), "ran\n")

    def test_a_slow_updater_does_not_delay_start_or_exit(self):
        (self.install / "resources/app/updater.py").write_text("import time\ntime.sleep(60)\n")
        began = time.monotonic()
        self.start()
        self.assertLess(time.monotonic() - began, 5)

    def test_only_one_copy(self):
        self.app("sleep 1")
        first = subprocess.Popen([str(self.install / "pc-portal.sh")], env=self.env())
        time.sleep(0.4)
        self.start()
        first.wait(10)
        self.assertEqual(self.runs(), ["old"])


if __name__ == "__main__":
    unittest.main()
