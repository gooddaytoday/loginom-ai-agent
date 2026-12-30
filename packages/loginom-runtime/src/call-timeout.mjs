const DEFAULT_CALL_TIMEOUT_MS = 105_000
const REPLY_MARGIN_MS = 15_000
const MAX_OPERATION_TIMEOUT_MS = 300_000

// Keep this module zero-dependency so Host and validation paths never load the
// executor tree. Mirrors STUDIO_OPS declarations with timeout_ms > 90_000.
const STUDIO_OP_TIMEOUT_MS = Object.freeze({
  dock_connection_clickhouse: 100_000,
  dock_connection_mysql: 100_000,
  dock_connection_oracle: 100_000,
  dock_connection_warehouse: 100_000,
  dock_visualizer_cube_detail_stats: 120_000,
  dock_visualizer_cube_filters: 120_000,
  dock_visualizer_cube_format: 120_000,
  dock_visualizer_cube_layout: 120_000,
  dock_visualizer_cube_measures: 120_000,
  dock_visualizer_data_quality: 120_000,
  dock_visualizer_statistics: 120_000,
  dock_visualizer_table: 120_000,
  dock_visualizer_table_detail: 120_000,
  dock_visualizer_table_layout: 120_000,
})

// Synchronous source/context reads include owned opening and cleanup. Cursor
// continuations carry no public budget; the reader retains its original deadline.
export function runtimeCallTimeout(name, args, operationTimeoutMs) {
  // Prepare owns up to 120 s in the browser (125 s transport), followed by a
  // separate 15 s geometry read. Let those bounded replies reach the owner;
  // this IPC allowance does not extend the browser's preparation deadline.
  if (name === "dock_prepare") return 155_000
  // Recovery start waits for the original executor stop and finish composes
  // release-proof (up to 90 s) with result readers; both stay bounded here.
  if (name === "dock_browser_recovery") return 300_000
  if (name === "dock_node_read" && args && typeof args === "object"
    && ["source", "context"].includes(args.kind)) {
    const budget = args.cursor !== undefined ? 1_800_000
      : Number.isSafeInteger(args.budget_ms) && args.budget_ms >= 1 && args.budget_ms <= 1_800_000
        ? args.budget_ms : args.kind === "context" ? 600_000 : 300_000
    return budget + REPLY_MARGIN_MS
  }
  const declared = Number.isSafeInteger(operationTimeoutMs)
    && operationTimeoutMs >= 1 && operationTimeoutMs <= MAX_OPERATION_TIMEOUT_MS
    ? operationTimeoutMs
    : Object.hasOwn(STUDIO_OP_TIMEOUT_MS, name) ? STUDIO_OP_TIMEOUT_MS[name] : undefined
  return declared !== undefined ? Math.max(DEFAULT_CALL_TIMEOUT_MS, declared + REPLY_MARGIN_MS) : DEFAULT_CALL_TIMEOUT_MS
}
