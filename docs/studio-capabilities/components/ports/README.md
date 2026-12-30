# Порты и сопоставление полей

[Действия](actions.md) · [Технические наблюдения](technical.md) · [Карта](../../map.md)

## Версии и область

- **Studio** — русская Loginom Studio `7.4.2 Enterprise` (`ExtJS 5.1.2.748`), Linux, `ru-RU`, `?testable=true`, роль `Designer + Viewer + AllowPublish`.
- **Справка** — `ff17297f1c2ee967fbff1ca790cf6b0876c3b06b`.
- **Корпус** — `detailed-test-cases`, `67022a473fa2c6389333200bcb4a8aa19e7caa84`.
- **Код проекта** — `origin/studio-capabilities`, `885f42c1a5646e586365eee998c0cb90c769fbbf` (база карты `d7a9ed9ae1c34b95cc1a9f869a91ddb1679b8e31`).
- **Журнал наблюдений** — `journal.md` (включая независимые живые наблюдения `E8006`, `E8008`, `E8009`, `E8010`, `E8012`), SHA-256 `f59ef3e4248ee5414ed91344eaa555a29db81dcc6670fa7cde657f6715da1830`.
- **Факты DOM / ExtJS** — `dom-facts.md`, SHA-256 `241c90917154a96567dfc53bc3cfdd1cdc9a317950598261d59f6a0eefebdce8`.

Компонент `ports` охватывает порты сценария (Таблица, Переменные, Дерево данных, Подключение, динамическое добавление, служебные порты порядка, наследования, ссылок и управляющих переменных), контекстное меню и метки портов, ручные связи и автосвязывание, мастера сопоставления таблиц, переменных и дерева данных (режимы `Таблица` и `Связи`, матрица типов `6×6`, буфер обмена TSV, автосинхронизация, исключённые поля и `ReformColumns`, загрузка XSD/JSON и рекурсия), отмену, сохранность в `.lgp`, каскадные последствия, ошибки, границы публикации и права.

**Смежные разделы карты:** [Поле сценария](../scenario-canvas/README.md) (размещение узлов, `Output_Add` / `SCNC-80`), [Переменные](../variables/README.md) (редакторы параметров и области переменных), [Веб-сервисы и Интегратор](../web-services/README.md) (публикация подмодели и вход внутреннего выходного узла), [Модификаторы доступа](../access-modifiers/README.md) (владеет сценарием определения производного компонента: создание, уровни видимости, разрешения на экземпляры, восстановление и удаление через `ConfigureDerivedVendorForm` / `dock_derived_component`; `ports` владеет эффектами на стороне порта — защитой унаследованной схемы, независимостью переопределений клона, затронутыми потребителями и их восстановлением, см. `PORTS-109`, `PORTS-150`, `PORTS-209`), [Пакеты, модули и ссылки](../packages-modules/README.md) (контейнер подмодели).

## Вне рамок компонента

- Привязка к сетке 8 px, каскадный сдвиг создания узла `(+20, +10)`, автоупорядочение графа и базовое размещение узлов на холсте (покрыты в карте [`scenario-canvas`](../scenario-canvas/README.md)).
- Редакторы значений параметров и областей переменных вне интерфейса портов (покрыты в карте [`variables`](../variables/README.md)).
- Внутренний микрошум hover-подсказок (`GridOverflowTooltip`), косметическое выравнивание, пиксельные размеры окон и полос прокрутки.
- Закрытие заблокированного пакета (`PackageNodeClose`), навигация к `HomePage`, команды встроенного режима `EMBEDDED` и стандартные рендеры чужих мастеров (`packages-modules`, `workspace-tabs`).
- Компонент `Выполнение программы` отсутствует в палитре данного Linux-стенда.

## Сводка

| Компонент | Строк | Studio П/Пр/З/Н | Цель Т/Д/И/Р | Агент П/К/Ч/Пб/Н |
| --- | --- | --- | --- | --- |
| ports | 213 | 133/4/76/0 | 213/0/0/0 | 0/6/54/71/82 |

**Studio** — подтверждено (`П`), противоречие (`Пр`), заблокировано (`З`), не исследовано (`Н`). **Цель** — требуется (`Т`), покрывается другим способом (`Д`), не требуется (`И`), требует решения (`Р`). **Агент** — подтверждено испытанием (`П`), реализовано по коду (`К`), частично (`Ч`), подтверждённый пробел (`Пб`), не установлено (`Н`). Ключи `T`/`S` уникальны на графах ниже; подробнее — в описании формата карты.

