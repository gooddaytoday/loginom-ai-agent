# Package properties (`PackageForm`)

Use `dock_package_properties` in a prepared Studio 7.4.2 session with the
current `operation_id`, `document_id`, and `workflow_id`. Changes remain in
memory. Saving is a separate operation performed only on explicit user request.
A successful receipt reports `package_saved: false`.

## Actions

- `action: "read"` — works on writable and read-only packages. Returns
  `properties`, per-field `disabled` flags, `read_only`, and `apply_disabled`.
- `action: "set"` — requires at least one of the 7 property fields below and a
  writable prepared package. Reopens `PackageForm` after Apply or Cancel to
  verify the resulting state in Studio.

## Fields

| Parameter | Studio control | Notes |
| --- | --- | --- |
| `name` | `edtName` | Unicode letters, digits, and `_` only (1–240 chars); no spaces or hyphens. Disabled on saved packages. Renaming a draft updates `workflow_ref` breadcrumbs. |
| `version` | `edtVersion` | Strict SemVer 2.0.0 (`1.0.0`, `1.0.0-beta.1`, `1.0.0+build.123`). Rejects `1.2`, `01.2.3`, `^1.0.0`, `1.2.3.4`, `-1.2.3`, trailing `-`/`+`, and leading zeros. |
| `locale` | `cbxLocale` | Locale code or displayed label. Supports `""` (server default) and `"root"` (invariant). |
| `deactivate_upstream_on_completion` | `cbxDeactivateUpstreamOnCompletion` | Integer `0` (server default), `1` (enabled), or `2` (disabled). Non-editable ComboBox input remains selectable. |
| `binary_cmp_uniq_values` | `chbBinaryCmpUniqValues` | Boolean checkbox toggled via `DisplayEl`. |
| `use_base_package_file_storage` | `chbUseBasePackageFileStorage` | Boolean checkbox toggled via `DisplayEl`. |
| `markdown_enabled` | `chbMarkdownEnabled` | Boolean checkbox for note Markdown formatting. |

## Validation, cancel, and confirmation

- `apply: false` enters and validates the requested values in `PackageForm`,
  then cancels and reopens the dialog to verify original values remain intact.
  Receipt reports `applied: false`, `cancelled: true`, `draft_validated: true`,
  and `effect_possible: false`.
- `confirm_locale_change` is allowed only together with `locale`. When Studio
  shows a confirmation prompt after Apply, `false` declines the prompt and
  cancels `PackageForm` (verifying unchanged values); `true` (or omitted)
  confirms Apply.
- On read-only packages, `chbMarkdownEnabled` may appear enabled in Studio even
  though `btnApply` is disabled (`apply_disabled: true`). `set` refuses with
  `PACKAGE_PROPERTIES_READ_ONLY` before modifying any control.
- On `AMBIGUOUS`, inspect the original operation and reopen `PackageForm` before
  retrying.
