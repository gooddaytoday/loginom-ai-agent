# Расчёт суммы в узле Python

Статус черновика `live_reference: pending`. Поле `reference` временно указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Нативный импорт `items.csv` → `programming.python` с одним табличным входом и объявленной в мастере схемой → нативный текстовый экспорт. Фрагмент `TBGPythonEngine` в `acceptance.json` предварительный. В живом прогоне нужно сверить его с `Unit.xml` и подтвердить сохранение исходного кода, объявленной схемы и исполнение узла.

**Результат.** Один выход на входную строку, в исходном порядке, со столбцами `Id`, `GrossCents` и `NetCents` целого типа. Умножение и вычитание выполняются в целых центах. Отдельные строки проверяют пропуск множителя, пропуск цены, пропуск скидки, нулевой множитель и отрицательную скидку. `python3 oracle.py` читает исходный CSV и вычисляет ожидаемый результат без API узла. При живой проверке сравнить весь `python-calc.result.csv` с oracle, выполнить сохранённый пакет в свежей сессии и подтвердить очистку.

Сценарий опирается на режим объявленной схемы из `docs/node-development/nodes/programming-python/acceptance/python-stdlib/task.md`. Входы Wave 6 синтетические.

## Воспроизводимость

Хэши SHA-256 исходных файлов и ожидаемого вывода `python3 oracle.py`.

```text
0d5cba2e1a581695f6677eabcca28e087d8df190b5921c350eea325924496406  inputs/items.csv
c25836d7ec593b956da3dd1eb1e78f1e4ae92a370144744b3ea599484ffa2b2f  prompt.md
de3c98bca4b25c20c44320c5ad92f50d2daf5af57a4919cced71dec1f21d2bd8  task.json
efe4a4aadb8db03e95bc1b73a32a53c60d7cce2f38f7c00a62fb71b3d0371c9e  acceptance.json
bfd6e8b50fa5287e6c34f40c961ec0546021a30c907fe584908f3090754da473  oracle.py
1ab95441c49517e640cb9a28a0265108ec99986cc59d9b6c44e1c2d5bbc80a19  test_oracle.py
d5df428e447e75081a72d1d2bc09423338abbd69d89de41099f283e7650ff1db  stdout oracle.py
```
