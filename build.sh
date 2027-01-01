#!/bin/bash
# Build the release files into dist/. VERSION=1.0.7 ./build.sh
set -euo pipefail
cd "$(dirname "$0")"
VERSION="${VERSION:-1.0.0}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
read -r electron electron_sha < electron.version
./fetch-electron.sh
rm -rf build dist
mkdir -p build/app/resources/app dist/branch

# the app-only tree: what an update replaces
cp -r app/{main,menu,preload,core,system,plan,platform,tailscale}.js app/{updater,pad,tailscale_setup}.py app/package.json app/changes.json app/ui build/app/resources/app/
sed -i "s/\"version\": \"[0-9.]*\"/\"version\": \"$VERSION\"/" build/app/resources/app/package.json
grep -q "\"version\": \"$VERSION\"" build/app/resources/app/package.json
cp app/pc-portal.sh build/app/
chmod 755 build/app/pc-portal.sh

PYTHONDONTWRITEBYTECODE=1 python3 app/updater.py runtime dev/electron.zip build/pc-portal
cp -r build/app/. build/pc-portal/
mkdir build/pc-portal/art && cp art/*.png build/pc-portal/art/ # for Steam, see install/

app_file="pc-portal-app-$VERSION.tar.gz"
pack() { tar --owner=0 --group=0 --mode=u+rwX,go+rX,go-w -czf "$@"; }
pack "dist/pc-portal-$VERSION-linux-x64.tar.gz" -C build pc-portal
pack "dist/$app_file" -C build/app pc-portal.sh resources
pack "dist/pc-portal-nas-helper-$VERSION.tar.gz" -C nas pc_portal_helper.py compose.yaml .env.example
python3 - <<'E'
import base64, pathlib
files = ["art/installer-scene.png", "art/installer-portal.png", "art/tall.png", "app/ui/fonts/jersey10.ttf"]
source = pathlib.Path("install/pc-portal-installer.py").read_text()
assert source.count("\nASSETS = {}") == 1
assets = {pathlib.Path(f).name: base64.b64encode(pathlib.Path(f).read_bytes()).decode() for f in files}
pathlib.Path("dist/pc-portal-installer.py").write_text(source.replace("\nASSETS = {}", f"\nASSETS = {assets}"))
E
cp install/Install.PC.Portal.desktop dist/
(cd dist && sha256sum ./*.tar.gz | sed 's# \./# #' > SHA256SUMS)

# the content of the `dist` branch the Deck fetches
cp "dist/$app_file" dist/branch/
printf '{"version": "%s", "commit": "%s", "file": "%s", "sha256": "%s", "electron": "%s", "electron_sha256": "%s"}\n' \
  "$VERSION" "$(git rev-parse HEAD)" "$app_file" "$(sha256sum "dist/$app_file" | cut -d' ' -f1)" "$electron" "$electron_sha" \
  > dist/branch/manifest.json
cat dist/SHA256SUMS
