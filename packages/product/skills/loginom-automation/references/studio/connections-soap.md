# SOAP service connections

Use `dock_connection_soap` in a prepared writable Studio 7.4.2 module. Pass `document_id`, `workflow_id` and a fresh `operation_id`. For an existing card pass exactly one `connection_id` (preferred) or exact `label`. Use the returned GUID with `dock_connection_card` to add a reference or `dock_connection_manage` to clone the card. Only the SOAP service card is configured here.

| Action | Result |
| --- | --- |
| `create` | Adds an inactive card, applies the patch and verifies the reopened wizard. Omit both selectors. |
| `read` | Reads the existing settings and authentication modes. |
| `update` | Applies a partial patch and verifies it after reopening the wizard. |
| `cancel` | Tries a patch, then discards it and checks the original settings. |
| `test` | Tests the primary WSDL by default. Pass `source: "reserve"` to test the enabled reserve source. Wizard tests return `tested_settings` and the original `settings`. Pass `scope: "list"` to test the configured inactive card without a patch. The list records `off` or `error`. Read `test_passed` and the safe `diagnostic` if present. |
| `connect` | Activates from the wizard or, with `scope: "list"`, from the list. Read `status: "on"` to confirm activation. `status: "error"` reports a failed activation. A successful WSDL test does not guarantee a callable operation. |
| `disconnect` | Deactivates an active card. The result includes its observed status. |

The operation verifies the card in the open package. `package_saved: false` applies to every successful result. Save and Save As require a separate package action. Read, update, cancel or wizard test can open an active card only with `allow_deactivate: true`. Deactivation can persist after cancelling wizard edits. The confirmation setting is kept.

## Settings

Pass a partial `settings` object for create, update, cancel or wizard test.

- `wsdl_source`, `reserve_source` and `xslt_source` accept HTTP(S) or a FileStorage path. Use plain relative paths or a root-relative path such as `/test-user/service.wsdl` to select a file through Studio. Put credentials in authentication references. Use `accept_empty: true` to apply an empty primary source.
- `reserve_enabled` and `xslt_enabled` control the use of their respective sources. Disabling either retains its value.
- `label_mode` is `auto` or `custom`. Use `title` for custom text. `refresh_title: true` restores the default text in custom mode. `comment` allows multiple lines.
- `timeout_ms` is a nonnegative integer in milliseconds. Use `null` to clear the editor and `0` to enter zero explicitly. The initial value is 60000. `skip_cert_verify` controls the server certificate checkbox when available under the server policy.
- With `client_uses_wsdl_auth: true` the client uses the WSDL authentication. The disabled client summary can show a previously saved mode. Read `effective_client_auth_mode` for the effective mode. To apply independent `client_auth`, set `client_uses_wsdl_auth: false`.

## Authentication

Set `wsdl_auth` for fetching the WSDL and `client_auth` for the separate call credentials.

| Studio code | Mode | Fields |
| --- | --- | --- |
| 0 | `none` | Mode only. Studio retains the old values in other modes. |
| 1 | `user_password` | `username`, `password_ref`, `clear_password`. |
| 2 | `basic` | `username`, `password_ref`, `clear_password`. |
| 3 | `oauth` | `token_ref`, `clear_token`. |
| 4 | `client_cert_store` | Refused by the adapter. The list was empty on Linux. |
| 5 | `client_cert_files` | `cert_path`, `key_path` (absolute Studio storage paths or empty strings), `key_password_ref`, `clear_key_password`. |

Use exactly one reference field, either `{"env":"LOGINOM_SOAP_SECRET_APP"}` or `{"file":"team/soap.txt"}` below the operator-configured absolute `LOGINOM_SOAP_SECRETS_DIR`. File references must resolve to regular UTF-8 files of at most 4096 bytes. Symlinks and traversal are refused. One final newline is removed. Omit both the reference and the clear flag to retain a value. Never pass raw credentials. Receipts show the mode and configuration indicators only.

Inspect the original `operation_id` and prepared module after `SOAP_UNCONFIRMED` or an ambiguous result. Studio creates the blank card before editing, so an interrupted create can leave an inactive card in the list. Use its GUID after checking the list.
