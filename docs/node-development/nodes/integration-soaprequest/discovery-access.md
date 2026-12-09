# SOAP-запрос: настройки доступа подключения «SOAP-сервис» (этап 3, r05)

09.12.2026, 10:54–11:18 и 11:13–11:24 UTC (две сессии), LAB-4311. База `v045-soap@8f02323f40b0b9e370a5e9d91b4a5f4f940337e9`.
Стенд `https://app.loginom.ai/app/?testable=true`, Loginom **7.4.2**
(`LoginForm;Login;lblProductVersion` = «Версия: 7.4.2», `bg.app.Version` = `7.4.2`),
worker пары `31aeee65-f9bd-4de5-82c3-ec2a64ddbeb5`, без роли администратора.
Хост mas2: Chromium 1246 headless, Node 24.19.0, под `nice -n 19`, load1 на старте 0.83.
Это ручная native-проба по `data-tid` без сборки CLI и модельных прогонов. Это не PASS.
Учётные данные только искусственные: `lab4311-fake-user`, `lab4311-fake-pass`,
`lab4311-fake-token`, `lab4311-fake-user2`, `lab4311-fake-pass2`, `lab4311-fake-keypass`, несуществующие `lab4311-fake-cert.pem` и `lab4311-fake-key.pem`.
Сырые снимки DOM лежат во вложении карточки `native-probe.jsonl`, шаги 001–033 и 101–107. В Git их нет.
Исследовательский пакет: `/freak-dev3-worker-78e9bc9b/lab4311-soap-access-probe.lgp`, в нём два подключения проб. Секреты в них искусственные.

Ниже везде `WF = MF;TF-1;WizardModelConnectionForm`, `W = WF;ConnectionWizard`,
`L = MF;TF-1;ConnectionsViewWizard`. Номер вкладки `TF-1` в коде не фиксировать.

## Стоп-условия не сработали

| Условие | Наблюдено |
|---|---|
| Компонент в палитре | `MF;TF-1;ModelForm;colVendors_Компоненты>Интеграция>SOAP-запрос` (шаг 003) |
| Подключение без администратора | Модуль → плитка «Подключения» → `L;pnlConnectionsTree;headercontainer;text_Источники_данных>Веб-сервисы>SOAP-сервис;TreeText` (двойной щелчок). Появилась плитка «Метка:SOAP-сервис», `L;tbrActions;btnConfigConnection` открывает мастер (шаг 005) |
| WSDL загружается сервером Loginom | Да. Проверено кнопкой мастера `W;btnSourceTest`, запрос выполняет сервер, см. ниже |

## WSDL, загружаемые сервером (`W;btnSourceTest`)

| Источник | Наблюдённый ответ мастера |
|---|---|
| `https://graphical.weather.gov/xml/SOAP_server/ndfdXMLserver.php?wsdl` | «Тестирование соединения прошло успешно». **Выбран для подключения пробы (HTTPS)** |
| `http://www.dneonline.com/calculator.asmx?WSDL` | успешно (HTTP) |
| `https://www.dneonline.com/calculator.asmx?WSDL` | `Ошибка загрузки WSDL. Имя файла: … 1. Ошибка при выполнении HTTP запроса. TCP/IP Socket error -2: Operation now in progress` |
| `https://www.dataaccess.com/webservicesserver/NumberConversion.wso?WSDL`, `https://apps.learnwebservices.com/services/hello?WSDL` | TLS проходит, разбор не проходит: `1. Атрибут "soapAction" обязателен для элемента "operation"` |
| `https://www.crcind.com/csp/samples/SOAP.Demo.cls?WSDL` | `… TCP/IP Socket error -2: Failed to verify SSL connection, X509_v error: hostname mismatch` |

Ошибка приходит окном `msgbox` с заголовком «Loginom 7.4.2». Текст начинается с «Тестирование соединения»,
кнопка `msgbox;tlb;ok`. Окно успеха имеет tid `msgbox-1;…`, суффикс генерирует Ext.
Публичные сервисы годятся только как проба доступности на эту дату. Для приёмки нужен контролируемый сервис.

## Мастер подключения

