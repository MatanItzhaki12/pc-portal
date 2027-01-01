#!/usr/bin/env python3
"""PC Portal's installer for the Steam Deck. Double-click "Install PC Portal" in Desktop Mode, or run it in a terminal.

  pc-portal-installer.py               install, or ask what to do when it is there already
  pc-portal-installer.py --yes         install or repair without questions
  pc-portal-installer.py --uninstall   remove it (add --yes for no questions, --keep-settings to keep those)

Takes the newest release from GitHub, checks its SHA-256, and adds PC Portal to Steam with its pictures. Needs no root.
"""
import base64
import fcntl
import hashlib
import os
import platform
import queue
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import threading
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
ASSETS = {}  # build.sh puts the pictures and the font here, so that this stays one file
ICON = HOME / ".local/share/icons/hicolor/256x256/apps/pc-portal.png"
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

    def finished(self, text):
        self.tell(text)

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


def asset(name):
    """A picture or the font: inside this file once it is built, from the source folders before that."""
    if name in ASSETS:
        return base64.b64decode(ASSETS[name])
    root = Path(__file__).resolve().parent.parent
    return next(f for f in (root / "art" / name, root / "app/ui/fonts" / name) if f.exists()).read_bytes()


class PixelWindow:
    """The same questions as Window, in one window that looks like PC Portal. The installer runs in a thread of its own
    and waits here for answers; only the main thread draws."""

    silent = False
    gui = True
    W, H = 960, 600
    WHITE, DIM, INK, PANEL, BLUE, ORANGE = "#f4f7ff", "#9fb0cf", "#07090f", "#1b2338", "#2ea8ff", "#ff8a1f"

    def __init__(self):
        import tkinter
        self.tk = tkinter
        self.fonts = tempfile.TemporaryDirectory()
        folder = Path(self.fonts.name)
        (folder / "jersey.ttf").write_bytes(asset("jersey10.ttf"))
        (folder / "fonts.conf").write_text(f'<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include>'
                                           f"<dir>{folder}</dir><cachedir>{folder}/cache</cachedir></fontconfig>")
        before = os.environ.get("FONTCONFIG_FILE")
        os.environ["FONTCONFIG_FILE"] = str(folder / "fonts.conf")
        try:
            self.root = tkinter.Tk(className="pc-portal-installer")
            self.root.title("PC Portal")
            self.root.geometry(f"{self.W}x{self.H}")
            self.root.resizable(False, False)
            self.c = tkinter.Canvas(self.root, width=self.W, height=self.H, highlightthickness=0, bg=self.INK)
            self.c.pack()
            strip = tkinter.PhotoImage(data=base64.b64encode(asset("installer-scene.png")))
            self.frames = []
            for i in range(8):
                part = tkinter.PhotoImage()
                part.tk.call(part, "copy", strip, "-from", 0, i * 200, 320, i * 200 + 200)
                self.frames.append(part.zoom(3))
            self.card = tkinter.PhotoImage(data=base64.b64encode(asset("tall.png"))).subsample(5)
            self.icon = tkinter.PhotoImage(data=base64.b64encode(asset("installer-portal.png")))
            self.root.iconphoto(True, self.icon)
            self.back = self.c.create_image(0, 0, anchor="nw", image=self.frames[0])
            self.text("", 1, 20)  # loads the font while it can be found
        finally:
            if before is None:
                os.environ.pop("FONTCONFIG_FILE")
            else:
                os.environ["FONTCONFIG_FILE"] = before
        self.todo = queue.Queue()
        self.gone = False
        self.tick = 0
        self.at = 0
        self.buttons = []
        self.typed = None
        self.bar = None
        self.root.protocol("WM_DELETE_WINDOW", self.leave)
        self.root.bind("<Key>", self.key)

    # ---- drawing ----

    def text(self, words, y, size, colour=None, x=48, width=540, tag="page", anchor="nw"):
        for d, c in ((3, self.INK), (0, colour or self.WHITE)):
            item = self.c.create_text(x + d, y + d, anchor=anchor, text=words, width=width, fill=c, font=("Jersey 10", -size), tags=tag)
        return item

    def page(self, title, words, options, entry=False):
        self.c.delete("page", "bar")
        self.bar = None
        y = self.c.bbox(self.text(title, 44, 60 if len(title) < 22 else 44))[3] + 18
        for part in words.split("\n\n"):
            y = self.c.bbox(self.text(part, y, 30, self.DIM))[3] + 16
        self.typed = "" if entry else None
        if entry:
            self.c.create_rectangle(48, y, 560, y + 56, fill=self.INK, outline=self.BLUE, width=4, tags="page")
            self.c.create_text(64, y + 28, anchor="w", text="", fill=self.WHITE, font=("Jersey 10", -34), tags=("page", "typed"))
        self.options = options
        self.at = 0
        self.draw_buttons()

    def draw_buttons(self):
        self.c.delete("button")
        self.buttons = []
        x = 48
        for i, label in enumerate(self.options):
            on = i == self.at
            probe = self.c.create_text(0, -100, text=label, font=("Jersey 10", -34), tags="button")
            box = self.c.bbox(probe)
            w = box[2] - box[0] + 48
            y = 510
            if on:
                self.c.create_rectangle(x - 6, y - 6, x + w + 6, y + 62, fill=self.WHITE, width=0, tags=("page", "button"))
            self.c.create_rectangle(x, y, x + w, y + 56, fill=self.BLUE if on else self.PANEL, width=0, tags=("page", "button"))
            self.c.create_rectangle(x, y + 50, x + w, y + 56, fill="#0c3a78" if on else self.INK, width=0, tags=("page", "button"))
            self.c.create_text(x + w / 2, y + 25, text=label, fill=self.INK if on else self.WHITE, font=("Jersey 10", -34), tags=("page", "button"))
            self.buttons.append((x, x + w))
            x += w + 20
        self.c.tag_raise("button")
        self.c.bind("<Button-1>", self.click)

    def draw_bar(self, percent, words):
        if not self.bar:
            self.page("Installing", "", [])
            self.bar = True
        self.c.delete("bar")
        self.text(words, 128, 30, self.DIM, tag="bar")
        for i in range(20):  # from the PC's orange to the Deck's blue
            lit = percent >= (i + 1) * 5 or (percent >= i * 5 and self.tick % 4 < 2)
            self.c.create_rectangle(48 + i * 26, 520, 70 + i * 26, 548, fill=(self.ORANGE if i < 10 else self.BLUE) if lit else self.PANEL, width=0, tags="bar")
        if percent >= 95:  # a place in the library
            for i in range(4):
                x = 48 + i * 132
                self.c.create_rectangle(x, 250, x + 120, 430, fill=self.PANEL, width=0, tags="bar")
                self.c.create_rectangle(x, 424, x + 120, 430, fill=self.INK, width=0, tags="bar")
            self.drop = min(getattr(self, "drop", 0) + 0.12, 1)
            self.c.create_image(180, -180 + 430 * (1 - (1 - self.drop) ** 3), anchor="nw", image=self.card, tags="bar")
        self.last = percent, words

    def step(self):
        self.tick += 1
        self.c.itemconfigure(self.back, image=self.frames[self.tick % 8])
        if self.bar and self.tick % 2 == 0:
            self.draw_bar(*self.last)
        try:
            while True:
                work = self.todo.get_nowait()
                if work is None:
                    return self.root.destroy()
                work()
        except queue.Empty:
            pass
        self.root.after(66, self.step)
        return None

    # ---- mouse, touch and keys ----

    def click(self, e):
        for i, (a, b) in enumerate(self.buttons):
            if a <= e.x <= b and 504 <= e.y <= 572:
                self.pick(i)

    def key(self, e):
        if self.typed is not None and (len(e.char) == 1 and e.char.isprintable() or e.keysym == "BackSpace"):
            self.typed = self.typed[:-1] if e.keysym == "BackSpace" else self.typed + e.char
            self.c.itemconfigure("typed", text="*" * len(self.typed))
        elif self.buttons and e.keysym in ("Left", "Right", "Tab"):
            self.at = (self.at + (-1 if e.keysym == "Left" else 1)) % len(self.buttons)
            self.draw_buttons()
        elif self.buttons and e.keysym in ("Return", "KP_Enter", "space"):
            self.pick(self.at)

    def pick(self, i):
        if self.buttons:
            self.buttons = []
            self.answer.put(i)

    def leave(self):
        self.gone = True
        if hasattr(self, "answer"):
            self.answer.put(None)
        self.root.withdraw()

    # ---- what the installer calls, from its own thread ----

    def question(self, title, words, options, entry=False):
        if self.gone:
            return None
        self.answer = queue.Queue()
        self.todo.put(lambda: self.page(title, words, options, entry))
        return self.answer.get()

    def ask(self, text, yes, no):
        title, _, rest = text.partition("\n\n")
        return self.question("PC Portal", text, [yes, no]) == 0 if len(title) > 44 else self.question(title, rest, [yes, no]) == 0

    def choose(self, text, options):
        i = self.question("PC Portal", text, options)
        return None if i is None else options[i]

    def tell(self, text, error=False):
        title, _, rest = text.partition("\n\n")
        if error or len(title) > 44:
            title, rest = "That did not work" if error else "PC Portal", text
        self.question(title, rest, ["OK"])

    def finished(self, text):
        """The last page can go straight back to Gaming Mode."""
        title, _, rest = text.partition("\n\n")
        back = shutil.which("steamos-session-select")
        if self.question(title, rest, ["Return to Gaming Mode", "Stay here"] if back else ["OK"]) == 0 and back:
            subprocess.Popen([back, "gamescope"], env=clean_env(), start_new_session=True)

    def password(self):
        i = self.question("Your root password", "The sudo password you set in Desktop Mode, not your Steam one. It is used once and not kept.\n\nSTEAM + X opens the keyboard.", ["Log in", "Back"], entry=True)
        return self.typed if i == 0 else None

    def progress(self, percent, text):
        if self.gone:
            raise Stop("Stopped.")
        self.todo.put(lambda: self.draw_bar(min(percent, 99), text))

    def close(self):
        pass

    def run(self, work):
        """Draws until work, in its own thread, is done. Returns its result."""
        result = []
        def job():
            try:
                result.append(work())
            finally:
                self.todo.put(None)
        threading.Thread(target=job, daemon=True).start()
        self.step()
        self.root.mainloop()
        return result[0] if result else 1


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
    ICON.parent.mkdir(parents=True, exist_ok=True)
    ICON.write_bytes(asset("installer-portal.png"))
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
    if window.gui:
        time.sleep(1.5)  # long enough to see it land in the library
    steam = ("PC Portal is in your Steam library, under Non-Steam." if in_steam else
             "One thing is left: in Steam choose Games, Add a Non-Steam Game, tick PC Portal and press Add.")
    window.finished(f"PC Portal {version()} is installed.\n\n{steam} Return to Gaming Mode and open it there. It walks you through the rest.\n\n"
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
    ICON.unlink(missing_ok=True)
    in_steam = steam_ids()
    for folder, app in in_steam.items():
        for suffix in ART.values():
            (folder / f"grid/{app}{suffix}.png").unlink(missing_ok=True)
    window.tell("PC Portal is removed." + ("\n\nSteam still shows its entry. Select it there, press the gear, Manage, Remove non-Steam game." if in_steam else ""))


def main():
    args = sys.argv[1:]
    if "--yes" not in args and (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        try:
            window = PixelWindow()
        except Exception:  # no tkinter here, or no screen: plain windows or text
            pass
        else:
            return window.run(lambda: steps(window, args))
    return steps(Window("--yes" in args), args)


def steps(window, args):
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
