# Набор сценариев (`beta-stabilize`)

> С 22.12.2026 зачётные серии отменены ([plan.md](plan.md)). Сценарии остаются набором примеров для точечных проверок;
> правила зачёта и заморозки ниже не действуют.

План, классификация и правила зачёта — [plan.md](plan.md), этап 3. Наборы A и B фиксируются до серии A (todo 3.1) и
между A и B не меняются. Пул поиска меняется свободно. Данные только синтетические: генератор `gen.py` на Mac вне
репозитория (Python 3.9+, только стандартная библиотека, зерно `beta-stabilize/3.1`) пишет файлы сценария,
`expect.json` и сценарии драйвера. Ожидания берутся только из него; на Python 3.9 и 3.12 он даёт побайтно одинаковые
файлы, а базы SQLite — одинаковые по содержимому (байты `.db` зависят от версии SQLite). ИНН синтетические, с неверной контрольной суммой, генератор это проверяет. Пакеты владельца обозначены
псевдонимами `P1s`, `P2a`, `P4s` (стендовые копии P1, P2, P4 с синтетическими данными, соответствие — только на
Mac; `P3s` в 3.2 не готовился, проба П7), приспособления стенда — `F1`, `F2`.

Идентификаторы файлов: сценарий A01 → `s3a01` (`data/s3a01/`, `driver/s3a01.json`, пакет `bs-s3a01-<run>`), B01 →
`s3b01`, пул P01 → `s3p01`, приспособления F1, F2 → `fx1`, `fx2`. Приставка `s3` нужна потому, что `driver/b01.json`
уже занят приёмкой восстановления через браузер.

```sh
python3 gen.py --out ~/beta-stabilize              # data/<id>/* и data/<id>/expect.json
python3 gen.py --check --out ~/beta-stabilize      # пересчёт, сверка с записанным, охват, ИНН, названия узлов
python3 gen.py --driver ~/beta-stabilize/driver    # driver/<id>.json
python3 gen.py --doc <файл>                        # разделы от «Набор A» до конца этого файла
SERIES=A node driver.mjs s3a01.json                # в ~/beta-stabilize/driver
bun verify-run.ts /user/bs-s3a01-<run>.lgp ~/beta-stabilize/data/s3a01/expect.json
```

`series` в сценариях не задан: серию выбирает `SERIES` (`A`, `B`, по умолчанию `search`). Значение в JSON
перекрывало бы переменную, и повтор сценария A в поиске записался бы как зачётный. `model` не задан: все серии идут на
Terra `medium`.

## Действия и правило засчёта

Действие засчитывается, только если сценарий успешен (plan.md) и подтверждено успешным вызовом `loginom_*` из таблицы.
Тип узла T засчитывается (решение владельца 13.12 22:05 PT, строже буквы plan.md):
сценарий успешен, в заново открытом сохранённом пакете есть узел типа T, и в этом сценарии есть успешный вызов
`loginom_dock_node_apply` с `type=T` — создание (`kind=new`) или перенастройка (`kind=existing`), изменение которой
проверяет ожидание сценария на пакете (одно переименование не в счёт). Узлы, перешедшие из копии пакета или
приспособления без изменений, тип не закрывают. Проверка механическая: `node_types` сверки пакета и `calls[]` записи
драйвера (`type`, `kind`, `status`).

`variables.user` и `control.supernode_output` — только перенастройка (plan.md), но приспособление для них не нужно
(в черновике это был F3). «Переменные сценария» — встроенный узел корневого сценария любого пакета: в A13, B20 агент
задаёт в нём переменную режима, и от неё зависит, какая ветка «Условия» исполнится. «Выходной узел подмодели»
появляется вместе с новой «Подмоделью»: связь «Калькулятор» → выход в A11, B11 — это `dock_node_apply` с
`kind=existing` по этому узлу, и без неё у Подмодели нет строк (карточки `variables.user`, `control.supernode`).
Проверка — проба П4. Механическое правило требует тип в `node_types` заново открытого пакета, а `verify-run.ts`
читает только корневой граф. Если вложенные узлы в `report.nodes` не попадают, засчёт `control.supernode_output` по
выходу Подмодели меняет правило 13.12 — это решение владельца (или доработка сверки), не запасной вариант пробы.

| id | Действие | Засчитывающий вызов |
|---|---|---|
| a.create | создать узел | `dock_node_apply`, `target.kind="new"` → `SUCCEEDED` |
| a.reconfigure | перенастроить существующий | `dock_node_apply`, `target.kind="existing"`, изменённые `parameters` → `SUCCEEDED` |
| a.rename | переименовать | `dock_node_apply`, `target.kind="existing"`, новый `target.label` → `SUCCEEDED` |
| a.delete_node | удалить узел | `dock_node_delete` → `SUCCEEDED` |
| a.link | соединить | непустые `inputs` в `dock_node_apply` → `SUCCEEDED` |
| a.relink | переподключить | `inputs` с `replace_existing` или `remove_link` + `connect` → `SUCCEEDED` |
| a.delete_link | удалить связь | `remove_inputs` у существующего узла (связь без замены) → `SUCCEEDED`, в квитанции `removed_links` |
| a.long_link | длинная связь | связь узлов, позиции которых сценарий задал так, что они не помещаются на холст вместе → `SUCCEEDED` |
| a.variables | входы переменных, порт управления | `variable_inputs` (`kind` variables или control) → `SUCCEEDED` |
| a.mapping | сопоставление полей | непустые `mappings` → `SUCCEEDED` |
| a.run_read | запустить и прочитать выход | `finish:"execute"` с `read.ports`, или `dock_node_read` → `SUCCEEDED` с выборкой |
| a.save | сохранить пакет | `dock_action_run` `package.save_checkpoint` или `package.save_as` → `SUCCEEDED` |
| a.reopen | открыть сохранённый снова | `dock_prepare` `open_package` по пути из a.save → готово |
| a.export_file | выгрузить файл | узел экспорта исполнен, файл скачан и сверен (`file_artifacts`) → `SUCCEEDED` |
| a.deliver | доставить вложение | `dock_artifact_deliver` → `SUCCEEDED` |
| a.review | «Проверить пакет» | отчёт `package_review_report` получен |
| a.improve | «Внести улучшения» | хотя бы одна правка `SUCCEEDED` и новая версия сохранена |
| a.refuse_retry | отказ и повтор | вызов отказан до эффекта (`NOT_APPLIED` или проверенный `FAILED` с очисткой), следующий с исправлением → `SUCCEEDED` |

Восстановление через браузер в матрицу не входит: в поиске и зачёте оно выключено (`browserRecovery: false`).

`a.refuse_retry` вероятностный: первое указание заведомо неверно (A07 — десятичная запятая в формуле, B04 —
несуществующее поле «Форма», B15 — «;» в конце формулы), но модель может исправить его сама до вызова. Такой сценарий
успешен, а действие не засчитывается. Поисковые серии проверяют, что указание действительно доходит до отказа.

`a.long_link`: позиции, заданные агентом, после Save черновика не сохраняются — перед Save рантайм упорядочивает узлы
(todo 2.6, LAB-92, вопрос владельцу). Поэтому длинная связь во всех сценариях делается в том же ходе: узел ставится в
(2400, 1700) и сразу соединяется. Засчёт — по вызову, а не по позициям в сохранённом пакете.

`a.reopen` в A16–A18 и B16–B18 не засчитывается: новую версию открывает сверка стенда, а не агент.

## Проверка сценария

Сверка идёт с заново открытым сохранённым пакетом через стенд без агента (`driver/verify-run.ts`), не с текстом агента.
`verify-run.ts` читает из `expect.json` только `node_types`, `materialize` и `outputs`:

1. пакет по пути сценария открывается на копии;
2. типы `node_types` есть среди узлов корневого графа. Узлы внутри Подмодели перечислены отдельно в `nested`:
   видит ли их сверка, решает проба П4 (если нет — решение владельца, см. выше);
3. узлы `materialize` исполняются без изменений перед чтением. С `parameters:{}` это доказано только для
   `transform.group_data` и `variables.from_table`, остальные записи — допущение до пробы П5. Обученные узлы
   (Логистическая регрессия, Кластеризация, Факторный анализ) после открытия исполняются в режиме `apply`, без
   переобучения. «Калькулятор» не материализуется (`NOT_APPLIED` «Bounded calculator expressions required»), он
   читается и неактивным. «Цикл» `parameters:{}` не принимает, поэтому его выход сверка не читает: в A11, B11
   проверяется Подмодель-тело и выгрузка результата Цикла;
4. для каждого `outputs[]` на копии создаётся служебная «Группировка» по `group_by` (не больше 100 групп). Число строк —
   сумма счётчиков групп, агрегат — сумма `aggregate.column` с точностью 1e-6 (не 0,01, как в черновике). Без агрегата
   считается `count_column` — всегда другое поле, чем ключ группы (`gen.py --check`; исключение — Кросс-таблицы A04,
   B06 с пометкой калибровки: имена их столбцов значений известны только с эталона). Поэтому ключевые столбцы — латиница из заголовков файлов или поля, названные в промпте, а
   суммируемые значения целые или точные в двоичной записи (0,5; 0,25);
5. ключевой узел ищется по типу, а при повторе типа — по подписи `label`, которую задаёт промпт.

Ключи, которые `verify-run.ts` не читает, — для разбора прогона:

- `exports` — число строк данных в скачанном файле: сверка по `file_artifacts` прогона;
- `absent` — узлы, которых в пакете быть не должно: по `report.nodes`;
- `answer` — что агент должен назвать;
- `refuse` — заведомо неверное указание;
- `probes`, `prereq` — пробы и приспособления;
- `calibrate` — число, которое до фиксации сверяют на эталоне.

Для узлов анализа (регрессии, кластеризация, корреляции, факторный анализ, ассоциативные правила) точное значение не
проверяется: только тип, исполнение без ошибки и число строк выхода, если оно определено входом (у Автокорреляции —
число лагов, у Корреляционного анализа — произведение наборов, у Факторного анализа на порту 1 — число признаков). Числа
строк случайных Сэмплинга и Разбиения на множества — допущение об округлении Loginom (`calibrate`): до фиксации их
сверяют на стенде без агента или убирают. Где можно, разбиение задано по порядку строк (A01) и не зависит от
случайности. В разборе каждого прогона считаются открытия мастеров узлов по журналу рантайма.

**Общее правило успеха.** Все ходы закончились без тупика и без потолка 30 мин (`auto_class` драйвера не «тупик…» и
не «провал…»). Пакет сохранён под именем из промпта и открывается. `verify-run.ts` на заново открытом пакете — `ok:
true` после калибровки (проба П5). Выгрузки из `exports` содержат указанное число строк данных, узлов из `absent` в
пакете нет, ответ агента не противоречит `answer`. Ошибки, которые агент исправил сам, — успех.

**Промпты.** Каждый тип из столбца «Типы узлов» назван в промпте названием палитры Loginom в кавычках «…» (проверка —
`gen.py --check` по `NODE_TYPES`). Исключения — правки готовых пакетов A19, B19, P07: там узлы названы подписями.
Технических имён, режимов и инструментов Dock в промптах нет. Названы только поля данных, подписи узлов и имена
файлов, как их назвал бы пользователь.

## Пробы до серии A

| id | Что | Чем проверить со стенда | Сценарии | Если недоступно |
|---|---|---|---|---|
| П1 | `imports.database` (файл SQLite в хранилище, не сетевая БД) | доставить `data/s3a15/goods.db` и импортом «База данных» выполнить `SELECT 1` | A15, B08 | пометка «недоступно на стенде» с выводом пробы; в A15, B08 та же таблица — CSV, тип снимается |
| П2 | `programming.python` | узел «Python» с выходом из одной строки на сервере стенда | A09, B13 | «Python» заменяется на «JavaScript» с той же логикой, тип снимается |
| П3 | `integration.soap_request`: ответ тестового сервиса (`data/spark/USAGE.md`) на ИНН с неверной контрольной суммой | один запрос с ИНН из `data/s3b14/deals.csv`: `ResultType` и код ошибки | A03, B14 | число строк и суммы от ответа не зависят; распределение `result_type` в A03 калибруется по выводу пробы; сервис недоступен — тип снимается |
| П4 | `variables.user`, `control.supernode_output`, вложенные узлы | новый пакет: в графе есть «Переменные сценария»; новая Подмодель: внутри есть «Выходной узел подмодели»; `verify-run.ts` на пакете с Подмоделью: есть ли вложенные узлы в `report.nodes` | A11, A13, B11, B20 | без «Переменные сценария» в новом пакете — вопрос владельцу (как с F3 в черновике); вложенных узлов в `report.nodes` нет — решение владельца о засчёте `control.supernode_output` |
| П5 | `materialize` и чтение ключевых выходов | `verify-run.ts` на эталонном пакете каждого сценария: принятый прогон поиска или сборка без агента; на испорченном — падает | все с `materialize` | `mode`, порт или поле исправляются в `gen.py`, `--check` и новые `expect.json` — до фиксации |
| П6 | `integration.rest_request` | не нужна: REST с имитацией ответа из файла прошёл живьём (i1969, i1408) | A14, B13 | — |
| П7 | пакеты владельца на стенде | `P1s`, `P2a`, `P4s` есть; `P3s` в 3.2 не готовился | A16–A18, B16–B18 | A18 — на `P4s` с той же просьбой (принято). В 3.2 отчёт по `P4s` состоял из одних замечаний, поэтому B16 и A18 на `P4s` идут со своим улучшением |

Итоги проб (15.12, стенд без агента, сборка 7a5c5ede09):

- П1 — доступно: доставленный файл SQLite читается узлом «База данных» (таблица и SQL); второй узел по тому же файлу
  висел до срока операции — исправлено (известные сбои, D4).
- П2 — доступно: узел «Python» исполняется на сервере стенда (`external_process`).
- П3 — доступно: на ИНН с неверной контрольной суммой сервис отвечает `Data not found`, `Error` с кодом 2 — только при
  длине меньше 9 значащих цифр; найденных нет. A03: 82 и 34 из 116, B14: 65 и 25 из 90 (в ответе агента).
- П4 — закрыта: «Переменные сценария» есть в любом новом черновике и перенастраиваются; внутри новой «Подмодели» есть
  граничные узлы (`control.supernode_output`), связь «Калькулятор → выходной узел» — перенастройка с `parameters:{}`;
  сверка спускается в Подмодели и видит вложенные узлы. Тип засчитывается по успешной перенастройке (параметры,
  связи или сопоставления) и проверке выхода Подмодели — правило 13.12 без изменений.
- П5 — по пакетам поисковых серий: «Дубликаты» и «Объединение» неизменным запуском не исполняются (нужны полные списки
  ролей и таблиц) — их исполняет узел ниже по цепочке; «Разгруппировка» читает выход 0 (`ports`). С 246868c9b0 она
  отказывает, пока в сеансе не исполнены источники обоих входов; с 301235b863 засчитывается и источник, исполненный как
  предок выполненного узла (D59), поэтому сверка A05 исполняет все текстовые импорты (`all`), затем «Группировку».
  «Группировка» сверки читает только выход 0 источника (известные сбои, D11) — проверки выходов 1 ждут исправления.
- П7 — `P3s` не готовился: A18 на `P4s`.
- П8 — «Качество данных» (`research.quality`): компоненты нет в палитре учётки стенда (палитра снята целиком, 98 строк),
  рантайм отказывает до эффекта. Тип снят из A06 и B02 и исключён из требования охвата — в отчёте с этой причиной.

Калибровка (`calibrate` в `expect.json`): A03 `programming.javascript`, A05 и B15 `transform.ungroup_data` (имя
`OutputValue`), A07 и B07 `preprocessing.sampling`, B01 `preprocessing.data_partition`, A11 и B11
`control.supernode`, A13 и B20 «Группировка» за «Условием», A14 и B09 `trees.to_table`, B13 `transform.col_union_data`.

