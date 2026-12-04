#!/usr/bin/env bash
# B3.3: run as an ordinary user in a Linux environment with only loopback and a working Chromium sandbox.
# Usage: b33-desktop-linux.sh <packaged-desktop> <snapshots-dir> <work-dir>
# Each snapshot directory holds old.json, pristine/{data,config}, and the released Desktop connection directory.
set -euo pipefail

app=$(realpath "$1")
snapshots=$(realpath "$2")
mkdir -p "$3"
work=$(realpath "$3")
cd "$work"
driver=$(dirname "$(realpath "$0")")/c5-sec01-linux.mjs
[[ $(id -u) -ne 0 && $(ip -o link | wc -l) -eq 1 && -x "$app" ]]
embedded="$(dirname "$app")/resources/loginom-ai-agent-cli"
status=0
for snapshot in "$snapshots"/*; do
  release=$(jq -er '.label | select(test("^[0-9]+[.][0-9]+[.][0-9]+$"))' "$snapshot/old.json")
  for path in serve migrate; do
    started=$SECONDS
    code=0
    run="$work/desktop-$release-$path"
    mkdir -m 700 "$run"
    mkdir -m 700 "$run"/{home,cache,config,state,data,runtime,tmp,evidence} "$run/home/Downloads"
    printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n' > "$run/config/user-dirs.dirs"
    cp -a "$snapshot/pristine/data" "$run/data/loginom-ai-agent-dev"
    cp -a "$snapshot/pristine/config" "$run/config/loginom-ai-agent-dev"
    mkdir -p "$run/config/com.loginom.aiagent.dev/loginom"
    cp -a "$snapshot/connection" "$run/config/com.loginom.aiagent.dev/loginom/"
    isolated=(env -i "PATH=$PATH" LANG=C.UTF-8 "HOME=$run/home" "TMPDIR=$run/tmp"
      "XDG_DATA_HOME=$run/data" "XDG_CONFIG_HOME=$run/config" "XDG_CACHE_HOME=$run/cache"
      "XDG_STATE_HOME=$run/state" "XDG_RUNTIME_DIR=$run/runtime" LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH=1
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS=1 LOGINOM_AI_AGENT_DESKTOP_DISABLE_PROTOCOL_REGISTRATION=1
      "LOGINOM_AI_AGENT_B33_SNAPSHOT=$snapshot" "LOGINOM_AI_AGENT_B33_EVIDENCE=$run/evidence")
    source="$run/data/loginom-ai-agent-dev/loginom-ai-agent.db"
    if [[ $path == migrate ]]; then
      "${isolated[@]}" timeout 3m "$embedded" migrate "$source" > "$run/evidence/migrate.log" 2>&1 || code=$?
      printf 'Desktop %s %s explicit-exit=%s\n' "$release" "$path" "$code"
    fi
    if [[ $code == 0 ]]; then
      "${isolated[@]}" timeout 10m dbus-run-session -- xvfb-run -a -s '-screen 0 1280x800x24' bash -ceu '
        printf "disposable-b33-keyring\n" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
        printf fixture | timeout 10 secret-tool store --label=fixture lab purpose
        test "$(timeout 10 secret-tool lookup lab purpose)" = fixture
        exec bun "$@"
      ' b33 "$driver" "$run" "$app" > "$run/evidence/desktop.log" 2>&1 || code=$?
    fi
    if [[ $code == 0 ]]; then
      backup="${source%.db}.v1-backup.db"
      cmp "$snapshot/pristine/data/loginom-ai-agent.db" "$backup" || code=$?
      sha256sum "$snapshot/pristine/data/loginom-ai-agent.db" "$backup" > "$run/evidence/backup.sha256" || code=$?
    fi
    printf 'Desktop %s %s exit=%s seconds=%s\n' "$release" "$path" "$code" "$((SECONDS - started))"
    if [[ $code != 0 ]]; then
      tail -n 12 "$run/evidence/desktop.log" "$run/evidence/migrate.log" 2>/dev/null || true
      status=1
    fi
  done
done
exit "$status"