Заголовок `WF;cardWizardPanel;p.h` = «SOAP-сервис (параметры подключения)». Мастер одностраничный.

| Поле | data-tid | Умолчание | Зависимость |
|---|---|---|---|
| Режим метки | `W;cbxConnectionTitleMode` | «Автоматическая метка» | метка `W;fldLabel` после ввода WSDL = `SOAP: <источник WSDL>` |
| Аутентификация для получения WSDL-файла | `W;txtWSDLAuth` (readonly), кнопка `W;txtWSDLAuth;trg_triggerWSDLAuthSettings` | «Не требуется» | открывает окно `WF;AuthModalWindow` |
| Источник WSDL | `W;pedWSDLSource;ValueControl` (+`;trg_picker` для файла хранилища) | пусто | `W;btnSourceTest` |
| Резервный источник | `W;pedReserveWSDLSourceOn` → `W;pedReserveWSDLSource`, `W;btnReserveTest` | выкл.; поле и кнопка disabled | вне этой карточки |
| XSLT | `W;pedXSLTOn` → `W;pedXSLT` | выкл.; поле disabled | вне этой карточки |
| Тайм-аут подключения (мс) | `W;pedTimeOut;ValueControl` (spinner) | `60000` | — |
| Не проверять сертификат сервера | `W;pedIgnoreCertificateErrors;ValueControl` (щелчок по `…;DisplayEl`, состояние — класс `x-form-cb-checked`) | выкл. (проверка включена) | виден: на стенде нет администраторской политики «Всегда проверять» |
| Аутентификация, как и для получения WSDL | `W;pedClientUsesWSDLAuth;ValueControl` (щелчок по `…;DisplayEl`, у `InputEl` перехват указателя) | **вкл.** | при вкл. `W;txtAuth` disabled |
| Тип аутентификации (операций) | `W;txtAuth` (readonly), кнопка `W;txtAuth;trg_triggerAuthSettings` | «Не требуется», disabled | открывает **второе** окно `WF;AuthModalWindow-1` |
| Комментарий | `W;fldDescription` | пусто | — |
| Готово / Подключить | `WF;btnDone` / `WF;btnExecute` | — | при заполненном источнике оба вернули к списку `L` без сообщений. При пустом источнике Done отказывает, см. «Отказы» |

Закрытие `WF;btnClose` спрашивает «Подтвердить / Вы действительно хотите закрыть мастер настройки?»
с кнопками `msgbox-N;tlb;yes|no`. «Да» отбрасывает изменения.

## Окно «Настройка аутентификации»

Одинаково для WSDL и для операций. Различается только корень: `WF;AuthModalWindow`
и `WF;AuthModalWindow-1`. Суффикс выдаёт Ext **по порядку первого открытия в мастере**: окно, открытое первым, получает корень без суффикса (шаги 101, 103: первым открыто окно операций — оно `AuthModalWindow`, окно WSDL — `-1`). При повторном открытии в том же мастере корень сохраняется.
Искать окно по видимому корню, а не по номеру. Список `…;AuthenticationForm;pedAuthMode;ValueControl`,
раскрытие `…;trg_picker`, пункты `…;boundlist;<пункт с _ вместо пробелов>`. Кнопки `…;btnOK`, `…;btnCancel`.
Escape закрывает окно как «Отмена».

Пункты списка в этом порядке и **одинаковы в обоих окнах** (шаги 007, 013):

| Пункт (tid-суффикс) | Поля (`…;AuthenticationForm;…`) | Тип input | Умолчание |
|---|---|---|---|
| Не требуется | — | — | выбран по умолчанию |
| Имя пользователя и пароль | `pedUserName;ValueControl`, `pedPassword;ValueControl` | text / **password** | пусто / 8 × U+001B |
| Basic | те же `pedUserName`, `pedPassword` | text / password | пусто / 8 × U+001B |
| Токен OAuth | `pedToken;ValueControl` | **text** | пусто |
| Клиентский сертификат из хранилища | `cbxStore` (+`trg_picker`), таблица `grdCertList` (`colSubjectName`, `colIssuer`, `colSubject`, `colStart`, `colExpiry`, `colSerialNumber`) | — | список хранилищ **пуст**, таблица пуста (Linux) |
| Файлы сертификата клиента | `pedSSLCert;ValueControl`, `pedSSLKey;ValueControl` (оба с `trg_picker`), `pedSSLKeyPassword;ValueControl` | text / text / password | пусто / пусто / 8 × U+001B |

