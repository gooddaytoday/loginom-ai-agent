import { USER_PREVIEW_WIRE_BUDGET } from '../user-preview-budget.mjs';
import { canvasNodeBody } from './canvas-nodes-browser.mjs';
import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import { runWebServicesModes, webServicesModesSurface } from './web-services-modes-browser.mjs';

const key = 'web_services.modes';
const id = STUDIO_ID_SCHEMA;
const bool = { type: 'boolean' };
const string = { type: 'string' };
const choice = (...values) => ({ type: 'string', enum: values });
const ownModes = {
  command_line: 'rbDefinesByCommandLine',
  always_run: 'rbAlwaysRun',
  always_teach: 'rbAlwaysTeach',
};
const batchFields = {
  run_batch_mode: 'chbRunBatchMode',
  teach_batch_mode: 'chbTeachBatchMode',
};
const batch = { run_batch_mode: bool, teach_batch_mode: bool, own_mode: choice(...Object.keys(ownModes)) };
const modes = ['server_default', 'enabled', 'disabled'];
const mode = choice(...modes);
const code = { type: 'integer', enum: [0, 1, 2] };
const deactivation = { code, mode };
const port = choice('common', 'session', 'both');
const value = { oneOf: [string, { type: 'number' }, bool, { const: null }] };
const rows = { type: 'array', maxItems: 200, items: studioObjectSchema({
  Index: { type: 'integer' }, Name: string, DisplayName: string,
  DataType: { type: 'integer' }, ValueVariant: value, Description: string,
}) };
const preview = studioObjectSchema({
  port: choice('common', 'session'), request_id: value, rows, package_file_name: value, package_file_path: value,
}, ['port', 'request_id', 'rows']);
const actions = {
  batch_modes_read: ['node_id'],
  batch_modes_set: ['node_id', ...Object.keys(batch), 'apply', 'verify_reopen'],
  deactivation_read: [],
  deactivation_set: ['mode', 'apply'],
  read_request_id: ['node_id', 'port'],
};
const identity = { document_id: id, workflow_id: id, action: choice(...Object.keys(actions)) };
const inputSchema = studioObjectSchema({
  operation_id: id, ...identity, node_id: id, ...batch, mode, port, apply: bool, verify_reopen: bool,
}, ['operation_id', ...Object.keys(identity)]);
const base = { ...identity, package_saved: { type: 'boolean', const: false } };
const batchResult = { node_id: id, ...batch };
const output_schema = {
  type: 'object',
  oneOf: [
    studioObjectSchema({ ...base, ...batchResult, action: { const: 'batch_modes_read' } }),
    studioObjectSchema({
      ...base, ...batchResult, action: { const: 'batch_modes_set' }, previous: studioObjectSchema(batch),
      applied: bool, verified_reopen: bool,
    }),
    studioObjectSchema({ ...base, ...deactivation, action: { const: 'deactivation_read' } }),
    studioObjectSchema({
      ...base, ...deactivation, action: { const: 'deactivation_set' }, previous_code: code, applied: bool,
    }),
    studioObjectSchema({
      ...base, node_id: id, port, action: { const: 'read_request_id' },
      previews: { type: 'array', items: preview, minItems: 1, maxItems: 2 },
    }),
  ],
};
const browserArgs = [
  webServicesModesSurface, makeStudioReceipt,
  { key, ownModes, batchFields, modes, budget: USER_PREVIEW_WIRE_BUDGET - 2_000 },
  readPreviewRows, canvasNodeBody,
];

