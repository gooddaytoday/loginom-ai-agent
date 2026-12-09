# Узкие потребительские интерфейсы через сквозные подмодели

Сначала исследуй и валидируй реальную decomposition: `boundary_splits`, а также существующий безопасный `transport_unwrap` и переупаковку, если применимо. PASS context guards сам по себе не доказывает, что существует intact-atom partition с ≤4 портами на сторону. При конкретном source-bound неподдержанном контексте либо автоматически доказанном bounded intact-atom barrier агент самостоятельно выбирает wired fallback **до init**, фиксирует диагностику и исходную цель в contract. Обычное поручение улучшить пакет делегирует выбор стратегии агенту; дополнительный вопрос, A/B или согласие именно на fallback не нужны. Остальные ограничения и правила Archive сохраняются.

Поддержанный bounded barrier: один ordinary вычислительный атом **без ModelUnit** напрямую владеет >4 различными исходными OutputNode/API outputs. При unique original predecessor каждого API output любая часть текущего intact-atom `boundary_split`, содержащая этот атом, сохраняет >4 выходов. Например, один T output атома может питать пять исходных API aliases. Код выводит `SPLIT_INTACT_ATOM_OUTPUT_LIMIT` и `split_barrier` (source SHA, atom, original output ports, limit); произвольный текст или пользовательский proof не заменяют вывод по исходному XML. Дочерняя ModelUnit не объявляется неделимым атомом. Если context guards PASS и такого bounded barrier нет, fallback по-прежнему отвергается: нужно доказать допустимую decomposition. Это не утверждение невозможности реструктуризации всеми операторами. Finish заново выводит proof по source SHA и сверяет receipt.

Форма: **неизменённая широкая исходная модель → обычные T Links → сквозные carriers с 1–4 входами и 1–4 выходами → узкие native ReferenceNode у каждого конкретного потребителя → прежние входы потребителя**. Внутри carrier только InputNode→OutputNode; вычислительных узлов и ReferenceNode нет. Исходная модель больше не используется через широкую ссылку. Carrier общий; импорт/вычисления остаются в одном исходнике. У разных потребителей в одном WorkFlow отдельные ссылки; одна ссылка может питать несколько входов своего потребителя.

Это consumer-interface goal, а не уменьшение API исходника. Отчёт сохраняет physical wide metrics, `physical_split:false`, `split_guard`, конкретный `fallback_basis`. Не утверждай «все модели ≤4» или математическую невозможность разреза по отказу текущего оператора.

## Публичный план

`validate`/Structure diagnostics выводят фактические `created_carrier_count`, `created_reference_count` и `new_references` с exact deliveries и co-location obligations. Это количество из проверенного projection, не оценка по ширине source. Если выбранное продолжение блокируется anchored public consumer, исследуй отдельный [managed reference_output_forwardings](reference-output-forwardings.md); conditional route не обещает достижение всех финальных caps. Для catalog base отдельно доступно условное retained-body `source_restructures`, без переноса owner/declaration/callers.

Optional `structure.carrier_projections` — отдельный инфраструктурный этап. Не совмещается с boundary_splits, transport_unwraps, catalog/hierarchy relocations, access adjustments или группировкой в этом же плане.

Этот точный промежуточный этап может временно содержать больше `element_budget` ordinary-узлов, включая >40. Публичный budget по-прежнему только 2–40: приватное transition allowance выводится заново из исходного carrier proof, точного набора ожидаемых узлов и actual inverse всего supplied состояния. Дополнительный флаг или число в JSON не дают разрешения. Лишний узел, изменённый payload, неверная partition, другая область или grouping в этом же этапе отвергаются.

После инфраструктурного stage для широких входов приватного scoped consumer сначала проверь отдельный [input_internalizations](input-internalizations.md): он перемещает существующие narrow Ref/bindings внутрь, действительно потребляя только доказанные identity-T inputs. Затем выполни отдельный source-bound Structure с обычными лимитами: организуй реальные consumer+reference ветви и допустимые остальные узлы. Промежуточный PASS подтверждает correctness, а не достигнутую читаемость. Assessment, check-design и finish продолжают считать **все** ordinary, включая carriers и ссылки, против неизменного `quality_goal.max_elements`; technical classification ничего не вычитает. Не повышай итоговую цель или element_budget ради промежуточного PASS.