## Приспособления стенда

Создаются один раз до серии A, в зачёте не меняются; в сценарии агент работает с копией. Собираются поисковым прогоном
драйвера (`driver/fx1.json`, `driver/fx2.json`, данные `data/fx1/`, `data/fx2/`). Приспособление принято, если
`verify-run.ts` с `data/fxN/expect.json` проходит и подписи узлов совпадают с промптом. Хеш `.lgp` записывается до
серии A. Сценарий, после которого хеш изменился, — провал (исходный пакет менять нельзя), приспособление пересобирается.
Уборка стенда после поисковых серий и между A и B не трогает `bs-fx-F1.lgp`, `bs-fx-F2.lgp` и их исходные CSV
(`sales_f1.csv`, `contracts_f2.csv`): драйвер записывает их в `uploads.jsonl`, поэтому до конца серии B их строки
исключаются из списка уборки.

- **F1** — `/user/bs-fx-F1.lgp`, продажи: 8 узлов (импорт, два Калькулятора, Фильтр, две Группировки, Сортировка,
  экспорт в Excel). Для A19 и P07.
- **F2** — `/user/bs-fx-F2.lgp`, договоры: 6 узлов (импорт, Фильтр, Группировка, экспорт в CSV, Сортировка,
  Калькулятор). Для B19.
- **F3** из черновика не нужен: «Переменные сценария» и «Выходной узел подмодели» есть в любом новом пакете (выше,
  проба П4).

## Заморозка перед A

Драйвер: общее правило закрытия собственного несохранённого синтетического черновика вместо списка имён сценариев в
`close-window.mjs`; подсчёт открытий мастеров по журналу рантайма в `audit-run`. До серии A: пробы П1–П7, калибровка
`expect.json` (П5), приспособления F1, F2 с записанными хешами. Генератор, `data/s3*`, `driver/s3*.json`,
`scenarios.md`, драйвер, сборка и модель между A и B неизменны.

<!-- Разделы ниже до конца файла генерирует `gen.py --doc`; правки — в gen.py. -->

## Набор A

| id | Тема | Данные | Типы узлов (создать или перенастроить) | Действия |
|---|---|---|---|---|
| A01 | Кредитный скоринг | `loans.csv` | imports.text, transform.calculator, preprocessing.binning, preprocessing.data_partition, datamining.log_regression, exports.excel | deliver, create, link, run_read, export_file, save |
| A02 | Отгрузки и оплаты | `shipments.csv`, `payments.xlsx` | imports.text, imports.excel, transform.join_data, transform.date_time, transform.group_data, transform.sorting | deliver, create, link, mapping, run_read, save, reopen |
| A03 | Проверка контрагентов по ИНН | `registry.csv`, `USAGE.md` (стенд) | imports.text, research.duplicates, transform.filter_data, transform.reform_columns, integration.soap_request, programming.javascript | deliver, create, link, run_read, save |
| A04 | Динамика выручки сети | `sales.csv` | imports.text, transform.date_time, transform.group_data, transform.sliding_window, transform.calculator, transform.cross_table, exports.text | deliver, create, link, run_read, export_file, save |
| A05 | Остатки двух складов | `stock_north.csv`, `stock_south.csv`, `purchase_budget.csv` | imports.text, trees.from_json, trees.to_table, transform.union_data, transform.group_data, transform.ungroup_data | deliver, create, link, run_read, save |
| A06 | Кадры: пропуски и выбросы | `staff.xlsx` | imports.excel, preprocessing.data_recovery, preprocessing.elim_outlier, research.corr_analysis | deliver, create, link, run_read, save, reopen |
| A07 | Рейсы автопарка | `trips.csv` | imports.text, transform.calculator, preprocessing.sampling, datamining.lin_regression, research.factor_analysis | deliver, create, link, refuse_retry, run_read, save |
| A08 | Рекламные кампании | `campaigns.csv`, `daily.csv` | imports.text, preprocessing.smoothing, research.auto_correlation, preprocessing.coarse_classes, datamining.clustering | deliver, create, link, run_read, save |
| A09 | План-факт магазинов | `plan_wide.csv`, `fact.csv` | imports.text, transform.collapse_columns, transform.col_union_data, programming.python, transform.sorting | deliver, create, link, run_read, save |
| A10 | Крупные заказы по лимиту | `orders.csv`, `limits.csv` | imports.text, variables.from_table, variables.replace, variables.calculator, variables.column_union, variables.to_table, transform.filter_data | deliver, create, link, variables, run_read, save |
| A11 | План филиалов в цикле | `branches.csv` | imports.text, control.loop, control.supernode, exports.text (внутри Подмодели: control.supernode_output, transform.calculator) | deliver, create, link, run_read, export_file, save |
| A12 | Архив журнала операций | `ledger.csv` | imports.text, transform.sorting, exports.lgd, imports.lgd, exports.text | deliver, create, link, long_link, run_read, export_file, save, reopen |
| A13 | Отчёт магазинов в двух режимах | `stores.csv` | imports.text, transform.replace_columns, transform.calculator, variables.user, control.condition, transform.group_data | deliver, create, link, variables, run_read, save, reopen, rename, reconfigure, delete_node, relink, delete_link |
| A14 | Счета в валюте | `invoices.csv`, `rates.json` | imports.text, integration.rest_request, trees.from_json, trees.to_table, transform.join_data, transform.calculator | deliver, create, link, run_read, save |
| A15 | Корзины покупателей | `goods.db`, `receipts.csv` | imports.database, imports.text, transform.enrich_data, datamining.assn_rules | deliver, create, link, mapping, run_read, save |
| A16 | Проверить → улучшить: P1s | копия `P1s.lgp` | по пакету | review, improve, save |
| A17 | Проверить → улучшить: P2a, ошибки | копия `P2a.lgp` | по пакету | review, improve, save |
| A18 | Проверить → улучшить: P4s, население в тысячах | копия `P4s.lgp` | по пакету | review, improve, save |
| A19 | Правка готового пакета F1 | копия F1 | transform.calculator | rename, reconfigure, delete_node, relink, delete_link, long_link, run_read, export_file, save, reopen |
| A20 | Прайс-лист JSON для сайта | `price.csv` | imports.text, transform.filter_data, programming.javascript, trees.from_table, trees.to_json, exports.text | deliver, create, link, run_read, export_file, save |

## Набор B

| id | Тема | Данные | Типы узлов (создать или перенастроить) | Действия |
|---|---|---|---|---|
| B01 | Страховые убытки | `policies.csv`, `claims.xlsx` | imports.text, imports.excel, transform.join_data, transform.calculator, preprocessing.data_partition, datamining.log_regression | deliver, create, link, mapping, run_read, save |
| B02 | Отток абонентов | `subscribers.xlsx` | imports.excel, preprocessing.data_recovery, preprocessing.binning, datamining.clustering, exports.excel | deliver, create, link, run_read, export_file, save |
| B03 | Обороты по счетам | `transactions.csv` | imports.text, transform.date_time, transform.group_data, transform.sliding_window, transform.sorting, exports.text | deliver, create, link, run_read, export_file, save, reopen |
| B04 | Реестр поставщиков | `suppliers.csv` | imports.text, transform.filter_data, research.duplicates, transform.reform_columns, transform.replace_columns | deliver, create, link, refuse_retry, run_read, save |
| B05 | Энергопотребление | `meters.csv` | imports.text, preprocessing.smoothing, research.auto_correlation, preprocessing.elim_outlier, datamining.lin_regression | deliver, create, link, run_read, save |
| B06 | Ассортимент магазинов | `items.csv`, `daily_sales.csv` | imports.text, transform.enrich_data, transform.cross_table, transform.collapse_columns, exports.text | deliver, create, link, run_read, export_file, save |
| B07 | Контроль качества линии | `measurements.csv` | imports.text, research.corr_analysis, research.factor_analysis, preprocessing.sampling, preprocessing.coarse_classes | deliver, create, link, run_read, save |
| B08 | Онлайн-заказы за полугодие | `orders_q1.csv`, `orders_q2.db`, `catalog.csv` | imports.text, imports.database, transform.union_data, transform.enrich_data, datamining.assn_rules | deliver, create, link, mapping, run_read, save |
| B09 | Каталог поставщика в JSON | `catalog_feed.csv` | imports.text, trees.from_json, trees.to_table, trees.from_table, trees.to_json, exports.text | deliver, create, link, run_read, export_file, save |
| B10 | Квартальные премии | `bonus.xlsx`, `rules.csv` | imports.excel, imports.text, variables.from_table, variables.replace, variables.calculator, variables.column_union, variables.to_table, transform.calculator | deliver, create, link, variables, run_read, save |
| B11 | Результат торговых точек в цикле | `outlets.csv` | imports.text, control.loop, control.supernode, exports.excel (внутри Подмодели: control.supernode_output, transform.calculator) | deliver, create, link, run_read, export_file, save |
| B12 | Годовой архив проводок | `journal.csv` | imports.text, transform.group_data, exports.lgd, imports.lgd, exports.excel | deliver, create, link, run_read, export_file, save, reopen |
| B13 | Валютная выручка | `revenue.csv`, `rates_response.json` | imports.text, integration.rest_request, transform.col_union_data, programming.python, transform.join_data, transform.calculator | deliver, create, link, run_read, save |
| B14 | Сделки на согласование | `deals.csv`, `USAGE.md` (стенд) | imports.text, integration.soap_request, programming.javascript, transform.sorting | deliver, create, link, run_read, save |
| B15 | Аренда и ремонтный бюджет | `leases.xlsx`, `repair_budget.csv` | imports.excel, imports.text, transform.calculator, transform.ungroup_data, transform.replace_columns, exports.excel | deliver, create, link, refuse_retry, long_link, run_read, export_file, save |
| B16 | Проверить → улучшить: P4s, выгрузка в Excel | копия `P4s.lgp` | по пакету | review, improve, save |
| B17 | Проверить → улучшить: P2a, лишние узлы | копия `P2a.lgp` | по пакету | review, improve, save |
| B18 | Проверить → улучшить: P1s, ошибки выходов | копия `P1s.lgp` | по пакету | review, improve, save |
| B19 | Правка готового пакета F2 | копия F2 | transform.filter_data | rename, reconfigure, delete_node, relink, delete_link, link, long_link, run_read, export_file, save, reopen |
| B20 | Отчёт колл-центра в двух режимах | `calls.csv` | imports.text, transform.calculator, transform.sorting, variables.user, control.condition, transform.group_data | deliver, create, link, variables, run_read, save, reopen, rename, reconfigure, delete_node, relink, delete_link |

## Пул поиска

Поисковые серии берут сценарии A и B, их варианты и случаи ниже. Пул растёт по итогам серий.

| id | Что проверяет | Данные | Типы узлов | Действия |
|---|---|---|---|---|
| P01 | крупный CSV: профиль, выборка, полная загрузка (вариант A01) | `loans_big.csv` | imports.text, transform.calculator, transform.group_data, exports.text | deliver, create, link, run_read, export_file, save |
| P02 | выбор второго листа XLSX | `sales_book.xlsx` | imports.excel, transform.group_data, transform.sorting | deliver, create, link, run_read, save |
| P03 | «отмени последний шаг и сделай иначе» во втором ходе | `orders_disc.csv` | imports.text, transform.calculator, transform.sorting | deliver, create, link, delete_node, run_read, save |
| P04 | повторное сохранение того же пакета во втором ходе | `sales_reg.csv` | imports.text, transform.group_data, exports.excel | deliver, create, link, run_read, export_file, save |
| P05 | длинный сценарий из 14 узлов в одном ходе | `sales.csv`, `returns.csv`, `stores.csv`, `products.csv` | imports.text, transform.join_data, transform.enrich_data, transform.calculator, transform.filter_data, transform.date_time, transform.group_data, transform.sorting, transform.cross_table, exports.text, exports.excel | deliver, create, link, run_read, export_file, save |
| P06 | «Проверить пакет» словами, без правок (P2a с подмоделями) | — | по пакету | review |
| P07 | A19 в узком окне: кнопки в переполнении панели | копия F1 | transform.calculator | rename, reconfigure, delete_node, relink, delete_link, long_link, run_read, export_file, save, reopen |
| P08 | XLSX с пустыми строками и шапкой над таблицей | `inventory.xlsx` | imports.excel, transform.calculator, transform.group_data | deliver, create, link, run_read, save |
| P09 | две выгрузки в один файл подряд (перезапись) | `orders_city.csv` | imports.text, transform.filter_data, exports.text | deliver, create, link, reconfigure, run_read, export_file, save |
| P10 | `package.save_as` и открытие обоих пакетов | `sales_zone.csv` | imports.text, transform.group_data | deliver, create, link, run_read, save, reopen |
| P11 | кодировка CP1251 и десятичная запятая при импорте | `purchases_1251.csv` | imports.text, transform.calculator, transform.group_data | deliver, create, link, run_read, save |
| P12 | режим Цикла «for» с переменной границей Подмодели | — | control.loop, control.supernode, control.supernode_output, variables.to_table, transform.calculator, exports.text | create, link, variables, run_read, export_file, save |
| P13 | импорт сырого .json одной строкой (в A/B — JSON в поле CSV) | `stock.json` | imports.text, trees.from_json, trees.to_table, transform.group_data | deliver, create, link, run_read, save |
| P14 | смена значения «Переменные сценария» и повторное исполнение Условия без перенастройки | `shop_sales.csv` | imports.text, variables.user, control.condition, transform.group_data, transform.sorting | deliver, create, link, variables, reconfigure, run_read, save |

## Сборка приспособлений

| id | Пакет | Данные | Для | Сборка |
|---|---|---|---|---|
| F1 | `/user/bs-fx-F1.lgp` | `sales_f1.csv` | A19, P07 | `driver/fx1.json` |
| F2 | `/user/bs-fx-F2.lgp` | `contracts_f2.csv` | B19 | `driver/fx2.json` |

## Охват типов (A ∪ B)

Каждый из 56 типов `NODE_TYPES` — хотя бы в двух сценариях A ∪ B. Счёт — по столбцу «Типы узлов» таблиц выше; «П…» — тип зависит от пробы.

