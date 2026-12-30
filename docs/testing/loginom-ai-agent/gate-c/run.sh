#!/usr/bin/env bash
set +x
set -euo pipefail

: "${GATE_C_INSTANCE:?Name for the dedicated LXD container}"
instance=$GATE_C_INSTANCE
[[ $instance =~ ^gate-c-[a-z0-9][a-z0-9-]*$ ]]
marker=/var/lib/gate-c-stand
lxc=${GATE_C_LXC:-lxc}
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
driver=docs/testing/loginom-ai-agent/gate-c

wait_for_load() {
  local cores
  cores=$(nproc)
  while ! awk -v cores="$cores" '$1 <= cores {ok=1} END{exit !ok}' /proc/loadavg; do sleep 8; done
  printf 'host load1: %s\n' "$(cut -d ' ' -f1 /proc/loadavg)"
}

case ${1:-run} in
  prepare)
    : "${GATE_C_DEB:?Path to candidate DEB}"
    : "${GATE_C_CANDIDATE_SHA:?Full source SHA of the candidate DEB}"
    : "${GATE_C_DEB_SHA256:?Expected DEB SHA-256 from the candidate manifest}"
    : "${GATE_C_BUN:?Path to Bun 1.4.4 binary}"
    test -r "$GATE_C_DEB"
    [[ $("$GATE_C_BUN" --version) == 1.4.4 ]]
    sha=$(git -C "$repo" rev-parse --verify "$GATE_C_CANDIDATE_SHA^{commit}")
    [[ $sha == "$GATE_C_CANDIDATE_SHA" ]]
    wait_for_load
    if [[ ! $GATE_C_DEB_SHA256 =~ ^[0-9a-f]{64}$ ]] ||
      [[ $(sha256sum < "$GATE_C_DEB" | cut -d ' ' -f1) != "$GATE_C_DEB_SHA256" ]]; then
      printf 'Candidate DEB does not match the pinned SHA-256\n' >&2
      exit 2
    fi
    launch=(launch "${GATE_C_IMAGE:-ubuntu:24.04}" "$instance" -c security.nesting=true -c user.gate-c=stand)
    if [[ -n ${GATE_C_STORAGE:-} ]]; then launch+=(--storage "$GATE_C_STORAGE"); fi
    if [[ -n ${GATE_C_NETWORK:-} ]]; then launch+=(--network "$GATE_C_NETWORK"); fi
    "$lxc" "${launch[@]}"
    "$lxc" exec "$instance" -- install -d -m 0755 "$marker"
    "$lxc" exec "$instance" -- cloud-init status --wait
    wait_for_load
    "$lxc" file push "$GATE_C_DEB" "$instance$marker/agent.deb"
    "$lxc" file push --mode 0755 "$GATE_C_BUN" "$instance/usr/local/bin/bun"
    wait_for_load
    "$lxc" exec "$instance" -- bash -se -- "$sha" "$GATE_C_DEB_SHA256" <<'GUEST'
