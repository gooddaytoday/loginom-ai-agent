# Детерминированное заполнение пропусков

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `measurements.csv` → `preprocessing.data_recovery` (`TBGDataRecoveryEngine`, `impute`) → текстовый экспорт из порта 0. Методы `mean` для непрерывного Amount, `zero` для целого Count и `constant` со строкой `unknown` для дискретного Label. Вход неупорядоченный, порог 100%. Семантика взята из `docs/node-development/nodes/missing-values/README.md` и `acceptance/zero/README.md` того же узла.

**Результат.** `RowID,Amount,Count,Label,Keep` в исходном порядке. Oracle считает среднее по исходным известным значениям Amount с помощью Decimal. Для синтетического входа (0 + 8.5 − 1) / 3 = 2.5. Числовой ноль, пустая строка и текст `null` участвуют как обычные значения своих полей. Маркер `?` в Keep остаётся NULL.

Для живой приёмки нужно подтвердить три настройки методов в одном узле, сохранение схемы и различимость пустой строки и NULL при импорте и экспорте.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
0f0c400ed0747bb720cc4d9ceffe492b1cc6b3b2ed3c29226ded5a185be9efc1  inputs/measurements.csv
3994b8ca7de57c5516d9f63bcd3fe4426bfe592ea7ac9f57bbfd3c1535756c5f  prompt.md
afdc4890da4c63fd0de67616a73c0edb7a1356244978681593cb80c87a21813b  task.json
9c09479388362351c7facbe770ed89363b96fc5f4f597897e95102d96999ab4a  acceptance.json
5d10233892265b040921c5c021e06ac5b6b988c8dd8d21ef4cdb2952596854c9  oracle.py
916103734ce5dde5da1ac42db8e3e8c39dbb7140e8777c0ee9bd03638c114dba  test_oracle.py
3addc133024c63809155193c30030b9affa74f0d04723c7b3600fab87f269ac2  oracle.csv
```
