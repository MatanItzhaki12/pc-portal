#!/bin/bash
# Run the end to end test without a display. Needs Electron in dev/dist (or ELECTRON=path);
# libraries missing on the machine can be unpacked under dev/root.
cd "$(dirname "$0")/.."
export LD_LIBRARY_PATH="$PWD/dev/root/usr/lib/x86_64-linux-gnu"
exec timeout 200 "${ELECTRON:-dev/dist/electron}" --no-sandbox --disable-gpu --ozone-platform=headless \
  --ozone-override-screen-size=1280,800 --force-device-scale-factor=1 test/e2e.js
