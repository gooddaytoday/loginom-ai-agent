# Левое слияние с повторяющимися, несовпадающими и NULL-ключами

Статус — `live_reference: pending`. Поле `reference` указывает на этот SPEC для загрузки метаданных.

**Граф.** Импорт `left.csv` на вход 0 и `right.csv` на вход 1 → `transform.join_data` (`TBGJoinDataEngine`, `left`) → `TBGSortingEngine` → текстовый экспорт. Ключи `LKey` и `RKey` строковые. Регистр учитывается, правый ключ исключён из результата.

**Результат.** Поля `LeftId,LKey,LeftValue,RightId,RightValue`. Каждая левая строка порождает все пары с равным ключом и ровно одну строку с правыми NULL при отсутствии пары. NULL-ключи совпадают друг с другом. Синтетические данные различают NULL в совпавшей правой строке и все правые поля NULL у строки без пары, а также проверяют размножение строк, регистр и исключение записей только справа. Порядок числовой по `LeftId`, затем по `RightId`, оба по возрастанию.

Настройки входят в `accepted_scope_maintenance` узла `join` из `docs/node-development/registry.json`. Совпадение NULL-ключей соответствует историческому контракту в `docs/node-development/nodes/join/plan.md`. Живой прогон должен подтвердить эту семантику на текущей базе, обе входные связи и сохранённый режим `left`.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
77f127ad722ea78f160d7b27b9bb674b71f7bd4e2837b1bc7f2136df2a689004  inputs/left.csv
f3ec7e5ae4716e7eead9db35cc530d0d1bbfc0d86da707f2f2e7bbea7282637a  inputs/right.csv
98e6c60fcf11e354f6df2a3a95bf47bc50ee4faeec2170111b119e91bb6ced11  prompt.md
8d7ae7ef22ea138f7d77f259c7f91f5256fb1fc0086a5b00097c146e79c79b88  task.json
ff602c777e8c6554fb4e602f8ffda5e8f1c3e66cfb25f5046b48a1e23fcea2cd  acceptance.json
bd090029c3cdd8fdf1d60b2b3500e018785d606b4d2fa58216abb84c1f2181c1  oracle.py
1a046701aa5d442de968ffb7270a94eccd66c1e44e30e4e3e9c99a5951150315  test_oracle.py
110561050b6d48fc0d411709a1adce5771820c480cac76a39adf3d78e7ffe4c5  oracle.csv
```
