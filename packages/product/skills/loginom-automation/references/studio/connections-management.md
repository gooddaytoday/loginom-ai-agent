# Module connection management

Use `dock_connection_manage` from the prepared root scenario of an open Studio
7.4.2 module. Supply `operation_id`, `document_id`, `workflow_id` and `action`.
The tool returns to that scenario. Save or Save As only when the user explicitly
asks to write the package.

| Action | Arguments and verified result |
| --- | --- |
| `list` | No selector. Reads a complete inventory of up to 200 cards in an editable or read-only package. Returns each GUID, provider, group, safe label, automatic-label flag, status, active flag, access modifier and deletable flag. |
| `rename` | One selector and `new_label`. Use a safe, nonblank label of at most 200 characters, without Studio delimiters. The card switches to a manual label. |
| `reset_label` | One selector. Enables automatic labeling and returns the resulting safe label. An already automatic card is unchanged. |
| `clone` | One selector. Returns the source GUID and one new inactive, untested card with inherited settings and access. Refuses when the list is at capacity. |
| `read_access` | One selector. Reads the GUID, access mode, visibility description and public name availability/value. Cancels the dialog. |
| `set_access` | One selector and `access_modifier` (`private`, `protected`, `internal`, or `public`). For `public`, optionally supply `public_name`. Verifies the mode and any requested name in the reopened dialog. |
| `test` | One selector. Tests an eligible inactive card. Read `test_passed` even when the receipt is `SUCCEEDED`. A confirmed local test error returns `false`. |
| `delete` | One selector and `confirm_delete: true`, only after an explicit request to delete that card. Checks scenario references before confirming the exact native prompt. |
| `batch_test` | Batch selector. Tests eligible inactive cards together. Returns `results` with `test_passed` by GUID and aggregate `all_passed`. |
| `set_active`, `batch_set_active` | One or batch selector respectively, and `active: true or false`. Returns the target row or `results`. A local activation error is reported as `status: "error"`. |
| `batch_reset_label` | Batch selector or `all: true` alone. Generates automatic labels and returns the resulting `connections`. |
| `batch_delete` | Batch selector and `confirm_delete: true`. Confirms the exact multi-card prompt and returns `deleted_ids`. |
| `deactivate_all` | `confirm_deactivate_all: true` and no selector, only after an explicit request to deactivate all cards in that module. Returns `deactivated_count` and `active_after: 0`. Zero active cards is a no-op. |

Select by `connection_id` from the current module inventory or by one exact safe
`label`. Use a GUID when labels are duplicated, redacted, or contain Studio
delimiters. List again on `CONNECTION_NOT_FOUND` or
`CONNECTION_LABEL_AMBIGUOUS`. Keep passwords, tokens, private URLs and settings
out of arguments and conversation. `label_redacted: true` means the tool
withheld the raw label.
For a configured `ConnectionPath`, automatic labels and labels containing that
path return `label_redacted: true`, and `rename` refuses a new label containing
the path with `CONNECTION_RENAME_LABEL_UNSAFE`.

Batch selectors accept one array, `connection_ids` or `labels`, with 1–200
unique GUIDs or exact safe labels. Duplicate or ambiguous labels return
`CONNECTION_LABEL_AMBIGUOUS`. `CONNECTION_HIDDEN_BY_VIEW_FILTER` means a
filter, collapsed group or unavailable row prevented verified selection. Reveal
the target rows in Studio before trying again.

`list` and `read_access` work in read-only packages. Public names must be
ASCII identifiers starting with a letter or underscore, up to 128 characters.
Use the empty string to clear a public name. Studio may reject an invalid or
duplicate identifier (`CONNECTION_PUBLIC_NAME_INVALID`,
`CONNECTION_PUBLIC_NAME_DUPLICATE`) or hide the field
(`CONNECTION_PUBLIC_NAME_UNAVAILABLE`). `read_access` reports
`public_name_available` and returns null for an unavailable name.
Call `read_access` before supplying `public_name` and omit it when `public_name_available` is false.

For `test` and `batch_test`, use local memory
or blank SQLite, local XSD, or a blank external card. The tool reads the SQLite
mode before testing a populated address that could also be a relative file. An active card returns
`CONNECTION_TEST_UNAVAILABLE`. Route `CONNECTION_TEST_USE_SQLITE_WIZARD` to
`dock_connection_card` with `action: "test_sqlite"` and follow its file and WAL
rules. `CONNECTION_EXTERNAL_TEST_BLOCKED` means no external test was started.
When Studio requests a password, the tool cancels and returns
`CONNECTION_PASSWORD_PROMPT_REQUIRED`. Ask the user to enter it directly in
Studio.

Activation is limited to empty or local XSD and SQLite with a nonempty ID
verified as memory mode. Other targets return `CONNECTION_EXTERNAL_ACTIVATION`.
Deactivation is supported for any active card. The operation only switches
cards that need to change.

For activation and testing, verified encrypted SQLite memory cards require
the password prompt. On `SQLITE_SAVED_PASSWORD_UNSUPPORTED`, ask the user to
enable the prompt in Studio.

Deletion refuses known consumers (`CONNECTION_HAS_CONSUMERS`), unverified
consumers or closed submodels (`CONNECTION_CONSUMERS_UNVERIFIABLE`), and
unavailable deletion or mismatched confirmation (`CONNECTION_DELETE_UNAVAILABLE`).
For `delete` and `batch_delete`, send `force_delete: true` with
`confirm_delete: true` only if the user explicitly authorizes deletion with
known root-scenario consumers. Forced deletion still refuses unverifiable
consumers and returns `affected_consumer_ids` and `deleted_ids`.
After an ambiguous result, inspect the original `operation_id` and the prepared
module before making another change.