set -euo pipefail
root=/var/lib/gate-c-stand
cd "$root"
printf '%s  agent.deb\n' "$2" | sha256sum --strict -c -
printf '%s\n' "$2" > deb.sha256
printf '%s\n' "$1" > candidate.sha
package=$(dpkg-deb -f agent.deb Package)
export DEBIAN_FRONTEND=noninteractive
sed -i 's|URIs: http://|URIs: https://|' /etc/apt/sources.list.d/ubuntu.sources
apt-get update -o Acquire::Retries=2 -o Acquire::Languages=none -o Acquire::IndexTargets::deb::DEP-11::DefaultEnabled=false
apt-get install -y --no-install-recommends ./agent.deb ca-certificates dbus-x11 fonts-liberation gnome-keyring libsecret-tools locales xvfb xauth 2>&1 | tee install.log || {
  test "$(systemd-detect-virt --container)" = lxc
  test "$(dpkg-query -W -f='${db:Status-Status}' "$package")" = half-configured
  grep -Eq '^apparmor_parser: .*Access denied\. You need policy admin privileges' install.log
  # The guest cannot load host policy. Retry only its package configuration.
  mkdir postinst-bin
  printf '#!/bin/sh\nexit 1\n' > postinst-bin/apparmor_status
  chmod 0755 postinst-bin/apparmor_status
  PATH="$PWD/postinst-bin:$PATH" dpkg --configure "$package"
  test -z "$(dpkg --audit)"
  test "$(stat -c '%a:%u' /opt/*/chrome-sandbox /opt/*/resources/loginom/browsers/*/chrome-linux64/chrome-sandbox)" = "4755:0"$'\n'"4755:0"
}
localedef -i ru_RU -f UTF-8 ru_RU.UTF-8
useradd --uid 1200 --create-home gate-c
printf '%s\n' "$package" > package
rm agent.deb install.log
GUEST
    if [[ -n ${GATE_C_NETWORK:-} ]]; then
      "$lxc" config device remove "$instance" eth0
    else
      "$lxc" config device add "$instance" eth0 none
    fi
    "$lxc" exec "$instance" -- bash -ec '[[ $(ls /sys/class/net) == lo ]]; test "$(id -u gate-c)" = 1200; touch /var/lib/gate-c-stand/ready'
    ;;
  cleanup)
    [[ $("$lxc" config get "$instance" user.gate-c) == stand ]]
    "$lxc" delete --force "$instance"
    ;;
  run)
    case ${GATE_C_SCENARIO:-} in
      1|4|7|8|9|10) ;;
      *) printf 'GATE_C_SCENARIO must be 1, 4, 7, 8, 9 or 10\n' >&2; exit 2 ;;
    esac
    : "${GATE_C_BUN:?Path to Bun 1.4.4 binary}"
    : "${GATE_C_EVIDENCE:?New evidence directory}"
    [[ $("$GATE_C_BUN" --version) == 1.4.4 ]]
    (cd "$repo" && "$GATE_C_BUN" --no-env-file -e '
      import { fixtureCredentials } from "./docs/testing/loginom-ai-agent/gate-c/fixture-credentials"
      fixtureCredentials()
    ')
    "$lxc" exec "$instance" -- test -f "$marker/ready"
    wait_for_load
    out=$(realpath -m "$GATE_C_EVIDENCE")
    mkdir "$out"
    stage=$(mktemp -d "$(dirname "$out")/.gatec-stage.XXXXXX")
    guest=
    cleanup() {
      if [[ -n "$guest" ]]; then "$lxc" exec "$instance" -- rm -rf -- "$guest"; fi
      rm -rf -- "$stage"
    }
    trap cleanup EXIT

    fixture=packages/loginom-host/test/fixtures/package-docs/demo.lgp
    mkdir -p "$stage/$driver" "$stage/$(dirname "$fixture")" "$stage/node_modules/@playwright"
    cp "$repo/$driver/"{in-container,service-stdio}.sh "$stage/$driver/"
    cp "$repo/$fixture" "$stage/$fixture"
    (cd "$repo" && "$GATE_C_BUN" build "$driver/installed.ts" --target=bun --external @playwright/test --outfile "$stage/$driver/installed.js")
    mapfile -t playwright < <(cd "$repo/packages/app" && "$GATE_C_BUN" -e '
      const test = require.resolve("@playwright/test/package.json")
      const playwright = require.resolve("playwright/package.json", { paths: [test] })
      const core = require.resolve("playwright-core/package.json", { paths: [playwright] })
      for (const filename of [test, playwright, core]) console.log(require("node:path").dirname(filename))
    ')
    [[ ${#playwright[@]} == 3 ]]
    cp -a "${playwright[0]}" "$stage/node_modules/@playwright/"
    cp -a "${playwright[@]:1}" "$stage/node_modules/"
    guest=$("$lxc" exec "$instance" -- mktemp -d /var/tmp/gate-c.XXXXXX)
    "$lxc" exec "$instance" -- install -d -o 1200 -g 1200 -m 0700 "$guest/evidence"
    tar --mode='a+rX' -C "$stage" -cf - . | "$lxc" exec "$instance" -T -- tar --no-same-owner -C "$guest" -xf -
    "$lxc" exec "$instance" -- chmod 0755 "$guest"
    "$lxc" exec "$instance" -- runuser -u gate-c -- test -r "$guest/$driver/installed.js"
    checksum=deb.sha256
    if [[ -n ${GATE_C_DESKTOP:-} ]]; then checksum=appimage.sha256; fi
    "$lxc" file pull "$instance$marker/candidate.sha" "$instance$marker/$checksum" "$out/"
    if [[ -z $(git -C "$repo" status --porcelain) ]]; then
      git -C "$repo" rev-parse HEAD > "$out/checkout.sha"
    fi
    "$lxc" exec "$instance" -- sha256sum "$guest/$driver/installed.js" | cut -d ' ' -f1 > "$out/driver.sha256"
    cmp -s "$out/driver.sha256" <(sha256sum < "$stage/$driver/installed.js" | cut -d ' ' -f1)
    wait_for_load
    status=0
    "$lxc" exec "$instance" -T \
      --env "GATE_C_SCENARIO=$GATE_C_SCENARIO" --env "GATE_C_FIXTURE_USER=$GATE_C_FIXTURE_USER" \
      --env "GATE_C_FIXTURE_PASSWORD=$GATE_C_FIXTURE_PASSWORD" --env "GATE_C_EVIDENCE=$guest/evidence" \
      --env "GATE_C_DESKTOP=${GATE_C_DESKTOP:-}" \
      --env "GATE_C_GUEST_TMPDIR=${GATE_C_GUEST_TMPDIR:-}" \
      -- bash "$guest/$driver/in-container.sh" 2>&1 | tee "$out/run.log" || status=$?
    printf '%s\n' "$status" > "$out/exit-code"
    "$lxc" file pull -r "$instance$guest/evidence" "$out/"
    exit "$status"
    ;;
  *) printf 'Usage: %s [prepare|run|cleanup]\n' "$0" >&2; exit 2 ;;
esac
