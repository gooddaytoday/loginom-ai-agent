# REST connections

Use `dock_connection_rest` with the `document_id` and `workflow_id` of the prepared writable Studio 7.4.2 module and a fresh `operation_id`. For an existing card pass exactly one `connection_id` (preferred) or exact `label`. Use the returned GUID with `dock_connection_manage` or `dock_connection_card` to add a reference. Omit both selectors for `create`.

| Action | Result |
| --- | --- |
| `create` | Adds an inactive card, applies optional settings and authentication, then reopens the wizard to verify the result. |
| `read` | Returns settings, the displayed example URL, authentication indicators and enabled controls. |
| `update` | Patches settings or authentication, finishes the wizard and verifies the reopened settings. `refresh_title: true` resets a custom title to the Studio default and keeps custom mode. |
| `cancel` | Tries a patch, closes without applying it and verifies the original settings. |
| `test` | Checks current or trial URL syntax with Studio's Test button, then closes and verifies original settings. Returns `test_passed`, `tested_settings` and original `settings`. This check sends no HTTP request. |
| `connect` | Activates an inactive card and verifies `status: "on"`. |
| `disconnect` | Deactivates an active card. An inactive card requires no change. |

The operation leaves package Save and Save As to an explicit package action. With `read`, `update`, `cancel` and `test`, Studio prompts before opening an active card. The default is to answer No and verify that it stays active. Pass `allow_deactivate: true` when the user authorizes deactivation and clearing the card's previous verification status. This deactivation survives cancellation of wizard edits.

## Settings

Pass a partial `settings` object on create, update, cancel or test. Omit settings to retain current values.

- `base_url` accepts HTTP or HTTPS with optional `:name` placeholders, query and fragment. Userinfo is prohibited. Saving an empty base URL on create or update requires `accept_empty: true`. Cancel and test accept an empty trial URL.
- `label_mode` is `auto` or `custom`. Use `title` in custom mode. Supply either `title` or `refresh_title`. Use `comment` for the description.
- `method` supports GET, POST, PUT, PATCH and DELETE. Set `request_content_type` only with POST, PUT or PATCH. Use a concrete MIME type. `response_content_type` also accepts `*/*`. Both accept custom MIME types such as `application/vnd.lab+json`.
- `timeout_ms` is an integer from 0 to 2147483647. `skip_cert_verify` controls Studio's certificate verification checkbox.
- `url_param_mode` selects `query`, `segments` or `replace`. In query and segments, `url_parameters` replaces the table with the supplied ordered list (up to 32 entries). Use `[]` to clear it. Each row has a case-insensitively unique `name` and optional `type` (`boolean`, `datetime`, `real`, `integer`, `string`, or `variant`). Omitted type defaults to `string`.
- In replace mode, `extract_url_params: true` extracts placeholders from the current URL. An accompanying `url_parameters` changes the order and types of the extracted names. Without extraction the names must match the existing table.
- `refresh_example: true` clicks Refresh when enabled. `example_url` reports the text displayed by the wizard.

## Authentication

Set `auth.mode` and pass only the fields for that mode.

| Mode | Fields |
| --- | --- |
| `none` | `clear_auth_fields: true` explicitly clears retained fields before switching to None. |
| `user_password`, `basic` | `username`, `password_ref`, `clear_password`. |
| `oauth` | `token_ref`, `clear_token`. |
| `client_cert_files` | `cert_path`, `key_path` (absolute Studio storage paths or empty strings), `key_password_ref`, `clear_key_password`. |
| `client_cert_store` | Store mode selection. Unsupported on Linux. |

Each secret reference contains exactly one field. Use `{"env":"LOGINOM_REST_SECRET_APP"}` with an operator-provisioned environment variable, or `{"file":"team/rest.txt"}` within the operator-configured absolute `LOGINOM_REST_SECRETS_DIR`. File references must resolve to regular UTF-8 files of at most 4,096 bytes. Symlinks and traversal are refused. One final newline is removed. Do not send raw credentials in tool arguments.

Use a reference to replace a secret or its clear flag to erase it. Omit both to preserve it. Authentication receipts report `auth_mode`, `username_set`, `secret_applied` and `client_cert_configured`. They do not expose credentials or derive password presence from Studio's masked placeholders.

## Refusals and recovery

- `CONNECTION_NOT_FOUND`, `CONNECTION_LABEL_AMBIGUOUS` and `CONNECTION_CAPACITY` indicate card selection or capacity issues.
- `REST_ACTIVE_DEACTIVATE_REQUIRED` preserves activation. Obtain permission before passing `allow_deactivate`.
- `REST_SECRET_REF_UNAVAILABLE`, `REST_AUTH_SECRET_FILL_FAILED` and `REST_AUTH_UNSUPPORTED` indicate an unavailable reference, a rejected secret edit or an unsupported authentication mode. Keep the error and any retry free of credential values.
- `REST_EDIT_UNAVAILABLE` indicates an unavailable control or inapplicable patch. `REST_UNCONFIRMED` or an ambiguous receipt requires inspecting the original operation and prepared module before retrying.
