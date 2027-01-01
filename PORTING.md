# Porting PC Portal to other devices

Keep this list current: what is tied to the Steam Deck, and where it lives. New Deck-only code goes into `app/platform.js`.

| What | Where | Needed elsewhere |
| --- | --- | --- |
| On-screen keyboard (Steam's) | `app/platform.js` | The device's own keyboard |
| Menu over the stream (gamescope overlay, `xprop`) | `app/menu.js` | A layer of that system, or drawn by the engine |
| Menu buttons while a game has the controller (evdev) | `app/pad.py` | That system's input API |
| Battery, Wi-Fi band, router, MAC addresses (`/proc`, `/sys`) | `app/system.js` | The same facts from that system |
| Screen size and finer picture (1280x800 to 1680x1050) | `app/plan.js`, `FINER` | One line for each screen shape |
| Tailscale with a systemd service and sudo | `app/tailscale_setup.py` | Tailscale's own app |
| Start, restart and updates (bash, `~/pc-portal`) | `app/pc-portal.sh`, `app/updater.py` | The app store or package of that system |
| Installer and Steam entry | `install/` | Not needed in a store |
| Engine, built for x86-64 Linux | `engine/` | Moonlight for that system, same JSON steps |

Already general: `app/core.js` (all logic), `app/plan.js`, `app/ui/` (one page at 1280x800, buttons through the Gamepad API), the
helper in `nas/`, and everything on the PC.
