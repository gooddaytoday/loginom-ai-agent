# MS SQL Server in Studio 7.4.2

Use `dock_connection_mssql` in the prepared writable root scenario. Pass
`document_id`, `workflow_id`, and a fresh `operation_id`. Identify an existing
card by `connection_id` or its exact `label`. Prefer the GUID for duplicates and
automatic labels. The database catalog leaf is «Источники данных → Базы данных →
MS SQL». Deductor Warehouse [MS SQL] is a separate provider.

| Action | Use |
| --- | --- |
| `create` | Adds one card by `create_via: "double_click"` or `"drag"`. The initial wizard can be inspected with its dependent defaults. Use `finish: "apply"` to apply settings. The default `"discard"` keeps the new card and discards draft settings. |
| `read` | Reads the wizard, including field availability and the password editor's availability, then closes it. Use `open_via: "button"`, `"enter"`, or `"double_click"` to choose how an existing wizard opens. |
| `update` | Edits a card and commits `Готово` in memory. Reads back the same row and reopens its wizard to verify the result. |
| `cancel` | Edits a draft, discards it, then rereads the original settings. With `keep_then_discard: true`, first answer «Нет» and verify that the draft survived. |
| `test` | Uses the wizard by default. It tests trial settings and discards them. `scope: "list"` tests the selected card's applied settings. Read `test_passed`, `test_error_category` and the separate card status. |
| `connect` | Uses «Подключить» or, with `scope: "list"`, the list activation control. The receipt proves status 1 and reports `live_verified: false`. |

Opening an active card requires explicit permission via `allow_deactivate: true`.
For a preview of the warning with «Нет», use `dock_connection_dialog` with
`configure_active_warning`. Use the one-time «Да» only when authorized.
A known missing-driver warning after «Готово» requires explicit
`allow_odbc_warning: true` to click the same button again. On a refusal, inspect
the receipt before retrying. Use separate explicit package save, close and
open operations to check persistence across sessions.

## Settings

- `connection_string` is the complete `host[:port]:database` text. Named
  instances can be part of the server. Use the direct field for compound
  addresses. After Tab, verify the entire string and automatic label.
- `path_dialog.action: "inspect"` reads the builder's pair and cancels.
  `"apply"` requires both `server` and `database`, with the instance and
  explicit port in `server`. `"cancel"` may stage either field and checks
  preservation of the parent address. The builder can retain a previous pair
  or show the port as a database. Supply the intended pair independently of
  the values displayed by the builder.
- `label_mode` is `auto` or `custom`. `title` selects custom mode and supports
  up to 5,000 characters, including an explicit empty title. `reset_title: true`
  restores «MS SQL» in custom mode. `comment` supports multiple lines.
- Use only synthetic `login` values. Readback exposes `login_set`, `login_prompt`
  and `password_editable`. The observed server policy locks the prompt on.
  Keep credentials in Studio's own authorized input flow.
- `mode` is `direct` or `odbc`. The client selection affects
  `trust_server_certificate` and `lock_timeout`. Change `encrypt` and
  `trust_server_certificate` only when explicitly requested and the controls
  allow the change. ODBC supplies its own locked trust value. When changing
  encrypted Direct with certificate validation enabled to ODBC, explicitly
  confirm that value with `trust_server_certificate: true`.
- `language` chooses an available message language. Clearing it lets Studio
  restore Russian on reopening. `system_tables` and `quote_names` are independent.
- `clear_pool_on_deactivate` applies to the pool. `single_session` can lock
  the pool flag and change the availability of `busy_timeout`. Compare
  `draft.editable` and `settings.editable` after applying. Both
  `busy_timeout` and `connection_timeout` accept integers from 0 to 2073600.
  Direct `lock_timeout` accepts seconds, `"default"` (−1), and `"infinite"`
  (2147483647).

## Test and activation

Use `expected_address` with the exact synthetic address for a separately
requested test or activation. The operation matches it immediately before
the gesture. Use a reserved `.test` or `.invalid` name or a loopback address.
The wizard can also test empty and space-only input. The owned Direct login
prompt defaults to cancellation. Use `prompt: "wait"` for its timeout or
`"submit_empty"` for a probe with an explicitly blank password. Diagnostics
return a category. Status 1 can follow activation even after a failed test.
Inspect the original `operation_id` after an ambiguous receipt.

Use `dock_connection_manage` for clones, access, explicit deletion and
deactivation. Compare source and copy by GUID via `read`. Use
`dock_connection_selection` to preview and cancel a deletion.
Use `dock_connection_ui` for the catalog, inspector and scenario reference
inventory, and `dock_connection_card(add_reference)` to place a reference.
Use `inspect_scenario_connections` to inspect its consumers before and after an
explicit change. Verify the three consumer inputs and their wizard paths in
Studio when validating Import from DB, Export to DB, and SQL Script.

Use `path_dialog` with `action:"inspect"` and `inspect_servers:true` to count
the constructor's loaded server options without choosing one. For scenario
links and consumer wizards, see [MS SQL Server consumers](connections-mssql-consumers.md).
