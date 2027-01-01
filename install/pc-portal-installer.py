#!/usr/bin/env python3
"""PC Portal's installer for the Steam Deck. Double-click "Install PC Portal" in Desktop Mode, or run it in a terminal.

  pc-portal-installer.py               install, or ask what to do when it is there already
  pc-portal-installer.py --yes         install or repair without questions
  pc-portal-installer.py --uninstall   remove it (add --yes for no questions, --keep-settings to keep those)

Takes the newest release from GitHub, checks its SHA-256, and adds PC Portal to Steam with its pictures. Needs no root.
"""
import fcntl
import hashlib
import os
import platform
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

RELEASE = os.environ.get("PCP_RELEASE", "https://github.com/MatanItzhaki12/pc-portal/releases/latest/download/")
HOME = Path.home()
APP = HOME / "pc-portal"
CONFIG = Path(os.environ.get("XDG_CONFIG_HOME") or HOME / ".config") / "pc-portal"
ENTRY = HOME / ".local/share/applications/pc-portal.desktop"
STEAM = HOME / ".local/share/Steam"
OUR_TAILSCALE = Path("/opt/pc-portal-tailscale")
PACKAGE = re.compile(r"([0-9a-f]{64})\s+\*?(pc-portal-\d+\.\d+\.\d+-linux-x64\.tar\.gz)")
NEEDED = 900 << 20
ART = {"tall": "p", "wide": "", "hero": "_hero", "logo": "_logo"}


class Stop(Exception):
    """Ends the installer with a message for the user."""


class Window:
    """Questions and progress: windows when there is a screen, plain text otherwise."""

    def __init__(self, silent):
        self.silent = silent
        self.gui = not silent and bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")) and bool(shutil.which("zenity"))
        self.bar = None
        self.said = -1

    def zenity(self, *args):
        return subprocess.run(["zenity", "--title=PC Portal", "--width=520", *args], capture_output=True, text=True, check=False)

    def ask(self, text, yes, no):
        if self.silent:
            return True
        if self.gui:
            return self.zenity("--question", "--no-markup", f"--text={text}", f"--ok-label={yes}", f"--cancel-label={no}").returncode == 0
        return input(f"\n{text}\n[{yes}: Enter, {no}: n] ").strip().lower() not in ("n", "no")

    def choose(self, text, options):
        if self.silent:
            return options[0]
        if self.gui:
            rows = [x for i, o in enumerate(options) for x in ("TRUE" if not i else "FALSE", o)]
            r = self.zenity("--list", "--radiolist", "--height=320", f"--text={text}", "--column=", "--column=What", *rows)
            return r.stdout.strip() or None if r.returncode == 0 else None
        answer = input("\n" + text + "\n" + "\n".join(f"  {i}. {o}" for i, o in enumerate(options, 1)) + "\nNumber: ").strip()
        return options[int(answer) - 1] if answer.isdigit() and 0 < int(answer) <= len(options) else None

    def tell(self, text, error=False):
        self.close()
        if self.gui:
            self.zenity("--error" if error else "--info", "--no-markup", f"--text={text}")
        else:
            print(f"\n{text}", file=sys.stderr if error else sys.stdout, flush=True)

    def password(self):
        if self.gui:
            r = self.zenity("--password")
            return r.stdout.rstrip("\n") if r.returncode == 0 else None
        import getpass
        return getpass.getpass("Your Deck password: ")

    def progress(self, percent, text):
        if not self.gui:
            if percent // 10 != self.said:  # a line for every tenth
                self.said = percent // 10
                print(f"{percent:3}%  {text}", flush=True)
            return
        if not self.bar:
            self.bar = subprocess.Popen(["zenity", "--progress", "--title=PC Portal", "--width=520", "--auto-close", "--text=Starting"], stdin=subprocess.PIPE, text=True)
        try:
            self.bar.stdin.write(f"{min(percent, 99)}\n# {text}\n")
            self.bar.stdin.flush()
        except OSError:
            raise Stop("Stopped. Nothing was changed.") from None

    def close(self):
        if self.bar:
            try:
                self.bar.stdin.close()
            except OSError:
                pass
            self.bar.terminate()
            self.bar.wait()
            self.bar = None


def clean_env():
    return {k: v for k, v in os.environ.items() if k not in ("LD_PRELOAD", "LD_LIBRARY_PATH")}


def version():
    try:
        return re.search(r'"version": *"([\d.]+)"', (APP / "resources/app/package.json").read_text())[1]
    except (OSError, TypeError):
        return None


