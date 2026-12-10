#!/bin/bash
# Удаление «Офиса агентов»: приложение, запуск при входе (объект входа и LaunchAgent), журналы и настройки оболочки.
# Папку проекта ~/office-agents (код, модели, outbox, журнал сборщика) НЕ трогает.
#   mac/uninstall.sh [--dest DIR]   (DIR — та же, что при установке; по умолчанию ~/Applications или OFFICE_APPS_DIR)
set -euo pipefail

APP_NAME="Офис.app"
DEST="${OFFICE_APPS_DIR:-$HOME/Applications}"
while [ $# -gt 0 ]; do
  case "$1" in
    --dest) DEST="${2:?после --dest нужна папка}"; shift ;;
    -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
    *) echo "Неизвестный ключ: $1" >&2; exit 2 ;;
  esac
  shift
done
TARGET="$DEST/$APP_NAME"
OFFICE="${OFFICE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
AGENTS="${OFFICE_LAUNCHAGENTS_DIR:-$HOME/Library/LaunchAgents}"
PLIST="$AGENTS/local.office.agents.plist"

# 1. остановить приложение (оно само остановит свой сервер)
if pgrep -x OfficeAgents >/dev/null 2>&1; then
  pkill -TERM -x OfficeAgents || true
  for _ in $(seq 1 50); do pgrep -x OfficeAgents >/dev/null 2>&1 || break; sleep 0.1; done
  pkill -KILL -x OfficeAgents 2>/dev/null || true
  echo "Приложение остановлено"
fi

# 2. запуск при входе: объект входа снимает само приложение, LaunchAgent — удаляем файл
for BIN in "$TARGET/Contents/MacOS/OfficeAgents" "$OFFICE/mac/build/$APP_NAME/Contents/MacOS/OfficeAgents"; do
  if [ -x "$BIN" ]; then "$BIN" --login-item off >/dev/null 2>&1 || true; fi
done
if [ -f "$PLIST" ]; then
  if [ -z "${OFFICE_LAUNCHAGENTS_DIR:-}" ]; then launchctl bootout "gui/$(id -u)/local.office.agents" 2>/dev/null || true; fi
  rm -f "$PLIST"
  echo "LaunchAgent удалён"
fi

# 3. приложение
if [ -d "$TARGET" ]; then rm -rf "$TARGET"; echo "Удалено: $TARGET"; fi

# 4. журналы оболочки (журнал сборщика collector.log — не трогаем) и данные WebKit/настройки
rm -f "$OFFICE"/logs/app.log "$OFFICE"/logs/app.log.1 "$OFFICE"/logs/server.log "$OFFICE"/logs/server.log.1 \
      "$OFFICE"/logs/actions.log "$OFFICE"/logs/actions.log.1 "$OFFICE"/logs/.app.lock
defaults delete local.office.agents >/dev/null 2>&1 || true
rm -rf "$HOME/Library/WebKit/local.office.agents" "$HOME/Library/Caches/local.office.agents" \
       "$HOME/Library/HTTPStorages/local.office.agents" "$HOME/Library/Saved Application State/local.office.agents.savedState"

echo "Готово. Папка проекта сохранена: $OFFICE"
