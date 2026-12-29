# Deductor Warehouse export

Use `exports.warehouse` with `mode: "dimension"` for a Firebird DW dimension. Execute writes to the external database.

<!-- mode: dimension -->

## dimension

1. Use `dock_connection_warehouse` to select or create a Firebird DW connection in the current module. Call it before `dock_artifact_deliver` or after `dock_node_apply` restores focus to the scenario tab (for example, when configuring `imports.text`). `dock_artifact_deliver` leaves the Files tab active, so calling `dock_connection_warehouse` immediately afterward fails with `WAREHOUSE_EDIT_UNAVAILABLE`. Use the connection card GUID as `parameters.warehouse.connection_id`. The runtime binds this card to the native connection port.
2. For CSV, configure and execute `imports.text` with the actual separator and column types. Use the resulting table output in `inputs: [{source: <node ref>, output: 0, input: 0}]`. The only table input has logical index 0 and native name `Input_Data-1`. The dedicated service port is `Input_Connection-0`.
3. Supply the exact technical dimension name as `object_id` and the complete manual `links` as pairs of `source_column` and `target_field`. Match technical names and types. Map the dimension key. For ProductExport, `object_id: "PRODUCT_EXPORT"` and links `[{"source_column":"ProductKey","target_field":"PRODUCT_EXPORT"},{"source_column":"Amount","target_field":"AMOUNT"}]`. Use string ProductKey and integer Amount for that dimension.
4. Use `finish: "done"` to apply settings without a DW write. Use `finish: "execute"` only when the user requests the external write. Execute launches the configured export once. After a timeout, poll the same operation ID. After an uncertain response or release, audit the database before considering another execution. Opening the saved package or reading an operation receipt never runs the export.
5. The result reports the observed dimension, connection GUID, source and field links. For database confirmation use the external audit. Package saving is a separate operation when requested.

For an existing node, provide the full warehouse settings again. Supply `inputs: []` to use the verified current table link. When explicitly replacing the source, supply the new table at logical input 0 with `replace_existing: true` and provide links for its current columns.

Keep `mappings: []` and omit variable inputs. Omit `read` or use `read: {ports: []}`. The export has no output port. Use only dimension mode and explicit field links. Processes, automatic association, deletion modes and aggregation settings are unsupported.

<!-- /mode -->
