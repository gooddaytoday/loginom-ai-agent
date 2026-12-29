# CSV-импорт с кавычками, строковыми кодами и NULL

Статус — `live_reference: pending`. Поле `reference` указывает на этот SPEC для загрузки метаданных.

Синтетический `receipts.csv` проверяет контракт `text-import` / `imports.text` (`delimited`) из `docs/node-development/registry.json` и `packages/product/skills/loginom-automation/references/nodes/imports.text.md`. Граф состоит из нативного импорта `TBGImportTextFile`, напрямую связанного с `TBGExportTextFile`. Порядок полей и строк совпадает с файлом.

Для приёмки нужны сохранённые настройки разделителя, кавычек, десятичного знака и маркера NULL, полная схема порта импорта и результат свежего запуска. В выходной схеме `Code` и `Description` имеют тип string, `Units` — integer, `Price` — real. Коды `0007` и `07` остаются разными строками. `003` в Units становится целым 3. NULL в тексте и числовых полях отличается от нуля и обычного текста. Кавычки и запятые внутри Description должны пережить импорт и выгрузку.

`oracle.py` разбирает CSV независимо от Loginom и нормализует числа. CSV-компаратор базы считает `0007` и `7` численно равными. Для результата нужна побайтовая сверка с `oracle.csv` и отдельная проверка нативной схемы. Контрольные ошибки — потеря ведущих нулей, подстановка нуля вместо NULL и разбиение Description по внутренней запятой.

## Воспроизводимость

Из каталога кейса в Bash выполните `python3 -B -m unittest discover -p test_oracle.py`, затем `set -o pipefail; python3 -B oracle.py | cmp - oracle.csv`. Хэши проверяются командой `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
4b7fa94b4b4242105526508c519bda367b35e0305189c9d9bbf0d92a068162d7  inputs/receipts.csv
2c2a2120781e98a3a3a30872ab9746522f6181db1266653abd0c2d957314d272  prompt.md
0f4bebc21b10088659fc932250ebded16f620c5913a3c89c4c29f1a1d8f57970  task.json
f61b46b39a4481da313ae8a4f7058f82f0546735a006cf0292bcf2cd79481e83  acceptance.json
2d78f27d5ebe27fdc46f6d2cdc972dc64b74ec679294e46c10770ebd8e3ae829  oracle.py
a6790684a9328ca494aa16de764a9a60db278ec3ce311efd34f8ed385634e68d  test_oracle.py
11bba3b04749025a83cc8419da81cbc0987321701aaca5abee212613e5281501  oracle.csv
```
