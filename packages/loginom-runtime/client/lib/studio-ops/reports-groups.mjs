import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {reportsComposition, reportsSurface, runReports} from './reports-groups-browser.mjs';

const id = description => ({...STUDIO_ID_SCHEMA, description});
const name = {type: 'string', description: 'Exact Studio display name.'};
const identity = {
  document_id: id('Document ID from the prepared workspace.'),
  workflow_id: id('Workflow ID from the prepared workspace.'),
};
const groupPath = {
  type: 'array', items: name,
  description: 'Full group path from this package’s Reports root. Use [] for the root.',
};
const card = studioObjectSchema({
  kind: {enum: ['group', 'report'], description: 'Studio card type in the requested parent.'}, name,
});
const actions = ['create', 'group'];
const members = {
  type: 'array', items: card,
  description: 'For group, supply at least two distinct direct cards by exact name and kind. Omit for create.',
};

const inputs = {operation_id: id('Unique operation ID for this request.'), ...identity, group_path: groupPath};
const output = {
  ...identity, group_path: groupPath, cards: {type: 'array', items: card},
  returned_to_scenario: {const: true}, package_saved: {const: false},
};

function checkPath(path) {
  if (path.some(part => !part.trim()))
    throw Error('Use exact, non-blank group names from the Reports root.');
}

function validateReceipt(operation, receipt) {
  if (receipt.status !== 'SUCCEEDED') return;
  const {output} = receipt;
  const request = operation.parameters;
  const newGroup = request.action && output.cards.filter(card => card.name === request.name);
  if (receipt.phase !== 'verified' || output.document_id !== request.document_id
    || output.workflow_id !== request.workflow_id
    || JSON.stringify(output.group_path) !== JSON.stringify(request.group_path)
    || receipt.effect_possible !== operation.browserTask.writable
    || (request.action && (output.action !== request.action || output.name !== request.name
      || newGroup.length !== 1 || newGroup[0].kind !== 'group'
      || reportsComposition(output.members) !== reportsComposition(request.members ?? []))))
    throw Error('Reports receipt does not match the requested workflow, group path or action.');
}

export const reportsListOp = {
  mutates_package: false,
  tool: {
    name: 'dock_reports_list',
    description: 'Read the direct report and group cards at a full path in the prepared package. Returns to the prepared scenario. See references/studio/reports-groups.md.',
    inputSchema: studioObjectSchema(inputs),
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: 'reports.list', revision: '1', capability: 'reports.list', timeout_ms: 35_000,
    output_schema: studioObjectSchema(output),
  },
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: 'REPORTS_LIST_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Reports operation and scenario tab before repeating the request.',
  prepare(request, context) {
    checkPath(request.group_path);
    return prepareStudioScenario(request, context, {writable: false, extraTask: {actionKey: 'reports.list', writable: false}});
  },
  browserCode: task => makeStudioBrowserCode(runReports, task, reportsSurface, makeStudioReceipt, reportsComposition),
  validateReceipt,
};

export const reportsGroupsOp = {
  mutates_package: true,
  tool: {
    name: 'dock_reports_groups',
    description: 'Create an empty group or group explicit direct cards at a full Reports path in the prepared writable package. Confirms the parent and new group, then returns to the scenario. See references/studio/reports-groups.md.',
    inputSchema: studioObjectSchema({
      ...inputs,
      action: {enum: actions, description: 'Create an empty group or group the requested direct cards.'},
      members,
      name: {...name, description: 'New group name. Use a non-blank name of up to 5,000 UTF-16 code units, free in this parent.'},
    }, [...Object.keys(inputs), 'action', 'name']),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: 'reports.groups', revision: '1', capability: 'reports.groups', timeout_ms: 65_000,
    output_schema: studioObjectSchema({...output, action: {enum: actions}, name, members}),
  },
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: 'REPORTS_GROUPS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Reports operation and both groups before repeating any write.',
  prepare(request, context) {
    checkPath(request.group_path);
    if (!request.name.trim() || request.name.length > 5000)
      throw Error('Use a non-blank group name of up to 5,000 UTF-16 code units.');
    if (request.action === 'create' && request.members !== undefined)
      throw Error('Omit members when creating an empty group.');
    if (request.action === 'group' && (!request.members || request.members.length < 2
      || request.members.some(card => !card.name.trim())
      || new Set(request.members.map(card => JSON.stringify([card.kind, card.name]))).size !== request.members.length))
      throw Error('Supply at least two distinct direct cards by exact name and kind in members.');
    return prepareStudioScenario(request, context, {extraTask: {actionKey: 'reports.groups', writable: true}});
  },
  browserCode: reportsListOp.browserCode,
  validateReceipt,
};
