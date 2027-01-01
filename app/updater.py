#!/usr/bin/env python3
"""Fetch the newest release from the `dist` branch and stage it beside the install.

pc-portal.sh runs this in the background and swaps <install>.next in at the next start.
`updater.py runtime ZIP DIR` turns an official Electron zip into our runtime (build.sh uses it too).
"""
import fcntl
import hashlib
import io
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

REMOTE = "https://github.com/MatanItzhaki12/pc-portal.git"
ELECTRON_URL = "https://github.com/electron/electron/releases/download/v{0}/electron-v{0}-linux-x64.zip"
VERSION = re.compile(r"\d{1,6}\.\d{1,6}\.\d{1,6}")
HASH = re.compile(r"[0-9a-f]{64}")
MANIFEST = {"version": VERSION, "file": re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*"), "sha256": HASH,
            "electron": VERSION, "electron_sha256": HASH}

ENGINE = {"version": re.compile(r"\d{1,4}\.\d{1,4}\.\d{1,4}-[0-9a-f]{8}"), "sha256": HASH,
          "url": re.compile(r"(https://github\.com/MatanItzhaki12/pc-portal/releases/download/|file://)[A-Za-z0-9._/-]+")}


class Rejected(Exception):
    pass


show = None  # called with a percentage while something downloads


def number(version):
    return tuple(map(int, version.split(".")))


def version_of(folder):
    try:
        version = json.loads((folder / "resources/app/package.json").read_text())["version"]
    except (OSError, ValueError, KeyError):
        return None
    return version if VERSION.fullmatch(str(version)) else None


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def fetch(remote):
    """(manifest, package bytes), or None without a release or a network."""
    # Ignore the user's own git settings: no prompts, no helpers, no rewritten addresses.
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}
    with tempfile.TemporaryDirectory() as tmp:
        def git(*args):
            return subprocess.run(["git", "-C", tmp, *args], env=env, capture_output=True, check=True, timeout=120).stdout

        try:
            git("init", "-q", "--bare")
            git("fetch", "-q", "--depth", "1", remote, "dist")
        except (subprocess.SubprocessError, OSError):
            return None
        manifest = json.loads(git("cat-file", "blob", "FETCH_HEAD:manifest.json"))
        for name, pattern in MANIFEST.items():
            if not pattern.fullmatch(str(manifest.get(name, ""))):
                raise Rejected(f"bad {name} in the manifest")
        return manifest, git("cat-file", "blob", f"FETCH_HEAD:{manifest['file']}")


def unpack_app(data, dest):
    """Only plain files and folders, only pc-portal.sh and resources/app. One bad entry rejects all."""
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        members = tar.getmembers()
        for m in members:
            allowed = m.name in ("pc-portal.sh", "resources", "resources/app") or m.name.startswith("resources/app/")
            if not allowed or ".." in m.name.split("/") or not (m.isfile() or m.isdir()):
                raise Rejected(f"unsafe entry in the package: {m.name!r}")
        for m in members:
            if m.isfile():
                path = dest / m.name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(tar.extractfile(m).read())
                path.chmod(0o755 if m.name == "pc-portal.sh" else 0o644)


def fetch_engine(remote):
    """What the `engine` branch offers: {version, url, sha256}. None without a network."""
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}
    with tempfile.TemporaryDirectory() as tmp:
        def git(*args):
            return subprocess.run(["git", "-C", tmp, *args], env=env, capture_output=True, check=True, timeout=120).stdout

        try:
            git("init", "-q", "--bare")
            git("fetch", "-q", "--depth", "1", remote, "engine")
        except (subprocess.SubprocessError, OSError):
            return None
        offer = json.loads(git("cat-file", "blob", "FETCH_HEAD:engine.json"))
    for name, pattern in ENGINE.items():
        if not pattern.fullmatch(str(offer.get(name, ""))):
            raise Rejected(f"bad {name} in engine.json")
    return offer


def unpack_engine(archive, dest):
    """Plain files and folders below engine/ only. One bad entry rejects all."""
    with tarfile.open(archive, mode="r:gz") as tar:
        members = tar.getmembers()
        for m in members:
            inside = m.name == "engine" or m.name.startswith("engine/")
            if not inside or ".." in m.name.split("/") or not (m.isfile() or m.isdir()):
                raise Rejected(f"unsafe entry in the engine: {m.name!r}")
        for m in members:
            if m.isfile():
                path = dest / m.name.removeprefix("engine/")
                path.parent.mkdir(parents=True, exist_ok=True)
                with open(path, "wb") as f:
                    shutil.copyfileobj(tar.extractfile(m), f)
                path.chmod(0o755 if m.name == "engine/pc-portal-engine" else 0o644)


def engine_version(folder):
    try:
        return (folder / "build.txt").read_text().strip()
    except OSError:
        return None


