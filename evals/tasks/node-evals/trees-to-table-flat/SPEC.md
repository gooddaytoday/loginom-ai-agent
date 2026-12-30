# Дерево в таблицу без повтора родительских полей

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `documents.csv` → `trees.from_json` → `trees.to_table` (`selected_nodes`, без составных имён, повторов родителей и индекса) → текстовый экспорт из табличного выхода 0. Соединение двух узлов дерева проходит через порт дерева 0.

**Результат.** Одна строка на элемент массива `items` в исходном порядке. Колонки `id,active,sku,qty,price,note`: Int64, Boolean, String, Int64, Real, String. `id` и `active` присутствуют только для первой позиции, далее имеют маркер NULL `?`. Отсутствующий и явный null в `note` дают `?`, пустая строка сохраняется. Экспорт должен сохранять точный Int64, значения, порядок строк и столбцов, включая дубликаты SKU.

Поведение режима описано в `docs/node-development/nodes/trees-treetodata/acceptance/task.md` и в карточке `trees.to_table` продукта. Вход Wave 9 синтетический. В живом пакете нужно подтвердить классы в Unit.xml и связь через порт дерева. Для автоматической приёмки нужны проверка точного Int64 и строгого порядка колонок.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
6c9e25c5b082b04c25257cce5d1897af7942784f0f3330228f660c16397697f7  inputs/documents.csv
b8aff5b8526bcd80df4fb7273db2119e75499b59d98fa6e16c0332842eac6820  prompt.md
7a6eb83a1b124461b84306dc38a3ccf89ecab81db9b89120b79f4dfa1541a78b  task.json
24d14ca6b1f69f74d6051a1848d541b8eeca2370717ee49f8de3663d020e53e4  acceptance.json
3a9e6dd1b6fe34e82dd137c28e605ec82b42190503449add20de31e44018b2e9  oracle.py
13fc3a083fed2a33e70c9c77bd008d54fdf9e9c3b4409963f9e9704765b96277  test_oracle.py
bb531ebbf47de3b4face134d506778df40623b4552e2c06305e1b64ef2b4b708  oracle.csv
```
