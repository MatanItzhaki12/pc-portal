#!/bin/bash
# art/make.sh CHROME: write the Steam pictures next to this file.
cd "$(dirname "$0")" && for p in tall:600,900 wide:920,432 hero:1920,620 logo:800,240 icon:256,256; do
  "$1" --headless=new --no-sandbox --disable-gpu --hide-scrollbars --allow-file-access-from-files --default-background-color=00000000 --user-data-dir="$(mktemp -d)" \
    --virtual-time-budget=4000 --window-size="${p#*:}" --screenshot="$PWD/${p%%:*}.png" "file://$PWD/make.html#${p%%:*}" 2>/dev/null
done
for p in scene:320,1600 portal:256,256; do
  "$1" --headless=new --no-sandbox --disable-gpu --hide-scrollbars --allow-file-access-from-files --default-background-color=00000000 --user-data-dir="$(mktemp -d)" \
    --virtual-time-budget=4000 --window-size="${p#*:}" --screenshot="$PWD/installer-${p%%:*}.png" "file://$PWD/installer.html#${p%%:*}" 2>/dev/null
done; ls -l ./*.png
