# Приватные входные зависимости

`structure.input_internalizations` сокращает полные identity-T входы приватного materialized consumer. `references` переносит существующие узкие native Ref и их bindings из одного parent WorkFlow внутрь потребителя. Для каждого Link из `deliveries` оператор создаёт отдельный carrier 1/1 в parent WorkFlow и native Ref внутри consumer. Через `delivery_groups` можно перенести от двух до четырёх поставок разных T-выходов одного producer в один carrier и один Ref. Во всех случаях исходный producer и остальные поставки сохраняются. Оператор проверяет точное происхождение каждой таблицы, её схему и всех внутренних получателей.

Агент самостоятельно выбирает этот путь для широких **входов** приватного потребителя; [carrier_projections](carrier-projections.md) решает широкие **выходы** сохраняемого source. В consumer режиме допустима последовательность carrier → private inputs → обычный Structure → Modules. При уже согласованном улучшении пакета отдельное разрешение на этот технический выбор не требуется. Нельзя автоматически считать ROOT Ref или вложенную широкую модель готовой итоговой структурой.

## Публичный план и команды

```json
{
  "operation": "structure",
  "source_sha256": "CURRENT_SOURCE_HASH",
  "activation_policy": "preserve-original-declarations",
  "element_budget": 10,
  "input_internalizations": [{
    "module": "Unit_0",
    "consumer": "private-consumer-guid",
    "references": ["existing-ref-guid"]
  }],
  "modules": [{"id": "Unit_0", "scopes": [
    {"id": "", "members": ["ALL_POST_STAGE_ROOT_NODE_GUIDS"], "groups": [], "notes": []},
    {"id": "private-consumer-guid", "members": ["ALL_POST_STAGE_SCOPED_INNER_NODE_GUIDS"], "groups": [], "notes": []}
  ]}]
}
```

Это обычный публичный `structure` plan: подготовь `bind` → `preflight` → `stage` → `check-design` по [контракту этапов](runs.md). Отдельной публичной операции и CLI-флага нет. `input_internalization.validate/rebuild` — комплектный proof backend, а не повод писать собственный XML writer. Стандартный путь применения — `run_manager.stage` с exact source-bound design. `decisions.registry` регистрирует оператор `input_internalization`; существующий Ref в ledger получает `action:"change"` и реальный новый scoped id, никогда removal/replacement.

Укажи одиночные поставки в `deliveries`. Для группировки используй запись следующей формы внутри строки consumer. Одну доставку указывай один раз.

```json
"delivery_groups": [{
  "name": "Справочные таблицы для оценки",
  "deliveries": ["first-ordinary-link-guid", "second-ordinary-link-guid"]
}]
```

Каждая группа получает один carrier с отдельным входом и выходом на каждый исходный порт и один native Ref с одним binding. Сравни число физических узлов в parent и consumer для одиночных и групповых поставок. Учитывай ширину обоих интерфейсов. Включай в группу только доказанные независимые T-выходы одного producer, связанные с одним consumer. Одинаковые схемы и совпадающие названия портов сами по себе не подтверждают происхождение данных.

Перечисли ровно затронутые parent WorkFlow и внутренние области выбранных consumers. `members` — полные ordinary-node наборы **после** prestage; `groups:[]`, `notes:[]`. Авторские заметки сохраняются на месте без редакционного изменения. Carrier projections, boundary splits, transport unwraps, catalog/hierarchy relocations, access adjustments и обычные группы Structure в поле `groups` запрещены в этом плане. Следующие этапы получают новый source hash и обычные ограничения.

## Поддержанные границы

- Consumer, выбранные Ref и direct deliveries находятся в одном точном parent WorkFlow одного Unit; вложенные scopes поддержаны. Consumer приватен, материализован, без inherited/unknown outer context, публикации, protected/public API или внешнего reuse/base/caller.
- Каждый Ref точно разрешён в единственный узкий wired identity carrier с 1–4 входами/выходами, действительными feed Links и authoritative schema. Существующий binding единственен и точен. Все ordinary deliveries выбранного Ref ведут только выбранному consumer; неизвестные uses/observers, включая non-Unit XML, запрещены.
- Каждый удаляемый вход имеет единственный внешний feed, четыре согласованные API/socket записи и хотя бы один действительный внутренний use. Full-T `SyncThroughColumns=true` поддержан с точной source schema либо нативным пустым `ColumnDefs`; marker допускает нативное отсутствие `Virgin`. Mapping/drop/rename, false Sync, unknown metadata, InputNode control/unknown GUID observations и коллизии отвергаются.
- Весь Ref атомарен: unused/unsupported delivery запрещает перенос этого Ref целиком. Независимый поддержанный Ref можно выбрать отдельно; неподдержанный Ref и его внешние зависимости остаются целиком на месте.
- Внутренняя публикация/каталоги/reuse дочерних объектов не являются автоматически использованием удаляемого **внешнего** API. Typed guard проверяет точную outer identity; child context сохраняет место и payload. Это не исключение всего поддерева из проверки неизвестных наблюдений.

