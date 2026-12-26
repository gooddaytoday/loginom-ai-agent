# Deductor Warehouse [Firebird]

Use `dock_connection_warehouse` in the prepared writable Studio module. Each
call needs a new `operation_id`, the prepared `document_id` and `workflow_id`,
and an `action`. For existing cards give one `connection_id` or exact `label`.
Prefer the GUID returned by create or connection inventory. Duplicate labels
and empty custom labels are valid. Changes apply in memory (`package_saved: false`).

| Action | Behavior |
| --- | --- |
| `create` | Adds a Firebird card. Omit the selector. Without settings, auth or a dialog it adds an unconfigured card. For configured creation supply a nonempty address and explicitly provide the login and password reference or request a password prompt. |
| `read` | Reads wizard settings. Use `include_properties: true` for the property inspector and `connection_dialog: {action: "inspect"}` for the path editor. |
| `update` | Applies the requested settings. `refresh_title: true` resets a custom title to the current automatic title while keeping custom mode. |
| `cancel` | Opens the wizard, tries a patch, then discards it and checks the original settings. `verify_stay_open: true` verifies that the first refusal to close leaves the wizard open. |
| `test` | Default `scope: "wizard"` allows trial settings, auth and path editor changes, then discards them. `scope: "list"` tests existing settings on an inactive card. |
| `connect` | Default `scope: "wizard"` tests existing settings before activating. Wizard `verify: false` and all list activation set a flag. Check `status` and `live_verified`. A successful live test verifies connectivity. Metadata loading is a separate action in the consumer. |
| `disconnect` | Turns off an active card from the list. |

An active card requires `allow_deactivate: true` before opening its wizard.
Studio deactivates it immediately. Deactivation survives a wizard cancel or
failed test. An active list test returns `WAREHOUSE_TEST_UNAVAILABLE`.

## Settings

Pass a partial `settings` object. Use `connection_string` for the direct
address, for example `db.example.test/3051:/data/example.fdb` or
`/data/example.fdb`. Keep credentials separate from the address. Set
`label_mode` to `auto` or `custom`, `title` up to 5000 characters, and a
multiline `comment`. Use `allow_empty_title: true` for an empty custom label.
The wizard displays the provider name when reopened with an empty list label.
Other fields are `login`, `login_prompt`, `system_tables`, `quote_names`,
`clear_pool` and `character_set`. `without_client` is read-only.

Valid `character_set` values are ASCII, BIG_5, CYRL, DOS437, DOS850, DOS852,
DOS857, DOS860, DOS861, DOS863, DOS865, DOS866, EUCJ_0208, ISO8859_1, NEXT, NONE,
OCTETS, SJIS_0208, UNICODE_FSS, WIN1250, WIN1251, WIN1252, WIN1253, WIN1254,
WIN1255, WIN1256, WIN1257, WIN1258, UTF8, and `null` to clear the field.
Use UTF8 or WIN1251 for consumers that read Cyrillic data. Studio can report a
successful connection test with ASCII or NONE. ASCII can fail during metadata
loading, and NONE can corrupt Cyrillic text.

For the optional `connection_dialog`, choose `inspect`, `apply` (default)
or `cancel`. The edit fields are `mode` (local/remote), `protocol`
(tcpip/netbeui/spx_ipx, remote), `server` (remote, with an optional `/port`)
and `database`. Supply the full server including the port whenever changing
servers. The dialog returns its initial values and the applied string.
Prefer direct address entry when the string is already known.

## Credentials and test results

Use `auth.password_ref` for wizard settings or `prompt_auth.password_ref` for
a test's password prompt. Each reference is either `{env: "LOGINOM_DW_SECRET_NAME"}`
or `{file: "relative/path"}` under the runtime's `LOGINOM_DW_SECRETS_DIR`.
Files must be regular UTF-8 files of at most 4096 bytes. A trailing line ending
is stripped. Use `auth.clear_password: true` with an effective `settings.login_prompt: true`
to clear the field before enabling the prompt. Set `login_prompt: true`
explicitly for creation or when allowing deactivation. Studio 7.4.2 always
reopens the field with an eight-character mask, so confirming a clear with
the prompt disabled would require a network test. Configured creation writes
the requested login and password or clears the defaults after the form hydrates.

In a test use `prompt_auth: {action: "cancel"}` or provide its password
reference with optional `login`. An unexpected prompt is cancelled and yields
`WAREHOUSE_PASSWORD_PROMPT_REQUIRED`. A refused verified activation returns
`WAREHOUSE_CONNECT_TEST_FAILED`. Read `test_passed` and
`test_error_category` from the receipt. Auth indicators report field state
and whether this call applied a secret. A mask alone gives no proof of a
usable stored password. For `WAREHOUSE_UNCONFIRMED`, inspect the original
operation and card by GUID before retrying.
