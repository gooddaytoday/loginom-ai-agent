# Check a package reference version mask

Use `dock_reference_mask_check` when the user asks whether Studio accepts the syntax of a version mask without applying it. Start in the prepared writable scenario of the consumer package with the reference already present.

Pass `operation_id`, the prepared `document_id` and `workflow_id`, and exactly one selector, `name` or `hint_path`. Match the reference's exact name or listed path. Pass one `version_mask` string as given, including `""` when the user wants to check an empty value.

On `SUCCEEDED`, read `output.validation`.

- `valid` means the Studio field accepted the syntax.
- `invalid_format` means Studio reported a format error.
- `required` means Studio rejected the empty field as requiring a value.

`output.version_mask` is the tested string. `output.reference.version_mask` is the original mask verified after Cancel. The tool returns to the consumer scenario and reports `applied: false` and `package_saved: false`. Treat a refusal or an ambiguous result as an unconfirmed check.

This checks syntax only. Provider-version compatibility requires a separate check.
