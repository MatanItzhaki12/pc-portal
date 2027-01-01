#!/bin/bash
# Steam starts this. It swaps in a staged update, runs PC Portal and, however the app ends, puts Tailscale back
# if the app changed it. A new version that does not work is replaced by the previous one.
here="$(dirname "$(readlink -f "$0")")"
dir="${XDG_CONFIG_HOME:-$HOME/.config}/pc-portal"
ts="$PCP_TAILSCALE"
for t in /opt/tailscale/tailscale /usr/bin/tailscale /opt/pc-portal-tailscale/tailscale; do [ -z "$ts" ] && [ -x "$t" ] && ts="$t"; done
app="${PCP_APP:-$here/pc-portal}"
trial_seconds="${PCP_TRIAL_SECONDS:-15}" # a new version must live this long
load_limit="${PCP_LOAD_LIMIT:-30}"       # and show its window within this
mkdir -p "$dir"

# Only one copy, so a second launch cannot pull Tailscale from under the first.
exec 9>"$dir/lock"
flock -n 9 || exit 0

cleanup() {
  [ -f "$dir/tailscale-owned" ] || return 0
  ok=1
  if grep -qx routes "$dir/tailscale-owned"; then env -u LD_PRELOAD -u LD_LIBRARY_PATH timeout 10 "$ts" set --accept-routes=false || ok=0; fi
  if grep -qx down "$dir/tailscale-owned"; then env -u LD_PRELOAD -u LD_LIBRARY_PATH timeout 15 "$ts" down || ok=0; fi
  [ "$ok" = 1 ] && rm -f "$dir/tailscale-owned"
}

version() { sed -n 's/.*"version": *"\([0-9][0-9.]*\)".*/\1/p' "$1/resources/app/package.json" 2>/dev/null; }
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n1)" = "$1" ]; }

# updater.py renames .next into place only when it is complete. If it is still busy, wait for another start.
swap_in() {
  [ -d "$here.next" ] || return 0
  exec 8>"$dir/update.lock"
  if flock -n 8; then
    new="$(version "$here.next")"
    if [ -n "$new" ] && newer "$new" "$(version "$here")" && ! grep -qxF "$new" "$dir/bad_versions" 2>/dev/null; then
      # shortcut: power lost between these two renames needs a manual `mv`; use renameat2 if that ever happens.
      rm -rf "$here.previous"
      mv "$here" "$here.previous" && { mv "$here.next" "$here" || mv "$here.previous" "$here"; }
    else
      rm -rf "$here.next"
    fi
  fi
  exec 8>&-
}

roll_back() {
  version "$here" >>"$dir/bad_versions"
  rm -rf "$here.bad" "$here.next"
  mv "$here" "$here.bad" && { mv "$here.previous" "$here" || mv "$here.bad" "$here"; }
  rm -rf "$here.bad"
  cd "$here" || exit 1
}

child=
stopped=
stop() { stopped=1; [ -n "$child" ] && kill -TERM "$child" 2>/dev/null; }
trap stop TERM INT HUP

# The Steam overlay library upsets Electron. The sandbox cannot start under Steam; the app only loads its own files.
launch() {
  rm -f "$dir/loaded"
  env -u LD_PRELOAD -u LD_LIBRARY_PATH "$app" --no-sandbox --ozone-platform=x11 "$@" 9>&- &
  child=$!
}

# A trapped signal interrupts wait, so wait again for the app's own cleanup.
finish() {
  [ -n "$child" ] || return 0 # already collected during a trial
  wait "$child"; code=$?
  while kill -0 "$child" 2>/dev/null; do wait "$child"; code=$?; done
  child=
}

updater=
start_updater() {
  [ -f "$here/resources/app/updater.py" ] && [ -z "$stopped" ] || return 0
  env -u LD_PRELOAD -u LD_LIBRARY_PATH nice python3 "$here/resources/app/updater.py" >"$dir/update.log" 2>&1 9>&- &
  updater=$!
}

# The first starts of a new version. This script is the old, proven one until the next start.
trial() {
  begun=$SECONDS
  hung=
  while kill -0 "$child" 2>/dev/null; do
    if [ -f "$dir/loaded" ]; then
      if [ $((SECONDS - begun)) -ge "$trial_seconds" ]; then rm -f "$here/unconfirmed"; return 0; fi
    elif [ $((SECONDS - begun)) -ge "$load_limit" ]; then
      hung=1
      kill -TERM "$child" 2>/dev/null
      for _ in $(seq 50); do kill -0 "$child" 2>/dev/null || break; sleep 0.1; done
      kill -KILL "$child" 2>/dev/null
      break
    fi
    sleep 0.2
  done
  finish
  if [ -f "$dir/loaded" ] && { [ -n "$stopped" ] || [ "$code" = 0 ] || [ "$code" = 75 ]; }; then
    rm -f "$here/unconfirmed" # it worked and was closed on purpose
  elif [ -n "$stopped" ] && [ -z "$hung" ] && [ $((SECONDS - begun)) -lt "$trial_seconds" ]; then
    : # closed before it could show anything: try once more next time
  else
    cleanup
    roll_back
    [ -n "$stopped" ] || launch "$@"
  fi
}

main() {
  swap_in
  cd "$here" || exit 1
  on_trial=
  if [ -f "$here/unconfirmed" ] && [ -d "$here.previous" ]; then
    tries="$(cat "$here/unconfirmed")"
    if [ "${tries:-0}" -ge 2 ]; then
      roll_back # started twice and never proved itself
    else
      echo $((tries + 1)) >"$here/unconfirmed"
      on_trial=1
    fi
  fi
  launch "$@"
  [ -n "$on_trial" ] && trial "$@"
  [ -f "$here/unconfirmed" ] || start_updater
  finish
  # Steam counts the game as running while any child lives.
  [ -n "$updater" ] && kill "$updater" 2>/dev/null
  cleanup
  # Settings asked for a restart, so that a waiting update goes in.
  if [ "$code" = 75 ] && [ -z "$stopped" ]; then cd / && exec bash "$here/pc-portal.sh" "$@"; fi
  exit "$code"
}

main "$@"
