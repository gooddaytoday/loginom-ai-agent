import {
  makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt, prepareStudioScenario,
  STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {schedulerEditor} from './scheduler-jobs-editor.mjs';
import {readSchedulerProperties} from './scheduler-jobs-actions.mjs';
import {schedulerSessionsSurface} from './scheduler-sessions-browser.mjs';
import {schedulerStore} from './scheduler-sessions-store.mjs';
import {schedulerExecution, editSchedulerExecution} from './scheduler-sessions-editor.mjs';
import {schedulerSessionActions, schedulerRowAction} from './scheduler-sessions-actions.mjs';
import {runSchedulerSessions} from './scheduler-sessions-runner.mjs';

const bool = {type: 'boolean'};
const integer = (minimum, maximum) => ({type: 'integer', minimum, maximum});
const guid = {type: 'string', pattern: '^(?:[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}|\\{[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\\})$'};
const address = studioObjectSchema({user_name: {type: 'string', minLength: 1, maxLength: 256}, guid});
const norm = value => value.replace(/[{}]/g, '').toLowerCase();
const ids = ['operation_id', 'document_id', 'workflow_id'];
const common = {
  ...Object.fromEntries(ids.map(name => [name, STUDIO_ID_SCHEMA])),
  jobs: {type: 'array', minItems: 1, maxItems: 8, items: address},
  allow_save_package: {const: true},
};
const editorCommands = ['inspect_execution', 'edit_execution', 'cancel_edit_execution'];
const commands = [
  'show_details', 'hide_details', 'panel_state', 'list_active', 'sort_active', 'list_log', 'sort_log',
  'inspect_error', 'go_to_job', 'stop_session', 'stop_jobs', 'cancel_stop_jobs', 'delete_running',
  ...editorCommands, 'return',
];
const selections = ['list_active', 'sort_active', 'list_log', 'sort_log', 'stop_jobs', 'cancel_stop_jobs', 'delete_running',
  ...editorCommands];
const readers = selections.slice(0, 4);
const rowCommands = ['inspect_error', 'stop_session', 'go_to_job'];
const mutating = ['stop_session', 'stop_jobs', 'delete_running', 'edit_execution'];
const columns = {
  active: {colActiveJobCaption: 'JobCaption', colActiveSessionID: 'SessionID',
    colPercentCompleted: 'PercentCompleted', colActiveStartTime: 'StartTime', colActiveProcessTime: 'ProcessTime'},
  log: {colLogJobCaption: 'JobCaption', colLogSessionID: 'SessionID', colStatus: 'Status',
    colErrorMessage: 'ErrorMessage', colLogStartTime: 'StartTime', colLogFinishTime: 'FinishTime', colLogProcessTime: 'ProcessTime'},
};
const fields = {
  skip_overlapped_execution: 'chkSkipOverlappedExecution', teach: 'chkTeach', save_package: 'chkSavePackage',
  stop_timeout_enabled: 'chkStopTimeout', stop_timeout_count: 'edtStopTimeoutCount', stop_timeout_unit: 'cbbStopTimeoutUnit',
  history_count: 'edtHistoryCount', deactivate_upstream_on_completion: 'cbxDeactivateUpstreamOnCompletion',
};
const settings = {
  skip_overlapped_execution: bool, teach: bool, save_package: bool, stop_timeout_enabled: bool,
  stop_timeout_count: integer(1, 2147483647), stop_timeout_unit: {...integer(2, 5),
    description: '2=seconds, 3=minutes, 4=hours, 5=days.'},
  history_count: integer(0, 2147483647), deactivate_upstream_on_completion: {...integer(0, 2),
    description: '0=package default, 1=enabled (force deactivate), 2=disabled.'},
};
const extra = {
  root: {const: true,
    description: 'Only for list_active, sort_active, list_log, or sort_log; cannot be combined with jobs; ' +
      'omit on return, panel_state, show_details, hide_details, and all other commands.'},
  job_guid: {...guid, description: 'Job GUID for a row command. For stop_session, one owned jobs address can supply it instead.'},
  entry_guid: guid, session_id: integer(-1, Number.MAX_SAFE_INTEGER),
  property: {anyOf: [{type: 'string', enum: [...Object.keys(columns.active), ...Object.keys(columns.log)]}, {type: 'null'}]},
  direction: {enum: ['ASC', 'DESC']}, source: {enum: ['active', 'log']},
  max_pages: integer(1, 20),
  limit: {...integer(1, 500),
    description: 'list_log and sort_log default to 25 entries (one server page). Set limit (1–500) or max_pages (1–20) to override the one-page default.'},
  mode: {enum: ['delete_and_stop', 'delete_only', 'cancel']}, ...settings,
};

const string = {type: 'string'};
const scalar = {oneOf: [string, {type: 'number'}, bool, {const: null}]};
const nullableCount = {oneOf: [{type: 'integer', minimum: 0}, {const: null}]};
const nullableString = {oneOf: [string, {const: null}]};
const array = items => ({type: 'array', items});
const job = studioObjectSchema({...address.properties, enabled: bool, caption: string,
  package_path: string, node_key: string, last_start_time: nullableString});
const started = studioObjectSchema({...address.properties, before_last_start: nullableString, after_last_start: nullableString});
const rowFields = names => Object.fromEntries(names.split(' ').map(key => [key, scalar]));
const activeRow = studioObjectSchema(rowFields('Guid ItemIndex JobGuid JobCaption SessionID StartTime ProcessTime PercentCompleted PercentCompletedFloat'));
const logRow = studioObjectSchema({...rowFields('Guid UserName JobGuid JobCaption SessionID Status StartTime FinishTime ProcessTime ErrorMessage'),
  missing_job: bool, record_kind: {enum: ['skipped_overlap', 'session']}});
const snapshotFields = (kind, row) => ({
  items: array(row), total_observed: nullableCount, complete: bool, truncated: bool,
  source_panel: {const: 'SchedulerForm;' + (kind === 'log' ? 'LogEntries' : 'ActiveSessions')},
  ...(kind === 'log' ? {store_total: nullableCount, selection_mode: {const: 'SINGLE'}} : {}),
});
const activeSnapshot = snapshotFields('active', activeRow);
const logSnapshot = snapshotFields('log', logRow);
const execution = studioObjectSchema(Object.fromEntries(Object.keys(settings).map(key => [key, scalar])));
const sessionOutput = {...activeSnapshot, ...logSnapshot,
  items: array({oneOf: [activeRow, logRow]}),
  source_panel: {enum: ['SchedulerForm;LogEntries', 'SchedulerForm;ActiveSessions']},
  property: {oneOf: [{type: 'string', enum: [...Object.keys(columns.active), ...Object.keys(columns.log)]}, {const: null}]}, direction: {enum: [null, 'ASC', 'DESC']},
  visible: bool, height: {type: 'number'}, min_height: {type: 'number'}, active_tab: {enum: [null, 'active', 'log']},
  job, jobs: array(job), cancelled: bool, mode: extra.mode,
  active_sessions: studioObjectSchema(activeSnapshot), job_guid: guid, entry_guid: guid, session_id: extra.session_id,
  summary: string, details: string, status: {type: 'integer'}, stopped: {const: true},
  canceled: bool, final_status: {enum: [3, 4, 5]}, execution, draft: execution, changed: bool,
};

const browser = `(ui,task) => (${schedulerSessionsSurface})(ui,task,${schedulerStore},${schedulerEditor},${schedulerExecution},${schedulerSessionActions})`;
const browserArgs = [browser, makeStudioReceipt, readSchedulerProperties, editSchedulerExecution, schedulerRowAction];

function createOperation(run) {
  const name = run ? 'dock_scheduler_run' : 'dock_scheduler_sessions';
  const key = run ? 'scheduler.run' : 'scheduler.sessions';
  const guide = 'For {user_name, guid}, call dock_scheduler_jobs with command="open", then command="list". Omit entry_source on open/list. See references/studio/scheduler-sessions.md.';
  return {
    mutates_package: false,
    tool: {
      name,
      description: (run
        ? 'Manually run exactly 1–8 owned enabled scheduler jobs. Confirm their intended external effects first. Package saving requires explicit allow_save_package.'
        : 'Inspect scheduler panels and sessions by exact address. Sort, inspect errors, navigate, stop, delete with an explicit mode, or configure execution.') + ' ' + guide,
      inputSchema: studioObjectSchema(run ? {...common, wait_for_session_ms: integer(0, 10000)} :
        {...common, jobs: {...common.jobs,
          description: 'Provide exactly 1 address for inspect_execution, edit_execution, cancel_edit_execution, ' +
            'stop_session (matching job_guid if supplied), or sort_log — call separately per job; ' +
            '1–8 for list_active, list_log, sort_active, stop_jobs, cancel_stop_jobs, delete_running.'},
          command: {enum: commands}, ...extra}, [...ids, run ? 'jobs' : 'command']),
      annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: run},
    },
    action: {
      action_key: key, revision: '1', capability: key, timeout_ms: run ? 45000 : 30000,
      output_schema: studioObjectSchema({
        document_id: STUDIO_ID_SCHEMA, command: {enum: run ? ['run'] : commands},
        ...(run ? {
          execution_proven_by_outputs: {const: false}, jobs: {...array(started), minItems: 1, maxItems: 8},
          active_sessions: studioObjectSchema(activeSnapshot), log_entries: studioObjectSchema(logSnapshot),
        } : {...sessionOutput, package_saved: {const: false}}),
      }, ['document_id', 'command', ...(run ? ['execution_proven_by_outputs', 'jobs', 'active_sessions', 'log_entries'] : ['package_saved'])]),
    },
    enabled: ({userProfile}) => userProfile,
    connectionGuard: 'in-receipt',
    prepare(request, context) {
      const command = run ? 'run' : request.command;
      const editing = editorCommands.includes(command);
      const settingKeys = Object.keys(settings).filter(field => request[field] !== undefined);
      if (new Set(request.jobs?.map(({user_name, guid}) => JSON.stringify([user_name, norm(guid)]))).size !== (request.jobs?.length ?? 0))
        throw Error('Provide unique task addresses.');
      if (!run) {
        const accepted = new Set([...ids, 'command']);
        if (selections.includes(command)) accepted.add('jobs');
        if (readers.includes(command)) accepted.add('root');
        if (rowCommands.includes(command)) {
          accepted.add('job_guid').add('session_id');
          if (command === 'inspect_error') accepted.add('entry_guid');
          if (command === 'go_to_job') accepted.add('source');
          const address = command === 'stop_session' ? request.jobs?.[0] : undefined;
          if (command === 'stop_session') {
            accepted.add('jobs');
            if (request.jobs && (request.jobs.length !== 1 ||
                request.job_guid && norm(request.job_guid) !== norm(address.guid)))
              throw Error('Provide one exact job address matching job_guid.');
          }
          if (!(request.entry_guid || (request.job_guid || address) && request.session_id !== undefined) ||
              request.entry_guid && (request.job_guid !== undefined || request.session_id !== undefined) ||
              request.session_id === 0 || request.session_id === -1 && command === 'stop_session')
            throw Error('Provide one exact session address, or an entry GUID for inspect_error.');
        }
        if (command.endsWith('_log') || command === 'inspect_error' || command === 'go_to_job')
          accepted.add('max_pages').add('limit');
        if (command.startsWith('sort_')) {
          accepted.add('property').add('direction');
          const allowed = columns[command.slice(5)];
          if (request.property === null ? command !== 'sort_active' || request.direction !== undefined :
            typeof request.property !== 'string' || !Object.hasOwn(allowed, request.property) || !request.direction)
            throw Error('Choose a sortable column and direction, or reset the active sort with property=null.');
          if (command === 'sort_log' && request.jobs?.length > 1)
            throw Error('Server order applies to one task or the root. List multiple jobs to read their separate histories.');
        }
        if (command === 'delete_running') {
          accepted.add('mode');
          if (!request.mode) throw Error('Choose an explicit running-task deletion mode.');
        }
        if (editing && command !== 'inspect_execution') {
          accepted.add('allow_save_package');
          Object.keys(settings).forEach(name => accepted.add(name));
        }
        const unexpected = Object.keys(request).filter(name => !accepted.has(name));
        if (unexpected.length) throw Error(`Unexpected parameter(s) for command "${command}": ${unexpected.join(', ')}.`);
        if (request.jobs && request.root) throw Error('Choose either exact jobs or root.');
        if (editing && request.jobs?.length !== 1)
          throw Error('Execution settings commands accept exactly one job address in jobs; call separately for each job.');
        if (!readers.includes(command) && selections.includes(command) && !request.jobs?.length)
          throw Error('Provide the exact task addresses.');
        if (command === 'edit_execution' && !settingKeys.length) throw Error('Choose execution settings to edit.');
        if (request.save_package === true && request.allow_save_package !== true)
          throw Error('Explicit allow_save_package=true is required.');
      }
      const writable = run || mutating.includes(command) && request.mode !== 'cancel';
      return prepareStudioScenario(request, context, {writable, extraTask: {key, command, writable, columns, fields}});
    },
    browserCode: task => makeStudioBrowserCode(runSchedulerSessions, task, ...browserArgs),
    verifyCode: task => makeStudioVerifyCode(runSchedulerSessions, task, ...browserArgs),
    validateReceipt({parameters, checkpoint}, outcome) {
      if (outcome.status !== 'SUCCEEDED') return;
      const {output} = outcome;
      if (output.command !== (run ? 'run' : parameters.command) || output.document_id !== checkpoint.documentId ||
          (run ? output.execution_proven_by_outputs !== false || !outcome.effect_possible ||
            output.jobs.length !== parameters.jobs.length ||
            output.jobs.some(row => row.user_name !== checkpoint.account ||
              !parameters.jobs.some(job => job.user_name === row.user_name &&
                norm(job.guid) === norm(row.guid))) :
            output.package_saved !== false)) throw Error('The scheduler receipt differs from the admitted request.');
    },
    redactForLog: ({output, ...outcome}) => ({...outcome, output: {command: output?.command, complete: output?.complete}}),
    uncertainCode: 'SCHEDULER_SESSIONS_UNCONFIRMED',
    inspectInstruction: 'Inspect the original scheduler operation. Check the addressed definitions and sessions in Studio before attempting any subsequent action.',
  };
}

export const schedulerSessionsOp = createOperation(false);
export const schedulerRunOp = createOperation(true);
