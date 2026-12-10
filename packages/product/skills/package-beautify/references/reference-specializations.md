# Специализация узких native ссылок

Optional `structure.reference_specializations` — отдельный pure prestage для shared narrow Ref. Агент самостоятельно выбирает пригодные private consumers в рамках порученной структурной работы. Прямой input_internalization shared Ref по-прежнему отвергается. Сначала докажи native carrier/Ref/binding, все selected inputs/inner uses и отсутствие неизвестных XML observers; затем специализируй, и только следующим отдельным stage потребляй private inputs.

```json
{
  "operation": "structure",
  "source_sha256": "CURRENT_SOURCE_HASH",
  "activation_policy": "preserve-original-declarations",
  "element_budget": 10,
  "reference_specializations": [{
    "module": "Unit_0",
    "reference": "owner/shared-ref",
    "consumers": ["owner/private-a", "owner/private-b"]
  }],
  "modules": [{"id": "Unit_0", "scopes": [{
    "id": "owner",
    "members": ["ALL_EXACT_POST_STAGE_ORDINARY_IDS"],
    "groups": [], "notes": []
  }]}]
}
```

Ref и selected consumers имеют один фактический parent WorkFlow. Producer — уже доказанный canonical carrier в том же Unit; другая доказанная область допустима. Reports и ledger используют полные scoped id, XML endpoints — локальные GUID. Все selected consumers должны пройти fresh private materialized/input proof со **всеми** XML, включая `.XML`. Public/reused/unknown context не угадывается по одному Visibility.

Старый Ref и binding всегда остаются. При residual deliveries они сохраняют все residual uses; без residual старый Ref обслуживает первого selected consumer по лексикографическому id. Для остальных групп создаются только deterministic native Ref/binding clones на **тот же** carrier. Импорты, computations, carrier и consumer API не копируются; Ref→Ref не вводится. Новые Ref и bindings отражены в `generated_infrastructure`, все ordinary входят в actual metrics. Ledger сохраняет старый Ref и считает новые workflow objects; removal/replacement здесь запрещён.

Публичный путь: `bind` → `preflight` → `stage` → `check-design`. Отдельного CLI operation нет. `reference_specialization.validate/rebuild/report/verify_inverse` — штатный backend. В отличие от старых carrier/input helpers, returned `state.roots` — **original** XML: post-stage roots берутся из возвращённого `data`, а не из этих исходных roots. Собственный XML writer не пиши. Public pipeline связывает исходные retained objects по точным module/kind/scoped id после fresh actual inverse; XML pre/post comments/PIs, tails, annotations и payload сохраняются. Layout XY разрешены только в exact selected parent scopes.

Scope list и post-node sets точны; grouping, input consumption, source_restructures и прочие prestages/relocations в том же плане запрещены. Только fresh full inverse и exact infrastructure sets дают temporary allowance данного affected scope; публичный budget остаётся 2–40, итоговые numeric goals не меняются. Произвольный флаг/count не даёт исключения. ROOT native vendor ancestor first subset остаётся прежним operation-specific no-caller context; ordinary source_restructures caller permissions не переносятся на prestage.

## Current delivery obligations

Каждый ORIGINAL projection route хранит отдельный ключ `(module, original scope, link Guid, target Guid, target port)` и исходные source/carrier/source-port obligations. Свежий input proof заменяет только совпадающий **CURRENT** `(module, scope, link Guid, target, input)` на **все** его inner uses. Следующий input stage может сделать то же для уже внутренних targets. Один Link Guid в другой области не подменяет доставку; untouched fanout и service OutputNode сохраняются по owner lineage. Specialization меняет только source Ref данной delivery, сохраняя obligation того же carrier. Каждый stage заново проходит public verify, check_design/topology, hashes, receipt equality и ledger; final actual trace идёт назад через Ref → carrier → original source. `consumer_count` сохраняет число исходных routes, `current_delivery_count` отражает текущий fanout.

Fresh native `boundary_split` может удалить только private unregistered shell: exact report/inverse и ledger `remove_boundary/boundary_split` обязательны. Public/reused/observed shell, registered retained source и его API не получают retirement permission. В verified mode private manifest entry удаляется только для этого shell; все original child origins/API остаются. Каждый old input принадлежит ровно одному native part, поэтому current direct consumer или prior inner-use target заменяется на этот part с теми же Link Guid/port/source/carrier. Missing/wrong part feed, stale receipt или forged retirement дают отказ. Split/input stages могут следовать в обоих допустимых native порядках; правила native split, включая >4 boundary, отсутствие Ref внутри split shell и запрет shared input across parts, не ослабляются.

Initial contract.json сравнивается до раннего no-goal return, когда evidence существует. Удаление policy либо всего consumer goal с rehash mutable state не меняет исходный контракт; truly legacy no-goal/no-evidence совместим. Omitted policy сохраняет прежнюю immutable source semantics и не даёт нового private-shell retirement permission.

Нативное открытие и выполнение не проверяются этим offline proof.
