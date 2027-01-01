# PC Portal

![PC Portal](docs/logo.png)

Play your PC on the Steam Deck, at home and away. The streaming is done by an engine built from
[Moonlight](https://github.com/moonlight-stream/moonlight-qt), which the app downloads by itself: nothing else to install.
The PC needs [Sunshine](https://github.com/LizardByte/Sunshine). A small helper runs on the NAS.

## Install on the Deck

Take `pc-portal-<version>-linux-x64.tar.gz` from the latest release:

    tar -xzf pc-portal-<version>-linux-x64.tar.gz -C /home/deck

In Desktop Mode, Steam: Add a Non-Steam Game, then set

- Target: `"/home/deck/pc-portal/pc-portal.sh"`
- Start in: `"/home/deck/pc-portal/"`
- Launch options: empty. Compatibility tool: none.
- Controller layout: a Gamepad template.

Always start `pc-portal.sh`, not the `pc-portal` binary: the script updates the app and puts Tailscale back after a crash.

## Settings

`~/.config/pc-portal/settings.json`, or the Settings page (except `routerMac`):

    {"pcHost": "192.0.2.10", "pcMac": "02:00:00:00:00:10", "nasHome": "192.0.2.5",
     "nasAway": "192.0.2.105", "routerMac": "02:00:00:00:00:01", "location": "auto"}

`routerMac` is your home router's. Without it, "home" means the NAS helper answers at `nasHome`.

## Menu while playing

View + Menu (can be changed in Settings) opens a menu over the stream: picture, stats, stick as mouse, disconnect, close game. The
controller is taken from the game while it is open. It is a second process (`menu.js`, `pad.py`) that draws a gamescope
overlay on display `:0`, so it only exists in gaming mode and needs `python3` and `xprop`, which SteamOS has.

## Updates

While the app runs, `updater.py` fetches the `dist` branch over HTTPS, checks its SHA-256 and stages a newer version in `pc-portal.next`.
The next start swaps it in and keeps the old one in `pc-portal.previous`. A new version that crashes within
15 seconds, or shows no window within 30, is replaced by the old one and listed in `bad_versions`.
`update.log` says why an update was skipped.

## The engine

`engine/` turns a Moonlight source tree into a program without windows of its own: `patch.py` applies the changes and stops
when Moonlight changed a place they rely on, `headless.h` prints one JSON line per connection step, `build.sh` builds it in
`debian:trixie`, `try.sh` starts the result in a clean container. The Engine workflow does this every week for the newest
Moonlight release and puts the download on the `engine` branch. The app gets it on its first start, later ones with
Settings, Moonlight engine. It lives in `~/.config/pc-portal/engine`, the one before in `engine.previous`.
A pairing made with the Moonlight Flatpak is taken over.

## Shut down PC

Add an application named `PC Portal Shut Down` in Sunshine with the command
`C:\Windows\System32\shutdown.exe /s /t 0`. The app hides it from the games and uses it for the button.

## NAS helper

The Rescan button sends `POST /rescan`, and the helper only remembers the time. A script of your own that knows the PC reads
it with `GET /rescan`, updates Sunshine's list and writes `library/rescan.json`:
`{"asked": <that time>, "done": true, "added": [], "removed": []}`, or a `note` to show instead.

Unpack `pc-portal-nas-helper-<version>.tar.gz` on the NAS, copy `.env.example` to `.env`, fill it in and run
`docker compose up -d`. It listens on the two addresses given, port 47900.

Optional: a `library` folder beside `compose.yaml` gives games a background, a title logo and launchers. Pictures are
named `<16 hex digits>.jpg` or `<number>.png`. Apps with the same `title` share one tile, and the app asks which one to start:

    {"games": {"Name in Sunshine (Launcher A)": {"title": "Name", "variant": "Launcher A", "pad": "full",
               "hero": "0123456789abcdef.jpg", "logo": "123.png"}}}

`pad` is `full`, `partial` or `mouse`.

Away from home the NAS must advertise, and have approved, a /32 route to the PC
(a /32 does not clash with other houses that use the same subnet).

## Releases

Every push to `main` that passes the tests publishes `v1.1.<run number>`. Pushes that only change `.md` files do
nothing. The Electron version and its SHA-256 are in `electron.version`.

## Tests

    node --test --test-concurrency=1 test/app.test.js
    python3 -m unittest discover -s test
    ./fetch-electron.sh && unzip -q dev/electron.zip -d dev/dist && test/e2e.sh   # real Electron, fake gamepad
    ./build.sh && node test/smoke.js

## Licences

The files in `engine/` change Moonlight and are, like the engine itself, under the GPL-3.0 (`engine/LICENSE`).
Electron is MIT; its licences ship in the package. The Jersey 10 font is under the SIL Open Font License.
The pictures in `art/` and everything drawn in the app were made for it (`art/make.sh`).
