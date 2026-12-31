#!/bin/bash
# Put the official Electron zip named in electron.version into dev/ and check its published SHA-256.
set -euo pipefail
cd "$(dirname "$0")"
read -r version sha < electron.version
mkdir -p dev
if ! echo "$sha  dev/electron.zip" | sha256sum -c --status 2>/dev/null; then
  curl -fL --retry 5 --retry-all-errors -o dev/electron.zip \
    "https://github.com/electron/electron/releases/download/v$version/electron-v$version-linux-x64.zip"
  echo "$sha  dev/electron.zip" | sha256sum -c --status
fi
