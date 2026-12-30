# Составной фильтр диапазона и NULL

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `requests.csv` → `transform.filter_data` (`TBGFilterDataEngine`, `conditions`) → текстовый экспорт из порта 0. Внутри группы условия соединяются через И, между группами используется ИЛИ. Сравнение Region учитывает регистр. Настройки и семантика взяты из `docs/node-development/nodes/row-filter/README.md` и карточки `transform.filter_data` продукта.

**Результат.** `RequestID,Region,Amount,Note` в порядке исходных строк. У первой группы нижняя граница 10.5 включена, верхняя 20.5 исключена. У второй группы настоящий NULL в Amount обязателен. Синтетический вход различает обе границы, смешение И с ИЛИ, регистр, NULL в обоих предикатных полях и NULL в передаваемом Note. Oracle сравнивает суммы как точные десятичные числа и записывает подходящие строки без преобразования выходных значений.

Живая приёмка должна подтвердить сохранённые группы, регистр сравнения и связь порта 0 с экспортом.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
51b9bc20bfe415840c9f9c98e88bb801c60fcffc331d68be3d120131b0dcbd20  inputs/requests.csv
48ab6ed5f4f64a86beefdcf41314c531e3b2cef618d25e8528730ed76ce96298  prompt.md
38b9b19b976c3eed9f7318a1e1856ea2b63c601495758a8220d43a41e9c0ab49  task.json
211832ca6812b249bf88465fd72536857601aa9607344f2098a147c575db7e45  acceptance.json
0a86489b7f6bc1caed706c2bdbc5da02d8d35d10ad4f8aa55781da884c59e9bc  oracle.py
21de9e4a3c5f95f5678c288f13b267904b57101567b94675bb0fff5d0559085f  test_oracle.py
5500e8f1e00fcd4ef19aab7122057752f77db9ad381ce8f6c2a4e11df97cdc8f  oracle.csv
```
