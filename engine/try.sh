#!/bin/bash
# Start the built engine in a clean debian:trixie with only what the Deck itself provides. /out = result of build.sh.
set -uo pipefail
echo force-unsafe-io > /etc/dpkg/dpkg.cfg.d/fast
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends xvfb libgl1 libegl1 libopengl0 libva2 libva-drm2 libva-x11-2 libvulkan1 libdrm2 libgbm1 \
  libx11-6 libx11-xcb1 libxcb1 libwayland-client0 libwayland-cursor0 libwayland-egl1 libasound2t64 libpulse0 libstdc++6 >/dev/null
E=/out/engine/pc-portal-engine
export XDG_CONFIG_HOME=/tmp/config HOME=/tmp
Xvfb :9 -screen 0 1280x800x24 >/dev/null 2>&1 & export DISPLAY=:9; sleep 2
fail() { echo "FAILED: $1"; cat /tmp/out /tmp/err; exit 1; }
timeout 30 "$E" >/tmp/out 2>/tmp/err; [ $? = 2 ] || fail "without a command it should leave with 2"
timeout 90 "$E" stream 127.0.0.1 Desktop >/tmp/out 2>/tmp/err; code=$?
grep -q '"event":"searching"' /tmp/out && grep -q '"event":"failed"' /tmp/out && [ "$code" = 1 ] || fail "stream without a PC ($code)"
timeout 90 "$E" pair 127.0.0.1 --pin 1234 >/tmp/out 2>/tmp/err; code=$?
grep -q '"event":"failed"' /tmp/out && [ "$code" = 1 ] || fail "pair without a PC ($code)"
grep -q "certificate" "/tmp/config/Moonlight Game Streaming Project/Moonlight.conf" || fail "no identity where the app looks for it"
echo "ENGINE WORKS"