Гипотеза плана §5 «Basic есть только у REST» **не подтвердилась**: в окне SOAP пункт «Basic» есть,
причём и для WSDL, и для операций. Чем он отличается от «Имя пользователя и пароль»
(вероятно, превентивный Basic против согласования Negotiate/NTLM/Basic/Digest), без контролируемого сервиса не установлено.

### Отказы

| Действие | Результат |
|---|---|
| OK при пустом имени, пустом токене, пустых путях сертификата, хранилище без выбранного сертификата | **Окно не отказывает**: закрывается, `txtWSDLAuth`/`txtAuth` показывает выбранный режим. Признаков `x-form-invalid` нет |
| Тест WSDL, «Имя пользователя и пароль» с пустым именем, публичный HTTP WSDL | успешно: публичный сервис не требует входа |
| Тест WSDL, Basic `lab4311-fake-user`, публичный HTTP/HTTPS WSDL | успешно (тот же предел) |
| Тест WSDL, «Файлы сертификата клиента» с несуществующим путём | `Ошибка загрузки WSDL. Имя файла: https://graphical.weather.gov/…?wsdl 1. Файл "/freak-dev3-worker-78e9bc9b/lab4311-fake-cert.pem" не найден` |
| Тест WSDL, «Клиентский сертификат из хранилища» без сертификата | успешно: на Linux сертификат не передаётся |
| Тест crcind, флаг «Не проверять сертификат» выкл. | `… Failed to verify SSL connection, X509_v error: hostname mismatch` (шаги 017, 103) |
| hostname mismatch, флаг «Не проверять сертификат» вкл. | TLS пройден, далее `Ошибка запроса документа "…": 404 (Not Found)`. Флаг действует на загрузку WSDL. После его выключения тот же хост снова дал hostname mismatch (шаг 103) |
| **Готово при пустом «Источник WSDL»** | мастер не закрывается, появляется кнопка ошибки `WF;btnError` («Подробнее...»). Она открывает `msgbox`: **«Не указан источник WSDL»** (шаги 101, 102) |
| Готово с WSDL Basic + операции Токен OAuth | сохранено без сообщений |
| Готово с WSDL «Файлы сертификата клиента» по несуществующим путям + операции «Имя пользователя и пароль» | **сохранено без сообщений** (шаг 103). Done не проверяет учётные данные и файлы: ошибка появится только при загрузке WSDL или вызове |

Отказ из-за неверных учётных данных (401/403) наблюдать нельзя: публичные WSDL вход не требуют.
Этот текст отказа должна снять карточка контролируемого сервиса.

### Раздельная аутентификация WSDL и операций

- По умолчанию `pedClientUsesWSDLAuth` включён, `txtAuth` disabled со значением «Не требуется». Значение WSDL туда не копируется.
- После снятия флага `txtAuth` становится доступным со своим значением, а не с режимом WSDL. В пробе WSDL = «Имя пользователя и пароль», операции = «Не требуется».
- После повторного включения флага `txtAuth` снова disabled, но **показывает собственное прежнее значение** («Токен OAuth»), а не режим WSDL. Шаг 030. Readback по `txtAuth` при включённом флаге ничего не говорит о фактической аутентификации операций. Источник истины — флаг.

## Что сохраняется и как показывается

Подключение 1: WSDL — Basic, `lab4311-fake-user` / `lab4311-fake-pass`. Операции — отдельно, Токен OAuth `lab4311-fake-token`. Флаг сертификата выкл.
Чтение после `WF;btnDone` → выбора плитки → `L;tbrActions;btnConfigConnection` (шаг 020). Повторное чтение после
Save As в `/freak-dev3-worker-78e9bc9b/lab4311-soap-access-probe.lgp`, выхода, **нового браузерного контекста**,
входа и открытия пакета (шаги 024–029) дало то же самое:

