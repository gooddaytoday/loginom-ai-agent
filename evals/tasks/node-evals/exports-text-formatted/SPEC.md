# Текстовый экспорт с точным форматом CSV

Статус — `live_reference: pending`. Поле `reference` указывает на этот SPEC для загрузки метаданных.

Граф состоит из импорта `dispatch.csv` (`TBGImportTextFile`) и напрямую подключённого нативного экспорта `TBGExportTextFile`. Контракт взят из `text-export` / `exports.text` (`delimited`) в реестре `docs/node-development/registry.json` и `packages/product/skills/loginom-automation/references/nodes/exports.text.md`.

Оракул переводит исходный CSV с запятой и маркером NULL в CSV с точкой с запятой и маркером `?`. Он сохраняет порядок строк и технические имена столбцов, заключает в кавычки поля с точкой с запятой либо кавычками, удваивает кавычки внутри поля и оставляет обычную запятую в тексте. Кириллица записана в UTF-8 без BOM. Каждая строка, включая последнюю, заканчивается LF.

Проверяйте настройки и артефакт одного свежего выполнения экспорта, затем сравнивайте байты файла с `oracle.csv`. Штатное табличное сравнение допускает иной разделитель, окончания строк, BOM и перестановку заголовков. Контрольные ошибки для побайтовой проверки — запятая вместо точки с запятой, недвоенная внутренняя кавычка, CRLF и замена `?` на пустое поле.

## Воспроизводимость

Из каталога кейса в Bash выполните `python3 -B -m unittest discover -p test_oracle.py`, затем `set -o pipefail; python3 -B oracle.py | cmp - oracle.csv`. Хэши проверяются командой `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
eb74b2e93beb63d63d0e3b1d79b7b64b10de8ca66a43dcb65f1e1fac91f2e75a  inputs/dispatch.csv
43179c7e083fc7b7e5f3df27417a24ba22396a0e6736e0cb3e7035ab40ff9079  prompt.md
2de15a613a3c36183f89e3f83545c80aaf0c6434baffa87b68f6f2805c4c0d96  task.json
7d6ec25210d2d9b720ef05dd35f0095106eb3058f762d4066398a208ef3112e1  acceptance.json
fdc121fa6cc7dfa9f61968d9e04b6f65938da9dfceeb3cae745c316eee2da42d  oracle.py
fb70c61041e661a1e6a38f4eec1b64115618dc18cc6e281385ef17b74446ee8a  test_oracle.py
77f12650feabb66d9707ae0c0f50618e7aacef7bbcd2387bc4555f14f8f3103d  oracle.csv
```
