# Linux: сборка и проверка

Цель — Ubuntu 22.04+ и Debian 12+, x86_64. Windows и macOS собираются и отлаживаются на отдельных машинах по соседним инструкциям. Основной Linux-пакет — DEB; AppImage — дополнительный переносимый вариант. Выполненные проверки и их границы приведены в [итоговом отчёте от 16 сентября 2026](reports/2026-09-16-linux/report.md).

## Требования

- **DEB:** `sudo apt install ./loginom-ai-agent-linux-amd64.deb` установит пакет и его зависимости. Ничего вручную устанавливать не нужно.
- **AppImage:** для запуска без предварительного извлечения нужна библиотека FUSE 2 (`libfuse.so.2`), для безопасного сохранения пароля — утилита `secret-tool`. AppImage не устанавливает эти зависимости:
  - Ubuntu 22.04 / Debian 12: `sudo apt install libfuse2 libsecret-tools`.
  - Ubuntu 24.04+ / Debian 13+: `sudo apt install libfuse2t64 libsecret-tools`.
  - Fedora: `sudo dnf install fuse fuse-libs libsecret`.

Для сохранения пароля в пользовательском сеансе должен работать Secret Service, например GNOME Keyring. Если форма сообщает, что безопасное хранилище недоступно, установите `secret-tool` командой для своей системы, разблокируйте связку ключей сеанса и перезапустите Desktop. При этой ошибке приложение не сохраняет пароль открытым текстом.

AppImage также требует системные библиотеки GTK, NSS, GBM и ALSA. Для ALSA нужна настоящая библиотека: `libasound2t64` на Ubuntu 24.04+/Debian 13+, `libasound2` на Ubuntu 22.04/Debian 12; OSS shim её не заменяет.

## Сборка

Из корня репозитория установите workspace-зависимости командой `bun install --frozen-lockfile` с Bun 1.4.4. Для сборки runtime нужны Node 24.19.0 и Chromium revision 1246; точные хеши и версии находятся в `packages/product/loginom-release.json`. В `PATH` на время сборки нужны закреплённые `bun`, `bunx`, `node` и `npm`.

Затем установить зависимости клиента Dock закреплённым Node, как в CI (`.github/actions/setup-loginom-inputs`). Без них `bun run build` завершается ошибкой `Could not resolve "yaml"`. Из `packages/loginom-runtime/client`:

```sh
npm ci --ignore-scripts --omit=dev --no-audit --fund=false --workspaces=false
```

Из корня репозитория. Подготовьте закреплённые Node и Chromium до запуска, а в
`LOGINOM_AI_AGENT_PTY_BIN` передайте абсолютный путь к продуктовой сборке
`loginom-ai-agent-pty` Linux x64 из шага `Select the product pty` в
`.github/workflows/loginom-linux.yml`. `NODE_OPTIONS` задаёт лимит кучи V8 для
сборки electron-vite.

```sh
export NODE_OPTIONS=--max-old-space-size=6144
export LOGINOM_AI_AGENT_CHANNEL=prod
: "${LOGINOM_AI_AGENT_VERSION:?Задайте версию продукта для комплекта Desktop и CLI}"
export LOGINOM_AI_AGENT_VERSION
export LOGINOM_AI_AGENT_NODE_SOURCE=/absolute/cache/node-v24.19.0-linux-x64/bin/node
export LOGINOM_AI_AGENT_BROWSER_SOURCE=/absolute/cache/browsers
export LOGINOM_AI_AGENT_PTY_BIN=/absolute/cache/pty/loginom-ai-agent-pty
export CSC_IDENTITY_AUTO_DISCOVERY=false
LOGINOM_AI_AGENT_TARGET=linux-x64-baseline bun run --cwd packages/cli build --skip-install --skip-web-ui
test -x packages/cli/dist/cli-linux-x64-baseline/bin/opencode
(
  cd packages/desktop
  export LOGINOM_AI_AGENT_TARGET=linux-x64
  "$LOGINOM_AI_AGENT_NODE_SOURCE" node_modules/electron/install.js
  bun run build
  bun x --no-install electron-builder --linux deb --x64 --publish never --config electron-builder.config.ts
)
```

