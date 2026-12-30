#!/usr/bin/env bash
set +x
set -euo pipefail

. /etc/os-release
printf 'stand=%s (%s)\n' "$PRETTY_NAME" "$(systemd-detect-virt --container)"
interfaces=$(ls /sys/class/net)
[[ $interfaces == lo ]]
printf 'interfaces=%s\n' "$interfaces"
cat /proc/self/attr/current
export GATE_C_DESKTOP
if [[ -n ${GATE_C_DESKTOP:-} ]]; then
  [[ $GATE_C_DESKTOP = /* && $GATE_C_DESKTOP = *.AppImage ]]
  test -x "$GATE_C_DESKTOP"
  if [[ $(sha256sum < "$GATE_C_DESKTOP" | cut -d ' ' -f1) != "$(cat /var/lib/gate-c-stand/appimage.sha256)" ]]; then
    printf 'Candidate AppImage does not match the pinned SHA-256\n' >&2
    exit 2
  fi
  printf 'AppImage staging: %s\n' "$GATE_C_DESKTOP"
else
  package=$(cat /var/lib/gate-c-stand/package)
  dpkg-query -W -f='${Package}\t${Version}\t${db:Status-Abbrev}\n' "$package"
  [[ $(dpkg-query -W -f='${db:Status-Status}' "$package") == installed ]]
  GATE_C_DESKTOP=$(dpkg-query -L "$package" | grep -E '^/opt/.*/loginom-ai-agent(-dev|-beta)?$')
  test -x "$GATE_C_DESKTOP"
  stat -c 'chrome-sandbox mode=%a owner=%u' "$(dirname "$GATE_C_DESKTOP")/chrome-sandbox"
fi
[[ $(bun --version) == 1.4.4 ]]

driver=$(dirname "$0")/installed.js
bun --no-env-file "$driver" validate-fixture
run_profile() {
  runuser -u gate-c -- bash -c '
    set -euo pipefail
    umask 077
    export GATE_C_ROOT
    if [[ -n ${GATE_C_GUEST_TMPDIR:-} ]]; then
      [[ $GATE_C_GUEST_TMPDIR == /* && -d $GATE_C_GUEST_TMPDIR && -w $GATE_C_GUEST_TMPDIR ]]
      GATE_C_ROOT=$(mktemp -d --tmpdir="$GATE_C_GUEST_TMPDIR")
    else
      GATE_C_ROOT=$(mktemp -d)
    fi
    cd "$GATE_C_ROOT"
    trap '\''rm -rf "$GATE_C_ROOT"'\'' EXIT
    export HOME="$GATE_C_ROOT/home" TMPDIR="$GATE_C_ROOT/tmp"
    export XDG_CONFIG_HOME="$GATE_C_ROOT/config" XDG_CACHE_HOME="$GATE_C_ROOT/cache"
    export XDG_DATA_HOME="$GATE_C_ROOT/data" XDG_STATE_HOME="$GATE_C_ROOT/state" XDG_RUNTIME_DIR="$GATE_C_ROOT/runtime"
    export XDG_CURRENT_DESKTOP=GNOME
    mkdir -p "$HOME" "$TMPDIR" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME"
    if [[ $GATE_C_DESKTOP == *.AppImage ]]; then
      "$GATE_C_DESKTOP" --appimage-extract > /dev/null
      export GATE_C_DESKTOP="$GATE_C_ROOT/squashfs-root/AppRun"
      test -x "$GATE_C_DESKTOP"
    fi
    dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24 -nolisten tcp -noreset" bash -ce '\''
      dbus-update-activation-environment DISPLAY XDG_RUNTIME_DIR
      control="$XDG_RUNTIME_DIR/keyring"
      printf "%s" "gate-c-keyring" | gnome-keyring-daemon --login --control-directory "$control"
      gnome-keyring-daemon --start --components=secrets --control-directory "$control"
      gdbus call --session --timeout 15 --dest org.freedesktop.secrets --object-path /org/freedesktop/secrets \
        --method org.freedesktop.Secret.Service.SetAlias default /org/freedesktop/secrets/collection/login
      printf "%s" "fixture-canary" | timeout 10 secret-tool store --label="Gate C fixture" suite gate-c
      test "$(timeout 10 secret-tool lookup suite gate-c)" = fixture-canary
      secret-tool clear suite gate-c
      exec bun --no-env-file "$1"
    '\'' bash "$1"
  ' bash "$driver"
}

if [[ $GATE_C_SCENARIO == 7 ]]; then
  status=0
  for GATE_C_WIDTH in 1280 390; do
    for repeat in 1 2; do
      export GATE_C_WIDTH GATE_C_PROFILE="7-$GATE_C_WIDTH-$repeat"
      run_profile || status=1
    done
  done
  exit "$status"
fi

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
  if [[ $GATE_C_POLICY_CASE != control ]]; then
    bun "$driver" policy
    runuser -u gate-c -- test -r "$policy"
  fi
  run_profile || status=1
done
exit "$status"
