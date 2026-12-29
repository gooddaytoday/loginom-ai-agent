# Накопительный баланс в узле JavaScript

Статус черновика `live_reference: pending`. Поле `reference` временно указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Нативный импорт `ledger.csv` → `TBGJavaScriptEngine` с одним табличным входом и объявленной в мастере схемой → нативный текстовый экспорт. В живом прогоне подтвердить, что код JavaScript сохранён и исполнен, а объявленная схема соответствует нативному выходу.

**Результат.** Два счёта чередуются, Id намеренно идут без сортировки. Пропущенная дельта выводит пропуск и сохраняет баланс счёта для следующей записи. Нулевая дельта выводит текущий баланс. Ведущие нули в `Account` сохраняются. `python3 oracle.py` независимо вычисляет одну строку результата на входную строку, со столбцами `Id` (целое), `Account` (строка) и `Balance` (целое). При живой проверке сравнить полный `javascript-calc.result.csv` с oracle, выполнить сохранённый пакет в свежей сессии и подтвердить очистку.

Нативный класс документирован в `docs/node-development/nodes/programming-javascript/discovery.md`. Используется режим объявленной схемы из `docs/node-development/nodes/programming-javascript/acceptance/task-multi-input-declared.md` с одним входом. Входы Wave 6 синтетические.

## Воспроизводимость

Хэши SHA-256 исходных файлов и ожидаемого вывода `python3 oracle.py`.

```text
452509fe877b83ace24c5d817776a420c6dd7f82b829884b722aa30c20d05691  inputs/ledger.csv
61386302a74bfaeff52e055421d816c76a3694269a72afd2a5c5eee5972623e6  prompt.md
e54d9d6c5309f6ec1c05dcfabe6d5ae23e352480dad56561abe55d61c38e6129  task.json
8e8abad3dda002a05f544f4d050a8c1d74e11877c41a8eb1f426c08ddac679fc  acceptance.json
088f15bca08267cce26fb2ce39e1c265a52ce179029d73b2c1d5a89f547c8c23  oracle.py
22f0a3266a476e8e7725e9625f6a3e0aea56995e4aa834c7c25c18540bdf48a7  test_oracle.py
cd83b982e84897a3b4bfcc22384ef1d74105f8dd883a5a777c62a3ef66112d2e  stdout oracle.py
```
