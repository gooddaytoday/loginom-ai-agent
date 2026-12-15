# Connection cards and scenario references

Use `dock_connection_card` in the root scenario of the prepared module. Take `document_id` and `workflow_id` from `dock_prepare`. Give each requested change its own `operation_id`. For an existing card, pass either its exact connection `label` or its `connection_id` (GUID). Ask for a GUID if the label matches multiple cards. Only a complete module inventory can prove that a card is absent.

| Request | Action and arguments |
| --- | --- |
| Create one SQLite card | `create` with an unused `label`, `mode: memory` and a nonblank database ID in `database`, or `mode: file` and the absolute Studio storage path of an existing file in `database`. |
| Create one REST GET card | `create_rest` requires an unused `label`, a nonsecret HTTP(S) `base_url` without user info, a query or a fragment, and explicit `authentication: none` («Не требуется»). Ask the user to choose if the mode is missing. For Basic, explain before opening Studio or creating a card that Studio 7.4.2 can mark the password as changed before any input, so it cannot reliably verify an empty password. Do not substitute `none` or request credentials. |
| Create and locally test one XSD set | `create_xsd` with an unused `label` and an exact `xsd_path` under the prepared inputs directory. Supply one synthetic, self-contained UTF-8 `.xsd` file up to 16 KiB. Plain text in `xs:annotation/xs:documentation` is allowed. Omit external references, `source`, `schemaLocation`, markup inside documentation, DTDs and processing instructions. |
| Change an in-memory SQLite ID | `update` with a card selector and the new `database` ID. The card must be inactive. |
| Read card properties | `read` with a card selector. This works in read-only packages. The receipt contains the GUID, provider, known activation state and a plain SQLite database ID or storage path when available. |
| Activate or deactivate one card | `set_active` with a card selector and `active: true` or `active: false`. Activate local SQLite. If file creation is enabled, use `connect_sqlite` with confirmation. |
| Add one reference to the current scenario | `add_reference` with a card selector. Works with existing cards of any provider in the same module. The receipt identifies the new node and its `Output_Connection-0` port. |

Use labels and database IDs that contain no secrets. SQLite memory IDs include `cache/tenant`, `Склад-1`, `Ab id` and `:memory:` (up to 512 characters). A leading slash is reserved for absolute Studio storage paths in file mode. For sensitive labels, pass the GUID. A REST reference with a URL-derived label appears in graph observations with a safe label and the node GUID. Creating the card does not create a graph node. Adding a reference does not create a consumer, open a consumer wizard or link any ports. Changes stay in the open package. After an uncertain response inspect the original `operation_id` before making further changes.

## SQLite wizard

Select one inactive SQLite card. Use `read_sqlite` to inspect `settings`. Use `update_sqlite` with only the requested fields in `settings` to finish, or `cancel_sqlite` to try changes and discard them. Both reopen the card and verify the result. Use `connect_sqlite` for Connect. If creation is already enabled for a file, confirm it in `settings` for each test, update or connection.

- `mode` memory/file, `database` ID or absolute path. For the file dialog include both and pass top-level `file_picker` open or cancel (cancel only with cancel_sqlite). Only on explicit request to leave a blank definition use update_sqlite with `database: ""` and top-level `accept_empty: true`.
- `label_mode` auto/custom, `title` (custom), `comment`. Top-level `refresh_title: true` resets a custom title. Use nonsecret text. GUID receipts show title and comment only when they match explicit edits.
- `cache_size` signed 32-bit integer, `timeout` 0..2073600 seconds. Studio rounds fractions and maps a cleared field (empty string) to zero. `synchronous` default/off/normal/full/extra, `journal` default/delete/truncate/persist/memory/wal, `temp` default/file/memory, `like` ascii/sensitive/unicode.
- Flags `create_if_missing`, `unicode_nocase`, `unicode_case`, `system_tables`, `quote_names`, `single_session`, `clear_pool` (pool mode).

`test_sqlite` checks the current or proposed settings and discards edits. Report `test_passed` even on a successful tool call. A test or Finish can change the database. Supply `create_if_missing: true` only with explicit permission. Cancellation cannot undo file creation or a journal change such as WAL. Report `file_creation_possible` and `journal_change_possible`. Do not retry an uncertain operation.

For `create_rest`, the operation rereads the exact label and URL from the reopened card. The receipt confirms GET, `authentication: none` and `url_verified`. The card stays inactive and the operation makes no REST request. For `create_xsd`, the operation verifies the single path in the reopened settings, then tests only that inactive card from the connections list. The receipt confirms both with `xsd_path_verified` and `local_test_passed`. Both actions apply the card's settings in the open package. Package saving requires a separate explicit request.

The user's own chat history can retain explicitly supplied nonsecret values, including the `base_url` and `xsd_path` tool arguments. Use a synthetic URL and a nonsecret path in your prepared inputs directory. Keep private URLs, keys, tokens and other confidential data out of both arguments and the chat. The browser uses the values to configure the Studio card. Workspace observations can include the URL while it is visible in Studio. The card operation's receipts, records and diagnostics report results and verification flags without echoing either argument. Use those flags when reporting what was verified.
