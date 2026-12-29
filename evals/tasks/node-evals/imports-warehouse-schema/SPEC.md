# Офлайн-контракт импорта процесса Deductor Warehouse

Статус — `live_reference: pending`. Поле `reference` указывает на этот SPEC для загрузки метаданных. `component.imports.Warehouse` обозначает целевой компонент из реестра.

Контракт `imports-warehouse` / `imports.warehouse` (`process`) проверяется на базе `packages/loginom-runtime/client/lib/imports-warehouse-parameters.mjs` и `packages/product/skills/loginom-automation/references/nodes/imports.warehouse.md`. Технический ID процесса и GUID карточки из `warehouse.json` синтетические. Офлайн-проверка использует валидатор параметров через Bun и не подключается к Firebird. В ней проверяются полный список выходов и отказ при недостающем выходе или повторяющемся техническом имени без учёта регистра.

В `warehouse-request.json` нужны `target.kind=new`, `target.type=imports.warehouse`, `mode=process`, `finish=execute`, `read.ports=[0]`, пустые `inputs` и `mappings`. Сверяйте `parameters.warehouse` с фикстурой и порядком колонок из задания. `RecordCount` — количество целых записей, `ItemSKU` — строка с исходными ведущими нулями, `VolumeSum` — десятичная сумма. Метки «Записей», «Код товара» и «Объём» проверяются в настройках, а технические заголовки и порядок колонок — побайтовой сверкой результата.

Оракул группирует строки только по `Item>SKU`, считает каждую запись и суммирует её `Volume`. Значения `Supplier>SKU` повторяются между разными товарами, одна запись повторяется целиком, один товар имеет нулевой объём. Сортировка по SKU строковая. Контрольные ошибки — неверный путь поля, потеря записи при дедупликации, пропущенная агрегация и перестановка колонок. Живая проверка связи Firebird DW с узлом и нативной схемы порта требует отдельной подготовленной фикстуры.

## Воспроизводимость

Из каталога кейса с Bun в PATH выполните `python3 -B -m unittest discover -p test_oracle.py`, затем в Bash `set -o pipefail; python3 -B oracle.py | cmp - oracle.csv`. Хэши проверяются командой `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
a35868a3c182440b1b6e5a9028da55796996af843b6793e832a2d155c19edf3e  inputs/warehouse.json
6fa3e0da48c8c8f9e8a7da12b253afc74fd859a8162a9a6612e6c87d5e36ec12  prompt.md
d48683708dbc9cd00f6ffd44ce23a035b78eac0de9945ce62d3392f0f958f52c  task.json
8a37a0e8fb5740d73a92dd4bc0d421474c76bfd69a44f03a78f58e4ddeca21cd  acceptance.json
991f8801de3696f542fc9e05a3f451bc686a5edb75f7c2e4960202dd9c4cad6a  oracle.py
9bde841bae2dd409856411d752cc2cc3d30091a03fe18ab70b36073b9a66ac36  test_oracle.py
62b5bf320bb58047ae625ca36f9a6d4912ba98563b26204065fe683d96354b8b  oracle.csv
```
