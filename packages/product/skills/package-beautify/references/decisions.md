# Решения и команды

Формат authoring.json и готовые к привязке примеры selection: [Authoring](authoring.md). Читай общий формат и только текущую operation перед edit_authoring; native advanced routes ниже сохраняют свои guards.

Выбор стратегии портов до init агенту делегирован: физический split предпочтителен; при source-bound отказе используй [wired carrier projections](carrier-projections.md) с отдельным immutable consumer goal. Для широких входов приватного ROOT consumer проверь отдельный [input_internalizations](input-internalizations.md). Ledger существующего Ref: `action:change`, `operator:input_internalization`, фактическое новое scoped location; удаление/замена Ref запрещены. Не запрашивай отдельное подтверждение fallback и не понижай уже начатый strict contract. Фактическая ширина source API остаётся в отчёте.

Новые проекты с физической целью портов включают `quality_goal.require_port_limit:true` и `max_ports:4`. Это обязательный лимит обычных входов и выходов по отдельности у всех собственных подмоделей и reference на любой глубине, включая невыбранные сохранённые области. `PORT_LIMIT_REQUIRED` не снимается обычным исключением или `accept_partial`. Legacy goals без нового поля сохраняют прежнее поведение. Прогноз сообщает `port_limit_satisfied`/`port_limit_violations`; промежуточный этап может оставаться корректным, но цель — pending. Для действительного уменьшения границы существует `structure.boundary_splits` с отдельным ledger-действием `remove_boundary` только для доказанно удаляемой оболочки и канонических сервисов; потомки получают фактические новые места. См. [точный контракт](structure.md#optional-boundary_splits).

Анализ сохраняет исходные записи наследования под устойчивой scoped identity Guid либо __baseGuid. Собственная запись и контекст предков отражаются unknown-фактами inherited_record_context. Tombstone с __deleted не является действующим пустым узлом; partial override не доказывает отсутствие эффективных настроек. Эти записи не получают прямую геометрическую редактируемость, полный draft proof или положительный допуск Archive. raw_inherited_inventory в screens и element_count_basis в quality отличают delta-инвентаризацию от обычного WorkFlow; её числа не доказывают количество видимых эффективных узлов Loginom. Эффективный наследуемый WorkFlow не материализуется.

Для объявленной библиотеки libraries сохраняет hint, лексический path и inspection=external-opaque-not-inspected; exists, sha256 и readable остаются null. Целевой файл не открывается, не хешируется и не проверяется даже на наличие; его собственные References.xml не обходятся. Отсутствие, изменение, шифрование или повреждение библиотеки не меняет анализ собственных модулей. Не запрашивай её для перестройки. Основной зашифрованный пакет по-прежнему отвергается. Недоказанный локальный binding, API или контекст ограничивает конкретную операцию.

## Полный анализ и короткий контекст

Команды запускаются с Python 3.9–3.15 и установленными зависимостями навыка. Читается собственный исходник; подключённые внешние пакеты и бизнес-данные для понимания смысла не читаются, код не исполняется.

```text
python -B scripts/beautify.py analyze input.lgp --summary --report analysis.json
python -B scripts/beautify.py propose input.lgp --compact --report proposal.json
python -B scripts/beautify.py decisions proposal.json --section products --domain package --offset 0 --limit 100
python -B scripts/beautify.py decisions proposal.json --section facts --module Unit_0 --scope= --limit 100
python -B scripts/beautify.py inspect input.lgp --module Unit_0 --scope= --details --offset 0 --limit 100 --compact --report details.json
```

`--summary` печатает только сводку; `--report` сохраняет полный artifact. Paging sections: components/products/archive/objects/facts/drafts; фильтры module/scope/domain (package по умолчанию; all охватывает все собственные модули), offset/limit 1–200. Внешних library domains, объектов, продуктов и бизнес-фактов нет. `next_offset=null` завершает страницу. Для facts module/scope означает совпадение **любого известного consumer/target endpoint**, включая межмодульные связи. Artifact проверяется по analysis_sha256 и остаётся историческим snapshot, не заявлением об актуальном источнике.

Все компоненты/служебные объекты/каталоги/соединения получают стабильные scoped case IDs. Наблюдаемое evidence отделено от inferred role; business_meaning остаётся неизвестным до решения агента. demand required/unknown отличается от archive eligibility: изолированность не означает ненужность. Экспорт, просмотр, вызов/переиспользование, ресурс и управление требуют положительного основания. Промежуточная запись/чтение одного literal ресурса отмечается как зависимость стадии по лексическому пути. Статический анализ не выполняет resolve/stat бизнес-ресурса; UNC/device/неясные пути остаются unresolved.

## Потенциальные ветки-заготовки перед группировкой

`draft_branch_diagnostics` — source-bound read-only диагностика максимальных групп обычных узлов одной области, соединённых известными направленными T-связями. Настроенный общий импорт остаётся снаружи: его входящая связь не скрывает терминальную заготовку внутри большой weak component. Типизированная проверка читает Engine, Input/OutputSockets, ColumnDefs/extensions и Variables/ControlVariables. Пустой Engine Группировки сам по себе недостаточен: utGroup/utValue и функции агрегации в колонках означают настройки. У Параметров полей произвольные неизменённые входные метаданные (Name == InputColumnInfoName, пустой типизированный Reform extension) сами по себе не означают преобразование. Имена, GUID и число колонок/узлов не являются правилом обнаружения. Совпадение формы не доказывает runtime identity, отсутствие вычислений или obsolete logic.

Исторический analysis без нового поля сохраняет совместимость, но summary/graph и страница drafts явно показывают недоступность диагностики и необходимость повторного analyze; нулевой count не доказывает отсутствие заготовок. runtime_identity_verified=false сохраняется даже при совпавшем engine type и payload: Vendor/Component binding этой диагностикой не доказывается. Summary содержит draft_branch_count/terminal_draft_count, graph overview — строки draft_branch; полная страница: `decisions proposal.json --section drafts --module Unit_0 --limit 100`. Каждая строка содержит точные scoped roots/case IDs, XML paths/reasons конфигурации, internal/incoming/outgoing edges с ID и endpoints, observations, barriers, completeness, demand и отдельный archive_eligibility. `terminal_draft_candidate` означает известную полную форму без обнаруженных внешних потребителей; смысл требует проверки. `context_required` сохраняет внешнего потребителя, просмотр/reuse/защиту идентичности, ресурс, переменные, control/order, цикл и неизвестный payload/endpoint. `observed_outcome` отмечает потребителя или наблюдаемый контекст, а не доказанную полезность или публикацию. `complete` описывает покрытие диагностики известной формы, не выполнение Loginom. Неподтверждённый demand остаётся unknown; automatic_selection=false и semantic_review_required=true.

До группировки агент рассматривает эти ветки отдельно от основной обработки по настройкам и авторскому контексту. Технический Archive оценивается неизменными blocked()/closure() на точных roots: входящая обычная связь может нарушать замкнутость, а диагностически распознанный движок — оставаться неподдержанным для переноса. Не смешивай такой отказ с утверждением, что заготовка полезна или Archive в пакете невозможен. Диагностика сама не расширяет allowed_actions, SAFE_ENGINES, vendor guards или смысловые choices. Узкий Archive opt-in `modules[].detach_data_links` отдельно валидирует точный source-bound разрыв всех обычных ROOT T входов; default whole-component eligibility не является его verdict. Для native ненастроенного Reform есть отдельное точное локальное movement proof, без общего engine/identity exemption.

Рекомендуй один конкретный исследованный набор Archive: явно ненужные кандидаты и дополнительные технически допустимые объекты с неизвестным назначением/неподтверждённой нужностью, для которых зависимости и наблюдатели исследованы полностью, использования не обнаружено и eligibility/closure/pins/vendor/path guards пройдены. Доказанно нужные и технически неразрешённые объекты сохраняй; отсутствие потребителя само по себе не доказывает ненужность. Укажи основания каждого кандидата, сохранённые объекты и блокировки. Не предлагай выбор A/B. Общее разрешение Archive или делегированный анализ/выбор уже включает названный дополнительный набор внутри согласованного объёма; отдельного согласия на него и вопросов по узлам не нужно. Явный отказ от Archive, ограничение «только явно ненужные» и редакционный объём соблюдай. Где ещё нужно общее согласование, включи этот набор в один конкретный проект. Bind/preflight сохраняют полный object ledger, required demand и правдивый demand_basis. Порученный routine CUT cleanup доказанно ненужной typed терминальной ветки не требует отдельного подтверждения; для unknown/самостоятельного результата необходимы конкретное основание в согласованном плане и все native proofs; он предшествует Structure module-roots и Modules/Editorial. Prediction использует фактические rebuilt bytes и ровно указанные cut edges, check-design независимо проверяет output.

## Проверить исходные результаты до привязки

Сразу после определения существующих обязательных T/V/Tree endpoints вызови `python -B scripts/beautify.py check-results SOURCE --contract DRAFTJSON`, до подробного технического проекта, `bind-design`, прогноза и согласования. Для этой ранней read-only проверки достаточно свежего `source_sha256` и непустого `required_results` с id/source/visible_at/basis. Остальные поля черновика не получают оценки.

Команда использует общий required-result validator, проверяет source hash до и после чтения XML и возвращает только JSON в stdout, без run или файлов. Свежие kind/schema/stream факты относятся к исходным endpoints; `run_created`, `future_visibility_verified`, `project_plan_verified`, `native_execution_verified` равны `false`. Кеш или declared descriptor не доказывает полную схему. Идентичность результата и его будущая видимость остаются отдельными обязанностями stages/check_contract/finish. Неверный исходный endpoint отклоняется и в обычном `begin` до дорогого анализа. [Контракт и ограничения](runs.md#ранняя-проверка-исходных-endpoints).

## Выбор и механическая привязка

Напиши обычный публичный технический план по документу оператора. Не вычисляй самостоятельно factory GUID новых контейнеров для ledger. Смысловые choices — компактный JSON:

```json
{
  "basis": "Назначение выбранного результата и основание границы по реальным настройкам/авторскому контексту",
  "quality_goal": {"kind":"structure","max_elements":10,"max_ports":4,"max_depth":5,"require_submodels":true,"module_count":{"min":2,"max":5},"exceptions":[]},
  "case_overrides": []
}
```

Для редакционного объёма quality_goal — только `{"kind":"editorial"}`. Обычная структурная цель использует `require_submodels:true`; частичный nested-only или обоснованный малый no-op с иной целью требуют явного согласованного объёма. Настраиваемые лимиты задают конкретную цель, не универсальную норму; не повышай их ради PASS. exceptions: `{module,scope,metric,basis}` для elements/max_ports/depth/root_raw_nodes/empty_group/wrapping_chain/sole_root_shell; согласованное исключение не скрывает недостижение исходной цели. Для Archive используй `archive_basis` для общего согласованного объёма, а для дополнительного набора — индивидуальные `case_overrides[].demand_basis` с правдивым основанием каждого выбора: зависимости исследованы, наблюдаемого использования нет, названный рекомендованный набор входит в порученный/делегированный либо согласованный объём, назначение/нужность исходно не подтверждены. Не переиспользуй глобальное not-needed основание для unknown объектов; `demand` остаётся unknown, required demand нельзя обойти текстом. В технических roots[].selection_basis также укажи реальное основание, в отчёте — исходную неизвестность. Один рекомендованный набор не вводит новых JSON-полей или значений `archive_policy`; ограничения пользователя сохраняются. Индивидуальный override: `{case_id,basis,demand_basis?}`; неизвестные/повторные IDs отвергаются.

```text
python -B scripts/beautify.py bind-design input.lgp plan.json --choices choices.json --report design.json
python -B scripts/beautify.py preflight input.lgp design.json --report design-preflight.json
python -B scripts/beautify.py check-design input.lgp design.json result.lgp --report design-check.json
```

Bind заполняет полный ledger/точные ожидаемые места из **той же actual-object provenance**, которую проверяет preflight; семантическое основание берёт из choices. Невыбранные и незатронутые объекты механически retained, без утверждения «смысл проверен». Простой propose — pending, не согласованное решение; contracted stage требует selected design от bind. Один source-bound design содержит одну публичную операцию; следующие этапы привязываются к новым проверенным байтам. `remove_transport` доступен исключительно для доказанных объектов optional transport prestage; произвольное удаление запрещено.

Stale source/analysis/reference metadata, missing/duplicate/unknown case, out-of-scope action, unsupported operator, несовпадение полного affected scope или точного места — отказ до apply. Содержимое и доступность внешней библиотеки не проверяются. Корректность доказывает реальный оператор verify (no-op — равенство байтов); качество проверяет фактические экраны и размещение. Самодекларированный achieved не принимается.

## D01–D11

Критическая приёмка — фактическая смысловая декомпозиция по наилучшему исследованному проекту. Неподдержанные метки/заметки сообщи и пропусти, продолжая независимую структуру; без проверенной декомпозиции пакет не обновлён. [Правила приёмки декомпозиции](runs.md#критическая-приёмка-декомпозиции) сохраняют caps, guards и честный статус косметического ограничения.

<a id="d01"></a>

- D01: полный source-hashed анализ; неизвестные зависимости остаются unknown.
<a id="d02"></a>

- D02: пользовательский объём; selection ограничивает запись.
<a id="d03"></a>

- D03: результаты/контракты/потребители, bounded proposals, явный смысловой выбор P01–P10.
<a id="d04"></a>

- D04: conditional registry + реальные validate guards, сохранение неподтверждённого контекста. Для private ordinary GlobalNodeID leaf проверь обычную явно выбранную группировку: автоматический bounded unique/unused proof по всему own XML сохраняет identity без no-op selectors; public/control/unknown/observed контекст остаётся защищённым.
<a id="d05"></a>

- D05: конкретный общий план и актуальное согласие, source-bound choices/contract.
<a id="d06"></a>

- D06: четыре технических оператора; XML-механизм не придумывается вручную.
<a id="d07"></a>

- D07: actual forward/inverse/payload/graph/context checks; native execution не заявляется.
<a id="d08"></a>

- D08: actual goal metrics/места/пустые группы/обёртки, отдельно от correctness.
<a id="d09"></a>

- D09: полный demand ledger, Archive/editorial только в порученном объёме.
<a id="d10"></a>

- D10: все обещанные шаги и неизменная исходная цель; предел двух коррекций.
<a id="d11"></a>

- D11: реальные файлы/receipts/машинный граф/отчёт и две подтверждённые ссылки.


## Точный граф для агента

Полный artifact `analyze --report analysis.json` содержит три проекции. `hierarchy` сохраняет исходные domain/module/scope, scoped case IDs, физические Link GUID/container/XML path и оба точных порта с resolution/evidence. Параллельные связи не объединяются. Reference результата, Execute, определения/экземпляры и наблюдатели различаются; algorithm reuse не считается shared data result. `flow` соединяет только доказанные native identity-T портовые швы, сохраняет операции, service/control/context и исходные цепочки evidence. Возможность аналитического перехода отдельно от разрешения физического раскрытия. Mapping/subset/reorder/неизвестный контекст дают барьер. Для плоского источника flow ссылается `equivalent_to=hierarchy` без повторных массивов.

```text
python -B scripts/beautify.py analyze source.lgp --summary --report analysis.json
python -B scripts/beautify.py decisions proposal.json --section graph --query overview --limit 30
python -B scripts/beautify.py decisions proposal.json --section graph --projection flow --query upstream --case CASE_ID --hops 8 --limit 30
python -B scripts/beautify.py decisions proposal.json --section graph --projection flow --query downstream --case CASE_ID --hops 8 --limit 30
python -B scripts/beautify.py decisions proposal.json --section graph --projection flow --query consumers --case CASE_ID
python -B scripts/beautify.py decisions proposal.json --section graph --projection flow --query cut --members CASE_ID CASE_ID --limit 30
python -B scripts/beautify.py decisions proposal.json --section graph --projection hierarchy --query cut --members CASE_ID CASE_ID --limit 30 --compact --report NEW_REPORT
python -B scripts/beautify.py bind-design source.lgp plan.json --choices choices.json --report design.json --prediction-report prediction.json
python -B scripts/beautify.py decisions proposal.json --section graph --projection planned --query coverage --prediction prediction.json --limit 30
python -B scripts/beautify.py check-design source.lgp design.json output.lgp --report actual-check.json
```

Для группы обычных узлов одной исходной области `hierarchy/cut` содержит `physical_cut`. Он считает разные выходные порты производителей отдельно на входящей и исходящей сторонах. Несколько линий от одного порта считаются один раз на соответствующей стороне. В `known_by_kind` входят только линии с двумя однозначными портами одинакового известного типа T/V/Tree. При `unresolved_data_links` эти числа показывают только известную часть. `control_links` и `observer_edges` считают пересекающие границу рёбра отдельно. Сводка учитывает весь разрез независимо от страницы. Связи без распознанного узла группы проверяй по общим барьерам исходного графа. Сравнивай варианты по одним исходным case IDs. Ширина относится к этому составу группы и существующим поставкам. Для нескольких исходных областей, `flow` и `planned` используй сами рёбра с их evidence. Разрешение портов, совпадение схем, допустимость переноса и отсутствие цикла в разбиении проверяются штатным оператором.

Другие запросы: downstream, shared-sources, coverage. `--module/--scope/--domain`, `--offset`, `--limit` (1..200), `--hops` (0..32) ограничивают ответ; полный artifact остаётся на диске. Ответ содержит source/analysis/projection hashes, total/returned/next_offset, traversal limits и unknown barriers. Reachability_complete относится только к явно указанным наблюдаемым отношениям и пределах traversal; unknown или ограничение не означает отсутствия потребителя. Overview даёт модули, компоненты, общие источники и эффекты; кластеры сами по себе не устанавливают бизнес-ответственность. Перед группировкой ETL исследуй upstream/downstream и cut кандидата импорта/подготовки, учитывая настройки и дальнейшую обработку; overview с ближайшими consumers недостаточно. Одна связная компонента допускает несколько модулей с доказанными табличными ссылками. При общем улучшении сценария с содержательно разделимыми подготовкой данных и последующим бизнес-использованием по умолчанию рекомендуй 2–5 собственных содержательных модулей всего: первый — импорт, подготовка и локальный QC данных; следующие — использование подготовленных данных и бизнес-аналитика. Общий импорт не является основанием поместить бизнес-расчёты/эксперименты в подготовку. Смешанные семейства раздели по роли до группировки целых моделей. Крупная собственная подготовка может дополнительно разделяться на Импорт и Подготовку. Ограничения «без новых модулей», редакционный объём, одна фаза либо технически недоказанная граница требуют честного ограничения, без пустого принудительного модуля. Если два содержательных модуля невозможны, итоговая цель нового проекта остаётся pending; запрет новых модулей и редакционный объём сохраняются без навязанной декомпозиции. Для дополнительных модулей внутренне сравни содержательные подмодели/объединение связанных областей с новой границей; в basis и humanplan.md объясни выигрыш, недостаточность подмодели и цену ссылок/интерфейсов/переходов. Контракт результата необходим, но недостаточен для нового модуля. max_elements/scope budgets — ограничения экрана, не правило числа модулей. Prediction/coverage и preflight PASS проверяют технический этап, но не доказывают семантическое качество, масштаб или необходимость границы.

`planned` требует prediction одного конкретного прошедшего validate/preflight этапа и строится существующим read-only rebuild. Source cases привязаны к future location/case ID, новая и удаляемая инфраструктура перечислена отдельно. Report связан source/analysis/design/plan hashes; proposed не равно actual. Полная человеческая цель сохранена отдельно и не объявляется полностью скомпилированной. Оба report назначения резервируются эксклюзивно до записи; запрещены совпадения с входами и друг другом. Check-design сравнивает точную топологию/membership/места, затем отдельно исходные quality goals. Графы не создают новых LGP-операторов и не требуют HTML/SVG/PNG.


## Связность ответственности до геометрии

Полный `analyze` и `check-design` возвращают отдельный `scope_cohesion_diagnostics` для живых package WorkFlow, включая модели без выходных портов; summary даёт `scope_cohesion_counts`. Выбранный/невыбранный объём обозначен `write_scope`; library/catalog endpoints остаются внешними доказательствами и защитами, а не новыми задачами записи. `components` содержит точные case IDs деревьев по известным типизированным data-связям между обычными узлами, прямой `ordinary_count`, вес с вложенными операциями `subtree_ordinary_count` и ID внутренних доказательств. Общие native service Input/Output не объединяют разные деревья. `linking_evidence` сохраняет fact IDs, тип/статус/basis и реальные endpoints, включая service/external cases; resource/control/variable/reference/vendor/view и неизвестные факты не теряются и не склеивают независимые результаты в ложную cohesion. `unknown_barriers`, `protection_reasons`, `descendant_context_scopes` указывают, какой контекст проверить в полном анализе. Ограничения flow-проекции не подменяют наблюдаемую hierarchy membership.

`shape:dominant_with_side_trees` в обычной модели требует смыслового review до layout: большая ветка и малые деревья могут быть частями одного составного метода. Layout не доказывает цель, но shape не требует автоматического раскрытия. Shape — диагностическая конвенция, не доказательство ответственности: существенное дерево имеет вес от 4 и не меньше двойного следующего дерева; `balanced_parallel_trees` означает отношение наибольшего веса к наименьшему не выше 2. `decomposition_candidate`/`parallel_purpose_candidate` требуют `semantic_review_required:true`; при защитах/неизвестности классификация остаётся `context_required`, даже если shape доминирующий. Сопоставимые параллельные ветви могут остаться вместе при установленном общем назначении по реальным настройкам/авторскому контексту. Контейнерные `module_root` и `archive_container` имеют `classification:container` и не требуют раскладывать каждую компоненту в новый контейнер; защиты и прежние Archive/movement guards при этом сохраняются.

Агент объясняет решение в существующем source-bound ledger `basis` и отчёте. `check-design` показывает доступный `ledger_basis` владельца фактического scope, но не интерпретирует любой непустой текст или generic auto-retain как одобрение общего назначения; новая инфраструктура может не иметь исходного owner ledger. `semantic_purpose_verified:false`, `automatic_selection:false`, `movement_permitted:false` сохраняют эту границу доказательства. Эти диагностики не являются новым автоматическим quality gate, не меняют `design_valid`/численные проверки и не отменяют строгие source-product ошибки ниже. Поэтому программный PASS не завершает ручной смысловой обзор; до оформления агент явно разрешает кандидат или сохраняет конкретную unresolved-защиту и сообщает ограничение. Новых write schemas, permission или flatten/Archive операторов нет.

## Source product passports и отдельный demand

`analyze`, `quality` и `check-design` используют общий `source_product_diagnostics` из точного `agent_graph`. Для каждого выходного порта модели сохраняются исходные source ports, closure ports/cases, processing cases, цепочка физических/нативных/reference доказательств, обычные и reference consumers, отдельная полнота upstream и consumer coverage. Endpoint ports, reference identities/consumers, workflow maps, boundary contexts и incoming edges индексируются один раз; обход хранит конечные состояния портов и сохраняет отдельные parallel edges. Это полный обход конечного графа портов, а не ограниченный список `product_candidates` (32 результатов/256 объектов остаются лишь подсказкой).

Классификация: `cohesive`, `independent_source_products`, `context_required`, `unresolved`. Несколько независимых готовых file-import продуктов, включая известную подготовку Import → Calc/Filter/Group и другие уже поддержанные операции, в одной модели без общей обработки дают `INDEPENDENT_SOURCE_PRODUCTS` и metric `independent_source_products`, даже при соблюдении численных бюджетов. Общий Input/Output/Reference service object, имя, тип файла, модуль или downstream consumer не объединяют source families. Повторные выходные aliases сохраняют одну исходную семью; разные порты одного source operation без доказанного контракта требуют контекста. Поддерживаемая общая обработка/splitter сохраняет содержательную много-output границу. API, base/reuse, observers, переменные, control и неизвестный контекст сохраняются в `protection_reasons`/`movement_protected`. Они не доказывают cohesion и не отменяют независимость известных source families; при неполном port proof остаётся `unresolved`. Диагноз не разрешает растворение модели.

Неполное port/consumer доказательство именно собственной multi-source границы с `source_candidate:true` сообщается в `unresolved_source_products` и как `SOURCE_PRODUCT_UNRESOLVED`; структура не получает ложный quality PASS. Неизвестные операции вне такой границы не становятся автоматической ошибкой качества всего пакета. Один собственный source с несколькими outputs или business модель только с внешними upstream sources сохраняют `unresolved` в полном `source_product_diagnostics`, но не блокируют именно source-bag цель через `SOURCE_PRODUCT_UNRESOLVED`. Наличие любого upstream source port не заменяет признак `source_candidate`. Источник с неизвестной семантикой не объявляется ненужным.

`reason_codes` описывают также защиты, а не только спрос. `RESOURCE_EFFECT` read, `REFERENCED_PROVIDER`, неизвестные/control контексты сами не создают `demand:required`. Положительные seeds — export/write (`RESOURCE_WRITE`), manual view, publication/base/reuse. `mvInternal` обеспечивает reference accessibility и само не является business publication seed. Спрос распространяется по доказанным портам результата и reference/native seams, включая фактические control/resource/vendor зависимости требуемой ветки; соседние outputs модели не получают спрос автоматически. Для требуемой обычной custom operation защищаются её фактически подключённые inputs без утверждения известной code/result mapping; model/reference outputs не получают широкого all-input fanout. Пустые неподключённые native Connection/ControlVariables sockets file imports проверяются по точному boilerplate; непустой/подключённый/неизвестный контекст остаётся барьером. Положительный demand следует также фактическим resolved Tree inputs обычной custom operation; это не расширяет strict-T cohesion/seam proof. Неполные/неизвестные incident reference service bindings остаются explicit barriers и не дают complete consumer proof. Нативная result-port proof отдельно допускает только известные косметические Position/DisplayName/GenerateNodeTitle и однозначную global component binding; movement/Archive guards не ослабляются. Неиспользуемая ссылка по-прежнему защищает provider identity. Graph hierarchy/flow demand, reasons и evidence согласованы с итоговым object ledger без изменения port/topology identity. Отсутствие positive demand остаётся `unknown`, не `obsolete`; Archive требует явный demand basis и прежние eligibility/closure/vendor/path guards.

`quality_goal.scope_limits` — необязательный список `{module, scope, max_elements, basis}` для явно согласованного бюджета конкретного существующего экрана. Бюджет выводится из ответственности и навигации конкретной области; её явный лимит заменяет общий только в этой области, остальные сохраняют общий бюджет. Это не предпочтение размера или роли первого модуля. Идентичность, положительное целое значение, непустой basis, отсутствие дублей и существование module/scope проверяются в preflight. Это согласованная цель, а не accepted exception; её соблюдение допускает обычное завершение. Исходные plans без поля сохраняют прежние бюджеты.

Отдельный результат без потребителей не считается мусором автоматически: проверь ручные просмотры, публикацию, reuse/API и явное самостоятельное назначение. Отличай доказанно нужный standalone, неясную нужность при известном техническом контексте и технически заблокированный перенос. Сохранение из-за guard не доказывает полезность; в отчёте укажи точный отказ и размести по фактической роли, не в подготовку лишь из-за общего входа.

ROOT — обзор крупных бизнес-областей, а max_elements — верхняя граница, не цель заполнить корень локальными результатами. Содержательный составной бизнес-родитель с общей целью/семейством данных/методом и уже структурированными различными детьми допустим при неравных размерах и нескольких результатах. scope_cohesion shape/context_required — повод для смыслового review, не доказательство независимости или приказ расплющить родителя. Зафиксируй фактический basis сохранения/разделения; unknown barriers не доказывают независимость. Не ослабляй независимые source-product guards, pins, переменные, control и неизвестный контекст; не создавай общую пустую обёртку для несвязанных областей.
Каждая рабочая терминальная модель с доступным существующим T/V/Tree endpoint должна иметь хотя бы один содержательный видимый data-result для инспекции. Рабочая терминальная роль сама является основанием results, даже без внешней линии; остальные результаты добавляются только по реальной цели. Для фильтра основным выбирай фактически доказанный true/matching выход по конфигурации, портам и связям, не первый порт и не name-only regex; ложную ветвь не выводи без отдельного назначения. Нужный терминальный результат дочерней группы передай через существующий results до подходящего рабочего родителя. Исходные порты/API/операции не удаляй. Не активируй этим __Archive и невыбранные/dormant unknown.
Outputless действия сохраняют существующий completion SyncOut → OutputNode.SyncIn, но сигнал завершения не является dataset для просмотра. Объедини экспорт с содержательной предшествующей подготовкой, выбери её существующий data-output через results и completion действия; сохрани исходный маршрут/порядок. Export-only группа с данными лишь извне не получает results из чужого узла: guard членства сохраняется. Перегруппируй по смыслу либо сообщи конкретную блокирующую limitation читаемого интерфейса; не вводи input-passthrough, фиктивный пустой dataset или новые вычисления.
При приёмке каждой рабочей терминальной группы назови конкретный dataset endpoint либо блокирующее ограничение; completion отдельно доказывает маршрут завершения. Технически допустимый legacy-план без results не является смысловым PASS обещанного читаемого результата.


## Дополнительные поля проекта

Новый `propose` по умолчанию задаёт max_elements=10, max_ports=4, max_depth=5, require_submodels=true и `module_count:{min:2,max:5}`. Число включает все собственные Unit, включая вспомогательные/невыбранные, без библиотек. Для расширения: `module_count:{min:2,max:6,user_request_basis:"Пользователь явно запросил шесть собственных модулей; конкретное основание..."}`. Это проверка явных данных авторизации, не криптографическое подтверждение человека. Min остаётся 2; max>5 без непустого user_request_basis отвергается. Generic quality exceptions не содержат module_count. Цели без этого optional поля сохраняют прежние правила, editorial остаётся только `{kind:"editorial"}`. Истинная авторизация берётся из поручения пользователя, не из выдуманного basis агента.

`package_metrics` и `module_plan_table` описаны в [принципах](design-principles.md#проект-и-проверяемые-границы). Input/output считаются отдельно; сервисы отдельно; raw inherited — только declared XML delta, effective API неизвестен. Новый портовый ориентир — четыре, но source/archive нулевые стороны допустимы по роли. Balanced partition — диагностический кандидат, не план вычислений. Таблица humanplan.md включает показатели каждого собственного модуля и pending части проекта. Все поля метрик входят в analysis/prediction hashes.

Bind/preflight/prediction используют один свежий анализ и одну validated rebuild-проекцию на публичный вызов. Переиспользование локально этому вызову; глобального кеша между вызовами нет. Следующий вызов заново проверяет source/dependency facts.

Flow сохраняет точные identity-T transitions. Узкий доказанный native fixed rename на входе при explicit SyncThroughColumns=false дополнительно показан отдельным `semantic_boundary_step`: source identity, исходный XML настроек, hash, доказанные source field/type и виртуальные рёбра. Он не является identity transition, новым XML оператором, разрешением перемещения или Archive и не добавляет field-level computational dependencies. Неполный/динамический/неизвестный mapping и контекст остаются конкретными barriers. Непустой кеш ColumnDefs, отсутствующий или false Sync сами не доказывают фиксированную проекцию.


Локальное переиспользование анализа/projection связано с исходным пакетом, roots, authoritative delivery context и метаданными собственных References.xml. Эти факты проверяются перед чтением кеша и публичным успехом; изменение источника или reference metadata даёт STALE_ANALYSIS. Целевые библиотечные пути только нормализуются лексически, их состояние не проверяется. Копия одинаковых байтов в evidence с тем же authoritative context даёт тот же анализ ресурсов; без override используется фактическая папка копии. package_metrics сообщает limit_basis: analysis/editorial использует advisory_defaults, prediction/check-design структурной цели — quality_goal с её max_elements/max_ports/max_depth и exact scope_limits/basis. Стороны портов проверяются отдельно. Неизвестный effective API остаётся unknown; точная source-bound сохранность исходного opaque вызова или исходной локальной цепочки native Ref учитывается отдельно и не скрывает другую известную широкую модель/ссылку на том же экране.

Native family grouping остаётся `structure`: optional `catalog_relocations.callers` не создаёт новую публичную операцию. Fresh family proof использует фактические compiled destinations; actual revalidation проверяет исходные declaration/base/callers/bindings/views и retained source anchors. Отдельные source/API fingerprints в `catalog_families.api_evidence` не заменяют permission, topology, исходный consumer contract или numeric quality goals. [Узкий контракт](catalog-families.md).

Канонический `max_interface_ports` проверяет только модели/references, каждую сторону отдельно; raw максимум всех узлов сохранён как диагностика. Unknown effective API даёт `null`, без fallback к declared/raw counts. Новый, изменённый или недоказанный API даёт блокирующий `PORT_LIMIT_UNVERIFIED`; исключение точного source-bound сохранения исходного external opaque описано в контракте API. Fresh current API evidence применяется согласованно в analyze/prediction/check-design/original_metrics; `raw_inherited_unknown` и workload/movement uncertainty остаются независимыми. Проверка сохраняет вычисления и API атомарных операторов. [Точный контракт и freshness](interface-api.md).

Планирование начинается с [public planning discovery](planning-discovery.md): `search-boundary`, observational `inspect --operation modules` / `decisions --section modules`, затем explicit native validate/bind. Search candidate не public plan/approval; нужны semantic names/basis. Module diagnostics не разрешают перенос и старый analysis без раздела означает unavailable, не zero. Для plan-only дай один конкретный whole-package semantic project, validated nearest stage и pending later obligations; новый, изменённый или недоказанный effective API остаётся final barrier; точно сохранённый исходный external opaque при fresh lineage/payload/binding/References proof не означает автоматический partial или PORT_LIMIT_UNVERIFIED. Его API остаётся unknown; известная ширина >4, новые границы и разрешение переноса проверяются отдельно. Отдельные source/body/family/ref/input/closed/scope-input stages и fresh Report/native owner proofs сохраняют вычисления/API; actual final caps и Markdown behavior неизменны.


### Короткий editorial-notes маршрут

Один `propose SOURCE --goal editorial --compact --report NEW_PROPOSAL` возвращает
точные available_note_scopes и две отдельные ветки: prepare_notes с --intent notes
--note-scope MODULE:SCOPE либо prepare_rename_layout с --intent rename-layout.
Выбери ветку по поручению; пустой scope записывается MODULE:. Не делай пустой prepare,
чтобы узнать синтаксис заметок. При нескольких областях передай выбранные --note-scope либо --all-note-scopes для полного порученного покрытия. Это не разрешение автоматически заменить все авторские заметки.

По source-facts заполни authoring.json (все names keep/rename, documentation с evidence и явными текстовыми политиками), затем выполни выданный prepare --authoring/--facts. Generated plan/choices не требуют ручных дополнений. Далее source-aware size-notes → сохранить
его plan по указанному JSON pointer → bind-design → preflight. Используй точные argv
из recipe; все отчёты --compact --report с новыми путями. Затем один конкретный план
включает фактический package_setting_changes (absent MarkdownEnabled не равно false)
и соответствующие технические флаги. После согласования общего плана выполни ready argv begin/stage/check/finish без дополнительных вопросов по операциям.
Правила notes.md о provenance, источниках, размерах и замене заметок, а также runs.md
о contract/permissions/сохранности остаются обязательны перед соответствующей записью;
полный graph-guide для выяснения одной editorial JSON-схемы не требуется.


Prospective `structural_admission` в prediction/preflight отделён от технического
`valid`: он показывает существующие source-product proof и независимые продукты
на rebuilt candidate. Это ограниченный вердикт по source-products, не вся итоговая
цель. `input_debt` различает точное сохранение текущего входного долга и новый/
изменённый finding; ни одна категория не даёт retention authority. Managed
`retained_original_findings` использует только аутентифицированный ORIGINAL baseline,
точные witnesses и действующие predicates. Новый owner не наследует разрешение
соседнего protected owner. Условный source-bound проект сохранения исходного долга
и нужное конкретное согласие можно представить до регистрации; технический PASS
не выдаёт это согласие, новый blocker требует содержательной переработки.
Последующие структурные IDs — только потенциальная работа, не proof admission;
итоговый строгий finish и все guards остаются обязательны.


Hard guard конечного косметического suffix действует только в зарегистрированном
retained_source_context, где существующий strict final assess уже не допускает
данный source-product debt. Editorial и фактический Modules moves=[] не исправляют
этот долг. Если после текущего этапа нет невыполненного потенциального Structure/
Modules/Archive (кроме уже доказанно закрытых отказов), stage получает известный
preflight refusal до apply. Это не изменяет ordinary partial publication без этого
strict-контекста. Её технический результат всё равно не считается full goal PASS;
prospective input-debt факты не заменяют согласие или original-retention proof.
Generic prediction receipts не включают private managed-retention authority;
она вычисляется отдельно в свежем stage preflight по authenticated ORIGINAL.

Planning-index и полные node-facts указывают supported_native_routes и /dossier/native_option_contract. candidate_validation_required=true означает только необходимость авторского partition и свежих bind/preflight: узел не объявляется movable, прежние pins не стираются из facts. Прочитай также rename_policy для manual title и обязательного external/unresolved keep. Native options не меняют исходную цель или лимиты.