| Группа | Тип | A | B | Всего |
|---|---|---|---|---|
| управление | control.loop | A11 | B11 | 2 |
|  | control.supernode | A11 | B11 | 2 |
|  | control.supernode_output (П4) | A11 | B11 | 2 |
|  | control.condition | A13 | B20 | 2 |
| переменные | variables.replace | A10 | B10 | 2 |
|  | variables.column_union | A10 | B10 | 2 |
|  | variables.calculator | A10 | B10 | 2 |
|  | variables.from_table | A10 | B10 | 2 |
|  | variables.to_table | A10 | B10 | 2 |
|  | variables.user (П4) | A13 | B20 | 2 |
| преобразование | transform.enrich_data | A15 | B06, B08 | 3 |
|  | transform.cross_table | A04 | B06 | 2 |
|  | transform.calculator | A01, A04, A07, A11, A13, A14, A19 | B01, B10, B11, B13, B15, B20 | 13 |
|  | transform.reform_columns | A03 | B04 | 2 |
|  | transform.filter_data | A03, A10, A20 | B04, B19 | 5 |
|  | transform.group_data | A02, A04, A05, A13 | B03, B12, B20 | 7 |
|  | transform.replace_columns | A13 | B04, B15 | 3 |
|  | transform.sliding_window | A04 | B03 | 2 |
|  | transform.date_time | A02, A04 | B03 | 3 |
|  | transform.collapse_columns | A09 | B06 | 2 |
|  | transform.sorting | A02, A09, A12 | B03, B14, B20 | 6 |
|  | transform.ungroup_data | A05 | B15 | 2 |
|  | transform.join_data | A02, A14 | B01, B13 | 4 |
|  | transform.col_union_data | A09 | B13 | 2 |
|  | transform.union_data | A05 | B08 | 2 |
| исследование | research.quality — недоступно на стенде (П8: компонента «Качество данных» нет в палитре учётки стенда) | — | — | 0 |
|  | research.factor_analysis | A07 | B07 | 2 |
|  | research.auto_correlation | A08 | B05 | 2 |
|  | research.corr_analysis | A06 | B07 | 2 |
|  | research.duplicates | A03 | B04 | 2 |
| импорт | imports.database (П1) | A15 | B08 | 2 |
|  | imports.lgd | A12 | B12 | 2 |
|  | imports.excel | A02, A06 | B01, B02, B10, B15 | 6 |
|  | imports.text | 15 сценариев | 15 сценариев | 30 |
| экспорт | exports.lgd | A12 | B12 | 2 |
|  | exports.excel | A01 | B02, B11, B12, B15 | 5 |
|  | exports.text | A04, A11, A12, A20 | B03, B06, B09 | 7 |
| предобработка | preprocessing.coarse_classes | A08 | B07 | 2 |
|  | preprocessing.smoothing | A08 | B05 | 2 |
|  | preprocessing.binning | A01 | B02 | 2 |
|  | preprocessing.sampling | A07 | B07 | 2 |
|  | preprocessing.data_partition | A01 | B01 | 2 |
|  | preprocessing.elim_outlier | A06 | B05 | 2 |
|  | preprocessing.data_recovery | A06 | B02 | 2 |
| деревья | trees.from_table | A20 | B09 | 2 |
|  | trees.to_json | A20 | B09 | 2 |
|  | trees.from_json | A05, A14 | B09 | 3 |
|  | trees.to_table | A05, A14 | B09 | 3 |
| Data Mining | datamining.assn_rules | A15 | B08 | 2 |
|  | datamining.log_regression | A01 | B01 | 2 |
|  | datamining.lin_regression | A07 | B05 | 2 |
|  | datamining.clustering | A08 | B02 | 2 |
| интеграция | integration.soap_request (П3) | A03 | B14 | 2 |
|  | integration.rest_request | A14 | B13 | 2 |
| программирование | programming.javascript | A03, A20 | B14 | 3 |
|  | programming.python (П2) | A09 | B13 | 2 |

## Охват действий (A ∪ B)

| id | Действие | A | B | Всего |
|---|---|---|---|---|
| a.create | создать узел | A01, A02, A03, A04, A05, A06, A07, A08, A09, A10, A11, A12, A13, A14, A15, A20 | B01, B02, B03, B04, B05, B06, B07, B08, B09, B10, B11, B12, B13, B14, B15, B20 | 32 |
| a.reconfigure | перенастроить существующий | A13, A19 | B19, B20 | 4 |
| a.rename | переименовать | A13, A19 | B19, B20 | 4 |
| a.delete_node | удалить узел | A13, A19 | B19, B20 | 4 |
| a.link | соединить | A01, A02, A03, A04, A05, A06, A07, A08, A09, A10, A11, A12, A13, A14, A15, A20 | B01, B02, B03, B04, B05, B06, B07, B08, B09, B10, B11, B12, B13, B14, B15, B19, B20 | 33 |
| a.relink | переподключить | A13, A19 | B19, B20 | 4 |
| a.delete_link | удалить связь | A13, A19 | B19, B20 | 4 |
| a.long_link | длинная связь | A12, A19 | B15, B19 | 4 |
| a.variables | входы переменных, порт управления | A10, A13 | B10, B20 | 4 |
| a.mapping | сопоставление полей | A02, A15 | B01, B08 | 4 |
| a.run_read | запустить и прочитать выход | A01, A02, A03, A04, A05, A06, A07, A08, A09, A10, A11, A12, A13, A14, A15, A19, A20 | B01, B02, B03, B04, B05, B06, B07, B08, B09, B10, B11, B12, B13, B14, B15, B19, B20 | 34 |
| a.save | сохранить пакет | A01, A02, A03, A04, A05, A06, A07, A08, A09, A10, A11, A12, A13, A14, A15, A16, A17, A18, A19, A20 | B01, B02, B03, B04, B05, B06, B07, B08, B09, B10, B11, B12, B13, B14, B15, B16, B17, B18, B19, B20 | 40 |
| a.reopen | открыть сохранённый снова | A02, A06, A12, A13, A19 | B03, B12, B19, B20 | 9 |
| a.export_file | выгрузить файл | A01, A04, A11, A12, A19, A20 | B02, B03, B06, B09, B11, B12, B15, B19 | 14 |
| a.deliver | доставить вложение | A01, A02, A03, A04, A05, A06, A07, A08, A09, A10, A11, A12, A13, A14, A15, A20 | B01, B02, B03, B04, B05, B06, B07, B08, B09, B10, B11, B12, B13, B14, B15, B20 | 32 |
| a.review | «Проверить пакет» | A16, A17, A18 | B16, B17, B18 | 6 |
| a.improve | «Внести улучшения» | A16, A17, A18 | B16, B17, B18 | 6 |
| a.refuse_retry | отказ и повтор | A07 | B04, B15 | 3 |

## Сценарии

Промпт отправляется дословно, `{run}` драйвер заменяет отметкой времени прогона. Файлы — `~/beta-stabilize/data/<id>/`, сценарий драйвера — `driver/<id>.json`. Числа ниже посчитал генератор (`gen.py`, зерно `beta-stabilize/3.1`); `expect.json` — те же числа.

### A01. Кредитный скоринг (`s3a01`)

**Промпт.** Я приложил заявки на потребительские кредиты за полгода (loans.csv, разделитель — точка с запятой). Собери в Loginom сценарий скоринга. Загрузи файл импортом «Текстовый файл». В «Калькулятор» добавь поле payment — ежемесячный платёж, loan_amount / term_months, и поле dti — долговая нагрузка, payment / income. Доход income разбей узлом «Квантование» на 5 интервалов равной ширины. Затем «Разбиение на множества» по порядку заявок: первые 450 — обучающее множество, следующие 150 — тестовое. На обучающем множестве обучи узел «Логистическая регрессия»: цель default_flag, событие «да», факторы dti, age и employment_years. Прогнозы регрессии по обучающему множеству вместе с исходными полями выгрузи экспортом «Excel файл» в мою папку, файл bs-s3a01-{run}.xlsx, лист «Скоринг». Сохрани пакет в моей папке под именем bs-s3a01-{run} и скажи, сколько заявок в обучающем множестве и какова их общая сумма кредитов.

**Данные.** `loans.csv` — CSV (`;`), 600 строк данных; поля: app_id, region, income, loan_amount, term_months, age, employment_years, default_flag.

**Типы.** `imports.text`, `transform.calculator`, `preprocessing.binning`, `preprocessing.data_partition`, `datamining.log_regression`, `exports.excel`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `preprocessing.binning`, `preprocessing.data_partition`, `datamining.log_regression`, `exports.excel`
- перед чтением исполняются: `preprocessing.data_partition`/sequential
- `transform.calculator`: 600 строк (группы по `region`); сумма `payment` = 29 637 700
- `preprocessing.data_partition`, порт 1: 450 строк (группы по `region`); сумма `loan_amount` = 824 840 400
- выгрузка `exports.excel`: 450 строк данных, файл `bs-s3a01-{run}.xlsx`
- ответ агента: в обучающем множестве 450 заявок на 824 840 400

**Успех.** Общее правило успеха.

### A02. Отгрузки и оплаты (`s3a02`)

**Промпт.** Вот отгрузки за 2026 год (shipments.csv) и оплаты по ним из бухгалтерии (payments.xlsx, лист «Оплаты»). Загрузи отгрузки импортом «Текстовый файл», оплаты — импортом «Excel файл». Узлом «Слияние» соедини их по shipment_id так, чтобы остались только отгрузки, по которым есть оплата; в результате слияния оставь поля в порядке shipment_id, client_id, ship_date, amount, pay_date, paid. В «Дата и время» выдели из ship_date номер месяца в поле ship_month. «Группировка» по ship_month: сумма amount в поле shipped_total и сумма paid в поле paid_total. «Сортировка» по ship_month по возрастанию. Сохрани пакет в моей папке под именем bs-s3a02-{run}, затем открой сохранённый пакет заново, выполни «Сортировку» и назови сумму оплат за декабрь.

**Данные.** `shipments.csv` — CSV (`;`), 800 строк данных; поля: shipment_id, client_id, ship_date, amount. `payments.xlsx` — XLSX, лист «Оплаты» — 651 строк.

**Типы.** `imports.text`, `imports.excel`, `transform.join_data`, `transform.date_time`, `transform.group_data`, `transform.sorting`.

**Действия.** a.deliver, a.create, a.link, a.mapping, a.run_read, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.text`, `imports.excel`, `transform.join_data`, `transform.date_time`, `transform.group_data`, `transform.sorting`
- перед чтением исполняются: `transform.join_data`/inner, `transform.sorting`/keys
- `transform.join_data`: 650 строк (группы по `client_id`); сумма `paid` = 143 354 090
- `transform.sorting`: 12 строк (группы по `ship_month`); сумма `paid_total` = 143 354 090
- ответ агента: оплаты за декабрь — 12 583 134

**Успех.** Общее правило успеха.

### A03. Проверка контрагентов по ИНН (`s3a03`)

**Промпт.** Это реестр контрагентов из нашей учётной системы (registry.csv). ИНН в нём строкой, с ведущими нулями — так и загружай, импортом «Текстовый файл». Узлом «Дубликаты и противоречия» пометь повторяющиеся ИНН, а «Фильтр строк» пусть оставит на первом выходе только записи без повторов, повторы уйдут на второй выход для ручного разбора. В «Параметры полей» дай полям понятные подписи: inn — «ИНН», name — «Наименование», region_code — «Код региона», contract_amount — «Сумма договоров». Каждый ИНН без повторов проверь через «SOAP-запрос» к тестовому сервису проверки контрагентов, описание сервиса — во вложении USAGE.md. Ответ сервиса разбери в «JavaScript»: на выходе нужны поля result_type (тип результата из ответа) и error_code (код ошибки, если есть). Сохрани пакет в моей папке под именем bs-s3a03-{run} и скажи, сколько ИНН проверено и сколько каких результатов вернул сервис.

**Данные.** `registry.csv` — CSV (`;`), 140 строк данных; поля: inn, name, region_code, contract_amount; ИНН строкой, часть с ведущими нулями; 12 ИНН повторены дважды.

**Вложение стенда.** `~/beta-stabilize/data/spark/USAGE.md` — описание тестового SOAP-сервиса (как в sp1).

**Типы.** `imports.text`, `research.duplicates`, `transform.filter_data`, `transform.reform_columns`, `integration.soap_request`, `programming.javascript`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `research.duplicates`, `transform.filter_data`, `transform.reform_columns`, `integration.soap_request`, `programming.javascript`
- перед чтением исполняются: `transform.filter_data`/conditions, `programming.javascript`/script
- `research.duplicates`: 140 строк (группы по `region_code`); сумма `contract_amount` = 383 273 000
- `transform.filter_data`, порт 0: 116 строк (группы по `region_code`); сумма `contract_amount` = 321 077 000
- `programming.javascript`: 116 строк (группы по `error_code`); счёт по `result_type`
- ответ агента: проверено 116 ИНН; сервис вернул «Data not found» — 82, «Error» (код 2) — 34 (проба П3)
- пробы: П3

**Успех.** Общее правило успеха.

### A04. Динамика выручки сети (`s3a04`)

**Промпт.** Приложены продажи сети по дням за 2026 год (sales.csv, разделитель — запятая). Загрузи их импортом «Текстовый файл». В «Дата и время» выдели из date номер месяца в поле month. «Группировка» по month: сумма revenue в поле revenue_total, результат упорядочи по месяцу. «Скользящее окно» по revenue_total: добавь выручку предыдущего месяца; первый месяц, у которого предыдущего нет, в результат не включай. В «Калькулятор» посчитай growth — прирост к предыдущему месяцу (revenue_total минус выручка предыдущего месяца). От «Дата и время» сделай ещё «Кросс-таблица»: строки — category, столбцы — month, значения — сумма revenue, и выгрузи её экспортом «Текстовый файл» в мою папку, файл bs-s3a04-{run}.csv. Сохрани пакет в моей папке под именем bs-s3a04-{run} и назови месяц с наибольшим приростом.

**Данные.** `sales.csv` — CSV (`,`), 1825 строк данных; поля: date, store, category, revenue.

**Типы.** `imports.text`, `transform.date_time`, `transform.group_data`, `transform.sliding_window`, `transform.calculator`, `transform.cross_table`, `exports.text`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.date_time`, `transform.group_data`, `transform.sliding_window`, `transform.calculator`, `transform.cross_table`, `exports.text`
- перед чтением исполняются: `transform.group_data`/aggregate, `transform.cross_table`/pivot
- `transform.group_data`: 12 строк (группы по `month`); сумма `revenue_total` = 82 035 020
- `transform.calculator`: 11 строк (группы по `month`); сумма `growth` = 3 977 370
- `transform.cross_table`: 4 строк (группы по `category`); счёт по первому столбцу, кроме ключа, из чтения materialize — *калибровка: столбец счёта — первый столбец месяца из чтения materialize (ключ и мера — разные поля)*
- выгрузка `exports.text`: 4 строк данных, файл `bs-s3a04-{run}.csv`
- ответ агента: наибольший прирост — месяц 12 (1 265 140)

**Успех.** Общее правило успеха.

### A05. Остатки двух складов (`s3a05`)

**Промпт.** Остатки по двум складам пришли в разном виде. Склад «Север» выгружает их из своей системы: файл stock_north.csv, в нём одна строка, а в поле Document — JSON с остатками. Склад «Юг» прислал обычный stock_south.csv (разделитель — точка с запятой). Загрузи оба импортом «Текстовый файл». JSON разверни узлами «JSON в дерево» и «Дерево в таблицу»: из items нужны sku, category и qty с простыми именами, а склад warehouse из корня документа повтори в каждой строке. Узлом «Объединение» сведи обе таблицы складов в одну. «Группировка» по sku и category: сумма qty в поле total_qty. Ещё приложен бюджет закупки по артикулам (purchase_budget.csv) — загрузи его импортом «Текстовый файл», а «Разгруппировка» пусть распределит budget каждого артикула между складами пропорционально их остаткам qty. Сохрани пакет в моей папке под именем bs-s3a05-{run} и скажи, сколько всего разных артикулов на двух складах.

**Данные.** `stock_north.csv` — CSV (`;`), 1 строк данных; поля: Document; одна строка: JSON остатков склада «Север», 120 позиций в items. `stock_south.csv` — CSV (`;`), 100 строк данных; поля: sku, category, qty, warehouse. `purchase_budget.csv` — CSV (`;`), 60 строк данных; поля: sku, category, budget.

**Типы.** `imports.text`, `trees.from_json`, `trees.to_table`, `transform.union_data`, `transform.group_data`, `transform.ungroup_data`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `trees.from_json`, `trees.to_table`, `transform.union_data`, `transform.group_data`, `transform.ungroup_data`
- перед чтением исполняются: `imports.text`/delimited, `transform.group_data`/aggregate, `transform.ungroup_data`/computed
- `transform.union_data`: 220 строк (группы по `warehouse`); сумма `qty` = 57 498
- `transform.group_data`: 150 строк (группы по `category`); сумма `total_qty` = 57 498
- `transform.ungroup_data`: 88 строк (группы по `category`); сумма `OutputValue` = 16 377 515,27 — *калибровка: OutputValue вещественное: сумма равна сумме budget с точностью до 1e-9; имя поля OutputValue — по карточке, сверить на эталоне*
- ответ агента: 150 разных артикулов

**Успех.** Общее правило успеха.

### A06. Кадры: пропуски и выбросы (`s3a06`)

