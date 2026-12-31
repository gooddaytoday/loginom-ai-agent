# Firebird in Studio

Use `dock_connection_firebird` for **Базы данных → Firebird** (UniDAC, `fbunidacdbconnection`). For **Хранилища данных → Deductor Warehouse [Firebird]**, use the Warehouse reference.

Prepare a writable root scenario and pass its `document_id`, `workflow_id` and a fresh `operation_id`. Choose an existing card by `connection_id` (preferred) or a unique exact `label`. For mixed inventory use `dock_connection_manage(action:"list")`. Work stays in package memory and reports `package_saved:false`.

| Action | Use |
| --- | --- |
| `create` | Omit the target. An empty request creates a blank card. For configured creation supply a nonempty `settings.connection_string` or `connection_dialog.action:"apply"` with an address. The result gives the card GUID. |
| `read` | Read the current settings and which controls are editable. A verified credential-free address may be returned. Unsafe values appear blank. |
| `update` | Supply changed `settings` and/or apply an address from the constructor. Dock clicks «Готово» and verifies the settings by reopening the same card. |
| `cancel` | Optionally supply draft settings or constructor changes. Dock discards them, reopens the card and compares its original settings. `rolled_back:true` confirms the comparison. |
| `test` | Run the wizard test on current settings or a temporary patch, then discard the patch and verify the original settings. Read `test_error_category` separately from the card status. |
| `delete` | Pass `confirm_delete:true` for the inactive card. Dock resolves the Firebird GUID and reuses the `dock_connection_manage(action:"delete")` confirmation and removal proof. Deletion is refused if consumer checks fail. |

## Settings

- `connection_string` accepts a credential-free local file path or alias and Firebird's native remote notation, such as `db.example.test/3050:example.fdb`. URLs, credentials, query strings, and path traversal are refused.
- `label_mode` is `auto` or `custom`. Supplying `title` selects custom mode. Use a nonblank title of at most 5,000 characters. Studio updates automatic titles after address blur or «Готово».
- `comment` accepts multiple lines. `login` can be set or cleared when editable. The wizard reports the login prompt and Without Client flags and reports password editability. Supply no passwords, password references, or connection secrets.
- Set `system_tables`, `quote_names`, and `character_set` as needed. Choose a charset offered by Studio, such as `UTF8` or `WIN1251`.
- Studio locks `clear_pool_on_deactivate` in single-session mode and keeps the previously applied value when you click «Готово». For `create` and `update`, Dock refuses a change to the flag when the resulting mode is `single_session:true` with `FIREBIRD_POOL_MODE_REQUIRED`. A new card starts with clearing disabled. Apply the desired clearing flag in pool mode (`single_session:false`), then enable `single_session:true` in a separate update.
- Omitting the flag or repeating its existing value preserves it in either mode. When returning to pool mode, Dock sets a requested flag after unlocking the control. From pool mode, `test` and `cancel` can change the flag in the draft before switching to one session. `tested_settings` reports the actual draft, and Dock checks rollback. If the card starts and stays in single-session mode, attempts to change the locked flag are refused.
- `busy_timeout` takes integer seconds from 0 to 2073600. Set it in single-session mode or in the same patch that switches back to pool mode. Consult `settings.editable` for locks.

## Address constructor

Pass `connection_dialog:{action:"inspect"}` with `read` to compare the constructor's parsed values with the wizard address. `initial_matches_source:false` means Studio's constructor values were stale or could not be verified. For a local address, supply `mode:"local"` and `database`. For remote, use `mode:"remote"`, `protocol:"tcp"|"netbeui"|"spx"`, `server` and `database`. Only TCP accepts `server/port`. SPX requires an explicit `.fdb` or `.gdb` path to disambiguate its `@` separator. Use `action:"apply"` to verify the generated address or `action:"cancel"` to check that the parent address and title remain as before.

## Active cards and connection tests

An active card can be opened through the wizard only with `allow_deactivate:true`. A confirmed deactivation is reported as `deactivated_for_edit:true` and persists if a settings change is refused or a draft is discarded. The operation uses the one-time confirmation.

For `update`, `cancel`, and `test`, an unsafe address in the card list prevents opening the wizard or deactivating the card.

A wizard test requires the locked login-prompt policy. Dock cancels the owned login prompt without entering credentials. `login_required` and `empty_connection_string` describe local observations. Other native failures are returned as categories, with raw messages excluded. `test_passed:false` and `live_verified:false` distinguish this test from verification against a working external Firebird or RedDB database. Card status, including `on`, is separate from connectivity.

A failed configured creation can leave its newly added card in memory. Use the returned GUID to identify it. If the receipt is ambiguous, inspect the original `operation_id` before repeating the action.
