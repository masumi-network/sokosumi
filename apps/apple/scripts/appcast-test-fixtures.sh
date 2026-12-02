#!/usr/bin/env bash
#
# Builds appcast fixtures for __tests__/appcast.test.ts, signed with a throwaway
# key, without Sparkle, an app build or the network.
#
#   pnpm exec vitest run --config apps/apple/scripts/vitest.appcast.config.mts
#
# The unsigned bundle lets the suite exercise check-exported-app.sh's named
# failure when codesign cannot read the bundle.
#
# `Swift lint and format` runs it on pull requests. It never touches the real
# Sparkle key.

set -euo pipefail

WORK="${1:?usage: appcast-test-fixtures.sh <work-directory>}"
REPO_URL="https://github.com/masumi-network/sokosumi"

cat > "$WORK/sign.swift" <<'SWIFT'
import CryptoKit
import Foundation

// keygen            -> "<private-b64>\n<public-b64>"
// sign <priv> <file> -> signature-b64
let args = CommandLine.arguments
if args[1] == "keygen" {
  let key = Curve25519.Signing.PrivateKey()
  print(key.rawRepresentation.base64EncodedString())
  print(key.publicKey.rawRepresentation.base64EncodedString())
} else {
  let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Data(base64Encoded: args[2])!)
  let data = try Data(contentsOf: URL(fileURLWithPath: args[3]))
  print(try key.signature(for: data).base64EncodedString())
}
SWIFT
if ! swiftc -O -o "$WORK/sign" "$WORK/sign.swift" 2> "$WORK/swiftc.log"; then
  cat "$WORK/swiftc.log" >&2
  echo "::error::swiftc cannot build the test signing tool" >&2
  exit 1
fi

"$WORK/sign" keygen > "$WORK/key"
"$WORK/sign" keygen > "$WORK/other-key"
PRIVATE_KEY="$(sed -n 1p "$WORK/key")"
OTHER_PRIVATE_KEY="$(sed -n 1p "$WORK/other-key")"
SPARKLE_ED_PUBLIC_KEY="$(sed -n 2p "$WORK/key")"

cat > "$WORK/CHANGELOG.md" <<'MD'
# Changelog

## [1.1.0](https://github.com/masumi-network/sokosumi/compare/macos-v1.0.0...macos-v1.1.0) (2026-10-20)


### Features

* **chat:** reply in threads ([abc1234](https://github.com/masumi-network/sokosumi/commit/abc1234))


### Bug Fixes

* keep the draft on sign-out ([def5678](https://github.com/masumi-network/sokosumi/commit/def5678))

## 1.0.0 (2026-10-10)


### Features

* Initial release ([0123abc](https://github.com/masumi-network/sokosumi/commit/0123abc))
MD

# What a Stable 1.1.0 item must describe, written out by hand.
NOTES_110="### Features

* **chat:** reply in threads ([abc1234](https://github.com/masumi-network/sokosumi/commit/abc1234))


### Bug Fixes

* keep the draft on sign-out ([def5678](https://github.com/masumi-network/sokosumi/commit/def5678))

[Release on GitHub]($REPO_URL/releases/tag/macos-v1.1.0)"
NOTES_100="### Features

* Initial release ([0123abc](https://github.com/masumi-network/sokosumi/commit/0123abc))

[Release on GitHub]($REPO_URL/releases/tag/macos-v1.0.0)"

APP="$WORK/Sokosumi.app"
mkdir -p "$APP/Contents"
/usr/libexec/PlistBuddy \
  -c "Add :CFBundleVersion string 8123" \
  -c "Add :CFBundleShortVersionString string 1.1.0" \
  "$APP/Contents/Info.plist" > /dev/null
DMG="$WORK/Sokosumi.dmg"
head -c 4096 /dev/urandom > "$DMG"

# appcast <out> [key=value ...]: one item for $DMG, overridable field by field.
appcast() {
  local out="$1"
  shift
  local version=8123 short=1.1.0 notes="$NOTES_110"
  local url="$REPO_URL/releases/download/macos-v1.1.0/Sokosumi.dmg"
  local length signature extra=""
  length="$(stat -f%z "$DMG")"
  signature="$("$WORK/sign" sign "$PRIVATE_KEY" "$DMG")"
  for pair in "$@"; do
    case "$pair" in
      version=*) version="${pair#*=}" ;;
      short=*) short="${pair#*=}" ;;
      notes=*) notes="${pair#*=}" ;;
      url=*) url="${pair#*=}" ;;
      length=*) length="${pair#*=}" ;;
      signature=*) signature="${pair#*=}" ;;
      extra=*) extra="${pair#*=}" ;;
    esac
  done
  cat > "$out" <<XML
<?xml version="1.0" standalone="yes"?>
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" version="2.0">
    <channel>
        <title>Sokosumi</title>
        <item>
            <title>$short</title>
            <sparkle:version>$version</sparkle:version>
            <sparkle:shortVersionString>$short</sparkle:shortVersionString>
            <description sparkle:format="markdown"><![CDATA[$notes
]]></description>
            <enclosure url="$url" length="$length" type="application/octet-stream" sparkle:edSignature="$signature"/>
        </item>$extra
    </channel>
</rss>
XML
}

# The release notes cases compare against these hand-written sections.
printf '%s' "$NOTES_110" > "$WORK/notes-1.1.0.txt"
printf '%s' "$NOTES_100" > "$WORK/notes-1.0.0.txt"

# Appcasts for check-appcast.sh.
appcast "$WORK/good.xml"

appcast "$WORK/other-key.xml" signature="$("$WORK/sign" sign "$OTHER_PRIVATE_KEY" "$DMG")"

cp "$DMG" "$WORK/tampered.dmg"
# Flip the byte rather than write a fixed one: the image is random, so a
# fixed byte already sits there 1 time in 256 and nothing changes.
byte="$(od -An -tu1 -j100 -N1 "$WORK/tampered.dmg" | tr -d ' ')"
printf "\\$(printf '%03o' $(((byte + 1) % 256)))" | dd of="$WORK/tampered.dmg" bs=1 seek=100 conv=notrunc 2> /dev/null

appcast "$WORK/length.xml" length=4095

appcast "$WORK/mutable-url.xml" url="$REPO_URL/releases/download/macos-latest/Sokosumi.dmg"

appcast "$WORK/build.xml" version=8122

appcast "$WORK/short.xml" short=1.0.0

appcast "$WORK/old-notes.xml" notes="$NOTES_100"

appcast "$WORK/no-link.xml" notes="${NOTES_110%$'\n\n'*}"

appcast "$WORK/two-items.xml" extra="<item><title>beta</title></item>"

# check-exported-app.sh: an unsigned bundle must fail by name, not silently.
UNSIGNED="$WORK/Unsigned.app"
mkdir -p "$UNSIGNED/Contents/MacOS"
cp "$WORK/sign" "$UNSIGNED/Contents/MacOS/Sokosumi"
cp "$APP/Contents/Info.plist" "$UNSIGNED/Contents/Info.plist"

printf '%s\n' "$SPARKLE_ED_PUBLIC_KEY"
