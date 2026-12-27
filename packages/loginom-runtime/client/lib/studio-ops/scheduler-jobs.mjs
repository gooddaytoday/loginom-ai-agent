import {
  makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt, prepareStudioScenario,
  STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {schedulerSurface} from './scheduler-jobs-browser.mjs';
import {schedulerEditor} from './scheduler-jobs-editor.mjs';
import {schedulerNodeSelector} from './scheduler-jobs-node.mjs';
import {deleteSchedulerJobs, schedulerDeleteSurface} from './scheduler-jobs-delete.mjs';
import {schedulerEntry} from './scheduler-jobs-entry.mjs';
import {schedulerDestination} from './scheduler-jobs-navigation.mjs';
import {changeSchedulerJobs, readSchedulerProperties} from './scheduler-jobs-actions.mjs';

const surface = `(ui,task) => (${schedulerSurface})(ui,task,${schedulerEditor},${schedulerNodeSelector},${schedulerDestination},${schedulerDeleteSurface},${schedulerEntry})`;

const key = 'scheduler.jobs';
const string = {type: 'string', maxLength: 2048};
const bool = {type: 'boolean'};
const date = {oneOf: [{type: 'string'}, {const: null}]};
const nodeModes = ['tree', 'table'];
const sortDirections = ['ASC', 'DESC'];
const nodeOptions = ['node_selector_mode', 'node_filter', 'named_only', 'sort_by_guid', 'verify_mode_switch'];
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
const entrySources = ['scheduler', 'storage', 'package_tree', 'packages_list', 'canvas_node'];
const changeCommands = ['disable', 'enable', 'clone'];
const navigation = ['open_package', 'open_node', 'show_file'];
const commands = ['list', 'open', 'refresh', 'expand', 'collapse', 'select', 'return', 'delete', 'cancel_delete',
  ...changeCommands, ...editCommands, ...addCommands, ...navigation];

const browserArgs = [surface, makeStudioReceipt, runSchedulerEditor, editCommands, addCommands,
  changeCommands, navigation, changeSchedulerJobs, readSchedulerProperties, deleteSchedulerJobs, nodeOptions];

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
      entry_source: {enum: entrySources, description: 'Only for create or cancel_add; omit on open, list, and other commands.'},
      jobs: {type: 'array', minItems: 1, maxItems: 8, items: address},
      package_path: string,
      caption: string,
      description: string,
      node_guid: address.properties.guid,
      node_name: string,
      node_selector_mode: {enum: nodeModes},
      node_filter: nullableString,
      named_only: bool,
      sort_by_guid: {enum: sortDirections},
      verify_mode_switch: bool,
      package_picker: {enum: ['dialog', 'cancel']},
      whole_package: {
        const: true,
        description: 'For create or cancel_add, target the whole package without node_guid, node_name or canvas_node. Required with the exact saved package_path when edit converts a node task to the whole package.',
      },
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
      node_selector: studioObjectSchema({
        mode: {enum: nodeModes}, total_rows: {type: 'integer', minimum: 0},
        complete: bool, truncated: bool, named_only: bool, filter: string,
        sort_by_guid: {oneOf: [{enum: sortDirections}, {const: null}]},
        checked_guid: {oneOf: [address.properties.guid, {const: null}]},
        preserved_after_switch: {oneOf: [bool, {const: null}]},
      }),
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
    const source = request.entry_source ?? 'scheduler';
    const contextual = source !== 'scheduler';
    if (request.entry_source !== undefined && (!addCommands.includes(request.command) || !entrySources.includes(source)))
      throw Error('entry_source is only available when creating or cancelling a new task.');
    if (request.package_picker !== undefined &&
        (!addCommands.includes(request.command) || !['dialog', 'cancel'].includes(request.package_picker)))
      throw Error('package_picker is only available when creating or cancelling a new task.');
    const configuresPicker = nodeOptions.some(name => request[name] !== undefined);
    if (configuresPicker && !['create', 'cancel_add', 'cancel_edit'].includes(request.command))
      throw Error('Node picker options are only available for create, cancel_add, or cancel_edit.');
    if (request.node_selector_mode !== undefined && !nodeModes.includes(request.node_selector_mode) ||
        request.sort_by_guid !== undefined && (request.node_selector_mode !== 'table' ||
          !sortDirections.includes(request.sort_by_guid)))
      throw Error('GUID sorting requires table mode and ASC or DESC.');
    if (request.verify_mode_switch && !request.node_guid)
      throw Error('Provide the exact GUID and name to verify node picker mode switching.');
    if (request.whole_package) {
      if (!addCommands.includes(request.command) && request.command !== 'edit')
        throw Error('whole_package is only available for create, cancel_add, or edit.');
      if (request.node_guid !== undefined || request.node_name !== undefined || source === 'canvas_node')
        throw Error('whole_package cannot be combined with node_guid, node_name, or canvas_node.');
      if (request.command === 'edit' && !request.package_path)
        throw Error('Confirm the exact saved package path when changing a task to the whole package.');
    }
    const nodeEntry = source === 'canvas_node' || source === 'package_tree';
    if ((source === 'canvas_node' && !request.node_guid) || (contextual && !nodeEntry && request.node_guid))
      throw Error('Use an exact node GUID for a canvas entry and a package target for a file or packages-list entry.');
    if (request.node_guid !== undefined || request.node_name !== undefined) {
      const acceptsNode = ['create', 'cancel_edit'].includes(request.command) ||
        (request.command === 'cancel_add' && (!contextual || nodeEntry));
      if (!acceptsNode || !request.node_guid || request.node_name === undefined)
        throw Error('A node selection requires an exact GUID and node name.');
    }
    const writable = ['create', 'edit', 'delete', ...changeCommands].includes(request.command);
    const prepared = prepareStudioScenario(request, context, {writable, extraTask: {key}});
    const preparedPath = prepared.checkpoint.packagePath;
    if (request.command === 'cancel_add' && !contextual && (configuresPicker || request.node_guid) &&
        (!preparedPath?.startsWith('/') || !/\.lgp$/i.test(preparedPath) ||
          request.package_path !== undefined && request.package_path !== preparedPath))
      throw Error('Choose the exact saved package when previewing its nodes.');
    if (request.package_picker === 'dialog' &&
        (!preparedPath?.startsWith('/') || !/\.lgp$/i.test(preparedPath) ||
        request.package_path !== undefined && request.package_path !== preparedPath))
      throw Error('Choose the exact saved package when using the file dialog.');
    if (contextual && ((request.package_path !== undefined && request.package_path !== (preparedPath ?? '')) ||
        (source === 'storage' && !preparedPath)))
      throw Error('Use the exact prepared package for contextual entry.');
    const needsSavedPath = (request.command === 'edit' && request.whole_package) ||
      (request.command === 'create' && request.package_picker !== 'dialog' && (!contextual || Boolean(preparedPath)));
    if (needsSavedPath && (!request.package_path?.startsWith('/') || !/\.lgp$/i.test(request.package_path) ||
        request.package_path !== preparedPath))
      throw Error('Choose the exact saved path of the prepared package.');
    return prepared;
  },
  browserCode: task => makeStudioBrowserCode(runScheduler, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runScheduler, task, ...browserArgs),
  validateReceipt({parameters, checkpoint}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const out = outcome.output;
    const keyOf = ({user_name, guid}) => JSON.stringify([user_name, guid.replace(/[{}]/g, '').toLowerCase()]);
    const expected = parameters.jobs?.map(keyOf);
    const matches = rows => Boolean(rows && expected && rows.length === expected.length &&
      new Set(rows.map(keyOf)).size === rows.length && rows.every(row => expected.includes(keyOf(row))));
    if (outcome.phase === 'observed_state_accepted') {
      if (out.command !== parameters.command || out.document_id !== checkpoint.documentId ||
          out.items.length > out.total_observed || out.complete === out.truncated || out.affected ||
          !outcome.effect_possible) throw Error('Scheduler recovery differs from the admitted request');
      return;
    }
    const creates = ['create', 'clone'].includes(parameters.command);
    const foreign = out.affected?.some(item => item.user_name !== checkpoint.account);
    const soughtNodes = nodeOptions.some(name => parameters[name] !== undefined) ||
      parameters.node_guid !== undefined && (parameters.entry_source ?? 'scheduler') === 'scheduler';
    const nodes = out.node_selector;
    const pickerMismatch = soughtNodes !== Boolean(nodes) || nodes && (
      nodes.mode !== (parameters.node_selector_mode ?? 'tree') || !nodes.complete || nodes.truncated ||
      nodes.checked_guid !== (parameters.node_guid ?? null) ||
      nodes.sort_by_guid !== (parameters.sort_by_guid ?? null) ||
      nodes.preserved_after_switch !== (parameters.verify_mode_switch ? true : null) ||
      parameters.named_only !== undefined && nodes.named_only !== parameters.named_only ||
      parameters.node_filter !== undefined && nodes.filter !== (parameters.node_filter ?? ''));
    if (out.command !== parameters.command || out.document_id !== checkpoint.documentId ||
        out.items.length > out.total_observed || out.complete === out.truncated || foreign ||
        parameters.command === 'select' && !matches(out.selection) ||
        ['delete', 'edit'].includes(parameters.command) && (!matches(out.affected) || !outcome.effect_possible) ||
        creates && (out.affected?.length !== 1 || !outcome.effect_possible) ||
        parameters.command === 'cancel_delete' && out.deletion_cancelled !== true || pickerMismatch ||
        navigation.includes(parameters.command) && !out.destination) {
      throw Error('Scheduler receipt differs from the admitted request');
    }
  },
  redactForLog(outcome) {
    return {...outcome, output: {total_observed: outcome.output?.total_observed}};
  },
  uncertainCode: 'SCHEDULER_JOBS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original scheduler operation, observe the prepared scenario, then use accept_observed_state when offered.',
};

