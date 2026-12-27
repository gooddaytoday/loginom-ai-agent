import {
  makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt, prepareStudioScenario,
  STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {schedulerSurface} from './scheduler-jobs-browser.mjs';
import {schedulerEditor} from './scheduler-jobs-editor.mjs';
import {runSchedulerTriggers} from './scheduler-triggers-run.mjs';
import {triggersBrowser} from './scheduler-triggers-browser.mjs';
import {triggersSchedule} from './scheduler-triggers-schedule.mjs';
import {triggersGrids} from './scheduler-triggers-grids.mjs';
import {triggersVariables} from './scheduler-triggers-variables.mjs';
import {editTriggerSchedule, editTriggerGrid} from './scheduler-triggers-edits.mjs';

const key = 'scheduler.triggers';
const command = {enum: ['inspect_triggers', 'list_predecessors', 'list_dest_variables',
  'edit_triggers', 'cancel_edit_triggers', 'return']};
const bool = {type: 'boolean'};
const integer = (minimum, maximum) => ({type: 'integer', minimum, maximum});
const index = integer(0, 100000);
const string = {type: 'string', maxLength: 2048};
const guid = {type: 'string', pattern: '^(?:\\{[0-9a-fA-F-]{36}\\}|[0-9a-fA-F-]{36})$'};
const address = studioObjectSchema({user_name: {type: 'string', minLength: 1, maxLength: 256}, guid});
// Validate whole seconds and the calendar in prepare().
const date = {description: 'ISO timestamp in whole seconds (e.g. .000 is accepted), or null to clear.',
  oneOf: [{type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:\\d{2})?$'}, {const: null}]};
const time = {oneOf: [{type: 'string', pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?$'}, {const: null}]};
const array = (items, maxItems, minItems = 0) => ({type: 'array', items, minItems, maxItems});
const unique = (items, maxItems, minItems = 0) => ({...array(items, maxItems, minItems), uniqueItems: true});
const choose = (items, limit) => ({oneOf: [unique(items, limit), {enum: ['select_all', 'deselect_all']}]});
const week = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const weekButtons = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const filters = studioObjectSchema({
  collapsed: bool, time: studioObjectSchema({start: time, end: time}, []),
  days_of_week: choose({enum: [...week, ...weekButtons.map(day => 'btn' + day)]}, 7),
  days_of_month: choose(integer(1, 31), 31), last_day_of_month: bool, months: choose(integer(1, 12), 12),
}, []);
const schedule = studioObjectSchema({start_time: date, end_time: date, repeat: bool, start_if_missed: bool,
  period_count: integer(1, 2147483647),
  period_type: {...integer(1, 7),
    description: '1=milliseconds (min period_count 10), 2=seconds, 3=minutes, 4=hours, 5=days, 6=weeks, 7=months.'},
  filters}, []);
const pair = {predecessor_guid: guid, statuses: {...unique({enum: [3, 4, 5]}, 3, 1),
  description: 'Completion statuses: 3=completed, 4=cancelled/timed out, 5=error.'}};
const edit = (name, keys, required = Object.keys(keys)) => studioObjectSchema({op: {const: name}, ...keys}, ['op', ...required]);
const moves = ['move_up', 'move_down', 'remove'];
const dependencies = array({oneOf: [
  edit('add', pair), edit('update', {index, ...pair}, ['index']),
  edit('replace_all', {entries: array(studioObjectSchema(pair), 30)}), ...moves.map(name => edit(name, {index})),
]}, 40, 1);
const target = {oneOf: [index, string]};
const variableValue = {name: string, name_source: {enum: ['manual', 'destination']},
  data_type: {...integer(1, 5),
    description: 'Variable data type: 1=Boolean, 2=DateTime, 3=Float, 4=Integer, 5=String. Omit when is_null:true. DateTime uses whole seconds.'},
  is_null: bool, value: {description: 'DateTime values are ISO timestamps in whole seconds.',
    oneOf: [string, {type: 'number'}, bool]}};
const {name: _name, name_source: _source, ...multiValue} = variableValue;
const variables = array({oneOf: [
  edit('select_dest', {names: unique(string, 100), selection: {enum: ['select_all', 'deselect_all', 'invert']},
    refresh: bool, cancel: bool}, []),
  edit('add', variableValue, ['name']),
  edit('edit', {target, ...variableValue}, ['target']),
  edit('edit_multi', {targets: unique(target, 100, 2), ...multiValue}, ['targets']),
  edit('filter', {value: {oneOf: [string, {const: null}]}}),
  ...moves.map(name => edit(name, {target})),
]}, 40, 1);

const record = {type: 'object', additionalProperties: true};
const browser = `(ui,args) => (${triggersBrowser})(ui,args,${schedulerSurface},${triggersSchedule},${triggersGrids},${triggersVariables},${schedulerEditor})`;
const browserArgs = [browser, makeStudioReceipt, editTriggerSchedule, editTriggerGrid];
const normalizeGuid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
const validGuid = value => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(normalizeGuid(value));

function validIsoDate(value) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.0+)?)?(?:Z|[+-](\d{2}):(\d{2}))?$/;
  const match = iso.exec(value);
  if (!match) return false;
  const [, y, m, d, h, min, s = '0', offsetHours = '0', offsetMinutes = '0'] = match;
  const [year, month, day, hour, minute, second] = [y, m, d, h, min, s].map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59 ||
      Number(offsetHours) > 23 || Number(offsetMinutes) > 59) return false;

  // Date.UTC treats years 0–99 as 1900–1999. Shift by a Gregorian cycle for the calendar check.
  const calendarYear = year < 100 ? year + 400 : year;
  const check = new Date(Date.UTC(calendarYear, month - 1, day));
  return check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

export const schedulerTriggersOp = {
  mutates_package: false,
  tool: {
    name: 'dock_scheduler_triggers',
    description: 'Read or edit triggers and variables of an owned Studio scheduler task. ' +
      'For {user_name, guid}, call dock_scheduler_jobs with command="open", then command="list" (omit entry_source on open/list). ' +
      'See references/studio/scheduler-triggers.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, command,
      jobs: {...array(address, 1, 1),
        description: 'Exactly one owned task address [{user_name, guid}] for inspect_triggers, list_predecessors, ' +
          'list_dest_variables, edit_triggers, cancel_edit_triggers. Omit jobs on command="return".'},
      schedule, dependencies, startup: bool, variables,
      verify_period_round_trip: {...bool, description: 'Only for cancel_edit_triggers. Verify 4 → 5 → 6 → 4 ' +
        'with both hourly time boundaries set in the draft.'},
      refresh: {...bool, description: 'Only for command="list_dest_variables". Omit on all other commands.'},
      allow_save_package: {...bool,
        description: 'Only for command="edit_triggers" when the task has save_package enabled and the user ' +
          'explicitly authorized future package saves. Omit on all other commands.'},
    }, ['operation_id', 'document_id', 'workflow_id', 'command']),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: studioObjectSchema({document_id: STUDIO_ID_SCHEMA, command, package_saved: {const: false}, job: address,
      triggers: record, predecessors: record, destination_variables: record,
      filters: array(record, 40), cancelled: bool, period_round_trip: record}, ['document_id', 'command', 'package_saved']),
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const {command, jobs, schedule, dependencies, startup, variables, refresh,
      verify_period_round_trip, allow_save_package} = request;
    const editing = command === 'edit_triggers' || command === 'cancel_edit_triggers';
    const prepared = prepareStudioScenario(request, context, {writable: editing, build: '7.4.2', extraTask: {key}});
    if (command === 'return' && jobs !== undefined)
      throw Error('Omit jobs when command is "return".');
    if (command !== 'return' &&
        (jobs?.length !== 1 || jobs[0].user_name !== prepared.checkpoint.account || !validGuid(jobs[0].guid)))
      throw Error('Provide exactly one task address owned by the authenticated Loginom account.');
    const patch = [schedule, dependencies, startup, variables].some(value => value !== undefined);
    if (verify_period_round_trip !== undefined && command !== 'cancel_edit_triggers')
      throw Error('Parameter "verify_period_round_trip" is only valid for command="cancel_edit_triggers".');
    if (editing && !patch && !verify_period_round_trip)
      throw Error(`Command "${command}" requires at least one section: schedule, dependencies, startup, or variables.`);
    if (!editing && patch)
      throw Error('Section parameters (schedule, dependencies, startup, variables) ' +
        `are only valid for edit_triggers or cancel_edit_triggers, not "${command}".`);
    if (refresh !== undefined && command !== 'list_dest_variables')
      throw Error(`Parameter "refresh" is only valid for command="list_dest_variables", not "${command}".`);
    if (allow_save_package !== undefined && command !== 'edit_triggers')
      throw Error(`Parameter "allow_save_package" is only valid for command="edit_triggers", not "${command}".`);
    for (const date of [schedule?.start_time, schedule?.end_time])
      if (date != null && !validIsoDate(date))
        throw Object.assign(Error('Invalid scheduler date. Studio requires ISO timestamps in whole seconds.'),
          {code: 'REQUEST_REJECTED'});
    if (schedule?.filters?.days_of_week && Array.isArray(schedule.filters.days_of_week)) {
      const normalized = schedule.filters.days_of_week.map(day => day.startsWith('btn') ? day.slice(3, 6).toLowerCase() : day);
      if (new Set(normalized).size !== normalized.length) throw Error('A weekday filter contains duplicate days.');
    }
    for (const change of dependencies ?? []) {
      if (change.op === 'update' && change.predecessor_guid === undefined && change.statuses === undefined)
        throw Error('Choose a predecessor or statuses to update.');
      const pairs = change.entries ?? [change];
      if (pairs.some(item => item.statuses && new Set(item.statuses).size !== item.statuses.length))
        throw Error('Completion statuses must be unique.');
      if (pairs.some(item => item.predecessor_guid !== undefined && !validGuid(item.predecessor_guid)))
        throw Error('Invalid predecessor GUID.');
    }
    for (const variable of variables ?? []) {
      if (variable.data_type === 2 && variable.value !== undefined &&
          (typeof variable.value !== 'string' || !validIsoDate(variable.value.trim())))
        throw Object.assign(Error('Invalid DateTime variable value. Studio requires ISO timestamps in whole seconds.'),
          {code: 'REQUEST_REJECTED'});
      if (variable.op === 'edit_multi' && variable.value === undefined && variable.is_null !== true)
        throw Object.assign(Error('Bulk variable editing requires an explicit value or is_null: true.'),
          {code: 'REQUEST_REJECTED'});
      if (variable.is_null && (variable.value !== undefined || variable.data_type !== undefined) ||
          variable.name_source === 'destination' && !variable.name ||
          variable.names && variable.selection)
        throw Error('Variable parameters conflict or specify no change.');
    }
    return prepared;
  },
  browserCode: task => makeStudioBrowserCode(runSchedulerTriggers, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runSchedulerTriggers, task, ...browserArgs),
  validateReceipt({parameters, checkpoint}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {command, job, triggers, predecessors, destination_variables, cancelled, package_saved,
      period_round_trip} = result.output;
    if (command !== parameters.command || result.output.document_id !== checkpoint.documentId ||
        package_saved !== false || command !== 'return' && (job?.user_name !== checkpoint.account ||
          normalizeGuid(job?.guid) !== normalizeGuid(parameters.jobs[0].guid)) ||
        ['inspect_triggers', 'edit_triggers', 'cancel_edit_triggers'].includes(command) && !triggers ||
        command === 'edit_triggers' && !result.effect_possible ||
        command === 'cancel_edit_triggers' && (cancelled !== true || result.effect_possible) ||
        Boolean(period_round_trip) !== (parameters.verify_period_round_trip === true) ||
        command === 'list_predecessors' && !predecessors ||
        command === 'list_dest_variables' && !destination_variables)
      throw Error('Scheduler receipt differs from the admitted request.');
  },
  redactForLog(outcome) {
    return {...outcome, output: {command: outcome.output?.command}};
  },
  uncertainCode: 'SCHEDULER_TRIGGERS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original scheduler operation. Do not retry Apply when its outcome is uncertain.',
};
