import {
  makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario,
  STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {schedulerSurface} from './scheduler-jobs-browser.mjs';
import {schedulerEditor} from './scheduler-jobs-editor.mjs';
import {schedulerNodeSelector} from './scheduler-jobs-node.mjs';
import {deleteSchedulerJobs, schedulerDeleteSurface} from './scheduler-jobs-delete.mjs';
import {schedulerDestination} from './scheduler-jobs-navigation.mjs';
import {changeSchedulerJobs, readSchedulerProperties} from './scheduler-jobs-actions.mjs';

const surface = `(ui,task) => (${schedulerSurface})(ui,task,${schedulerEditor},${schedulerNodeSelector},${schedulerDestination},${schedulerDeleteSurface})`;

const key = 'scheduler.jobs';
const string = {type: 'string', maxLength: 2048};
const bool = {type: 'boolean'};
const date = {oneOf: [{type: 'string'}, {const: null}]};
const address = studioObjectSchema({
  user_name: {type: 'string', minLength: 1, maxLength: 256},
  guid: {type: 'string', pattern: '^\\{?[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\\}?$'},
});
const item = studioObjectSchema({
  ...address.properties, caption: string, package_path: string, node_key: string, node_guid: string,
  node_name: string, enabled: bool, missing: bool, last_start_time: date, next_start_time: date,
});
const nullableString = {oneOf: [string, {const: null}]};
const integer = {type: 'integer'};
const properties = studioObjectSchema({
  main: studioObjectSchema({package_path: string, node_key: string, caption: string,
    description: string, enabled: bool}),
  schedule: studioObjectSchema({
    edtStartTime: nullableString, edtEndTime: nullableString, chkRepeat: bool,
    chkStartIfMissedSchedule: bool, edtPeriodCount: integer, cbbPeriodType: integer,
  }),
  dependencies: {type: 'array', items: studioObjectSchema({
    JobGuid: nullableString, JobGuid2: nullableString,
    StatusesArray: {oneOf: [{const: null}, {type: 'array', items: integer}]},
  })},
  startup: bool,
  variables: {type: 'array', items: studioObjectSchema({
    Name: nullableString, DestDisplayName: nullableString,
    DestDataType: {oneOf: [integer, {const: null}]}, DataType: {oneOf: [integer, {const: null}]},
  })},
  execution: studioObjectSchema({
    chkSkipOverlappedExecution: bool, chkTeach: bool, chkSavePackage: bool, chkStopTimeout: bool,
    edtStopTimeoutCount: integer, cbbStopTimeoutUnit: integer, edtHistoryCount: integer,
    cbxDeactivateUpstreamOnCompletion: integer,
  }),
});
const editCommands = ['inspect', 'edit', 'cancel_edit'];
const addCommands = ['create', 'cancel_add'];
const changeCommands = ['disable', 'enable', 'clone'];
const navigation = ['open_package', 'open_node', 'show_file'];
const commands = ['list', 'open', 'refresh', 'expand', 'collapse', 'select', 'return', 'delete', 'cancel_delete',
  ...changeCommands, ...editCommands, ...addCommands, ...navigation];

export const schedulerJobsOp = {
  mutates_package: false,
  tool: {
    name: 'dock_scheduler_jobs',
    description: 'Browse Studio scheduler tasks and manage owned definitions by owner and GUID. See references/studio/scheduler-jobs.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA,
      document_id: STUDIO_ID_SCHEMA,
      workflow_id: STUDIO_ID_SCHEMA,
      command: {enum: commands},
      jobs: {type: 'array', minItems: 1, maxItems: 8, items: address},
      package_path: string,
      caption: string,
      description: string,
      node_guid: address.properties.guid,
      node_name: string,
      whole_package: {const: true},
    }, ['operation_id', 'document_id', 'workflow_id', 'command']),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 20_000,
    output_schema: studioObjectSchema({
      document_id: STUDIO_ID_SCHEMA,
      command: {enum: commands},
      source_panel: {const: 'SchedulerForm;trpJobs'},
      total_observed: {type: 'integer', minimum: 0},
      complete: bool, truncated: bool, expanded: bool, package_saved: {const: false},
      items: {type: 'array', items: item},
      selection: {type: 'array', items: address},
      properties,
      draft: properties,
      affected: {type: 'array', items: item},
      deletion_cancelled: bool,
      destination: studioObjectSchema({package_path: string, node_guid: string, directory: string}, ['package_path']),
      controls: studioObjectSchema(Object.fromEntries(
        ['add', 'edit', 'clone', 'run', 'stop', 'delete', 'refresh'].map(name => [name, bool])),
      ),
    }, ['document_id', 'command', 'source_panel', 'total_observed', 'complete', 'truncated', 'expanded', 'package_saved', 'items']),
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    if (['select', 'delete', 'cancel_delete', ...changeCommands].includes(request.command) && !request.jobs?.length)
      throw Error('Provide the exact owner and GUID of every selected task.');
    if ([...editCommands, ...navigation, 'clone'].includes(request.command) && request.jobs?.length !== 1)
      throw Error('Choose exactly one task by owner and GUID.');
    if (request.command === 'edit' && request.caption === undefined && request.description === undefined && !request.whole_package)
      throw Error('Choose a caption or description to edit.');
    if (!['create', 'edit', 'cancel_add', 'cancel_edit'].includes(request.command) &&
        (request.caption !== undefined || request.description !== undefined)) throw Error('Unexpected editor fields.');
    if (request.node_guid !== undefined || request.node_name !== undefined) {
      if (!['create', 'cancel_edit'].includes(request.command) || !request.node_guid || request.node_name === undefined)
        throw Error('A node selection requires create or cancel_edit with an exact GUID and node name.');
    }
    if (request.whole_package && (request.command !== 'edit' || !request.package_path))
      throw Error('Confirm the exact saved package path when changing a task to the whole package.');
    const writable = ['create', 'edit', 'delete', ...changeCommands].includes(request.command);
    const prepared = prepareStudioScenario(request, context, {writable, extraTask: {key}});
    if ((request.command === 'create' || request.whole_package) &&
        (!request.package_path?.startsWith('/') || !/\.lgp$/i.test(request.package_path) ||
          request.package_path !== prepared.checkpoint.packagePath))
      throw Error('Choose the exact saved path of the prepared package.');
    return prepared;
  },
  browserCode: task => makeStudioBrowserCode(runScheduler, task, surface, makeStudioReceipt, runSchedulerEditor,
    editCommands, addCommands, changeCommands, navigation, changeSchedulerJobs, readSchedulerProperties, deleteSchedulerJobs),
  validateReceipt({parameters, checkpoint}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const out = outcome.output;
    const keyOf = ({user_name, guid}) => JSON.stringify([user_name, guid.replace(/[{}]/g, '').toLowerCase()]);
    const expected = parameters.jobs?.map(keyOf);
    const matches = rows => Boolean(rows && expected && rows.length === expected.length &&
      new Set(rows.map(keyOf)).size === rows.length && rows.every(row => expected.includes(keyOf(row))));
    const creates = ['create', 'clone'].includes(parameters.command);
    const foreign = out.affected?.some(item => item.user_name !== checkpoint.account);
    if (out.command !== parameters.command || out.document_id !== checkpoint.documentId ||
        out.items.length > out.total_observed || out.complete === out.truncated || foreign ||
        parameters.command === 'select' && !matches(out.selection) ||
        ['delete', 'edit'].includes(parameters.command) && (!matches(out.affected) || !outcome.effect_possible) ||
        creates && (out.affected?.length !== 1 || !outcome.effect_possible) ||
        parameters.command === 'cancel_delete' && out.deletion_cancelled !== true ||
        navigation.includes(parameters.command) && !out.destination) {
      throw Error('Scheduler receipt differs from the admitted request');
    }
  },
  redactForLog(outcome) {
    return {...outcome, output: {total_observed: outcome.output?.total_observed}};
  },
  uncertainCode: 'SCHEDULER_JOBS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original scheduler operation. An unverified gesture must be reconciled before another action.',
};