В `LOGINOM_AI_AGENT_BROWSER_SOURCE` укажите каталог с полным Chromium.
В `LOGINOM_AI_AGENT_NODE_SOURCE` укажите `bin/node` из полного дистрибутива
Node.js. Сборка ищет npm рядом с ним по пути `../lib/node_modules/npm/bin/npm-cli.js`.

Штатный installer зависимости Electron подготавливает её `dist`, необходимый release manifest. Упаковщик скачивает собственный Electron отдельно и не заменяет этот шаг.

DEB появится в `packages/desktop/dist/loginom-ai-agent-linux-amd64.deb`.
Desktop для цели `linux-x64` берёт уже собранный CLI из
`packages/cli/dist/cli-linux-x64-baseline`. Укажите одну продуктовую версию
в `LOGINOM_AI_AGENT_VERSION` до начала обеих сборок. После упаковки проверьте
фактические версии из корня репозитория.

```sh
desktop_version=$(dpkg-deb -f packages/desktop/dist/loginom-ai-agent-linux-amd64.deb Version) &&
cli_version=$(packages/cli/dist/cli-linux-x64-baseline/bin/opencode --version) &&
test "$desktop_version" = "$LOGINOM_AI_AGENT_VERSION" &&
test "${cli_version##* v}" = "$LOGINOM_AI_AGENT_VERSION"
```
Чтобы получить все Linux-форматы (AppImage, DEB и RPM), из `packages/desktop`
вместо прямого вызова `electron-builder` выполните `bun run pack`, как в CI.
Runtime вне ASAR включает собственные Node, Playwright/MCP, Chromium и исходники клиента Dock. Ресурсы проверяются по `resource-manifest.json`. При первом запуске не выполняется установка npm или браузера.

Начиная с 0.1.3, production DEB устанавливает файлы в `/opt/loginom-ai-agent`; название в меню остаётся `Loginom AI Agent`. При обновлении dpkg удаляет старый `/opt/Loginom AI Agent`, профиль пользователя не переносится и не удаляется.

Sandbox Chromium остаётся включённым; запуск root и `--no-sandbox` не являются допустимыми обходами ошибок приёмки.

Исходный архив создавать из того же проверенного commit:

```sh
git archive --format=tar.gz --output=packages/desktop/dist/loginom-ai-agent-"$LOGINOM_AI_AGENT_VERSION"-source.tar.gz HEAD
```

Команда выполняется из корня репозитория. После фиксации всех build inputs и завершения сборки, из `packages/desktop`:

```sh
bun scripts/release/write-manifest.ts --target linux-x64 --version "$LOGINOM_AI_AGENT_VERSION" --channel prod --dist dist --resources resources/loginom --output dist/release-manifest.json
bun scripts/release/verify-artifact.ts --manifest dist/release-manifest.json --artifact dist/loginom-ai-agent-linux-amd64.deb --report dist/static-deb.json
(
  umask 022
  bun scripts/release/verify-artifact.ts --manifest dist/release-manifest.json --artifact dist/loginom-ai-agent-linux-x86_64.AppImage --report dist/static-appimage.json
)
```

Статический verifier использует `dpkg-deb` и `unsquashfs`; извлечённый код не исполняется. Только проверка AppImage запускается с обычной маской: непривилегированный `unsquashfs` применяет текущую umask к извлечённым modes, поэтому 077 даёт ложный отказ public permissions. Временный каталог извлечения остаётся закрытым; упаковка и ключи этим не меняются. Manifest для dirty tree намеренно не выпускается: незакоммиченные build inputs сначала должны получить воспроизводимый commit. Неподписанные локальные артефакты обозначаются `unsigned`.

## Docker

```sh
bun test/loginom/docker/run-matrix.ts --artifact dist/loginom-ai-agent-linux-amd64.deb --output dist/linux-matrix
```

Матрица: Ubuntu 22.04, 24.04, 26.04; Debian 12 и 13. Каждый образ устанавливает DEB в чистую ОС. Затем тест работает как UID 1200, с отключённой сетью, запускает встроенный Chromium с sandbox и настоящий Electron-мастер. Проверяются все resource hashes, четыре поля, начальные значения и отсутствие секретов/placeholder пароля. `--only ubuntu22` ограничивает диагностический прогон одной системой. Отчёт и отдельные build/smoke logs сохраняются в указанном каталоге.

