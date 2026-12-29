# Двухточечное скользящее среднее

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `windows.csv` → `preprocessing.smoothing` (`wavelet`, Добеши 1, глубина 1, симметричное продолжение) → текстовый экспорт из порта 0. Сериализация использует общий `TBGCustomModelComponentEngine`. При живой проверке идентифицировать компонент по `VendorGuid` `73aad18e-9b22-4667-9feb-94ee1cae948e` и настройку X по `TBGSmoothingDefExtension`.

**Результат.** Окно шага 1 подготовлено во входе как пара соседних строк. Вторая строка окна и первая строка следующего окна представляют одно исходное наблюдение. Проекция Хаара глубины 1 даёт среднее каждой пары на обеих позициях. Oracle вычисляет среднее напрямую в Decimal. Проверяются все 10 строк, исходные значения и порядок, четыре поля, абсолютный допуск `1e-8` для X_S.

Основание режима и схемы — `docs/node-development/nodes/preprocessing-smoothing/acceptance/modes/README.md` и `discovery.md` того же узла. Вход Wave 8 синтетический.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
826fc1b2dd7b51439711d4626e030b9b9a5bcccd07f4d277a2c657cc55a7b9a4  inputs/windows.csv
74350f6b1a547d02f7b6ca07bcd1fae9f525674958ca6e32ab267f46e62e012a  prompt.md
130afcb7abddde57c37bbcf014eff45b096c38afbf9baade2d3eff5352f8d3c9  task.json
333044d40a6618d19b2701bc663274509c98c07c3349f00e263f4ce2455792db  acceptance.json
d6ec865d2379e58fdaf7d49f6aaba4b73c829385dc9b101c4060711d55552151  oracle.py
eb1d7488acc8da6d33f7b313a3296e4f0f96ef42809efda3d14a18720aa5dd82  test_oracle.py
7d78634fd919a57fff7ba666f0f0a06f2e980c2a64fd7dd6fb05368298a1ac2a  oracle.csv
```
