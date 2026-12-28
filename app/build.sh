#!/bin/sh
# Builds Uprack.app, signs it ad hoc and installs it in /Applications.
set -e
cd "$(dirname "$0")"
swift build -c release
APP=build/Uprack.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp .build/release/Uprack "$APP/Contents/MacOS/Uprack"
strip -S "$APP/Contents/MacOS/Uprack"   # debug info names the folders of the Mac it was built on
cp Info.plist "$APP/Contents/Info.plist"
cp Resources/AppIcon.icns Resources/MenuIcon.pdf "$APP/Contents/Resources/"
codesign --force --sign - "$APP"
if [ "$1" != "--no-install" ]; then
  pkill -x Uprack 2>/dev/null || true
  rm -rf /Applications/Uprack.app
  cp -R "$APP" /Applications/Uprack.app
  open /Applications/Uprack.app
  echo "Installed /Applications/Uprack.app"
fi
