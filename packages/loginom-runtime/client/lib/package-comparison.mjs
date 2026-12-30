export function packageComparisons({ storage, prepared }) {
  const pending = new Map()
  const completed = new Map()

  async function snapshot() {
    const workspace = prepared()
    const path = workspace?.package_ref?.path
    const document = workspace?.document_id
    if (typeof path !== "string" || !document || (await storage.workspace(path))?.modified !== false) return
    const hash = await storage.digest(path)
    if (hash && prepared() === workspace && (await storage.workspace(path))?.modified === false)
      return { path, document, hash }
  }

  function remember(map, key, value) {
    map.delete(key)
    map.set(key, value)
    if (map.size > 24) map.delete(map.keys().next().value)
  }

  return {
    forget(path) {
      for (const [id, entry] of completed) if (entry.path === path) completed.delete(id)
    },
    async start(tool, args) {
      if (tool !== "dock_node_read" || args.execution !== "execute" || typeof args.operation_id !== "string") return
      if (pending.has(args.operation_id) || completed.has(args.operation_id)) return
      const observed = await snapshot().catch(() => undefined)
      if (observed) remember(pending, args.operation_id, observed)
    },
    async finish(result) {
      const operationId = result?.operation_id
      const before = pending.get(operationId)
      if (!before || result.state !== "settled") return
      pending.delete(operationId)

      const receipt = result.outcome
      const output = receipt?.output
      const execution = output?.execution
      const ports = output?.output?.ports
      const node = output?.target?.node?.ref?.node_id ?? output?.node?.ref?.node_id ?? output?.node?.node_id
      if (receipt?.status !== "SUCCEEDED" || receipt.cleanup_complete !== true || execution?.status !== "completed" ||
          !execution.execution_id || !node || ports?.length !== 1) return
      const [port] = ports
      if (port.fresh !== true || port.port_kind === "tree" || port.execution_id !== execution.execution_id ||
          !port.port_guid || !Number.isSafeInteger(port.row_count) || port.row_count < 0) return

      const after = await snapshot().catch(() => undefined)
      if (after?.document !== before.document || after?.path !== before.path || after?.hash !== before.hash) return
      const executionId = execution.execution_id
      remember(completed, operationId, {
        ...before, node, port: port.port_guid,
        run: { kind: "executed", executionId, scope: "workspace" },
        table: { kind: "tableRead", executionId, rowCount: port.row_count },
      })
    },
    compare({ originalPath, copyPath, originalHash, copyHash }) {
      const receipts = [...completed.values()].reverse()
      for (const copy of receipts) {
        if (copy.path !== copyPath || copy.hash !== copyHash) continue
        const original = receipts.find((item) => item.path === originalPath && item.hash === originalHash &&
          item.node === copy.node && item.port === copy.port && item.run.executionId !== copy.run.executionId)
        if (original) return {
          original: { run: original.run, table: original.table },
          copy: { run: copy.run, table: copy.table },
          output: { node: copy.node, port: copy.port },
        }
      }
    },
  }
}
