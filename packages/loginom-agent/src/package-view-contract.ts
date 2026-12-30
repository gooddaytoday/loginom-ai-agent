import { PackageViewRequest, PackageViewStatus } from "@loginom-ai-agent/loginom-host/package-access"
import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

export const openPackageView = { input: PackageViewRequest, output: PackageViewStatus, errors: {} }

export const packageViewRpc = Rpc.define({
  id: "loginom.window",
  methods: {
    openPackage: {
      input: Schema.toStandardSchemaV1(openPackageView.input),
      output: Schema.toStandardSchemaV1(openPackageView.output),
      errors: {},
    },
  },
  events: {},
})