async function runScheduler(page, task, runtime, poll, evaluate, surface, receipt, editor,
  editCommands, addCommands, changeCommands, navigation, change, readProperties, deletion) {
  const result = options => receipt(task, {actionKey: task.key, ...options});
  const read = (stage, expected, parameters = task.parameters) =>
    evaluate(page, task, runtime, surface, {...task, parameters, stage, expected});
  const until = (fn, label) => poll(page, task.deadline, fn, {label});
  const wait = (stage, label, parameters, expected) => until(() => read(stage, expected, parameters), label);
  const succeed = (output, effectPossible = false) => result({status: 'SUCCEEDED', effectPossible,
    output: {...output, document_id: task.documentId, command: task.parameters.command}});
  let gesture = false;
  try {
    const {command} = task.parameters;
    const editing = editCommands.includes(command);
    const adding = addCommands.includes(command);
    const navigating = navigation.includes(command);
    const addresses = editing || navigating || ['select', 'delete', 'cancel_delete'].includes(command) ||
      changeCommands.includes(command);
    let output = await read(command === 'open' ? 'entry' : addresses ? 'plan' : 'list');
    if (output.refused) return result({status: 'NOT_APPLIED', code: 'SCHEDULER_ADDRESS_REFUSED', message: output.refused});
    if (output.unavailable) return result({status: 'NOT_APPLIED', code: 'SCHEDULER_ENTRY_UNAVAILABLE',
      message: 'Neither scheduler entry is available in this prepared view.'});
    if (addresses && !output.complete) return result({status: 'NOT_APPLIED', code: 'SCHEDULER_TARGETS_TRUNCATED',
      message: 'Request fewer selected tasks to verify each row.'});
    if (addresses && command !== 'delete') {
      gesture = true;
      await read('select');
      output = await read('selection');
    }
    if (['refresh', 'expand', 'collapse', 'return'].includes(command)) {
      gesture = true;
      if (command === 'return') {
        const {point} = await read('return');
        await page.mouse.click(point.x, point.y);
        await wait('returned', 'original scenario tab');
        return succeed(output);
      }
      await read(command === 'refresh' ? 'refresh' : 'group');
      return succeed(await wait(command === 'refresh' ? 'refreshed' : 'group_changed', 'updated scheduler tree'));
    }
    if (navigating) {
      const row = output.items[0];
      if (!row?.package_path?.startsWith('/') || row.missing || (command === 'open_node' && !row.node_guid))
        return result({status: 'NOT_APPLIED', code: 'SCHEDULER_DESTINATION_UNAVAILABLE',
          message: 'The exact package or node is absent from the selected task.'});
      const {point} = await read('context');
      await page.mouse.click(point.x, point.y, {button: 'right'});
      await wait('navigate', 'verified scheduler navigation entry', task.parameters, row);
      const destination = await wait('arrived', 'selected scheduler destination', task.parameters, row);
      return succeed({...output, destination});
    }
    if (command === 'delete' || command === 'cancel_delete') {
      gesture = true;
      return await deletion({task, read, wait, succeed, result, output});
    }
    if (adding || editing) {
      gesture = true;
      return await editor({task, read, wait, succeed, result, adding, output, readProperties, until});
    }
    if (changeCommands.includes(command))
      return await change({task, page, read, wait, succeed, result, readProperties, output});
    if (output.point) {
      gesture = true;
      await page.mouse.click(output.point.x, output.point.y);
      output = await wait('opened', 'loaded scheduler tree');
    }
    return succeed(output);
  } catch (error) {
    return result({status: gesture ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: gesture,
      cleanupComplete: !gesture, code: 'SCHEDULER_STATE_UNVERIFIED', message: error.message});
  } finally {
    if (gesture) {
      try { await read('release'); } catch {}
    }
  }
}

