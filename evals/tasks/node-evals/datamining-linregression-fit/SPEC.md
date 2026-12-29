# Оценка коэффициентов простой линейной регрессии

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `train.csv` → `datamining.lin_regression` (`TBGLinRegressionEngine`, `enter`) → текстовый экспорт из порта 1. X — единственный фактор, Y — непрерывная цель. Обучение с константой использует все строки без регуляризации, нормализации и разбиения.

**Результат.** Колонки `Name,Y_coefficients`. Строки `<Константа>` и `X` следуют в нативном порядке. Oracle считает наклон как Σ((x − x̄)(y − ȳ)) / Σ((x − x̄)²), а константу как ȳ − наклон × x̄. Вся математика МНК выполняется над точными дробями, округление до 17 значащих цифр применяется при записи CSV. Для живого выхода допуск коэффициентов `1e-8`.

Схема порта и опции обучения основаны на `docs/node-development/nodes/datamining-linregression/acceptance/README.md` и карточке `datamining.lin_regression` продукта. Синтетический вход Wave 9 содержит ненулевые остатки. В живом пакете требуется подтвердить конфигурацию обученного узла и связь экспорта с портом 1.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
1278965726954db6430d1d1043733a5c5db2f202d4d0781cdecac4adc8a541cd  inputs/train.csv
efe52f0f295e41b33c5ed460330c9f76762d8a1491e0130a6db28b48b7a5a958  prompt.md
ef85582454f34496e64293afdc9ea664dafcf8f44a8f0319844f1bcb50c0dd05  task.json
9ea7143eac839789cbfe6bd3d7195f50c5d57d07192dde91637814b717ba1b5d  acceptance.json
ad7e75f3bf0e399970eeda67044e7bf68aac6d346e8a1aaf66d531e5107e055e  oracle.py
edce128ec04b0c5144d2ca701e3b82176b4e436de114147647d117e89ba65e94  test_oracle.py
3e2b5ed40bb843f417aae1a60ccf9dda974fe339b96de75a86084f172c359bd2  oracle.csv
```