async function runScheduler(page, task, runtime, poll, evaluate, surface, receipt, editor,
  editCommands, addCommands, changeCommands, navigation, change, readProperties, deletion, nodeOptions) {
  const result = options => receipt(task, {actionKey: task.key, ...options});
  const read = (stage, expected, parameters = task.parameters) =>
    evaluate(page, task, runtime, surface, {...task, parameters, stage, expected});
  const until = (fn, label, deadline = task.deadline) => poll(page, deadline, fn, {label});
  const wait = (stage, label, parameters, expected) => until(() => read(stage, expected, parameters), label);
  const succeed = async (data, effectPossible = false) => {
    const output = {...data, document_id: task.documentId, command: task.parameters.command};
    await read('remember', {output, effectPossible});
    return result({status: 'SUCCEEDED', effectPossible, output});
  };
  const isEmptyGuid = value => !value || /^\{?0{8}-0{4}-0{4}-0{4}-0{12}\}?$/.test(value);
  let gesture = false;
  try {
    const {command} = task.parameters;
    if (task.verifyOnly) {
      const observed = await read('verify');
      if (observed.verified) return result({status: 'SUCCEEDED', ...observed.verified});
      return result({status: 'SUCCEEDED', phase: 'observed_state_accepted', effectPossible: true,
        output: {...observed, document_id: task.documentId, command}});
    }
    if (command === 'return') {
      const {point} = await read('return');
      if (point) {
        gesture = true;
        await page.mouse.click(point.x, point.y);
      }
      await wait('returned', 'original scenario tab');
      return await succeed({source_panel: 'SchedulerForm;trpJobs', total_observed: 0,
        complete: true, truncated: false, expanded: false, items: []});
    }
    const editing = editCommands.includes(command);
    const adding = addCommands.includes(command);
    const navigating = navigation.includes(command);
    const contextual = adding && task.parameters.entry_source && task.parameters.entry_source !== 'scheduler';
    if (contextual) {
      await read('entry:begin');
      gesture = true;
      await activateScheduler();
      const before = await read('inventory');
      await clickPoint(await read('entry:source'));
      return await editor({task, page, read, wait, succeed, result, adding, readProperties, until,
        contextual, before, activateScheduler, isEmptyGuid, nodeOptions});
    }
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
    if (['refresh', 'expand', 'collapse'].includes(command)) {
      gesture = true;
      await read(command === 'refresh' ? 'refresh' : 'group');
      return await succeed(await wait(command === 'refresh' ? 'refreshed' : 'group_changed', 'updated scheduler tree'));
    }
    if (navigating) {
      const row = output.items[0];
      if (!row?.package_path?.startsWith('/') || row.missing || (command === 'open_node' && isEmptyGuid(row.node_guid)))
        return result({status: 'NOT_APPLIED', code: 'SCHEDULER_DESTINATION_UNAVAILABLE',
          message: 'The exact package or node is absent from the selected task.'});
      const {point} = await read('context');
      await page.mouse.click(point.x, point.y, {button: 'right'});
      await wait('navigate', 'verified scheduler navigation entry', task.parameters, row);
      const destination = await wait('arrived', 'selected scheduler destination', task.parameters, row);
      return await succeed({...output, destination});
    }
    if (command === 'delete' || command === 'cancel_delete') {
      gesture = true;
      return await deletion({task, read, wait, succeed, result, output});
    }
    if (adding || editing) {
      gesture = true;
      return await editor({task, page, read, wait, succeed, result, adding, output, readProperties, until, isEmptyGuid, nodeOptions});
    }
    if (changeCommands.includes(command))
      return await change({task, page, read, wait, succeed, result, readProperties, output});
    if (output.point) {
      gesture = true;
      await page.mouse.click(output.point.x, output.point.y);
      output = await wait('opened', 'loaded scheduler tree');
    }
    return await succeed(output);
  } catch (error) {
    return result({status: gesture ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: gesture,
      cleanupComplete: !gesture, code: 'SCHEDULER_STATE_UNVERIFIED', message: error.message});
  } finally {
    if (gesture) {
      try { await read('release'); } catch {}
    }
  }

  async function clickPoint({point}) {
    if (point) await page.mouse.click(point.x, point.y);
  }

  async function activateScheduler() {
    await clickPoint(await wait('entry:scheduler', 'ready scheduler entry'));
    await wait('opened', 'loaded scheduler tree');
  }
}

