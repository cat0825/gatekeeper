#!/bin/bash
# 组 Gatekeeper.app —— 零 Xcode，只用 CommandLineTools 的 swiftc + codesign。
#
# 本机实测：无 Xcode 也能编 SwiftUI/WebKit，手工组的 bundle `open` 能起来，
# `codesign -dv` 报 Format=app bundle with Mach-O thin (arm64) / flags=0x2(adhoc)。
set -euo pipefail

cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"
APP="${1:-$ROOT/out/Gatekeeper.app}"

# 数据必须先在：app 不负责生成，只负责读（点击路径上没有 node）
if [[ ! -f "$ROOT/out/app-data/index.json" ]]; then
  echo "缺 out/app-data/，先跑 node tools/build-app.mjs" >&2
  exit 1
fi

echo "→ 编译"
swiftc -parse-as-library -O Gatekeeper.swift -o Gatekeeper

echo "→ 组 bundle"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp Gatekeeper "$APP/Contents/MacOS/Gatekeeper"

# 数据包进 Resources/data，Res.dataDir() 优先找这里
cp -R "$ROOT/out/app-data" "$APP/Contents/Resources/data"
# ⌘R 要能重跑构建器，把数据层一起带上（不常驻，只在显式重扫时起一次）
mkdir -p "$APP/Contents/Resources/tools"
cp -R "$ROOT/tools/lib" "$APP/Contents/Resources/tools/lib"
cp "$ROOT/tools/build-app.mjs" "$APP/Contents/Resources/tools/"
# render-view.mjs 在 import 期就要读这两个字体子集和图标。
# 不带的话 ⌘R 会去调 tools/subset-fonts.py 重新生成，而 bundle 里既没有
# 源字体也没有 fontTools —— 实测就是这条路把 ⌘R 打挂的（status 2）。
# 带上成品 woff2（约 60 KB）比带上 python 依赖链便宜得多。
mkdir -p "$APP/Contents/Resources/out/subset" "$APP/Contents/Resources/vendor"
cp "$ROOT/out/subset/inter.woff2" "$ROOT/out/subset/jb.woff2" \
   "$APP/Contents/Resources/out/subset/"
cp -R "$ROOT/vendor/icons" "$APP/Contents/Resources/vendor/icons"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Gatekeeper</string>
  <key>CFBundleDisplayName</key><string>Gatekeeper</string>
  <key>CFBundleIdentifier</key><string>local.gatekeeper.viewer</string>
  <key>CFBundleExecutable</key><string>Gatekeeper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
</dict>
</plist>
PLIST

printf 'APPL????' > "$APP/Contents/PkgInfo"

echo "→ ad-hoc 签名"
codesign --force --sign - --timestamp=none "$APP"
codesign -dv "$APP" 2>&1 | sed 's/^/   /'

echo
echo "$APP"
du -sh "$APP" | awk '{print "   体积 "$1}'
