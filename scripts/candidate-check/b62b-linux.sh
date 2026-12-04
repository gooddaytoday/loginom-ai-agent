#!/bin/bash
# B6.2b: B3.3 on Linux. Profiles written by installed Desktop AppImages (0.3.9, 0.4.x) are taken over by the candidate CLI.
#   b62b-linux.sh <cli> <releases-dir> <work-dir> [serve|migrate]...
#   <cli>           bin/loginom-ai-agent-cli unpacked by fetch-linux.sh
#   <releases-dir>  <release>/squashfs-root of each extracted release AppImage (gh release download, --appimage-extract)
#   <work-dir>      per release: home-<release>, state-<release> (pristine snapshot and reports), run-<release>-<path>
# A cached state-<release>/old.json skips seeding. Each path restores a separate CLI profile from pristine.
# Run as an ordinary user. Needs bwrap, jq, xvfb-run and git. Each application runs with only loopback.
# The model is the stub inside live.mjs; nothing leaves 127.0.0.1.
set -euo pipefail
cli=$(realpath "$1")
rels=$(realpath "$2")
mkdir -p "$3"
work=$(realpath "$3")
shift 3
if [ "$#" -eq 0 ]; then set -- serve migrate; fi
for mode in "$@"; do
  case "$mode" in
    serve|migrate) ;;
    *) echo "unknown B3.3 path: $mode" >&2; exit 2 ;;
  esac
done
here=$(cd "$(dirname "$0")/../live-profiles" && pwd)
[ "$(id -u)" -ne 0 ] || { echo "run as an ordinary user" >&2; exit 2; }
status=0
for dir in "$rels"/*/squashfs-root; do
  rel=$(basename "$(dirname "$dir")")
  state=$work/state-$rel
  node=$dir/resources/loginom/bin/node
  model=test/fixture
  run() {
    local root=$1
    shift
    mkdir -m 700 -p "$root"/{home,config,data,cache,state,runtime,tmp}
    bwrap --die-with-parent --unshare-net --unshare-pid --bind / / --proc /proc --dev /dev --bind /dev/shm /dev/shm \
      --clearenv --chdir "$root/home" --setenv HOME "$root/home" --setenv PATH /usr/bin:/bin --setenv LANG C.UTF-8 \
      --setenv XDG_CONFIG_HOME "$root/config" --setenv XDG_DATA_HOME "$root/data" --setenv XDG_CACHE_HOME "$root/cache" \
      --setenv XDG_STATE_HOME "$root/state" --setenv XDG_RUNTIME_DIR "$root/runtime" --setenv TMPDIR "$root/tmp" \
      --setenv LOGINOM_AI_AGENT_DISABLE_PROTOCOL_REGISTRATION 1 --setenv LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH 1 \
      "$node" "$here/live.mjs" "$@" --model "$model"
  }
  mkdir -p "$state"
  if [ ! -f "$state/old.json" ]; then
    echo "== old $rel"
    run "$work/home-$rel" old --app "$dir/loginom-ai-agent" --label "$rel" --state "$state" 2>&1 | tee "$state/old.out"
  else
    # Snapshots made by earlier versions of this driver used a different local provider name.
    model=$(jq -er '.model // "b33stub/b33-model"' "$state/old.json")
  fi
  for path in "$@"; do
    echo "== v2 $rel $path"
    started=$SECONDS
    profile=$work/run-$rel-$path
    code=0
    run "$profile" v2 --bin "$cli" --state "$state" --path "$path" --profile "$profile/cli" 2>&1 |
      tee "$state/v2-$path.out" || code=$?
    if [ "$code" -eq 0 ]; then
      jq -e --arg path "$path" '
        .result as $r |
        $r.backupIsOriginal and $r.backupAfterServeAgain and $r.configSkillsKept and $r.authKept
        and ($r.backups | length == 1) and ($r.leftovers | length == 0)
        and $r.serveAgainSameSessions and $r.migrateAfterChangedNothing
        and ($r.migrateAfter.code == 0 and ($r.migrateAfter.stdout | join(" ") | contains("Already migrated")))
        and ($r.serve.provider and $r.serve.skill.path == "config/skills")
        and ($r.serve.checks | length == 4 and all(.listed and (.missing | length == 0)
          and (.messages | split("/") | .[0] == .[1])))
        and ($r.serve.checks | map(.messages | split("/")[0] | tonumber) | add == 11)
        and ($r.serve.checks | map(.v2Messages) | add == 13)
        and ($r.serve.prompt.modelCalls == 2 and $r.serve.prompt.keyFromOldProfile)
        and (if $path == "migrate" then $r.migrate.code == 0 and $r.migrateAgain.code == 0
          and ($r.migrateAgain.stdout | join(" ") | contains("Already migrated")) and $r.migrateAgainChangedNothing
          else ($r.guard | length >= 1) end)
      ' "$state/v2-$path.json" > "$state/v2-$path.verify" || code=$?
    fi
    printf 'CLI %s %s exit=%s seconds=%s\n' "$rel" "$path" "$code" "$((SECONDS - started))"
    if [ "$code" -ne 0 ]; then status=1; fi
  done
done
exit "$status"
