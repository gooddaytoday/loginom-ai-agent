# Deductor Warehouse import

Use `imports.warehouse` to read one process or dimension from Deductor Warehouse on Firebird. There is one table output (port 0). The operation reads the warehouse and changes the scenario draft.

1. Prepare the writable target workflow. Take the Firebird DW card GUID from the current module's connection list or the `connection_id` returned by `dock_connection_warehouse`. Use that tool with the supplied connection details to create a card when needed. Test the connection. Pass passwords to the connection tool through its indirect `auth.password_ref`, such as `{"env":"LOGINOM_DW_SECRET_STAND"}` when the test environment provides it. A card that prompts for credentials must be activated first.
2. In `dock_node_apply`, select `mode: "process"` or `mode: "dimension"`. Supply the exact technical `warehouse.object_id` from the DW object tree and the card GUID as `warehouse.connection_id`. Use `inputs: []` and `mappings: []`. The runtime attaches the card's native connection reference.
3. List the output leaves in `warehouse.fields`. A technical leaf name works if unique. To disambiguate, use the rendered path below the object, for example `Product>Product` in the Sales process. A fact is listed once with one or more distinct aggregations from `sum`, `min`, `max`, `avg`, `count`. Dimensions and attributes are listed without aggregations.
4. To set output names, labels and order, give the complete `warehouse.output_columns` list. Match each `source_field` to its selector in `fields` and use `aggregation` only for fact outputs. Use distinct ASCII identifiers for `name` (`^[A-Za-z_][A-Za-z0-9_]*$`). Labels can contain Unicode. Omitting `output_columns` keeps native names, labels and the native order of aggregations within each fact.

<!-- mode: process -->
Sales example for `mode: "process"`:

```json
{
  "warehouse": {
    "connection_id": "66666666-6666-6666-6666-666666666666",
    "object_id": "SALES",
    "fields": [
      {"field": "Product>Product"},
      {"field": "Amount", "aggregations": ["sum", "min", "max", "avg", "count"]}
    ],
    "output_columns": [
      {"source_field": "Product>Product", "name": "Product", "label": "Product"},
      {"source_field": "Amount", "aggregation": "sum", "name": "AmountSum", "label": "AmountSum"},
      {"source_field": "Amount", "aggregation": "count", "name": "RowCount", "label": "RowCount"},
      {"source_field": "Amount", "aggregation": "min", "name": "AmountMin", "label": "AmountMin"},
      {"source_field": "Amount", "aggregation": "max", "name": "AmountMax", "label": "AmountMax"},
      {"source_field": "Amount", "aggregation": "avg", "name": "AmountAvg", "label": "AmountAvg"}
    ]
  }
}
```

<!-- /mode -->

<!-- mode: dimension -->
For `mode: "dimension"`, for example use `object_id: "PRODUCT"` with `fields: [{"field":"Product"},{"field":"SkuCode"}]`.
<!-- /mode -->

Use `finish: "execute"` and read port 0 with `require_exact_numbers: true` when the task needs values. Output row order is unspecified.

To rerun an existing node, use its exact ref, saved mode, `parameters: {}`, `inputs: []`, `mappings: []` and `finish: "execute"`. To change the object or fields on a linked node, supply the full new `warehouse` settings. Omit `connection_id` to retain the current card. A different card on an occupied input is refused. The wizard cancels the draft if a saved field has a filter or variable binding. Verify the fresh output after changing an object.

Filters, filter-only output, variable bindings, credentials in node parameters, MS SQL and Oracle providers are outside this handler.