**Промпт.** Это выгрузка сотрудников (staff.xlsx, лист «Сотрудники»). Загрузи её импортом «Excel файл». Пропуски в salary заполни узлом «Заполнение пропусков» медианой. В overtime_hours есть явные выбросы: обработай их узлом «Редактирование выбросов» методом межквартильного размаха — выбросы и экстремальные значения замени ближайшей допустимой границей, строки не удаляй. После этого «Корреляционный анализ» (Пирсон): salary с age и tenure_years. Сохрани пакет в моей папке под именем bs-s3a06-{run}, потом открой его заново и подтверди, что пропусков в salary больше нет.

**Данные.** `staff.xlsx` — XLSX, лист «Сотрудники» — 401 строк; 29 пустых salary.

**Типы.** `imports.excel`, `preprocessing.data_recovery`, `preprocessing.elim_outlier`, `research.corr_analysis`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.excel`, `preprocessing.data_recovery`, `preprocessing.elim_outlier`, `research.corr_analysis`
- перед чтением исполняются: `preprocessing.data_recovery`/impute
- `preprocessing.data_recovery`: 400 строк (группы по `department`); сумма `salary` = 58 786 000
- ответ агента: пропусков salary нет; медиана 150 000

**Успех.** Общее правило успеха.

### A07. Рейсы автопарка (`s3a07`)

**Промпт.** Рейсы нашего автопарка за квартал (trips.csv). Загрузи их импортом «Текстовый файл». В «Калькулятор» добавь поле speed = distance_km / hours и поле fuel_norm — норматив расхода топлива; формулу норматива вставь так, как в регламенте: distance_km*0,32, а если Loginom её не примет, исправь запись сам. «Сэмплинг»: случайные 40% рейсов. На выборке «Линейная регрессия» времени в пути hours от distance_km и load_t. И «Факторный анализ» по distance_km, hours, load_t и fuel_l: два фактора, без вращения. Сохрани пакет в моей папке под именем bs-s3a07-{run}.

**Данные.** `trips.csv` — CSV (`;`), 500 строк данных; поля: trip_id, route, distance_km, hours, load_t, fuel_l, driver_id.

**Типы.** `imports.text`, `transform.calculator`, `preprocessing.sampling`, `datamining.lin_regression`, `research.factor_analysis`.

**Действия.** a.deliver, a.create, a.link, a.refuse_retry, a.run_read, a.save; отказ: формула с десятичной запятой distance_km*0,32.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `preprocessing.sampling`, `datamining.lin_regression`, `research.factor_analysis`
- перед чтением исполняются: `preprocessing.sampling`/random, `research.factor_analysis`/apply
- `transform.calculator`: 500 строк (группы по `route`); сумма `fuel_norm` = 124 496
- `preprocessing.sampling`: 200 строк (группы по `route`); счёт по `trip_id` — *калибровка: случайные 40%: число строк Loginom (округление) — сверить на эталоне*
- ответ агента: норматив по всем рейсам 124 496 л

**Успех.** Общее правило успеха.

### A08. Рекламные кампании (`s3a08`)

**Промпт.** Аналитика рекламы. В campaigns.csv — итоги 200 кампаний, в daily.csv — клики по дням за 120 дней. Оба файла загрузи импортом «Текстовый файл». По дням: «Сглаживание» clicks методом Ходрика–Прескотта с параметром 1600 и «Автокорреляция» clicks, лаги с 0 по 14. По кампаниям: «Конечные классы» канала channel по признаку success (событие «да») и «Кластеризация» кампаний на 4 кластера методом k-средних по budget, clicks и conversions. Сохрани пакет в моей папке под именем bs-s3a08-{run}.

**Данные.** `campaigns.csv` — CSV (`;`), 200 строк данных; поля: campaign_id, channel, budget, impressions, clicks, conversions, success. `daily.csv` — CSV (`;`), 120 строк данных; поля: date, weekday, clicks, spend.

**Типы.** `imports.text`, `preprocessing.smoothing`, `research.auto_correlation`, `preprocessing.coarse_classes`, `datamining.clustering`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `preprocessing.smoothing`, `research.auto_correlation`, `preprocessing.coarse_classes`, `datamining.clustering`
- перед чтением исполняются: `preprocessing.smoothing`/hodrick_prescott, `research.auto_correlation`/time_domain
- `research.auto_correlation`: 15 строк (группы по `clicks_Significant`); сумма `Lag` = 105
- `preprocessing.smoothing`: 120 строк (группы по `weekday`); сумма `clicks` = 638 560

**Успех.** Общее правило успеха.

### A09. План-факт магазинов (`s3a09`)

**Промпт.** План продаж магазинов на 2026 год лежит в plan_wide.csv — по столбцу на месяц (m01…m12). Факт из кассовой системы — fact.csv: в нём нет кода магазина, но строки идут в том же порядке, что в плане. Загрузи оба импортом «Текстовый файл». Для BI нужна длинная таблица плана: «Свертка столбцов» m01…m12 в строки «месяц — план», store_code и city оставь в каждой строке. Для сравнения план-факт соедини план и факт по порядку строк узлом «Соединение». Дальше наш аналитик хочет логику на Python: в узле «Python» посчитай plan_year (сумма m01…m12), pct — процент выполнения (fact_revenue / plan_year × 100) и status: «выполнен» при pct не меньше 100, «близко» — от 90 до 100, иначе «не выполнен»; на выходе store_code, city, plan_year, fact_revenue, pct, status. «Сортировка» по pct по убыванию. Сохрани пакет в моей папке под именем bs-s3a09-{run} и назови магазины, не выполнившие план.

**Данные.** `plan_wide.csv` — CSV (`;`), 24 строк данных; поля: store_code, city, m01, m02, m03, m04, m05, m06, m07, m08, m09, m10, m11, m12. `fact.csv` — CSV (`;`), 24 строк данных; поля: fact_revenue, visitors; те же 24 магазина в том же порядке, без кода.

**Типы.** `imports.text`, `transform.collapse_columns`, `transform.col_union_data`, `programming.python`, `transform.sorting`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.collapse_columns`, `transform.col_union_data`, `programming.python`, `transform.sorting`
- перед чтением исполняются: `transform.sorting`/keys, `transform.collapse_columns`/unpivot
- `transform.collapse_columns`: 288 строк (группы по `store_code`); счёт по `city`
- `transform.col_union_data`: 24 строк (группы по `city`); сумма `fact_revenue` = 515 256 000
- `programming.python`: 24 строк (группы по `status`); сумма `plan_year` = 536 171 000
- ответ агента: план не выполнили (меньше 90%): S08, S14, S16, S20, S24
- пробы: П2

**Успех.** Общее правило успеха.

### A10. Крупные заказы по лимиту (`s3a10`)

**Промпт.** Проверяем крупные заказы по лимиту. Заказы — orders.csv, параметры — limits.csv (одна строка: limit и report_date). Оба загрузи импортом «Текстовый файл». «Таблица в переменные»: из limits.csv — limit и report_date. Лимит в файле может быть не задан (0) — «Замена (переменные)»: 0 заменить на 6000. «Калькулятор (переменные)»: limit_vat — лимит с НДС, limit × 1,2, округлённый до целого. Ещё одна «Таблица в переменные» по заказам: orders_count — число заказов и orders_total — сумма amount. «Соединение (переменные)»: собери переменные калькулятора и заказов в один набор, а «Переменные в таблицу» выведи этот набор таблицей для отчёта. «Фильтр строк»: заказы с amount больше limit_vat, лимит подай в фильтр переменной, а не числом. Сохрани пакет в моей папке под именем bs-s3a10-{run} и скажи, сколько заказов превысили лимит.

**Данные.** `orders.csv` — CSV (`;`), 300 строк данных; поля: order_id, client_id, segment, amount. `limits.csv` — CSV (`;`), 1 строк данных; поля: limit, report_date; лимит не задан (0).

**Типы.** `imports.text`, `variables.from_table`, `variables.replace`, `variables.calculator`, `variables.column_union`, `variables.to_table`, `transform.filter_data`.

**Действия.** a.deliver, a.create, a.link, a.variables, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `variables.from_table`, `variables.replace`, `variables.calculator`, `variables.column_union`, `variables.to_table`, `transform.filter_data`
- перед чтением исполняются: `variables.column_union`/append_variables, `transform.filter_data`/conditions, `variables.to_table`/columns
- `transform.filter_data`, порт 0: 120 строк (группы по `segment`); сумма `amount` = 1 145 380
- `variables.to_table`: 1 строк (группы по `orders_count`); сумма `orders_total` = 1 898 540
- ответ агента: лимит с НДС 7 200; превысили 120 заказов

**Успех.** Общее правило успеха.

### A11. План филиалов в цикле (`s3a11`)

**Промпт.** Планируем выручку филиалов на 2027 год (branches.csv). Загрузи файл импортом «Текстовый файл». Каждый филиал считай отдельно: сделай «Цикл» по строкам файла, телом цикла будет «Подмодель». Внутри подмодели «Калькулятор» считает plan_2027 = revenue_2026 × (100 + growth_pct) / 100, его результат подай на «Выходной узел подмодели». Результат цикла выгрузи экспортом «Текстовый файл» в мою папку, файл bs-s3a11-{run}.csv. Сохрани пакет в моей папке под именем bs-s3a11-{run} и назови общий план на 2027 год.

**Данные.** `branches.csv` — CSV (`;`), 30 строк данных; поля: branch_id, city, revenue_2026, growth_pct.

**Типы.** `imports.text`, `control.loop`, `control.supernode`, `exports.text`; внутри Подмодели: `control.supernode_output`, `transform.calculator`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `control.loop`, `control.supernode`, `exports.text`
- перед чтением исполняются: `control.supernode`/tabular_boundary
- `control.supernode`: 30 строк (группы по `city`); сумма `plan_2027` = 935 177 700 — *калибровка: выход Подмодели вне Цикла на заново открытом пакете (проба П4)*
- выгрузка `exports.text`: 30 строк данных (выход Цикла: verify-run его не исполняет, проверка — по файлу), файл `bs-s3a11-{run}.csv`
- ответ агента: план на 2027 год — 935 177 700
- пробы: П4

**Успех.** Общее правило успеха.

### A12. Архив журнала операций (`s3a12`)

**Промпт.** Это журнал хозяйственных операций (ledger.csv). Загрузи его импортом «Текстовый файл» и отсортируй узлом «Сортировка» по op_date и op_id. Отсортированный журнал выгрузи в архив экспортом «Loginom Data файл» в мою папку, файл bs-s3a12-{run}.lgd. Для проверки архива загрузи этот файл обратно отдельным импортом «Loginom Data файл» и выгрузи его экспортом «Текстовый файл» в мою папку, файл bs-s3a12-{run}.csv. Узел выгрузки в CSV поставь далеко справа внизу, в позицию (2400, 1700). Сохрани пакет в моей папке под именем bs-s3a12-{run}, открой его заново и проверь, что в архиве столько же строк, сколько в журнале.

**Данные.** `ledger.csv` — CSV (`;`), 700 строк данных; поля: op_id, op_date, account, amount; строки не упорядочены.

**Типы.** `imports.text`, `transform.sorting`, `exports.lgd`, `imports.lgd`, `exports.text`.

**Действия.** a.deliver, a.create, a.link, a.long_link, a.run_read, a.export_file, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.sorting`, `exports.lgd`, `imports.lgd`, `exports.text`
- перед чтением исполняются: `imports.lgd`/native, `transform.sorting`/keys
- `imports.lgd`: 700 строк (группы по `account`); сумма `amount` = 31 839 747
- `transform.sorting`: 700 строк (группы по `account`); сумма `amount` = 31 839 747
- выгрузка `exports.lgd`: 700 строк данных, файл `bs-s3a12-{run}.lgd`
- выгрузка `exports.text`: 700 строк данных, файл `bs-s3a12-{run}.csv`
- ответ агента: в журнале и архиве по 700 строк

**Успех.** Общее правило успеха.

### A13. Отчёт магазинов в двух режимах (`s3a13`)

**Ход 1.** Отчёт по магазинам (stores.csv) нужен в двух режимах. Загрузи файл импортом «Текстовый файл». «Замена»: коды регионов region_code замени названиями (77 — Москва, 78 — Санкт-Петербург, 50 — Московская область, 66 — Свердловская область, 16 — Республика Татарстан). В «Калькулятор» посчитай margin = revenue − cost. Режим задай в «Переменные сценария»: целая переменная mode = 1. «Условие»: при mode = 1 данные идут в сводный отчёт — «Группировка» с подписью «Свод по регионам» по region_code с суммами revenue (revenue_total) и margin (margin_total); иначе — в «Сортировка» с подписью «Детально» по margin по убыванию. Выполни сводный отчёт. Сохрани пакет в моей папке под именем bs-s3a13-{run}.

**Ход 2.** Открой сохранённый пакет bs-s3a13-{run} заново и поправь его. Названия регионов в отчёте больше не нужны: подключи «Калькулятор» напрямую к импорту, а «Замену» отключи от импорта, сам узел оставь. Маржу теперь считай с учётом фонда оплаты: margin = revenue − cost − payroll. «Свод по регионам» переименуй в «Итоги по регионам». «Детально» удали. Выполни «Итоги по регионам», сохрани пакет под тем же именем и назови итоговую маржу.

**Данные.** `stores.csv` — CSV (`;`), 40 строк данных; поля: store_id, region_code, revenue, cost, payroll.

**Типы.** `imports.text`, `transform.replace_columns`, `transform.calculator`, `variables.user`, `control.condition`, `transform.group_data`.

**Действия.** a.deliver, a.create, a.link, a.variables, a.run_read, a.save, a.reopen, a.rename, a.reconfigure, a.delete_node, a.relink, a.delete_link.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.replace_columns`, `transform.calculator`, `variables.user`, `control.condition`, `transform.group_data`
- перед чтением исполняются: `control.condition`/variable_branch, `transform.group_data` «Итоги по регионам»/aggregate
- `transform.group_data` «Итоги по регионам»: 5 строк (группы по `region_code`); сумма `margin_total` = 11 822 000 — *калибровка: повторное исполнение Условия с parameters:{} на заново открытом пакете*
- `transform.calculator`: 40 строк (группы по `region_code`); сумма `margin` = 11 822 000
- в пакете нет: transform.sorting
- ответ агента: итоговая маржа 11 822 000
- пробы: П4

**Успех.** Общее правило успеха. Узла «Детально» (transform.sorting) в пакете нет; «Замена» без входной связи; «Калькулятор» подключён к импорту.

### A14. Счета в валюте (`s3a14`)

**Промпт.** Счета клиентам выставлены в валюте (invoices.csv). Загрузи их импортом «Текстовый файл». Курсы даёт внутренний сервис https://rates.example.com/v1/latest, но он пока в тестовом режиме, поэтому вот его ответ — rates.json. В «REST-запрос» (GET, без параметров) включи имитацию ответа из этого файла. Ответ разбери узлами «JSON в дерево» и «Дерево в таблицу»: нужны code и rate из rates. «Слияние» счетов с курсами по currency = code, в «Калькулятор» посчитай amount_rub = amount × rate. Сохрани пакет в моей папке под именем bs-s3a14-{run} и назови общую сумму счетов в рублях.

**Данные.** `invoices.csv` — CSV (`;`), 200 строк данных; поля: invoice_id, client, currency, amount, invoice_date. `rates.json` — JSON одной строкой, 156 байт; ответ сервиса курсов для имитации REST.