Для каждого прогона укажите новый каталог `--output`. Для параллельной работы задайте собственный `--image-prefix`, например
`loginom-package-docs-<source-sha>`, и отдельный `--output`: runner не заменит
Docker tags другого направления. Каталоги результатов и artifact остаются
абсолютными; существующие чужие images/containers не удалять.

Docker запускается с `--init` для корректного Xvfb startup, `seccomp=unconfined` и `apparmor=unconfined`, чтобы ограничения контейнера не запрещали Chromium создавать собственные namespaces. Это параметры тестовой среды, а не отключение sandbox браузера. Во время построения одноразового образа dpkg использует `--force-unsafe-io` для сокращения fsync на диске Docker. Проверки надёжности хранилища приложения выполняются отдельно с обычным fsync.

Контейнеры не доказывают работу физических GPU, Wayland/portal, AppArmor политики конкретного desktop-дистрибутива, системного keyring или автообновления. Эти пункты проверяются нативно.

## B3.3 — снимки Desktop

Подготовьте `0.3.9`, `0.4.3` и `0.4.5` из релизных AppImage с проверенными контрольными суммами. Создавайте снимки в отдельных временных HOME и XDG в среде, где доступен только loopback. Нужен синтетический профиль с четырьмя сессиями, одним вложением и тестовыми ключом модели и паролем Loginom. Подходят снимки LAB-3499 для 0.3.9 и 0.4.3. Для нового снимка укажите в `old` URL Loginom отдельно от порта, на котором этот драйвер поднимает модель.

Для 0.3.9 настройте `127.0.0.1 app.loginom.ai` в `/etc/hosts` отключённой от сети гостевой системы до создания снимка и сохраните эту привязку для прогона. Правило переносит подключение к `app.loginom.ai` из профиля без отметки миграции 0.4.0. Для готового снимка 0.3.9 из LAB-3499 используйте ту же привязку.

```bash
loginom_host=127.0.0.1
if [[ $RELEASE == 0.3.9 ]]; then loginom_host=app.loginom.ai; fi
node scripts/live-profiles/live.mjs old --app "$RELEASE_APP" --label "$RELEASE" --state "$OLD" \
  --model test/fixture --connection-url "http://$loginom_host:19745/app/"
```

Используйте Node из ресурсов AppImage. Источник пароля — запись, сохранённая старым Desktop. После закрытия старого приложения скопируйте `old.json`, `pristine/` и всю папку `loginom/connection/` из `.places.desktop` в `$SNAPSHOTS/$RELEASE`. Сохраняйте владельца запуска и режимы `0700` для каталога подключения и `0600` для его файлов.

```bash
umask 077
snapshot="$SNAPSHOTS/$RELEASE"
mkdir -p "$snapshot"
desktop=$(jq -er .places.desktop "$OLD/old.json")
cp -a "$OLD/old.json" "$OLD/pristine" "$desktop/loginom/connection" "$snapshot/"
url=$(jq -er .url "$snapshot/connection/connection.json")
port=${url%/app/}
port=${port##*:}

config="$snapshot/pristine/config/loginom-ai-agent.jsonc"
jq --arg base "http://127.0.0.1:$port/v1" '
  .model = "test/fixture"
  | .provider.test = (.provider.test // .provider.b33stub)
  | .provider.test.models.fixture = (.provider.test.models.fixture // .provider.test.models["b33-model"])
  | .provider.test.options.baseURL = $base
  | del(.provider.b33stub, .provider.test.models["b33-model"])
' "$config" > "$config.tmp" && mv "$config.tmp" "$config"
auth="$snapshot/pristine/data/auth.json"
jq 'if has("b33stub") then .test = .b33stub | del(.b33stub) else . end' "$auth" > "$auth.tmp" &&
  mv "$auth.tmp" "$auth"
jq --argjson port "$port" '.model = "test/fixture" | .modelPort = $port' "$snapshot/old.json" > "$snapshot/old.tmp" &&
  mv "$snapshot/old.tmp" "$snapshot/old.json"
```

Меняются только настройки синтетического провайдера в копии. SQLite, пароль Loginom и значение тестового ключа остаются исходными. Драйвер обслуживает форму Loginom на `/app/` и модель на `/v1` одним слушателем. Запускайте его из корня репозитория в той же изолированной среде от обычного пользователя с рабочим Chromium sandbox. Каждый запуск получает новую папку доказательств.