## Матрица 15 направлений

| № | Состояние | Действия | Пояснение |
| --- | --- | --- | --- |
| 01 | Частично | PORTS-01–PORTS-02, PORTS-05, PORTS-09, PORTS-13–PORTS-19, PORTS-39, PORTS-42–PORTS-43, PORTS-48, PORTS-51–PORTS-52, PORTS-54–PORTS-56, PORTS-58–PORTS-59, PORTS-72–PORTS-73, PORTS-75, PORTS-77, PORTS-82–PORTS-83, PORTS-88, PORTS-96–PORTS-98, PORTS-105–PORTS-106, PORTS-116, PORTS-134–PORTS-135, PORTS-137, PORTS-158, PORTS-160, PORTS-165–PORTS-166, PORTS-169, PORTS-175, PORTS-189–PORTS-190 | Доступность. Причина — не проверены `PORTS-02`, `PORTS-05`, `PORTS-19`, `PORTS-51`, `PORTS-54`, `PORTS-58`, `PORTS-137`, `PORTS-160`, `PORTS-165`–`PORTS-166`, `PORTS-169`, `PORTS-175`, `PORTS-189`–`PORTS-190` (порт Undefined, активные порты, управляющие узлы, `Отображать все порты`, страницы семейств, подмодель дерева, роль `Viewer`, меню активного выхода и подключения, `Output_Add`, владелец необязательного подключения, точки копирования переменных). Продолжить — подготовить фикстуры, активировать источники вне мастера, раскрыть дерево навигации и выдать учётку `Viewer`. |
| 02 | Частично | PORTS-28, PORTS-30–PORTS-31, PORTS-36–PORTS-37, PORTS-44, PORTS-48, PORTS-62, PORTS-73–PORTS-74, PORTS-76–PORTS-77, PORTS-89, PORTS-94, PORTS-96–PORTS-98, PORTS-107, PORTS-117, PORTS-120, PORTS-130, PORTS-132–PORTS-135, PORTS-169, PORTS-171, PORTS-182, PORTS-202 | Создание. Причина — не завершены `PORTS-44`, `PORTS-169`, `PORTS-171`, `PORTS-182`, `PORTS-202` (табличный вход подмодели с флагом `Необязательный`, `Output_Add`, приоритет автосвязывания и производный/подключение, одиночный `btnCreateMapping`, `btnAddSibling`). Продолжить — кликнуть указателем по `colOptional_Таблица_1`, проверить `Output_Add`, свободный несовпадающий вход и добавление соседнего узла. |
| 03 | Частично | PORTS-01–PORTS-08, PORTS-10–PORTS-14, PORTS-48, PORTS-51, PORTS-54, PORTS-59–PORTS-60, PORTS-67–PORTS-72, PORTS-107, PORTS-116–PORTS-118, PORTS-126, PORTS-134, PORTS-137, PORTS-151, PORTS-153–PORTS-154, PORTS-160, PORTS-162, PORTS-168, PORTS-178, PORTS-201 | Просмотр. Причина — не завершены `PORTS-02`, `PORTS-05`, `PORTS-10`, `PORTS-12`, `PORTS-51`, `PORTS-54`, `PORTS-68`, `PORTS-137`, `PORTS-154`, `PORTS-160`, `PORTS-168`, `PORTS-178`, `PORTS-201` (активные значки `_active`, прокси-порты, счётчики активных выходов, потерянные связи в обеих вкладках, селекторы метки, подсветка наследования, многоузловой отбор, `Viewer`). Продолжить — активировать источники вне мастера, настроить `Узел-ссылка`, раскрыть дерево навигации и сравнить режимы с `Viewer`. |
| 04 | Частично | PORTS-15–PORTS-18, PORTS-20, PORTS-24–PORTS-25, PORTS-30, PORTS-37, PORTS-44, PORTS-52, PORTS-54–PORTS-57, PORTS-61–PORTS-62, PORTS-67, PORTS-73–PORTS-76, PORTS-79–PORTS-80, PORTS-82, PORTS-84, PORTS-99, PORTS-105–PORTS-107, PORTS-112, PORTS-116, PORTS-118–PORTS-120, PORTS-127–PORTS-130, PORTS-132–PORTS-134, PORTS-155–PORTS-157, PORTS-159–PORTS-160, PORTS-167, PORTS-176, PORTS-179, PORTS-181, PORTS-184, PORTS-204–PORTS-205, PORTS-210 | Настройка. Причина — не завершены `PORTS-25`, `PORTS-44`, `PORTS-54`, `PORTS-157`, `PORTS-160`, `PORTS-167`, `PORTS-176`, `PORTS-179`, `PORTS-181`, `PORTS-184`, `PORTS-204`–`PORTS-205`, `PORTS-210` (правка метки при расчёте и настройке, `colOptional` на двух входах, `Отображать все порты`, `Input_ControlVar`, определения без источника, `UsageType`/`Описание`, XSD фильтр/замена, JSON даты, `EmptyName`/`WrapResult`, `Viewer`). Продолжить — настроить подмодель, выполнить длительный расчёт, применить несвязанные определения, подключить `Integrator`/Desktop и `Viewer`. |
| 05 | Частично | PORTS-03, PORTS-28–PORTS-33, PORTS-36, PORTS-38, PORTS-42–PORTS-43, PORTS-45, PORTS-48, PORTS-53, PORTS-55–PORTS-57, PORTS-61–PORTS-65, PORTS-72, PORTS-99, PORTS-102–PORTS-104, PORTS-111, PORTS-125, PORTS-130, PORTS-137, PORTS-157, PORTS-163, PORTS-170, PORTS-175, PORTS-177, PORTS-180, PORTS-186 | Зависимости. Причина — не завершены `PORTS-45`, `PORTS-104`, `PORTS-137`, `PORTS-157`, `PORTS-170`, `PORTS-175`, `PORTS-177`, `PORTS-180`, `PORTS-186` (активация необязательных входов, связь Подключения, порядок выполнения, динамическая `Кросс-таблица`, `Замена`/`Экспорт`, изоляция дерева подмодели, `Integrator`). Продолжить — завершить подмодель, подключить `test-data-cross-v2.csv`, фикстуру подключения и опубликованную подмодель. |
| 06 | Частично | PORTS-04–PORTS-08, PORTS-10–PORTS-12, PORTS-15, PORTS-27, PORTS-32–PORTS-35, PORTS-37, PORTS-44–PORTS-47, PORTS-49–PORTS-54, PORTS-57, PORTS-68, PORTS-71, PORTS-75, PORTS-81, PORTS-83–PORTS-85, PORTS-96–PORTS-104, PORTS-107–PORTS-108, PORTS-110–PORTS-111, PORTS-114, PORTS-119–PORTS-120, PORTS-123–PORTS-127, PORTS-130, PORTS-134–PORTS-136, PORTS-138, PORTS-140–PORTS-141, PORTS-143, PORTS-147–PORTS-150, PORTS-157, PORTS-162–PORTS-164, PORTS-173, PORTS-177–PORTS-179, PORTS-183, PORTS-187, PORTS-195–PORTS-197, PORTS-199, PORTS-201, PORTS-203, PORTS-206–PORTS-207 | Переходы. Причина — не завершены `PORTS-05`, `PORTS-10`, `PORTS-12`, `PORTS-27`, `PORTS-44`–`PORTS-45`, `PORTS-47`, `PORTS-51`, `PORTS-54`, `PORTS-68`, `PORTS-104`, `PORTS-110`, `PORTS-136`, `PORTS-150`, `PORTS-157`, `PORTS-173`, `PORTS-177`–`PORTS-179`, `PORTS-183`, `PORTS-187`, `PORTS-195`–`PORTS-197`, `PORTS-199`, `PORTS-201`, `PORTS-203`, `PORTS-206`–`PORTS-207`. Продолжить — завершить прокси, `colOptional`, `Отображать все порты`, `btnRemoveSelected`, `Input_Order`, `Input_ControlVar`, переназначение связей, починку потерь, `EXC-06`/`EXC-07` и отказ от деактивации. |
| 07 | Частично | PORTS-09, PORTS-21–PORTS-24, PORTS-29, PORTS-33, PORTS-36, PORTS-38–PORTS-40, PORTS-43, PORTS-45–PORTS-46, PORTS-49, PORTS-61, PORTS-63–PORTS-66, PORTS-69, PORTS-76, PORTS-78–PORTS-79, PORTS-82–PORTS-83, PORTS-87, PORTS-90–PORTS-93, PORTS-95, PORTS-99, PORTS-109–PORTS-110, PORTS-113, PORTS-115, PORTS-117, PORTS-119, PORTS-121–PORTS-122, PORTS-128–PORTS-129, PORTS-131–PORTS-132, PORTS-134, PORTS-136, PORTS-151–PORTS-154, PORTS-157–PORTS-158, PORTS-163, PORTS-170, PORTS-172, PORTS-191, PORTS-194, PORTS-198–PORTS-199, PORTS-204 | Границы. Причина — не завершены `PORTS-40`, `PORTS-45`, `PORTS-66`, `PORTS-110`, `PORTS-115`, `PORTS-136`, `PORTS-154`, `PORTS-157`, `PORTS-170`, `PORTS-172`, `PORTS-191`, `PORTS-194`, `PORTS-198`–`PORTS-199`, `PORTS-204` (`ImportLgd`, работающий источник, сброс вне холста, `T38` кейс DTC, `EXC-06`/`EXC-07`, 0 строк в `ReformColumns`, непустое исключение JS/Python, разбор TSV, реальные права буфера, глубина `0` с файлом). Продолжить — приложить `.lgd`, `.ded`, 0-строчный CSV, `Группировку`, 2 столбца JS/Python и многоузловое дерево с `Required: true`. |
| 08 | Частично | PORTS-20, PORTS-27, PORTS-32–PORTS-33, PORTS-41, PORTS-44, PORTS-63, PORTS-67–PORTS-68, PORTS-70, PORTS-79–PORTS-81, PORTS-84, PORTS-94, PORTS-99–PORTS-102, PORTS-107, PORTS-111–PORTS-112, PORTS-120, PORTS-123, PORTS-135, PORTS-144–PORTS-145, PORTS-147, PORTS-183, PORTS-185, PORTS-187, PORTS-192, PORTS-197, PORTS-200, PORTS-202 | Изменение. Причина — не завершены `PORTS-27`, `PORTS-44`, `PORTS-68`, `PORTS-183`, `PORTS-185`, `PORTS-187`, `PORTS-192`, `PORTS-197`, `PORTS-200`, `PORTS-202` (ассоциация подмодели, `Необязательный`, потерянные связи, переназначение ручек, групповая правка и перемещение, `Add Unique`/`Replace`, перестановка исключений, массовый переключатель `ReformColumns`, снятие `chbIsContainer`). Продолжить — выполнить строчную правку `grdModelPorts`, групповую правку/перестановку и кнопки конфликта TSV. |
| 09 | Частично | PORTS-20, PORTS-27, PORTS-39, PORTS-73, PORTS-81, PORTS-86, PORTS-94, PORTS-124, PORTS-130, PORTS-132, PORTS-138–PORTS-143, PORTS-164, PORTS-193, PORTS-205, PORTS-207 | Отмена. Причина — не завершены `PORTS-27`, `PORTS-86`, `PORTS-193`, `PORTS-205`, `PORTS-207` (откат ассоциации подмодели, диалоги удаления `Used` / `Удалить все...`, `Skip`/`Apply to All`/`Abort` при конфликте TSV, внешняя отмена после импорта/рекурсии, отказ от деактивации `cancel` и статус выполнения). Продолжить — выполнить отмену правки порта подмодели, оба диалога удаления переменных, ветки конфликта и обе кнопки диалога деактивации. |
| 10 | Частично | PORTS-12, PORTS-26, PORTS-44, PORTS-50, PORTS-108, PORTS-114–PORTS-115, PORTS-135, PORTS-137, PORTS-139, PORTS-142, PORTS-144–PORTS-146, PORTS-160–PORTS-161, PORTS-174, PORTS-176, PORTS-196, PORTS-208 | Сохранность. Причина — не завершены `PORTS-12`, `PORTS-44`, `PORTS-115`, `PORTS-137`, `PORTS-146`, `PORTS-160`, `PORTS-174`, `PORTS-176`, `PORTS-196`, `PORTS-208` (`_no_automapping` и счётчики после перезагрузки, `Optional` подмодели и старого `.lgp`, `DoSetSourceName`, `.ded`/`utUnused`, удаление восстановленных связей, порядок/исключения/рекурсия и заблокированный `.lgp`). Продолжить — приложить старые `.lgp`/`.ded` и read-only `.lgp`, переоткрыть пакет с полным набором портов. |
| 11 | Частично | PORTS-41, PORTS-51, PORTS-77, PORTS-88–PORTS-94, PORTS-148, PORTS-150, PORTS-178, PORTS-188, PORTS-190–PORTS-193, PORTS-209 | Копирование. Причина — не завершены `PORTS-51`, `PORTS-150`, `PORTS-178`, `PORTS-188`, `PORTS-190`–`PORTS-193`, `PORTS-209` (подсветка ссылок и наследования при копировании/перемещении, клон переменной, `ShortPCInfo`, все подтипы копирования переменных, разбор TSV и кнопки конфликта). Продолжить — настроить `Узел-ссылка`, создать производную подмодель `ShortPCInfo` и выполнить полные сценарии копирования и конфликтов TSV. |
| 12 | Частично | PORTS-17, PORTS-34–PORTS-35, PORTS-49–PORTS-50, PORTS-68, PORTS-85–PORTS-86, PORTS-99–PORTS-101, PORTS-108, PORTS-113, PORTS-123–PORTS-124, PORTS-149, PORTS-161, PORTS-173, PORTS-177, PORTS-187–PORTS-188, PORTS-202–PORTS-203, PORTS-209 | Удаление. Причина — не завершены `PORTS-68`, `PORTS-86`, `PORTS-173`, `PORTS-177`, `PORTS-187`–`PORTS-188`, `PORTS-202`–`PORTS-203`, `PORTS-209` (потерянные связи после удаления столбца, удаление `Used` и `Удалить все...` переменных, удаление обычных связей через `btnRemoveSelected`, узла с сохранённой связью порядка, одиночной связи дерева, динамического выхода и защита удаления **унаследованного дочернего узла дерева**; само `Удалить все` дерева с сохранением `Root` и `Исключенные` уже подтверждено в `PORTS-124`/`E258`). Продолжить — выполнить указанные удаления на заполненных фикстурах и производном узле дерева. |
| 13 | Частично | PORTS-10, PORTS-12, PORTS-19, PORTS-26–PORTS-27, PORTS-30–PORTS-31, PORTS-36, PORTS-45, PORTS-47–PORTS-48, PORTS-51, PORTS-53, PORTS-58, PORTS-72, PORTS-75, PORTS-80–PORTS-81, PORTS-86, PORTS-89, PORTS-91, PORTS-102–PORTS-106, PORTS-109–PORTS-112, PORTS-114–PORTS-115, PORTS-126, PORTS-136–PORTS-137, PORTS-141, PORTS-143, PORTS-147, PORTS-150, PORTS-155–PORTS-157, PORTS-168, PORTS-171, PORTS-179–PORTS-181, PORTS-184, PORTS-186, PORTS-189–PORTS-190, PORTS-195, PORTS-198–PORTS-199, PORTS-206, PORTS-209–PORTS-210 | Взаимодействие. Причина — не завершены `PORTS-10`, `PORTS-12`, `PORTS-19`, `PORTS-27`, `PORTS-45`, `PORTS-47`, `PORTS-51`, `PORTS-58`, `PORTS-86`, `PORTS-104`, `PORTS-110`, `PORTS-115`, `PORTS-136`–`PORTS-137`, `PORTS-150`, `PORTS-157`, `PORTS-168`, `PORTS-171`, `PORTS-179`–`PORTS-181`, `PORTS-184`, `PORTS-186`, `PORTS-189`–`PORTS-190`, `PORTS-195`, `PORTS-198`–`PORTS-199`, `PORTS-206`, `PORTS-209`–`PORTS-210`. Продолжить — подготовить фикстуры семейств, `ShortPCInfo`, `test-data-cross-v2.csv`, Union/Join дерева, опубликованную подмодель и `Integrator`. |
| 14 | Частично | PORTS-08, PORTS-19, PORTS-21–PORTS-25, PORTS-29, PORTS-34, PORTS-38, PORTS-40, PORTS-45–PORTS-46, PORTS-58, PORTS-65–PORTS-66, PORTS-68, PORTS-70, PORTS-74, PORTS-78, PORTS-87, PORTS-90, PORTS-92–PORTS-95, PORTS-109–PORTS-110, PORTS-113, PORTS-115, PORTS-121–PORTS-122, PORTS-125, PORTS-128, PORTS-131–PORTS-132, PORTS-136–PORTS-138, PORTS-140, PORTS-142, PORTS-146, PORTS-149–PORTS-154, PORTS-156, PORTS-163–PORTS-164, PORTS-186–PORTS-187, PORTS-194, PORTS-199–PORTS-200, PORTS-203, PORTS-205 | Ошибки. Причина — не завершены `PORTS-19`, `PORTS-25`, `PORTS-40`, `PORTS-45`, `PORTS-58`, `PORTS-66`, `PORTS-68`, `PORTS-110`, `PORTS-115`, `PORTS-136`–`PORTS-137`, `PORTS-146`, `PORTS-150`, `PORTS-154`, `PORTS-186`–`PORTS-187`, `PORTS-194`, `PORTS-199`–`PORTS-200`, `PORTS-203`, `PORTS-205` (`ImportLgd`, `DoSetSourceName`, `ShortPCInfo`, `T38` кейс DTC, `EXC-06`/`EXC-07`, `.bg-preview-panel-error`, отказ сервера `ReformColumns`, реальный отказ Clipboard API, запуск с несвязанным `Root`, ошибки импорта JSON). Продолжить — воспроизвести отказы с соответствующими фикстурами. |
| 15 | Частично | PORTS-88, PORTS-95, PORTS-155, PORTS-157–PORTS-161, PORTS-180, PORTS-194, PORTS-210–PORTS-213 | Права и окружение. Причина — маршрут входа XSD/JSON разблокирован (`E8012`), но остаются заблокированы `PORTS-157`, `PORTS-160`, `PORTS-180`, `PORTS-194`, `PORTS-210`–`PORTS-213` (роль `Viewer`, заблокированный `.lgp`, относительные/абсолютные пути XSD/JSON, реальное разрешение Clipboard API, паритет Desktop и `Integrator`). Продолжить — выдать учётку `Viewer`, read-only `.lgp`, сравнить пути XSD/JSON на Linux, небезопасный HTTP-хост, Desktop Studio и `Integrator`. |