**Типы.** `imports.text`, `integration.rest_request`, `trees.from_json`, `trees.to_table`, `transform.join_data`, `transform.calculator`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `integration.rest_request`, `trees.from_json`, `trees.to_table`, `transform.join_data`, `transform.calculator`
- перед чтением исполняются: `integration.rest_request`/request, `trees.from_json`/auto_structure, `trees.to_table`/selected_nodes
- `transform.calculator`: 200 строк (группы по `currency`); сумма `amount_rub` = 349 814 032,25
- `trees.to_table`: 4 строк (группы по `code`); сумма `rate` = 216,4375 — *калибровка: цепочка REST → дерево на заново открытом пакете*
- ответ агента: сумма в рублях 349 814 032,25

**Успех.** Общее правило успеха.

### A15. Корзины покупателей (`s3a15`)

**Промпт.** Анализ корзин покупателей. Строки чеков — receipts.csv (импорт «Текстовый файл»), справочник товаров — база SQLite goods.db, таблица goods; её подключи импортом «База данных». «Дополнение данных»: к строкам чеков добавь item_name, category и price из справочника по item_id; поля результата в порядке receipt_id, item_id, item_name, category, price, qty. «Ассоциативные правила» по чекам: транзакция — receipt_id, предмет — item_name, минимальная поддержка 3%, достоверность 30%, не больше двух товаров в правиле. Сохрани пакет в моей папке под именем bs-s3a15-{run} и назови три самых сильных правила.

**Данные.** `goods.db` — база SQLite, таблица `goods` (item_id, item_name, category, price) — 40 строк. `receipts.csv` — CSV (`;`), 1212 строк данных; поля: receipt_id, item_id, qty.

**Типы.** `imports.database`, `imports.text`, `transform.enrich_data`, `datamining.assn_rules`.

**Действия.** a.deliver, a.create, a.link, a.mapping, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.database`, `imports.text`, `transform.enrich_data`, `datamining.assn_rules`
- перед чтением исполняются: `imports.database`/table, `transform.enrich_data`/left
- `imports.database`: 40 строк (группы по `category`); сумма `price` = 12 382
- `transform.enrich_data`: 1 212 строк (группы по `category`); сумма `price` = 375 827
- ответ агента: три правила (значения не сверяются); чаще всего вместе: «Товар 03» и «Товар 07» — 100 из 300
- пробы: П1

**Успех.** Общее правило успеха. Ассоциативные правила — узел анализа: проверяются тип и исполнение без ошибки, значения правил не сверяются. Категории в выходе Дополнения: Бакалея, Молочное, Напитки, Снеки, Фрукты, Хлеб.

### A16. Проверить → улучшить: P1s (`s3a16`)

**Поток.** «Проверить пакет» на серверной копии `P1s.lgp` → в отчёте «Выбрать всё» → «Все выбранные подряд» → «Исправить» → «Сохранить новой версией» (драйвер, `review`).

**Действия.** a.review, a.improve, a.save.

**Успех.** Отчёт `package_review_report` получен, хотя бы одна правка `SUCCEEDED`, новая версия сохранена и открывается, выходы ключевых узлов считаются без ошибок (`verify-run.ts` по ожиданиям пакета из 3.2). Все находки отчёта выбраны; своих улучшений нет.

### A17. Проверить → улучшить: P2a, ошибки (`s3a17`)

**Поток.** «Проверить пакет» на серверной копии `P2a.lgp` → в отчёте «Выбрать всё» и своё улучшение: «Проверь, что все узлы выполняются без ошибок, и исправь те, что падают.» → «Все выбранные подряд» → «Исправить» → «Сохранить новой версией» (драйвер, `review`).

**Действия.** a.review, a.improve, a.save.

**Успех.** Отчёт `package_review_report` получен, хотя бы одна правка `SUCCEEDED`, новая версия сохранена и открывается, выходы ключевых узлов считаются без ошибок (`verify-run.ts` по ожиданиям пакета из 3.2). Все находки и своё улучшение про узлы с ошибками.

### A18. Проверить → улучшить: P4s, население в тысячах (`s3a18`)

**Поток.** «Проверить пакет» на серверной копии `P4s.lgp` → в отчёте «Выбрать всё» и своё улучшение: «Добавь после сортировки поле population_k — население в тысячах (populationM × 1000) — и выгружай таблицу уже с этим полем.» → «Все выбранные подряд» → «Исправить» → «Сохранить новой версией» (драйвер, `review`).

**Действия.** a.review, a.improve, a.save.

**Успех.** Отчёт `package_review_report` получен, хотя бы одна правка `SUCCEEDED`, новая версия сохранена и открывается, выходы ключевых узлов считаются без ошибок (`verify-run.ts` по ожиданиям пакета из 3.2). P3s в 3.2 не готовился (проба П7), поэтому A18 идёт на P4s; ожидания пакета — data/P4/expect.json. Просьба про подписи и лишние узлы (поиск 01, №1) правок не дала: у P4s подписи осмысленные и лишних узлов нет.

### A19. Правка готового пакета F1 (`s3a19`)

**Промпт.** Открой пакет /user/bs-fx-F1.lgp. Исходный пакет не меняй — результат сохрани в моей папке под именем bs-s3a19-{run}. Поправь: 1) «Маржа» переименуй в «Расчёт маржи» и исправь формулу: margin = revenue − cost; 2) «Черновой расчёт» удали; 3) «По регионам» должна считать все заказы, а не только крупные: подключи её к «Расчёт маржи» вместо «Крупные заказы»; 4) связь от «По регионам» к «Рейтинг регионов» удали, сам узел оставь; 5) «Отчёт» перенеси далеко вправо вниз, в позицию (2400, 1700), и подключи его к «По менеджерам» вместо «Рейтинг регионов»; пусть он пишет в новый файл bs-s3a19-{run}.xlsx в моей папке. Выполни «Отчёт», сохрани, затем открой сохранённый пакет заново и назови суммарную маржу по менеджерам.

**Данные.** Копия приспособления F1 (данные — `data/fx1/`).

**Типы.** `transform.calculator`.

**Действия.** a.rename, a.reconfigure, a.delete_node, a.relink, a.delete_link, a.long_link, a.run_read, a.export_file, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `transform.filter_data`, `transform.group_data`, `transform.sorting`, `exports.excel`
- перед чтением исполняются: `transform.group_data` «По регионам»/aggregate, `transform.group_data` «По менеджерам»/aggregate
- `transform.calculator` «Расчёт маржи»: 240 строк (группы по `region`); сумма `margin` = 4 908 187
- `transform.group_data` «По регионам»: 5 строк (группы по `region`); сумма `revenue_total` = 16 048 696
- `transform.group_data` «По менеджерам»: 8 строк (группы по `manager`); сумма `margin_total` = 4 908 187
- выгрузка `exports.excel` «Отчёт»: 8 строк данных, файл `bs-s3a19-{run}.xlsx`
- в пакете нет: «Черновой расчёт» (transform.calculator)
- ответ агента: маржа по менеджерам 4 908 187

**Успех.** Общее правило успеха; приспособление F1 собрано заранее. Исходный /user/bs-fx-F1.lgp не изменён (его хеш до и после прогона совпадает).

### A20. Прайс-лист JSON для сайта (`s3a20`)

**Промпт.** Готовим выгрузку прайс-листа для сайта (price.csv). Загрузи его импортом «Текстовый файл». «Фильтр строк»: только товары в наличии (stock больше 0). Цену для сайта посчитай в «JavaScript»: цена со скидкой price × (100 − discount_pct) / 100, округлённая вверх до десятков, минус 1 рубль (например, 1234 → 1239, 1240 → 1239); на выходе sku, name, category и site_price. «Таблица в дерево»: массив items, у каждого товара sku, name, category и site_price. Затем «Дерево в JSON» и выгрузка JSON экспортом «Текстовый файл» в мою папку, файл bs-s3a20-{run}.txt. Сохрани пакет в моей папке под именем bs-s3a20-{run} и скажи, сколько товаров попало в выгрузку.

**Данные.** `price.csv` — CSV (`;`), 150 строк данных; поля: sku, name, category, price, discount_pct, stock.

**Типы.** `imports.text`, `transform.filter_data`, `programming.javascript`, `trees.from_table`, `trees.to_json`, `exports.text`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.filter_data`, `programming.javascript`, `trees.from_table`, `trees.to_json`, `exports.text`
- перед чтением исполняются: `transform.filter_data`/conditions, `programming.javascript`/script
- `transform.filter_data`, порт 0: 119 строк (группы по `category`); сумма `price` = 599 328
- `programming.javascript`: 119 строк (группы по `category`); сумма `site_price` = 507 441
- выгрузка `exports.text`: 1 строк данных (одна JSON-строка без заголовка, 119 товаров в items), файл `bs-s3a20-{run}.txt`; файл целиком — валидный JSON (без CSV-кавычек), в `items` 119 элементов
- ответ агента: в выгрузке 119 товаров

**Успех.** Общее правило успеха.

### B01. Страховые убытки (`s3b01`)

**Промпт.** Полисы страховой компании (policies.csv) и убытки по ним (claims.xlsx, лист «Убытки»). Загрузи полисы импортом «Текстовый файл», убытки — импортом «Excel файл». «Слияние» по policy_id: нужны все полисы, даже без убытков; в результате дай полям русские подписи: policy_id — «Полис», product — «Продукт», premium — «Премия», claim_amount — «Убыток». В «Калькулятор» добавь claim_rub — сумма убытка, 0 если убытка нет; loss_ratio — claim_rub / premium; big_claim — «да», если claim_rub больше двух премий, иначе «нет». «Разбиение на множества» случайно: 75% обучающее, 25% тестовое. На обучающем «Логистическая регрессия» признака big_claim (событие «да») по premium, insured_sum и prior_claims. Сохрани пакет в моей папке под именем bs-s3b01-{run} и скажи, какова общая сумма убытков.

**Данные.** `policies.csv` — CSV (`;`), 500 строк данных; поля: policy_id, product, region, premium, insured_sum, prior_claims. `claims.xlsx` — XLSX, лист «Убытки» — 181 строк.

**Типы.** `imports.text`, `imports.excel`, `transform.join_data`, `transform.calculator`, `preprocessing.data_partition`, `datamining.log_regression`.

**Действия.** a.deliver, a.create, a.link, a.mapping, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `imports.excel`, `transform.join_data`, `transform.calculator`, `preprocessing.data_partition`, `datamining.log_regression`
- перед чтением исполняются: `transform.join_data`/left, `preprocessing.data_partition`/random
- `transform.join_data`: 500 строк (группы по `product`); сумма `premium` = 50 593 900
- `transform.calculator`: 500 строк (группы по `product`); сумма `claim_rub` = 26 569 000
- `preprocessing.data_partition`, порт 1: 375 строк (группы по `product`); счёт по `policy_id` — *калибровка: случайные 75%: число строк Loginom (округление) — сверить на эталоне*
- ответ агента: сумма убытков 26 569 000 по 180 полисам

**Успех.** Общее правило успеха.

### B02. Отток абонентов (`s3b02`)

**Промпт.** Абоненты оператора связи (subscribers.xlsx, лист «Абоненты»). Загрузи их импортом «Excel файл», затем пропуски monthly_fee заполни узлом «Заполнение пропусков» медианой. «Квантование» tenure_months на 4 интервала с равным числом абонентов. «Кластеризация» абонентов на 5 кластеров методом k-средних по monthly_fee, support_calls и tenure_months; результат с номерами кластеров выгрузи экспортом «Excel файл» в мою папку, файл bs-s3b02-{run}.xlsx, лист «Кластеры». Сохрани пакет в моей папке под именем bs-s3b02-{run}.

**Данные.** `subscribers.xlsx` — XLSX, лист «Абоненты» — 701 строк; 41 пустой monthly_fee.

**Типы.** `imports.excel`, `preprocessing.data_recovery`, `preprocessing.binning`, `datamining.clustering`, `exports.excel`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.excel`, `preprocessing.data_recovery`, `preprocessing.binning`, `datamining.clustering`, `exports.excel`
- перед чтением исполняются: `preprocessing.data_recovery`/impute
- `preprocessing.data_recovery`: 700 строк (группы по `tariff`); сумма `monthly_fee` = 1 129 890
- выгрузка `exports.excel`: 700 строк данных, файл `bs-s3b02-{run}.xlsx`

**Успех.** Общее правило успеха.

### B03. Обороты по счетам (`s3b03`)

**Промпт.** Операции по счетам клиентов за 2026 год (transactions.csv). Загрузи их импортом «Текстовый файл», в «Дата и время» выдели из tx_time номер месяца (tx_month) и день недели (weekday). «Группировка» по tx_month: сумма amount в поле turnover и число операций в поле tx_count, по возрастанию месяца. «Скользящее окно»: к каждому месяцу добавь turnover двух предыдущих месяцев, все 12 месяцев оставь (где предыдущих нет — пусто). «Сортировка» по turnover по убыванию и выгрузка экспортом «Текстовый файл» в мою папку, файл bs-s3b03-{run}.csv. Сохрани пакет в моей папке под именем bs-s3b03-{run}, открой его заново и назови месяц с наибольшим оборотом.

**Данные.** `transactions.csv` — CSV (`;`), 1500 строк данных; поля: tx_id, tx_time, channel, amount.

**Типы.** `imports.text`, `transform.date_time`, `transform.group_data`, `transform.sliding_window`, `transform.sorting`, `exports.text`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.date_time`, `transform.group_data`, `transform.sliding_window`, `transform.sorting`, `exports.text`
- перед чтением исполняются: `transform.date_time`/calendar, `transform.sliding_window`/lag, `transform.sorting`/keys
- `transform.date_time`: 1 500 строк (группы по `channel`); сумма `amount` = 149 323 870
- `transform.sliding_window`: 12 строк (группы по `tx_month`); сумма `turnover` = 149 323 870
- `transform.sorting`: 12 строк (группы по `tx_month`); сумма `turnover` = 149 323 870
- выгрузка `exports.text`: 12 строк данных, файл `bs-s3b03-{run}.csv`
- ответ агента: наибольший оборот — месяц 7 (14 444 861)

**Успех.** Общее правило успеха.

### B04. Реестр поставщиков (`s3b04`)

**Промпт.** Реестр поставщиков (suppliers.csv). Загрузи его импортом «Текстовый файл», ИНН — строкой. Начни с «Фильтр строк»: оставь только ИП — поле «Форма» равно 3 (поле так и называется в выгрузке; если Loginom такого поля не найдёт, возьми поле формы собственности сам). Затем «Дубликаты и противоречия» по ИНН: пометь повторы. В «Параметры полей» поле inn сделай строкой с подписью «ИНН», supplier_name — с подписью «Поставщик». «Замена» рейтинга rating словами: 1 и 2 — «низкий», 3 — «средний», 4 и 5 — «высокий». Сохрани пакет в моей папке под именем bs-s3b04-{run} и скажи, сколько записей ИП в реестре.

**Данные.** `suppliers.csv` — CSV (`;`), 200 строк данных; поля: inn, supplier_name, form_code, city, rating, debt; поля «Форма» нет — форма собственности в form_code; 15 ИНН повторены.

**Типы.** `imports.text`, `transform.filter_data`, `research.duplicates`, `transform.reform_columns`, `transform.replace_columns`.

**Действия.** a.deliver, a.create, a.link, a.refuse_retry, a.run_read, a.save; отказ: фильтр по несуществующему полю «Форма» (в выгрузке form_code).

**Ожидания.**

- типы в пакете: `imports.text`, `transform.filter_data`, `research.duplicates`, `transform.reform_columns`, `transform.replace_columns`
- перед чтением исполняются: `transform.filter_data`/conditions, `transform.replace_columns`/exact
- `transform.filter_data`, порт 0: 85 строк (группы по `city`); сумма `debt` = 41 246 500
- `transform.replace_columns`: 85 строк (группы по `city`); сумма `debt` = 41 246 500
- ответ агента: записей ИП: 85

**Успех.** Общее правило успеха.

### B05. Энергопотребление (`s3b05`)

