# Шлюз C — финальный прогон на кандидате

45 строк взяты из [матрицы PR #1643](https://github.com/gooddaytoday/loginom-ai-agent/blob/f6aceade1ea60522d4f5aa8971815cd8e3e7184e/docs/testing/loginom-ai-agent/reports/2026-12-01-gate-c.md). В-122 задаёт сравнение с 0.4.3, В-123 — Terra 6.1 для живых прогонов, В-125 — сценарии 1, 2, 4 и 7–10. Приёмка установленной macOS отнесена к этапу G по В-86. Для каждой строки запишите статус, фактическое наблюдение, SHA кандидата, SHA-256 использованного пакета и ссылку на доказательство в финальном отчёте. Предварительные карточки в таблице дают методику и исходные данные для повтора.

## До фиксации кандидата

1. Подготовить одноразовые профили, образы Linux, снимки Windows, разрешённые учётные записи и входы из LAB-2240, LAB-3045, LAB-2289, LAB-2818 и LAB-2819. Сверить имена кейсов, входы, ожидаемые результаты и надёжность драйверов офлайн. Для CLI заранее разместить Bun 1.4.4, Node 24.19.0, закреплённый Chromium и PTY из CI с контрольными суммами. Ожидания и данные независимых проверок хранить отдельно от входов модели.
2. Зафиксировать полный `CANDIDATE_SHA` и опубликованный `CANDIDATE_REF` на нём. Собрать через `loginom-release.yml` Linux x64 DEB, AppImage и standalone CLI TAR.GZ, Windows x64 NSIS EXE и CLI ZIP. Взять также macOS arm64 DMG, ZIP и CLI TAR.GZ из того же CI для машинных проверок и передачи на этап G. Сохранить комплекты манифестов, архивы исходников, `SHA256SUMS.txt`, версию, канал, архитектуру, run ID и attempt. Использовать установщики с неизменёнными байтами и сверять SHA-256 после доставки на каждый хост.
3. Подготовить два варианта обновления того же SHA. CI собирает `dev`. Для установки поверх Linux 0.4.3 нужны `prod` DEB и AppImage, для Windows 0.4.4 — `prod` NSIS. Собрать Linux из чистого checkout по [linux.md](linux.md#сборка) с Bun 1.4.4 и теми же pinned inputs, включая комплектный CLI по шагам `loginom-linux.yml`. Для Windows использовать команду ниже на выделенной сборочной машине с pinned inputs из [windows.md](windows.md#6-если-агенту-потребуется-собрать-исправление). Для AppImage заранее подготовить изолированную тестовую ленту из LAB-2871/LAB-3357 с доверием у исходной версии. Подготовить проверенные установщики 0.4.3, Windows 0.4.4, копии профилей 0.3.9/0.4.3 для Linux и 0.4.2 для Windows. Внести отдельные SHA-256 для вариантов `prod`, старых установщиков, тестовых метаданных ленты и, если нужен для CON-03/08, тестового DEB. Указать для каждого варианта связь с SHA исходников и границу прогона.
4. На каждый хост передать имена файлов и SHA-256, для Windows также состояние Authenticode. В отчёт внести **имя файла, SHA-256, версию/канал, архитектуру, SHA исходников и ссылку на манифест/прогон**. Данные для входа передать отдельно через разрешённый канал.

Из чистого checkout на `CANDIDATE_SHA`, с уже заданными переменными и абсолютным каталогом `EVIDENCE` вне checkout:

```bash
test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"
test -z "$(git status --porcelain)"
test "$(bun --version)" = 1.4.4
bun install --frozen-lockfile

# Запуск оператором после фиксации ref. RUN и CLIENT_RUN — номера полученных прогонов.
test "$(gh api "repos/gooddaytoday/loginom-ai-agent/commits/$CANDIDATE_REF" --jq .sha)" = "$CANDIDATE_SHA"
gh workflow run loginom-release.yml --ref "$CANDIDATE_REF"
gh workflow run loginom-client-full.yml --ref "$CANDIDATE_REF"
gh run view "$RUN" --json headSha,conclusion,jobs,url
gh run view "$CLIENT_RUN" --json headSha,conclusion,jobs,url
gh run download "$RUN" --name "loginom-candidate-$CANDIDATE_SHA" --dir "$EVIDENCE/ci/candidate"
(cd "$EVIDENCE/ci/candidate" && sha256sum -c SHA256SUMS.txt)
```

На Windows из checkout того же SHA, задав абсолютные пути к новому выходу, Bun, Node, каталогу Chromium и проверенному артефакту PTY. В `$ProdNsis` указать собранный NSIS из `$ProdOut`:

```powershell
if ((git rev-parse HEAD) -ne $CandidateSha) { throw 'Candidate SHA mismatch' }
./script/build-windows.ps1 -Product Desktop -Channel prod -OutputDirectory $ProdOut `
  -BunPath $Bun -NodeSource $PinnedNode -BrowserSource $PinnedBrowsers -PtyBinary $PinnedPty
Get-FileHash -LiteralPath $ProdNsis -Algorithm SHA256
```

Сверить `headSha` и успех нужных jobs. Пока `collect` идёт, Linux и Windows можно начать по успешным `verify linux`/`verify windows`, взяв `loginom-release-linux`/`loginom-release-windows` того же запуска и сверив файлы по их манифестам. На Windows выполнить `Get-FileHash -LiteralPath $Installer -Algorithm SHA256` и `Get-AuthenticodeSignature -LiteralPath $Installer`. Полная процедура CI — в [ci-release.md](ci-release.md#кандидат-выпуска-v2-loginom-releaseyml-b52b).

## Что взять из CI и что запустить одновременно

- **CI на SHA кандидата.** Из `loginom-release.yml` взять сборку и проверку DEB/AppImage/CLI/NSIS, проверку ресурсов и артефактные мутации G5, G12 для установленного CLI и Windows `build-package-test` (NSIS и CLI install/run/remove, DPAPI smoke). Это машинные доказательства для соответствующих частей строк G5, B3.3, PKG-01/02 и упаковки Windows. Нативные проверки из матрицы выполнить в их заявленной среде.
- **Браузерные части A и B.** Взять успешные `Browser (gate)` и `Browser (gate-b)` из `loginom-e2e.yml` с checkout ровно `CANDIDATE_SHA`, например из push по `oc2-migration`. Сохранить ссылки на jobs и счётчики (ориентиры 8/8 и 16/16, сверить список тестов кандидата). Если такого прогона нет или нужны отчёты успешных шагов со снимками, на mas выполнить подготовку Chromium/Host из начала [README](README.md), затем `PLAYWRIGHT_BUILD=1 bun run --cwd packages/app test:e2e:gate --workers=1 --retries=0` и `PLAYWRIGHT_BUILD=1 bun run --cwd packages/app test:e2e:gate:b --workers=1 --retries=0`. Сохранить `packages/app/e2e/playwright-report/{gate,gate-b}/`. Эти результаты подтверждают браузерную проверку с фикстурами.
- **Полный клиент.** Принять строку 41 по четырём shard jobs `loginom-client-full.yml` на SHA кандидата. Из `client-full-*` сохранить TAP, перечни файлов и счётчики. Сверить, что файлы образуют полный список без повторов и что пропуски объяснены. Локальный запасной вариант приведён ниже.
- **mas без Terra.** Поднять Docker с AppArmor для #1728, выполнить UI-02, CON, сценарий 7, SEC-01 и B3.3. Параллельно с CI готовить фикстуры, сценарии Windows и контрольные суммы. Для CON-05/06 выделить отдельный логин и окно стенда. Подставная модель освобождает слот Terra.
- **mas3 без Terra.** Выполнить сценарии 4, 8, 9 и LOG-01 в изолированных профилях, нативную матрицу пакетов и UPDATE-01 Linux. Драйвер #1728 с Docker прогнать на mas, дополнения LAB-3345/LAB-3138 выполнить на mas3 в LXD. Запустить G1–G6 на отдельном checkout, полные тесты клиента при необходимости вынести на mas в свободное окно. Соблюдать лимит нагрузки, тяжёлые проверки на одном хосте запускать по очереди.
- **lg-pc.** Начать с PKG-01/02 и D1 на *только что доставленном* dev NSIS, затем пройти Windows пп. 6–7, SEC-01, сосуществование и B3.3 на выделенных профилях. UPDATE-01 с 0.4.4 выполнить на отдельном снимке с `prod` NSIS. Выделить ориентировочно 4–6 часов интерактивной консоли. CI macOS идёт параллельно, нативный Mac нужен на этапе G.

## Матрица (45 строк)

В графе «Зависимости» **Ф** означает локальную фикстуру Loginom и/или подставную модель по указанной процедуре, **Л** — живой Loginom, **Т** — Terra 6.1, **—** — автономную проверку. Для ппп. 6–7 Windows требуется разрешённая тестовая модель стенда. Прикладывать очищенные доказательства по путям относительно `EVIDENCE`. Для видимых UI-шагов сделать снимки широкого окна 1280 px и узкого 390 px, либо зафиксировать измеренную минимальную ширину окна платформы. Пометить отсутствующий вход как `BLOCKED`, обнаруженный дефект как `FAIL`, ещё не выполненную проверку как `NOT_RUN`.

| № и граница отчёта | Где | Зависимости | Команда или процедура | Что считать PASS | Доказательства в `EVIDENCE` |
| --- | --- | --- | --- | --- | --- |
| 1. Сценарий 1 · импорт, фильтр, группировка | mas и mas2 | Ф + Т/Л | Драйвер 1; на установленном Desktop повторить три хода LAB-2240 на исходном CSV, по одному ходу на импорт, фильтр и группировку. | Чистый профиль, первый ответ и вход через штатную форму; 12 → 8 → 3 строки, свежие порты и суммы по CSV, следы Save и холодного открытия. | `desktop/s1/`, результаты драйвера, квитанции, сравнение таблиц и скриншоты. |
| 2. Сценарий 2 · описать пакет для коллеги | mas2 | Т/Л | Мастер на локальном и серверном пакетах, в каждом случае «все форматы» и «только DOCX» по LAB-3045; оракул #1728 и отдельная проба Save по LAB-3126. | 4/4 проверок, восемь файлов открываются, узлы и направленные связи верны, исходный LGP побайтно тот же; серверный файл скачан, «Обсудить в чате» переносит вложения. После контролируемой правки Save подтверждён (`readback: changed`), новый SHA совпадает с независимой холодной выгрузкой. | `desktop/s2/`, JSON оракулов, HTTP/Save receipts, хеши, снимки. |
| 3. Сценарий 4 · правила отдела | mas и mas3 | Ф | Драйвер 4; расширить по LAB-3345 холодным рестартом Desktop и службы, по три хода в старом и новом чатах. | До записи правил 0/1, после рестарта 3/3 в каждом чате, две квитанции `Продажи.lgp` — `READY`, метка «Учёл ваши инструкции» на обеих ширинах. | `desktop/s4/`, сводка запросов и квитанции, снимки. |
| 4. Сценарий 7 · каталог и своё | mas | Ф | Драйвер 7, затем полный чек-лист LAB-3356: права, черновик с нуля, проба и обычный ход, включить/выключить, импорт файла и папки, действия из формы, черновик из чата. | 8/8 × два повтора на каждой ширине, права учтены, импорт и черновики читаются после перезапуска, терминология RU соответствует сценарию. | `desktop/s7/`, `regular-cases.txt`, снимки `07*`. |
| 5. Сценарий 8 · сбои | mas и mas3 | Ф | Драйвер 8; повторить шесть управляемых сбоев LAB-3138 в изолированном Desktop. | 6/6: outage с восстановлением, «Выйти без проверки», «Продолжить» после потери ACK (каждый 2/2); обрыв SSE, перезапуск службы, оборванная запись `.part`. Сохранён исходник, квитанции сверены, следующий ход работает. | `desktop/s8/`, PID/коды, квитанции, JSONL фикстуры, снимки. |
| 6. Сценарий 9 · закрытый контур | mas и mas3 | Ф | Драйвер 9 в одноразовом контейнере; сверить набор из LAB-3345, включая UI и прямые RPC. | 10/10 и код 0 на контрольной матрице; «Свой сервер» скрыт в двух местах на обеих ширинах, запрещённые RPC дают `integration_policy`/`modelServerDenied`, 0 запрещённых запросов к модели; разрешённый ход дошёл до фикстуры. | `desktop/s9/`, `result.json`, счётчик модели, протокол политик и снимки. |
| 7. Сценарий 10 · собрать вместе с Loginom · Desktop | mas и mas2 | Ф + Т/Л | Драйвер 10; в установленном Desktop пройти ходы `bh-w401` из LAB-2289, вложить исходные CSV, выбрать пакет, выполнить сборку, обычный Save и холодно открыть пакет. Сверить UI по LAB-2920/LAB-2925. | Граф и результаты каждого хода совпадают с оракулом, Join 24/24 после холодного открытия, подтверждены Save, закрытие пакета и выход. | `desktop/s10/`, квитанции, таблица Join, снимки графа и UI. |
| 8. UI-02 · Linux DEB | mas | Ф | Установить DEB; открыть «Подключиться к Loginom» из индикатора и из настроек, сохранить тестовое подключение, открыть обе формы после рестарта. | Оба входа ведут в одну форму, сохранённый пароль скрыт, индикатор на странице без поля ввода расположен по макету. | `linux/ui02/`, `verification.txt`, снимки (LAB-2813). |
| 9. CON-01 · Linux DEB | mas | Ф | LAB-3356 `con01-ready`: «Проверить» → «Сохранить» → холодный старт → повторная проверка из формы. | В журнале отдельно успешны `help.load` и `login.submit`/`login.identity`; подключение и поколение 1 сохраняются. | `linux/con01/`, трасса этапов, состояние до/после. |
| 10. CON-02 · Linux DEB | mas | Ф | LAB-3356 `con02-files-503`: на фикстуре файлы отвечают 503, проверить и сохранить из формы. | Трасса проверки содержит только `GET /app/`, `POST /login`, `GET /live`, `POST /logout`; файловых запросов нет, поколение 1. | `linux/con02/`, трасса и состояние. |
| 11. CON-03 · Linux DEB | mas | Ф | Драйвер CON с `con03` на DEB с тестовым Host. | Справка, закрытый порт и неверный пароль различены; при отказе справки нет POST login; прежнее подключение на поколении 1 рабочее. | `linux/con03/`, `fault-cases.txt`, коды и снимки. |
| 12. CON-04 · Linux DEB | mas | Ф | LAB-3356 `con04`: из формы оставить текущий пароль при редактировании, заменить, выбрать вход без пароля; после каждого сохранения холодный старт и проверка. | Первоначальный и три последующих входа успешны с ожидаемым вариантом, пустое поле редактирования сохраняет пароль. | `linux/con04/`, очищенные трассы входа и результаты холодных стартов. |
| 13. CON-05 · Linux DEB | mas | Л, модель не нужна | [README](README.md#обязательные-сценарии), CON-05: после первого проверенного входа переключить форму на вторую разрешённую учётную запись; выполнить файловое действие в новом корне. | Поколение 2, новая сессия и корень, старые cookie не используются, отдельной проверки папки нет. Зафиксировать HTTP 499, если повторится. | `linux/con05/`, смена поколения, монотонная трасса с обезличенными сессиями. |
| 14. CON-06 · Linux DEB | mas | Л + подставная модель | [README](README.md#обязательные-сценарии), CON-06: начать две задачи Loginom в двух чатах на локальной модели, удержать обе активными до «Проверить» и «Сохранить» второго набора, завершить задачи по очереди, запустить третью. | Видно «ожидает применения», старая generation остаётся при переходе 2 → 1, обе задачи завершены без отмены, переключение атомарно после 0, третья задача на новом поколении. | `linux/con06/`, последовательность drains, generations, timestamps и снимок pending. |
| 15. CON-07 · Linux DEB | mas | Ф | Драйвер CON с `con07` на обычном DEB: оборвать ответ после публикации копии, сменить подключение, перезапустить. | `unknown` сохранён и виден в истории, generation 2 применяется; `CopyFile=1`, `MoveFile=1` после рестарта. | `linux/con07/`, журнал фикстуры, receipt и снимки. |
| 16. CON-08 · Linux Desktop с тестовым Host | mas | Ф | Драйвер CON с `start before-activate lost-runtime` на тестовом DEB, затем `release-control` на обычном. | При двух точках отказа прежний runtime остаётся доступен, холодный старт сохраняет прежний указатель, повтор применяет новое поколение; при потере старого runtime восстанавливаемый отказ Loginom при том же backend. Обычный Host игнорирует тестовые маркеры. | `linux/con08/`, `fault-cases.txt`, PID, поколения, коды и снимки. |
| 17. LOG-01 · Linux Desktop | mas3 | Ф | LAB-3345/LAB-3082: выполнить успешную проверку Loginom и ход, вызвать «Экспортировать журналы», повторить и распаковать оба ZIP для аудита. | 0 совпадений тестовых секретов, 0 `login.navigation` после успешной проверки, четыре контрольные строки читаемы в каждом ZIP, chat ID ↔ operation ID подтверждены. | `linux/log01/`, очищенный audit и сводка двух ZIP. |
| 18. SEC-01 · Linux Desktop | mas | Ф | `bash scripts/candidate-check/c5-sec01-linux.sh "$DESKTOP"` на установленном DEB, затем ветки без Secret Service и с повреждением записи/потерей ключа по LAB-2815. | Холодное чтение с Secret Service, файлы `0600`, 0 утечек (профиль, API, логи и ZIP); без хранилища нет записи, повреждение и потеря ключа дают восстанавливаемую ошибку. | `linux/sec01/`, код, ACL, счётчики находок, квитанции холодного старта. |
| 19. UPDATE-01 · Linux с 0.4.3 | mas3 | Ф | LAB-3357: `dpkg -i "$PROD_DEB"` поверх 0.4.3 в одном снимке, AppImage через тестовую ленту в другом с FUSE; сверить повторный старт и откат (DEB: `apt install --allow-downgrades "$OLD_DEB"`). | Одна запись DEB; AppImage заменён байтами кандидата, ручной запуск допустим по `update01-appimage-043`; два чата, вложения, пароль и подключение сохранены. «Обновления» и ответ «Проверить сейчас» показывают текущую версию. Откат и восстановление резерва открывают старые данные. | `linux/update01/`, версии/хеши, журнал updater, SQLite `quick_check`, снимки. |
| 20. Windows п. 6 · MODEL/FLOW/ISO/REC/LOG | lg-pc | Л + тестовая модель | [Чек-лист п. 6](windows-release-coverage.md#4-проект-чек-листа-выпуска-на-windows), [windows.md](windows.md#5-сквозной-сценарий-и-жизненный-цикл), LAB-2983: MODEL-01, FLOW-01, ISO-01, REC-01/02 и LOG-01, затем остаток нативного чек-листа сценариев 1, 2, 4, 7–10. | Модель даёт ответ; FLOW после Save/открытия даёт 55, ISO даёт 55/101 в своих чатах; оба восстановления без дублей; ZIP без тестовых секретов с корреляцией и стадиями. Пройдены видимые шаги сценариев Windows. | `windows/check6/`, квитанции, ZIP-аудит, снимки и чек-лист. |
| 21. Windows п. 7 · WinINET | lg-pc | Тестовая модель + OAuth, Loginom не нужен | Чек-лист п. 7: настроить разрешённый WinINET-прокси в одноразовом профиле, пройти OAuth и ход модели, сверить сетевой журнал прокси, восстановить исходные настройки. | OAuth и запрос модели обслужены через настроенный прокси, обход и ошибки видны в проверке. | `windows/check7/`, очищенные отметки хода, OAuth и прокси, настройки до/после. |
| 22. UPDATE-01 · Windows с 0.4.4 (В-86) | lg-pc | Ф | LAB-2914: поверх копии 0.4.4 поставить `prod` NSIS, открыть, проверить подключение, удалить и переустановить; при наличии доверенной тестовой ленты проверить updater отдельно. | Сохранились подключение и пароль DPAPI, чат и состояние окна, мастер не повторяется, uninstall/reinstall работают. Вердикт ленты и отдельный п. 9 со старыми версиями фиксируются в своих границах. | `windows/update01/`, хеши обеих версий, коды NSIS, DPAPI/профиль, снимки. |
| 23. Windows П5 · D1, первый запуск | lg-pc | — | LAB-2817: пять холодных запусков только что доставленного dev NSIS, каждый в чистом профиле в видимом сеансе; наблюдать ≥45 с, снять `Get-MpComputerStatus`. | 5/5 стартов с видимым окном и готовой службой, 0 ошибок плагинов и Ipc / `did not answer the subscribe`. Время готовности записано для каждого. | `windows/d1/`, пять журналов, скриншоты, времена, Defender. |
| 24. SEC-01 · Windows Desktop | lg-pc | Ф | [README, SEC-01](README.md#обязательные-сценарии): другая обычная учётная запись, форма, холодный старт, проверка ACL через `Get-Acl`, DPAPI и аудит экспорта. | Тестовый пароль принят после рестарта без ввода; ACL защищает записи и поколения, другая учётка не читает DPAPI; в профиле, API, логах и ZIP 0 совпадений plaintext. | `windows/sec01/`, ACL, результат расшифровки и поиска, снимки формы. |
| 25. Windows · установка рядом с 0.4.4 и удаление dev | lg-pc | — | LAB-2983/LAB-2918: зафиксировать URI, кэш и `Get-FileHash` EXE 0.4.4, установить → запустить → удалить dev, повторить сверку и запустить 0.4.4. | Удалены URI и кэш dev, URI/кэш и SHA-256 EXE 0.4.4 сохранены, установленная 0.4.4 запускается. | `windows/side-by-side/`, состояния реестра/кэша до и после, хеш и коды. |
| 26. G1 · исходники | mas3 | Ф | Драйвер G с `G1-permits,G1-permits-server`. | Доступ к файлам и инструментам: обе чувствительные мутации дают 0 → 1 → 0. | `source/guarantees/`, строки G1 и логи. |
| 27. G2 · исходники | mas3 | — | Драйвер G с `G2-flag-identity,G2-port-block`. | Изоляция идентичности и блокировка порта: обе мутации дают 0 → 1 → 0. | `source/guarantees/`, строки G2 и логи. |
| 28. G3 · исходники | mas3 | Ф | Драйвер G с `G3-exit-code,G3-lease-drop`. | Ненулевой код при сбое и освобождение аренды: обе мутации дают 0 → 1 → 0. | `source/guarantees/`, строки G3 и логи. |
| 29. G4 · исходники | mas3 | Ф | Драйвер G с `G4-recovery-journal`. | Поведение зависит от записи журнала восстановления; мутация даёт 0 → 1 → 0. | `source/guarantees/`, строка G4 и логи. |
| 30. G5 · исходники | CI и mas3 | — | G5 из `loginom-release.yml`, затем драйвер G с `G5-manifest-required,G5-manifest-resources,G5-stage-resources,G5-ci-inputs`. | Реальные артефакты полны; четыре мутации исходников дают 0 → 1 → 0. | `ci/`, jobs G5, `source/guarantees/`, строки G5 и логи. |
| 31. G6 · исходники | mas3 | — | Драйвер G с `G6-admits,G6-admits-server`. | Обе мутации допуска встроенных навыков дают 0 → 1 → 0. | `source/guarantees/`, строки G6 и логи. |
| 32. B3.3 · Linux CLI и Desktop | CI и mas | Ф | CI G12; для объёма LAB-2815 повторить CLI `serve`/`migrate` на двух старых профилях и перенос подключения через установленный Desktop. | CLI 4/4: сессии, ID сообщений, вложение, навык, резервы и повторный `migrate`; Desktop 2/2: форма проверяет сохранённые данные после рестарта на фикстуре. | `linux/b33/`, сводка версий, коды, хеши резервов и проверка формы. |
| 33. B3.3 · Windows | lg-pc | — | LAB-2983: в тестовом dev-профиле восстановить снимок SQLite 0.4.2, запустить NSIS Desktop, переустановить и вновь открыть исходный чат. | Тот же ID, заголовок и сообщение до и после миграции и переустановки. | `windows/b33/`, сводка SQLite и снимки истории. |
| 34. Установка DEB: режим `chrome-sandbox` | mas и mas3 | — | В чистом Docker/LXD установить `dpkg -i "$DEB"` с подготовленными зависимостями; `dpkg -s "$DEB_PACKAGE"`, `stat -c '%a %U:%G %n' "$ELECTRON_SANDBOX" "$CHROMIUM_SANDBOX"`; повторить после `dpkg-reconfigure "$DEB_PACKAGE"`. Открыть Desktop от обычного пользователя с доступными и ограниченными user namespaces на тестовых средах. | Оба помощника `4755 root:root` после установки и повтора; окно работает, sandbox включён, SIGTRAP нет; исходные права установщика сохранены. | `linux/install/`, stdout/stderr, stat, PID/UID и env namespace, скриншот. |
| 35. PKG-01 · Linux | mas3 и mas | — | Linux-процедура ниже, LAB-3123/LAB-3346; запуск установленного DEB и извлечённого AppImage с отключённой сетью в пяти чистых образах. | 10/10: окно под обычным UID, `/api/info` → 200, без системных Node/Bun/Python/npm/Chromium и обращения во внешнюю сеть. | `linux/matrix/`, ОС, журналы запуска и скриншоты. |
| 36. PKG-02 · Linux | mas3 и mas | Ф | В тех же образах проверить Loginom через форму, снять `readlink -f "/proc/$PID/exe"`, `file` и `sha256sum` для поставляемых runtime по манифесту. | 10/10: HTTP 200 и успешный вход с комплектными Node/Chromium/CLI, ELF x64 и SHA-256 совпали; Python не требуется. | `linux/matrix/`, таблица PID, версии, хеши и журнал фикстуры. |
| 37. PKG-01/02 · Windows | CI и lg-pc | Ф | Взять `build-package-test`; пройти [windows.md, пп. 2–3](windows.md#2-подтверждение-окружения-и-артефакта): чистая Windows 11, NSIS offline и запуск Loginom на фикстуре. | Автономное открытие и комплектность ресурсов, при подключении запущен именно поставляемый Chromium с ожидаемым путём, версией и архитектурой. | `windows/pkg/`, хеши, процессное дерево и снимки, ссылка на CI. |
| 38. BRAND-01 · Linux | mas3 и mas | — | LAB-3123/LAB-3346: ярлык/иконка, About, XDG и URI в обоих форматах. Для комплектного и standalone `"$CLI" --version`, `"$CLI" --help`, `"$CLI" --unknown-flag`. | Название `loginom-ai-agent-cli`, коды 0/0/1, имена/пути/URI из manifest, ярлыки и About корректны во всей Linux-матрице. | `linux/matrix/`, вывод CLI, имена и пути, снимки. |
| 39. LIFE-01 · Linux | mas3 и mas | Ф | LAB-3123/LAB-3346, [LIFE-01](linux.md#life-01-в-xvfbfluxbox): три закрытия Alt+F4 в каждой связке под Xvfb/Fluxbox; проверить только свои PID через 5 с. | 30/30 закрытий с кодом 0, собственных процессов 0, тема и размер окна сохранились. Отдельно в сценарии 8 подтверждён выход без проверки. | `linux/matrix/`, времена/коды, PID до и после, снимки окна. |
| 40. REMOVE-01 · Linux | mas3 и mas | — | Для каждого DEB из матрицы — install → `dpkg -r "$DEB_PACKAGE"` → reinstall; для AppImage — удалить свою копию и регистрацию ярлыка, скопировать и извлечь снова (LAB-3346). | Коды установки/удаления 0, обработчик URI снимается, после переустановки восстановлен профиль и мастер не повторяется. | `linux/matrix/`, состояние пакета/URI, коды и снимки. |
| 41. `node --test` клиента `loginom-runtime` | CI или mas | Ф | `loginom-client-full.yml`, четыре шарда, или локальная команда ниже. | Каждый тестовый файл учтён, 0 FAIL, коды 0, пропуски обоснованы; Node 24.19.0 и pinned Chromium, обычный пользователь. | `ci/client-full-*/` или `source/client-full.tap` и перечень файлов. |
| 42. Узлы · П2, повторная приёмка | mas2 | Т/Л | Раннер CLI, все 18 сценариев для 21 узла из LAB-2819, отдельно исполнитель и независимый проверяющий. | По каждому узлу 2 успешных попытки исполнителя и ≥1 независимая из максимум 3 на том же SHA; CSV/граф, Save, холодная дочитка, закрытие и выход. | `live/p2/`, таблица по 21 узлу, `results.json`, cold/receipts и журналы. |
| 43. Узел · П3, `exports-excel` | mas2 | Т/Л | Раннер CLI: `node_case exports-excel`; сравнение с 0.4.3 и разбор холодного открытия LAB-2923. | ≥2/3 с XLSX-оракулом, Save и холодным повторным открытием, закрытием/выходом. Отказ продукта классифицирован и устранён до зачёта. | `live/p3/exports-excel/`, XLSX-оракул, Save, холодный журнал, сравнение с 0.4.3. |
| 44. Узел · П3, `preprocessing-datapartition` | mas2 | Т/Л | Раннер CLI: `node_case partition-random`; тот же ввод и задание на 0.4.3 по В-122. | ≥2/3 с обоими выходами и холодной проверкой. При остановке на уточнении фиксировать фактическую причину; ограничение модели требует воспроизведения на 0.4.3 или независимого подтверждения по П3. | `live/p3/partition-random/`, результат, cold, очищенный фрагмент ответа и сравнение. |
| 45. Узел · П3, `preprocessing-sampling` | mas2 | Т/Л | Раннер CLI: `node_case sampling-random`; сравнение с 0.4.3. | ≥2/3, проверены размеры групп, значения и сохранённые параметры по оракулу, Save, холодное чтение, закрытие и выход. | `live/p3/sampling-random/`, CSV/cold, receipts, сравнение с 0.4.3. |

## Команды для Linux

На ручном прогоне используйте новый временный корень на диске (на mas2 короткий путь для сокета Chromium). Подготовьте чистые `HOME`, `TMPDIR`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` и `XDG_RUNTIME_DIR`. У последнего права `0700`. Установка, смена машинной политики и работа с keyring выполняются только в выделённой ВМ/контейнере. Для сценариев с фикстурой проверьте, что у продукта есть только loopback и задана подставная модель.

### Установленный Desktop

Драйверы [#1728](https://github.com/gooddaytoday/loginom-ai-agent/pull/1728) запускаются из дерева кандидата с установленными зависимостями. Если драйвера ещё нет в кандидате, взять только обвязку из закреплённого `742f9f2b2bcb57aacf1be08ca083514d78007b25` в отдельную копию checkout. SHA исходников и SHA обвязки записать в доказательства.

```bash
DRIVER_SHA=742f9f2b2bcb57aacf1be08ca083514d78007b25
DRIVER=docs/testing/loginom-ai-agent/gate-c
# Только если обвязки нет. Fetch выполняется в отдельной копии checkout.
if [ ! -f "$DRIVER/run.sh" ]; then
  git fetch origin refs/pull/1728/head
  git archive "$DRIVER_SHA" "$DRIVER" | tar -xf -
else
  DRIVER_SHA=$CANDIDATE_SHA
fi
mkdir -p "$EVIDENCE/desktop/fixture"
printf '%s\n' "$DRIVER_SHA" > "$EVIDENCE/desktop/fixture/driver.sha"
export GATE_C_DEB="$DEB"
export GATE_C_BUN="$(command -v bun)"
# GATE_C_FIXTURE_USER и GATE_C_FIXTURE_PASSWORD задать по serveLoginomConnection.
for scenario in 1 4 7 8 9 10; do
  GATE_C_SCENARIO="$scenario" GATE_C_EVIDENCE="$EVIDENCE/desktop/fixture/s$scenario" \
    bash "$DRIVER/run.sh"
done
```

Разобрать `exit-code`, `run.log`, `deb.sha256`, `checkout.sha`, `result.json` и снимки каждого запуска. Выполнить дополнения из строк 1, 3–7 на кандидате. На mas3 использовать LXD по LAB-3138, если Docker недоступен. Для видимых шагов подставной сценарий идёт под обычным UID в Xvfb; для живого прохода запускается окно с отдельным профилем Desktop и закрывается штатно. Команды мастера из [README драйверов](https://github.com/gooddaytoday/loginom-ai-agent/blob/742f9f2b2bcb57aacf1be08ca083514d78007b25/docs/testing/loginom-ai-agent/gate-c/README.md#независимая-проверка-описать-пакет):

```bash
# До запуска мастера.
python3 "$DRIVER/documentation-oracle.py" snapshot "$ORACLE_SCOPE" > "$ORACLE_BEFORE"
# После независимой дочитки исходника. Для проверки только Word задать formats=(docx).
formats=(pdf docx md)
python3 "$DRIVER/documentation-oracle.py" verify "$ORACLE_BEFORE" "$ORACLE_SCOPE" \
  "$ORACLE_RUN" "$ORACLE_ORIGINAL_BEFORE" "$ORACLE_ORIGINAL_AFTER" \
  --package "$ORACLE_PACKAGE" --formats "${formats[@]}" \
  --node "$ORACLE_SOURCE_NODE" --node "$ORACLE_TARGET_NODE" --link "$ORACLE_LINK"
```

Для CON-03/08 собрать Host на том же SHA командой `bun packages/loginom-host/script/build-node-host.ts "$PWD/packages/desktop/resources/loginom/host" --connection-fixture` из отдельного дерева, упаковать тестовый DEB по [README, CON-03/08](README.md#обязательные-сценарии). Зафиксировать его отличный SHA-256 и сравнить остальную полезную нагрузку с обычным DEB. В одноразовых контейнерах с установленными пакетами, обычным пользователем, Xvfb, D-Bus и временным Secret Service:

```bash
# DESKTOP и EVIDENCE задать по установленному пакету и каталогу этого контейнера.
# На обычном DEB:
bun scripts/candidate-check/con-faults-linux.mjs "$DESKTOP" "$EVIDENCE/con07" con07
bun scripts/candidate-check/con-faults-linux.mjs "$DESKTOP" "$EVIDENCE/release-control" release-control
# На DEB с тестовым Host:
bun scripts/candidate-check/con-faults-linux.mjs "$DESKTOP" "$EVIDENCE/con03" con03
bun scripts/candidate-check/con-faults-linux.mjs "$DESKTOP" "$EVIDENCE/con08" start before-activate lost-runtime
```

Матрицу обоих форматов поднять на mas командой ниже из `packages/desktop`. Runner проверяет пять образов Ubuntu 22.04/24.04/26.04, Debian 12/13 и дополнительно три закрытия на каждом DEB. На mas/mas3 пройти оставшиеся ручные шаги строк 34–40 на этих ОС. Для ручного запуска AppImage выполнить `"$APPIMAGE" --appimage-extract` в новом пустом каталоге, затем `./squashfs-root/AppRun`. Для UPDATE-01 использовать запуск через FUSE. Сохранить результат на каждую пару «ОС × формат». Источники путей `DESKTOP`, `DEB_PACKAGE`, `ELECTRON_SANDBOX`, `CHROMIUM_SANDBOX` — `dpkg-deb -f "$DEB" Package`, список файлов пакета и манифест.

```bash
bun test/loginom/docker/run-matrix.ts --artifact "$DEB" --appimage "$APPIMAGE" --shutdown 3 \
  --output "$EVIDENCE/linux/matrix" --image-prefix "gate-c-${CANDIDATE_SHA:0:12}"
```

Для B3.3 повторить последовательность из LAB-2815 на независимых копиях каждого старого профиля: автоматический перенос при `"$CLI" serve --hostname "$LOOPBACK_HOST" --port "$SERVE_PORT"` и явный `"$CLI" migrate "$LEGACY_DB"`. Для каждого прогона запустить подставной сервер и проверить маршрут до него. У `serve` модель задаётся конфигурацией временного профиля и запросом чата к API, в обоих указать `test/fixture`. Скопировать старый профиль по правилам LAB-2815, настроить провайдера на loopback и проверить старый ключ на запросе к фикстуре. При прямом запросе через CLI использовать `run --model test/fixture`. Установку CLI и проверку его манифеста выполнить по [standalone-cli.md](standalone-cli.md#native-regression-gate-установка-linux-cli-обычным-пользователем); старые профили восстановить в раздельных временных корнях.

### Исходники и тесты клиента

На отдельном чистом checkout для мутаций, с подготовкой закреплённого Chromium и npm клиента по [README](README.md), указать `LOGINOM_AI_AGENT_TEST_NODE` на Node 24.19.0:

```bash
bun scripts/candidate-check/guarantees.ts all --out "$EVIDENCE/source/guarantees"
jq -e '
  (.runs | length) == 15 and
  (all(.runs[]; .code == 0)) and
  (.mutations | length) == 15 and
  all(.mutations[]; .verdict == "red -> green" and
    .base.code == 0 and .mutated.code == 1 and .after.code == 0)
' "$EVIDENCE/source/guarantees/results.json"
```

`table.md`, `results.json` и логи дают покомандные коды. Если рецепт перестал применяться, сверить точку мутации с LAB-2816 и повторить адресно `mutate --only <id>` в изолированном checkout, зафиксировав точный diff. Проверить также отсутствие изменений в дереве после драйвера. Охранные `names` и `repo-paths` входят в `product`.

Для строки 41 вне CI применить обычного пользователя и тот же pinned Chromium, без обёртки root. Из `packages/loginom-runtime/client`, после подготовки из начала README:

```bash
set -o pipefail
mkdir -p "$EVIDENCE/source"
printf '%s\n' test/*.test.mjs | LC_ALL=C sort | tee "$EVIDENCE/source/client-files.txt"
"$LOGINOM_AI_AGENT_TEST_NODE" --test --test-concurrency=2 --test-reporter=tap test/*.test.mjs \
  2>&1 | tee "$EVIDENCE/source/client-full.tap"
```

## mas2 — один живой прогон за раз

Перед первым процессом проверить свободное место через `df -h "$EVIDENCE"`, нагрузку и доступность Loginom для выделенных аккаунтов. Держать `load1 ≤ min(10, число ядер)`. Сверить модель `openai/gpt-6.1-terra`. Выполнять строго последовательно, включая сравнение с 0.4.3. После каждого запуска дождаться выхода предыдущего процесса и закрытия пакета/сессии. Если OAuth обновил токен, подготовить новый действующий профиль для следующего процесса.

1. **Desktop 1 → 2 → 10 на кандидате**, затем сопоставить с установленной 0.4.3 по В-122. На подготовку/проверку профиля, три сценария и их сравнение заложить **1,5–3 ч**. Первым использовать штатный вход в отдельном профиле Desktop по [инструкции #1728](https://github.com/gooddaytoday/loginom-ai-agent/blob/742f9f2b2bcb57aacf1be08ca083514d78007b25/docs/testing/loginom-ai-agent/gate-c/README.md#terra-в-desktop-для-разрешённого-живого-прогона). Закрыть Desktop до CLI. Пока ждём код входа, можно начать CLI-часть по тому же правилу одного процесса.
2. **CLI `bh-w401`**, затем **три П3** в порядке `exports-excel` → `partition-random` → `sampling-random`. Для CLI-цепочки **0,5–1,5 ч** с резервом (предыдущий успешный проход занял около 13 минут модельных фаз). На П3 и сопоставление с 0.4.3 — **2–4 ч**. Повторять каждый узел до 2 PASS, пока они достижимы в пределах трёх попыток. Для каждого отказа сохранить основание «наш код / стенд / модель» и класс доказательства. Отказ продукта расследовать на том же сценарии.
3. **Полный П2.** Начать с `r1`, `r3`, `regex-replace` и `excel-import-sheet`, затем остальные из списка. Сохранить результаты отдельно по каждому из 21 узла, включая проверки промежуточного графа для совмещённых сценариев. Исполнитель и проверяющий работают на том же SHA, с разными аккаунтами Loginom и с согласованным доступом к единственному слоту Terra. Исторический круг по 18 сценариям занял около **5,5 ч**. Два зачётных круга исполнителя плюс один независимый — **≈16,5 ч** при сходном времени и успехе первых попыток, **до ≈33 ч** при трёх кругах в каждой роли. Останавливать попытки по узлу, когда порог достигнут или математически недостижим.

**Расчёт критического пути mas2** — около **21–25 ч** активного слота при раннем выполнении порогов (`1,5–3 + 0,5–1,5 + 2–4 + 16,5` ч), **до ≈42 ч** при полных сериях повторов и тех же темпах. До П2 первые живые результаты занимают **4–8,5 ч**. Время выдачи кода, недоступность стенда и исправление найденных дефектов считаются отдельно. Параллельные CI, mas, mas3 и работы на lg-pc с выделенной тестовой моделью в эти часы не входят.

### Раннер CLI

Из checkout кандидата, с Bun 1.4.4 и Node 24.19.0 в `PATH`. `CLI_ARCHIVE` — сверенный Linux TAR.GZ из манифеста. `CLI_BUILD` — новый абсолютный каталог распаковки с `cli-manifest.json` и каталогом `bin`. `W401_CASES` — приватный каталог из LAB-2289 с цепочкой до `bh-w401`, входными CSV и ожиданиями. `PAIR` — приватный каталог `worker.json` и `reviewer.json` по [run-check.md](../../../scripts/node-acceptance/run-check.md) и [RUNBOOK](../../node-development/RUNBOOK.md). Раннер стартует под записью `worker.json`. Для независимого прогона задать отдельный `PAIR`, где `worker.json` — учётная запись проверяющего. `RUN_CHECK_AUTH` — путь к действующему OAuth, выданному только для mas2. Установить модель явно, пустой `RUN_CHECK_AUTH` остановит подготовку.

```bash
: "${RUN_CHECK_AUTH:?Нужен выданный OAuth для mas2}"
test -r "$RUN_CHECK_AUTH"
LIVE_LOAD_MAX=$(nproc)
if (( LIVE_LOAD_MAX > 10 )); then LIVE_LOAD_MAX=10; fi
export RUN_CHECK_AUTH RUN_CHECK_MODEL=openai/gpt-6.1-terra
mkdir "$CLI_BUILD"
tar --same-permissions -xzf "$CLI_ARCHIVE" -C "$CLI_BUILD"
bun packages/loginom-host/script/verify-cli-candidate.ts "$CLI_BUILD" "$PWD"
RUNNER=scripts/node-acceptance/run-check.py
mkdir -p "$EVIDENCE/live/chain"
result=$(python3 "$RUNNER" start --head "$CANDIDATE_SHA" --build "$CLI_BUILD" \
  --pair "$PAIR" --cases "$W401_CASES" --scenarios bh-w401 --live-chain --cold \
  --host-load-max "$LIVE_LOAD_MAX" --out "$EVIDENCE/live/chain/candidate") &&
  python3 "$RUNNER" wait "$result" --timeout 5400
```

Цепочка PASS при 3/3 принятых ходах, Save, сравнении портов по правилу `intermediate-port-readback` (GUID и настройки совпадают) и финальных 24/24 после холодного открытия. Сохранить `results.json`, `summary.md`, `live-turns.jsonl`, Save/ACK, очищенный журнал, сравнение версии файла и холодную проверку. CLI-цепочка — отдельное доказательство к отчёту.

```bash
# SERIES — live/p2 либо live/p3, RUN_ID — уникальный номер роли/попытки.
node_case() {
  local scenario="$1" result
  result=$(python3 "$RUNNER" start --head "$CANDIDATE_SHA" --build "$CLI_BUILD" \
    --pair "$PAIR" --scenarios "$scenario" --cold --host-load-max "$LIVE_LOAD_MAX" \
    --out "$EVIDENCE/$SERIES/$scenario/$RUN_ID") &&
    python3 "$RUNNER" wait "$result" --timeout 5400
}
P2_CASES='r1 r3 regex-replace excel-import-sheet s1 s3 s5 date-time-iso missing-zero text-export-cp1251 outlier-sd corr-pairs n21 tree-repeat tree-no-repeat logreg-forward rest-get-plain smoothing-hp'
P3_CASES='exports-excel partition-random sampling-random'
# Один вызов на попытку. Для каждой роли и попытки задать свой RUN_ID и нужный PAIR.
# SERIES=live/p3 RUN_ID=executor-1 node_case exports-excel
```

Для сценариев с одной модельной фазой использовать `RUN_CHECK_VARIANT=medium`, как в LAB-2818. Для встроенных двухходовых кейсов вызывать `node_case` с незаданным `RUN_CHECK_VARIANT`, как требует раннер. Проверить результаты для каждой попытки, даже если итоговый код 1. Если `wait` вернул 2, продолжить ожидание того же каталога до завершения worker. PASS требует холодной дочитки свежего пакета, совпадения графа и данных, подтверждения `package_closed=true` и `logged_out=true`; целевые XLSX/CSV проверять независимым оракулом. Для 0.4.3 повторить те же задания и сравнение портов/файлов в исходном продукте на отдельном профиле, с теми же разрешёнными данными и Terra. Записать версию, model ID, шаг и отличие. При недоступной Terra на старой версии отметить сравнение `BLOCKED`.

## Что нужно от владельца

- **mas2.** Выделенный слот Terra 6.1, действующий грант для CLI, отдельный код входа ChatGPT для Desktop в чистом профиле, учётные записи и права на тестовые пакеты Loginom. Для П2 нужны отдельные учётные записи исполнителя и проверяющего. Подтвердить разрешённые входы для сравнения с 0.4.3.
- **lg-pc.** Свободная интерактивная консоль Windows 11 с видимым окном, две обычные учётные записи Windows, разрешённый Loginom для п. 6, тестовая модель, отдельный OAuth и тестовый WinINET-прокси. Секреты и профиль mas2 на lg-pc не переносятся.
- **Mac.** Выделить Apple Silicon Mac, учётную запись и окно для нативной приёмки на этапе G по [macos.md](macos.md). В C сохранить результат macOS CI и SHA-256 комплекта. Доступ Mac не задерживает строки шлюза C.