## Графы состояний и переходов

### Порты, меню, метки и индикаторы

```mermaid
flowchart LR
  canvas["Поле сценария"] --> s01["S01 Типы и стороны портов"]
  s01 --> s02["S02 Обязательные и необязательные контуры"]
  s02 --> s03["S03 Цветовые статусы портов и рамок"]
  s03 -->|T01 Отключить на входе или JS выходе| badge["Значок _no_automapping и ошибка"]
  s03 -->|T94 Отключить на Параметры полей| delayed["Задержка до повторного запуска"]
  s03 --> s04["S04 Подключение без _no_automapping"]
  badge -->|T02 Обновить прокси-порт| proxy["Узел-ссылка и производный"]
  s03 -->|T03 Показать счётчики выходов| counts["Подписи или отсутствие меток"]
  s03 -->|T04 Правый клик по порту| menu["Контекстное меню порта"]
  menu -->|T05 Двойной клик| dispatch["Мастер или Быстрый просмотр"]
  s01 -->|T06 Input_Add и граница Output_Add| dyn["Динамический порт"]
  menu -->|T07 Метка OK, Cancel или Esc| label["Метка порта"]
  label -->|T08 Пусто, пробелы, кириллица, 5000+| labelBound["Нормализация метки"]
  canvas -->|T09 F2, расчёт и настройка| f2["Тост или блокировка метки"]
  label -->|T10 Просмотр, селекторы и .lgp| prop["Метка в просмотре и .lgp"]
  label -->|T11 Имя и метка в подмодели| assoc["Ассоциация Name↔DisplayName"]
```