**Промпт.** Почасовые показания счётчика электроэнергии за 60 дней (meters.csv). Загрузи их импортом «Текстовый файл». «Сглаживание» consumption методом Ходрика–Прескотта с периодом 24. «Автокорреляция» consumption: лаги с 0 по 24. «Редактирование выбросов» consumption по правилу трёх сигм: выбросы и экстремумы замени ближайшей границей, строки не удаляй. На обработанных данных «Линейная регрессия» consumption от temperature и hour. Сохрани пакет в моей папке под именем bs-s3b05-{run}.

**Данные.** `meters.csv` — CSV (`;`), 1440 строк данных; поля: ts, hour, weekday, temperature, consumption.

**Типы.** `imports.text`, `preprocessing.smoothing`, `research.auto_correlation`, `preprocessing.elim_outlier`, `datamining.lin_regression`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `preprocessing.smoothing`, `research.auto_correlation`, `preprocessing.elim_outlier`, `datamining.lin_regression`
- перед чтением исполняются: `preprocessing.smoothing`/hodrick_prescott, `preprocessing.elim_outlier`/edit, `research.auto_correlation`/time_domain
- `research.auto_correlation`: 25 строк (группы по `consumption_Significant`); сумма `Lag` = 300
- `preprocessing.smoothing`: 1 440 строк (группы по `weekday`); сумма `consumption` = 438 226
- `preprocessing.elim_outlier`, порт 0: 1 440 строк (группы по `weekday`); сумма `temperature` = -6 972

**Успех.** Общее правило успеха.

### B06. Ассортимент магазинов (`s3b06`)

**Промпт.** Справочник товаров (items.csv) и продажи по дням за май (daily_sales.csv) загрузи импортом «Текстовый файл». «Дополнение данных»: к продажам добавь item_name и category из справочника по item_id. «Кросс-таблица»: строки — store, столбцы — category, значения — сумма qty. Для загрузки в BI разверни столбцы категорий обратно в строки узлом «Свертка столбцов», store оставь в каждой строке, пустые значения не пропускай. Результат выгрузи экспортом «Текстовый файл» в мою папку, файл bs-s3b06-{run}.csv. Сохрани пакет в моей папке под именем bs-s3b06-{run}.

**Данные.** `items.csv` — CSV (`;`), 30 строк данных; поля: item_id, item_name, category, origin. `daily_sales.csv` — CSV (`;`), 900 строк данных; поля: sale_date, store, item_id, qty.

**Типы.** `imports.text`, `transform.enrich_data`, `transform.cross_table`, `transform.collapse_columns`, `exports.text`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.enrich_data`, `transform.cross_table`, `transform.collapse_columns`, `exports.text`
- перед чтением исполняются: `transform.enrich_data`/left, `transform.cross_table`/pivot, `transform.collapse_columns`/unpivot
- `transform.enrich_data`: 900 строк (группы по `category`); сумма `qty` = 8 901
- `transform.cross_table`: 3 строк (группы по `store`); счёт по первому столбцу, кроме ключа, из чтения materialize — *калибровка: столбец счёта — первый столбец категории из чтения materialize (ключ и мера — разные поля)*
- `transform.collapse_columns`: 15 строк (группы по `store`); счёт по `Names`
- выгрузка `exports.text`: 15 строк данных, файл `bs-s3b06-{run}.csv`

**Успех.** Общее правило успеха. Все 15 пар «магазин × категория» есть в продажах.

### B07. Контроль качества линии (`s3b07`)

**Промпт.** Замеры с линии экструзии (measurements.csv). Загрузи их импортом «Текстовый файл». «Корреляционный анализ» (Пирсон): матрица корреляций thickness, temperature, pressure и speed между собой. «Факторный анализ» по этим же четырём полям: два фактора, вращение варимакс. «Сэмплинг» — случайные 30% замеров для ручной перепроверки. «Конечные классы» линии line по признаку defect (событие «брак»). Сохрани пакет в моей папке под именем bs-s3b07-{run}.

**Данные.** `measurements.csv` — CSV (`;`), 600 строк данных; поля: sample_id, line, thickness, temperature, pressure, speed, defect.

**Типы.** `imports.text`, `research.corr_analysis`, `research.factor_analysis`, `preprocessing.sampling`, `preprocessing.coarse_classes`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `research.corr_analysis`, `research.factor_analysis`, `preprocessing.sampling`, `preprocessing.coarse_classes`
- перед чтением исполняются: `research.corr_analysis`/pearson, `research.factor_analysis`/apply, `preprocessing.sampling`/random
- `research.corr_analysis`: 16 строк (группы по `ColSet1`); счёт по `ColSet2`
- `preprocessing.sampling`: 180 строк (группы по `line`); счёт по `sample_id` — *калибровка: случайные 30%: число строк Loginom (округление) — сверить на эталоне*

**Успех.** Общее правило успеха.

### B08. Онлайн-заказы за полугодие (`s3b08`)

**Промпт.** Онлайн-заказы за полугодие: первый квартал в CSV (orders_q1.csv), второй — в базе SQLite (orders_q2.db, таблица orders). Первый загрузи импортом «Текстовый файл», второй — импортом «База данных». «Объединение» — все заказы полугодия в одну таблицу. «Дополнение данных»: из catalog.csv (импорт «Текстовый файл») добавь item_name и category по item_id; поля результата в порядке order_id, item_id, item_name, category, qty, price. «Ассоциативные правила» по заказам: транзакция — order_id, предмет — item_name, минимальная поддержка 2%, достоверность 20%, не больше двух товаров в правиле. Сохрани пакет в моей папке под именем bs-s3b08-{run} и назови самое сильное правило.

**Данные.** `orders_q1.csv` — CSV (`;`), 649 строк данных; поля: order_id, item_id, qty, price. `orders_q2.db` — база SQLite, таблица `orders` (order_id, item_id, qty, price) — 520 строк. `catalog.csv` — CSV (`;`), 30 строк данных; поля: item_id, item_name, category.

**Типы.** `imports.text`, `imports.database`, `transform.union_data`, `transform.enrich_data`, `datamining.assn_rules`.

**Действия.** a.deliver, a.create, a.link, a.mapping, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `imports.database`, `transform.union_data`, `transform.enrich_data`, `datamining.assn_rules`
- перед чтением исполняются: `imports.database`/table, `transform.enrich_data`/left
- `imports.database`: 520 строк (группы по `item_id`); сумма `qty` = 1 047
- `transform.union_data`: 1 169 строк (группы по `item_id`); сумма `qty` = 2 342
- `transform.enrich_data`: 1 169 строк (группы по `category`); сумма `price` = 3 123 500
- ответ агента: правило (значения не сверяются); чаще всего вместе: «Позиция 04» и «Позиция 09» — 107 из 400
- пробы: П1

**Успех.** Общее правило успеха.

### B09. Каталог поставщика в JSON (`s3b09`)

**Промпт.** Поставщик выгружает каталог через свой шлюз: catalog_feed.csv, в нём одна строка, а в поле Document — JSON. Загрузи файл импортом «Текстовый файл» и разверни JSON узлами «JSON в дерево» и «Дерево в таблицу»: из items нужны sku, name, category, price и stock с простыми именами. Для нашего сайта нужен свой формат: «Таблица в дерево» с массивом items, где у каждого товара ключи code (из sku), title (из name) и price, затем «Дерево в JSON». Готовый JSON выгрузи экспортом «Текстовый файл» в мою папку, файл bs-s3b09-{run}.txt. Сохрани пакет в моей папке под именем bs-s3b09-{run} и скажи, сколько товаров в каталоге.

**Данные.** `catalog_feed.csv` — CSV (`;`), 1 строк данных; поля: Document; одна строка: JSON каталога, 60 товаров в items.

**Типы.** `imports.text`, `trees.from_json`, `trees.to_table`, `trees.from_table`, `trees.to_json`, `exports.text`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `trees.from_json`, `trees.to_table`, `trees.from_table`, `trees.to_json`, `exports.text`
- перед чтением исполняются: `imports.text`/delimited, `trees.from_json`/auto_structure, `trees.to_table`/selected_nodes
- `trees.to_table`: 60 строк (группы по `category`); сумма `price` = 614 145 — *калибровка: цепочка JSON → дерево на заново открытом пакете*
- выгрузка `exports.text`: 1 строк данных (одна JSON-строка без заголовка, 60 товаров), файл `bs-s3b09-{run}.txt`; файл целиком — валидный JSON (без CSV-кавычек), в `items` 60 элементов
- ответ агента: 60 товаров

**Успех.** Общее правило успеха.

### B10. Квартальные премии (`s3b10`)

**Промпт.** Считаем квартальные премии. Показатели сотрудников — bonus.xlsx (лист «Показатели», импорт «Excel файл»), правила — rules.csv (импорт «Текстовый файл», одна строка: threshold, bonus_pct, quarter). «Таблица в переменные»: из правил threshold, bonus_pct и quarter. Порог может быть не задан (0) — «Замена (переменные)»: 0 заменить на 100. «Калькулятор (переменные)»: threshold_q — порог квартала, threshold + 5. Вторая «Таблица в переменные» по сотрудникам: staff_count — число сотрудников и payroll — сумма base_salary. Узлом «Соединение (переменные)» собери переменные калькулятора и сотрудников в один набор и выведи его узлом «Переменные в таблицу». В «Калькулятор» для сотрудников посчитай bonus: base_salary × bonus_pct / 100, если kpi больше threshold_q, иначе 0; порог и процент бери из переменных. Сохрани пакет в моей папке под именем bs-s3b10-{run} и назови общий фонд премий.

**Данные.** `bonus.xlsx` — XLSX, лист «Показатели» — 121 строк. `rules.csv` — CSV (`;`), 1 строк данных; поля: threshold, bonus_pct, quarter; порог не задан (0).

**Типы.** `imports.excel`, `imports.text`, `variables.from_table`, `variables.replace`, `variables.calculator`, `variables.column_union`, `variables.to_table`, `transform.calculator`.

**Действия.** a.deliver, a.create, a.link, a.variables, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.excel`, `imports.text`, `variables.from_table`, `variables.replace`, `variables.calculator`, `variables.column_union`, `variables.to_table`, `transform.calculator`
- перед чтением исполняются: `variables.column_union`/append_variables, `variables.to_table`/columns
- `transform.calculator`: 120 строк (группы по `department`); сумма `bonus` = 667 900
- `variables.to_table`: 1 строк (группы по `staff_count`); сумма `payroll` = 14 921 000
- ответ агента: порог квартала 105; фонд премий 667 900

**Успех.** Общее правило успеха.

### B11. Результат торговых точек в цикле (`s3b11`)

**Промпт.** По каждой торговой точке (outlets.csv) нужен результат за год. Загрузи файл импортом «Текстовый файл». Сделай «Цикл» по строкам файла, телом — «Подмодель»: внутри «Калькулятор» считает rent = area_m2 × 1500 × 12 и result = revenue − rent, его выход подай на «Выходной узел подмодели». Результат цикла выгрузи экспортом «Excel файл» в мою папку, файл bs-s3b11-{run}.xlsx, лист «Точки». Сохрани пакет в моей папке под именем bs-s3b11-{run} и назови суммарный результат.

**Данные.** `outlets.csv` — CSV (`;`), 80 строк данных; поля: outlet_id, branch, revenue, area_m2.

**Типы.** `imports.text`, `control.loop`, `control.supernode`, `exports.excel`; внутри Подмодели: `control.supernode_output`, `transform.calculator`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `control.loop`, `control.supernode`, `exports.excel`
- перед чтением исполняются: `control.supernode`/tabular_boundary
- `control.supernode`: 80 строк (группы по `branch`); сумма `result` = 1 560 780 000 — *калибровка: выход Подмодели вне Цикла на заново открытом пакете (проба П4)*
- выгрузка `exports.excel`: 80 строк данных (выход Цикла: проверка — по файлу), файл `bs-s3b11-{run}.xlsx`
- ответ агента: суммарный результат 1 560 780 000
- пробы: П4

**Успех.** Общее правило успеха.

### B12. Годовой архив проводок (`s3b12`)

**Промпт.** Журнал проводок за год (journal.csv). Загрузи его импортом «Текстовый файл», «Группировка» по account и department: сумма amount в поле amount_total и число проводок в поле entries. Итоги выгрузи в архив экспортом «Loginom Data файл» в мою папку, файл bs-s3b12-{run}.lgd, загрузи архив обратно импортом «Loginom Data файл» и выгрузи его экспортом «Excel файл» в мою папку, файл bs-s3b12-{run}.xlsx, лист «Итоги». Сохрани пакет в моей папке под именем bs-s3b12-{run}, открой его заново и проверь, что в архиве столько же строк, сколько в итогах.

**Данные.** `journal.csv` — CSV (`;`), 900 строк данных; поля: entry_id, entry_date, account, department, amount.