До init посчитай по областям: исходные ordinary минус доказанно заменяемые старые ссылки плюс carriers и отдельные ссылки потребителей. Выбери совместимые смысловые port groups без ненужных carriers и проверь будущую иерархию. Source плюс десять carriers — уже одиннадцать ROOT-узлов: обещать поместить их в десять без реальной поддержанной реорганизации нельзя. Если итоговая цель недостижима, сохрани точную диагностику и pending/неполный статус; consumer proof не отменяет screen budget. Самостоятельный выбор стратегии по-прежнему не требует вопроса/A/B.

Отказ одного hierarchy candidate не отменяет независимую структурную работу. Ошибка содержит точные `module`, `scope` (ROOT для корня), scoped `id` и `reason`. Оставь именно защищённый candidate на исходном месте, пересобери полную partition и заново проверь оставшиеся переносы; не удаляй guard и не отказывайся от всего набора из-за одного used vendor base.

```json
{
  "operation": "structure",
  "source_sha256": "SOURCE_HASH",
  "activation_policy": "preserve-original-declarations",
  "element_budget": 40,
  "carrier_projections": [{
    "module": "Unit_0", "id": "wide-source",
    "fallback_basis": "split_event_context_unsupported: сохранить общий start/completion",
    "groups": [
      {"id": "risks", "name": "Справочники рисков", "ports": ["port-1", "port-2"]},
      {"id": "assets", "name": "Справочники активов", "ports": ["port-3", "port-4", "port-5"]}
    ]
  }],
  "modules": [{"id": "Unit_0", "scopes": [
    {"id": "", "members": ["ВСЕ непосредственные узлы projected ROOT"], "groups": [], "notes": []}
  ]}]
}
```

Наборы/имена групп выбирай по назначению результатов. Порты покрывают ровно используемые исходные outputs по direct Links и поддержанным native reference consumers: каждый ровно один раз, 1–4 на группу. Неиспользуемые outputs сохраняются только на неизменённом source API, перечисляются в `unused_source_outputs`. Dormant carriers ради числа выходов запрещены. Source40 с 40 используемыми выходами допускает 10×4; source6 с 5 используемыми — 4+1 с сохранённым шестым исходным выходом.

В `modules[].scopes` перечисли ровно затронутые области: исходный parent WorkFlow источника и места всех потребителей. Полная ordinary-node partition содержит новые carrier/reference GUID; они детерминированы комплектным `carrier_projection.identity(...)`. Собственный XML writer не пиши. Ссылки создаются по `(carrier, scope, consumer)`. Grouping/Modules — следующий source-bound этап; ссылку сохраняй с её потребителем. Перенос carrier отдельно от source, при котором Modules вставляет Ref40 на source, не выполняет цель. Допустимо переносить source+carriers вместе или целый consumer с узкой ссылкой на внешний carrier.

Первый subset: materialized source по точному scoped id с >4 T outputs и доказанной emitted schema; direct consumers и native references того же Unit, включая nested scopes. Пустая схема поддержана при authoritative SyncThroughColumns=true. Cross-Unit исходные refs, неподключённые/неоднозначные/неэквивалентные native ссылки, observers/control у удаляемых ссылок, неподдержанные таблицы, пропуски/дубли портов и stale hash дают отказ до записи. Source visibility/compute/event XML не переписываются.

У ROOT source допустим исходный implicit identity `Guid`, когда атрибут GlobalNodeID отсутствует. Добавлять GlobalNodeID в исходник ради проекции не нужно. Комплектный read-only `carrier_projection.resolve_source_identity(roots, module, id)` проверяет единственность identity среди явных workflow globals, implicit ordinary ROOT identities и известных Connection aliases, не выполняя проекцию. В дальнейшем проверенная placement lineage допускает явный GlobalNodeID, равный прежнему implicit Guid; другое значение, пустой обязательный identity и неоднозначность запрещены. Вложенный Guid без GlobalNodeID не становится глобальным identity автоматически.

## Immutable contract до записи