### Связи, автосвязывание и служебные порты

```mermaid
flowchart LR
  nodes["Узлы на холсте"] -->|T12 Совместимая связь| linked["Связь данных"]
  nodes -->|T81 Несовместимость, петля, цикл| nodes
  nodes -->|T82 Связь Подключения и валидация| pendingConn["Ожидание подключения"]
  nodes -->|T13 Перетащить на Input_Add| dynLink["Типизированный новый вход"]
  linked -->|T14 Заменить или перенести ручку| linked
  linked -->|T83 Delete на мультивыборе| linked
  linked -->|T15 Удалить связанный узел| unlinked["Без инцидентных связей"]
  linked -->|T84 Удалить связями btnRemoveSelected| unlinked
  palette["Палитра"] -->|T16 Зона автосвязывания| auto["Одна связь по верхнему типу"]
  palette -->|T17 Сбросить с Alt| freeNode["Узел без связей"]
  palette -->|T18 Несовместимый перенос| freeNode
  palette -->|T85 Возврат в палитру| palette
  palette -->|T86 Пустой холст, вне границ, занятый| blockedCanvas["Проверка сброса"]
  linked -->|T19 Клонировать и автосвязать| cloned["Обновлённый кэш портов"]
  nodes --> s07["S07 Встроенные необязательные входы"]
  s07 -->|T20 Флаг Необязательный и активация| subOpt["Опциональный вход подмодели"]
  subOpt --> s08["S08 Ограничения colOptional"]
  s07 -->|T21 Свернуть JS в подмодель| composed["Подмодель без внешних портов"]
  nodes -->|T22 Включить порядок и выполнить| orderOn["Связи Input_Order"]
  orderOn -->|T23 Удалить связи и переоткрыть| orderOff["Порог видимости портов порядка"]
  nodes -->|T24 Подсветка производных и ссылок| glow["Режим подсветки"]
  nodes -->|T25 Показать или скрыть служебные| service["ControlVar и MapTree"]
```