export const webServicesModesOp = {
  tool: {
    name: 'dock_web_services_modes',
    description: 'Read or set Studio batch modes and package deactivation, or read RequestId from active scenario variable outputs. See references/studio/web-services-modes.md.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 30_000, output_schema },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: 'WEB_SERVICES_RESULT_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Dock operation and Studio form before repeating the request.',
  prepare(request, context) {
    const { action, operation_id, document_id, workflow_id, ...input } = request;
    if (Object.keys(input).some(field => !actions[action].includes(field))) {
      throw Error('Unsupported parameter for the requested web services action');
    }
    if (action.startsWith('batch_') && !input.node_id) throw Error('A node_id is required for batch modes');
    if (action === 'deactivation_set' && !input.mode) throw Error('A deactivation mode is required');
    return prepareStudioScenario(request, context, { writable: action.endsWith('_set') });
  },
  browserCode: task => makeStudioBrowserCode(runWebServicesModes, task, ...browserArgs),
  redactForLog(record) {
    if (!record.output?.previews) return record;
    const { previews, ...output } = record.output;
    return {
      ...record,
      output: {
        ...output,
        previews: previews.map(({ port, rows, row_count }) => ({ port, row_count: rows?.length ?? row_count })),
      },
    };
  },
  validateReceipt({ parameters: p }, { status, output: o, effect_possible: effect }) {
    if (status !== 'SUCCEEDED') return;
    if (o.action !== p.action || o.document_id !== p.document_id || o.workflow_id !== p.workflow_id ||
        (p.node_id !== undefined && o.node_id !== p.node_id) || effect !== (o.applied === true)) {
      throw Error('Web services modes receipt differs from the admitted request');
    }
    if (p.action === 'batch_modes_set' &&
        (o.applied !== (p.apply !== false) || o.verified_reopen !== (p.verify_reopen !== false) ||
         Object.keys(batch).some(field => o[field] !== (o.applied ? p[field] ?? o.previous[field] : o.previous[field])))) {
      throw Error('Batch modes receipt differs from the requested state');
    }
    if (p.action.startsWith('deactivation_') &&
        (modes[o.code] !== o.mode ||
         p.action === 'deactivation_set' &&
         (o.applied !== (p.apply !== false) || o.code !== (o.applied ? modes.indexOf(p.mode) : o.previous_code)))) {
      throw Error('Deactivation receipt differs from the requested state');
    }
    if (p.action === 'read_request_id') {
      const expectedPort = p.port ?? 'both';
      const expected = expectedPort === 'both' ? ['common', 'session'] : [expectedPort];
      if (o.port !== expectedPort || o.previews.length !== expected.length ||
          o.previews.some(({ port, request_id, rows }, index) =>
            port !== expected[index] || !Object.is(rows.find(row => row.Name === 'RequestId')?.ValueVariant, request_id))) {
        throw Error('RequestId receipt differs from the requested ports');
      }
    }
  },
};

function readPreviewRows(rt, root, node, port, tid) {
  const variablesTid = tid + ';PreviewForm;VariablesForm';
  const form = rt.inside(root, variablesTid);
  const variables = rt.native(form)?.Controller;
  const store = rt.native(rt.inside(form, variablesTid + ';grdValuePreview'))?.getStore?.();
  if (!store || variables?.FModelNode !== node.data || variables?.FVariablesStore !== store ||
      variables.IsNodeDeactivated === true || store.hasPendingLoad?.() === true) return null;
  const { complete, items } = rt.readCompleteStoreRows(store);
  if (!complete) return null;
  const rows = items.map(({ data }) => {
    const { Index, Name, DisplayName, DataType, ValueVariant, Description } = data;
    const value = Object.prototype.toString.call(ValueVariant) === '[object Date]'
      ? ValueVariant.toISOString() : ValueVariant;
    rt.need(Number.isInteger(Index) && typeof Name === 'string' && Number.isInteger(DataType) &&
      (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) &&
      (DisplayName == null || typeof DisplayName === 'string') && (Description == null || typeof Description === 'string'),
    'VARIABLES_PREVIEW_ROW_UNAVAILABLE');
    return { Index, Name, DisplayName: DisplayName ?? '', DataType, ValueVariant: value, Description: Description ?? '' };
  });
  const request = rt.one(rows.filter(row => row.Name === 'RequestId'), 'RequestId');
  rt.need(request, 'REQUEST_ID_NOT_FOUND');
  const output = { port, request_id: request.ValueVariant, rows };
  if (port === 'common') {
    for (const [name, field] of [['PackageFileName', 'package_file_name'], ['PackageFilePath', 'package_file_path']]) {
      const row = rt.one(rows.filter(row => row.Name === name), name);
      if (row) output[field] = row.ValueVariant;
    }
  }
  return output;
}
