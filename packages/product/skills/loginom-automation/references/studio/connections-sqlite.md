# SQLite connections

Use `dock_connection_sqlite` in the prepared module scenario. Supply its
`document_id`, `workflow_id`, and a fresh `operation_id`. For an existing
card prefer its `connection_id` over an exact `label` because automatic names
can change or repeat. Successful operations return to the prepared scenario
with `package_saved: false`.

- `check_provider` lists the database providers and reports SQLite availability.
- `create` adds one inactive card. Omit `settings` for an untested blank card.
  Optionally choose `gesture: "drag"` to open and discard the initial wizard.
  With `settings`, the tool applies them and reopens the wizard to verify the result.
- `read` returns the settings, enabled controls, and wizard state of an inactive
  SQLite card. Set `inspect_file_picker: true` to inspect and close the picker in
  file mode. Read and provider inspection also work with read-only packages.
  A GUID-only request omits stored title and comment from the settings receipt.
- `update` applies a partial settings patch and verifies it after reopening.
  For a file, use `file_picker: "open"` with the requested database path.
  An empty address produces `SQLITE_WIZARD_WARNING` unless the request explicitly
  specifies `database: ""` and `accept_empty: true`. Use `refresh_title: true`
  to reset the manual title, without supplying a competing title.
  When enabling `single_session` and changing `clear_pool` together, Studio
  verifies a separate clear-pool save first. If the second save fails, the
  operation is `AMBIGUOUS` and the clear-pool change can remain in the draft.
  Changing `clear_pool` while keeping `single_session` enabled returns
  `SQLITE_POOL_SETTINGS_CHANGED`.
- `cancel` tries a settings patch, discards it, and verifies the original values.
  Use `file_picker: "cancel"` to observe the file picker cancellation.
- `test` tries the current settings or a partial patch. Inspect `test_passed`
  and the sanitized `diagnostic`. The tool discards the trial settings.
- `connect` activates the existing definition. Confirm a file creation flag
  with `settings: { "create_if_missing": true }` only with the user's explicit
  permission. Apply changes in a separate update.
- `disconnect` deactivates the card and succeeds if it is already inactive.

Use a plain ID for `mode: "memory"` or a Studio storage path for `mode: "file"`.
Timeout is 0–2073600 seconds. Cache size is a signed 32-bit value. Use a
nonblank `title` for a custom label. An active card must be explicitly
disconnected before opening its settings.

The tool accepts no login or password. Enabling encryption also enables
`login_prompt`. On `SQLITE_PASSWORD_PROMPT_REQUIRED`, have the user handle
the password directly in Studio. Keep credentials and other confidential
data out of paths, titles, comments, and messages.

Test and connect can create a database file or affect its journal. Check
`file_creation_possible` and `journal_change_possible`. Discarding wizard
edits leaves those file effects in place. If an operation is ambiguous,
inspect its original `operation_id` before attempting further changes.
