#!/bin/bash
# Build the engine inside debian:trixie. /src = Moonlight source, /engine = this folder, /out = result.
set -euo pipefail
FFMPEG=7.1.1
export DEBIAN_FRONTEND=noninteractive
echo force-unsafe-io > /etc/dpkg/dpkg.cfg.d/fast # a throwaway container needs no safe writes
apt-get update -qq
apt-get install -y -qq --no-install-recommends g++ make pkg-config nasm python3 curl ca-certificates xz-utils patchelf file \
  qt6-base-dev qt6-declarative-dev qt6-svg-dev qt6-l10n-tools qt6-tools-dev-tools qt6-qpa-plugins libgl-dev libegl-dev \
  libssl-dev libsdl2-dev libsdl2-ttf-dev libopus-dev libva-dev libdrm-dev libplacebo-dev libvulkan-dev libx11-dev libxkbcommon-dev >/dev/null
J=${JOBS:-$(nproc)}
# Only the three video formats a stream can have, so no hundred codec libraries come along.
mkdir -p /b && cd /b
if [ ! -d /opt/ff ]; then # a second run in the same container goes on from here
curl -sfL "https://ffmpeg.org/releases/ffmpeg-$FFMPEG.tar.xz" | tar xJ
cd "ffmpeg-$FFMPEG"
./configure --prefix=/opt/ff --enable-shared --disable-static --disable-programs --disable-doc --disable-everything --disable-autodetect \
  --disable-avdevice --disable-avfilter --disable-swresample --enable-vaapi --enable-libdrm --enable-vulkan \
  --enable-decoder=h264,hevc,av1 --enable-parser=h264,hevc,av1 \
  --enable-hwaccel=h264_vaapi,hevc_vaapi,av1_vaapi,h264_vulkan,hevc_vulkan,av1_vulkan >/dev/null
make -j"$J" >/dev/null 2>/tmp/ff.log || { tail -30 /tmp/ff.log; exit 1; }
make install >/dev/null
fi
echo "== ffmpeg done"
export PKG_CONFIG_PATH=/opt/ff/lib/pkgconfig LD_LIBRARY_PATH=/opt/ff/lib
rm -rf /b/ml /b/obj && cp -r /src /b/ml && python3 /engine/patch.py /b/ml
mkdir /b/obj && cd /b/obj
qmake6 /b/ml/moonlight-qt.pro CONFIG+=disable-wayland >/tmp/qmake.log 2>&1 || { tail -30 /tmp/qmake.log; exit 1; }
grep -iE "renderer|selected|support" /tmp/qmake.log || true
make -j"$J" release >/tmp/ml.log 2>&1 || { grep -E "error|Error" /tmp/ml.log | head -30; exit 1; }
echo "== moonlight done"
# Collect. Graphics, X11 and libc come from the Deck, because they must match its driver.
O=/out/engine; rm -rf "$O"; mkdir -p "$O/lib" "$O/plugins/platforms" "$O/plugins/tls"
cp app/moonlight "$O/pc-portal-engine"
P=$(qmake6 -query QT_INSTALL_PLUGINS)
cp "$P/platforms/libqxcb.so" "$O/plugins/platforms/"; cp "$P/tls/libqopensslbackend.so" "$O/plugins/tls/"
SKIP='^(ld-linux.*|lib(c|m|dl|rt|pthread|resolv|stdc\+\+|gcc_s|GL|EGL|GLX|GLdispatch|OpenGL|drm.*|gbm|va.*|vulkan|X11|X11-xcb|xcb|wayland-.*|asound|pulse.*|pipewire.*))\.so'
ldd "$O/pc-portal-engine" "$O"/plugins/*/*.so | awk '$3 ~ /^\// {print $3}' | sort -u | while read -r l; do
  n=$(basename "$l"); [[ $n =~ $SKIP ]] || cp -L "$l" "$O/lib/$n"; done
strip "$O/pc-portal-engine" "$O"/lib/*.so* "$O"/plugins/*/*.so 2>/dev/null || true
patchelf --set-rpath '$ORIGIN/lib' "$O/pc-portal-engine"
for f in "$O"/lib/*.so*; do patchelf --set-rpath '$ORIGIN' "$f"; done
for f in "$O"/plugins/*/*.so; do patchelf --set-rpath '$ORIGIN/../../lib' "$f"; done
printf '[Paths]\nPlugins = plugins\n' > "$O/qt.conf"
cp /src/LICENSE "$O/LICENSE"; cat /src/app/version.txt > "$O/version.txt"
echo "${BUILD:-$(tr -d "\n" < /src/app/version.txt)-00000000}" > "$O/build.txt"
env -u LD_LIBRARY_PATH ldd "$O/pc-portal-engine" | grep "not found" && exit 1
du -sh "$O"; ls "$O/lib" | wc -l
echo "ENGINE OK $(cat "$O/version.txt")"