### Сопоставление таблиц и переменных

```mermaid
flowchart LR
  port["Вход или выход"] --> s09["S09 Неподключённый мастер без переключателя"]
  s09 -->|T26 Подключить источник и переключить| s10["S10 Таблица и Связи с колонками и стилями"]
  s10 -->|T27 Список Входные в Таблице| mapped["Сопоставленная пара"]
  s10 -->|T28 Графическая связь и разворот| mapped
  s10 -->|T29 Матрица типов 6×6 в UI| mapped
  mapped -->|T95 Активация Variant к конкретному| varErr["Ошибка входа #ff0000"]
  mapped -->|T30 Упорядочить связи| ordered["Порядок без пересечений"]
  mapped -->|T31 Потерянные связи| lost["Отображение разрывов"]
  s10 -->|T32 Фильтр по метке и переименование| filtered["Отфильтрованная сетка"]
  s10 -->|T33 Трёхступенчатая сортировка| s10
  s10 -->|T34 Получить список и без источника| s10
  s10 -->|"T35 Создать все: Да"| mapped
  s10 -->|"Отказ Создать все: Нет"| createAllRefused["Без изменений при отказе"]
  s10 -->|T87 Создать одиночный свободный| mapped
  s10 -->|T88 Коллизия отключает создание| s10
  s10 -->|T36 Тип создания производных| derived["Default/Supplement/Replace"]
  s10 -->|T37 Добавить поле COL1/COL4| mapped
  mapped -->|T38 Клонировать строку без связи| mapped
  mapped -->|T39 Имя, Тип×Вид и UsageType| mapped
  mapped -->|T40 Поля переменной и Name↔DisplayName| mapped
  s10 -->|T41 Кнопки, мультивыбор и порядок| selection["Выделенные строки"]
  mapped -->|T42 Связать автоматически и починка| mapped
  mapped -->|T43 Очистка связей и удаление| s10
  s10 -->|T44 Схема 30 столбцов и серия команд| perf["Устойчивый мастер"]
```

