# Применение обученных конечных классов

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `train.csv` → `preprocessing.coarse_classes` (`TBGCoarseClassesEngine`) → текстовый экспорт из порта 0. После обучения тот же импорт читает `holdout.csv`, а тот же узел использует сохранённое разбиение. В `acceptance.json` указан конечный источник. При живой проверке история должна подтвердить обучение на train, смену источника и применение без повторного обучения. У целевого поля в holdout все строки пропущены.

**Результат.** Oracle вычисляет для каждой категории долю событий pe и долю прочих исходов pn относительно общих итогов обучения. WoE = ln(pn/pe), значимость класса = (pn−pe) × WoE. Номера классов назначаются от нуля по возрастанию WoE. Для каждого ряда holdout ожидаются исходные поля, номер, метка класса и сохранённая значимость этого класса с допуском `1e-12`. Порядок строк, пустая строка и `?` различаются. Oracle покрывает порт 0.

Формулы и схема основаны на `docs/node-development/nodes/preprocessing-coarseclasses/acceptance/README.md`. Оба входа Wave 8 синтетические.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
64c0d54eff5f5201625d08d754ec44db84ea5fa582054e52999e2cc75029a60c  inputs/holdout.csv
e1b2109df3c66e910538ede2112ae562e91a51b79dfc8d508bca2cc912550fbb  inputs/train.csv
74b0ded462fb3ca05d7d807e696eacbb4992d9e1dbc623f33005002f809fa88c  prompt.md
74d9a1e67159044fea804bd99cd27b74fd2f270b454cfa3eb6c581e539391d14  task.json
f00666dae7d4a21b37ebbb24a1eddc67bec9e889715121448c7b57abf3a9c56e  acceptance.json
3af34e7ab29b04f33376c43135f9a0aacef54ec45f792a8fd06520cdc6653c0b  oracle.py
0dce509beca410d6679d935810bcf2b808f09b5dc5d74f30b0a4d5d4fbbbfd85  test_oracle.py
fac6c946bde90df49d2e969835dbfaea99d60414275d5d09754ef0a850581121  oracle.csv
```
