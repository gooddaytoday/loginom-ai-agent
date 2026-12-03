#!/usr/bin/env bash
set -euo pipefail

package=$(cat /gate-c-package)
packaged=$(dpkg-query -W -f='${db:Status-Status}' "$package")
[[ $packaged == installed ]]
[[ $(ls /sys/class/net) == lo ]]
grep -Fx 'docker-default (enforce)' /proc/self/attr/current
export GATE_C_DESKTOP
GATE_C_DESKTOP=$(dpkg-query -L "$package" | grep -E '^/opt/.*/loginom-ai-agent(-dev|-beta)?$')
test -x "$GATE_C_DESKTOP"
[[ $(bun --version) == 1.4.4 ]]

driver=$(dirname "$0")/installed.ts
run_profile() {
  runuser -u gate-c -- dbus-run-session -- bash -c '
    set -euo pipefail
    export GATE_C_ROOT
    GATE_C_ROOT=$(mktemp -d)
    trap '\''rm -rf "$GATE_C_ROOT"'\'' EXIT
    export HOME="$GATE_C_ROOT/home" TMPDIR="$GATE_C_ROOT/tmp"
    export XDG_CONFIG_HOME="$GATE_C_ROOT/config" XDG_CACHE_HOME="$GATE_C_ROOT/cache"
    export XDG_DATA_HOME="$GATE_C_ROOT/data" XDG_STATE_HOME="$GATE_C_ROOT/state" XDG_RUNTIME_DIR="$GATE_C_ROOT/runtime"
    mkdir -m 700 "$HOME" "$TMPDIR" "$XDG_RUNTIME_DIR"
    mkdir -p "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME"
    printf "\n" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    xvfb-run -a -s "-screen 0 1600x1000x24" bun "$1"
  ' bash "$driver"
}

if [[ $GATE_C_SCENARIO != 9 ]]; then
  run_profile
  exit
fi

policy=/etc/loginom-ai-agent/loginom-ai-agent.json
test ! -e "$policy"
trap 'rm -f "$policy"' EXIT
status=0
for GATE_C_POLICY_CASE in control deny overlap exception; do
  export GATE_C_POLICY_CASE
  if [[ $GATE_C_POLICY_CASE != control ]]; then bun "$driver" policy; fi
  run_profile || status=1
done
exit "$status"
