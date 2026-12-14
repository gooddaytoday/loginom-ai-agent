# Scoped input forwarding

Optional `structure.scope_input_projections` — отдельный pure prestage. Он представляет один существующий табличный вход private materialized owner через native identity carrier и Ref в том же workflow. Выбранные Links сохраняют Guid, target, payload и fanout; меняется только SourcePort. Исходные owner API, outer feed, computation и synchronization остаются точными.

```json
{"scope_input_projections":[{"module":"One","scope":"process/private-owner","input":"table-input-guid","deliveries":["existing-inner-link-guid"],"carrier_name":"Shared preparation","reference_name":"Prepared input"}]}
```

План содержит operation=structure, source_sha256, activation_policy и полный обычный modules/scopes partition фактического post-node set; groups/notes пусты. Carrier/Ref — новые ordinary элементы, binding/feed — новые native links. Не смешивай stage с grouping, другими prestages или relocation fields. Raw helper использует operation=scope_input_projection; это не отдельная public package operation.

Private selection проверяет фактические ancestors, declarations, callers, views и все XML (включая .XML). Public/reused/unknown owner, control/context ambiguity, преобразующие/частичные schemas, opaque identity observers и неизвестные оболочки отклоняются. Native decoder требует точное same-owner InputNode ↔ owner full identity-T socket соответствие; open SyncThroughColumns=true не означает пустую таблицу. Он также читает доказанные новые mvInternal boundaries, не расширяя private raw selector. Никакие virtual sockets не записываются.

Публичная проверка сначала сравнивает полный ACTUAL member set и Unit data ↔ actual roots, затем допускает только стандартное удаление соответствующих Unit.bin/PackageIndex.bin и matching PackageIndex BinFile. Остальные binaries/extra XML/index metadata/comments/PI строгие. После этого inverse использует клоны ACTUAL Unit documents и восстанавливает только direct selected-parent original Nodes/ServiceNodes/Annotations XY и собственные XY generated carrier/Ref. Width/height, nested positions, meaningful text/tails, API, schemas, Engine и неизвестные поля не маскируются; исходные вычислительные bytes не подставляются. Raw actual_data contract остаётся точным и отдельно не получает cache allowance.

Следующий обычный Structure может поместить carrier upstream, Ref вместе со всеми его потребителями downstream. Fresh central native proof и full identity-T boundary trace должны вести к тому же original scoped InputNode/port; carrier→Ref входит в logical quotient DAG. Producer/Ref identity и nonactivating binding сохраняются. Unique implicit ROOT identity допустима только по native resolver; nested source без explicit GlobalNodeID не становится глобальным.

Contracted run проверяет source/plan/design/snapshot hashes, canonical delivery context, fresh actual inverse/design/topology, ledger и каждый текущий delivery на каждом этапе, включая Modules/Editorial. Отдельный `scope_input_infrastructure` report позволяет убрать empty_group только для exact freshly proved generated carrier. Это работает и без consumer_interface_goal. Authored empty/lookalike остаётся нарушением; consumer alternative и covered_physical_nodes не расширяются. Внутри registered retained source требуется initial consumer_interface_goal.source_structure_policy=verified до записи output; legacy omitted сохраняет запрет.

Final max_elements/max_ports/max_depth/module limits неизменны. Все carriers/refs/services входят в реальные counts. Unknown API остаётся PORT_LIMIT_UNVERIFIED. Inverse/структурная проверка не доказывают native Loginom execution.
