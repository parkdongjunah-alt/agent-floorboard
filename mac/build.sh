#!/bin/bash
# Сборка «Офис.app» встроенным swiftc (Command Line Tools), без Xcode-проекта и сторонних пакетов.
#   mac/build.sh            → mac/build/Офис.app (подпись ad-hoc)
#   mac/build.sh --selftest → то же + самопроверка собранного приложения
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BUILD="$HERE/build"
APP="$BUILD/Офис.app"
TMP="$BUILD/tmp"
ARCH="$(uname -m)"
MIN_OS="13.0"

SWIFTC="$(xcrun -f swiftc 2>/dev/null || command -v swiftc || true)"
if [ -z "$SWIFTC" ]; then
  echo "Нет swiftc. Установите Command Line Tools: xcode-select --install" >&2
  exit 1
fi
SDK="$(xcrun --sdk macosx --show-sdk-path 2>/dev/null || true)"
if [ -z "$SDK" ] || [ ! -d "$SDK" ]; then
  echo "Нет macOS SDK (xcrun --show-sdk-path). Установите Command Line Tools: xcode-select --install" >&2
  exit 1
fi
echo "swiftc: $("$SWIFTC" --version 2>&1 | head -1)"
echo "SDK: $SDK"

rm -rf "$APP" "$TMP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$TMP"

# 1. временный значок (рисуется CoreGraphics)
"$SWIFTC" -O -swift-version 5 -sdk "$SDK" -target "$ARCH-apple-macos$MIN_OS" "$HERE/tools/make_icon.swift" -o "$TMP/make_icon"
"$TMP/make_icon" "$TMP/AppIcon.iconset" >/dev/null
iconutil -c icns -o "$APP/Contents/Resources/AppIcon.icns" "$TMP/AppIcon.iconset"

# 2. программа
"$SWIFTC" -O -swift-version 5 -sdk "$SDK" -target "$ARCH-apple-macos$MIN_OS" -module-name OfficeAgents \
  "$HERE"/src/*.swift \
  -framework AppKit -framework WebKit -framework Carbon -framework UserNotifications -framework ServiceManagement -framework Security \
  -o "$APP/Contents/MacOS/OfficeAgents"

# 3. Info.plist с номером сборки
BUILD_NO="$(date +%Y%m%d%H%M)"
sed "s/__BUILD__/$BUILD_NO/" "$HERE/Info.plist" > "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist" >/dev/null
printf 'APPL????' > "$APP/Contents/PkgInfo"

# 4. подпись ad-hoc (без сертификата)
codesign --force --sign - --identifier local.office.agents --timestamp=none "$APP"
codesign --verify --strict "$APP"
rm -rf "$TMP"

echo "Готово: $APP (сборка $BUILD_NO, $ARCH)"
if [ "${1:-}" = "--selftest" ]; then
  "$APP/Contents/MacOS/OfficeAgents" --selftest
fi