Собственное объявление `ModelUnit/ModelViews/Nodes/Item@GlobalNodeID` с отдельным Guid допускается локальным proof, если это ровно unresolved `catalog_view` по фактическому элементу/XPath, модулю, фактическому parent scope и полному scoped consumer. Global identity единственна во всех атрибутах и тексте **всех** XML пакета, включая non-Unit XML. Native контейнеры, viewer/link identities и endpoints однозначны; входящий native Link замкнут от ordinary inner node/output к viewer/input, имеет согласованный тип и точный native shell. ModelViews не может наблюдать InputNode или внешние input identities. Остальные unresolved наблюдения по-прежнему запрещены. Payload viewer допускается только как целиком сохраняемое поддерево: actual inverse проверяет все параметры, Links и порядок ModelViews. Это не разрешает перенос Connections или viewer и не ослабляет другие операторы.

Для read-only проверки outer context комплектный вызов: `private_consumer(node, module, consumer_scoped_id, dependencies.build(roots, extra_xml), documents=[*roots.values(), *extra_xml.values()])`, где `extra_xml` содержит разобранные **все** XML ZIP entries вне `module/Unit.xml`. Четырёхаргументный вызов не имеет доказательства полноты документов и консервативно отвергает unresolved own-view declaration. Outer PASS означает только доказанный private context; полные feed/input/operator guards проверяет fresh `validate`, который сам загружает все XML. Диагностическая проверка не требует rebuild пакета.

Если проверка выбранного входа останавливается на повторном идентификаторе порта, проверь точные адреса всех его употреблений. Для нескольких независимых нативных владельцев можно указать в строке потребителя `"allow_scoped_port_aliases": true`. Переход разрешён лишь для совпадений с полной локальной цепочкой табличного входа в другой области. Проверяются нативная цепочка владельцев и контейнеры, внешний Link, четыре API/socket записи и все внутренние связи. Повторная проверка всего XML пакета разрешает только эти конкретные атрибуты. Неизвестное употребление, текст, неоднозначная цепочка или неподтверждённая поставка останавливают этап. По умолчанию действует обычная проверка уникальности. При успешной проверке `scoped_port_aliases` в отчёте перечисляет доказанные области и количество привязок. Флаг относится к снятию выбранного входа. Проверки удаления Link и переноса Ref действуют отдельно.

Каждый исходный inner Link сохраняет GUID, порядок, цель, имя и остальной payload; меняется только источник с InputNode на тот же перенесённый Ref/output. Удаляются только доказанные external Links и четыре соответствующие входные записи. Ref и binding перемещаются как реальные элементы без изменения identity.

## Проверка и итоговая цель

Fresh source proof и actual inverse обязательны также для `quality.validate(..., modules=...)`. Inverse проверяет фактический Ref/binding, каждую внутреннюю доставку, отсутствие старых inputs/deliveries, затем перемещает реальные элементы обратно на исходные позиции и возвращает только доказанные входные записи/внешние Links. Полный source XML/envelope сравнивается; вычисления из source copy не подставляются. Отчёт `input_internalizations` содержит inputs, исходные scopes, Ref, старые Links и **все** исходные inner-use targets; `source_locations` снимается до переноса.

Временное приватное allowance выводится только после точного inverse и node sets. Оно допускает уже крупный parent/consumer interior, включая >40, при публичном `element_budget` только 2–40. Итоговый quality goal считает все реальные nodes/Refs/carriers с неизменным budget; технический PASS prestage не означает достижения исходной цели.

Immutable consumer goal заново проигрывает fresh proof/inverse, stage/plan hashes и actual ledger через последующие Structure и Modules. Каждая старая delivery/input превращается в обязательство сохранить **все** исходные внутренние цели; итоговая проверка проходит назад через фактические narrow Ref → carrier → source. Непотреблённые внешние deliveries сохраняют прежнюю строгую проверку. В legacy режиме (source_structure_policy omitted) consumption любого текущего retained source из `consumer_interface_goal` отклоняется на contracted preflight **до записи**, с учётом проверенной lineage. Source compute/API и final quality caps не получают исключений.

Добавь поясняющую заметку на экран carrier при документировании. Проверка формы принимает штатную заметку только для carrier, происхождение которого подтверждено в зарегистрированной цепочке этапов. Проверка цепочки этапов сохраняет точные связи и отдельно проверяет план и содержимое редакционного этапа.

