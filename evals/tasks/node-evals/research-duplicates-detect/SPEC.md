# Выявление дубликатов, уникальных строк и противоречий

Статус — `live_reference: pending`. Поле `reference` указывает на этот SPEC для загрузки метаданных.

**Граф.** Импорт `reports.csv` → `research.duplicates` (`TBGDuplicatesEngine`, `mark`, выход 0) → `TBGSortingEngine` → текстовый экспорт. Входное поле сравнения — `ItemKey`, выходное — `Status`. `RowId` и `Note` сохраняются без участия в сравнении.

**Результат.** Поля `Duplicate,DuplicateGroup,Contradiction,ContradictionGroup,RowId,ItemKey,Status,Note` по возрастанию числового `RowId`. Oracle считает частоты пар `(ItemKey, Status)` и множество статусов каждого ключа. Все экземпляры пары с частотой больше единицы помечены как дубликаты. Все строки ключа с несколькими статусами помечены как противоречия. Уникальные строки имеют два признака `False`, а у каждого выключенного признака номер группы равен NULL. В fixture по одной группе каждого вида, поэтому её номер равен 1 независимо от порядка присвоения групп.

Роли полей входят в `accepted_scope_maintenance` узла `duplicates` из `docs/node-development/registry.json`. Семантика признаков и групп описана в `packages/product/skills/loginom-automation/references/nodes/research.duplicates.md`. В живом пакете нужно подтвердить роли полей и нативные метки.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
6f29913276316e963137a57e719911fedd023434e96737cd3a35f36d6c0c003c  inputs/reports.csv
67174d533e11088c1fc4384d6fc378a87175229ed2632e77e64d792032292489  prompt.md
f16a347044ecdb162663bdacb90c10dbfbeda37184169731f7480161808e1610  task.json
1aac89cdc9cb00a6ce02bf8167bc56b12108480e5ac79b9d39d0b28be2d87143  acceptance.json
41e5fd96f7a6eac8c23746fef85c1b527d192a3bfe048c6d6ab986858d1a456e  oracle.py
64abe004fcc5a07c5a4faddee162629b96f3ddc70c90bd31cd60751f3cf28330  test_oracle.py
97cd5262cd29edef5a218d9f3f474b1e61b743fe7f116ee4e29eca5fb562df9b  oracle.csv
```