```bash
scripts/candidate-check/b33-desktop-linux.sh "$DESKTOP" "$SNAPSHOTS" "$EVIDENCE"
```

### LIFE-01 в Xvfb/Fluxbox

1. После запуска Fluxbox дождитесь, пока `xprop -root _NET_SUPPORTING_WM_CHECK` вернёт XID окна оконного менеджера. Проверьте, что `xprop -id "$wm" _NET_SUPPORTING_WM_CHECK _NET_WM_NAME` возвращает тот же XID и имя Fluxbox. Затем запустите приложение с отдельными HOME и XDG в контейнере без внешней сети.
2. Найдите основное окно приложения по его PID и классу. Дождитесь появления его XID в `_NET_CLIENT_LIST`, активируйте его через `xdotool windowactivate --sync "$window"` и сверьте XID с `_NET_ACTIVE_WINDOW` и `xdotool getwindowfocus`. Закройте активное окно командой `xdotool key alt+F4`. Если оконный менеджер не готов или перед отправкой клавиш не удалось подтвердить активное окно, отметьте сбой стенда и сохраните свойства X11.
3. Проверьте код выхода 0. Через 5 секунд после завершения проверьте отсутствие живых процессов приложения, фоновой службы и её потомков. Откройте приложение снова с тем же профилем, проверьте сохранённую настройку и отсутствие повторного мастера. Для каждой связки ОС и формата пакета зафиксируйте результаты трёх закрытий и остаток процессов после каждого.