### Буфер обмена TSV, автосинхронизация и исключения

```mermaid
flowchart LR
  vars["Неподключённый вход переменных"] -->|T45 Кнопки и копирование TSV| clip["Буфер обмена TSV"]
  clip -->|T46 Английские типы и разбор| parsed["Добавлены 7 переменных"]
  clip -->|T47 Ошибка валидации и лимит 100000| rejected["Отказ без частичной записи"]
  clip -->|T48 Конфликт дубликатов и кнопки| conflict["Диалог конфликта имён"]
  clip -->|T49 Контекст HTTP и отказ доступа| denied["Тост Read permission denied"]
  port["Свежие порты"] --> s11["S11 Автосинхронизация включена по умолчанию"]
  s11 -->|T50 Разовая синхронизация и защита| synced["Согласованная схема"]
  s11 -->|T51 Ручное удаление и переоткрытие| manual["Ручной режим"]
  manual -->|T52 Смена источника и Кросс-таблица| synced
  synced --> s12["S12 Доступность исключений по узлам"]
  s12 -->|T53 Исключить поле и входная панель| excl["Курсивная группа Исключенные"]
  excl -->|T54 Переоткрыть и свернуть группу| synced
  s12 -->|T55 Запрет исключения Root или дубля| synced
  s12 -->|T89 Непустые JS/Python и обязательное| blockedExcl["Требуется фикстура"]
  excl -->|T56 Связать, синхронизировать, вернуть| synced
  reform["Параметры полей"] -->|T57 Флажок Исключить и массовый| rfState["Частичное исключение"]
  rfState -->|T58 Исключить все столбцы| rfErr["Ошибка WizrdMCF;btnError"]
  rfState -->|T59 Сохранить utExcluded в .lgp| rfSaved["Узел Удаление, UT=1"]
```

