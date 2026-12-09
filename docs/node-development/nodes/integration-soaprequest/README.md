# SOAP-запрос

Устойчивый ID — `component.integration.SoapRequest`. Slug — `integration-soaprequest`.
Исторический номер не назначен.

[Подплан](plan.md) · [Наблюдения этапа 0](discovery.md) · [Приёмка этапа 1](acceptance/README.md) · [Реестр](../../registry.json).

## Состояние

Подплан для базы 0.4.5 в статусе `ready_for_development`. Loginom загрузил
WSDL и выполнил `Sum` по строкам и группам с раздельными результатами
и fault. Оставшиеся проверки перечислены в [подплане](plan.md#4-проверки-приёмка-и-завершение).

## Объём по этапам

- Этап 1 — операция, сопоставления, три выхода, режимы отправки, HTTP-заголовки и временная зона запроса.
- Этап 2 — разбор ответа, fault и режимы отладки. [Наблюдения этапа 2](discovery-stage2.md) добавляются с этапом.
- Этап 3 — WSDL, аутентификация и протоколы. Запланированы [наблюдения этапа 3](discovery-stage3.md) и [проверки доступности](discovery-access.md).

Для первого этапа используется Loginom 7.4.2 и развёрнутый WSDL 1.1 для `Sum`
с повторяемым аргументом и объявленным `SumFault`.

## Источники

- [Справка](https://help.loginom.ru/userguide/processors/integration/soap-request.html), `loginom-help@353e506b:data/processors/integration/soap-request.md`.
- `e2e-tests@486caef44` — исторические требования.
- Runtime `node-contracts.mjs`, `node-support.mjs` и `rest-connection.mjs`. Контракт приёмки — `scripts/node-acceptance/expected-outputs.mjs`.
