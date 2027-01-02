#!/bin/sh
# Сеть мест: наружу ничего, к самому серверу только порт 443, где отвечает Loginom. Повторный запуск ничего не меняет.
# Запускается до Docker. REJECT, а не DROP: программа в месте сразу узнаёт об отказе и не ждёт.
set -eu
rule() { iptables -C "$@" 2>/dev/null || iptables -I "$@"; }
# Цепочку для своих правил Docker создаёт сам, но только при запуске.
iptables -n -L DOCKER-USER >/dev/null 2>&1 || iptables -N DOCKER-USER
# -I ставит правило первым, поэтому порядок обратный.
rule INPUT -i br-places -j REJECT
rule INPUT -i br-places -p tcp --dport 443 -j ACCEPT
rule INPUT -i br-places -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
rule DOCKER-USER -i br-places -m conntrack --ctstate NEW -j REJECT