### Дерево данных, XSD/JSON и рекурсия

```mermaid
flowchart LR
  tree["Мастер дерева"] --> s13["S13 Состав кнопок и меню XSD/JSON"]
  s13 -->|T60 Получить список, отбор, фильтры| tSrc["Схема источника дерева"]
  s13 -->|T61 Корень, потомок, брат, Контейнер| tNode["Узел дерева"]
  tNode -->|T62 Валидация имени среди братьев| tNode
  tNode -->|T63 Порядок, удаление и Удалить все| tClean["Root и Исключенные сохранены"]
  s13 -->|T64 Снять связи и закрыть| tWarn["Выход без ошибки модала"]
  s13 -->|T90 Отключить автосинхронизацию входа| tBadge["input_datatree_error_no_automapping"]
  s13 -->|T91 Ручные связи, AutoLink, запуск Root| tMapPending["Ожидание заполненного дерева"]
  s13 -->|T65 Загрузка XSD, глубина и ошибки| tLoaded["Дерево из XSD"]
  s13 -->|T66 Загрузка JSON и шаблон дат| tLoaded
  tLoaded -->|T67 Следующий и раскрыть рекурсию| tExp["Однократное раскрытие"]
  s13 -->|T68 Исключённые узлы и Union/Join| tExcl["Группа Исключенные"]
  s13 -->|T69 Порты дерева подмодели| tSub["Изоляция выходов"]
```

