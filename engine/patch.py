#!/usr/bin/env python3
"""Turn a Moonlight source tree into PC Portal's windowless engine. Stops when Moonlight changed a place we rely on."""
import pathlib, re, shutil, sys

src = pathlib.Path(sys.argv[1]) / "app"


def edit(name, *pairs):
    p = src / name
    s = p.read_text()
    for a, b in pairs:
        if s.count(a) != 1:
            sys.exit(f"{name}: expected once, found {s.count(a)} times: {a[:80]}")
        s = s.replace(a, b)
    p.write_text(s)


shutil.copy(pathlib.Path(__file__).with_name("headless.h"), src / "headless.h")
main = (src / "main.cpp").read_text()
# Each command that had a Moonlight page now talks over stdout.
for kind, call in (("CliStartStream", "stream"), ("CliQuitStream", "quit"), ("CliPair", "pair")):
    main, n = re.subn(r'(new %s::Launcher\([^;]*;\s*)engine\.rootContext\(\)->setContextProperty\("launcher", launcher\);' % kind,
                      r'\1Headless::%s(launcher, new ComputerManager(StreamingPreferences::get()));\n            hasGUI = false;' % call, main)
    if n != 1:
        sys.exit(f"main.cpp: {kind} found {n} times")
(src / "main.cpp").write_text(main)
edit("main.cpp",
     ("int main(int argc, char *argv[])\n{", '#include "headless.h"\n\nint main(int argc, char *argv[])\n{'),
     # Started without a command there is nothing to show.
     ('        initialView = "qrc:/gui/PcView.qml";\n', '        fprintf(stderr, "This is the engine of PC Portal. Start PC Portal instead.\\n");\n        return 2;\n'),
     ('SDL_SetHint(SDL_HINT_AUDIO_DEVICE_APP_NAME, "Moonlight")', 'SDL_SetHint(SDL_HINT_AUDIO_DEVICE_APP_NAME, "PC Portal")'),
     ('SDL_SetHint(SDL_HINT_APP_NAME, "Moonlight")', 'SDL_SetHint(SDL_HINT_APP_NAME, "PC Portal")'),
     ('qputenv("SDL_VIDEO_X11_WMCLASS", "com.moonlight_stream.Moonlight")', 'qputenv("SDL_VIDEO_X11_WMCLASS", "pc-portal")'))
edit("streaming/session.cpp", ('QString(m_Computer->name + " - Moonlight")', 'QString("PC Portal")'))
print("patched")
