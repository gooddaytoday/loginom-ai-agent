# Автокорреляция по доступным лагам

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `series.csv` → `research.auto_correlation` (`TBGAutoCorrelationEngine`, временная область, 8 отсчётов, X, ЧАКФ выключена) → текстовый экспорт из порта 0.

**Результат.** Шесть наблюдений дают строки для лагов 0…5. АКФ равна сумме попарных произведений центрированного ряда на доступном перекрытии, делённой на сумму квадратов всего центрированного ряда. Стандартная ошибка при k > 0 равна корню из `(1 + 2 Σ r[j]²) / n` по j = 1…k−1. На лаге 0 ошибка равна нулю. Значимость истинна при `r[k]² > error[k]²`. Вещественные поля сравниваются с абсолютным допуском `1e-8`. При живой проверке также сверить формат логических значений экспорта.

Формула, порядок и ограничение длиной ряда описаны в `docs/node-development/nodes/research-autocorrelation/acceptance/edges/README.md` и `edges-discovery.md` того же узла. Вход Wave 8 синтетический.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
4d9d0854e5239da35c5e73e4b5705b77d788157e7e9c4a7d85af36ab68ca6b31  inputs/series.csv
ea37b59fe0af0149b2f0309b4f740c91a0062425170d4de667a7a2526fafdf67  prompt.md
5d818b2ae525f1c6c9c19d1b5eb4bbb72838f7b48e3ab82058c9fde2615e0fac  task.json
eb1095cc4649a9257a11911fe83cb77072c4736de624247f67b5ea3dabe885b9  acceptance.json
f787f0103c7626839debf76e0fc7e718cf94b9b69fad9b80a11f4dc35a81febe  oracle.py
83835d0e3e35859c75bad7499dfce91182731ec8e7e206125657d1d3ccd0fba4  test_oracle.py
84938dbe538de0dbf55e58a24d4a7cd2e72b982b439f9ac1fdd4e9b463531a20  oracle.csv
```
