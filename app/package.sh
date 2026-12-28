#!/bin/sh
# Makes the download: Uprack.app with its own node and caddy inside, in build/Uprack.dmg.
#
#   UPRACK_SIGN_IDENTITY   a "Developer ID Application" certificate (name or hash). Without it the app
#                          is signed for this Mac only.
#   UPRACK_NOTARY_KEY, UPRACK_NOTARY_KEY_ID, UPRACK_NOTARY_ISSUER
#                          an App Store Connect API key (.p8). With it Apple checks the app, so it
#                          opens on other Macs without a warning.
set -e
cd "$(dirname "$0")"

NODE=v26.15.1
NODE_SHA256=61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515
CADDY=2.11.9
CADDY_SHA512=166a8fdd183dc597ebe3a12d71e2e8eb313ab673ae8d3e286cb92bb0078d04233c23347543f7d7e8285b44136416e6718b0d106afe973de8ede4d81b6809c6bb

DOWNLOADS=build/downloads
mkdir -p "$DOWNLOADS"
fetch() { # url, file, shasum bits, expected sum
  [ -f "$DOWNLOADS/$2" ] || curl -fL --progress-bar -o "$DOWNLOADS/$2" "$1"
  echo "$4  $DOWNLOADS/$2" | shasum -a "$3" -c - >/dev/null || { rm "$DOWNLOADS/$2"; echo "$2 is not the expected file"; exit 1; }
}
fetch "https://nodejs.org/dist/$NODE/node-$NODE-darwin-arm64.tar.gz" "node-$NODE.tar.gz" 256 "$NODE_SHA256"
fetch "https://github.com/caddyserver/caddy/releases/download/v$CADDY/caddy_${CADDY}_mac_arm64.tar.gz" "caddy-$CADDY.tar.gz" 512 "$CADDY_SHA512"

./build.sh --no-install
STAGE=build/dmg
rm -rf "$STAGE" build/Uprack.dmg
mkdir -p "$STAGE"
cp -R build/Uprack.app "$STAGE/"
APP=$STAGE/Uprack.app
HELPERS=$APP/Contents/Helpers
RESOURCES=$APP/Contents/Resources
mkdir -p "$HELPERS" "$RESOURCES/cli" "$RESOURCES/licenses"
tar -xzf "$DOWNLOADS/node-$NODE.tar.gz" -C "$HELPERS" --strip-components 2 "node-$NODE-darwin-arm64/bin/node"
tar -xzf "$DOWNLOADS/node-$NODE.tar.gz" -O "node-$NODE-darwin-arm64/LICENSE" > "$RESOURCES/licenses/node.txt"
tar -xzf "$DOWNLOADS/caddy-$CADDY.tar.gz" -C "$HELPERS" caddy
tar -xzf "$DOWNLOADS/caddy-$CADDY.tar.gz" -O LICENSE > "$RESOURCES/licenses/caddy.txt"
cp ../LICENSE "$RESOURCES/licenses/uprack.txt"
cp -R ../cli/uprack.js ../cli/lib.js ../cli/web "$RESOURCES/cli/"

if [ -n "$UPRACK_SIGN_IDENTITY" ]; then
  sign() { codesign --force --options runtime --timestamp --sign "$UPRACK_SIGN_IDENTITY" "$@"; }
else
  sign() { codesign --force --sign - "$@"; }
fi
sign "$HELPERS/caddy"
sign --entitlements node.entitlements "$HELPERS/node"
sign "$APP"
codesign --verify --deep --strict "$APP"

ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname Uprack -srcfolder "$STAGE" -format ULMO build/Uprack.dmg
[ -z "$UPRACK_SIGN_IDENTITY" ] || sign build/Uprack.dmg
if [ -n "$UPRACK_NOTARY_KEY" ]; then
  xcrun notarytool submit build/Uprack.dmg --wait --key "$UPRACK_NOTARY_KEY" --key-id "$UPRACK_NOTARY_KEY_ID" --issuer "$UPRACK_NOTARY_ISSUER"
  xcrun stapler staple build/Uprack.dmg
fi
echo "Made $(pwd)/build/Uprack.dmg ($(du -h build/Uprack.dmg | cut -f1 | tr -d ' '))"