async function runSchedulerEditor({task, read, wait, succeed, result, adding, output, readProperties, until}) {
  const {command, package_path, caption, description, node_guid, node_name, whole_package} = task.parameters;
  const before = await read('inventory');
  const writing = ['create', 'edit'].includes(command);
  const target = adding ? null : output.items[0];
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  let opened = false;
  let applied = false;
  let draftEnabled;
  try {
    await read(adding ? 'open_add' : 'open_edit');
    await wait('editor:wait', 'scheduler editor');
    opened = true;
    const original = await readProperties(read, task.parameters);
    if (target && (original.main.package_path !== target.package_path ||
        original.main.node_key !== target.node_key || original.main.enabled !== target.enabled))
      throw Error('The opened editor does not match the selected task');
    if (adding && (original.main.package_path !== '' || original.main.node_key !== ''))
      throw Error('The new editor already has another target');
    const changes = writing || caption !== undefined || description !== undefined || node_guid !== undefined;
    if (node_guid) {
      await read('editor:set');
      await read('node:open');
      try {
        await wait('node:tree', 'visible scheduler node picker');
        await wait('node:select', 'rendered node with the requested GUID');
        await read(writing ? 'node:apply' : 'node:cancel');
        await wait('node:closed', 'closed node picker');
      } catch (error) {
        try {
          await read('node:cancel');
          await wait('node:closed', 'discarded node picker');
        } catch {}
        throw error;
      }
    }
    const draft = changes ? await readProperties(read, task.parameters, !node_guid) : original;
    const sameGuid = (left, right) => [left, right].every(value => typeof value === 'string') &&
      left.replace(/[{}]/g, '').toLowerCase() === right.replace(/[{}]/g, '').toLowerCase();
    const expectedKey = node_guid ?? (whole_package ? '' : target?.node_key ?? '');
    if (node_guid && !writing && draft.main.node_key !== original.main.node_key)
      throw Error('Cancel in the node picker changed the original key');
    if (!writing) {
      await read('editor:cancel');
      opened = false;
      let after = await wait('closed', 'closed scheduler editor');
      if (command === 'cancel_edit') {
        await read('open_edit');
        await wait('editor:wait', 'reopened original task');
        opened = true;
        const persisted = await readProperties(read, task.parameters);
        if (!same(original, persisted)) throw Error('The reopened editor differs after cancellation');
        await read('editor:cancel');
        opened = false;
        after = await wait('closed', 'closed scheduler editor after verification');
      }
      if (!same(before, await read('inventory'))) throw Error('The scheduler inventory changed during cancellation');
      return succeed({...after, properties: original, ...(changes ? {draft} : {})});
    }
    const expectedPath = adding ? package_path : target.package_path;
    if (!expectedPath || draft.main.package_path !== expectedPath ||
        (node_guid ? !sameGuid(draft.main.node_key, expectedKey) : draft.main.node_key !== expectedKey) ||
        draft.main.enabled !== original.main.enabled ||
        caption !== undefined && draft.main.caption !== caption ||
        description !== undefined && draft.main.description !== description)
      throw Error('The editor did not retain the requested main properties');

    draftEnabled = draft.main.enabled;
    const expected = {properties: draft, inventory: before};
    await read('editor:check', expected);
    applied = true;
    await read('editor:apply', expected);
    opened = false;
    await wait('closed', 'applied scheduler editor');

    const updated = await until(updatedRow, 'updated scheduler target');
    const params = {...task.parameters, command: 'inspect', jobs: [{user_name: updated.user_name, guid: updated.guid}]};
    const plan = await read('plan', undefined, params);
    if (plan.refused) throw Error(plan.refused);
    await read('select', undefined, params);
    await read('open_edit', undefined, params);
    await wait('editor:wait', 'reopened scheduler editor', params);
    opened = true;
    const persisted = await readProperties(read, params);
    if (!same(draft, persisted)) throw Error('The reopened editor differs from the verified draft');
    await read('editor:cancel', undefined, params);
    opened = false;
    const after = await wait('closed', 'closed scheduler editor');
    return succeed({...after, properties: persisted, affected: [updated]}, true);
  } catch (error) {
    if (!applied && opened) {
      try {
        await read('editor:cancel');
        await wait('closed', 'discarded scheduler editor');
        if (same(before, await read('inventory'))) return result({status: 'NOT_APPLIED',
          code: 'SCHEDULER_EDITOR_REFUSED', message: error.message});
      } catch {}
    }
    throw error;
  }

  async function updatedRow() {
    const rows = await read('inventory');
    const equalAddress = (a, b) => a.guid === b.guid && a.user_name === b.user_name;
    const candidates = adding ? rows.filter(row => !before.some(old => equalAddress(old, row))) :
      rows.filter(row => equalAddress(row, target));
    if (adding && !candidates.length) return null;
    const unaffected = before.filter(row => adding || !equalAddress(row, target));
    const match = rows.length === before.length + Number(adding) && candidates.length === 1 &&
      unaffected.every(row => rows.some(next => same(next, row))) && candidates[0];
    const targetMatches = match && (node_guid ?
      [match.node_key, match.node_guid].every(value => value.replace(/[{}]/g, '').toLowerCase() ===
        node_guid.replace(/[{}]/g, '').toLowerCase()) && match.node_name === node_name :
      match.node_key === (whole_package ? '' : target?.node_key ?? '') &&
        match.node_guid === (whole_package ? '' : target?.node_guid ?? '') &&
        match.node_name === (whole_package ? '' : target?.node_name ?? ''));
    if (!targetMatches || match.enabled !== draftEnabled || match.user_name !== task.account ||
        match.package_path !== (adding ? package_path : target.package_path))
      throw Error('The updated scheduler address or target could not be verified');
    return match;
  }
}