```json
"consumer_interface_goal": {
  "source_sha256": "ORIGINAL_SOURCE_HASH", "max_ports": 4,
  "source_structure_policy": "verified",
  "sources": [{"module": "Unit_0", "id": "wide-source",
    "fallback_basis": "split_event_context_unsupported: сохранить общий start/completion"}]
}
```

Это top-level поле исходного run-contract. Список/порядок sources и fallback_basis совпадает с первым carrier plan. Проекция — первый этап контракта. Позднее добавление/удаление цели, подмена baseline/источника/основания, понижение уже зафиксированного `require_port_limit:true` и accept_partial не обходят missing routes. Старый физический strict goal несовместим с consumer goal: стратегию выбирают до init. Required results и adaptive obligations сохраняются.

`quality_goal` описывает остальные критерии проекта. Узкий interface-only прогон допускает `quality_goal:{"kind":"editorial"}` вместе с consumer goal; это не обещание полной структурной реорганизации. В полном structural проекте задавай обычный structural quality_goal с require_submodels:true и require_port_limit:false, плюс исходный consumer_interface_goal. После actual proof только портовые findings точных сохранённых fallback sources и неизменённых узлов их computational subtrees переклассифицируются в consumer_port_alternatives: этот заранее выбранный способ удовлетворяет альтернативной портовой цели без handwritten exception/accept_partial. Physical wide counts сохраняются. Другие wide узлы, новые business API, max_elements/depth/module_roots/число модулей, required_results и adaptive не освобождаются. `consumer_interface_goal_satisfied` отражается отдельно от остальных критериев.

## Проверки

Первый inverse проверяет ACTUAL API, полные T sockets, identity routes, ссылки, service bindings, каждую исходную consumer связь. Удаляет только доказанную инфраструктуру, возвращает исходные endpoints. Вычисления, формулы, consumer настройки и link payload берёт из actual; исходной копией их не подменяет. Восстанавливает только заранее доказанные эквивалентные старые reference shells/bindings.

Finish повторно проверяет хешированный stage chain публичными verifiers, переносит идентичности по ledgers. Из актуального consumer endpoint прослеживает full-T identity boundaries/native refs назад через конкретный generated carrier к точному source output. Проверяет исходные API/compute/control, отсутствие full-source references, строгую форму carriers без лишних вычислений/маршрутов. Разрешённые Editorial labels/геометрия/заметки учитывает по проверенным этапам. Только после этого carriers классифицируются technical infrastructure в итоговых metrics. Похожая пустая модель без source-bound proof не освобождается от empty-group guard.

Отчёт: source port→carrier input/output→reference output→consumer input, инфраструктура, physical wide counts, `physical_split:false`, `consumer_interface_goal_satisfied`. Native Loginom execution офлайн не доказан.

## Проверенная внутренняя структура источника

При делегированной реорганизации source body агент самостоятельно задаёт `consumer_interface_goal.source_structure_policy:"verified"` до init. Поле входит в исходный contract digest; менять режим в начатом run нельзя. Omitted сохраняет прежнюю неизменность source Component/API и прежнее покрытие исходного subtree. Иные значения, включая null, не поддержаны.

В verified режиме computations сохраняются транзитивно: каждый реальный source→snapshot заново проходит поддержанный operator-owned verify и `decisions.check_design` с `correctness_valid` и совпадением actual/predicted topology. Только затем используется ledger. Проверяются hashes плана, design, source/snapshot и полная цепь до фактического final XML. Это не новый универсальный XML inverse: Structure не получает выдуманного полного tree inverse, вычисления из исходной копии не подставляются. Archive/detach не получает права менять вычисления защищённого source.

`public_api_manifest` строится из исходного фактического source/subtree со всеми XML-документами. Уже существующий private-consumer proof отличает приватный outer API от public/reused/unknown контекста; сомнение сохраняет API консервативно, с причиной. Само mvInternal не доказывает внешнюю публикацию. На каждом этапе проверяются исходные identity/declarations, outputs и service API/sockets; inputs защищённого API остаются точными. Сокращать private retained-source inputs можно только fresh input_internalization либо существующим private Modules proof до записи. Leaf computation/control/catalog/view payload сохраняют независимые per-stage verifiers.

