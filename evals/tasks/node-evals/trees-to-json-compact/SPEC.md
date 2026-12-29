# Компактная сериализация дерева в JSON

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `documents.csv` → `trees.from_json` → `trees.to_json` (`serialize`, `exclude_root=true`, `pretty=false`, `keys=names`, `multi_row=false`, `datetime=iso8601`) → текстовый экспорт из табличного выхода 0. Связь между конвертерами проходит через порт дерева 0.

**Результат.** Один объект в одной ячейке `JSON`. `items` сохраняет порядок. Отсутствующий скаляр `note` материализуется в null. Oracle печатает компактную UTF-8 запись. При живой проверке нужно сравнить JSON-значения с точным Int64 и отдельно проверить отсутствие форматирующих пробелов. Эквивалентные JSON-экранирования разрешены. Порядок свойств и нативные типы дерева проверяются по схеме.

Формат основан на `docs/node-development/nodes/trees-treetojson/acceptance/README.md` и карточке `trees.to_json` продукта. Вход Wave 9 синтетический. В живом пакете нужно подтвердить классы в Unit.xml, проверить связь через порт дерева и сравнить полную JSON-строку без усечения.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
0fdbaa404e8fa0fb6cc897aed9974c37f7967be9c370c1cd829049d967b0180f  inputs/documents.csv
18d35208dc16c9b9663894bbb342233421da139a6ebebf261cffc46158ca2221  prompt.md
7e5342a823abefdcd058b63add1fb2a5e41b68f66a97aa4342343488e2aed85c  task.json
f9b7139fe7d25efe01750e4308a23430924f7199b6b4ccc37f44d45751f5f54d  acceptance.json
117b51bbdd106dcb7285dc7a9c98e3a2aee33b4d7aec464dc6be073749508047  oracle.py
57a6d25a7d8bf2ca6aa82479f2175b060f6b81a7d49ebeea8b8ca6473019d50a  test_oracle.py
a2a222c5c78461a97c680e7cfceb3b869eb4680a20025d372dd56f83cc32b7d5  oracle.csv
```
