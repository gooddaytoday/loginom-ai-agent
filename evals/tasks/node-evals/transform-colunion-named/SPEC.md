---
live_reference: pending
---

# Соединение: позиционные строки и именованные выходные поля

Целевой узел `transform.col_union_data` использует режим `positional`, входы 0 и 1, `row_count=maximum`, `padding=null`. В этом кейсе `named` означает явное отображение двух одноимённых полей `Code` в `MainCode` и `AttachedCode` и заданный порядок выходных полей. Значения `Code` в двух входах намеренно идут в разном порядке, а длины входов различаются.

`oracle.py` попарно читает строки до конца более длинного входа и записывает поля из заданных источников. При живой проверке сверить полный CSV (заголовок и порядок строк), а также выходной mapping, правило длины и дополнение в readback.

Синтетические входы следуют критериям `docs/node-development/nodes/transform-coluniondata/acceptance/README.md`. Фрагмент `TBGColUnionData` взят из первой волны. Его нужно подтвердить на живом пакете.

Из каталога кейса `python3 oracle.py` печатает ожидаемый результат в stdout. Проверка: `python3 -B -m unittest discover -p test_oracle.py`.

Пока `task.json` ссылается на этот черновик как на `reference` для загрузки метаданных. Для автоматической приёмки нужны регистрация кейса в runner, проверка графа и результата на живой попытке, сохранённый `reference.lgp` и cold rerun.

SHA-256 входов, расчёта и ожидаемого результата:

```text
3cdc3727f011c7e52662629bbd03a6c5b2f815a0b3c70474226a4f1be1ed50df  task.json
bc0a2d4ea87e4b7a4aa32087e3b128e0576536db96284692007bfe043b0563ad  prompt.md
b344977b29c8a485ea38f9476b4784b8d705e0953725c9dec3ae188a028f7d9b  oracle.py
a6f1a33322743d9238ef42b7d8fedf124c9dd2f0aec09a1a13065b624d56c36b  inputs/named-attached.csv
c85a03b6d9364aa66f261485463768b2d7e2c0975c6af7fc7303ba213a7c2502  inputs/named-main.csv
5e50c8015878b374c8ddbdbfcc05db8fdc8dfa5b75745aaf4a262fb6b6ecedaf  stdout (python3 oracle.py)
```
