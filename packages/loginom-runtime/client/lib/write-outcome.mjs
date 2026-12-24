import { stepWriteTool } from './step-retry.mjs';

const reads = new Set(['dock_workspace_observe', 'dock_action_describe', 'dock_operation_inspect',
  'dock_node_status', 'dock_node_wait', 'dock_node_source', 'dock_node_context', 'dock_artifact_delivery_status',
  'dock_storage_source', 'dock_storage_list', 'dock_storage_download_status', 'dock_storage_download_wait',
  // They fill, stop or drop a private local copy of a server file; Loginom itself does not change (D71).
  'dock_storage_download_start', 'dock_storage_download_cancel', 'dock_storage_download_cleanup',
  'browser_snapshot', 'browser_find', 'browser_take_screenshot', 'browser_wait_for']);

export function savedPackagePath(value) {
  return typeof value === 'string' && /^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+\.lgp$/i.test(value)
    && !value.split('/').some(part => part === '.' || part === '..') ? value : null;
}

export function isReadCall({ name, arguments: args, packageArtifact }) {
  return reads.has(name) || name === 'dock_node_read' && (args?.execution ?? 'existing') === 'existing'
    || name === 'dock_browser_recovery' && args?.action === 'status'
    || name === 'dock_prepare' && args?.copy_for_edit !== true && !packageArtifact
      && ['open_package', 'existing_workflow'].includes(args?.intent);
}

// A step that sends data out of Loginom when it runs: a repeat can send the same data twice. A GET only reads, and a
// new REST node without a method is a GET.
function sendsOutside(name, args) {
  const type = args?.target?.type;
  if (name !== 'dock_node_apply' || args?.finish !== 'execute' || typeof type !== 'string') return false;
  if (type === 'exports.database' || type === 'integration.soap_request') return true;
  if (type !== 'integration.rest_request') return false;
  const method = args.parameters?.connection?.method;
  return method === undefined ? args.target.kind !== 'new' : method !== 'GET';
}

export function writeIntent(input, workspace, { owner, uploadPath, knownOperation }) {
  const { name, arguments: args } = input;
  const prepare = name === 'dock_prepare';
  const copyForEdit = prepare && args?.copy_for_edit === true;
  if (name === 'dock_node_stop' || name === 'dock_node_cancel' || name === 'dock_artifact_delivery_cancel' ||
      name === 'dock_operation_recover' && args?.strategy === 'abandon_operation')
    return { effect: 'control', owner, operationId: args?.operation_id };
  if (isReadCall(input)) return { effect: 'read' };
  const action = name === 'dock_action_run' && typeof args?.action_key === 'string' ? args.action_key : name;
  const save = name === 'dock_action_run' && stepWriteTool(name, args);
  const operationID = typeof args?.operation_id === 'string' && args.operation_id.length ? args.operation_id : null;
  const current = savedPackagePath(workspace?.package_ref?.path);
  const destination = savedPackagePath(save ? args?.parameters?.path : uploadPath);
  return {
    effect: save ? 'save' : prepare ? 'package' : name.startsWith('dock_node_') || action.startsWith('node.') ? 'node' : 'other',
    operation: action,
    paths: copyForEdit ? [] : [...new Set([current, destination].filter(Boolean))],
    receipt: { owner, operationID, fresh: operationID !== null && !knownOperation(operationID) },
    ...(sendsOutside(name, args) && { outside: true }),
    baseline: {
      document: workspace?.document_id ?? null,
      workflow: workspace?.workflow_ref?.workflow_id ?? null,
      packagePath: copyForEdit ? savedPackagePath(args.package_path) : destination ?? current,
      savedDigest: null,
      draft: !copyForEdit && (workspace?.package_ref?.persisted === false
        || prepare && !input.packageArtifact && (args?.intent ?? 'new_draft') === 'new_draft'),
    },
  };
}

// An executed node read is a write without step facts, so its own settled receipt from dock_node_wait or a resolved
// dock_operation_inspect settles it; dock_artifact_delivery_status does the same for an asynchronous delivery. A failed run with complete
// cleanup releases the chat; its effect stays uncertain.
export function executedReadVerdict(reply, operationId) {
  let result = reply?.structuredContent;
  if (!result && reply?.content?.[0]?.type === 'text') {
    try { result = JSON.parse(reply.content[0].text); } catch { return; }
  }
  const receipt = result?.action_key === 'operation.inspect'
    ? result.status === 'SUCCEEDED' && result.output?.state === 'resolved' ? result.output.outcome : undefined
    : result?.state === 'settled' ? result : undefined;
  if (receipt?.operation_id !== operationId || receipt.cleanup_complete !== true) return;
  if (receipt.status === 'SUCCEEDED') return 'applied';
  if (['NOT_APPLIED', 'FAILED'].includes(receipt.status)) return receipt.effect_possible === false ? 'not_applied' : 'released';
}

export function writeReplyVerdict(reply, name, args, beforeDispatch = false) {
  const stepWrite = stepWriteTool(name, args);
  // A dispatched step must settle through its step receipt.
  if (stepWrite && !beforeDispatch) return;
  let result = reply.structuredContent;
  if (!result && reply.content?.[0]?.type === 'text') {
    try { result = JSON.parse(reply.content[0].text); } catch { return name?.startsWith('browser_') && !reply.isError ? 'applied' : undefined; }
  }
  const outcome = result?.outcome ?? result?.output?.outcome ?? result;
  if (['AMBIGUOUS', 'unresolved', 'pending'].includes(outcome?.status)) return;
  if (outcome?.status === 'NOT_APPLIED' || (!stepWrite && outcome?.status === 'FAILED'))
    return outcome.effect_possible === false && outcome.cleanup_complete === true ? 'not_applied' : undefined;
  if (stepWrite) return;
  if (result?.state && result.state !== 'settled') return;
  if (result?.prepared === false || outcome?.cleanup_complete === false || outcome?.pending_phase) return;
  return reply.isError ? undefined : 'applied';
}
