#!/bin/bash
# Установка «Офиса агентов»: копирует приложение в ~/Applications. Больше ничего не меняет.
#   mac/install.sh               — собрать (если ещё не собрано) и скопировать
#   mac/install.sh --autostart   — то же + запуск при входе (SMAppService, иначе LaunchAgent)
#   mac/install.sh --dest DIR    — другая папка вместо ~/Applications (или OFFICE_APPS_DIR)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="Офис.app"
SRC="$HERE/build/$APP_NAME"
DEST="${OFFICE_APPS_DIR:-$HOME/Applications}"
AUTOSTART=0

while [ $# -gt 0 ]; do
  case "$1" in
    --autostart) AUTOSTART=1 ;;
    --dest) DEST="${2:?после --dest нужна папка}"; shift ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) echo "Неизвестный ключ: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ ! -x "$SRC/Contents/MacOS/OfficeAgents" ]; then
  echo "Приложение ещё не собрано — собираю…"
  "$HERE/build.sh"
fi

if pgrep -x OfficeAgents >/dev/null 2>&1; then
  echo "«Офис» сейчас запущен. Закройте его (значок в строке меню → «Выйти») и повторите." >&2
  exit 1
fi

TARGET="$DEST/$APP_NAME"
mkdir -p "$DEST"
rm -rf "$TARGET.new"
ditto "$SRC" "$TARGET.new"
rm -rf "$TARGET"
mv "$TARGET.new" "$TARGET"
codesign --verify --strict "$TARGET"
echo "Установлено: $TARGET"

if [ "$AUTOSTART" = 1 ]; then
  "$TARGET/Contents/MacOS/OfficeAgents" --login-item on
fi

echo "Запуск: open \"$TARGET\"  (потом — значок в строке меню, ⌥⌘O, закрепить в Dock)"
