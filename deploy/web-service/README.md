# Веб-сервис: контейнер на одного человека

Сервер агента с веб-интерфейсом и экран, на котором видно окно Loginom. [План](../../docs/superpowers/plans/2027-01-01-web-service-prototype.md).

| Адрес | Что |
| --- | --- |
| `127.0.0.1:18100` | интерфейс и API агента (`loginom-ai-agent-cli serve`) |
| `127.0.0.1:18101` | экран: `/websockify` и файлы noVNC. Человек работает через [studio/](studio/); `/vnc.html` — только для диагностики: раскладку он не выбирает, и русские буквы через него не вводятся |

Образ `loginom-web-proto:0.5.0-4` собран из ветки `web-service`. Отличия от Desktop и CLI включает
`LOGINOM_AI_AGENT_LIVE_WINDOW=1`:

- защита окна от одновременных действий и плашка агента, как в Desktop;
- новые вкладки Chromium закрываются, а их адреса уходят странице `studio/` и открываются в браузере человека. Вкладок и
  адресной строки страница не показывает, и вторая вкладка закрыла бы Loginom без возврата;
- файл, который человек скачал в окне или агент выгрузил по его просьбе, копируется в `/data/work/.downloads`, и страница
  `studio/` сохраняет его в «Загрузки» человека. Копия живёт десять минут.

## Сборка

Не на сервере. Нужны Bun 1.4.4 (baseline), Node 24.19.0, Chromium из `packages/product/loginom-release.json`, а для
`loginom-ai-agent-pty` — Rust 1.90.0 и Zig 0.16.0. Откуда их брать и чем сверять — `.github/actions/setup-loginom-inputs`,
`setup-bun` и `setup-rust-pty`. Всё лежит вне репозитория, в каталоге `$BUILD`:

```sh
export BUILD=$HOME/loginom-web-build
export PATH=$BUILD/tools/bun-linux-x64-baseline:$BUILD/tools/node-v24.19.0-linux-x64/bin:$PATH
export LOGINOM_AI_AGENT_NODE_SOURCE=$BUILD/tools/node-v24.19.0-linux-x64/bin/node
export LOGINOM_AI_AGENT_BROWSER_SOURCE=$BUILD/browsers   # в нём chromium-1246/chrome-linux64
export LOGINOM_AI_AGENT_PTY_BIN=$BUILD/pty-target/release/loginom-ai-agent-pty   # cargo build --locked --release в packages/process-daemon
export LOGINOM_AI_AGENT_BUN_BASELINE_ARCHIVE=$BUILD/dl-bun/bun-linux-x64-baseline.zip
export LOGINOM_AI_AGENT_CHANNEL=prod LOGINOM_AI_AGENT_VERSION=0.5.0
```

Из корня репозитория. Штатный сборщик всегда передаёт `--skip-web-ui`, и его `serve` отвечает на `/` кодом 404. Поэтому
сборок две: первая даёт ресурсы, вторая той же командой без этого флага — программу с интерфейсом. Каталог `out/cli` не
должен существовать, а файлы репозитория не должны меняться, пока идёт первая сборка.

```sh
bun install --frozen-lockfile
(cd packages/loginom-runtime/client && npm ci --ignore-scripts --omit=dev --workspaces=false)
mkdir -p $BUILD/out $BUILD/bun-cache
bun packages/loginom-host/script/build-cli.ts $BUILD/out/cli --no-archive

# Bun берёт из bun-cache проверенный файл и не скачивает свой
ln -f $BUILD/tools/bun-linux-x64-baseline/bun $BUILD/bun-cache/bun-linux-x64-baseline-v1.4.4
(cd packages/cli && BUN_INSTALL_CACHE_DIR=$BUILD/bun-cache LOGINOM_AI_AGENT_TARGET=linux-x64-baseline \
  bun script/build.ts --standalone --single --skip-install --outdir=$BUILD/out/web)

docker build -t loginom-web-proto:0.5.0-4 --build-context cli=$BUILD/out/cli \
  --build-context web=$BUILD/out/web/cli-linux-x64-baseline deploy/web-service
```

На сервер образ переносят через `docker save` и `docker load`, вместе с `compose.yaml`, `seccomp.json`, `chromium-policy.json` и `vpn/`.

## Запуск

Секреты — в каталоге вне Git, один на агента и VPN. Образец — [agent.env.example](agent.env.example).

```sh
export LOGINOM_WEB_SECRETS=/etc/loginom-web   # root, 0700
install -m 600 agent.env.example $LOGINOM_WEB_SECRETS/agent.env   # затем вписать пароль
docker compose up -d                                              # с VPN: -f compose.yaml -f vpn/compose.yaml
```

Дальше всё настраивается в интерфейсе: «Подключение Loginom» и «Настройки → Провайдеры».

