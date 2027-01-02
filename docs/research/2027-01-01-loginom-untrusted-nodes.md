# Чужой код в Loginom: что закрыть для открытой беты

Проверено 2027-01-01 для Loginom Server 7.4.2 Enterprise на Linux. Источники: [справка](https://help.loginom.ru/userguide/index.html) и [руководство администратора](https://help.loginom.ru/adminguide/index.html), блог loginom.ru, официальные описания политик Chrome и этот репозиторий. Снимок справки 7.4 лежит в `packages/product/help/loginom-help/data`; 13 ключевых страниц сверены с сайтом. На живом сервере ничего не проверялось.

Пометки: **[В]** — написано у вендора, **[Р]** — видно в коде или заметках репозитория, **[Н]** — в источниках не найдено. Слово «вывод» отмечает наше заключение.

## Вывод и рекомендация

Решение владельца от 2027-01-02: бета работает на общем сервере стенда. Рекомендация ниже про отдельный сервер остаётся для платного запуска.

**Рекомендуем для беты один общий Loginom Server, отдельный от стенда, урезанный на уровне контейнера. Открывать регистрацию только после проверок 1–5 из последнего раздела.** Если проверка 1, 2 или 3 провалится и дыру нельзя закрыть сборкой образа, нужен отдельный сервер на человека.

- **Отключить опасные узлы отдельному пользователю нельзя.** Ролей четыре, новые не предусмотрены [В: [роли][roles]]. «Проектирование сценариев» получает все компоненты и подключения [В: [матрица][matrix]].
- **Выключатель есть только у Python и «Выполнения программы»**, и он общий на сервер [В: [Python][py-param], [программа][exec-param]]. Для JavaScript, REST, SOAP, SQL, баз и Kafka в [списке параметров][params] выключателя нет [Н].
- **Главная опасность — Python.** Вендор прямо пишет, что на нём можно «украсть данные другого пользователя» [В: [Python и JavaScript][js-py]]. Отсутствие `Disabled="true"` в `Components.cfg` за запрет не считать. Конфигурацию других серверов для беты не брать.
- **JavaScript останется включённым.** Вендор называет его безопасным для сервера со многими пользователями [В: [6.2][r62], [Python и JavaScript][js-py]]. Но он ходит в сеть, поэтому сеть закрываем снаружи.

**Цена.** Отдельная машина: у нынешнего сервера 5,8 ГБ памяти [Р: [план](../superpowers/plans/2027-01-01-web-service-prototype.md), «Сервер»], а минимум вендора — 8 ГБ и 4 ядра [В: [требования][req]]. По той же странице вендора на 10 одновременных человек нужно 22 ГБ и 17 ядер (люди × 2 ГБ + 2 ГБ; люди × 1,6 + 1). В бете не работают Python, REST, SOAP, загрузка по ссылке, базы и Kafka. У агента есть свои обработчики Python и REST [Р: `packages/loginom-runtime/client/lib/node-contracts.mjs:41,66`], их надо скрыть, иначе он будет предлагать нерабочие узлы.

**Что остаётся открытым.** Файлы всех участников лежат под одним процессом, и людей разделяет только сам Loginom. Ошибка в нём или в движке JavaScript откроет чужие данные (вывод). Один человек может занять память и процессор всем: лимитов на пользователя в справке нет [Н]. В бете стоит просить не загружать конфиденциальные данные.

## Компоненты

**Где выполняется.** Считает всегда сервер, не браузер [В: [устройство][tech]]. Python на Linux — отдельный процесс [В: [ограничения][py-lim]]. JavaScript — движок ChakraCore с общим пулом на всех [В: [сравнение][js-py]], библиотека `libChakraCore.so` [В: [7.2.7][r727]]; вывод — внутри процесса сервера, рядом с чужими данными. Остальные узлы — тоже в процессе `loginomd` (вывод).

**От чьего имени.** В Docker контейнеры работают от root, в Podman — от запустившего пользователя [В: [установка][docker]; root подтверждён по исходникам установщика, Р: [развёртывание](2026-11-11-loginom-deployment-for-dashboards.md), «Сверка с исходниками установщика»]. При установке службой — от `loginom` [В: [служба][native]]. Отдельного пользователя ОС для узла или человека нет [Н]. Python наследует права сервера (вывод).

| Компонент | Что может | Чем ограничить |
| --- | --- | --- |
| Python | Любой код без песочницы [В: [сравнение][js-py]]: файлы и сеть сервера (вывод) | Запрещён по умолчанию [В: [параметры][py-param]]; в Dockerfile вендора закомментирован [В: [образ][update]] |
| Выполнение программы | Запуск программ | На Linux компонента нет [В: [узел][exec]] |
| JavaScript | [Запросы в сеть][fetch] и [чтение, запись, удаление файлов][fs]. Файлы — только своя область хранилища и общие папки [В: [сравнение][js-py]]. Доступ в интернет подтверждён в прежних пробах [Р: `docs/node-development/nodes/programming-javascript/fetch-fs-lab1549.md`] | Выключателя нет [Н]. Тот же язык есть в [Калькуляторе][calc], поэтому скрыть один узел мало |
| REST, SOAP | Запрос на любой адрес; WSDL и XSLT берутся по ссылке или из хранилища [В: [REST][rest], [SOAP][soap]] | Списка разрешённых адресов нет [Н]; только сеть контейнера |
| Импорт файлов по ссылке | Сервер сам скачивает `http(s)` [В: [текст][txt]] | То же |
| Сетевые базы, Warehouse, SQL-скрипт | Соединение с любым хостом, произвольный SQL [В: [SQL-скрипт][sql]] | Только сеть контейнера |
| SQLite, Firebird без сервера | Открывают файл базы на сервере [В: [SQLite][sqlite], [Firebird][fb]]. Расширения SQLite для файлов обходят хранилище [В: [7.3][r73]]. Может ли то же обычный SQL — [Н] | Сеть не поможет. Решает проверка 2 |
| ODBC | Строка подключения в формате драйвера [В: [ODBC][odbc]] | `unixodbc` в Dockerfile закомментирован [В: [образ][update]], не включать |
| Kafka | Любой брокер и произвольные параметры клиента [В: [Kafka][kafka]] | Только сеть контейнера |
| Импорт и экспорт файлов | За пределы хранилища пользователь не выходит [В: [устройство][tech]]. Чужие и общие папки по обычным, полным и `../` путям отклонены в наших пробах [Р: `docs/archive/2026-10-16-evals-parallel-history.md:1142-1147`] | Снять «Полный доступ к файловому хранилищу» [В: [пользователи][users]] |
| Узел-ссылка, производные компоненты | Берут данные и логику из другого пакета по пути в хранилище; общий пакет считается один раз на всех [В: [ссылки][ref]] | Не давать общих папок; проверка 3 |
| 1С, Tableau, Access, Excel как база | На Linux не работают | Только Windows [В: [1С][1c], [Tableau][tab], [Access][access], [Excel][xl]] |

Отдельно: любой проектировщик видит в сценарии **переменные окружения сервера** [В: [переменные][vars]]. Паролей и ключей в окружении контейнера быть не должно.

## Что настроить на сервере

Сменой редакции опасные узлы не убрать: алгоритмы обработки у всех одинаковы. Из перечисленного выше отличаются только Kafka (Enterprise и Cloud) и SOAP (начиная со Standard) [В: [редакции][editions]].

1. **Python:** «Выполнение запрещено» = true, «Разрешить неизвестные окружения» = false [В: [параметры][py-param]], интерпретатора в образе нет. В файле это `Disabled="true"` в `Components.cfg` [Р: `evals/README.md:114`]; сам файл в [описании конфигурации][config] не упомянут [Н]. Штатная изоляция Python в Docker или Podman существует [В: [ограничения][py-lim]], но запуск из сервера, который сам в контейнере, не описан [Н].
2. **Учётная запись:** только «Проектирование сценариев». Без публикации, без полного доступа к хранилищу и без «Пакетного выполнения», которое открывает запуск по расписанию [В: [пользователи][users], [матрица][matrix]].
3. **Общие папки:** в исследовательском образе `common` и `temp` были открыты группе Everyone [Р: `docs/archive/2026-10-16-evals-parallel-history.md:2296-2298,2618`]. Права снять.
4. **Вход:** человек может выйти из Loginom в живом окне и пробовать чужие логины (вывод). Сменить пароль `admin`, заблокировать стандартные `user` и `service`, если они есть [Р: [развёртывание](2026-11-11-loginom-deployment-for-dashboards.md), раздел d], включить лимит попыток: по умолчанию он выключен [В: [безопасность][sec]]. Тайм-аут задать конечный, иначе блокировка держится до перезапуска или правки администратором.
5. **Удаление:** только вместе с данными. Новый пользователь с тем же логином получает папку прежнего [В: [пользователи][users]].
6. **Integrator** для беты не запускать: публикация веб-сервисов не нужна.

## Варианты изоляции

| | Общий сервер, опасное выключено | Сервер на человека | Ограничения контейнера |
| --- | --- | --- | --- |
| Что даёт | Закрывает Python. Сеть и базы остаются | Чужих файлов рядом нет, сбой задевает одного | Закрывает сеть и лишние программы. Людей внутри одного сервера не разделяет |
| Память на 10 человек | 22 ГБ по [формуле][req] | 80 ГБ и 40 ядер по [минимуму][req]; фактическую надо измерить | Не добавляет заметно (вывод) |
| Лицензия | Одна на Server (вывод) | Скорее всего, по одной на каждый Server (вывод) | Не влияет (вывод) |

**Рекомендация — первый и третий столбцы вместе:**

- Исходящая сеть закрыта, кроме портов сервера лицензий 3186 и 3187 [В: [Kubernetes][k8s]]. Его веб-интерфейс на 3185 тоже закрыт: JavaScript достанет всё, что доступно серверу (вывод). Входящие — только от контейнера Studio.
- В образе нет Python и `unixodbc`: в Dockerfile вендора они и так закомментированы [В: [образ][update]]. Библиотеки Kafka, MariaDB, SQLite и Firebird вендор ставит всегда. Их удаление — дополнительная мера, только если сервер без них запускается (не проверено).
- Не root, корень только для чтения, запись лишь в `/workdir`, без лишних прав ядра, жёсткий предел памяти и «Доля используемой памяти» 0,9, как советует [вендор][k8s]. Сборка из master работает от UID 7001 [Р: `dashboard/stand/Dockerfile.server`]; для 7.4.2 это надо проверить.

**Лицензии.** Ключи Guardant; для контейнеров вендор предлагает сетевой сервер лицензий [В: [Kubernetes][k8s]], для «большого количества экземпляров» — сетевой USB-ключ [В: [ключи][lic]]. В базовый Enterprise входят **две** лицензии Server, ещё три экземпляра дают для разработки и тестов по договору поддержки [В: [редакции][editions]]. Монитор Guardant показывал клиентов `loginomd` в режиме «По копиям» [Р: `docs/archive/2026-10-16-evals-parallel-history.md:7411-7413`]. Поэтому вывод: «пользователи не ограничены» не значит «серверы не ограничены». Правила для нескольких Server под одной лицензией не найдены [Н]; спросить внутри компании. Это касается и рекомендованного варианта: сервер беты — дополнительный к стенду.

## Помогают ли проверки агента

Нет, от человека они не защищают.

- `python-source-policy.mjs` и `javascript-module-policy.mjs` проверяют текст кода, с которым работает агент. В обоих файлах сказано, что это не песочница. Решение владельца от 15.11.2026: граница безопасности — права ОС на сервере, а политика защищает от вредного кода модели, не от пользователя [Р: `docs/node-development/nodes/programming-python/README.md`, «Безопасность»].
- `packages/loginom-agent/src/access.ts` решает, какие инструменты видит модель; `permissions.ts` — когда спросить человека. Оба работают только при вызове инструмента агентом.
- Правка руками идёт из окна прямо на Loginom Server и этот код не проходит (вывод). То же с готовым `.lgp`, который человек загрузил сам. `window-guard.mjs` лишь не даёт человеку мешать агенту во время его шага [Р: `packages/loginom-runtime/AGENTS.md:162`].

## Живое окно

Это полноценный Chromium рядом с агентом. Человек может открыть:

- **Файлы контейнера через `file://`.** На Linux агент хранит пароль Loginom и ключ подключения открытым текстом [Р: `packages/loginom-host/src/connection/cli-credentials.ts:59-63`]. Токен модели в прототипе лежит в том же томе профиля [Р: [план](../superpowers/plans/2027-01-01-web-service-prototype.md), решение 6 и контракт]. Для беты модель вызывать через шлюз, без её ключа в контейнере (вывод).
- **Внутренние адреса и весь интернет с нашего IP.** Обычный режим браузера закрывает лишь службы Google. Закрытый режим пускает на разрешённые адреса, но оставляет `localhost` [Р: `packages/loginom-runtime/client/lib/browser-network.mjs`], где в прототипе слушают сервер агента (4096) и экран (6080).
- **Настройки, расширения, DevTools, диалоги открытия и сохранения файлов.**

| Политика | Значение | Оговорка |
| --- | --- | --- |
| [URLBlocklist][p-block] | `*`, `file://*`, `chrome://*`, `view-source:*`, `javascript://*` | С версии 147 `*` не закрывает `chrome://`, у нас 154 [Р: `docs/testing/loginom-ai-agent/chromium-1246.md`]. Запросы самой страницы не фильтрует, поэтому нужна и сеть контейнера |
| [URLAllowlist][p-allow] | Только адрес Loginom | Проверить стартовую `about:blank` |
| [ExtensionInstallBlocklist][p-ext] | `*` | Запрещает все расширения |
| [AllowFileSelectionDialogs][p-dialog] | false | Закрывает и загрузку файлов; проверить, что агент загружает по-прежнему |
| [DownloadRestrictions][p-down] | Не ставить 3 | Запретит все загрузки, а агент сам скачивает результаты. Вместо этого — предел на диск |
| [DeveloperToolsAvailability][p-dev] | **Не ставить 2** | Ограничивает и CDP, которым пользуется агент [Р: `packages/loginom-runtime/client/lib/executor.mjs:289`]. DevTools остаются, поэтому секретов рядом быть не должно |

Файлы политик кладут в `/etc/chromium/policies/managed` или `/etc/opt/chrome/policies/managed`, без права записи для пользователя [[Chromium][p-linux]]. Наша сборка — Chrome for Testing и читает `/etc/opt/chrome_for_testing/policies/managed`, проверено 2027-01-02. С `devtools://*` в `URLBlocklist` DevTools закрыты, а агент работает.

## Проверить на тестовом сервере

До открытия регистрации, двумя учётными записями A и B:

1. **JavaScript:** файлы B и системные пути не читаются через полный путь, `../`, ссылку ОС и архив со ссылкой внутри. То же из JavaScript в Калькуляторе, включая доступность там сети и файлов. Прошлые пробы были для файлового менеджера и текстового импорта и экспорта.
2. **SQLite и Firebird:** SQL не подключает и не создаёт файл вне своей папки; база в памяти A не видна B. Если дыра есть — запускается ли сервер без этих библиотек.
3. **Ссылка на пакет B** отклоняется, даже если пакет уже загружен как общий. Так же — XML, XSD, WSDL и XSLT со ссылкой на внешний файл.
4. **Сеть:** из JavaScript, REST, импорта по ссылке и баз недоступны интернет, хост, соседние контейнеры и порт 3185; лицензия при этом выдаётся.
5. **Python** не выполняется в новом узле, предпросмотре и загруженном `.lgp`.
6. 7.4.2 работает с корнем только для чтения. Запуск не от root уже подтверждён на действующей установке.
7. Бесконечный цикл и большая таблица у A: что происходит с B, помогает ли «Остановить» в диспетчере.
8. Сколько памяти занимает пустой Server и как монитор Guardant считает второй Server.
9. Политики Chromium действуют, агент при них загружает, скачивает и управляет окном.

[roles]: https://help.loginom.ru/userguide/admin/users/roles.html
[matrix]: https://help.loginom.ru/userguide/admin/users/access-matrix.html
[users]: https://help.loginom.ru/userguide/admin/users/index.html
[params]: https://help.loginom.ru/userguide/admin/parameters/index.html
[py-param]: https://help.loginom.ru/userguide/admin/parameters/python-parameters.html
[exec-param]: https://help.loginom.ru/userguide/admin/parameters/exec-program-parameters.html
[sec]: https://help.loginom.ru/userguide/admin/parameters/security-parameters.html
[js-py]: https://loginom.ru/blog/use-javascript-python
[tech]: https://loginom.ru/blog/loginom-technique
[r62]: https://loginom.ru/blog/release-6-2
[r727]: https://loginom.ru/blog/release-727
[r73]: https://loginom.ru/blog/release-73
[k8s]: https://loginom.ru/blog/loginom-kubernetes
[req]: https://help.loginom.ru/adminguide/linux/server/index.html
[docker]: https://help.loginom.ru/adminguide/linux/server/install-docker-podman.html
[native]: https://help.loginom.ru/adminguide/linux/server/loginom-linux.html
[update]: https://help.loginom.ru/adminguide/linux/server/update-docker.html
[config]: https://help.loginom.ru/adminguide/linux/server/config.html
[lic]: https://help.loginom.ru/adminguide/licenses_general/index.html
[editions]: https://help.loginom.ru/userguide/compare-editions.html
[py-lim]: https://help.loginom.ru/userguide/processors/programming/python/python-features-restriction.html
[exec]: https://help.loginom.ru/userguide/processors/integration/exec-program.html
[fetch]: https://help.loginom.ru/userguide/processors/programming/java-script/fetch-api.html
[fs]: https://help.loginom.ru/userguide/processors/programming/java-script/fileapi.html
[calc]: https://help.loginom.ru/userguide/processors/transformation/calc/javascript.html
[rest]: https://help.loginom.ru/userguide/integration/connections/list/rest-service.html
[soap]: https://help.loginom.ru/userguide/integration/connections/list/soap-service.html
[txt]: https://help.loginom.ru/userguide/integration/import/txt/
[sql]: https://help.loginom.ru/userguide/processors/integration/sql-script.html
[sqlite]: https://help.loginom.ru/userguide/integration/connections/list/sqlite.html
[fb]: https://help.loginom.ru/userguide/integration/connections/list/firebird.html
[odbc]: https://help.loginom.ru/userguide/integration/connections/list/odbc.html
[kafka]: https://help.loginom.ru/userguide/integration/connections/list/kafka.html
[ref]: https://help.loginom.ru/userguide/workflow/reference-to-package.html
[1c]: https://help.loginom.ru/userguide/integration/connections/list/1c.html
[tab]: https://help.loginom.ru/userguide/integration/connections/list/tableau.html
[access]: https://help.loginom.ru/userguide/integration/connections/list/msaccess.html
[xl]: https://help.loginom.ru/userguide/integration/connections/list/excel.html
[vars]: https://help.loginom.ru/userguide/workflow/variables/predefined-variables.html
[p-block]: https://chromeenterprise.google/policies/url-blocklist/
[p-allow]: https://chromeenterprise.google/policies/url-allowlist/
[p-ext]: https://chromeenterprise.google/policies/extension-install-blocklist/
[p-dialog]: https://chromeenterprise.google/policies/allow-file-selection-dialogs/
[p-down]: https://chromeenterprise.google/policies/download-restrictions/
[p-dev]: https://chromeenterprise.google/policies/developer-tools-availability/
[p-linux]: https://www.chromium.org/administrators/linux-quick-start/
