# Studio administration changes

Use `dock_admin_manage` in a prepared Studio 7.4.2 Administrator session. Supply a fresh `operation_id` and the prepared `document_id` and `workflow_id`. The operation opens the relevant Administration page when needed and binds actions to the active Studio session. Use exact addresses from the visible Administration page. Receipts omit field values, paths, credentials, test tokens and error details.

## E299

E299 can leave Studio unresponsive during server writes. Use only a temporary isolated stand for `user_delete` with `user_and_data`, `shared_dir_create`, either shared-folder deletion mode that changes state, `pool_clean`, `maintenance_set`, and `server_settings_save`. Supply both `allow_server_mutation: true` and `confirm_isolated_stand: true` with explicit user approval for the specific change. If a result is ambiguous, inspect the original receipt and current server state before repeating an action.

## Users and access

- `user_create` and `user_edit` take `login` (up to 127 characters). Optional fields are `full_name`, `roles`, `permissions`, `blocked`, `auth_mode`, `external_name`, `secretRef`, and `must_change_password`. Creating a local administrator requires a nonempty password via `secretRef`, including when the form defaults to Local.
- `user_set_roles` takes `login` and explicit booleans in `roles` for `designer`, `viewer`, `runner`, `admin`. Studio applies Designer defaults before individual overrides. Use `user_edit` to combine roles and permissions.
- `user_set_permissions` takes `login` and booleans in `permissions` for `allow_publish`, `allow_password_save`, `global_file_storage`, `scheduler_full_access`. `user_set_blocked` takes `login` and `blocked`.
- `user_set_auth_mode` takes `login` and `auth_mode` (1 Local, 2 LDAP, 3 OpenID, 4 Peer). When needed, supply `external_name`, `secretRef` for a new local password, or `must_change_password`. The current account cannot use Peer or change its own Admin and Blocked flags through this operation.
- `user_delete` takes `login` and `mode` (`cancel`, `user_only`, or `user_and_data`). The current account cannot be deleted. In the native dialog `no` deletes the user record, `yes` also deletes their data and tasks, and `cancel` keeps the record.
- `shared_dir_create` takes `name` and optional `grants`. `shared_dir_permissions_edit` takes an exact folder `name`, `mode` (`apply` or `cancel`), and `grants` as `[{login, granted}]`. Use `login: "Everyone"` only for an intentional change to the Everyone entry. Other grants affect only the addressed rows.
- `shared_dir_delete` takes `name` and `mode` (`cancel`, `unregister_only`, or `with_data`). The native `no` removes the registration, `yes` also deletes the data, and `cancel` retains both.

## Dispatcher

- `session_stop` and `session_close` take the exact tree `session_key`, `node_type`, `child_count`, and `mode` (`confirm` or `cancel`). Recheck these after a refresh. Stopping a session stops work in all its packages. Closing a package or session can discard unsaved work.
- `pool_clean` targets the entire package pool.
- `maintenance_set` takes `enabled` and, when enabling, optional `message` (up to 512 characters). The receipt follows the toolbar warning indicator after it updates.
- `send_message_to_all` takes `allow_broadcast: true` and a nonempty `message` (up to 5000 characters). The sender also receives the broadcast.

## Server settings

- `server_settings_edit` takes the exact `category`, a `name` from the tool's public settings enum (e.g. `RAMLimitKB`), and a typed scalar `value`. Numeric input must fit the native editor exactly.
- `server_settings_edit_secret` takes the exact `category`, a `name` from the private settings enum, and either `secretRef` to replace the value or `clear: true` to empty it directly. The private names are `Password`, `OpenIDSecret`, `LogFileName`, `Bind`, `UnixSocket`, `SSLCertificateFile`, `SSLPrivateKeyFile`, `UserStorageDirectory`, `SessionBackupDirectory`, `Host`, `Account`, `BaseDN`, `Filter`, `RedirectURI`, `OpenIDClient`, `AuthEndpoint`, `TokenEndpoint`, `UserInfoEndpoint`, `PythonExe`.
- `server_settings_nested_edit` takes `category`, `name`, and `mode` (`apply` or `cancel`). `UserRoleNameMap` takes eight ordered strings in `items`, including empty positions. `ClaimsToVariables` and `PythonEnvs` take the complete ordered list in `items`. For `AllowedImageURLs` and `AllowedLinkURLs`, use `url_mode: "list"` and one URL pattern per item, or `url_mode: "any"` with no items.
- Edits change the Studio settings draft. `server_settings_save` applies the whole current settings draft with the E299 confirmations. Confirm the full draft before saving. For settings with deferred effects, verify independently after the relevant restart or new session.
- `server_settings_test` takes `category` and `name` (`ldap-test` or `openid-test`). It opens and closes the Studio result form, reporting whether an error indicator was observed. Verify provider behavior independently if needed.

## Protected input

Set the value outside chat in the environment inherited by the managed Node runtime before launch. Give the tool only the variable name, for example `secretRef: {"env_var":"LOGINOM_ADMIN_SECRET_EXAMPLE"}`. Use the `LOGINOM_ADMIN_SECRET_` prefix and a suffix made of uppercase letters, digits or underscores. Tool arguments are retained in session history. Keep plaintext secrets, private settings and displayed password masks out of the conversation and tool arguments.
