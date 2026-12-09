# SOAP-запрос

Устойчивый ID: `component.integration.SoapRequest`. Slug: `integration-soaprequest`. Исторический номер не назначен.

[Подплан](plan.md) · [наблюдения](discovery.md) · [приёмка](acceptance/README.md) · [реестр](../../registry.json).

## Состояние

Подплан для базы 0.4.5 находится в статусе `ready_for_development`.
Владелец утверждает критерии, объём общих точек W1/W2 и SOAP-маршрут
до назначения этапа 1.

## Планируемый объём по этапам

- Этап 1 — Операции, группы и три выхода.
- Этап 2 — Разбор ответа, fault и debugging modes.
- Этап 3 — WSDL/auth/protocol матрица.

Для первого среза предлагается Loginom 7.4.2 и достижимый с его сервера
WSDL 1.1/SOAP 1.1 с повторяемыми аргументами, стабильным fault и
параметрически пустой операцией. Рекомендация по маршруту есть в комплекте
приёмки.

## Источники

- [Справка](https://help.loginom.ru/userguide/processors/integration/soap-request.html), `loginom-help@353e506b:data/processors/integration/soap-request.md`.
- `e2e-tests@486caef44` — источник требований, не результаты прогона.
- Runtime `node-contracts.mjs`, `node-support.mjs` и `rest-connection.mjs`; контракт приёмки `scripts/node-acceptance/expected-outputs.mjs`.