### Отмена, сохранность, ошибки, публикация и права

```mermaid
flowchart LR
  active["Активный узел"] -->|T70 Подтвердить деактивацию| edit["Открыт мастер порта"]
  active -->|"T92 Отклонить деактивацию cancel"| deactivateDeclined["Отказ деактивации (не проверено)"]
  edit -->|"Отмена мастера после согласия"| discardAfterAccept["Отмена после согласия (не проверено)"]
  edit -->|T71 Откат пустого выхода Derived| rolled["Исходное состояние"]
  edit -->|T96 Откат заполненного входа Group| rolled
  edit -->|T72 Откат переменных, сдвиг VAR1→VAR2| varRolled["Пустая сетка со счётчиком"]
  edit -->|T93 Get List и откат дерева| treeRolled["Дерево Root без активации"]
  edit -->|T73 Сохранить и открыть .lgp заново| persisted["Состояние восстановлено"]
  persisted -->|T74 Перенос имён, клон, удаление, ExecNode| downstream["Последствия в потребителях"]
  downstream -->|T75 Ошибки сопоставления и предпросмотр| errors["Диагностика и тосты"]
  submodel["Подмодель"] --> s15["S15 Отсутствие WrapResult в вебе"]
  s15 -->|T76 Порты REST/SOAP и TypeError свёртки| pubCheck["Граница публикации"]
  pubCheck -->|T77 EmptyName, SkipRoot и Integrator| pubExt["Внешняя публикация"]
  env["Linux Chromium"] --> s16["S16 SecureContext и Clipboard API"]
  s16 -->|T78 Диалоги Open/Save без read-only| dlg["Обычный режим"]
  s16 -->|T79 Роль Viewer, read-only и Desktop| blockedEnv["Внешние условия"]
  persisted -->|T80 Очистка .lgp и .~lgp| clean["Пустое хранилище count=0"]
```

## Пояснения и источники

- **E001–E046, E101–E130, E201–E265, E301–E330** — 167 наблюдений Studio `7.4.2 Enterprise` из журнала `journal.md` (92 сценария, чистое личное хранилище до и после проверок: `count: 0`).
- **E8006, E8008, E8009, E8010, E8012** — 5 независимых живых наблюдений (проверки `R2-06`, `R2-08`, `R2-09`, `R2-10`, `R2-12`; 7 заблокированных зондов зафиксированы отдельно в `journal.md`).
- **Справка** — `workflow/ports/README.md`, `optional-ports.md`, `service-ports.md`, `mapping-master.md`, `table-interface.md`, `connections-interface.md`, `automapping-of-fields.md`, `exclude-fields.md`, `mapping-trees.md`, `workflow/variables/control-variables.md`, `data/compatibility.md`, `data/datasetfieldfeatures.md`, `data/datakind.md`.
- **Корпус DTC** — `UI-04-MR-2336`, `UI-04-MR-905`, `UI-04-MR-3727`, `UI-04-MR-3860`, `CF-01-MR-3023`, `CF-01-MR-2004`, `CF-01-08`, `PLAT-02-MR-253`, `AN-03-MR-447`, `WF-01-MR-4645`, `WF-01-MR-5189`, `PROG-01-19`, `TR-16-04`, `TREE-04-02` и профильные автотесты `linking.ts`, `portlabel.ts`, `mapping_*.ts`, `tree_*.ts`.
- **A01–A14** — срез кода агента `885f42c1a5` (манифесты реестров `scenario`, `variables`, `packages-modules`, `preview` и справки `studio-refs/*.md`); полная расшифровка и границы — в [технических наблюдениях](technical.md#подробности-и-источники).
