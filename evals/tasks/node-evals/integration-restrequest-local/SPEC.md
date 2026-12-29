# REST GET с имитацией из файла

Статус — `live_reference: pending`. Поле `reference` указывает на этот SPEC для загрузки метаданных.

Контракт `integration-restrequest` / `integration.rest_request` (`request`) взят из `docs/node-development/registry.json`, `packages/loginom-runtime/client/lib/rest-request-parameters.mjs` и карточки режима `packages/product/skills/loginom-automation/references/nodes/integration.rest_request.md`. Офлайн-тест вызывает штатный валидатор параметров через Bun. Он принимает GET без таблицы, тела и параметров URL при наличии абсолютного пути файла имитации и отклоняет включённую имитацию без пути. Ни валидатор параметров, ни оракул не инициируют сеть.

На будущей приёмке `component.integration.RestRequest` должен иметь включённую имитацию из доставленного `response.json` и выдавать одну строку на выходе 0. Readback должен связывать её с тем же запуском нативного узла, который питает текстовый экспорт. URL из зарезервированной зоны `.invalid` служит только значением настройки. Любой фактический сетевой запрос нарушает условия кейса.

Оракул берёт исходный JSON-текст без повторной сериализации и записывает его в поле `Response` для `RequestID=0`. Кириллица, кавычки и пробелы различают сырой ответ и повторно сериализованный объект. Поля JSON остаются внутри `Response`. Контрольные ошибки — выключенная имитация, утерянный или изменённый текст и RequestID от единицы.

## Воспроизводимость

Из каталога кейса с Bun в PATH выполните `python3 -B -m unittest discover -p test_oracle.py`, затем в Bash `set -o pipefail; python3 -B oracle.py | cmp - oracle.csv`. Хэши проверяются командой `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
6b6770dc341d05ebe73d62d76a126e001da79b31a8408cf9026056487bdca49d  inputs/response.json
455d6d329dce479315729058512a2521bfe06d9057f0b05f25fd5841369d58ed  prompt.md
511ff8b30666c14c155c8077acf0c3751833d8c4da73cd33b3484497e84cba6b  task.json
8f441cfea8ecf3942b7b40d4fc503924639e3ff6cf787234ddde240a3e7ebd91  acceptance.json
b80a2b5fc2a86474998d3d9a4ddbe437d4288ba95ad90c3f2677aba162fe87d2  oracle.py
9984f75268f24ae580373ecc36312770c430a4cec75e30e3f5d0674c3cbb5a8c  test_oracle.py
80d0eb9c8bd08c8fed7cd3ec75f2fc9618d03cbd98b993f81786051b8575ca4b  oracle.csv
```

## Доказательство сетевой изоляции

Оператор изолированного прогона сохраняет `network-policy.json` рядом с
`result.json` на стороне проверяющего. В квитанции указываются
`external_egress: "denied"`, `connection_probe_disabled: true`, `session_id`,
`operation_id`, `execution_id` и границы действия запрета
`active_from_ms` / `active_through_ms` в миллисекундах Unix. Интервал должен
охватывать настройку подключения и выполнение операции REST из `events.jsonl`.
Квитанция относится к исходящему трафику исполняющего узел Loginom, включая DNS,
и к запрету проверки подключения. Её предоставляет оператор изоляции.
