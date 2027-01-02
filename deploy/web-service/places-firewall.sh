#!/bin/sh
# Сеть мест: наружу ничего, к самому серверу только порт 443, где отвечает Loginom. Повторный запуск ничего не меняет.
set -eu
rule() { iptables -C "$@" 2>/dev/null || iptables -I "$@"; }
# -I ставит правило первым, поэтому порядок обратный.
rule INPUT -i br-places -j DROP
rule INPUT -i br-places -p tcp --dport 443 -j ACCEPT
rule INPUT -i br-places -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
rule DOCKER-USER -i br-places -m conntrack --ctstate NEW -j DROP
