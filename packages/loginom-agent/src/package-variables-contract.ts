import { ReadStoredPackage } from "@loginom-ai-agent/loginom-host/package-folder"
import { Schema } from "effect"
import { LoginomPackageVariables } from "./loginom-metadata"

export const PackageVariablesSnapshot = Schema.Struct({
  ...LoginomPackageVariables.fields,
  truncated: Schema.Boolean,
})
export type PackageVariablesSnapshot = typeof PackageVariablesSnapshot.Type

const empty = Schema.toStandardSchemaV1(Schema.Struct({}))

export const packageVariablesRpc = {
  id: "loginom.package-variables",
  methods: {
    variables: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({
          sessionID: Schema.NonEmptyString,
          localPath: Schema.optional(Schema.NonEmptyString),
        }),
      ),
      output: Schema.toStandardSchemaV1(
        Schema.Union([
          Schema.Struct({ snapshot: PackageVariablesSnapshot }),
          Schema.Struct({ snapshot: Schema.Null, reason: Schema.Literal("server_snapshot_unavailable") }),
        ]),
      ),
      errors: {
        invalid_session: empty,
        invalid_path: empty,
        access_denied: empty,
        file_not_found: empty,
        file_changed: empty,
        package_too_large: empty,
        invalid_package: empty,
        unreadable_package: empty,
      },
    },
    stored: {
      input: Schema.toStandardSchemaV1(ReadStoredPackage),
      output: Schema.toStandardSchemaV1(Schema.Struct({ snapshot: PackageVariablesSnapshot })),
      errors: { unreadable_package: empty },
    },
  },
  events: {},
}
