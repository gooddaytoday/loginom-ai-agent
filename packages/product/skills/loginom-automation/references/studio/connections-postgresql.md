# PostgreSQL connection wizard

Use `dock_connection_postgres` in the prepared root scenario of an editable
Studio 7.4.2 module. Supply `operation_id`, `document_id`, `workflow_id` and
`action`. For an existing card, supply exactly one `connection_id` GUID or an
exact `label`. Prefer the GUID when labels are duplicated or automatically
derived from the address.

| Action | Behavior |
| --- | --- |
| `create` | Add one inactive PostgreSQL card. Optionally supply settings, SSL options or a connection dialog. A requested custom title must be free in this module. |
| `read` | Read the inactive card's settings, including SSL, and the `enabled` flags for wizard controls. |
| `update` | Patch an inactive card. `refresh_title: true` resets a custom title to the Studio default and keeps custom mode. |
| `cancel` | Apply an optional trial patch, close without committing it, then reopen to verify the original settings. |
| `test` | Test the inactive card as configured or with a trial patch. Read `test_passed` for the connection result, `tested_settings` for the tested configuration, and `settings` for the original configuration verified after closing the trial. A completed connection or TLS failure returns `test_passed: false`. |
| `connect` | Activate the inactive card using its existing settings. Success verifies `active: true` in the module list. Change the configuration in a separate call. |
| `disconnect` | Deactivate the selected card. An already inactive card is unchanged. |

`create` and `update` commit settings to the open package in memory and reopen
the wizard to verify the result. The tool returns to the prepared scenario and
reports `package_saved: false` on success. Use a package save action only when
the user explicitly requests writing the package.

## Settings

Pass only the fields to change in `settings`. Use `label_mode: "auto"` for
a title derived from the connection string or `label_mode: "custom"` with
`title` for a manual title. Set `comment`, `login` and the Boolean
`login_prompt` (Studio's «Спрашивать пароль») as needed.

Set `connection_string` directly, for example `pg.example.test:5432:demo`.
An empty string uses Studio's localhost default. Alternatively, pass
`connection_dialog: {"server":"pg.example.test:5432","database":"demo","action":"apply"}`
to use «Строка подключения». Omit `database` for a server-only address.
`action: "cancel"` discards changes made in that dialog. An applied dialog
supplies the final address when both address inputs are present.

`system_tables`, `quote_names`, `clear_pool` and `single_session` are Boolean
options. `without_client` is read-only. `session_timeout` and
`connection_timeout` are integer seconds from 0 to 2073600. `lock_timeout`
accepts `"default"`, `"infinite"` or integer seconds from 1 to 2147483646.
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
directly in Studio.

After `CONNECTION_NOT_FOUND` or `CONNECTION_LABEL_AMBIGUOUS`, check the current
module inventory using `dock_connection_manage` and select by GUID.
`POSTGRES_EDIT_UNAVAILABLE` means the selected card or its wizard cannot be
edited in the current state. `CONNECTION_CAPACITY` means the tool cannot add
a card at the 200-card limit. After an ambiguous outcome, inspect the original
`operation_id` and the prepared module before making another change. To put the
connection on the scenario canvas, use `dock_connection_card` with
`action: "add_reference"` and the returned connection ID.
