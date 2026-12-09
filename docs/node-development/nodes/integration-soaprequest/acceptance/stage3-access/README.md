# SOAP-запрос, этап 3 (r05): настройки доступа подключения «SOAP-сервис»

LAB-4321. Это комплект до модельных прогонов. Наблюдения на стенде — в [`discovery-access.md`](../../discovery-access.md), раздел «Контролируемый сервис».
Сервис: `soap.kartamyshev.dev` (фикстура PR #1999, SOAP `auth/{wsdl}/{operation}`), только `http://`.
По `https://` загружается только WSDL. Адреса портов в WSDL всегда `http://`.

| Сценарий | WSDL / операция фикстуры | Режим Loginom: WSDL → операции | Предложение проверки ledger |
|---|---|---|---|
| `username-password/` | `none/basic` | Не требуется → «Имя пользователя и пароль» | на каждый вызов POST `401 → 200` |
| `basic/` | `none/basic` | Не требуется → «Basic» | один POST `200`, без 401 |
| `digest/` | `none/digest` | Не требуется → «Имя пользователя и пароль» | на каждый вызов POST `401 → 200` |
| `oauth-token/` | `none/bearer` | Не требуется → «Токен OAuth» | один POST `200`, без 401 |
| `split-wsdl-basic-op-token/` | `basic/bearer` | «Basic» → отдельно «Токен OAuth» | GET `200` без 401, POST `200` |
| `same-as-wsdl/` | `none/basic` | «Basic» → флаг «как и для получения WSDL» | POST `200`. Если 401, Basic не передан операции |

В каждом сценарии одинаковые файлы:

- `task.md` — задание для модели.
- `data/items.csv` — две строки, `R1,7` и `R2,35`.
- `oracle.py` — независимый генератор: stdlib, без runtime и сети.
- `expected.json` — порт 0 узла `integration.soap_request` с меткой из задания, `ordered`.
  В нём три столбца: идентификатор запроса (0, 1), `Total`, `RequestId`. Имена и метки сверяются через `name_any`/`label_any`, потому что имена полей не наблюдались.
  Наблюдённые метки: «Идентификатор запроса», `SumResponse.Total`, `SumResponse.RequestId`.

Проверка: `python3 -I <сценарий>/oracle.py --check`. Все шесть `expected.json` после подстановки `{{PACKAGE_PATH}}` проходят `parseExpectedOutputs`.
Модели передаются только `task.md`, `data/items.csv` и `data/access.csv`.

## Что stock-оснастка пока не умеет (решение владельца, оснастка не добавлялась)

1. **`data/access.csv`** не коммитится. `run-check` для `soap-access-<сценарий>` собирает его
   в каталоге попытки из `fixtures/stage3-access/access.template.csv` и `soap-fixture.vars` (0600).
2. **Ledger.** Cold-check видит только `Total`/`RequestId`, а не то, какая авторизация ушла.
   `run-check` выделяет попытке свой `run_id` (`{{SOAP_WSDL_URL}}` в задании) и сохраняет
   `soap-ledger-main.json` и `soap-ledger-cold.json`. Проверяющий сверяет их с колонкой выше вручную.
3. **Cold-check и пароль.** Пароль за маской переживает Save, новый контекст и повторный вход (наблюдено, `o09`).
   Поэтому cold-повтор вызова должен пройти без повторного ввода. В DOM пароль не виден, токен виден открытым текстом.
4. **Тип узла** `integration.soap_request` — предложение этапа 0, обработчика в базе нет. Комплект проверяет только разбор `expected.json`.

## not_checked

| Что | Почему |
|---|---|
| Negotiate / NTLM | фикстура отдаёт только Basic/Digest/Bearer; домен Windows недоступен |
| «Клиентский сертификат из хранилища» | хранилище Windows; на Linux-стенде список пуст |
| «Файлы сертификата клиента» с реальными `.pem`/`.pfx` и CA | у фикстуры нет mTLS-маршрута для SOAP; TLS-порты фикстуры пишут только handshake |
| Редакции Standard / Enterprise / Desktop | на стенде одна облачная редакция |
| Политика администратора «Всегда проверять сертификаты» | нет прав администратора |
| SOAP 1.2 (`sum12`) с авторизацией | вне r05, все пробы на `Sum11` |
| Текст отказа 401 с не-JSON телом | фикстура отвечает 401 с `application/json`, Loginom показывает ошибку Content-Type, а не 401 |
