# Экспорт в Deductor Warehouse · Этап 0

## Наблюдения на стенде

Loginom Studio 7.4.2 Enterprise, интерфейс ru-RU, режим `testable=true`. В отдельном узле «Импорт → База данных» со штатным подключением Firebird выполнены только SQL-предпросмотры. Запрос `RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION')` вернул `2.5.9`. Имя сервера Firebird из закрытого конфига разрешалось на стороне Studio. Из рабочей среды имя не разрешалось, поэтому все снимки сняты SQL-предпросмотром, независимым от узла экспорта.

`TDDWENTITY` вернул `ENTITYID=4`, `NAME=PRODUCT_EXPORT`, `DISPLAYNAME=ProductExport`. Каталог `RDB$RELATION_FIELDS` / `RDB$FIELDS` и `RDB$RELATION_CONSTRAINTS` / `RDB$INDEX_SEGMENTS` показал:

| Столбец | Тип (код/подтип) | Ограничение |
| --- | --- | --- |
| `ID` | `NUMERIC(15,0)` (16/1) | Первичный ключ, NOT NULL |
| `CHANGELOGID` | `NUMERIC(15,0)` (16/1) | Допускает NULL |
| `PRODUCT_EXPORT` | `VARCHAR(100)` (37/0) | UNIQUE, NOT NULL, бизнес-ключ измерения |
| `AMOUNT` | `INTEGER` (8/0) | Допускает NULL, атрибут Amount |

### Палитра и порты

Узел `component.exports.Warehouse` добавляется переносом листа `ModelForm;colVendors_Компоненты>Экспорт>Deductor_Warehouse;TreeText` на канву. В `FDiagram.FNodes.FCollection` наблюдался `FIconCls=bg-vendor-icon-ddwexport`. Полная входная коллекция `FPorts[0].FCollection` содержит два порта. Выходная `FPorts[1].FCollection` пуста.

| Индекс | `FDisplayName` | Суффикс `data-tid` |
| --- | --- | --- |
| 0 | Подключение | `Input_Connection-0` |
| 1 | Источник данных | `Input_Data-1` |

Выходных портов и порта переменных нет. Вход 0 соединяется с `Output_Connection-0` узла-ссылки на карточку Deductor Warehouse [Firebird], вход 1 с `Output_Data-0` текстового импорта. Проверять оба конца линии: перекрытие порта другим узлом на канве срывало жест без сообщения. Автоматическая метка экспорта после «Готово» меняется на `ProductExport`.

### 1. Настройка входных столбцов

Префикс активной вкладки имеет форму `MF;TF-n;`. Ниже идентификаторы мастера приведены относительно `WizrdMCF;`.

`TuneDataSourceInputPortWizard` — `Ext.panel.Panel`. Внутри `LinkGrid` (`bg.ext.LinkGrid`) и `grdTargetColumns` (`Ext.grid.Panel`, `Ext.data.Store`, записи `bg.wizards.columns.MappingModel`). Значимые поля записи: `Index`, `ID`, `Name`, `DisplayName`, `DataType`, `DataKind`, `UsageType`, `Broken`, `ReverseBroken`, `Required`, `SourceDisplayName`, `SourceDataType`, `ConnectedRecord`. Видны ячейки `colSourceDisplayName_*`, `colDisplayName_*`, `colName_*`, `colDataKind_*`, `colUsageType_*`, `colTargetDelete_*` и команды `btnAddMappingColumn`, `btnCloneMappingColumn`, `btnEditMappingColumn`, `btnMoveMappingColumnUp/Down`, `btnSyncThroughColumns`, `btnAutoSyncThroughColumns`.

Шаг открылся без входной таблицы и при смене источника с потерянными связями. После подключения настроенного `imports.text` мастер мог открываться сразу на `DWObjectWizard` с недоступной кнопкой «Назад». CSV требует явно выбрать запятую в мастере импорта, где исходным разделителем была точка с запятой.

На связанном входе 1 контекстное меню `mn;mniConfigurePort` открывает самостоятельный `TuneDataSourceMappingWizard` с теми же командами перестановки. Выбор `colName_Amount`, `btnMoveMappingColumnUp` и «Готово» поменяли порядок на Amount, ProductKey. При повторном чтении мастера связи сохранили смысл: `PRODUCT_EXPORT → ProductKey (1)`, `AMOUNT → Amount (0)`.

### 2. Выбор объекта хранилища данных

`DWObjectWizard` — `Ext.form.Panel`. `edtConnection` — `Ext.form.field.Text` только для чтения, `btnConnect` — `Ext.button.Button`, дерево `trpObjectsTree` — `Ext.tree.Panel`, фильтр `edtObjectsFilter` — `Ext.form.field.Text`. Привязка определяется ребром канвы. При пустом входе поле показывает «Нет подключения», кнопка «Активировать» недоступна. При связанной неактивной карточке «Активировать» доступна, по загрузке дерева кнопка показывает «Активировано» и недоступна.

Наблюдавшиеся ключи дерева:

| `data-tid` относительно `DWObjectWizard;` | Метка |
| --- | --- |
| `colTree_0>1>PRODUCT_EXPORT;TreeText` | ProductExport |
| `colTree_0>1>PRODUCT;TreeText` | Product |
| `colTree_0>0>SALES;TreeText` | Sales |

После выбора сверялись поле `Name` записи дерева и её `text`. После cold-open сохранённые связи могли читаться на следующем шаге при корне «Корень» и неактивном подключении. После активации и явного выбора объекта появилось полное дерево `ProductExport`.

### 3. Экспорт в хранилище данных

`DWExportWizard` — `Ext.panel.Panel`. Слева `grdFields` (`Ext.grid.Panel`), `grdFields;tbl`, `txtFilterField`, ячейки `colField_ProductKey`, `colField_Amount`. Стор `Ext.data.Store`, модель `bg.exports.dwh.ColumnModel`, поля `Index`, `Name`, `DisplayName`, `DataType`, `$self`, `LinkedRecord`. Исходные типы в проверенной паре: 5 для ProductKey и 4 для Amount.

Справа `trpMDFields` (`Ext.tree.Panel`), `trpMDFields;tree`, `txtFilterMDNode`, колонки `colMDNode` и `colMDType`. Стор `Ext.data.TreeStore`, модель `bg.exports.dwh.DWExportNode`, поля `Name`, `text`, `DataType`, `MDGroupType`, `FuncAggregate`, `DeleteFlag`, `DeleteBetween`, `DeleteMode`, `Self` и `LinkedRecord`. `pnlMiddle;draw` рисует связи.

| Целевая запись | `Name` | `DataType` / `MDGroupType` | Наблюдавшийся `data-tid` листа |
| --- | --- | --- | --- |
| Ключ ProductExport | `PRODUCT_EXPORT` | 5 / 1 | `colMDNode_0>PRODUCT_EXPORT;TreeText`, также `colMDNode_0>PRODUCT_EXPORT-0;TreeText` после возврата и выбора |
| Атрибут Amount | `AMOUNT` | 4 / 6 | `colMDNode_0>AMOUNT-1;TreeText`, также вариант без `-1` при незагруженном каталоге |

Ручная связь создаётся переносом ячейки `colField_*` на текст целевого листа. Для чтения проверяется `target.data.LinkedRecord.data.Name` и текущий `Index`. У корня и листа ключа одинаковая метка. Использовать `Name` записи листа и её текущий DOM, поскольку позиционные суффиксы меняются. Редактора списка для назначения полей не наблюдалось. `btnClearLinks` («Удалить все связи») требует подтверждения «Удалить». `btnAutoLinkAll` («Связать все автоматически») видна. Для измерения колонки режимов удаления и агрегации скрыты.

В режиме процесса Sales проверены только контролы. В дереве видны `S_PRODUCT`, `S_DATE`, `AMOUNT`. Двойной щелчок по `colDeleteMode_0>S_PRODUCT` открыл combobox `trpMDFields;tree;celleditor-1;cbx` с вариантами «не удалять» и «в списке». Двойной щелчок по `colAggregation_0>AMOUNT` открыл `trpMDFields;tree;celleditor;cbx`; в списке были «Сумма» (исходное значение), «Минимум», «Максимум», «Первый», «Последний» и другие агрегаты. `btnAutoLinkAll` и `btnClearLinks` находятся в `tlbLinkGrid`. Оба редактора закрыты без выбора. Выполнение для Sales и других объектов не запускалось.

### 4. Описание узла и эффект выполнения

`DoneWizard` — `Ext.form.Panel`. Метка задаётся через `cbxNodeTitleMode` (`Ext.form.field.ComboBox`) и `edtDisplayName` (`Ext.form.field.Text`), комментарий через `MarkdownEditor;txtEdit` (`Ext.form.field.TextArea`). `btnDone` («Готово») и `btnExecute` («Выполнить») — `Ext.button.Button` на корне мастера. Для пробной записи выбран `PRODUCT_EXPORT`, прочитаны обе ручные связи и один раз нажат `btnExecute`.

| Момент SQL-снимка | Строки `KEY\|VALUE` по ключу | `TDDWCHANGELOG`, `ENTITYID=4` |
| --- | --- | --- |
| До настройки | `A\|10`, `B\|20` | `writes\|0` |
| После `btnDone` | `A\|10`, `B\|20` | `writes\|0` |
| После одного `btnExecute` | `A\|5`, `B\|20`, `C\|7` | `writes\|1` |
| После открытия сохранённого пакета в новом контексте браузера и новом входе | `A\|5`, `B\|20`, `C\|7` | `writes\|1` |
| После проверок ошибок и смены источника | `A\|5`, `B\|20`, `C\|7` | `writes\|1` |

Строки CSV были `A,15`, `A,5`, `C,7` в этом порядке. Наблюдаемая политика дубликатов этой загрузки — `last_write_wins`. Один экспорт дал прирост счётчика `+1`. При cold-open экспорт не выполнялся. `PRODUCT_EXPORT` изменена. Перед следующей приёмкой оркестратору требуется восстановить БД из эталонной копии. Временный пакет закрыт, пакет и CSV удалены с проверкой списка после обновления, выполнен выход до формы входа (`package_closed=true`, `logged_out=true`).

