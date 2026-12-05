import test from "node:test"
import assert from "node:assert/strict"
import { packageComparisons } from "../client/lib/package-comparison.mjs"

const originalPath = "/user/Sales.lgp"
const copyPath = "/user/Копии агента/Sales.lgp"
const originalHash = "original-bytes"
const copyHash = "copy-bytes"
const review = { originalPath, copyPath, originalHash, copyHash }

test("compares only completed executions of the same output on the reviewed revisions", async () => {
  const hashes = new Map([[originalPath, originalHash], [copyPath, copyHash]])
  let workspace
  const proofs = packageComparisons({
    prepared: () => workspace,
    storage: { workspace: async () => ({ modified: false }), digest: async (path) => hashes.get(path) },
  })

  async function run(path, operationId, executionId, options = {}) {
    workspace = { document_id: path, package_ref: { path } }
    await proofs.start("dock_node_read", { operation_id: operationId, execution: options.mode ?? "execute" })
    if (options.changed) hashes.set(path, "concurrent-change")
    await proofs.finish({
      operation_id: operationId,
      state: "settled",
      outcome: {
        status: "SUCCEEDED",
        cleanup_complete: true,
        output: {
          node: { node_id: "result" },
          execution: { status: "completed", execution_id: executionId },
          output: {
            ports: [{
              port_guid: options.port ?? "out",
              fresh: true,
              row_count: options.rows ?? 120,
              execution_id: options.old ? "old-run" : executionId,
            }],
          },
        },
      },
    })
  }

  await run(originalPath, "original-operation", "original-run")
  await run(copyPath, "read-old", "existing-run", { mode: "existing" })
  await run(copyPath, "stale-port", "stale-run", { old: true })
  await run(copyPath, "other-port", "other-run", { port: "other" })
  await run(copyPath, "changed", "changed-run", { changed: true })
  assert.equal(proofs.compare(review), undefined)

  hashes.set(copyPath, copyHash)
  await run(copyPath, "copy-operation", "copy-run", { rows: 107 })
  assert.deepEqual(proofs.compare(review), {
    original: {
      run: { kind: "executed", executionId: "original-run", scope: "workspace" },
      table: { kind: "tableRead", executionId: "original-run", rowCount: 120 },
    },
    copy: {
      run: { kind: "executed", executionId: "copy-run", scope: "workspace" },
      table: { kind: "tableRead", executionId: "copy-run", rowCount: 107 },
    },
    output: { node: "result", port: "out" },
  })
  assert.equal(proofs.compare({ ...review, copyHash: "unreviewed-bytes" }), undefined)

  proofs.forget(copyPath)
  assert.equal(proofs.compare(review), undefined)
})
