# Закрытый приватный контекст

`structure.closed_context_unwraps` — отдельный source-bound этап Structure для удаления приватной модели без выходов. Алгоритм переносит её прямых детей, локальные Vendor declarations, точные неактивирующие Exec bindings и coowned ModelViews целиком в родительский WorkFlow. Входные identity-T deliveries заменяются всеми исходными внутренними uses. Вычисления, API детей, catalog/view payload и activation declarations не меняются.

```json
{
  "operation": "structure",
  "source_sha256": "<current source SHA-256>",
  "activation_policy": "preserve-original-declarations",
  "structure_goal": "nested-only",
  "closed_context_unwraps": [{"module": "One", "id": "owner/private-wrapper"}],
  "modules": [{"id": "One", "scopes": [{
    "id": "owner",
    "members": ["owner/existing", "owner/lifted-child"],
    "groups": [],
    "notes": []
  }]}]
}
```

`members` перечисляет точный фактический post-node set выбранного родительского scope после unwrap. Нужны все и только затронутые parent scopes. Другие prestages, grouping и relocation fields в том же плане запрещены. Идентичности в плане/ledger полностью scoped; XML endpoints используют локальные GUID. Raw helper возвращает исходные `state.roots`; публичный adapter читает преобразованные Unit.xml из returned data.

Поддерживается только native materialized outputless wrapper с доказанными full identity-T inputs, непустыми детьми и закрытым контекстом. Public/reused/observed/unknown outer API, публикация через Name/PublishedName, override, переменные, пути и неизвестные поля/значимый XML-текст дают отказ. Собственные каталоги/empty native Exec callers и views сохраняются только при полном raw context proof. Это не общий solver для произвольного раскрытия моделей.

Обычный входной producer должен иметь точный T socket/schema. Для native Ref разрешён только свежий `carrier.native_reference_proofs` по точным module/parentScope/RefGuid: canonical narrow wired carrier в той же Unit, тот же full-T output port/schema, исходные Ref/binding/feed без изменений. Произвольные inherited API, foreign Unit, неканонические Ref и ambiguous globals не поддержаны; sockets и GlobalNodeID не материализуются.

Перед записью выполняются свежие raw validation и собственная all-XML проверка приватности закрытой оболочки. Пустая Component/OutputSockets может отсутствовать при нулевом числе выходов; это не меняет более строгую грамматику отдельного input internalization. Независимая проверка actual output вызывает position-exact raw inverse. Публичный adapter восстанавливает только исходные XY существующих прямых Nodes/ServiceNodes/Annotations выбранного родителя и lifted direct children. Width/Height, неизвестные Position attrs/children/text/tails, вложенные Position, view/binding coordinates и вся executable/API конфигурация остаются строгими. Значимый текст, NBSP и EM SPACE не считаются XML whitespace. Полная проверка геометрии действует отдельно.

Для consumer goal внутреннее изменение требует исходного `source_structure_policy:"verified"`. Удалить можно только точный private unregistered wrapper после свежего inverse, exact report/receipt, fresh design/topology и ledger с `remove_transport`/`closed_context_unwrap`. Исходный protected-флаг других операций не переписывается. Для этой операции отдельно проверяются native outputless оболочка и приватный контекст неизменяемого оригинала, а также точная цепочка original-to-current по проверенным ledger, включая переносы предков и модулей. Исходные feeds не обязаны уже подходить для unwrap: их допустимость и полная сохранность доказываются на текущем stage. Named/public/reused/observed оригинал не становится допустимым после изменения текущей оболочки; registered source не retire. Все исходные дети и их API продолжают отслеживаться через последующие Structure/Modules/Editorial. Оболочка, действительно созданная предшествующим проверенным Structure, имеет отдельное положительное основание: creation stage/hash/location из фактического snapshot после полной проверки inverse, design, topology и покрытия ledger. Отсутствие original-origin само по себе не доказывает создание; последующие переносы и точное удаление также проверяются по ledger.

Current-delivery map заменяет только совпавшую полную module/scope/link/target/input доставку во wrapper на **все** `input_routes.inner_uses`. Исходные carrier/source/output-port, untouched fanout и owner-qualified OutputNode обязательства сохраняются. Поддержаны прямой исходный consumer и target, возникший после предыдущего input internalization. Совпавший link GUID в другом workflow ничего не разрешает.

Точный промежуточный count включает всех lifted children и existing infrastructure. Final element/port/depth/module caps не меняются; legacy omitted policy остаётся строгим. Неизменность XML/ZIP и actual inverse не доказывают нативное открытие или выполнение Loginom.
