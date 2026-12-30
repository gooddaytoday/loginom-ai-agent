# Формула суммы строки в Калькуляторе

Статус — `live_reference: pending`. Поле `reference` указывает на этот SPEC для загрузки метаданных.

**Граф.** Импорт `lines.csv` → `transform.calculator` (`TBGCalcData`, режим `expression`) → текстовый экспорт из порта 0. Калькулятор добавляет вещественное поле `NetAmount` выражением `Qty * UnitPrice - Discount`.

**Результат.** Поля `LineId,Qty,UnitPrice,Discount,NetAmount` в исходном порядке строк. Oracle вычисляет произведение и разность над десятичными числами без принудительного округления. Синтетический вход включает положительное, нулевое и отрицательное количество, ненулевую скидку и десятичную цену. Абсолютный допуск сравнения результата — `1e-10`.

Режим выражений и новые поля входят в `accepted_scope_maintenance` узла `calculator` из `docs/node-development/registry.json`. Способ настройки описан в `docs/node-development/nodes/calculator/README.md`. В живом пакете нужно подтвердить сохранённое выражение и связь с экспортом.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
cfcb9587a91fe2e060da20326bb85f04af9137e3c90be348eaa34479cb5091fd  inputs/lines.csv
6823598163c95993d9f7993451e5f60ae81a3d48dcfd2e47fd765989b00f6d51  prompt.md
e2229db7a34899834595ccea13a409fa8b34225ad2b25d42ad8fe370e4e5f272  task.json
bb0ab653b7b22d06307d90647128d6747579fb4ec6a4abbd005ae2a9927056aa  acceptance.json
69d71c6b66f1f78e9dffb3300ae15de9290a8eae273312744d81bc6c8c0648ce  oracle.py
fecbf1e3b410eccdfa080d6dc0d86589892b616f15e7b7f4fed3e5cc68000284  test_oracle.py
48bf92a39f179aeb9066c6abb9f3b49dfcc196b1e11b0a865ce6952b8bb725d0  oracle.csv
```