Нативное открытие и выполнение офлайн не проверяются.

Исключение из legacy запрета consumption retained source задаётся только исходным `consumer_interface_goal.source_structure_policy:"verified"`. Агент выбирает его до init при делегированной внутренней реорганизации. Сначала actual initial public/reused/unknown API manifest защищает исходные obligations; затем fresh `private_consumer` со всеми XML и полный native input proof подтверждают именно приватный текущий boundary **до записи**. Public/reused/unknown retained-source inputs не сокращаются. На каждом этапе заново проверяются operator verify, design correctness/topology и protected API; ledger не заменяет доказательство. Outputs/service API и leaf computations сохраняются, private source inputs>4 и новые/вложенные wide groups не получают quality waiver. Omitted режим остаётся прежним.

Scoped план использует `consumer:"owner/private"` и `references:["owner/ref"]`: существующие Ref и consumer обязаны иметь один parent scope, тогда как canonical carrier может находиться в другой уже доказанной области того же Unit. Полные source/reference/consumer scopes сохраняются в report/ledger; локальные XML endpoint GUID не подменяются строками пути. Own ModelViews proof выводит owner record из фактического parent scope и полного id и по-прежнему требует все XML. Публичные ROOT selectors без `/` совместимы с прежней формой. В consumer goal nested sources требуют исходный `source_structure_policy:"verified"`; omitted сохраняет прежний ROOT-only контракт. Итоговые caps и budgets не расширяются.

Для shared narrow Ref сначала используй отдельный [reference_specializations](reference-specializations.md): старый Ref/residual сохраняется, только private distribution получает deterministic canonical clones. Затем отдельный scoped input stage может рекурсивно потреблять текущие inner-use inputs. Fresh current-delivery map сопоставляет module/scope/link/target/input целиком, сохраняет все fanout и OutputNode owner lineage; original route/source/carrier не заменяются. Native private boundary split перенаправляет old input ровно в его owning part, не теряя child computation obligations. Registered source и protected APIs не могут retire; legacy omitted mode остаётся строгим.

## Прямая доставка без существующего Ref

В строке можно указать `deliveries:["original-ordinary-link-guid"]` вместо `references`. Допускаются оба массива вместе, если они потребляют разные входы; хотя бы один массив непустой. `deliveries` содержит локальные GUID ordinary Links выбранного parent WorkFlow, а `references` — полные scoped ids существующих Ref. Service links, parent InputNode, V, чужая область, повторная доставка или два claims одного входа отвергаются. Для parent InputNode отдельно исследуй [scope_input_projections](scope-input-projections.md); этот путь сохраняет исходный API.

Исходный ordinary producer определяется только свежими native фактами выбранного output, без правил по Engine или имени. Новый carrier имеет собственный новый GlobalNodeID; у исходных узлов identities не меняются. Новый ordinary feed сохраняет точный исходный output endpoint. Все старые внутренние uses, включая OutputNode и fanout, переходят на inner Ref; остальные доставки producer и вход V остаются прежними. Например, 4T+1V превращаются в 3T+1V после удаления одного доказанного T входа. Широкие outputs потребителя проверяются отдельно.

`generated_deliveries` в отчёте перечисляет original delivery/source endpoint и новые carrier/global/reference/feed/binding/input/output identities. У группы общие carrier, reference и binding. У каждой поставки отдельные feed и порты. Итоговая проверка доказывает исходный producer и его точный порт для каждой пары портов carrier. Это не перемещение старого Ref. Actual inverse отдельно проверяет и удаляет фактические новые объекты, возвращает только прежние interface records/feed/inner sources и сравнивает весь исходный infoset. Исходный producer, consumer и ModelViews не подставляются из сохранённой копии поверх actual XML.

`check_contract` заново проверяет source/plan/snapshot hashes, operator inverse, design/topology и ledger на каждом этапе. `direct_input_infrastructure` следует за carrier, Ref, consumer, первоначальным producer и каждой inner target через реальную вложенность и Modules. Обратная трассировка заканчивается только на точном текущем расположении исходного `(module, scope, node, port)` output; одинаковая пустая схема другого endpoint не доказывает идентичность. Только эти доказанные generated scopes исключаются из `empty_group` и получают роль `direct_input_carrier`; авторские похожие модели сохраняют обычные проверки. Все физические nodes/service nodes/Refs учитываются, workload и final caps не расширяются.

Неизменённый local ModelViews может наблюдать ancestor output только через однозначный native Link с реальными согласованными producer/output и viewer/input. Разрешается конкретный SourcePort/@NodeGuid в этой области, а не произвольный Guid/alias/GlobalNodeID или непрозрачный payload. Closed context по-прежнему запрещает actual callers. Весь исходный subtree ModelViews проверяется actual inverse.
