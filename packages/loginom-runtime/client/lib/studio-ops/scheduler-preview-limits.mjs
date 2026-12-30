import {
  makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt, prepareStudioScenario,
  STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {schedulerSessionsSurface} from './scheduler-sessions-browser.mjs';
import {schedulerSessionActions} from './scheduler-sessions-actions.mjs';
import {schedulerExecution} from './scheduler-sessions-editor.mjs';
import {schedulerEditor} from './scheduler-jobs-editor.mjs';
import {readSchedulerProperties} from './scheduler-jobs-actions.mjs';

const key = 'scheduler.preview_limits';
const blankMessage = 'Значение тайм-аута остановки должно быть положительным';
const string = {type: 'string'};
const bool = {type: 'boolean'};
const integer = {type: 'integer'};
const ids = ['operation_id', 'document_id', 'workflow_id'];
const mode = {enum: ['history_count', 'timeout_toggle', 'timeout_count', 'blank_timeout_refusal']};
const unit = {...integer, minimum: 2, maximum: 5, description: '2=seconds, 3=minutes, 4=hours, 5=days.'};
const job = studioObjectSchema({
  user_name: {type: 'string', minLength: 1, maxLength: 256},
  guid: {type: 'string', pattern: '^(?:[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}|\\{[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\\})$'},
});
const limits = studioObjectSchema({
  history_count: integer, stop_timeout_enabled: bool, stop_timeout_count: integer, stop_timeout_unit: integer,
});
const numberObservation = studioObjectSchema({
  input: string, raw: string, value: {type: ['number', 'null']},
  valid: bool, errors: {type: 'array', items: string},
});
const timeoutState = studioObjectSchema({
  enabled: bool, count: integer, unit: integer, count_available: bool, unit_available: bool,
});
const normalize = guid => guid.replace(/[{}]/g, '').toLowerCase();

export const schedulerPreviewLimitsOp = {
  mutates_package: false,
  tool: {
    name: 'dock_scheduler_preview_limits',
    description: 'Preview limits for one owned scheduler task, cancel the draft and verify restored settings. ' +
      'Pass input strings for count previews. Only blank_timeout_refusal attempts Apply once, after Studio validates a cleared timeout. ' +
      'See references/studio/index-scheduler.md.',
    inputSchema: studioObjectSchema({
      ...Object.fromEntries(ids.map(id => [id, STUDIO_ID_SCHEMA])),
      job, mode, unit, input: {type: 'string', maxLength: 32, pattern: '^(?:[+-]?[0-9]+(?:[,.][0-9]+)?)?$'},
    }, [...ids, 'job', 'mode']),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 30000,
    output_schema: studioObjectSchema({
      document_id: STUDIO_ID_SCHEMA, job, mode, original: limits, number: numberObservation,
      timeout: studioObjectSchema({before: timeoutState, enabled: timeoutState, disabled: timeoutState,
        reenabled: timeoutState, draft: timeoutState}, ['before']),
      refusal: studioObjectSchema({message: {const: blankMessage}, after_ack_count: {const: 0},
        editor_remained_open: {const: true}, apply_clicks: {const: 1}}),
      restored: {const: true}, package_saved: {const: false},
    }, ['document_id', 'job', 'mode', 'original', 'restored', 'package_saved']),
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    if (request.mode.endsWith('_count') !== (request.input !== undefined) ||
        (request.unit !== undefined && request.mode !== 'timeout_count'))
      throw Error('Provide input for count previews and unit only for timeout_count.');
    const writable = request.mode === 'blank_timeout_refusal';
    const prepared = prepareStudioScenario(request, context, {writable, extraTask: {key, writable, blankMessage}});
    if (request.job.user_name !== prepared.checkpoint.account) throw Error('Provide one task owned by the signed-in user.');
    return prepared;
  },
  browserCode: task => makeStudioBrowserCode(runPreview, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runPreview, task, ...browserArgs),
  validateReceipt({parameters, checkpoint}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const {output} = outcome;
    const refusal = parameters.mode === 'blank_timeout_refusal';
    if (output.document_id !== checkpoint.documentId || output.mode !== parameters.mode ||
        output.job.user_name !== checkpoint.account || normalize(output.job.guid) !== normalize(parameters.job.guid) ||
        output.number?.input !== (refusal ? '' : parameters.input) ||
        (refusal && output.refusal?.message !== blankMessage) ||
        (parameters.unit !== undefined && output.timeout?.draft?.unit !== parameters.unit) || outcome.effect_possible)
      throw Error('The scheduler limits receipt differs from the admitted request.');
  },
  redactForLog: ({output, ...outcome}) => ({...outcome, output: {mode: output?.mode, restored: output?.restored}}),
  uncertainCode: 'SCHEDULER_LIMITS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original task in Studio and verify that the editor is closed before retrying.',
};

async function runPreview(page, task, runtime, poll, evaluate, surface, receipt, properties) {
  const {job, mode, input, unit} = task.parameters;
  const parameters = {...task.parameters, jobs: [job]};
  const read = (stage, expected) => evaluate(page, task, runtime, surface, {...task, parameters, stage, expected});
  const wait = (stage, label, _params, expected) =>
    poll(page, Math.min(task.deadline, Date.now() + 4500), () => read(stage, expected), {label});
  const result = options => receipt(task, {actionKey: task.key, ...options});
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const patch = (label, expected) => wait('editor:patch', label, parameters, expected);
  const timeout = enabled => patch('timeout fields and their availability', {step: 'timeout', enabled});

  let target;
  let baseline;
  let editorMayBeOpen = false;
  let restoring = false;
  let restored = false;
  let applyPending = false;
  let rejectionSeen = false;
  async function open() {
    await wait('select', 'selected scheduler task');
    editorMayBeOpen = true;
    await wait('editor:open', 'scheduler Edit');
    await wait('editor:wait', 'scheduler editor readiness');
    const snapshot = await properties((stage, expected) => wait(stage, stage, parameters, expected), wait, parameters);
    const {main} = snapshot;
    if (main.caption !== target.caption || main.package_path !== target.package_path ||
        main.node_key !== target.node_key || main.enabled !== target.enabled)
      throw Error('The editor differs from the addressed task.');
    const {value: retained} = await wait('editor:read:retained', 'retained scheduler settings');
    return {...snapshot, retained_settings: retained};
  }
  async function close() {
    await wait('editor:cancel', 'owned scheduler Cancel');
    await wait('editor:closed', 'closed scheduler editor');
    editorMayBeOpen = false;
  }
  async function restore() {
    restoring = true;
    if (editorMayBeOpen) await close();
    if (!same((await wait('owned', 'original scheduler task'))[0], target))
      throw Error('The scheduler task identity changed.');
    const persisted = await open();
    await close();
    if (!same(persisted, baseline)) throw Error('The reopened scheduler settings differ from the original.');
    restored = true;
  }
  try {
    if (task.verifyOnly) return await wait('verify', 'the scheduler preview receipt');
    const {point} = await wait('entry', 'scheduler entry');
    if (point) await page.mouse.click(point.x, point.y);
    await wait('opened', 'scheduler workspace');
    const targets = await wait('targets', 'exact scheduler task');
    if (targets.missing) return result({status: 'NOT_APPLIED', code: 'SCHEDULER_ADDRESS_REFUSED'});
    target = targets.items[0];
    baseline = await open();
    const settings = baseline.execution;
    const original = {
      history_count: settings.edtHistoryCount, stop_timeout_enabled: settings.chkStopTimeout,
      stop_timeout_count: settings.edtStopTimeoutCount, stop_timeout_unit: settings.cbbStopTimeoutUnit,
    };
    if (![settings.chkSkipOverlappedExecution, settings.chkTeach, settings.chkSavePackage,
      original.stop_timeout_enabled].every(value => typeof value === 'boolean') ||
        ![0, 1, 2].includes(settings.cbxDeactivateUpstreamOnCompletion) ||
        !Number.isInteger(original.history_count) || original.history_count < 0 || original.history_count > 2147483647 ||
        !Number.isInteger(original.stop_timeout_count) || original.stop_timeout_count < 1 ||
        original.stop_timeout_count > 2147483647 || ![2, 3, 4, 5].includes(original.stop_timeout_unit))
      throw Error('The original scheduler settings could not be verified.');
    await wait('editor:tab:execution', 'execution settings tab');
    let observation;
    if (mode === 'timeout_toggle') {
      const before = await timeout();
      if (before.enabled !== before.count_available || before.enabled !== before.unit_available)
        throw Error('The timeout controls do not match the original checkbox.');
      if (before.enabled) {
        const disabled = await timeout(false);
        const reenabled = await timeout(true);
        if (!same(before, reenabled)) throw Error('The draft did not retain the timeout pair.');
        observation = {timeout: {before, disabled, reenabled}};
      } else {
        const enabled = await timeout(true);
        if (enabled.count !== 1 || enabled.unit !== 4)
          throw Error('The enabled timeout did not default to one hour.');
        observation = {timeout: {before, enabled}};
      }
    } else if (mode === 'timeout_count') {
      const before = await timeout();
      await timeout(true);
      if (unit !== undefined) {
        const picked = await patch('timeout unit picker', {step: 'unit', unit});
        if (!picked.selected) await patch('timeout unit option', {step: 'unit', unit});
        await patch('timeout unit readback', {step: 'unit', unit, verify: true});
      }
      const draft = await timeout(true);
      observation = {timeout: {before, draft},
        number: await patch('timeout count after losing focus', {step: 'timeout_number', input})};
    } else if (mode === 'blank_timeout_refusal') {
      if (!original.stop_timeout_enabled)
        throw Error('The blank rejection probe requires an originally enabled timeout.');
      const number = await patch('empty timeout after losing focus', {step: 'timeout_number', input: ''});
      await patch('Studio to set an invalid zero timeout and enable Apply', {step: 'blank_ready'});
      applyPending = true;
      // This call is intentionally never polled or retried.
      const applied = await read('editor:patch', {step: 'blank_apply', baseline, target});
      if (!applied?.clicked) {
        applyPending = false;
        throw Error(applied?.refused ?? 'Apply was blocked.');
      }
      const message = await wait('editor:applied', 'the exact empty timeout rejection', parameters, target);
      rejectionSeen = true;
      await wait('box:closed', 'closed timeout validation message');
      const afterAck = await patch('zero timeout in the still-open editor', {step: 'after_ack'});
      observation = {number, refusal: {message: message.refused, after_ack_count: afterAck,
        editor_remained_open: true, apply_clicks: 1}};
    } else observation = {number: await patch('history count after losing focus', {input})};
    await restore();
    applyPending = false;
    const verified = result({status: 'SUCCEEDED', output: {
      document_id: task.documentId, job: {user_name: target.user_name, guid: target.guid},
      mode, original, ...observation, restored,
    }});
    await wait('remember', 'scheduler preview receipt', parameters, verified);
    return verified;
  } catch (error) {
    let message = error.message;
    if (editorMayBeOpen && (!applyPending || rejectionSeen)) {
      try {
        if (baseline && !restoring) await restore();
        else await close();
      } catch (cleanupError) {
        message += ' Cleanup: ' + cleanupError.message;
      }
    }
    const uncertain = applyPending || task.verifyOnly;
    return result({status: uncertain ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: uncertain,
      cleanupComplete: !editorMayBeOpen && (!baseline || restored),
      code: 'SCHEDULER_LIMITS_UNCONFIRMED', message});
  } finally {
    if (!task.verifyOnly) {
      try { await read('release'); } catch {}
    }
  }
}

function previewField(ui, context, execution, editor) {
  const {modal, expected, task, state, target} = context;
  const {need, inside, native, hitPoint} = ui;
  const prefix = 'MF;ModalWindow_JobEditor;JobEditor;';
  const field = id => native(inside(modal, prefix + id));
  const available = field => field && field.readOnly !== true && field.disabled !== true && field.isDisabled?.() !== true;
  const fields = {stop_timeout_enabled: 'chkStopTimeout', stop_timeout_unit: 'cbbStopTimeoutUnit'};
  const patch = expected => execution(ui, {...context, step: 'patch', task: {...context.task, fields}, expected});
  if (expected.step === 'unit') {
    const component = field(fields.stop_timeout_unit);
    const store = component?.getPicker?.()?.getStore?.() ?? component?.getStore?.();
    const codes = store?.getRange?.()?.map(record => record.data?.Value).sort();
    need(!store?.isLoading?.() && JSON.stringify(codes) === '[2,3,4,5]', 'The timeout unit list is incomplete.');
    return patch({field: 'stop_timeout_unit', value: expected.unit, verify: expected.verify});
  }
  if (expected.step === 'timeout') {
    const checkbox = field('chkStopTimeout');
    const countField = field('edtStopTimeoutCount');
    const unitField = field('cbbStopTimeoutUnit');
    if (expected.enabled !== undefined)
      patch({field: 'stop_timeout_enabled', value: expected.enabled});
    const enabled = checkbox?.getValue?.();
    const count = countField?.getValue?.();
    const unit = unitField?.getValue?.();
    need(typeof enabled === 'boolean' && Number.isInteger(count) && [2, 3, 4, 5].includes(unit),
      'The timeout controls are unreadable.');
    const count_available = available(countField);
    const unit_available = available(unitField);
    if (expected.enabled !== undefined && (enabled !== expected.enabled ||
        count_available !== enabled || unit_available !== enabled)) return null;
    return {enabled, count, unit, count_available, unit_available};
  }

  if (['blank_ready', 'blank_apply', 'after_ack'].includes(expected.step)) {
    const count = field('edtStopTimeoutCount');
    const enabled = field('chkStopTimeout')?.getValue?.() === true;
    const invalidZero = () => {
      const errors = count?.getErrors?.();
      return count?.inputEl?.dom?.value === '0' && count.getRawValue?.() === '0' &&
        count.getValue?.() === 0 && Array.isArray(errors) && errors.length === 1 && errors[0] === task.blankMessage;
    };
    if (expected.step === 'after_ack') {
      need(enabled && invalidZero(), 'The open editor did not show the invalid zero after rejection.');
      return 0;
    }

    const apply = inside(modal, 'MF;ModalWindow_JobEditor;btnApply');
    const ready = () => available(native(apply)) && hitPoint(apply);
    if (expected.step === 'blank_ready') return invalidZero() && ready() ? true : null;

    need(task.writable && task.parameters.mode === 'blank_timeout_refusal' && state.opening === 'editor' &&
      JSON.stringify(target.item) === JSON.stringify(expected.target) && enabled &&
      available(count) && available(field('cbbStopTimeoutUnit')), 'The owned timeout is no longer enabled and available.');
    const desired = {...expected.baseline, execution: {...expected.baseline.execution, edtStopTimeoutCount: 0}};
    editor(ui, {stage: 'check', modal, expected: desired,
      task: {...task, parameters: {...task.parameters, command: 'edit'}}});
    need(invalidZero() && ready(), 'Studio no longer shows the invalid zero timeout with Apply enabled.');
    state.opening = 'apply';
    return apply;
  }

  const id = expected.step === 'timeout_number' ? 'edtStopTimeoutCount' : 'edtHistoryCount';
  const element = inside(modal, prefix + id);
  const component = native(element);
  const input = component?.inputEl?.dom;
  need(available(component) && input && element.contains(input) && hitPoint(input) && !input.readOnly,
    'The scheduler number field is unavailable.');
  let inserted = expected.input;
  if (task.parameters.mode === 'timeout_count' && /[,.]/.test(inserted)) {
    const separator = component.decimalSeparator;
    need(typeof separator === 'string' && separator.length === 1, 'The timeout decimal separator is unavailable.');
    inserted = inserted.replace(/[,.]/, () => separator);
  }
  input.focus();
  need(document.activeElement === input, 'The scheduler number field did not receive focus.');
  input.value = inserted;
  input.dispatchEvent(new Event('input', {bubbles: true}));
  input.blur();
  need(document.activeElement !== input, 'The scheduler number field did not lose focus.');
  const raw = component.getRawValue();
  const value = component.getValue();
  const errors = component.getErrors();
  need(typeof raw === 'string' && (value === null || Number.isFinite(value)) &&
    Array.isArray(errors) && errors.every(error => typeof error === 'string'), 'The number validation could not be read.');
  if (task.parameters.mode === 'blank_timeout_refusal')
    need(input.value === '' && raw === '' && value === null && errors.length === 0,
      'The cleared timeout was not verifiably empty and valid.');
  return {input: expected.input, raw, value, errors, valid: errors.length === 0};
}

function previewMessage(ui, context, actions) {
  const {stage, box, modal, task, expected, own, exact, targets} = context;
  if (stage === 'editor:applied') {
    ui.need(modal, 'Apply closed the scheduler editor without the expected refusal.');
    if (!box) return null;
    own();
    exact();
    ui.need(JSON.stringify(targets[0].item) === JSON.stringify(expected), 'The scheduler task changed after Apply.');
    const title = ui.one(ui.all('[data-tid]', box).filter(el =>
      /^msgbox(?:-\d+)?;p\.h;p\.t$/.test(el.getAttribute('data-tid'))), 'timeout dialog title');
    if (!title) return null;
    const prefix = title.getAttribute('data-tid').split(';', 1)[0];
    const message = ui.inside(box, prefix + ';cnt;cnt;MessagesView') ??
      ui.inside(box, prefix + ';cnt;cnt;cmp') ?? ui.inside(box, prefix + ';cnt;cmp');
    if (!ui.text(message)) return null;
    ui.need(ui.text(message) === task.blankMessage, 'Another Studio message appeared after Apply.');
  }
  return actions(ui, context);
}

function attemptBlankApply(inspect) {
  let apply;
  try { apply = inspect(); }
  catch (error) { return {refused: error.message}; }
  if (!apply) return {refused: 'Apply is blocked.'};
  // Failures from this point leave the outcome of the single click uncertain.
  apply.click();
  return {clicked: true};
}

const surface = `(ui,task) => {
  const inspect = () => (${schedulerSessionsSurface})(ui,task,null,${schedulerEditor},
    (ui,ctx) => (${previewField})(ui,ctx,${schedulerExecution},${schedulerEditor}),
    (ui,ctx) => (${previewMessage})(ui,ctx,${schedulerSessionActions}));
  return task.stage === 'editor:patch' && task.expected?.step === 'blank_apply'
    ? (${attemptBlankApply})(inspect) : inspect();
}`;
const browserArgs = [surface, makeStudioReceipt, readSchedulerProperties];
