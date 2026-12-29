# Итоговые показатели качества данных

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `diagnostic.csv` → `research.quality` (`TBGQualityEngine`, режим profile со штатными настройками) → текстовый экспорт из порта 4 «Итоговая таблица».

**Результат.** Oracle описывает две строки порта 4 в порядке полей Value, Note. Колонки Col0–Col9 соответствуют N, DisplayName, DataType, DataKind, Null, Out, Extr, Avg, Moda, Median. По Value среднее и генеральная дисперсия считаются по непропущенным значениям. Выбросы находятся в интервале (3σ, 5σ] от среднего, экстремальные значения дальше 5σ. Медиана — элемент с индексом n//2 в отсортированном ряду с индексацией от нуля. Мода непрерывного поля — центр первого наиболее частого интервала из ⌈1 + log₂(n)⌉ равных интервалов. Строковая мода учитывает пустую строку. `?` обозначает NULL. Для чисел с дробной частью применяется абсолютный допуск `1e-9`. Тип Variant у Col8 требуется подтвердить в живом пакете.

Соглашения измерений и схема описаны в `docs/node-development/nodes/research-quality/acceptance/README.md` и `discovery.md` того же узла. Вход Wave 8 синтетический.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
4a6f48384f42bed5c005c044815c1b1e062cf77e2a72e9691ba04ab946b3d8d3  inputs/diagnostic.csv
422052eee059906f7266a98dab25437da679a62c6fb49aecc50db96278469e90  prompt.md
b9941c0c8fb5349c26687b38d7a05596b42d46012c27151ebdaa58e6da660ac3  task.json
f0d4118832b77d7bd3cd522c209457699beadcbd31e5f7e6213a831c75632ca9  acceptance.json
8ef3b57b814ce0b30e74a317c07b1bcb3050f478182512daa5015e335ef13510  oracle.py
155b7ffdf2eb068c57bd77d4bf629e1a2155e01971df08e2fad004a12c6986ca  test_oracle.py
b4f70ea885ccf5eb97ca79dc06ce7ef9066cc37988d22a9215d982b9ef8041f9  oracle.csv
```
