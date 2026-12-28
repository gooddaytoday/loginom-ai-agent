# Link a REST source to a request

Use `dock_connection_rest_scenario` with `action: "link_consumer"` on the writable root scenario prepared by `dock_prepare`. Use the exact `document_id` and `workflow_id` from preparation, plus a unique `operation_id`.

- `source_node_id` is the observed ID of an existing REST reference or derived connection node with an available connection output.
- `target_node_id` is the observed ID of an existing REST request with a free connection input. An occupied input is refused. One source output can serve multiple requests through separate calls.
- A successful receipt returns both node IDs, the new `link_id`, and `package_saved: false`. The action changes the in-memory scenario and makes no requests to REST services.

If the receipt is ambiguous or has code `REST_SCENARIO_UNCONFIRMED`, inspect the original operation and the scenario graph before retrying or saving. Confirm whether the requested link appeared. Do not retry the mutation blindly.
