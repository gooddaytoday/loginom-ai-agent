# PostgreSQL connection wizard

Use `dock_connection_postgres` in the prepared root scenario of an editable
Studio 7.4.2 module. Supply `operation_id`, `document_id`, `workflow_id` and
`action`. For an existing card, supply exactly one `connection_id` GUID or an
exact `label`. Prefer the GUID when labels are duplicated or automatically
derived from the address.

| Action | Behavior |
| --- | --- |
| `create` | Add one inactive PostgreSQL card. Optionally supply settings, SSL options or a connection dialog. A requested custom title must be free in this module. |
| `read` | Read settings and wizard availability. `include_properties: true` adds `properties.quote_setting` from the Studio inspector. |
| `update` | Patch an inactive card. `refresh_title: true` resets a custom title to the Studio default and keeps custom mode. |
| `cancel` | Apply an optional trial patch, close without committing it, then reopen to verify the original settings. |
| `test` | Test the inactive card as configured or with a trial patch. Read `test_passed` for the connection result, `tested_settings` for the tested configuration, and `settings` for the original configuration verified after closing the trial. A completed failure returns `test_passed: false` and `test_error_category`. |
| `connect` | Test the inactive card with its existing settings, then activate it after a successful test. Success returns `live_verified: true`, `active: true` and `status: "on"`. A failed test returns `POSTGRES_CONNECT_TEST_FAILED` and its safe category. |
| `disconnect` | Deactivate the selected card. An already inactive card is unchanged. |

For `read`, `update`, `cancel` or `test`, `allow_deactivate: true` allows
Studio to deactivate an active card before opening the wizard.
`deactivated_for_edit: true` confirms it stayed inactive, including after
`cancel`. The default is `false`.

`create` and `update` commit settings to the open package in memory and reopen
the wizard to verify the result. The tool returns to the prepared scenario and
reports `package_saved: false` on success. Use a package save action only when
the user explicitly requests writing the package. If Studio rejects the draft,
`POSTGRES_VALIDATION_FAILED` reports the invalid field names in `invalid_fields`
and the tool discards the draft.

## Settings

Pass only the fields to change in `settings`. Use `label_mode: "auto"` for
a title derived from the connection string or `label_mode: "custom"` with
`title` for a manual title of up to 5,000 characters. An empty custom title
becomes `PostgreSQL`. Select long labels by GUID. Set `comment`, `login` and the Boolean
`login_prompt` (Studio's «Спрашивать пароль») as needed.

Set `connection_string` directly, for example `pg.example.test:5432:demo`.
An empty string uses Studio's localhost default. Alternatively, pass
`connection_dialog: {"server":"pg.example.test:5432","database":"demo","action":"apply"}`
to use «Строка подключения». The default dialog action is `apply`.
Omitted `server` or `database` keeps the value parsed by Studio. Pass
`database: ""` explicitly to clear it. An applied dialog supplies the final
address when both address inputs are present. `cancel` discards dialog edits.
`inspect` reads the parsed fields and closes the dialog. Pass it without
`server` or `database`. It is also available on `read`.
`connection_dialog_state` reports `initial_server`, `initial_database`,
`applied_server` and `applied_database`. The applied fields are null after
`inspect` or `cancel`.

`system_tables`, `quote_names`, `clear_pool` and `single_session` are Boolean
options. `without_client` is read-only. `session_timeout` and
`connection_timeout` are integer seconds from 0 to 2073600. `lock_timeout`
accepts `"default"`, `"infinite"` or integer seconds from 1 to 2147483647.
2147483647 is returned as `"infinite"`. A blank Studio value reads as `"empty"`.
`test` and `connect` require an effective `connection_timeout` of at most 45 seconds.
`clear_pool` works only in pool mode (`single_session: false`).

## SSL and credentials

Pass a partial `ssl` object either at the top level or inside `settings`.
`use_ssl` is Boolean. `cert_check_mode` accepts `"disable"` (no check),
`"ca_only"` (CA signature), or `"full"` (CA signature and host). Set
`ca_cert_path`, `client_cert_path` and `client_key_path` to absolute Studio
storage paths such as `/demo/ca.crt`; an empty string clears the path. For a
full verification test, use the hostname in the server certificate and the
trusted CA file for that server.

Keep passwords, private-key passphrases, tokens, credentials in connection
strings, and key contents out of the tool. A login prompt is dismissed and
reported as `POSTGRES_PASSWORD_PROMPT_REQUIRED`. The user can enter credentials
directly in Studio. `enabled.password` and `enabled.ssl.key_password`
report whether the controls are editable. `ssl_summary_present` reports
whether Studio displays a summary.

Failed tests return one diagnostic category. Server error text and
connection dialog fields stay out of the journal.

- Address and server: `invalid_port`, `connection_refused`, `unknown_host`,
  `database_not_found`, `timeout`
- Login: `missing_login`, `auth_failed`
- TLS: `ssl_unavailable`, `ssl_cert_verify_failed`, `ssl_key_mismatch`,
  `ssl_file_missing`, `ssl_key_password_required`
- Unclassified: `other`

After `CONNECTION_NOT_FOUND` or `CONNECTION_LABEL_AMBIGUOUS`, check the current
module inventory using `dock_connection_manage` and select by GUID.
`POSTGRES_EDIT_UNAVAILABLE` means the selected card or its wizard cannot be
edited in the current state. `CONNECTION_CAPACITY` means the tool cannot add
a card at the 200-card limit. After an ambiguous outcome, inspect the original
`operation_id` and the prepared module before making another change. To put the
connection on the scenario canvas, use `dock_connection_card` with
`action: "add_reference"` and the returned connection ID.
