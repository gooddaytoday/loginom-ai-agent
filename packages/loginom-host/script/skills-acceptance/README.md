# Проверки skills настоящей моделью

Запускать `bun script/skills-acceptance.ts` из `packages/loginom-host`.
Корпус — `packages/loginom-host/test/fixtures/skills-routing/cases.json`.
Результаты, профили, контейнеры и рабочие каталоги принадлежат этому запуску.
Пользовательский launcher и профили не изменяются.

```bash
bun script/skills-acceptance.ts \
  --interface run \
  --artifact /absolute/verified-cli-payload \
  --cli-image '<installed-seed-image>' \
  --output /absolute/new-results-directory \
  --model provider/model \
  --variant medium \
  --models-path /absolute/frozen-models.json \
  --cases default-node-purpose,default-unconfigured-arithmetic,text-read \
  --repeat 3
```

Для Desktop передать `--interface desktop --artifact /absolute/desktop-dist`
без `--cli-image`. Нужны Linux x64, `xvfb-run`, `strace`; для CLI — Docker.
`--headless` выбирает режим браузера; режим по умолчанию — с окном.
Desktop использует настоящий backend AppImage под изолированным Electron;
это отдельно от установленного DEB и матрицы дистрибутивов.

Секреты передаются только через stdin JSON:
`{ "apiKey": "<Help key>", "auth": { "type": "api", "key": "<provider key>" } }`.
Для существующего OAuth вместо API auth передать
`{ "type": "oauth", "access": "<access>", "refresh": "<refresh>", "expires": <milliseconds>, "accountId": "<optional account>" }`.
Авторизация копируется только в собственный профиль прогона; access и refresh
участвуют в проверке отсутствия секретов в результатах.
Подавать их из собственного приватного источника; не вводить ключи в argv,
окружение, git или shell history. Подключение здесь проверяется явно до
модельного хода: Help доступен по ключу, web login намеренно не настроен.
Обычные unconfigured-кейсы обходятся без настройки Loginom.

`--variant` передаётся в реальный CLI/HTTP prompt и записывается в результаты;
без него используется стандартный уровень модели. `--models-path` принимает
неизменный JSON каталога по абсолютному пути, сохраняет его копию и SHA256.
Без него используется каталог испытуемой сборки. Фоновое обновление каталога
отключено в обоих интерфейсах. Для текущих OpenAI прогонов использовать
`--model openai/gpt-6.1-sol --variant medium` и один снимок каталога.
Сравнение с прежними моделями не заменяет повтор обязательной матрицы.

CLI seed image должен содержать полную установленную Linux-сборку под
`/home/tester/.local/share/loginom-ai-agent-cli/<version>-<channel>`, пользователя
`tester`, `/usr/bin/strace` и пустой профиль. Сначала использовать штатный
installer в собственном build stage. Копировать установленное дерево в final
stage без `--chown`, сохраняя root-owned `chrome-sandbox` с mode `4755`.
Не включать credentials или пользовательский профиль в image. Адаптер
сверяет установленный manifest с полным проверенным payload и запускает
immutable image ID. Каждый повтор получает новый контейнер и профиль.

Скрипт сохраняет снимок корпуса, fixtures и собственного кода, версии и хэши,
активацию/digest skill, tool calls, исходный и итоговый SHA `.lgp`,
`strace` и PID/start-time наблюдения. В Desktop асинхронный prompt позволяет
сохранять промежуточные сообщения; неожиданные разрешения внешних путей
отклоняются только в своей сессии и записываются. Такая проверка не заменяет
проверку штатного одобрения пути в отдельном permission-кейсе.


Для текстовых путей Desktop подтверждает чтение только файла текущего хода
или его внешнего каталога через «Разрешить один раз». Доказательства сохраняют
запросы, решения и снимки разрешений. CLI даёт разрешение на внешний каталог
для `text-read` и `scenario-edit-local` в изолированном профиле.
`summary.json` отражает результат технических проверок. Итоговые ответы
модели проверяются вручную.

Для сценарного случая `scenario-create` передать
`--cases scenario-create --headless --package-container <own-test-server>`
и через приватный stdin дополнительно
`"connection": { "url": "http://localhost/app/", "username": "<account>", "password": "<password>" }`.
Для этого адаптера разрешены только `localhost`/`127.0.0.1`; удалённый
endpoint отклоняется до запуска контейнера и модели. Проверка подключения
должна подтвердить web login. Сценарный CLI получает
исходный CSV через настоящий `--file`, Desktop — original file part своей сессии; сценарные ходы используют `--auto`
в своём изолированном профиле.
Имена пакетов закреплены за output/case/attempt в каталоге тестового аккаунта.
Адаптер читает только этот `.lgp` через `docker cp` из
`/workdir/UserStorage/<account>/<own-name>.lgp`; сервер и его файлы не меняет.
Проверяются activation/digest, hash исходного CSV, настройки группировки,
выполнение и прочитанные Alpha=35, Beta=20, подтверждённое сохранение,
GUID узлов и их связь в фактическом ZIP/XML. На модельный сценарный ход
выделено 20 минут; исходный deadline-failure сохраняется отдельно. Terminal
receipt, финальный ответ и процессные наблюдения пишутся до assertions,
чтобы отказ построения также оставался доступен для review. `built.lgp`, структура и
`package-proof.json` остаются в evidence. Холодное повторное выполнение
отмечается отдельно как непроверенное; ответ модели также требует review.

Перед удалением собственного профиля оба адаптера копируют только внутренние
`execution-events.jsonl` в `internal-journals/`, с исходными относительными
путями, размером и SHA256 в `internal-journals.json`. Это сохраняет внутренний
step receipt при отказе, не меняя runtime и recovery. Auth и browser-profile
не копируются; symlink профиля/журнала и известный raw secret дают отказ.
Пустой список журналов допустим для кейса, не создающего browser runtime.

`scenario-modify` и `scenario-execute-save` сначала создают собственный пакет
импорта, затем используют его серверный путь в новом ходе той же сессии.
CSV прикладывается только к первому ходу. Второй ход требует исходный GUID,
подтверждённые точность чисел и сохранение после выполнения: строки
Alpha/10, Beta/20, Alpha/25; для калькулятора дополнительно amount_double=20/40/50.
Схема и связь калькулятора проверяются в физическом пакете. Подготовительный
импорт с неподтверждённой точностью записывает ограничение, а не доказательство
точных чисел. Поддельная граница calculator используется только в unit fixture;
она не заменяет live result.

`cold.mjs` — отдельный acceptance reader для сохранённого пакета SUM. Он
проверяет владение точным путём, открывает пакет в новой сессии, сверяет GUID,
выполняет без повторной настройки, читает точные35/20, закрывает пакет и
делает logout. PASS записывается после завершения Chromium и проверки PID/start-time.
Вход — приватный JSON stdin; resources/output абсолютные, localhost only,
outputDigest/case/attempt задают собственный путь. Этот reader не поставляется
и не является инструментом модели. Холодное выполнение иных схем требует
отдельной проверки; warm proof автоматически не меняется.

Корпус CLI и Desktop, TUI, команды, второй model smoke и установленная
Linux-матрица остаются самостоятельными проверками.