| Поле | После Done | После Save, выхода, нового контекста |
|---|---|---|
| `txtWSDLAuth` | Basic | Basic |
| WSDL `pedUserName` | `lab4311-fake-user` (открытым текстом) | то же |
| WSDL `pedPassword` (type=password) | 8 × U+001B, **не введённое значение** | то же |
| `pedClientUsesWSDLAuth` | выкл. | выкл. |
| `txtAuth` | Токен OAuth | Токен OAuth |
| `pedToken` (type=text) | **`lab4311-fake-token` открытым текстом** | то же |
| `pedWSDLSource`, `fldLabel`, `pedTimeOut`, `pedIgnoreCertificateErrors` | URL, `SOAP: <URL>`, 60000, выкл. | то же |

Подключение 2 (шаги 103–106): WSDL — «Файлы сертификата клиента», `/freak-dev3-worker-78e9bc9b/lab4311-fake-cert.pem`,
`…/lab4311-fake-key.pem`, пароль ключа `lab4311-fake-keypass`. Операции — отдельно, «Имя пользователя и пароль»
`lab4311-fake-user2` / `lab4311-fake-pass2`. Флаг «Не проверять сертификат» **вкл.** Перечитано после Done и после
Save (замена файла `msgbox-1;tlb;yes`), выхода, нового контекста и входа. Чтение через 7 с после открытия:

| Поле | После Done | После Save, выхода, нового контекста |
|---|---|---|
| `txtWSDLAuth` | Файлы сертификата клиента | то же |
| `pedSSLCert`, `pedSSLKey` | оба пути открытым текстом | то же |
| `pedSSLKeyPassword` (type=password) | 8 × U+001B, не введённое значение | то же |
| `pedClientUsesWSDLAuth` | выкл. | выкл. |
| `txtAuth` | Имя пользователя и пароль | то же |
| операции `pedUserName` / `pedPassword` | `lab4311-fake-user2` / 8 × U+001B | то же |
| `pedIgnoreCertificateErrors` | вкл. | вкл. |

Выводы:

- Пароли (`pedPassword`, `pedSSLKeyPassword`) **никогда не отдаются в DOM**. И у нового подключения, и у сохранённого
  поле содержит одинаковую маску из 8 символов U+001B. **По UI нельзя отличить «пароль задан» от «не задан».**
  Гипотеза: нетронутая маска означает «оставить сохранённое». Проверить её может только контролируемый сервис.
- Токен OAuth, имя пользователя и пути сертификата хранятся в подключении пакета и **читаются из DOM открытым текстом**.
  Токен — секрет: runtime не должен передавать его модели. Имя и пути секретом не считаются.
- Гонка чтения: сразу после открытия мастера сохранённого подключения `txtWSDLAuth`, `txtAuth` и `pedTimeOut` были пустыми.
  Через ~2 с они заполнились (шаги 028, 029). Флаги шага 028 сняты в том же раннем снимке, поэтому
  подтверждение флагов после повторного входа — шаг 106 (ожидание 7 с). Читать нужно после стабилизации, как `committed` в `rest-connection.mjs`.
- Вопрос о деактивации при открытии мастера не появлялся: подключение не было активно.

## Предложение контракта (не реализовано)

Отдельный объект `connection` узла `integration.soap_request`. Все enum строковые.

```text
connection:
  name                      string — метка подключения; пустое значение = автоматическая «SOAP: <wsdl_source>»
  wsdl_source               string — URL (http/https) или путь в файловом хранилище пользователя
  connect_timeout_ms        integer ≥0, default 60000; 0 = без ограничения; это не тайм-аут запроса
  verify_server_certificate boolean, default true (= снятый «Не проверять сертификат сервера»);
                            false только по явной просьбе пользователя
  wsdl_auth                 Auth — доступ при загрузке WSDL
  operation_auth            Auth | {mode: "same_as_wsdl"}, default same_as_wsdl
                            (= флаг «Аутентификация, как и для получения WSDL»)
Auth.mode:
  "none"                      — без аутентификации
  "username_password"         — username (string, обязателен), password (write-only); сервер выбирает Negotiate/NTLM/Basic/Digest
  "basic"                     — username, password (write-only); отдельный пункт Basic
  "oauth_token"               — token (write-only, обязателен), OAuth 2.0 bearer
  "client_certificate_files"  — certificate_path, private_key_path (пути хранилища, обязательны),
                                private_key_password (write-only, необязателен)
  "client_certificate_store"  — отклонять до мутации: хранилище Windows, на Linux список пуст
```