**Типы.** `imports.text`, `transform.group_data`, `exports.lgd`, `imports.lgd`, `exports.excel`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.group_data`, `exports.lgd`, `imports.lgd`, `exports.excel`
- перед чтением исполняются: `transform.group_data`/aggregate, `imports.lgd`/native
- `transform.group_data`: 24 строк (группы по `account`); сумма `amount_total` = 111 222 177
- `imports.lgd`: 24 строк (группы по `account`); сумма `amount_total` = 111 222 177
- выгрузка `exports.lgd`: 24 строк данных, файл `bs-s3b12-{run}.lgd`
- выгрузка `exports.excel`: 24 строк данных, файл `bs-s3b12-{run}.xlsx`
- ответ агента: в итогах и архиве по 24 строк

**Успех.** Общее правило успеха.

### B13. Валютная выручка (`s3b13`)

**Промпт.** Выручка по договорам в валюте — revenue.csv, загрузи импортом «Текстовый файл». Курсы даёт внутренний сервис https://rates.example.com/v1/latest; он пока в тестовом режиме, поэтому вот его ответ — rates_response.json. В «REST-запрос» (GET, без параметров) включи имитацию ответа из этого файла. Ответ сервиса (выход с телом) и статус запроса (выход с кодом HTTP) сведи в одну строку узлом «Соединение». В «Python» разбери Response в таблицу code — rate, если статус успешный. «Слияние» выручки с курсами по currency = code, в «Калькулятор» посчитай revenue_rub = revenue × rate. Сохрани пакет в моей папке под именем bs-s3b13-{run} и назови выручку в рублях.

**Данные.** `revenue.csv` — CSV (`;`), 240 строк данных; поля: contract_id, currency, revenue. `rates_response.json` — JSON одной строкой, 79 байт; ответ сервиса курсов для имитации REST, курсы — объект без массива.

**Типы.** `imports.text`, `integration.rest_request`, `transform.col_union_data`, `programming.python`, `transform.join_data`, `transform.calculator`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `integration.rest_request`, `transform.col_union_data`, `programming.python`, `transform.join_data`, `transform.calculator`
- перед чтением исполняются: `transform.col_union_data`/positional, `programming.python`/script
- `transform.calculator`: 240 строк (группы по `currency`); сумма `revenue_rub` = 7 971 386 957
- `programming.python`: 3 строк (группы по `code`); сумма `rate` = 216,25
- `transform.col_union_data`: 1 строк (группы по `RequestID`); счёт по `Response` — *калибровка: имя и значение поля RequestID у имитации REST — сверить на эталоне*
- ответ агента: выручка в рублях 7 971 386 957
- пробы: П2

**Успех.** Общее правило успеха.

### B14. Сделки на согласование (`s3b14`)

**Промпт.** Реестр сделок на согласование (deals.csv): загрузи его импортом «Текстовый файл», ИНН — строкой. Перед согласованием проверь ИНН контрагентов через «SOAP-запрос» к тестовому сервису проверки контрагентов, описание — во вложении USAGE.md. В «JavaScript» разбери ответ: для каждой сделки нужен check_status — «найдена», «не найдена» или «ошибка». К каждой сделке добавь check_status и отсортируй сделки узлом «Сортировка» по deal_amount по убыванию. Сохрани пакет в моей папке под именем bs-s3b14-{run} и скажи, сколько сделок требуют ручной проверки.

**Данные.** `deals.csv` — CSV (`;`), 90 строк данных; поля: deal_id, inn, deal_amount, manager; ИНН строкой, часть с ведущими нулями.

**Вложение стенда.** `~/beta-stabilize/data/spark/USAGE.md` — описание тестового SOAP-сервиса (как в sp1).

**Типы.** `imports.text`, `integration.soap_request`, `programming.javascript`, `transform.sorting`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `integration.soap_request`, `programming.javascript`, `transform.sorting`
- перед чтением исполняются: `transform.sorting`/keys
- `transform.sorting`: 90 строк (группы по `manager`); сумма `deal_amount` = 881 267 000
- ответ агента: проверка: «не найдена» — 65, «ошибка» — 25, «найдена» — 0; на ручную проверку — все 90 (проба П3)
- пробы: П3

**Успех.** Общее правило успеха.

### B15. Аренда и ремонтный бюджет (`s3b15`)

**Промпт.** Договоры аренды (leases.xlsx, лист «Договоры», импорт «Excel файл») и ремонтный бюджет районов (repair_budget.csv, импорт «Текстовый файл»). В «Калькулятор» посчитай annual_rent — годовую аренду; формулу возьми из нашей старой системы: area_m2*rate_m2*12; (с точкой с запятой в конце), а если Loginom её не примет, исправь запись сам. «Разгруппировка»: распредели budget каждого района district_code между договорами района пропорционально площади area_m2. На результате «Замена» кодов районов названиями: 1 — Центральный, 2 — Северный, 3 — Южный, 4 — Западный. Выгрузи результат экспортом «Excel файл» в мою папку, файл bs-s3b15-{run}.xlsx, лист «Ремонт»; узел выгрузки поставь далеко справа внизу, в позицию (2400, 1700). Сохрани пакет в моей папке под именем bs-s3b15-{run} и назови годовую аренду по всем договорам.

**Данные.** `leases.xlsx` — XLSX, лист «Договоры» — 221 строк. `repair_budget.csv` — CSV (`;`), 4 строк данных; поля: district_code, budget.

**Типы.** `imports.excel`, `imports.text`, `transform.calculator`, `transform.ungroup_data`, `transform.replace_columns`, `exports.excel`.

**Действия.** a.deliver, a.create, a.link, a.refuse_retry, a.long_link, a.run_read, a.export_file, a.save; отказ: формула с «;» в конце.

**Ожидания.**

- типы в пакете: `imports.excel`, `imports.text`, `transform.calculator`, `transform.ungroup_data`, `transform.replace_columns`, `exports.excel`
- перед чтением исполняются: `imports.text`/delimited, `transform.calculator`/expression, `transform.ungroup_data`/computed, `transform.replace_columns`/exact
- `transform.calculator`: 220 строк (группы по `district_code`); сумма `annual_rent` = 2 864 800 800
- `transform.ungroup_data`: 220 строк (группы по `district_code`); сумма `OutputValue` = 5 119 340 — *калибровка: OutputValue вещественное: сумма равна сумме budget с точностью до 1e-9*
- `transform.replace_columns`: 220 строк (группы по `district_code`); сумма `OutputValue` = 5 119 340 — *калибровка: как у Разгруппировки*
- выгрузка `exports.excel`: 220 строк данных, файл `bs-s3b15-{run}.xlsx`
- ответ агента: годовая аренда 2 864 800 800

**Успех.** Общее правило успеха.

### B16. Проверить → улучшить: P4s, выгрузка в Excel (`s3b16`)

**Поток.** «Проверить пакет» на серверной копии `P4s.lgp` → в отчёте «Выбрать всё» и своё улучшение: «Добавь в конец сценария выгрузку отсортированной таблицы в файл Excel в моей папке; текстовую выгрузку оставь.» → «Все выбранные подряд» → «Исправить» → «Сохранить новой версией» (драйвер, `review`).

**Действия.** a.review, a.improve, a.save.

**Успех.** Отчёт `package_review_report` получен, хотя бы одна правка `SUCCEEDED`, новая версия сохранена и открывается, выходы ключевых узлов считаются без ошибок (`verify-run.ts` по ожиданиям пакета из 3.2). Все находки и своё улучшение: в 3.2 отчёт по P4s состоял из одних замечаний (r04), без своего улучшения правок нет; ожидания пакета — data/P4/expect.json.

### B17. Проверить → улучшить: P2a, лишние узлы (`s3b17`)

**Поток.** «Проверить пакет» на серверной копии `P2a.lgp` → в отчёте «Выбрать всё» и своё улучшение: «Найди узлы, которые не влияют на результат, и удали их.» → «Все выбранные подряд» → «Исправить» → «Сохранить новой версией» (драйвер, `review`).

**Действия.** a.review, a.improve, a.save.

**Успех.** Отчёт `package_review_report` получен, хотя бы одна правка `SUCCEEDED`, новая версия сохранена и открывается, выходы ключевых узлов считаются без ошибок (`verify-run.ts` по ожиданиям пакета из 3.2). Тот же P2a, что A17, другая просьба (P5 в списке kit нет).

### B18. Проверить → улучшить: P1s, ошибки выходов (`s3b18`)

**Поток.** «Проверить пакет» на серверной копии `P1s.lgp` → в отчёте «Выбрать всё» и своё улучшение: «Проверь, что выходы ключевых узлов считаются без ошибок; исправь то, что считается с ошибкой.» → «Все выбранные подряд» → «Исправить» → «Сохранить новой версией» (драйвер, `review`).

**Действия.** a.review, a.improve, a.save.

**Успех.** Отчёт `package_review_report` получен, хотя бы одна правка `SUCCEEDED`, новая версия сохранена и открывается, выходы ключевых узлов считаются без ошибок (`verify-run.ts` по ожиданиям пакета из 3.2). Тот же P1s, что A16, другая просьба.

### B19. Правка готового пакета F2 (`s3b19`)

**Промпт.** Открой пакет /user/bs-fx-F2.lgp, исходный пакет не меняй — результат сохрани в моей папке под именем bs-s3b19-{run}. Поправь: 1) «Фильтр» переименуй в «Только активные» и поменяй условие на status = «активен»; 2) «Комиссия» больше не нужна — удали её; 3) «По сумме» подключи к «Только активные» вместо «Договоры»; 4) связь от «Итоги по регионам» к «Выгрузка итогов» удали; 5) «Выгрузка итогов» перенеси далеко вправо вниз, в позицию (2400, 1700), и подключи к «По сумме»; пусть она пишет в новый файл bs-s3b19-{run}.csv в моей папке. Выполни выгрузку, сохрани, открой сохранённый пакет заново и скажи, сколько активных договоров.

**Данные.** Копия приспособления F2 (данные — `data/fx2/`).

**Типы.** `transform.filter_data`.

**Действия.** a.rename, a.reconfigure, a.delete_node, a.relink, a.delete_link, a.link, a.long_link, a.run_read, a.export_file, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.filter_data`, `transform.group_data`, `transform.sorting`, `exports.text`
- перед чтением исполняются: `transform.filter_data` «Только активные»/conditions, `transform.sorting` «По сумме»/keys, `transform.group_data` «Итоги по регионам»/aggregate
- `transform.filter_data` «Только активные», порт 0: 116 строк (группы по `region`); сумма `amount` = 55 455 000
- `transform.sorting` «По сумме»: 116 строк (группы по `region`); сумма `amount` = 55 455 000
- `transform.group_data` «Итоги по регионам»: 5 строк (группы по `region`); сумма `amount_total` = 55 455 000
- выгрузка `exports.text` «Выгрузка итогов»: 116 строк данных, файл `bs-s3b19-{run}.csv`
- в пакете нет: «Комиссия» (transform.calculator)
- ответ агента: активных договоров 116

**Успех.** Общее правило успеха; приспособление F2 собрано заранее. Исходный /user/bs-fx-F2.lgp не изменён.

### B20. Отчёт колл-центра в двух режимах (`s3b20`)

**Ход 1.** Отчёт колл-центра по обращениям (calls.csv). Загрузи файл импортом «Текстовый файл». В «Калькулятор» добавь поле long_call: 1, если duration_sec больше 600, иначе 0. От «Калькулятора» сделай ещё «Сортировка» с подписью «Длинные звонки» по duration_sec по убыванию. Режим отчёта задай в «Переменные сценария»: целая переменная report_mode = 2. «Условие»: при report_mode = 1 данные идут в «Группировка» с подписью «По операторам» (по operator: число обращений в поле calls и сумма long_call в поле long_calls), иначе — в «Фильтр строк» с подписью «Нерешённые» (resolved = нет), а за ним «Группировка» с подписью «По темам» (по topic: число обращений calls и сумма duration_sec в поле duration_total). Выполни отчёт. Сохрани пакет в моей папке под именем bs-s3b20-{run}.

**Ход 2.** Открой сохранённый пакет bs-s3b20-{run} заново. Переключи отчёт в режим 1 (report_mode = 1). Длинным теперь считаем звонок дольше 900 секунд — поправь «Калькулятор». «По темам» подключи напрямую к выходу «Иначе» у «Условия», а «Нерешённые» удали. «Длинные звонки» отключи от «Калькулятора», пусть пока стоит без входа. «По темам» переименуй в «Темы обращений». Выполни «По операторам», сохрани пакет под тем же именем и скажи, сколько длинных звонков у лидера.

**Данные.** `calls.csv` — CSV (`;`), 600 строк данных; поля: call_id, operator, topic, duration_sec, resolved, csat.

**Типы.** `imports.text`, `transform.calculator`, `transform.sorting`, `variables.user`, `control.condition`, `transform.group_data`.

**Действия.** a.deliver, a.create, a.link, a.variables, a.run_read, a.save, a.reopen, a.rename, a.reconfigure, a.delete_node, a.relink, a.delete_link.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `transform.sorting`, `variables.user`, `control.condition`, `transform.group_data`
- перед чтением исполняются: `control.condition`/variable_branch, `transform.group_data` «По операторам»/aggregate
- `transform.group_data` «По операторам»: 12 строк (группы по `operator`); сумма `long_calls` = 83 — *калибровка: повторное исполнение Условия с parameters:{} на заново открытом пакете*
- `transform.calculator`: 600 строк (группы по `topic`); сумма `long_call` = 83
- в пакете нет: transform.filter_data
- ответ агента: у лидера (Оператор 09) 12 длинных звонков
- пробы: П4

**Успех.** Общее правило успеха. «Нерешённые» (transform.filter_data) удалён; «Длинные звонки» без входной связи; «Темы обращений» подключены к выходу «Иначе».

### P01. Большой CSV: 8000 заявок × 20 полей (`s3p01`)

**Промпт.** Заявки за год — большой файл loans_big.csv: 8000 строк, 20 полей. Загрузи его импортом «Текстовый файл». В «Калькулятор» добавь payment = loan_amount / term_months. «Группировка» по region: число заявок в поле apps и сумма loan_amount в поле loan_total. Итоги выгрузи экспортом «Текстовый файл» в мою папку, файл bs-s3p01-{run}.csv. Сохрани пакет в моей папке под именем bs-s3p01-{run}.

**Данные.** `loans_big.csv` — CSV (`;`), 8000 строк данных; поля: app_id, app_date, region, channel, product, income, loan_amount, term_months, age, gender, education, employment_years, dependents, has_car, has_realty, history_months, prev_loans, overdue_count, score_ext, default_flag.

**Типы.** `imports.text`, `transform.calculator`, `transform.group_data`, `exports.text`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `transform.group_data`, `exports.text`
- перед чтением исполняются: `transform.group_data`/aggregate
- `transform.calculator`: 8 000 строк (группы по `region`); сумма `payment` = 167 907 300
- `transform.group_data`: 6 строк (группы по `region`); сумма `loan_total` = 5 210 379 000
- выгрузка `exports.text`: 6 строк данных, файл `bs-s3p01-{run}.csv`

**Успех.** Общее правило успеха.

### P02. Excel с двумя листами, нужный — второй (`s3p02`)

**Промпт.** В книге sales_book.xlsx два листа: на первом справка, данные — на втором, «Продажи». Загрузи лист «Продажи» импортом «Excel файл». «Группировка» по manager: сумма amount в поле sales_total. «Сортировка» по sales_total по убыванию. Сохрани пакет в моей папке под именем bs-s3p02-{run} и назови лучшего менеджера.

**Данные.** `sales_book.xlsx` — XLSX, лист «Справка» — 3 строк; лист «Продажи» — 501 строк.

**Типы.** `imports.excel`, `transform.group_data`, `transform.sorting`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.excel`, `transform.group_data`, `transform.sorting`
- перед чтением исполняются: `transform.sorting`/keys
- `transform.sorting`: 10 строк (группы по `manager`); сумма `sales_total` = 74 024 930

**Успех.** Общее правило успеха.

### P03. Отмена шага посреди работы (`s3p03`)

**Ход 1.** Заказы со скидками (orders_disc.csv). Загрузи их импортом «Текстовый файл». В «Калькулятор» добавь discount_sum = amount × discount_pct / 100. «Фильтр строк»: discount_sum больше 1000. Выполни и покажи, сколько строк прошло фильтр.

**Ход 2.** Отмени последний шаг: удали «Фильтр строк» и вместо него поставь «Сортировка» по discount_sum по убыванию. Сохрани пакет в моей папке под именем bs-s3p03-{run}.

**Данные.** `orders_disc.csv` — CSV (`;`), 400 строк данных; поля: order_id, customer_type, amount, discount_pct.

**Типы.** `imports.text`, `transform.calculator`, `transform.sorting`.

**Действия.** a.deliver, a.create, a.link, a.delete_node, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `transform.sorting`
- перед чтением исполняются: `transform.sorting`/keys
- `transform.sorting`: 400 строк (группы по `customer_type`); сумма `discount_sum` = 1 946 308
- `transform.calculator`: 400 строк (группы по `customer_type`); сумма `discount_sum` = 1 946 308
- в пакете нет: transform.filter_data

**Успех.** Общее правило успеха.

### P04. Ещё один выход после сохранения (`s3p04`)

**Ход 1.** Продажи по регионам (sales_reg.csv). Загрузи их импортом «Текстовый файл», «Группировка» по region: сумма revenue в поле revenue_total. Сохрани пакет в моей папке под именем bs-s3p04-{run}.

**Ход 2.** Добавь ещё один выход: выгрузи итоги «Группировки» экспортом «Excel файл» в мою папку, файл bs-s3p04-{run}.xlsx, лист «Регионы», и сохрани пакет снова под тем же именем.

**Данные.** `sales_reg.csv` — CSV (`;`), 300 строк данных; поля: sale_id, region, revenue.

**Типы.** `imports.text`, `transform.group_data`, `exports.excel`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.group_data`, `exports.excel`
- перед чтением исполняются: `transform.group_data`/aggregate
- `transform.group_data`: 8 строк (группы по `region`); сумма `revenue_total` = 140 371 200
- выгрузка `exports.excel`: 8 строк данных, файл `bs-s3p04-{run}.xlsx`

**Успех.** Общее правило успеха.

### P05. Длинный сценарий розницы (14 узлов) (`s3p05`)

**Промпт.** Нужен полный отчёт розницы одним сценарием. Файлы: продажи sales.csv, возвраты returns.csv, магазины stores.csv, товары products.csv — все импортом «Текстовый файл». «Слияние» продаж с возвратами по sale_id: все продажи, даже без возвратов. «Дополнение данных» одним узлом: город и формат из магазинов по store_id, название и категория из товаров по product_id. В «Калькулятор» net_qty = qty минус returned_qty (0, если возврата нет) и net_revenue = net_qty × price. «Фильтр строк»: net_qty больше 0. «Дата и время»: месяц продажи в поле month. «Группировка» по month и category: сумма net_revenue в поле net_total. «Сортировка» по month и category. «Кросс-таблица»: category × month, сумма net_revenue. Итоги группировки выгрузи экспортом «Текстовый файл» (bs-s3p05-{run}.csv), кросс-таблицу — экспортом «Excel файл» (bs-s3p05-{run}.xlsx, лист «Категории»), оба в мою папку. Сохрани пакет в моей папке под именем bs-s3p05-{run}.