При тайм-ауте запишите время от старта до появления окна и до команды закрытия, XID, свойства окна и доставку `WM_DELETE_WINDOW` или событие Electron `close`. В LAB-3087 X11 записал `_NET_CLOSE_WINDOW` от `wmctrl -ic` за 707 мс до того, как Fluxbox переподчинил окно своей рамке. У корневого окна ещё отсутствовал `_NET_SUPPORTING_WM_CHECK`, доставки `_NET_CLOSE_WINDOW` и `WM_DELETE_WINDOW` не было. После готовности Fluxbox `Alt+F4` на том же окне дал `WM_DELETE_WINDOW`, выход с кодом 0 и остаток 0. `xdotool windowclose` вызывает `XDestroyWindow` и для LIFE-01 непригоден. [Спецификация EWMH](https://specifications.freedesktop.org/wm-spec/latest/ar01s04.html) · [Реализация xdotool](https://github.com/jordansissel/xdotool/blob/main/xdo.c#L1857-L1861)

## Нативные проверки

`test/loginom/product-skills-smoke.mjs` проверяет холодное обнаружение bundled
skills и фильтр `.lgp` в composer. `test/loginom/package-docs-permissions.mjs`
проверяет отправленное оригинальное вложение, разрешение/отказ чтения текстового
пути и явные read/edit deny через GUI. Для каждого запуска задать абсолютные `LOGINOM_AI_AGENT_TEST_EXECUTABLE`,
`LOGINOM_AI_AGENT_TEST_RESOURCES` и новый `LOGINOM_AI_AGENT_TEST_ARTIFACTS`, затем
из `packages/desktop` выполнить `xvfb-run -a <pinned-node> <test-path>` как nonroot.
Второй тест использует управляемый provider и проверяет механику прав доступа;
выбор skill живой моделью и OS file picker проверяются отдельно. Оба теста
сохраняют sampling собственных процессов и запрещают `--no-sandbox`.

Для проверки видимой диагностики подмены bundled skills и команд первый тест
запустить с `LOGINOM_AI_AGENT_TEST_RESERVED_SKILLS=1`. Он создаёт только свои
внешние copies/config, требует trusted catalog и активные уведомления для
canonical/obsolete имён, сохраняет screenshots и удаляет свой temporary root.

Проверку целостности в GUI тот же driver запускает с
`LOGINOM_AI_AGENT_TEST_SKILL_DAMAGE=modified`, `missing` или `unlisted`.
В этом режиме EXECUTABLE должен указывать `linux-unpacked/loginom-ai-agent`:
driver копирует весь unpacked artifact в свой temporary root и повреждает
только эту копию. Исходные DEB/AppImage/resources не изменяются. Проверяются
reinstall diagnostic, отсутствие bundled skills/команд и внешнего fallback;
видимые передние уведомления читаются и закрываются обычными GUI-действиями.
Это контролируемая повреждённая копия native Desktop, отдельная от проверки
неизменного установленного артефакта.

Native TUI проверяет `packages/opencode/test/cli/tui/package-docs-pty.py`:
из `packages/opencode` задать абсолютные `--binary`, новый `--artifacts` и
`--attachment paste`/`mention` либо `--text-permission allow`/`deny`.
`--reserved-diagnostics skills`/`commands` создаёт только собственные внешние
коллизии и требует видимое предупреждение. `--modified-skill` вместе с paste
и reserved skills проверяет отказ без fallback через собственную копию
resources и CLI_BUNDLE. Python — внешний test driver; продукт использует
поставляемый Node. Provider управляемый, естественная активация проверяется
отдельно; sampling процессов и profile cleanup сохраняются в evidence.

CLI startup/Help/exit проверить из `packages/opencode` командой
`bun test test/cli/standalone-preflight.test.ts -t 'ordinary standalone chat reaches|real Help refusal|lazy scenario preparation|Help preflight stays'`
с абсолютными `LOGINOM_AI_AGENT_TEST_CLI_BIN` и `LOGINOM_AI_AGENT_TEST_NODE`.
Native режим покрывает восемь случаев через compiled ресурсы: обычный чат без
Loginom, Help refusal при обычном ответе, lazy exit2/exit1, явный automation
preflight ready/cancel/unavailable и обычный ответ при unavailable Help.
Endpoint меняется только в собственной копии manifest; browser/knowledge entry
сохраняются настоящими, PATH продукта `/nonexistent`, DISPLAY отсутствует.
Проверяются результаты, profile release и отсутствие runtime directory;
этот адаптер не делает process sampling и не заменяет browser cleanup gate.
Остальные source cases, включая искусственный browser refusal, strict recovery
и management validation, этот выбор не запускает. Без CLI_BIN весь файл
остаётся source regression suite.

`test/loginom/gui-smoke.mjs` запускается закреплённым Node под Xvfb либо в отдельной Wayland-сессии. `LOGINOM_AI_AGENT_TEST_EXECUTABLE` указывает установленный бинарник; без переменной проверяется локальная сборка. `LOGINOM_AI_AGENT_TEST_CONFIG` — абсолютный путь к приватному тестовому конфигу Dock с разрешённой passwordless учётной записью. Значение ключа не передаётся в аргументах процесса или выводе. Проверка использует отдельный временный профиль, выполняет check/save, проверяет plaintext/0600 и повторный запуск без мастера.

Для [#1202](https://github.com/gooddaytoday/loginom-ai-agent/issues/1202) задать `LOGINOM_AI_AGENT_TEST_DEFAULT_CONNECTION=1`. Этот сценарий использует предзаполненные поля и встроенный ключ справки. Он проверяет, что после выхода без сохранения мастер появляется снова, отдельная проверка не создаёт файл и после сохранения Desktop открывается без мастера.

Для Wayland указать `LOGINOM_AI_AGENT_TEST_WAYLAND=1`, `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`, `XDG_SESSION_TYPE=wayland`, убрать `DISPLAY`. Проверка в headless Weston подтверждает использование протокола Wayland, но не заменяет пользовательский сеанс GNOME/KDE. Если Weston извлечён из пакетов без системной установки, его модули можно задать через `WESTON_MODULE_MAP` — пары `имя=путь`, разделённые `;` ([исходный загрузчик Weston](https://cgit.freedesktop.org/wayland/weston/tree/libweston/compositor.c)).

`bun test/loginom/runtime-acceptance.ts` с приватным `LOGINOM_AI_AGENT_TEST_CONFIG` выполняет разрешённый реальный сценарий: два разных исходных `sales.csv`, загрузка с проверкой SHA256, импорт, группировка с итогами 55/101, сохранение, явное закрытие пакета и открытие в новом процессе. При неопределённом исходе тест останавливается и сохраняет отдельные receipts; повтор такой операции автоматически не допускается. Пакеты и загруженные файлы имеют уникальные имена и остаются для проверки. Тест не удаляет пользовательские файлы.

## Настройки и восстановление

Desktop prod хранит профиль в `${XDG_CONFIG_HOME:-~/.config}/com.loginom.aiagent`; beta/dev имеют собственные app IDs. Приватная конфигурация Loginom: `loginom/connection/connection.json`, ожидающая замена — `pending.json`, прежние поколения — `generations/`. В Linux секреты сохраняются открыто с правами 0600 в каталоге 0700, согласно принятому решению.

Перед отправкой tool call main сохраняет маркер. После аварии не подтверждённые маркеры блокируют новые операции Loginom и применение pending-подключения. В настройках пользователь проверяет фактический результат в Loginom и явно завершает восстановление. Это не подтверждает успех старой операции и не повторяет её. Старая история и receipts сохраняются в отдельных каталогах попыток. Остальные модельные чаты продолжают работать.

Удаление DEB удаляет приложение, но сохраняет пользовательские настройки и историю. Существующие OpenCode wrapper/desktop и репозиторий Dock не удаляются автоматически. Автообновление пользовательской сборки отключено до настройки собственного публичного feed. Изолированный тест N→N+1 уже выполнен; проверка отсутствия обновлений не засчитывается за этот тест.

## Аварийное завершение родителя runtime

Из `packages/desktop`, с закреплённым Bun в PATH:

```sh
LOGINOM_AI_AGENT_TEST_CONFIG=/path/to/private/config.json bun test/loginom/parent-crash.ts
```

Тест авторизует изолированный runtime, фиксирует только собственное дерево процессов, завершает родителя supervisor и требует выхода всех живых потомков за 20 секунд. Бизнес-операции не повторяются. Локальная проверка отслеживала 12 процессов и не оставила живых потомков. Независимое открытие сохранённых пакетов с итогами 55 и 101 проверяется отдельным A/B-сценарием.


## Проверка собственного обновления

В репозитории есть [воспроизводимый тест AppImage N→N+1](../../../packages/desktop/test/loginom/updater/README.md). Он создаёт только изолированные тестовые сборки с локальным feed, проверяет повреждённый SHA512 и чужие targets/channels, обновляет приложение и проверяет сохранность настройки и сообщения чата. В пользовательской сборке feed остаётся отключённым; публикация отдельно не выполнялась.


## Прокси через окружение (с 0.1.9)

Автоматический импорт системных настроек GNOME/Windows/macOS отменён. Desktop и CLI
используют явные HTTP_PROXY, HTTPS_PROXY и NO_PROXY, как OpenCode. Chromium сохраняет
собственное системное обнаружение; его сетевое поведение не равно поведению Node.
Для backend и OAuth настройка прокси только в интерфейсе ОС недостаточна.
Передавайте переменные процессу приложения, сохраняя localhost/127.0.0.1/::1 в NO_PROXY.

Причина возврата, ограничения и будущие варианты описаны в
[решении по прокси](../../superpowers/specs/2026-09-22-proxy-policy.md).
Отчёт Linux 0.1.1 ниже является исторической приёмкой прежнего поведения.

Проверка транспорта с локальными HTTP/HTTPS-серверами и временным сертификатом (нужен `openssl`), из `packages/desktop`:

```sh
LOGINOM_AI_AGENT_TEST_NODE=/absolute/path/to/pinned/node /absolute/path/to/pinned/node test/loginom/environment-proxy.ts
```

Проверка ChatGPT через настоящий backend в отдельном пустом профиле:

```sh
LOGINOM_AI_AGENT_TEST_EXECUTABLE='/opt/Loginom AI Agent/loginom-ai-agent' \
xvfb-run -a /absolute/path/to/pinned/node test/loginom/chatgpt-proxy.mjs
```

Последняя проверка обращается к OpenAI: получает device-код (не печатает его) и отправляет заведомо неверный browser authorization code. Ожидаются HTTP 200 для начала device flow и `401 token_expired` для обмена неверного кода. Это доказывает доступ к обоим маршрутам, но **не заменяет вход пользователя**. OAuth-токены пользователя тест не читает и не сохраняет.


## Приёмка исправления масштаба (2026-09-24)

Обязательная матрица и текущие исходные доказательства: [browser-scale](browser-scale.md).
Исторические результаты этого runbook не подтверждают исправленный payload.