def update_engine(config, remote=REMOTE):
    """Install the newest engine. Returns what to tell the user. The old one stays until the new one starts."""
    offer = fetch_engine(remote)
    here, tmp, old = (config / n for n in ("engine", "engine.tmp", "engine.previous"))
    if not (here / "pc-portal-engine").exists() and (old / "pc-portal-engine").exists():  # better an old one than none
        shutil.rmtree(here, ignore_errors=True)
        old.rename(here)
    if not offer:
        return "No connection to GitHub"
    if engine_version(here) == offer["version"]:
        return "Up to date"
    archive = config / "engine.tar.gz"
    download(offer["url"], archive, offer["sha256"])
    shutil.rmtree(tmp, ignore_errors=True)
    try:
        unpack_engine(archive, tmp)
        # Without a command it prints who it is and leaves with 2. A missing library gives 127.
        env = {**os.environ, "QT_QPA_PLATFORM": "offscreen" if (tmp / "plugins/platforms/libqoffscreen.so").exists() else "xcb"}
        tried = subprocess.run([str(tmp / "pc-portal-engine")], capture_output=True, timeout=30, env=env, check=False)
        if tried.returncode != 2:
            raise Rejected(f"the new engine does not start here ({tried.returncode})")
        shutil.rmtree(old, ignore_errors=True)
        if here.exists():
            here.rename(old)
        tmp.rename(here)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        archive.unlink(missing_ok=True)
    return f"Updated to {offer['version']}"


def runtime(archive, dest):
    """The official Electron zip, trimmed and renamed."""
    with zipfile.ZipFile(archive) as z:
        z.extractall(dest)  # zipfile itself drops absolute paths and ".."
    (dest / "electron").rename(dest / "pc-portal")
    for pak in (dest / "locales").glob("*.pak"):
        if pak.name != "en-US.pak":
            pak.unlink()
    (dest / "resources/default_app.asar").unlink(missing_ok=True)
    for name in ("pc-portal", "chrome_crashpad_handler", "chrome-sandbox"):
        (dest / name).chmod(0o755)


def download(url, file, expected):
    """Resumes a part left over from a session that ended first."""
    have = file.stat().st_size if file.exists() else 0
    if not have or sha256(file) != expected:
        request = urllib.request.Request(url, headers={"Range": f"bytes={have}-"} if have else {})
        try:
            with urllib.request.urlopen(request, timeout=30) as r:
                offset = have if getattr(r, "status", None) == 206 else 0
                with open(file, "ab" if offset else "wb") as f:
                    length = r.headers.get("Content-Length")
                    done, said = 0, -1
                    while block := r.read(1 << 18):
                        f.write(block)
                        done += len(block)
                        percent = done * 100 // int(length) if length else 0
                        if show and percent != said:
                            said = percent
                            show(percent)
        except urllib.error.HTTPError as e:
            if e.code == 416:  # the part is not a prefix of this file: start again next time
                file.unlink()
            raise
        if length and file.stat().st_size < offset + int(length):
            raise urllib.error.URLError("download cut short")
        if sha256(file) != expected:
            file.unlink()
            raise Rejected("wrong hash for the download")


def update(install, config, remote=REMOTE, electron_url=ELECTRON_URL):
    """Stage a newer version as <install>.next. Returns the version staged, or None."""
    got = fetch(remote)
    if not got:
        return None
    manifest, data = got
    version = manifest["version"]
    staged, tmp = (install.with_name(install.name + suffix) for suffix in (".next", ".tmp"))
    newest = max(number(v) for v in (version_of(install), version_of(staged), "0.0.0") if v)
    bad = config / "bad_versions"
    if number(version) <= newest or (bad.exists() and version in bad.read_text().split()):
        return None
    if hashlib.sha256(data).hexdigest() != manifest["sha256"]:
        raise Rejected("wrong hash for the package")
    shutil.rmtree(tmp, ignore_errors=True)
    try:
        if (install / "version").read_text().strip() == manifest["electron"]:
            # Same Electron: hard links, so the copy costs no space. The app's own files are written anew.
            skip = {install / "resources/app", install / "pc-portal.sh", install / "unconfirmed"}
            shutil.copytree(install, tmp, symlinks=True, copy_function=os.link,
                            ignore=lambda d, names: [n for n in names if Path(d) / n in skip])
        else:
            archive = config / f"electron-{manifest['electron']}.zip"
            download(electron_url.format(manifest["electron"]), archive, manifest["electron_sha256"])
            runtime(archive, tmp)
            archive.unlink()
        unpack_app(data, tmp)
        if version_of(tmp) != version:
            raise Rejected("the package is not the version the manifest names")
        subprocess.run(["bash", "-n", str(tmp / "pc-portal.sh")], check=True, capture_output=True)
        (tmp / "unconfirmed").write_text("0\n")  # pc-portal.sh puts it on trial
        shutil.rmtree(staged, ignore_errors=True)
        tmp.rename(staged)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return version


def main():
    if sys.argv[1:2] == ["runtime"]:
        return runtime(sys.argv[2], Path(sys.argv[3]))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # so that temporary files are removed
    install = Path(__file__).resolve().parents[2]
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "pc-portal"
    remote = os.environ.get("PCP_UPDATE_REMOTE", REMOTE)
    if sys.argv[1:2] == ["engine"]:  # the last line is shown in Settings
        global show
        show = lambda percent: print(f"Downloading, {percent}%", flush=True)
        try:
            print(update_engine(config, remote))
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            print("The download stopped. Try again")
        except Exception as e:
            print(f"Not updated: {e}")
        return None
    with open(config / "update.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return None
        try:
            version = update(install, config, remote,
                             os.environ.get("PCP_ELECTRON_URL", ELECTRON_URL))
            if version:
                print(f"version {version} is ready for the next start")
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            pass  # offline
        except Exception as e:  # never more than a line in update.log
            print(f"update skipped: {e}")
    return None


if __name__ == "__main__":
    main()
