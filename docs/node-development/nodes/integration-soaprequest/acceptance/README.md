# Приёмка r01 и r02

WSDL для `Sum` — `https://soap.kartamyshev.dev/runs/{run_id}/soap/sum.wsdl`.
Сервер Loginom 7.4.2 загрузил его по HTTPS с публичным сертификатом и включённой
проверкой сертификата. Адрес SOAP 1.1 в WSDL — `http://soap.kartamyshev.dev/runs/{run_id}/soap/sum11`.
Через него Loginom выполнил запросы без аутентификации. Контракт маршрутов
и формат ledger описаны в документации фикстуры.
[SOAP-фикстура, PR #1999](https://github.com/gooddaytoday/loginom-ai-agent/blob/c4706cd7026cc4f448003f48f91b23c8cd05f1c4/scripts/node-acceptance/fixtures/README-http-fixture.md#soap).

| Задание | Ожидания cold | Проверка ledger |
|---|---|---|
| [По строкам](task.md) | [expected.json](expected.json), узел «Сумма по строкам», порты 0, 1, 2 | Пять POST с `[10]`, `[20]`, `[11]`, `[5]`, `[-1]` соответственно. |
| [По группам](task-groups.md) | [expected-groups.json](expected-groups.json), узел «Сумма по заказам», порты 0, 1, 2 | Три POST для `ORD-A`, `ORD-B`, `ORD-C` с `[10,20,11]`, `[5]`, `[-1]` соответственно. |
| [Заголовок](task-headers.md) | Те же таблицы, что в [expected.json](expected.json). | В каждом POST по строкам `headers.x-case-id = sum-rows`. |
| [Без зоны](task-dates-no-zone.md), [без зоны для даты](task-dates-date-no-zone.md), [всегда с зоной](task-dates-with-zone.md) | [expected-dates.json](expected-dates.json), узел «Даты доставки», порт 0. | Один POST на `dates/soap11` для каждой политики, с `Name=local` и значениями из таблицы ниже. |

Проверяющий сверяет ledger вручную, вне автоматического PASS. Совпадение
таблиц cold-check для `headers` и `Sum` по строкам ожидаемо. Все три сценария
`Dates` тоже дают одинаковую таблицу между собой. Заголовок и различия в
сериализации дат видны в журнале запросов сервиса.

Во всех POST для `Sum` SOAPAction равен `"urn:loginom:fixture:soap/Sum"`.
Сверяются и число POST, и содержимое каждого конверта. Отрицательный `Item`
даёт HTTP 500 и объявленный `SumFault` со строковым `Code=NEGATIVE_ITEM`, который
Loginom выводит на порт 1 отдельно от целочисленного `ErrorCode=5` на порту 2.
Успешные ответы имеют HTTP 200 и `ErrorCode=0`. Порт 0 содержит целый `Total`
и строковый `RequestId` из ответа. В режиме по строкам Loginom именует эхо
`RequestId_1`, так как на выходе уже есть целый служебный `RequestID`.
В режиме группировки Loginom выводит строковый `OrderId` и отдельное эхо
`RequestId` на порту 0. Проба подтвердила оба значения для успешных групп.

Вход для `Sum` — [data/items.csv](data/items.csv), для `Dates` —
[data/dates.csv](data/dates.csv). `python3 oracle.py --write` обновляет
ожидания и [манифест](fixtures/manifest.json),
`python3 oracle.py --check` проверяет воспроизводимость файлов. Манифест
фиксирует байты, SHA-256, кодировку, разделитель столбцов, NULL-маркер и типы.
В тестовых строках нет пустых значений. Различие NULL и пустой строки в SOAP-ответе
имеет статус `not_checked`.

## Временная зона запроса

WSDL — `https://soap.kartamyshev.dev/runs/{run_id}/soap/dates.wsdl`.
Поля `Date` и `DateTime` загружаются как «Дата/Время». Для каждого режима
из ledger нативно получен один POST, HTTP 200 и
SOAPAction `"urn:loginom:fixture:soap/Dates"`, с `RequestId=DATE-A`.
Cold проверяет эхо `RequestId` на порту 0. Политику запроса проверяют
по суффиксам дат внутри XML-конверта.

| Политика | Ожидаемые суффиксы `Date` / `DateTime` | Значения в ledger на стенде |
|---|---|---|
| Не указывать | отсутствует / отсутствует | `2026-01-03` / `2026-01-03T03:04:05` |
| Не указывать для даты | отсутствует / есть | `2026-01-03` / `2026-01-03T03:04:05Z` |
| Указывать всегда | есть / есть | `2026-01-03Z` / `2026-01-03T03:04:05Z` |

## Сбор доказательств

Каждой пробе выделяется новый `run_id`. Ledger читается по `GET /admin/runs/{run_id}/ledger`
с `Authorization: Bearer $FIXTURE_ADMIN_TOKEN`. Сверять только POST нужного
маршрута, отделяя GET WSDL и дельту холодного выполнения. Ключ нужен для
проверяющей стороны. Модель получает URL WSDL с подставленным `run_id`.

В текущем `run-check.py` сценарии SOAP и подстановка `{{SOAP_WSDL_URL}}`
отсутствуют. Для подключения комплекта нужны сценарии для пар задание/ожидания
из таблицы с явным `input_files`. При подготовке каждой попытки выделяется
уникальный `run_id`. В `Runner.model` перед записью задания подставляется URL
с `sum.wsdl` или `dates.wsdl` согласно сценарию. При сохранении пакета адрес
становится частью подключения. Для cold того же пакета сверяется дельта
того же ledger. CSV-экспорт для этих проверок
не требуется.

## Вызов без входа

Без связанной таблицы Loginom отправил один `<Sum/>` без обязательного
`RequestId`. Фикстура ответила HTTP 400 с JSON, Loginom вывел на порт 2
`RequestID=0` и `ErrorCode=6`. Успешный ответ без входа — `not_checked`,
поскольку `Sum` и `Dates` требуют `RequestId`.