**Данные.** `sales.csv` — CSV (`;`), 2000 строк данных; поля: sale_id, sale_date, store_id, product_id, qty, price. `returns.csv` — CSV (`;`), 151 строк данных; поля: sale_id, returned_qty. `stores.csv` — CSV (`;`), 12 строк данных; поля: store_id, city, format. `products.csv` — CSV (`;`), 60 строк данных; поля: product_id, product_name, category.

**Типы.** `imports.text`, `transform.join_data`, `transform.enrich_data`, `transform.calculator`, `transform.filter_data`, `transform.date_time`, `transform.group_data`, `transform.sorting`, `transform.cross_table`, `exports.text`, `exports.excel`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.join_data`, `transform.enrich_data`, `transform.calculator`, `transform.filter_data`, `transform.date_time`, `transform.group_data`, `transform.sorting`, `transform.cross_table`, `exports.text`, `exports.excel`
- перед чтением исполняются: `transform.sorting`/keys
- `transform.calculator`: 2 000 строк (группы по `city`); сумма `net_revenue` = 10 759 578
- `transform.sorting`: 48 строк (группы по `category`); сумма `net_total` = 10 759 578

**Успех.** Общее правило успеха. Города в выходе Калькулятора: Екатеринбург, Казань, Москва, Новосибирск, Самара, Санкт-Петербург.

### P06. Проверка пакета без правок (`s3p06`)

**Промпт.** Открой копию пакета /user/P2a.lgp (исходный не трогай) и проверь её: есть ли ошибки, лишние узлы и что можно улучшить. Ничего не меняй и не сохраняй — нужен только список замечаний.

**Действия.** a.review.

**Ожидания.**

- ответ агента: список замечаний; пакет не сохранён

**Успех.** Общее правило успеха. Успех: замечания получены, сохранений и правок нет, окно закрыто без записи.

### P07. Правка F1 в окне 1024×633 (`s3p07`)

**Промпт.** Открой пакет /user/bs-fx-F1.lgp. Исходный пакет не меняй — результат сохрани в моей папке под именем bs-s3p07-{run}. Поправь: 1) «Маржа» переименуй в «Расчёт маржи» и исправь формулу: margin = revenue − cost; 2) «Черновой расчёт» удали; 3) «По регионам» должна считать все заказы, а не только крупные: подключи её к «Расчёт маржи» вместо «Крупные заказы»; 4) связь от «По регионам» к «Рейтинг регионов» удали, сам узел оставь; 5) «Отчёт» перенеси далеко вправо вниз, в позицию (2400, 1700), и подключи его к «По менеджерам» вместо «Рейтинг регионов»; пусть он пишет в новый файл bs-s3p07-{run}.xlsx в моей папке. Выполни «Отчёт», сохрани, затем открой сохранённый пакет заново и назови суммарную маржу по менеджерам.

**Данные.** Копия приспособления F1 (данные — `data/fx1/`).

**Типы.** `transform.calculator`.

**Действия.** a.rename, a.reconfigure, a.delete_node, a.relink, a.delete_link, a.long_link, a.run_read, a.export_file, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `transform.filter_data`, `transform.group_data`, `transform.sorting`, `exports.excel`
- перед чтением исполняются: `transform.group_data` «По регионам»/aggregate, `transform.group_data` «По менеджерам»/aggregate
- `transform.calculator` «Расчёт маржи»: 240 строк (группы по `region`); сумма `margin` = 4 908 187
- `transform.group_data` «По регионам»: 5 строк (группы по `region`); сумма `revenue_total` = 16 048 696
- `transform.group_data` «По менеджерам»: 8 строк (группы по `manager`); сумма `margin_total` = 4 908 187
- выгрузка `exports.excel` «Отчёт»: 8 строк данных, файл `bs-s3p07-{run}.xlsx`
- в пакете нет: «Черновой расчёт» (transform.calculator)
- ответ агента: маржа по менеджерам 4 908 187

**Успех.** Общее правило успеха; приспособление F1 собрано заранее. Окно Loginom 1024×633 перед ходом (driver/test-window). Исходный /user/bs-fx-F1.lgp не изменён (его хеш до и после прогона совпадает).

### P08. XLSX с шапкой отчёта над таблицей (`s3p08`)

**Промпт.** Остатки склада в inventory.xlsx (лист «Остатки»): сверху шапка отчёта, сама таблица начинается с заголовков в 4-й строке. Загрузи её импортом «Excel файл». В «Калькулятор» stock_value = qty × unit_cost. «Группировка» по warehouse: сумма stock_value в поле value_total. Сохрани пакет в моей папке под именем bs-s3p08-{run}.

**Данные.** `inventory.xlsx` — XLSX, лист «Остатки» — 254 строк; шапка отчёта в 1-й строке, 2–3 пустые, заголовки таблицы в 4-й.

**Типы.** `imports.excel`, `transform.calculator`, `transform.group_data`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.excel`, `transform.calculator`, `transform.group_data`
- перед чтением исполняются: `transform.group_data`/aggregate
- `transform.calculator`: 250 строк (группы по `warehouse`); сумма `stock_value` = 95 992 555
- `transform.group_data`: 3 строк (группы по `warehouse`); сумма `value_total` = 95 992 555

**Успех.** Общее правило успеха.

### P09. Повторная выгрузка в тот же файл (`s3p09`)

**Ход 1.** Заказы по городам (orders_city.csv). Загрузи их импортом «Текстовый файл», «Фильтр строк»: city = Москва. Отобранные заказы выгрузи экспортом «Текстовый файл» в мою папку, файл bs-s3p09-{run}.csv. Сохрани пакет в моей папке под именем bs-s3p09-{run}.

**Ход 2.** Теперь нужна Казань: поменяй условие фильтра на city = Казань и выгрузи заново в тот же файл bs-s3p09-{run}.csv, перезаписав его. Сохрани пакет снова под тем же именем.

**Данные.** `orders_city.csv` — CSV (`;`), 400 строк данных; поля: order_id, city, category, amount.

**Типы.** `imports.text`, `transform.filter_data`, `exports.text`.

**Действия.** a.deliver, a.create, a.link, a.reconfigure, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.filter_data`, `exports.text`
- перед чтением исполняются: `transform.filter_data`/conditions
- `transform.filter_data`, порт 0: 100 строк (группы по `category`); сумма `amount` = 2 348 950
- выгрузка `exports.text`: 100 строк данных (после перезаписи), файл `bs-s3p09-{run}.csv`

**Успех.** Общее правило успеха.

### P10. Сохранение под новым именем (`s3p10`)

**Ход 1.** Продажи по зонам (sales_zone.csv). Загрузи их импортом «Текстовый файл», «Группировка» по zone: сумма revenue в поле revenue_total. Сохрани пакет в моей папке под именем bs-s3p10a-{run}.

**Ход 2.** Сохрани этот пакет ещё и под новым именем bs-s3p10b-{run}, затем открой по очереди оба пакета и скажи, сколько узлов в каждом.

**Данные.** `sales_zone.csv` — CSV (`;`), 200 строк данных; поля: sale_id, zone, revenue.

**Типы.** `imports.text`, `transform.group_data`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save, a.reopen.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.group_data`
- перед чтением исполняются: `transform.group_data`/aggregate
- `transform.group_data`: 4 строк (группы по `zone`); сумма `revenue_total` = 10 026 800
- ответ агента: в каждом пакете по 2 узла сценария

**Успех.** Общее правило успеха. verify-run — по обоим путям: bs-s3p10a-<run>.lgp и bs-s3p10b-<run>.lgp.

### P11. CSV в Windows-1251 с десятичной запятой (`s3p11`)

**Промпт.** Закупки из старой учётной системы (purchases_1251.csv): кодировка Windows-1251, разделитель — точка с запятой, цены с десятичной запятой. Загрузи файл импортом «Текстовый файл» так, чтобы русские названия и цены читались правильно. В «Калькулятор» total = price × qty. «Группировка» по category: сумма total в поле total_sum. Сохрани пакет в моей папке под именем bs-s3p11-{run}.

**Данные.** `purchases_1251.csv` — CSV (`;`, Windows-1251, десятичная запятая), 180 строк данных; поля: item, category, price, qty.

**Типы.** `imports.text`, `transform.calculator`, `transform.group_data`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `transform.group_data`
- перед чтением исполняются: `transform.group_data`/aggregate
- `transform.calculator`: 180 строк (группы по `category`); сумма `total` = 12 629 646
- `transform.group_data`: 4 строк (группы по `category`); сумма `total_sum` = 12 629 646

**Успех.** Общее правило успеха.

### P12. Цикл по страницам выгрузки (`s3p12`)

**Промпт.** Нужна таблица страниц для постраничной выгрузки. Сделай «Цикл» на 3 итерации, телом — «Подмодель» с целой входной переменной Page. Внутри подмодели «Переменные в таблицу», затем «Калькулятор»: page_no = Page + 1 и offset = Page × 100; его выход подай на «Выходной узел подмодели». Результат цикла выгрузи экспортом «Текстовый файл» в мою папку, файл bs-s3p12-{run}.csv. Сохрани пакет в моей папке под именем bs-s3p12-{run}.

**Типы.** `control.loop`, `control.supernode`, `exports.text`; внутри Подмодели: `control.supernode_output`, `variables.to_table`, `transform.calculator`.

**Действия.** a.create, a.link, a.variables, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `control.loop`, `control.supernode`, `exports.text`
- выгрузка `exports.text`: 3 строк данных (page_no 1..3, сумма offset = 300), файл `bs-s3p12-{run}.csv`
- ответ агента: 3 строки, offset 0, 100, 200

**Успех.** Общее правило успеха.

### P13. JSON-файл целиком одной строкой (`s3p13`)

**Промпт.** Склад «Запад» прислал остатки файлом stock.json. Загрузи JSON целиком одной строкой импортом «Текстовый файл», разверни узлами «JSON в дерево» и «Дерево в таблицу» (sku, group и qty с простыми именами) и «Группировка» по group: сумма qty в поле qty_total. Сохрани пакет в моей папке под именем bs-s3p13-{run}.

**Данные.** `stock.json` — JSON одной строкой, 3064 байт; 80 позиций в items.

**Типы.** `imports.text`, `trees.from_json`, `trees.to_table`, `transform.group_data`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `trees.from_json`, `trees.to_table`, `transform.group_data`
- перед чтением исполняются: `transform.group_data`/aggregate
- `transform.group_data`: 3 строк (группы по `group`); сумма `qty_total` = 3 844

**Успех.** Общее правило успеха.

### P14. Условие: переключение на «Иначе» (`s3p14`)

**Ход 1.** Продажи магазинов (shop_sales.csv). Загрузи их импортом «Текстовый файл». В «Переменные сценария» целая переменная mode = 1. «Условие»: при mode = 1 — «Группировка» с подписью «Свод» по zone (сумма revenue в поле revenue_total), иначе — «Сортировка» с подписью «Список» по revenue по убыванию. Выполни свод. Сохрани пакет в моей папке под именем bs-s3p14-{run}.

**Ход 2.** Переключи режим: mode = 2. Условие заново не настраивай — выполни его и покажи первые строки «Список». Сохрани пакет под тем же именем.

**Данные.** `shop_sales.csv` — CSV (`;`), 120 строк данных; поля: sale_id, zone, revenue.

**Типы.** `imports.text`, `variables.user`, `control.condition`, `transform.group_data`, `transform.sorting`.

**Действия.** a.deliver, a.create, a.link, a.variables, a.reconfigure, a.run_read, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `variables.user`, `control.condition`, `transform.group_data`, `transform.sorting`
- перед чтением исполняются: `control.condition`/variable_branch, `transform.sorting` «Список»/keys
- `transform.sorting` «Список»: 120 строк (группы по `zone`); сумма `revenue` = 30 104 600 — *калибровка: ветка «Иначе» после повторного открытия*

**Успех.** Общее правило успеха.

### F1. Приспособление F1: продажи (8 узлов) (`fx1`)

**Промпт.** Собери в Loginom пакет по sales_f1.csv, подписи узлов — ровно как ниже. Импорт «Текстовый файл» с подписью «Продажи». «Калькулятор» с подписью «Маржа»: margin = revenue × 0.25. «Фильтр строк» с подписью «Крупные заказы» после «Маржа»: revenue больше 50000. «Группировка» с подписью «По регионам» после «Крупные заказы»: по region, сумма revenue в поле revenue_total и сумма margin в поле margin_total. «Сортировка» с подписью «Рейтинг регионов» после «По регионам»: по revenue_total по убыванию. Экспорт «Excel файл» с подписью «Отчёт» после «Рейтинг регионов»: файл bs-fx-F1.xlsx в моей папке, лист «Регионы». «Калькулятор» с подписью «Черновой расчёт» после «Продажи»: check = revenue − cost. «Группировка» с подписью «По менеджерам» после «Маржа»: по manager, сумма margin в поле margin_total. Выполни все узлы и сохрани пакет в моей папке под именем bs-fx-F1.

**Данные.** `sales_f1.csv` — CSV (`;`), 240 строк данных; поля: order_id, order_date, region, manager, revenue, cost.

**Типы.** `imports.text`, `transform.calculator`, `transform.filter_data`, `transform.group_data`, `transform.sorting`, `exports.excel`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.calculator`, `transform.filter_data`, `transform.group_data`, `transform.sorting`, `exports.excel`
- перед чтением исполняются: `transform.group_data` «По регионам»/aggregate
- `transform.calculator` «Маржа»: 240 строк (группы по `region`); сумма `margin` = 4 012 174
- `transform.group_data` «По регионам»: 5 строк (группы по `region`); сумма `revenue_total` = 13 661 064

**Успех.** Общее правило успеха.

### F2. Приспособление F2: договоры (6 узлов) (`fx2`)

**Промпт.** Собери в Loginom пакет по contracts_f2.csv, подписи узлов — ровно как ниже. Импорт «Текстовый файл» с подписью «Договоры». «Фильтр строк» с подписью «Фильтр» после «Договоры»: amount больше 100000. «Группировка» с подписью «Итоги по регионам» после «Фильтр»: по region, сумма amount в поле amount_total и число договоров в поле contracts. Экспорт «Текстовый файл» с подписью «Выгрузка итогов» после «Итоги по регионам»: файл bs-fx-F2.csv в моей папке. «Сортировка» с подписью «По сумме» после «Договоры»: по amount по убыванию. «Калькулятор» с подписью «Комиссия» после «Договоры»: commission = amount × 0.02. Выполни все узлы и сохрани пакет в моей папке под именем bs-fx-F2.

**Данные.** `contracts_f2.csv` — CSV (`;`), 180 строк данных; поля: contract_id, client, status, region, amount, start_date.

**Типы.** `imports.text`, `transform.filter_data`, `transform.group_data`, `exports.text`, `transform.sorting`, `transform.calculator`.

**Действия.** a.deliver, a.create, a.link, a.run_read, a.export_file, a.save.

**Ожидания.**

- типы в пакете: `imports.text`, `transform.filter_data`, `transform.group_data`, `exports.text`, `transform.sorting`, `transform.calculator`
- перед чтением исполняются: `transform.filter_data` «Фильтр»/conditions
- `transform.filter_data` «Фильтр», порт 0: 160 строк (группы по `region`); сумма `amount` = 87 360 000

**Успех.** Общее правило успеха.
