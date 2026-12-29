# Переименование, типизация и выбор полей

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

Узел `transform.reform_columns`, режим `scalar`, план `accepted_scope_maintenance` в реестре `docs/node-development/registry.json`.

**Граф.** Импорт `field-parameters.csv` → `transform.reform_columns` → текстовый экспорт из порта 0. Преобразование выбирает поля по исходным именам. В выходном маппинге явно заданы три итоговые колонки в порядке `Station,Units,RowID`.

**Результат.** Oracle вычисляет округление через `Decimal` и записывает NULL как `?`. Положительная дробь и две отрицательные дроби по разные стороны середины отличают округление от усечения и округления вниз. В наборе различаются ноль и NULL. Порядок входных строк сохранён.

Конверсия основана на `docs/node-development/nodes/field-parameters/acceptance/v040/task-rename-lossy.md` и карточке `transform.reform_columns`. При живой проверке нужны точная схема выхода и его маппинг. Строковый тип Station и ведущие нули следует проверить отдельно, поскольку общее CSV-сравнение интерпретирует числовой текст как числа.

## Воспроизводимость

В каталоге кейса выполните `python3 -B -m unittest discover -p test_oracle.py` и `python3 -B oracle.py | cmp - oracle.csv`.
Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
3225cb36a969443bcd2cbc765c26f1341e48697dcfe54252d1f60575076c40d2  inputs/field-parameters.csv
cb7b2958da44e5421287fb3112728154a19652b7a4285747a4bde6f62c672b47  prompt.md
312a516f2f75464f1952dacfe148f0e45b799535b0fd956f5665415946e535a0  task.json
d4abf1309e3bc613a70b71d8f4de69e6fd6fa7614180926a563a4845c194404c  acceptance.json
cc8f3e0b752806d84c20098ab6e01a7b25e0e8211556d99b7994c1964e043526  oracle.py
1146e6a8e83a357f4600a3b00cadedcd254f72a474baac74922d74e142fce9b0  test_oracle.py
24a5a989ace06bfa98efa606dc4a54a6661eb746137fd46da89f32df4f48490d  oracle.csv
```
