#!/usr/bin/env python3
"""Watches the controllers for the menu combo while a stream runs: pad.py [start+select | l3+r3 | select+r1]

stdout, one word per line: open, then up down left right a b, and close when the combo is pressed again.
stdin, one word per line: free (give the controller back), quit, stats, mouse (press Moonlight's own combos).
Ends when stdin closes. While the menu is open the controller is grabbed, so the game gets nothing.
"""
import fcntl
import glob
import os
import select
import struct
import sys
import time

EVENT = struct.Struct("llHHi")
SYN, KEY, ABS = 0, 1, 3
A, B, X, L1, R1, SELECT, START, L3, R3 = 304, 305, 307, 310, 311, 314, 315, 317, 318
COMBOS = {"start+select": {START, SELECT}, "l3+r3": {L3, R3}, "select+r1": {SELECT, R1}}
EVIOCGRAB = 0x40044590
STICKS = {0: ("left", "right"), 1: ("up", "down"), 16: ("left", "right"), 17: ("up", "down")}
NAMES = {A: "a", B: "b"}


class Menu:
    """What the events mean. No devices here, so it can be tested. feed() returns a word to print, or None."""

    combo = COMBOS["start+select"]

    def __init__(self):
        self.held = set()
        self.axes = {}
        self.open = False

    def feed(self, kind, code, value, span=32767):
        if kind == KEY:
            (self.held.add if value else self.held.discard)(code)
            if value == 1 and code in self.combo and self.held == self.combo:
                self.open = not self.open
                return "open" if self.open else "close"
            if value == 1 and self.open:
                return NAMES.get(code)
        elif kind == ABS and code in STICKS:
            now = 0 if abs(value) < span * 0.6 else (1 if value > 0 else -1)
            before, self.axes[code] = self.axes.get(code, 0), now
            if self.open and now and now != before:
                return STICKS[code][now > 0]
        return None


class Pad:
    def __init__(self, path):
        self.path = path
        self.fd = os.open(path, os.O_RDWR | os.O_NONBLOCK)
        self.grabbed = False
        self.menu = Menu()
        self.spans = {}
        keys = bytearray(96)
        fcntl.ioctl(self.fd, 0x80004520 | (len(keys) << 16) | KEY, keys)
        if not all(keys[k // 8] >> (k % 8) & 1 for k in (A, START, SELECT)):
            os.close(self.fd)
            raise OSError("not a gamepad")
        for axis in range(6):
            info = bytearray(24)
            try:
                fcntl.ioctl(self.fd, 0x80184540 + axis, info)
                self.spans[axis] = struct.unpack("6i", info)[2] or 1
            except OSError:
                pass

    def send(self, *events):
        """Make the controller say something to everyone who listens to it."""
        for kind, code, value in (*events, (SYN, 0, 0)):
            os.write(self.fd, EVENT.pack(0, 0, kind, code, value))

    def grab(self, on):
        if on == self.grabbed:
            return
        if on:  # let go of everything first, or the game keeps seeing a held button or a pushed stick
            keys = bytearray(96)
            fcntl.ioctl(self.fd, 0x80004518 | (len(keys) << 16), keys)
            down = [k for k in range(len(keys) * 8) if keys[k // 8] >> (k % 8) & 1]
            self.send(*((KEY, k, 0) for k in down), *((ABS, a, 0) for a in (0, 1, 2, 3, 4, 5, 16, 17) if a > 5 or a in self.spans))
        fcntl.ioctl(self.fd, EVIOCGRAB, int(on))
        self.grabbed = on
        self.forget()

    def forget(self):
        """Skip what is waiting to be read: our own events, or ones from before the menu opened."""
        try:
            while os.read(self.fd, EVENT.size * 64):
                pass
        except BlockingIOError:
            pass
        self.menu.held.clear()
        self.menu.axes.clear()


def find(pads):
    for path in glob.glob("/dev/input/event*"):
        if path not in pads:
            try:
                pads[path] = Pad(path)
            except OSError:
                pass  # no permission, or not a gamepad


def combo(pad, keys, hold=0.08):
    pad.send(*((KEY, k, 1) for k in keys))
    time.sleep(hold)
    pad.send(*((KEY, k, 0) for k in keys))
    pad.forget()


def main():
    # Steam can show one controller as two devices. The one that opened the menu steers it, the others stay silent.
    pads, last, scanned = {}, None, 0.0
    opened = False
    out = lambda word: print(word, flush=True)
    os.set_blocking(0, False)
    while True:
        if time.monotonic() - scanned > 3:  # a controller may be plugged in later
            find(pads)
            scanned = time.monotonic()
        ready, _, _ = select.select([0, *(p.fd for p in pads.values())], [], [], 3)
        if 0 in ready:
            text = os.read(0, 4096).decode()
            if not text:
                return
            for word in text.split():
                last = last if last and last.path in pads else next(iter(pads.values()), None)
                for p in pads.values():
                    p.menu.open = False
                    p.grab(False)
                opened = False
                if not last:
                    continue
                time.sleep(0.05)
                if word == "quit":
                    combo(last, (START, SELECT, L1, R1))
                elif word == "stats":
                    combo(last, (SELECT, L1, R1, X))
                elif word == "mouse":
                    combo(last, (START,), 0.85)
        for pad in [p for p in pads.values() if p.fd in ready]:
            try:
                data = os.read(pad.fd, EVENT.size * 64)
            except OSError:  # unplugged
                os.close(pad.fd)
                del pads[pad.path]
                if opened and pad is last:
                    out("close")
                continue
            if opened and pad is not last:
                continue
            for _, _, kind, code, value in EVENT.iter_unpack(data):
                word = pad.menu.feed(kind, code, value, 1 if code > 5 else pad.spans.get(code, 32767))
                if word == "open":
                    last, opened = pad, True
                    for p in pads.values():
                        p.grab(True)
                if word:
                    out(word)
                if word == "open":
                    break


if __name__ == "__main__":
    Menu.combo = COMBOS.get(sys.argv[1] if len(sys.argv) > 1 else "", Menu.combo)
    try:
        main()
    except (BrokenPipeError, KeyboardInterrupt):
        sys.exit(0)
