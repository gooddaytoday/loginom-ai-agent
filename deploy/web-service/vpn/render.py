#!/usr/bin/env python3
"""Собирает настройки посредника VPN из подписки: render.py <файл со ссылкой> <файл настроек>.

Посредник — обычный HTTP-прокси в сети контейнеров. Он не создаёт tun и не меняет маршруты хоста, пропускает только
адреса OpenAI и не имеет прямого выхода: без VPN запрос к модели завершается ошибкой.
"""
import json
import os
import pathlib
import sys
import urllib.request

KINDS = {"vless", "trojan", "vmess", "hysteria2", "tuic"}
ALLOWED = ["openai.com", "chatgpt.com"]

source, target = map(pathlib.Path, sys.argv[1:])
request = urllib.request.Request(source.read_text().strip(), headers={"User-Agent": "SFA/1.12.0 (sing-box 1.12.0)"})
if request.type != "https":
    raise SystemExit("Ссылка на подписку должна начинаться с https://")
with urllib.request.urlopen(request, timeout=20) as response:
    subscription = json.load(response)

nodes = [
    node
    for node in subscription["outbounds"]
    if node["type"] in KINDS and node.get("tls", {}).get("enabled") and not node["tls"].get("insecure")
]
if not nodes:
    raise SystemExit("В подписке нет подходящих узлов")

config = {
    "log": {"level": "warn"},
    "dns": {"servers": [{"type": "local", "tag": "local"}]},
    "inbounds": [{"type": "mixed", "listen": "0.0.0.0", "listen_port": 2080}],
    "outbounds": [
        {
            "type": "urltest",
            "tag": "vpn",
            "outbounds": [node["tag"] for node in nodes],
            "url": "https://auth.openai.com/cdn-cgi/trace",
            "interval": "3m",
        },
        *nodes,
    ],
    "route": {
        "default_domain_resolver": "local",
        "rules": [{"domain_suffix": ALLOWED, "invert": True, "action": "reject"}],
        "final": "vpn",
    },
}
temporary = target.with_name(target.name + ".new")
with open(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as stream:
    json.dump(config, stream, ensure_ascii=False, indent=2)
temporary.replace(target)
print(f"Готово: узлов {len(nodes)}")
