#!/bin/bash
# Поднимает экран и сервер агента. С аргументами выполняет одну команду CLI вместо сервера.
set -euo pipefail
umask 077

# Замок наследуют все процессы контейнера: один том — один работающий контейнер.
exec 9>/data/.container.lock
flock -n 9 || { echo "Том /data занят другим контейнером" >&2; exit 1; }

# После аварийной остановки профиль освобождает сам продукт, если процесса с номером прежнего владельца нет. В новом
# контейнере номера идут заново, и этот номер достался бы самому serve. Пропускаем номера, пока он не останется позади.
# Скобки нужны: иначе `wait -n` внизу изредка возвращает один из этих процессов, и контейнер сразу перезапускается.
stale=$(sed -n 's/^{"pid":\([0-9]*\),.*/\1/p' "$LOGINOM_AI_AGENT_CLI_PROFILE/.writer/owner" 2>/dev/null) || true
(until : & [ "$!" -gt "${stale:-0}" ]; do :; done; wait)

mkdir -p /data/work
# Копии файлов, которые человек уже скачал.
rm -rf /data/work/.downloads
cd /data/work
if [ $# -gt 0 ]; then
  # Не exec: команда получила бы номер этого сценария, и после её аварии его было бы не освободить.
  loginom-ai-agent-cli "$@"
  exit
fi

# Без пароля serve придумал бы свой и напечатал его в журнал.
: "${LOGINOM_AI_AGENT_PASSWORD:?не задан в файле секретов}"

# SendPrimary и SetPrimary выключены: иначе простое выделение текста в окне заменяет буфер обмена человека.
Xvnc "$DISPLAY" -geometry 1600x900 -depth 24 -localhost -rfbport 5901 -SecurityTypes None -AlwaysShared \
  -SendPrimary=0 -SetPrimary=0 -nolisten tcp &
until [ -S "/tmp/.X11-unix/X${DISPLAY#:}" ]; do sleep 0.1; done
# Раскладку выбирает страница studio/ клавишами этой настройки; без русской раскладки теряются первые нажатия букв.
setxkbmap us,ru -option grp:win_menu_switch
openbox &
websockify --web /opt/novnc 6080 127.0.0.1:5901 &

trap : TERM INT
loginom-ai-agent-cli serve --hostname 0.0.0.0 --port 4096 &
serve=$!

# Ждём сигнала или остановки любой части: тогда контейнер завершается и его поднимает политика перезапуска.
# Сигнал серверу ровно один: второй он понимает как «выйти немедленно» и не закрывает профиль.
wait -n || true
kill -TERM "$serve" 2>/dev/null || true
code=0
wait "$serve" || code=$?
exit "$code"
