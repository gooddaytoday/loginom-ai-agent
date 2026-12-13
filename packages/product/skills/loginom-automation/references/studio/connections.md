# Connection cards and scenario references

Use `dock_connection_card` in the root scenario of the prepared module. Take `document_id` and `workflow_id` from `dock_prepare`. Give each requested change its own `operation_id`. For an existing card, pass either its exact connection `label` or its `connection_id` (GUID). Ask for a GUID if the label matches multiple cards. Only a complete module inventory can prove that a card is absent.

| Request | Action and arguments |
| --- | --- |
| Create one SQLite card | `create` with an unused `label`, `mode: memory` and a nonblank database ID in `database`, or `mode: file` and an absolute Studio storage path in `database`. |
| Create one REST GET card | `create_rest` with an unused `label`, `base_url` and `authentication: none` or `basic`. Use a nonsecret HTTP(S) URL without user info, a query or a fragment. Basic selects the mode with empty credential fields. If Studio requires credentials, stop before applying. |
| Create and locally test one XSD set | `create_xsd` with an unused `label` and an exact `xsd_path` under the prepared inputs directory. Supply one synthetic, self-contained UTF-8 `.xsd` file up to 16 KiB, using standard schema elements, with no external references, DTDs or processing instructions. |
| Change an in-memory SQLite ID | `update` with a card selector and the new `database` ID. The card must be inactive. |
| Read card properties | `read` with a card selector. This works in read-only packages. The receipt contains the GUID, provider, known activation state and a plain SQLite database ID or storage path when available. |
| Activate or deactivate one card | `set_active` with a card selector and `active: true` or `active: false`. Activation is limited to local SQLite to avoid external network calls. |
| Add one reference to the current scenario | `add_reference` with a card selector. Works with existing cards of any provider in the same module. The receipt identifies the new node and its `Output_Connection-0` port. |

Use labels and database IDs that contain no secrets. A SQLite in-memory ID can contain ASCII letters, digits, slashes, underscores and dots, for example `cache/tenant`. A leading slash is reserved for absolute Studio storage paths in file mode. For cards with sensitive text in their labels, pass the GUID. The operation reads selected safe fields only. Credentials and connection URLs stay in Studio. A REST reference with a URL-derived label appears in graph observations with a safe label and the node GUID. Creating the card does not create a graph node. Adding a reference does not create a consumer, open a consumer wizard or link any ports. Changes stay in the open package. After an uncertain response inspect the original `operation_id` before making further changes.

For `create_rest`, the receipt confirms GET, the selected authentication type and exact URL readback from the reopened card with `url_verified`. Leave that card inactive and skip its connection test. For `create_xsd`, the receipt confirms Studio's successful local test with `local_test_passed` and exact path readback from the reopened card with `xsd_path_verified`. Use the original admitted URL or path when describing what was verified. Both actions apply the card's settings in the open package. Package saving requires a separate explicit request.