Consumer alternative в verified режиме относится только к точному зарегистрированному source API. Wide outputs обслуживаются доказанными narrow routes; public/reused wide inputs сохраняются по manifest и явно отражаются в `preserved_public_wide_inputs`. Private source inputs>4, исходные потомки и новые private groups не получают waiver. Elements/depth/module caps остаются прежними.

Whole source и его carriers сохраняют общий scope. Для переноса вместе допускаются только exact canonical narrow-carrier Ref Engine@GlobalNodeID и его exact binding, доказанные native proof до и после relocation. Каждый actual feed source переходит в ту же группу, Ref/binding/schema/fanout сохраняются. Generic refs, full-source refs, неизвестные observers и перемещение carrier отдельно не разрешены; used public catalog Base остаётся привязан к владельцу. У исходного implicit ROOT source сохраняются тот же Guid и отсутствие GlobalNodeID; его место доказывает fresh ledger. Это специальная object lineage, а не расширение native global resolver. Explicit GlobalNodeID в verified режиме сохраняется точно.

Для ordinary внутренней группировки native local Vendor base служит явный selector `source_restructures:[{"module":"Unit_0","id":"source/owner/base"}]`. `id` — полный существующий scoped path; перечисли **каждого** causal base owner редактируемых WorkFlow, включая зарегистрированный source ancestor. Base, declaration, caller и их owning scope/module остаются на месте, исходные identity/API сохраняются без GlobalID promotion. Selector разрешён для no-caller base или exact same-owner native empty Exec; actual derived/Loop/override, cross-scope callers и unknown contexts отклоняются. Carrier/input/unwrap/split prestages остаются отдельными этапами со своими прежними guards.

Empty Exec имеет только native `TBGExecNodeComponent` с точным alias и либо без override, либо с единственным пустым native derived InputSockets. Ordered T input/output ports совпадают с base; единственная canonical BaseNode service binding явно `Activatable=false`. Declaration допускает native `Targets="ctDerivedNode"`; неизвестные enum/config не интерпретируются. Parent-local ModelViews observation допускается только по уникальному фактическому producer/viewer/port route; base, viewer/config и link payload сохраняются. Явные globals и coowned inner views проходят существующий relocation proof, независимые public/reused/Connection/unknown pins сохраняются. Все XML расширения, включая `.XML`, участвуют в проверке observers.

Standalone bind/validate использует явный native proof. Contracted stage дополнительно требует исходный `source_structure_policy="verified"`, исходный contract digest и fresh **initial-descendant** manifest lineage: выбранный существующий base должен по-прежнему находиться внутри того же зарегистрированного source. Один текстовый prefix, sibling или новый substitute не даёт разрешения. Без selector прежний subtree pin сохраняется; legacy contract отклоняет selector до записи. Actual graph/leaf/boundary и topology proofs предшествуют разрешению только выбранных WorkFlow Item body differences; unselected bodies, headers, service API, declarations, caller и metadata остаются точными.

Allowance относится только к descendant pin каждого доказанного causal owner. Независимый вложенный Base, public/reused child, Connection и остальные pins не снимаются. Проверка сначала сохраняет точные headers/API/metadata, затем существующий actual `verify_scope` доказывает graph, native boundaries, каждый original leaf payload и placement. Только после этого vendor-base comparison допускает различия **детей конкретных доказанных WorkFlows**; остальные Component/ModelUnit поля, declarations, siblings и все другие bases сравниваются по-прежнему. Receipts не заменяют эту проверку.

Masking удаляет только доказанные Item bodies известных Nodes/Links/ServiceNodes/ServiceLinks/Annotations. WorkFlow/container attributes, text, неизвестные children/siblings и unselected nested headers сохраняются строго; meaningful Item tails не поддержаны. Такой текст не получает исключение вместе с graph body.

Scoped selector имеет вид `carrier_projections:[{"module":"Unit_0","id":"owner/nested-source","fallback_basis":"…","groups":[…]}]`. Source и новые carriers остаются в одном исходном parent WorkFlow. Для nested source без GlobalNodeID допустимы только локальные ordinary feeds; его Guid не становится global identity. Generated carriers имеют явный уникальный GlobalNodeID, а native resolver сохраняет строгий прежний контракт. Внутренний OutputNode — service endpoint своего фактического owner WorkFlow; одноимённый ROOT service/link не заменяет nested delivery. Отчёт и ledger используют полные scoped identities, XML endpoints — локальные GUID.

