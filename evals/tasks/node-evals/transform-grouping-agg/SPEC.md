# Пять агрегатов по группам

Статус — `live_reference: pending`. Поле `reference` указывает на этот SPEC для загрузки метаданных.

**Граф.** Импорт `amounts.csv` → `transform.group_data` (`TBGGroupDataEngine`, `aggregate`, сортировка результата включена) → текстовый экспорт из порта 0. Ключ — `Region`. Меры `count`, `sum`, `min`, `max` и `avg` вычисляются по `Amount`.

**Результат.** Поля `Region,RowCount,Total,MinAmount,MaxAmount,MeanAmount` по возрастанию `Region`. Oracle берёт `RowCount` по всем строкам группы и вычисляет остальные меры по значениям без NULL. Среднее равно сумме, делённой на число непустых значений. В каждой группе fixture есть хотя бы одно непустое значение. Вход включает NULL, ноль, отрицательное значение, повторы и группу из одной строки. Абсолютный допуск сравнения результата — `1e-10`.

Меры входят в `accepted_scope_maintenance` узла `grouping` из `docs/node-development/registry.json`. Учёт NULL в `count` описан в `docs/node-development/nodes/grouping/README.md`. В живом пакете нужно подтвердить настройки ключа, всех пяти мер и сортировки.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
7d1690ad24fba809877733dfc336d6768174f2c9202f2283e13f010d0a69ae1d  inputs/amounts.csv
d99152b0afefdfe74899cc9f8b72fa4e2b70aefd0269fe7a7f31d81273c8993d  prompt.md
17d211ad930ebb6235c4d8f6853d159b34f019bc9e9a3a091f9e7ac1e462165b  task.json
0bb9c57d7582af1ceee0d51da1c611d438fcbe909d9104985fe6c2e145cbe1df  acceptance.json
33eb889c31ade4a80b51eb8ee422b94ad6317ba0b6d705f253ff032cf081059e  oracle.py
ea2f5be19feaf229c0fe949cd26701b6861fc7821c6c3629138bd509f9c67d04  test_oracle.py
3d739e379a5326b2a7928c32b4e764143275ba09dbf77e3eb6c421e3b351188d  oracle.csv
```
