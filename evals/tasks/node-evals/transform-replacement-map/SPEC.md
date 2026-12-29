# Точная замена по таблице соответствий

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

Узел `transform.replace_columns`, режим `exact`, план `accepted_scope_maintenance` в реестре `docs/node-development/registry.json`.

**Граф.** Импорт `replacement-source.csv` → `transform.replace_columns` → текстовый экспорт из порта 0. `replacement-rules.csv` задаёт пары для внутренней таблицы узла. Граф импортирует только основную таблицу. Режим точный, регистрозависимый, `output_mode=replace`, `other.mode=keep`.

**Результат.** Oracle строит словарь уникальных ключей и делает один поиск по исходному Code на строку. Вход различает полное и частичное совпадение, регистр, NULL и пустую строку. Правило с результатом, который сам является ключом, выявляет каскадные замены. Флаг `Code_Replaced` логический, в нативном экспорте используется `True` или `False`.

Режим основан на `docs/node-development/nodes/replacement/plan.md` и карточке `transform.replace_columns`. Для живой приёмки нужно подтвердить точную идентичность узла и сохранённые правила, включая NULL-ключ, сравнение с учётом регистра и политику промаха. Фрагмент `Replace` следует сверить с XML живого пакета.

## Воспроизводимость

В каталоге кейса выполните `python3 -B -m unittest discover -p test_oracle.py` и `python3 -B oracle.py | cmp - oracle.csv`.
Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
d56edbe0b61fe298bd63f1f319894dd8e3bca9f3805991b70ec51c1d1e4ed142  inputs/replacement-source.csv
72896dcc9e9cb99e208a2d66f635e0635501b3bf71ec2e18b6dda71b7d45a5ea  inputs/replacement-rules.csv
0f9b9418e63084eefd8970d1d5592ff4b0e821f61f75bf2fb3ac528ca09c920f  prompt.md
d51921e4923cf6722ab50521afdf9d440e5a53d78fc4b74e65f8ad3e732810db  task.json
a9876484f70692db48daff4f10cb8d419f4de55ac95ea0739d3fc4ccef9ff881  acceptance.json
80e7a6c57562107714329264c2ad0098f422ed8c5d11f2bfd3a0015416952a30  oracle.py
f2bee03700297a4e52e6c67960f5d88cfb3588fee53be9d3bc9312cffb8c71b2  test_oracle.py
6b49f57f54a7f006de49d9e94495c5a8c738fa4d987864988b085c0057633cf9  oracle.csv
```
