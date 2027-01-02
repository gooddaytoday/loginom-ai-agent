#!/bin/sh
# Свой диск ограниченного размера для места: place-disk.sh <номер> [размер]. Без него один человек занял бы диск сервера.
set -eu
place=$1 size=${2:-10G} dir=${PLACES_DIR:-/var/lib/loginom-places} fstab=${FSTAB:-/etc/fstab}
case $place in '' | *[!0-9]*) echo "номер места — число" >&2; exit 2 ;; esac
[ ! -e "$dir/$place.img" ] || { echo "диск места $place уже есть" >&2; exit 1; }
umask 077
mkdir -p "$dir/$place"
# Место на диске сервера занимается по мере заполнения.
truncate -s "$size" "$dir/$place.img"
mkfs.ext4 -q -m 0 "$dir/$place.img"
echo "$dir/$place.img $dir/$place ext4 loop,nosuid,nodev,nofail 0 0" >> "$fstab"
mount -T "$fstab" "$dir/$place"
rmdir "$dir/$place/lost+found"
chown 1200:1200 "$dir/$place"
chmod 700 "$dir/$place"
echo "место $place: $size"
