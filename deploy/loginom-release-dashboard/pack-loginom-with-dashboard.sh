#!/usr/bin/env bash
set -euo pipefail
umask 022

[[ $# == 3 ]] || { echo "Usage: $0 <Enterprise archive> <Dashboard archive> <output directory>" >&2; exit 2; }
here=$(cd -- "$(dirname -- "$0")" && pwd)
base=loginom-release-7.4.2-6e72ef0f1824.tar
dashboard=loginom-dashboard-74d224066546bd97.tar.gz
release=${base%.tar}-dashboard-m7

mkdir -p -- "$3"
out=$(cd -- "$3" && pwd)
tmp=$(mktemp -d -- "$out/.loginom-pack.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
stage="$tmp/$release"
mkdir -- "$stage"
install -m 644 -- "$1" "$stage/$base"
[[ $(sha256sum < "$stage/$base") == 'c46b25113439a30c719b0e9b52c68d8361922fe6d0980a7c12e6956ade7e04d8  -' ]] ||
  { echo "Unsupported Enterprise archive. Expected $base." >&2; exit 1; }
install -m 644 -- "$2" "$stage/$dashboard"
[[ $(sha256sum < "$stage/$dashboard") == '939438e738e4a2a6cd28f735fb1b5d566fdf36214b1f211c50f6e0a0271962f2  -' ]] ||
  { echo "Unsupported Dashboard archive. Expected $dashboard." >&2; exit 1; }
install -m 644 -- "$here/README.md" "$here/compose.dashboard.yaml" "$stage/"
install -m 755 -- "$here/dashboard-742.sh" "$here/normalize-m7-image.sh" "$stage/"
tar -xOf "$stage/$dashboard" loginom-dashboard/containers.sh > "$tmp/containers.sh"
patch --batch --fuzz=0 --silent -o "$stage/containers-742.sh" "$tmp/containers.sh" "$here/containers-742.patch"
chmod 755 "$stage/containers-742.sh"
bash -n "$stage/containers-742.sh"

(cd "$stage" && sha256sum -- "$base" "$dashboard" README.md compose.dashboard.yaml dashboard-742.sh containers-742.sh normalize-m7-image.sh > SHA256SUMS)
LC_ALL=C tar -C "$tmp" --format=gnu --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -cf "$tmp/$release.tar" "$release"
(cd "$tmp" && sha256sum -- "$release.tar" > "$release.tar.sha256")
mv -- "$tmp/$release.tar" "$tmp/$release.tar.sha256" "$out/"
printf '%s\n' "$out/$release.tar"
