#!/usr/bin/env bash
set -euo pipefail

case ${GATE_C_SCENARIO:-} in
  1|4|7|8|9|10) ;;
  *) printf 'GATE_C_SCENARIO must be 1, 4, 7, 8, 9 or 10\n' >&2; exit 2 ;;
esac
: "${GATE_C_DEB:?Path to candidate DEB}"
: "${GATE_C_BUN:?Path to Bun 1.4.4 binary}"
: "${GATE_C_EVIDENCE:?New evidence directory}"
: "${GATE_C_FIXTURE_USER:?Loginom fixture user}"
: "${GATE_C_FIXTURE_PASSWORD:?Loginom fixture password}"

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
driver=docs/testing/loginom-ai-agent/gate-c
out=$(realpath -m "$GATE_C_EVIDENCE")
test -r "$GATE_C_DEB"
test -x "$GATE_C_BUN"
test -d "$repo/node_modules"
docker info >/dev/null
mkdir "$out"
context=$(mktemp -d)
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf "$context"
}
trap cleanup EXIT

cp "$GATE_C_DEB" "$context/agent.deb"
sha256sum < "$context/agent.deb" | cut -d ' ' -f1 > "$out/deb.sha256"
git -C "$repo" rev-parse HEAD > "$out/checkout.sha"
docker build -q -f "$repo/$driver/Dockerfile" "$context" > "$out/image.id"
container=$(docker create --network none --security-opt seccomp=unconfined --shm-size=512m \
  --mount "type=bind,src=$repo,dst=/repo,readonly" \
  --mount "type=bind,src=$(realpath "$GATE_C_BUN"),dst=/usr/local/bin/bun,readonly" \
  --env GATE_C_SCENARIO --env GATE_C_FIXTURE_USER --env GATE_C_FIXTURE_PASSWORD --env GATE_C_EVIDENCE=/evidence \
  "$(cat "$out/image.id")" bash "/repo/$driver/in-container.sh")

docker start --attach "$container" 2>&1 | tee "$out/run.log" || [[ $(docker inspect -f '{{.State.Status}}' "$container") == exited ]]
status=$(docker inspect -f '{{.State.ExitCode}}' "$container")
docker cp "$container:/evidence/." "$out"
printf '%s\n' "$status" > "$out/exit-code"
exit "$status"
