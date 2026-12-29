# Трёхуровневая числовая сортировка с NULL

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

Узел `transform.sorting`, режим `keys`, план `accepted_scope_maintenance` в реестре `docs/node-development/registry.json`.

**Граф.** Импорт `sort-readings.csv` → `transform.sorting` → текстовый экспорт из порта 0. Три целочисленных ключа заданы явно: `Batch ASC`, `Priority DESC`, `RowID ASC`. Сравнение по локали отключено.

**Результат.** Oracle помещает NULL перед любым целым Batch, включая отрицательное, и сравнивает значения Batch численно. Внутри группы ключи равны `(-Priority, RowID)`. Вход содержит равные пары Batch/Priority и переставленные RowID, поэтому одной стабильности сортировки недостаточно. Порядок строк проверяется полностью, включая порядок внутри группы NULL.

Семантика ключей и NULL основана на `docs/node-development/nodes/sorting/acceptance/modes/oracle.py` и карточке `transform.sorting`. При живой проверке нужны сохранённый список ключей с направлениями, три целочисленных поля и CSV с исходным составом строк.

## Воспроизводимость

В каталоге кейса выполните `python3 -B -m unittest discover -p test_oracle.py` и `python3 -B oracle.py | cmp - oracle.csv`.
Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
09f36214f215870f0bfe802c44fc565f8a54f7d9b1c6392c0b87ceb1c56c06ec  inputs/sort-readings.csv
0ce1130584fe6d91b07911465fbadeb02c143faa6d8b2baa8051e25e8724770a  prompt.md
4b3c5d23c416e84169c31ccfaf3fd7f8421d1b314b21eb3305fa4f02ac93beb4  task.json
929d9d011bb3d0d7f917e24ea1a0fbb59f444e6145b102068d3d42a6a6113817  acceptance.json
4e6b1070f0f11e3320e1673c2a344a2f13705be67f4f6c12050b76f5d796beaa  oracle.py
3488b3ff986a38036db0baeb62aec28d4114925d31303f6bfb2a4568634c33ad  test_oracle.py
89c3794954b0f5b93775e15c867e842c3f039033bb78182acea861b49932787d  oracle.csv
```