async function runSchedulerEditor({task, page, read, wait, succeed, result, adding, output, readProperties,
  until, contextual, before: baseline, activateScheduler, isEmptyGuid, nodeOptions}) {
  const {command, package_path, caption, description, node_guid, node_name, whole_package, package_picker} = task.parameters;
  const before = baseline ?? await read('inventory');
  const writing = ['create', 'edit'].includes(command);
  const metadataOnly = command === 'edit' && !whole_package;
  const {node_selector_mode = 'tree', verify_mode_switch} = task.parameters;
  const showPicker = node_guid && !contextual || nodeOptions.some(name => task.parameters[name] !== undefined);
  const target = adding ? null : output.items[0];
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const sameGuid = (left, right) => [left, right].every(value => typeof value === 'string') &&
    left.replace(/[{}]/g, '').toLowerCase() === right.replace(/[{}]/g, '').toLowerCase();
  const matchesContextualNodeKey = value => sameGuid(value, node_guid) || (Boolean(node_name) && value === node_name);
  const nodeNameMismatch = 'The node name does not match the requested GUID';
  const refuseNodeName = () => result({status: 'NOT_APPLIED', code: 'SCHEDULER_ADDRESS_REFUSED',
    message: nodeNameMismatch});

  let opened = false;
  let applied = false;
  let draftEnabled;
  try {
    if (contextual) {
      const source = await wait('entry:target', 'addressed context row or node');
      if (source.nodeNameMismatch) {
        await closeNavigator();
        return refuseNodeName();
      }
      await page.mouse.click(source.point.x, source.point.y, {button: 'right'});
      const menu = await wait('entry:menu', 'addressed scheduler menu entry');
      if (menu.nodeNameMismatch) {
        await page.keyboard.press('Escape');
        await closeNavigator();
        await activateScheduler();
        if (!same(before, await read('inventory'))) throw Error('A refused entry changed the scheduler inventory');
        return refuseNodeName();
      }
      if (menu.missingDraft) {
        await page.keyboard.press('Escape');
        return await refusedEntry({draft: true, message: 'A draft package has no add-task entry in the Packages list.'});
      }
    } else {
      await read(adding ? 'open_add' : 'open_edit');
    }
    if (adding) {
      const entry = await wait('entry:outcome', 'scheduler editor or entry refusal');
      if (!entry.opened) return await refusedEntry(entry);
    }
    await wait('editor:wait', 'scheduler editor');
    opened = true;
    if (contextual && !task.packagePath) throw Error('Studio unexpectedly opened an editor for a draft package');
    const original = await readProperties(read, wait, task.parameters);
    if (target && (original.main.package_path !== target.package_path ||
        original.main.node_key !== target.node_key || original.main.enabled !== target.enabled))
      throw Error('The opened editor does not match the selected task');
    if (adding && (original.main.package_path !== (contextual ? task.packagePath ?? '' : '') ||
        (contextual && node_guid ? !matchesContextualNodeKey(original.main.node_key) : original.main.node_key !== '')))
      throw Error('The new editor already has another target');
    const retainedSettings = metadataOnly || command === 'cancel_edit' ? await readRetained(task.parameters) : undefined;
    if (package_picker) {
      await read('file:open');
      try {
        if (package_picker === 'dialog') {
          const {point} = await waitPicker('file:select', 'prepared package file row');
          await page.mouse.click(point.x, point.y);
          await waitPicker('file:confirm', 'selected prepared package file');
        } else {
          await waitPicker('file:cancel', 'ready package picker Cancel');
        }
        await waitPicker('file:closed', 'closed package picker');
      } catch (error) {
        try {
          await read('file:cancel');
          await wait('file:closed', 'discarded package picker');
        } catch {}
        throw error;
      }
    }
    let nodeSelector;
    const changes = writing || caption !== undefined || description !== undefined || node_guid !== undefined ||
      package_picker || showPicker;
    // The new editor's node key was already checked and may be disabled.
    const editorParameters = {...task.parameters,
      ...(adding && whole_package ? {whole_package: undefined} : {}),
      ...(command === 'cancel_add' ? {package_path: undefined} : {}),
    };
    if (showPicker) {
      const pickerParameters = command === 'cancel_add' && !contextual && package_picker !== 'dialog' ?
        {...editorParameters, package_path: task.packagePath} : editorParameters;
      await read('editor:set', undefined, pickerParameters);
      try {
        await waitPicker('node:open', 'enabled scheduler node picker trigger');
        await waitPicker('node:' + node_selector_mode, 'requested scheduler node picker mode');
        await waitPicker('node:configure', 'configured scheduler node picker');
        if (node_guid) {
          await waitPicker('node:select', 'rendered node with the requested GUID');
          nodeSelector = await waitPicker('node:checked', 'checked scheduler node GUID');
          if (verify_mode_switch) {
            await waitPicker(node_selector_mode === 'table' ? 'node:tree' : 'node:table', 'alternate scheduler node picker mode');
            await waitPicker('node:switched', 'preserved scheduler node GUID');
            nodeSelector.preserved_after_switch = true;
          }
        } else {
          nodeSelector = await waitPicker('node:read', 'complete scheduler node picker');
        }
        const accept = node_guid && writing && !contextual;
        await waitPicker(accept ? 'node:apply' : 'node:cancel', 'ready scheduler node picker action');
        await waitPicker('node:closed', 'closed node picker');
      } catch (error) {
        try {
          await read('node:cancel');
          await wait('node:closed', 'discarded node picker');
        } catch {}
        throw error;
      }
    }
    const pickerProof = nodeSelector ? {node_selector: nodeSelector} : {};
    const draft = changes ? await readProperties(read, wait, editorParameters, !showPicker) : original;
    const expectedKey = node_guid ?? (whole_package ? '' : target?.node_key ?? '');
    if (node_guid && !writing && draft.main.node_key !== original.main.node_key)
      throw Error('Cancel in the node picker changed the original key');
    if (!writing) {
      await read('editor:cancel');
      opened = false;
      await closeNavigator();
      let after = await wait('closed', 'closed scheduler editor');
      if (command === 'cancel_edit') {
        await read('open_edit');
        await wait('editor:wait', 'reopened original task');
        opened = true;
        const persisted = await readProperties(read, wait, task.parameters);
        const retained = await readRetained(task.parameters);
        await read('editor:cancel');
        opened = false;
        after = await wait('closed', 'closed scheduler editor after verification');
        if (!same(original, persisted) || retainedSettings !== retained)
          throw Error('The reopened editor differs after cancellation');
      }
      if (!same(before, await read('inventory'))) throw Error('The scheduler inventory changed during cancellation');
      return await succeed({...after, properties: original, ...(changes ? {draft} : {}), ...pickerProof});
    }
    const expectedPath = adding ? package_path ?? task.packagePath : target.package_path;
    const draftMatchesKey = contextual && node_guid ?
      draft.main.node_key === original.main.node_key && matchesContextualNodeKey(draft.main.node_key) :
      node_guid ? sameGuid(draft.main.node_key, expectedKey) : draft.main.node_key === expectedKey;
    if (!expectedPath || draft.main.package_path !== expectedPath ||
        !draftMatchesKey ||
        draft.main.enabled !== original.main.enabled ||
        caption !== undefined && draft.main.caption !== caption ||
        description !== undefined && draft.main.description !== description)
      throw Error('The editor did not retain the requested main properties');

    draftEnabled = draft.main.enabled;
    const desired = metadataOnly ? {...original, main: {...original.main,
      caption: caption ?? original.main.caption, description: description ?? original.main.description},
      retained_settings: retainedSettings} : draft;
    const expected = {properties: desired, inventory: before};
    await read('editor:check', expected);
    if (contextual && node_guid && (await read('entry:check_node')).nodeNameMismatch)
      throw Error(nodeNameMismatch);
    applied = true;
    await read('editor:apply', expected);
    const outcome = await wait('apply_result', 'scheduler Apply result');
    if (outcome.refused) {
      await wait('apply_dismissed', 'dismissed scheduler validation error');
      await read('editor:cancel');
      await closeNavigator();
      await wait('closed', 'discarded scheduler editor');
      if (contextual) await refreshContextInventory();
      if (!same(before, await read('inventory'))) throw Error('A rejected Apply changed the scheduler inventory');
      return result({status: 'NOT_APPLIED', code: 'SCHEDULER_APPLY_REFUSED', message: outcome.refused});
    }
    opened = false;
    await closeNavigator();
    await wait('closed', 'applied scheduler editor');
    if (contextual) await refreshContextInventory();

    const updated = await until(() => updatedRow(draft), 'updated scheduler target');
    const params = {...task.parameters, command: 'inspect', jobs: [{user_name: updated.user_name, guid: updated.guid}]};
    const plan = await read('plan', undefined, params);
    if (plan.refused) throw Error(plan.refused);
    await read('select', undefined, params);
    await read('open_edit', undefined, params);
    await wait('editor:wait', 'reopened scheduler editor', params);
    opened = true;
    let persisted;
    try {
      persisted = await readProperties(read, wait, params);
      if (!same(draft, persisted) || metadataOnly && retainedSettings !== await readRetained(params))
        throw Error('The reopened editor differs from the verified draft');
    } finally {
      await read('editor:cancel', undefined, params);
      opened = false;
    }
    const after = await wait('closed', 'closed scheduler editor');
    if (metadataOnly && after.items[0]?.next_start_time !== target.next_start_time)
      throw Error('The scheduler next start time changed during metadata edit');
    return await succeed({...after, properties: persisted, affected: [updated], ...pickerProof}, true);
  } catch (error) {
    if (!applied && opened) {
      try {
        await read('editor:cancel');
        await closeNavigator();
        await wait('closed', 'discarded scheduler editor');
        if (same(before, await read('inventory'))) return result({status: 'NOT_APPLIED',
          code: 'SCHEDULER_EDITOR_REFUSED', message: error.message});
      } catch {}
    }
    try { await closeNavigator(); } catch {}
    throw error;
  }

  async function readRetained(parameters) {
    return (await read('editor:read:retained', undefined, parameters)).value;
  }

  function waitPicker(stage, label) {
    const reserve = Math.min(1200, Math.floor((task.deadline - Date.now()) / 4));
    return until(() => read(stage), label, task.deadline - reserve);
  }

  async function closeNavigator() {
    if (contextual && task.parameters.entry_source === 'package_tree')
      await wait('entry:close_navigator', 'closed Navigator');
  }

  async function refreshContextInventory() {
    await activateScheduler();
    await read('refresh');
    return await wait('refreshed', 'fresh scheduler inventory');
  }

  async function refusedEntry({draft, message}) {
    await closeNavigator();
    await wait('closed', 'scheduler entry without an editor');
    if (contextual) await refreshContextInventory();
    if (!same(before, await read('inventory'))) throw Error('A refused entry changed the scheduler inventory');
    return result({status: 'NOT_APPLIED', message,
      code: draft ? 'SCHEDULER_DRAFT_PACKAGE_REFUSED' : 'SCHEDULER_PERMISSION_REFUSED'});
  }

  async function updatedRow(draft) {
    const rows = await read('updated_inventory');
    if (!rows) return null;
    const equalAddress = (a, b) => a.guid === b.guid && a.user_name === b.user_name;
    const candidates = adding ? rows.filter(row => !before.some(old => equalAddress(old, row))) :
      rows.filter(row => equalAddress(row, target));
    if (adding && !candidates.length) return null;
    const unaffected = before.filter(row => adding || !equalAddress(row, target));
    const match = rows.length === before.length + Number(adding) && candidates.length === 1 &&
      unaffected.every(row => rows.some(next => same(next, row))) && candidates[0];
    const namedContextKey = Boolean(contextual && node_guid && node_name && draft.main.node_key === node_name);
    const targetMatches = match && (namedContextKey ?
      match.node_key === node_name && match.node_name === node_name &&
        (sameGuid(match.node_guid, node_guid) || isEmptyGuid(match.node_guid)) :
      node_guid ?
        sameGuid(match.node_key, node_guid) && sameGuid(match.node_guid, node_guid) &&
        (match.node_name === node_name || match.node_name === '') :
      adding || whole_package ?
        match.node_key === '' && isEmptyGuid(match.node_guid) && match.node_name === '' :
        match.node_key === target.node_key && match.node_guid === target.node_guid && match.node_name === target.node_name);
    if (!match || match.enabled !== draftEnabled || match.user_name !== task.account ||
        match.package_path !== (adding ? package_path ?? task.packagePath : target.package_path))
      throw Error('The updated scheduler address could not be verified');
    if (!targetMatches || caption !== undefined && match.caption !== caption) {
      if (!adding) return null;
      throw Error('The new scheduler target or caption could not be verified');
    }
    return match;
  }
}
