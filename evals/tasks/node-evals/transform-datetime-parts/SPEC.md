# Части даты и разность календарных дней

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `intervals.csv` → `transform.date_time` (`calendar`) → `transform.calculator` (выражение для `DayDelta`) → текстовый экспорт. Узел «Дата и время» вычисляет `date` для StartAt и EndAt, а также `year`, `month`, `day_of_month`, `hour` для StartAt. Режим взят из `docs/node-development/nodes/date-time/README.md` и карточки `transform.date_time`. Вычитание дат в Калькуляторе даёт разность в днях. [Справка Loginom](https://help.loginom.ru/userguide/processors/transformation/calc/expression.html)

**Результат.** `EventID,StartDay,EndDay,Year,Month,Day,Hour,DayDelta` в порядке исходных строк. Oracle берёт календарные части локальных дат, сбрасывает время у StartDay и EndDay до полуночи и считает `(end.date() - start.date()).days`. Синтетический вход различает календарную разность и усечение часов, показывает високосный февраль, переход года, отрицательный и нулевой результаты. NULL распространяется только на признаки соответствующего поля и на разность.

Для живой приёмки нужно подтвердить XML-фрагмент `DateTimeReform`, сохранённые преобразования, типы дат и связь Калькулятора с результатом целевого узла.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
cd09a32d6e764e973b7082b285692cfed9e6ba46c3592956b5c1f3655f543a5c  inputs/intervals.csv
e96721e36d108dd7fc29e67871c40f31c7b8d1060a67fffc7a6c306f1760980b  prompt.md
18df84324d4ac707afbc19d0b521dc320df7118e74be90390f9fc9f0fb75faea  task.json
4ff2a1915360679495d049927d227fd415b20119d45eb1a5dea72f0ea2dd237b  acceptance.json
65f5a2a44254743d6c0d3117816027ef5f44705f5bf53941977c4182944355d3  oracle.py
a5f2b0aa0e86028d7d22543114b24c5137d6a13f2836900479497ddfee19c828  test_oracle.py
0a4c6790e314f39eb30226bafdd067155f54ac580c8b20a0c5611f103351bc80  oracle.csv
```
