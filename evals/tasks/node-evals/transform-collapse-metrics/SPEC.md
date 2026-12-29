# Свёртка столбцов с сохранением числовых подтипов

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

Узел `transform.collapse_columns`, режим `unpivot`, план `accepted_scope_maintenance` в реестре `docs/node-development/registry.json`.

**Граф.** Импорт `metric-readings.csv` → `transform.collapse_columns` → текстовый экспорт из порта 0. `RowID` информационный, список транспонируемых полей `Faults,Count,Drift`, `ignore_empty=true`. Явный маппинг выхода оставляет `RowID` и отображает `Names,Values,DataTypes` в `Metric,Reading,Kind`. `DisplayNames` исключён.

**Результат.** Oracle обходит исходные строки по порядку, затем транспонируемые поля в заданной последовательности, отличной от заголовка входа. Для каждой ячейки со значением он переносит значение с исходным числовым подтипом и кодом 4 (integer) или 3 (real). Ноль остаётся строкой результата, запись с тремя NULL не даёт строк.

Семантика основана на `docs/node-development/nodes/collapse-columns/acceptance/v040/task-ignore.md` и карточке `transform.collapse_columns`. При живой проверке Variant и подтипы каждой ячейки Reading требуют точного чтения порта. CSV подтверждает значения, коды типов и порядок строк.

## Воспроизводимость

В каталоге кейса выполните `python3 -B -m unittest discover -p test_oracle.py` и `python3 -B oracle.py | cmp - oracle.csv`.
Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
63786ecc6352a30129f325813daa326b92386cc0b823551b58960944c1553a09  inputs/metric-readings.csv
6965358b51241316be202ec46dd78cfac9089c3626a54cf68fdbde576372473c  prompt.md
ad8459609163b4b758ef65a532258d6bffd48cce879433993d7efd9498143cf8  task.json
de085bca3999b75476c491fc3d251ffa816ce2105da7faf3b902968b791f595c  acceptance.json
77b66324324a883df4c6b94b181553fadcef5e31b10cb34f5ea231a3849b3cb9  oracle.py
284364f7b4866a7f482a234b097802829a614f72f09539cae3f85d92cddc9bad  test_oracle.py
3642a0242ab5af0c83ac7d1a98086d293937c67b5fba8bbd10b71c8fb5888eda  oracle.csv
```