def running():
    """pc-portal.sh holds this lock for as long as the app runs."""
    if not (CONFIG / "lock").exists():
        return False
    with open(CONFIG / "lock", "a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
    return False


def check():
    if os.geteuid() == 0:
        raise Stop("Please start this without sudo. It installs into your own home folder.")
    if platform.machine() != "x86_64":
        raise Stop("PC Portal needs a Steam Deck or another x86-64 Linux device.")
    if running():
        raise Stop("PC Portal is open. Close it first, then start this again.")


def fetch(name):
    with urllib.request.urlopen(RELEASE + name, timeout=30) as r:
        return r.read(1 << 20).decode()


def download(name, digest, file, window):
    done = 0
    hasher = hashlib.sha256()
    with urllib.request.urlopen(RELEASE + name, timeout=30) as r, open(file, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        shown = -1
        while block := r.read(1 << 18):
            f.write(block)
            hasher.update(block)
            done += len(block)
            percent = 1 + (done * 69 // total if total else 0)
            if percent != shown:
                shown = percent
                window.progress(percent, f"Downloading PC Portal, {done >> 20} of {total >> 20} MB")
    if hasher.hexdigest() != digest:
        raise Stop("The download was damaged. Please try again.")


def unpack(archive, folder):
    with tarfile.open(archive, "r:gz") as tar:
        for m in tar:
            if not (m.name == "pc-portal" or m.name.startswith("pc-portal/")):
                raise Stop("The download has unexpected files in it. Nothing was changed.")
            tar.extract(m, folder, filter="data")
    if not os.access(folder / "pc-portal/pc-portal.sh", os.X_OK):
        raise Stop("The download is not complete. Nothing was changed.")


def put_in_place(new):
    """The old version stays until the new one is where it belongs."""
    old = APP.with_name("pc-portal.old")
    shutil.rmtree(old, ignore_errors=True)
    if APP.exists():
        APP.rename(old)
    try:
        new.rename(APP)
    except OSError:
        if old.exists():
            old.rename(APP)
        raise
    for name in ("old", "next", "previous", "bad"):
        shutil.rmtree(APP.with_name(f"pc-portal.{name}"), ignore_errors=True)


def menu_entry():
    ENTRY.parent.mkdir(parents=True, exist_ok=True)
    ENTRY.write_text(f'[Desktop Entry]\nType=Application\nName=PC Portal\nComment=Play your PC on this Deck\nExec="{APP}/pc-portal.sh"\n'
                     f"Icon={APP}/art/icon.png\nCategories=Game;\nTerminal=false\n")
    ENTRY.chmod(0o755)


def steam_ids():
    """{user folder: our app id there}, read from Steam's list of added games."""
    found = {}
    for file in STEAM.glob("userdata/*/config/shortcuts.vdf"):
        data = file.read_bytes()
        at = data.find(str(APP / "pc-portal.sh").encode())
        before = data.rfind(b"\x02appid\x00", 0, at) if at >= 0 else -1
        if before >= 0:
            found[file.parent] = struct.unpack("<I", data[before + 7:before + 11])[0]
    return found


def add_to_steam():
    """True when PC Portal is in Steam with its pictures."""
    if not steam_ids():
        if not shutil.which("steam"):
            return False
        Path("/tmp/addnonsteamgamefile").touch()  # Steam asks for this, so that web pages cannot add games
        subprocess.Popen(["steam", "steam://addnonsteamgame/" + urllib.parse.quote(str(ENTRY), safe="")], env=clean_env(),
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        for _ in range(int(os.environ.get("PCP_STEAM_WAIT", "60"))):
            if steam_ids():
                break
            time.sleep(1)
    ids = steam_ids()
    for folder, app in ids.items():
        (folder / "grid").mkdir(exist_ok=True)
        for name, suffix in ART.items():
            shutil.copyfile(APP / f"art/{name}.png", folder / f"grid/{app}{suffix}.png")
    return bool(ids)


def get_engine(window):
    """The streaming part. A broken connection is tried again and goes on where it stopped. Returns why it is missing, or None."""
    said = ""
    for attempt in range(3):
        if attempt:
            time.sleep(3)
        with subprocess.Popen([sys.executable, str(APP / "resources/app/updater.py"), "engine"], env={"DISPLAY": ":0", **clean_env()},
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True) as p:
            for line in p.stdout:
                said = line.strip()
                percent = re.fullmatch(r"Downloading, (\d+)%", said)
                if percent:
                    window.progress(75 + int(percent[1]) // 5, f"Downloading the streaming part, {percent[1]}%")
        if (CONFIG / "engine/pc-portal-engine").exists():
            return None
    return said or "no reason given"


def install(window):
    check()
    if shutil.disk_usage(HOME).free < NEEDED:
        raise Stop(f"There is not enough free space. PC Portal needs about {NEEDED >> 20} MB while it installs.")
    window.progress(1, "Looking for the newest version")
    found = PACKAGE.search(fetch("SHA256SUMS"))
    if not found:
        raise Stop("No release was found. Please try again later.")
    with tempfile.TemporaryDirectory(dir=HOME, prefix=".pc-portal-") as tmp:
        tmp = Path(tmp)
        download(found[2], found[1], tmp / "package.tar.gz", window)
        window.progress(72, "Unpacking")
        unpack(tmp / "package.tar.gz", tmp)
        put_in_place(tmp / "pc-portal")
    menu_entry()
    window.progress(75, "Getting the streaming part")
    CONFIG.mkdir(parents=True, exist_ok=True)
    missing = get_engine(window)
    window.progress(95, "Adding PC Portal to Steam")
    in_steam = add_to_steam()
    window.close()
    steam = ("PC Portal is in your Steam library, under Non-Steam." if in_steam else
             "One thing is left: in Steam choose Games, Add a Non-Steam Game, tick PC Portal and press Add.")
    window.tell(f"PC Portal {version()} is installed.\n\n{steam} Return to Gaming Mode and open it there. It walks you through the rest.\n\n"
                + (f"The streaming part is not here yet ({missing}). PC Portal gets it when you open it.\n\n" if missing else "") +
                "Before that, on your PC: install Sunshine from app.lizardbyte.dev and give it a user name and password.")


def uninstall(window, keep):
    check()
    if not window.ask("Remove PC Portal from this Deck?\n\nYour games and your PC are not touched.", "Remove", "Keep it"):
        return
    if not keep and not window.silent:
        keep = not window.ask("Delete your settings and the pairing with your PC too?", "Delete them", "Keep them")
    if OUR_TAILSCALE.exists() and not window.silent and window.ask("PC Portal added Tailscale to this Deck. Remove that too? It needs your Deck password.", "Remove", "Keep it"):
        r = subprocess.run([sys.executable, str(APP / "resources/app/tailscale_setup.py"), "remove"], input=(window.password() or "") + "\n", capture_output=True, text=True, env=clean_env(), check=False)
        if '"ok": true' not in r.stdout:
            raise Stop("Tailscale could not be removed. Was the password right? Nothing else was changed.")
    for folder in (APP, *(APP.with_name(f"pc-portal.{n}") for n in ("old", "next", "previous", "bad", "tmp"))):
        shutil.rmtree(folder, ignore_errors=True)
    if not keep:
        shutil.rmtree(CONFIG, ignore_errors=True)
    ENTRY.unlink(missing_ok=True)
    in_steam = steam_ids()
    for folder, app in in_steam.items():
        for suffix in ART.values():
            (folder / f"grid/{app}{suffix}.png").unlink(missing_ok=True)
    window.tell("PC Portal is removed." + ("\n\nSteam still shows its entry. Select it there, press the gear, Manage, Remove non-Steam game." if in_steam else ""))


def main():
    args = sys.argv[1:]
    window = Window("--yes" in args)
    try:
        if "--uninstall" in args:
            return uninstall(window, "--keep-settings" in args)
        have = version()
        if have and not window.silent:
            what = window.choose(f"PC Portal {have} is on this Deck. What should happen?", ["Update or repair it", "Remove it"])
            if what == "Remove it":
                return uninstall(window, False)
            if not what:
                return None
        elif not window.ask("This installs PC Portal, which plays your PC's games on this Deck.\n\n"
                            "It downloads about 200 MB into your home folder and adds itself to Steam. It needs no password, and your other games are not touched.", "Install", "Not now"):
            return None
        return install(window)
    except Stop as e:
        window.tell(str(e), error=True)
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        window.tell("The download did not work. Check your internet connection and start this again.", error=True)
    except (EOFError, KeyboardInterrupt):
        print("\nStopped.")
    except Exception as e:  # never just vanish
        window.tell(f"Something went wrong: {e}", error=True)
    finally:
        window.close()
    return 1


if __name__ == "__main__":
    sys.exit(main())
