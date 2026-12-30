# Кластеризация 2D-точек методом k-means

Статус черновика — `live_reference: pending`. Поле `reference` указывает на `SPEC.md` для загрузки метаданных.

**Граф.** Импорт `points.csv` → `datamining.clustering` (`k_means`, k=2, seed=42, нормализация выключена) → соединение назначений (порт 0) и центров (порт 1) по Cluster → метка по знаку CenterX → сортировка по RowID → текстовый экспорт. В обучении участвуют только X и Y. Поле Distance приходит из порта 0.

**Результат.** По одной строке `RowID,ClusterLabel,CenterX,CenterY,Distance` на точку, в порядке возрастания RowID. Канонические метки left и right определяются положением центров относительно X=0. Oracle перебирает все семь разбиений четырёх точек на две непустые группы и сравнивает точные суммы квадратов евклидовых расстояний до средних. Уникальный минимум — 12, центры (−11, −6) и (11, 2). Абсолютный допуск центров и расстояний 1e-8.

Схемы обоих выходов описаны в `docs/node-development/nodes/datamining-clustering/discovery.md`. В живом пакете нужно подтвердить настройки обучения, обе связи через нативные порты и метки, вычисленные по координатам центров.

## Воспроизводимость

В каталоге кейса `python3 -B oracle.py | cmp - oracle.csv` сверяет CSV побайтно. Для проверки хэшей используйте `sed -n '/^[0-9a-f]\{64\}  /p' SPEC.md | sha256sum -c`.

```text
8f0aa8e1f990da543153b278ae1ddc582a7aeefb99764ad0f098f69ebefa6f5a  inputs/points.csv
f465542c8b595e8857027a0be8d235e7a762fc173e7cf77c7bd27ffee1f4e32e  prompt.md
f70759aac70d0e9624097eaf15071aa7cda44a9429d1c1e14dadf55a55c5cdf1  task.json
721b6bea8ba894b163a52bfd51a99bacc3f3739ff599d88906ec99870a9276e9  acceptance.json
48e77b3c8cd27b89cacb4db97172ee4f715096d2402e554867c99fbb3b4365f8  oracle.py
7508077fb953643aabd8c67f9285d824bd4967fb27143cd7ba72192d029e611c  test_oracle.py
c9f3112cdd83be48ad9fdb12cc27b403b0cde9b77635ea1fe6b8ba9032256ce6  oracle.csv
```