### Отказы и смена источника

| Проверка | Наблюдение |
| --- | --- |
| Пустой порт подключения | `edtConnection` показывает «Нет подключения», `btnConnect` недоступна. |
| Отмена запроса пароля | Включение запроса в карточке и нажатие `DBLoginPromptForm;btnCancel` дали «Ошибка» в `edtConnection`. `btnError` мастера не появился, `btnConnect` вернулась в состояние «Активировать». |
| Несопоставленный ключ | После очистки связей `btnNext` оставляет шаг 3 открытым. `btnError` → `MessagesView`: «Для измерения "ProductExport" не указано поле из источника данных.» |
| Несовместимый тип | Перенос строкового ProductKey на числовой Amount после очистки связей не создал `LinkedRecord`. Текст ошибки при самом жесте не появился. В этой последовательности закрытие мастера после подтверждения дало `Cannot read properties of null (reading 'id')`, повторный выход из мастера дал `Cannot read properties of null (reading 'cancel')`. Возврат к форме входа после выхода без сохранения и обновления страницы восстановил доступ к сохранённому пакету. |
| Замена источника | Перенос выхода БД-импорта на `Input_Data-1` заменил ребро CSV без запроса. Шаг 1 сохранил имена ProductKey и Amount, но `ConnectedRecord` отсутствовал. При «Далее» появилось «Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить?». Проверка остановлена на «Отмена». |
| NULL | SQL-предпросмотр контрольного источника показал Amount=`99`, ProductKey=`<null>`. После замены входа наблюдался описанный отказ по потерянным связям. Ошибка выполнения экспорта с NULL и её текст остаются непроверенными: выполнение могло дать вторую запись. |

Первый быстрый переход в файловое хранилище после нового входа дал `Cannot read properties of null (reading 'NodeIndex')`. После закрытия сообщения и повторного открытия хранилище показало нужный пакет. Это наблюдение UI, успешный cold-open подтверждён последующим SQL-снимком.

## Контракт этапа 1 · предложение

- Поддержать `exports.warehouse` в режиме Firebird dimension с явным источником таблицы, GUID существующего подключения, стабильным именем целевого объекта и ручными связями. Для среза приёмки цель `PRODUCT_EXPORT`, ключ `PRODUCT_EXPORT`, атрибут `AMOUNT`. Успешная активация и одноимённая метка сами по себе не подтверждают выбранный объект.
- До изменения графа проверять тип порта, режим, источник, допустимость полей и типы связей. Отклонять процессы, автосвязь, управление удалением и агрегацией. После смены входа перечитывать связи по именам и текущим записям. Политика диагностики NULL на уровне данных требует отдельной проверки без риска повторной записи.
- `finish: done` применяет настройки. `finish: execute` разрешает одну внешнюю запись. Readback должен содержать проверенные идентификаторы источника/объекта, связи и результат действия. Холодное открытие и восстановление результата не запускают экспорт. При неподтверждённом результате исполнения нужен внешний аудит перед любым повтором.
- Переиспользовать выбор карточки и ссылки из `imports-warehouse-connection.mjs`. Обобщить только проверки владельца целевого порта, где сейчас зафиксирован `bg-vendor-icon-ddwimport`. Сохранить строгую identity карточки и проверку обоих концов ребра. Режимы импорта и экспортные операции используют собственные процедуры мастера.
- Добавить обработчик и его подключение в `node-contracts.mjs` / `node-contracts.d.ts`, `node-api.mjs`, `node-support.mjs`, `node-result-schema.mjs` и `user-results.mjs` по необходимости результата. Покрыть новый узел адресными тестами и справочником `references/nodes/exports.warehouse.md`. В базе `exports-warehouse-guards.test.mjs` уже проверяет отсутствие выходного чтения и запрет повтора после release. `DW-WRITE-AUDIT` уже принимает блок `external_effects`, ведёт автоматические снимки и сверяет прирост счётчика с числом выполнений. Изменения в `studio-ops/*` и оснастке аудита для этого среза не требуются.

### SQL для приватного `external_audit`

`query`

```sql
SET HEADING OFF;
SELECT TRIM(PRODUCT_EXPORT) || '|' || CAST(AMOUNT AS VARCHAR(20)) AS KV
FROM PRODUCT_EXPORT
ORDER BY PRODUCT_EXPORT;
```

`write_count_query`

```sql
SET HEADING OFF;
SELECT 'writes|' || CAST(COUNT(*) AS VARCHAR(20)) AS KV
FROM TDDWCHANGELOG
WHERE ENTITYID = 4;
```

Проекции проверены в SQL-предпросмотре Firebird 2.5.9. `parseIsqlKeyValueRows` ожидает одну пару на строку. Снимок счётчика содержит одну пару с целочисленным значением, а `run-check.py` сравнивает разность снимков до и после. Прямой вызов `isql` из этой среды недоступен. `acceptance/oracle.py --check` пересчитывает эффект из исходных строк и CSV без Studio и библиотек runtime. Модельный сценарий получает только `task.md` и CSV.
