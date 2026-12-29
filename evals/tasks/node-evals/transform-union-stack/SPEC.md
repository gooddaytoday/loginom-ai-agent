# Объединение двух таблиц с сохранением типов

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Два текстовых импорта → `transform.union_data` (`TBGUnionDataEngine`, `append_all`, сопоставление по техническим именам и типам, префиксы выключены) → текстовый экспорт из порта 0. Главный вход 0 получает `main.csv`, вход 1 — `append.csv`. Контракт взят из `docs/node-development/nodes/union/README.md` и карточки `transform.union_data` продукта.

**Результат.** Схема `BatchID: integer, Code: string, Value: real` в порядке главной таблицы. Синтетические таблицы различают позиционное и именное сопоставление. Строки идут блоками в порядке подключений без сортировки или дедупликации. Oracle читает оба источника по именам и сохраняет лексические значения, в том числе ведущие нули текста и маркер NULL.

Для живой приёмки нужны доказательства связи обоих файлов со своими портами и фактической схемы порта 0. CSV сам по себе не подтверждает типы. Сравнение CSV через общий comparator допускает числовую эквивалентность, поэтому точный текст Code с ведущими нулями нужно подтвердить по типизированному выходу или посимвольной сверкой выгрузки.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
86646b510d9ad16a29efdc831cd13835726fe69ee4abe0e76c1d3a37488d8da0  inputs/main.csv
4c6ec7781b2525e7385f8b8f51a6b8d14de5e3645443be1df911e49e0fdb11b6  inputs/append.csv
ed57f91202f429f996c13731d0ffa2711067e71e5a3a3a91098ffb195f1110d2  prompt.md
ab732b7bd7967aebb9f8cebfdfb3a818bf3a08a73e8323d80e72650b81a78f18  task.json
6eb2c2769d51f2eca959fbc63bea6d5cf4c7ee2de2e33f973b0d34eb5c7033d1  acceptance.json
9ddf78cb98afb27ca348dd45c0113bb96f7c7dad193f9088f2d09c70014d1d35  oracle.py
7a9db45010467f6f195de652aea80605325358335f3a41eef34a8f7ea83fcf0e  test_oracle.py
155ab79dfb5511d63099bc832afaa401d636b25c2583db033cc13a323cc2481c  oracle.csv
```