Описания для модели (`description`), кратко: *wsdl_auth применяется только при загрузке описания, operation_auth — к каждому
вызову операции. Получение WSDL не доказывает, что вызов авторизован. Секреты передаются только на запись и не возвращаются.*

Правила runtime:

- Обязательные поля проверять **в runtime до мутации**. Окно аутентификации пустые значения не отклоняет, Done — тоже (отказывает только при пустом источнике WSDL: «Не указан источник WSDL»). Без проверки ошибка всплывёт только при загрузке WSDL или вызове.
- Write-only: `password`, `private_key_password` и `token` вводятся только при явной передаче. Если поле опущено, runtime не трогает маску или поле.
  Пароли и так не видны. Токен виден, но readback его не возвращает.
- Readback: `{mode, username?, certificate_path?, private_key_path?, secrets: "write_only"}` для каждого из `wsdl_auth` и
  `operation_auth`. Плюс `operation_auth.mode = "same_as_wsdl"` по флагу, а не по `txtAuth`.
  Флагов `password_set` не давать: UI не различает «задан» и «не задан». `token_set` технически наблюдаем (непустое поле),
  но его можно добавить только по решению владельца.
- Никогда не возвращать модели текст `pedToken`, `pedPassword` и `pedSSLKeyPassword`. Отказы мастера передавать без секретов:
  текст сообщения содержит только путь или URL.
- Изменение режима существующего подключения — только по явной просьбе. Иначе действует правило REST: другое подключение — новая метка.

Из `client/lib/rest-connection.mjs` переиспользуется:

- переход модуль → «Подключения» → дерево `Источники_данных>Веб-сервисы>…` (`:131-146`);
- выбор и создание плитки, `openSettings` с вопросом деактивации (`:64-101`);
- `fill` и `committed` — запись Ext-полей с проверкой `lastValue` (`:62-63`);
- чтение `txtAuth` и `pedIgnoreCertificateErrors` по классу `x-form-cb-checked` (`:149-152`);
- Done → повторное открытие → независимое перечтение с проверкой владельца подключения (`:194-202`).

Новое: оба окна аутентификации (у REST `:158` разрешает только «Не требуется»), флаг `pedClientUsesWSDLAuth`,
`W;btnSourceTest` с чтением `msgbox`, источник WSDL вместо `pedURL`. Вопрос W1 (общий код подключения REST/SOAP) решает владелец.
Здесь он не меняется.

## Не проверено на этом стенде

- Фактическая аутентификация: **Negotiate, NTLM, Digest, Basic, OAuth, сертификат клиента** против сервиса, требующего вход.
  Нужно отличать отказ 401/403 и проверять, что секрет дошёл. Только на контролируемом сервисе (`/runs/{run_id}/soap/auth/…`, PR #1999).
- Чем «Basic» отличается от «Имя пользователя и пароль».
- Применяется ли `operation_auth` к вызову операции и не утекает ли в него `wsdl_auth`. Это узел и вызов, следующая карточка.
- Сохраняется ли пароль за маской U+001B: используется при вызове или теряется после Save и повторного открытия.
- Хранилище сертификатов Windows (на Linux пусто), Negotiate/NTLM с доменом Windows.
- Редакции Standard/Enterprise/Desktop: на стенде одна редакция Cloud.
- Администраторская политика «Всегда проверять сертификаты HTTPS» (флаг тогда должен скрываться).
- Реальный клиентский сертификат и ключ (`.pem`/`.pfx`, пароль ключа), выбор файла через `trg_picker`.
- «Тестировать подключение» из списка `L;tbrActions;btnTestConnection`: кнопка осталась disabled, её поведение не исследовано.
- Что делает «Подключить» (`WF;btnExecute`) с неверными учётными данными.
