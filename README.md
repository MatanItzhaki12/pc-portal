# PC Portal

![PC Portal](docs/logo.png)

Play your PC on the Steam Deck, at home and away. The streaming is done by an engine built from
[Moonlight](https://github.com/moonlight-stream/moonlight-qt), which the app downloads by itself.

You need a Windows PC with [Sunshine](https://github.com/LizardByte/Sunshine) and a Steam Deck. That is all at home.
Optional: [Tailscale](#away-from-home) to play from anywhere, and a [helper](#helper-at-home-optional) on a NAS or another
computer that is always on.

## Install on the Deck

1. On the PC, install [Sunshine](https://app.lizardbyte.dev) and give it a user name and password.
2. On the Deck, hold the power button and choose Switch to Desktop.
3. Download [Install PC Portal](https://github.com/MatanItzhaki12/pc-portal/releases/latest/download/Install.PC.Portal.desktop)
   and double-click it. If the browser added `.download` to its name, remove that first. Choose Execute or Continue if asked.
4. Return to Gaming Mode and open PC Portal in your library, under Non-Steam.

Or in a terminal:

    curl -fsSL https://github.com/MatanItzhaki12/pc-portal/releases/latest/download/pc-portal-installer.py | python3 - --yes

The installer takes the newest release, checks its SHA-256, installs to `~/pc-portal`, and adds PC Portal to Steam with its
pictures. It needs no password. Start it again to repair or remove PC Portal (`--uninstall` in a terminal).

## First start

PC Portal walks you through it: it finds your PC, pairs with it (four digits that you type on Sunshine's PIN page), shows the
games in Sunshine's list, and can set up Tailscale for playing away from home.

Everything can be changed in Settings. It is stored in `~/.config/pc-portal/settings.json`, where only `pcHost` is needed:

| Key | What it is |
| --- | --- |
| `pcHost` | Your PC's address at home. Give the PC a fixed one in your router. |
| `pcMac` | For waking the PC. Found by itself once the PC has answered at home. |
| `pcAway` | Your PC's address in Tailscale, if it has one. |
| `nasHome`, `nasAway` | The helper's address at home and in Tailscale. |
| `routerMac` | Your router, if PC Portal should not find out by itself what "home" is. |
| `location` | `auto`, `home` or `away`. |
| `tailscale` | `auto`, or `off` to never turn it on. |

## Away from home

Tailscale is not part of the download. Settings, Away from home, Set up Tailscale adds it as an extension: it takes the
newest version from Tailscale's own server, checks its SHA-256 and installs it to `/opt/pc-portal-tailscale` with a service
of its own. That needs the Deck's password once, so set one in Desktop Mode first; PC Portal passes it to `sudo` and does not
keep it. Then scan the QR code with your phone to sign in. The same place updates and removes it. If the Deck already has
Tailscale, that one is used and never changed.

Then give the Deck a way to your PC:

- Install Tailscale on the PC too, and enter the PC's Tailscale address in Settings, or
- let a device at home that runs Tailscale advertise a /32 route to the PC (approve it in the admin page).

PC Portal turns Tailscale on when you are away, and back to how it was when it closes.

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

## Games that stay open

Sunshine loses sight of a game that Steam or Epic starts, so it can stay open after you leave it. `host/close.ps1` closes what
still runs from a game's folder. Copy it to `C:\Program Files\PC Portal` and give each application in Sunshine an undo command
(run as administrator):

    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& 'C:\Program Files\PC Portal\close.ps1' -Dir 'D:\Games\Some Game'"

For the Close all games button, add an application `PC Portal Close Games` that runs `close.ps1 -All`, and list the folders in
`games.txt` next to the script. Entries that start with `PC Portal ` are never shown as games.

## Helper at home (optional)

A small Python program for a NAS or another computer that is always on. It adds a speed test, so Auto fits the picture to
your connection, and it wakes the PC while you are away. Unpack `pc-portal-nas-helper-<version>.tar.gz` there, copy
`.env.example` to `.env`, fill it in and run `docker compose up -d`. It listens on the two addresses given, port 47900.
Enter both in Settings, Helper at home.

Optional: a `library` folder beside `compose.yaml` gives games a background, a title logo and launchers. Pictures are
named `<16 hex digits>.jpg` or `<number>.png`. Apps with the same `title` share one tile, and the app asks which one to start:

    {"games": {"Name in Sunshine (Launcher A)": {"title": "Name", "variant": "Launcher A", "pad": "full",
               "hero": "0123456789abcdef.jpg", "logo": "123.png"}}}

`pad` is `full`, `partial` or `mouse`.

The Rescan button sends `POST /rescan`, and the helper only remembers the time. A script of your own that knows the PC can read
it with `GET /rescan`, update Sunshine's list and write `library/rescan.json`:
`{"asked": <that time>, "done": true, "added": [], "removed": []}`, or a `note` to show instead. Without a helper the button
reads Sunshine's list again.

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