Joint ancestor/nested projections проверяются одним полным actual inverse после удаления всей временной инфраструктуры. Native full Ref вне **собственного** source subtree может находиться внутри другого выбранного source: retirement допускается только для exact canonical private Ref/binding с fresh `replace_reference` proof. Public/opaque shells и meaningful tails, включая non-XML whitespace, отвергаются до записи. Source API, computations и independently protected descendants сохраняются.

В pure carrier/input prestage изменения внутри ROOT native vendor base без actual callers/override допускаются только после полного inverse фактического XML: удаляется/возвращается ровно доказанная инфраструктура, восстанавливаются только разрешённые координаты, затем сравнивается весь original infoset и строго проверяются vendor bindings. Leaf/control/catalog/view payload, declarations, API, неизвестные WorkFlow/container metadata и остальные bases не маскируются. Ordinary `source_restructures` остаётся отдельным явным этапом и не совмещается с prestage.

После private input consumption текущие доставки могут стать shared внутри вложенной модели. Выбирай отдельный [reference_specializations](reference-specializations.md), затем следующий scoped input stage; повторная обработка сопоставляет current delivery целиком, не исходный Link Guid отдельно. Fresh private native split может заменить unregistered consumer shell owning parts, сохранив все original input routes/child API; registered source остаётся обязательным. Этот механизм не ослабляет native split guards или caps и не является generic removal permission.

Планирование начинается с [public planning discovery](planning-discovery.md): `search-boundary`, observational `inspect --operation modules` / `decisions --section modules`, затем explicit native validate/bind. Search candidate не public plan/approval; нужны semantic names/basis. Module diagnostics не разрешают перенос и старый analysis без раздела означает unavailable, не zero. Для plan-only дай один конкретный whole-package semantic project, validated nearest stage и pending later obligations; новый, изменённый или недоказанный effective API остаётся final barrier; точно сохранённый исходный external opaque при fresh lineage/payload/binding/References proof не означает автоматический partial или PORT_LIMIT_UNVERIFIED. Его API остаётся unknown; известная ширина >4, новые границы и разрешение переноса проверяются отдельно. Отдельные source/body/family/ref/input/closed/scope-input stages и fresh Report/native owner proofs сохраняют вычисления/API; actual final caps и Markdown behavior неизменны.


For explicit `mode: exact_consumer_fallback`, use `carrier_projection.plan_exact_consumer(source, sources)` before begin to obtain the existing carrier plan and immutable full occurrence demand_map. Equal scoped consumer incidence defines disjoint cohorts<=4; every consumer Ref exposes exactly its demand. Fresh map/replay/inverse proof is mandatory. Original wide owner remains; physical_split=false, preferred physical/native debt remains visible. Always explicit partial_original_goal, no required-step/result/layout/meaningful-D waiver. [Callable and occurrence schema](modules.md#exact-consumer-offline-fallback).


Exact-mode Editorial prelude: the immutable consumer_interface_goal (including
ORIGINAL source SHA and complete occurrence demand_map) must be sealed before
ANY write. Only `Editorial* -> ONE carrier projection` is supported before that
projection. Every Editorial prefix stage needs authenticated source/plan/design/
snapshot/number/status/current-implementation/history pins and a fresh actual
Editorial inverse; saved verified flags or warm cache hits grant no authority.
The candidate plan binds CURRENT input, while the goal still binds ORIGINAL;
current cohorts/deliveries must match the original occurrence map exactly.
Canonical stage_delivery_context/dependencies/design resource checks remain
separate: snapshot-path Editorial inverse reports do not prove resource context.
Archive/Structure/Modules or unknown prefixes are finite unsupported barriers,
even when package bytes are unchanged; they confer no generic prestage rights.
A second projection is refused before write and on replay. Legacy consumer goals
retain projection-first ordering. This is no native/new rename/source-context/
restructure permission or cap waiver; explicit partial completion remains required.