У профиля один писатель. Команды CLI выполняются только при остановленном сервере, иначе том занят:

```sh
docker compose stop
docker compose run --rm agent loginom status   # так же loginom setup, auth login
docker compose up -d
```

## Люди и места

Второй вариант, для нескольких человек: [places.compose.yaml](places.compose.yaml). Портал
([services/web-portal](../../services/web-portal)) знает людей и номера их мест, nginx по номеру подставляет порт и пароль
([agent.loginom.ai-places.conf](nginx/agent.loginom.ai-places.conf)), помощник с доступом к Docker запускает и
останавливает места.

```sh
# Образ портала, не на сервере
(cd services/web-portal && bun run build && mkdir -p $BUILD/portal && cp -r dist static $BUILD/portal/)
docker build -t loginom-web-portal:0.1.0 -f deploy/web-service/portal/Dockerfile $BUILD/portal
```

В `$LOGINOM_WEB_SECRETS` лежат `portal.env` (`PORTAL_SMTP_URL`, `PORTAL_MAIL_FROM`) и `place-N.env`
(`LOGINOM_AI_AGENT_PASSWORD`), в `/etc/nginx/loginom-agent/` — `places.conf` с теми же паролями. Сколько мест работает
одновременно, задаёт `PORTAL_CAPACITY` в файле `.env` рядом с compose: на сервере с 6 ГБ — одно. Пока почты нет, вместо
`PORTAL_SMTP_URL` указывают `PORTAL_MAIL_DIR`, каталог внутри контейнера портала, и письма складываются туда.

Место 1 — то, что описано в `compose.yaml`, с выходом к модели. Свободные места раздаются по порядку номеров, поэтому
владелец регистрируется первым.

```sh
install -m 644 places-firewall.service /etc/systemd/system/loginom-places-firewall.service
systemctl enable --now loginom-places-firewall   # до первого места: без правил оно видит порты сервера
docker compose -f places.compose.yaml up -d portal helper
```

Новое место: `./place-disk.sh N 10G` (вместе диски мест не должны превышать свободное место сервера), сервис `place-N` по образцу, строки в `places.conf`, номер в `PORTAL_PLACES`. Учётную запись Loginom создают в
«Администрирование → Пользователи», логин и пароль передают через stdin, в командах их не видно:

```sh
docker compose -f places.compose.yaml create place-N
docker compose -f places.compose.yaml run --rm -T place-N loginom setup --headless --stdin-json --format json < place-N.json
```

Люди:

```sh
docker exec loginom-web-portal bun admin.js invite "Анна, аналитик"   # код приглашения, показывается один раз
docker exec loginom-web-portal bun admin.js people
docker exec loginom-web-portal bun admin.js block anna@example.com    # затем docker stop agent-place-N
```

Место удалённого человека само никому не достаётся. Сначала его опустошают: диск, папка и учётная запись в Loginom. Потом
`admin.js release N`. Прежний логин Loginom повторно не выдают: новый пользователь получит папку старого.

## Остановка и откат

```sh
docker compose stop      # профиль закрывается за секунды
docker compose down      # убрать контейнер; данные остаются в томе loginom-web_data
docker compose down -v   # удалить и данные: разговоры, пароль Loginom, вход в ChatGPT
```

Откат на прежний образ: вернуть его тег в `compose.yaml` и повторить `docker compose up -d`. Перед обновлением сохраните
том: новая версия может изменить базу.

После аварийной остановки профиль открывается сам. Если в журнале `PROFILE_BUSY … has no owner file`, автоматика не может
проверить владельца. Убедитесь, что контейнер остановлен и других с этим томом нет (`docker ps -a --filter volume=loginom-web_data`),
и уберите замок:

```sh
docker compose stop
docker run --rm --entrypoint rm -v loginom-web_data:/data loginom-web-proto:0.5.0-4 -r /data/profile/.writer
docker compose up -d
```

## Безопасность

- Песочница Chromium работает через пространства имён пользователя. [seccomp.json](seccomp.json) — стандартный профиль
  Docker (`moby/profiles`, `seccomp/v0.2.3`) и два правила: `clone`/`unshare` только для user, PID и network, и `chroot`.
- `apparmor=unconfined`, `no-new-privileges`, `--privileged` и `--no-sandbox` не ставить. С первым на Ubuntu 24.04+
  песочница не запустится.
- Пароль Loginom лежит в томе `/data` открытым текстом. [chromium-policy.json](chromium-policy.json) не даёт человеку у
  экрана открыть в Chromium `file://` и инструменты разработчика.
- Модель и вход в ChatGPT идут через `HTTPS_PROXY`. Если посредник недоступен, запрос к модели падает, а не идёт напрямую.
  Chromium с Loginom ходит мимо посредника всегда.
