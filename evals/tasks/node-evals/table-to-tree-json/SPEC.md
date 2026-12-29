---
live_reference: pending
---

# Таблица в дерево: ручная схема и выгрузка JSON

Целевой узел `trees.from_table` в режиме `manual_structure` получает таблицу из `orders.csv`. Одна строка даёт один элемент `items`. Дерево передаётся по порту дерева 0 в `trees.to_json` (`serialize`), затем строка `JSON` поступает в текстовый экспорт. На полном чтении дерева сверяются порядок и типы узлов. Повторные `OrderID` сохраняются. У `ExternalID` есть значение выше безопасного диапазона JavaScript Number. Многострочный `Note`, пустая строка и NULL проверяются отдельно.

`oracle.py` строит JSON из типизированных колонок CSV. При живой проверке прочитать CSV как одну строку с колонкой `JSON` и сравнить декодированные JSON-значения: точные целые, логические типы, значения и порядок элементов массива. Порядок свойств проверяется по схеме дерева. Экранирование и формат записи эквивалентных чисел могут отличаться.

Источник входа — `docs/node-development/nodes/trees-datatotree/fixtures/orders.csv`. Фрагменты `DataToTree` и `TreeToJSON` в `acceptance.json` предварительные. Для запуска нужно подтвердить классы в `Unit.xml` и проверить поддержку связей через порт дерева и семантического сравнения JSON в валидаторе.

Из каталога кейса `python3 oracle.py` печатает ожидаемый результат в stdout. Проверка: `python3 -B -m unittest discover -p test_oracle.py`.

Пока `task.json` ссылается на этот черновик как на `reference` для загрузки метаданных. Для автоматической приёмки нужны регистрация кейса в runner, проверка графа и результата на живой попытке, сохранённый `reference.lgp` и cold rerun.

SHA-256 входов, расчёта и ожидаемого результата:

```text
670b94a2c72bb7b0cddb85c0d94e0d5cfa600aeb8c5ee7650b5f9d4b99f7aa89  task.json
1b5f7a4ba0339e114d7a5060a2d277f67c4ccd99200130abfa35cda9ce215596  prompt.md
b9402cf370f8595145bca4574e74b83470059133bdecbce4bd4d3f07e4895ff1  oracle.py
446e8f2bbacf675abdb1b3fea783f8b983ed125b35aa04d951270adbd37d3d8d  inputs/orders.csv
b07b77bb731454c42957ca970dfd60b59c3955c31a2fcd1d5d1dd88395d9b746  stdout (python3 oracle.py)
```
