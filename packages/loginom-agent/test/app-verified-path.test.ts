import { expect, test } from "bun:test"
import { loginomSaveMetadata } from "../../loginom-runtime/client/lib/user-results.mjs"
import { withLoginomMetadata } from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
import { requireStorageDestination } from "../../loginom-runtime/client/lib/storage-policy.mjs"
import { appVerifiedSummary } from "../src/app-verified"
import { decodeLoginomMetadata } from "../src/loginom-metadata"

const roots = { packages: "/user", inputs: "/input", exports: "/export" }
const start = { runtimeId: "11ee1723-3fb8-4d78-9175-e0ac53bf2af2", documentId: "document", startSequence: 10 }
const operation = { operation_id: "save", action_key: "package.save_checkpoint" }
const longPath = "/user/" + ("a".repeat(249) + "/").repeat(3) + "b".repeat(242) + ".lgp"

test.each([
  { name: "short clean path", path: "/user/summary.lgp", knownSecrets: [], projected: false },
  { name: "valid 1002-character path", path: longPath, knownSecrets: [], projected: true },
  { name: "valid path with a masked substring", path: "/user/2024-summary.lgp", knownSecrets: ["2024"], projected: true },
])("the inspection confirms its exact admitted path: $name", ({ path, knownSecrets, projected }) => {
  expect(requireStorageDestination(path, roots, "packages")).toBe(path)

  const makeReceipt = (original: boolean) => {
    const options = {
      verificationRequest: { kind: "save", original, ...start },
      receiptWindow: original ? undefined : { ...start, confirmedSequence: 20 },
      knownSecrets,
    }
    return loginomSaveMetadata({
      ...operation,
      status: original ? "AMBIGUOUS" : "SUCCEEDED",
      output: { package_ref: { path, active_identity: path } },
    }, options)
  }

  const metadata = (receipt: ReturnType<typeof makeReceipt>) => ({
    generation: 1,
    loginom: withLoginomMetadata({}, { receipt })._meta?.loginom,
  })
  const original = metadata(makeReceipt(true))
  const confirmation = metadata(makeReceipt(false))
  const displayedPath = decodeLoginomMetadata(confirmation.loginom)?.evidence?.find((item) => item.kind === "saved")?.path
  if (!displayedPath) throw new Error("Runtime omitted the saved path from its receipt")
  expect(displayedPath !== path).toBe(projected)

  const history = [
    { type: "user", id: "first" },
    { type: "assistant", id: "save", content: [{
      type: "tool" as const, id: "save-call", name: "loginom_dock_action_run",
      state: {
        status: "error", input: { ...operation, parameters: { path } }, metadata: original,
      },
    }] },
    { type: "user", id: "second" },
    { type: "assistant", id: "inspection", content: [{
      type: "tool" as const, id: "inspection-call", name: "loginom_dock_operation_inspect",
      state: { status: "completed", input: { operation_id: operation.operation_id }, metadata: confirmation },
    }] },
  ]

  const summary = appVerifiedSummary(history, "second")
  expect(summary.facts).toEqual([{
    evidence: { kind: "saved", path: displayedPath },
    source: { operationId: operation.operation_id, messageID: "inspection", toolCallID: "inspection-call" },
    saveConfirmedLater: true,
  }])
  expect(summary.notVerified.map(({ reason }) => reason)).not.toContain("noSaveReceipt")
})
