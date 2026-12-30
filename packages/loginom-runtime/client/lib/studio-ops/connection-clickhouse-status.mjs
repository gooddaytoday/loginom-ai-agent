import { scenarioPreviewOp } from './scenario-preview.mjs';
import { makeStudioReceipt, studioBrowserRuntime } from './shared-browser.mjs';
import { bindClickHouseConsumer } from './connection-clickhouse-consumer-browser.mjs';

export function makeClickHouseImportStatusCode(task, errors) {
  const { document_id, workflow_id, target_node_id: node_id } = task.parameters;
  const preview = scenarioPreviewOp.browserCode({
    ...task, ref: task.workflowRef, deadline: task.deadline - 3000,
    parameters: { document_id, workflow_id, node_id, port_kind: 'variables', port_index: 1, view: 'variables', pin: false },
  });
  return `(${readImportStatus})(page,${JSON.stringify(task)},${studioBrowserRuntime},${bindClickHouseConsumer},${makeStudioReceipt},
    ${JSON.stringify(errors)},async page=>${preview})`;
}

async function readImportStatus(page, task, runtime, bind, receipt, errors, preview) {
  const { action, document_id, workflow_id, target_node_id, reference_node_id } = task.parameters;
  let handle, previewStarted = false, clean = true, status;
  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime})`);
    const before = await handle.evaluate(dispatch => dispatch('snapshot'));
    if (!before?.valid || before.kind !== 'import') throw Error();
    previewStarted = true;
    const result = await preview(page);
    clean = result?.cleanup_complete === true;
    if (!clean || !await handle.evaluate((dispatch, graph) => dispatch('sameGraph', graph), before)) throw Error();
    if (result.status === 'NOT_APPLIED' && result.error?.code === 'SCENARIO_PORT_INACTIVE') {
      status = { state: 'inactive' };
    }
    if (result.status === 'SUCCEEDED') {
      const port = result.output.ports?.[0];
      if (!port?.sample_complete || port.port !== 1 || port.port_kind !== 'variables') throw Error();
      const code = port.variables?.find(variable => variable.name === 'ErrCode')?.cell;
      const message = port.variables?.find(variable => variable.name === 'ErrMsg')?.cell;
      if (code?.type !== 'integer' || typeof code.value !== 'string' || !/^[012]$/.test(code.value) ||
          message?.type !== 'string' || (code.value !== '0' && typeof message.value !== 'string')) throw Error();
      const error_code = Number(code.value);
      status = { state: 'available', error_code, ...(error_code !== 0 && {
        error_category: errors.find(([, pattern]) => new RegExp(pattern, 'i').test(message.value))[0],
      }) };
    }
  } catch {
    // Only the status code and an allowlisted category leave the browser tool.
    status = undefined;
    if (previewStarted && handle) {
      try { clean = clean && await handle.evaluate(dispatch => dispatch('canvas')) === true; }
      catch { clean = false; }
    }
  } finally {
    await handle?.dispose().catch(() => {});
  }
  return receipt(task, { actionKey: 'connection.clickhouse', status: status ? 'SUCCEEDED' : clean ? 'NOT_APPLIED' : 'AMBIGUOUS',
    effectPossible: !clean, cleanupComplete: clean, code: status ? null : 'CLICKHOUSE_IMPORT_STATUS_UNCONFIRMED',
    output: status ? { action, document_id, workflow_id, target_node_id, reference_node_id, import_status: status } : {},
  });
}
