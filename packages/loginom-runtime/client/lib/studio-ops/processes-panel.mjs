import {makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, STUDIO_ID_SCHEMA,
  studioObjectSchema} from './shared-browser.mjs';
import {processesPanelSurface} from './processes-panel-browser.mjs';
import {processesDiagnostics} from './processes-panel-diagnostics.mjs';
import {processesCommands} from './processes-panel-commands.mjs';
import {readProcessesTree} from './processes-panel-tree.mjs';
import {createTextRedactor} from '../redact.mjs';

const key = 'processes.panel';
const id = STUDIO_ID_SCHEMA;
const identity = {document_id: id, workflow_id: id};
const placement = ['show', 'hide', 'close', 'pin', 'unpin'];
const rowActions = ['select', 'expand', 'collapse', 'cancel', 'delete', 'error', 'show_node'];
const bulk = ['cancel_all', 'clear'];
const menuActions = ['menu', 'set_history'];
const actions = ['inspect', 'scroll', ...placement, ...rowActions, ...bulk, ...menuActions];
const timestamp = {oneOf: [{type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$'}, {const: null}]};
const target = studioObjectSchema({
  process_id: {type: 'string', pattern: '^[1-9][0-9]*(?:\\.[1-9][0-9]*)*$', maxLength: 128},
  record_id: id, start_time: timestamp, run_record_id: id, run_start_time: timestamp,
});
const uncertain = 'PROCESSES_PANEL_UNCONFIRMED';

export const processesPanelOp = {
  mutates_package: false,
  tool: {
    name: 'dock_processes_panel',
    description: 'Inspect the Studio 7.4.2 Processes panel, tree and history in the prepared session. '
      + 'Control panel placement, select and expand rows, read errors or copy their details, locate their nodes, cancel or delete exact processes, '
      + 'or answer an explicit bulk confirmation. See references/studio/processes-panel.md.'
      + ' Call action "show" first when the panel is closed.',
    inputSchema: studioObjectSchema({operation_id: id, ...identity, action: {enum: actions}, target,
      side: {enum: ['left', 'right']}, via: {enum: ['header', 'menu', 'row']}, details: {type: 'boolean'}, scroll_x: {type: 'integer', minimum: 0, maximum: 100_000},
      copy_details: {type: 'boolean', description: 'With error, copy cleaned technical details to the browser clipboard.'},
      answer: {enum: ['yes', 'no']}, show_completed: {type: 'boolean'}, offset: {type: 'integer', minimum: 0, maximum: 1999}},
    ['operation_id', ...Object.keys(identity), 'action']),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {action_key: key, revision: '1', capability: key, timeout_ms: 20_000,
    output_schema: studioObjectSchema({...identity, action: {enum: actions}, package_saved: {const: false},
      panel: {type: 'object', additionalProperties: true},
      tree: {oneOf: [{type: 'object', additionalProperties: true}, {const: null}]},
      command: {type: 'object', additionalProperties: true}, diagnostics: {type: 'object', additionalProperties: true}}, [...Object.keys(identity), 'action', 'package_saved', 'panel', 'tree'])},
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Processes Panel operation before issuing another command.',
  prepare(request, context) {
    const {action, target, side, via, answer, show_completed, offset, details, copy_details, scroll_x} = request;
    const mass = bulk.includes(action);
    const addressed = ['cancel', 'delete', 'error', 'show_node'].includes(action);
    if ((rowActions.includes(action) && !target) || (target && !rowActions.includes(action) && action !== 'menu')
      || (side !== undefined && !['select', ...menuActions, ...bulk, 'cancel', 'delete', 'error', 'show_node'].includes(action))
      || (via && !(mass && via !== 'row' || addressed && via !== 'header'))
      || Boolean(answer) !== mass || (show_completed !== undefined) !== (action === 'set_history')
      || (scroll_x !== undefined) !== (action === 'scroll')
      || ((details !== undefined || copy_details !== undefined) && action !== 'error')
      || (copy_details === true && details === false)
      || (offset !== undefined && action !== 'inspect')) {
      throw Error('Provide exactly the arguments for the requested Processes action.');
    }
    return prepareStudioScenario(request, context, {writable: false, extraTask: {key}});
  },
  browserCode(task) {
    return makeStudioBrowserCode(runProcessesPanel, task, processesPanelSurface, makeStudioReceipt,
      readProcessesTree, createTextRedactor, processesCommands, processesDiagnostics);
  },
  validateReceipt(operation, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    if (['document_id', 'workflow_id', 'action'].some(key => receipt.output[key] !== operation.parameters[key])) {
      throw Error('Invalid Processes Panel receipt');
    }
  },
};

async function runProcessesPanel(page, task, runtime, poll, _evaluate, surface, receipt, readTree, redactor, commandSurface, diagnostics) {
  const {document_id, workflow_id, action} = task.parameters;
  const stopping = action === 'cancel' || action === 'cancel_all';
  let effect = false;
  let settlingScroll = false;
  const inspect = (step, data, ticket = 'null') =>
    `(${surface.toString()})((${runtime.toString()})(${JSON.stringify(task)}),${JSON.stringify(task)},
      ${readTree.toString()}, ${redactor.toString()}, ${commandSurface.toString()}, ${diagnostics.toString()}, ${JSON.stringify(step)}, ${JSON.stringify(data)}, ${ticket})`;
  const handles = new Set();
  let verifyOwner;
  const read = (step = 'snapshot', data = null) => verifyOwner
    ? verifyOwner.evaluate((owner, code) => eval(code)(owner),
      `verifyOwner => ${inspect(step, data, '{verifyOwner}')}`)
    : page.evaluate(inspect(step, data));
  const holdVerifyOwner = async () => {
    verifyOwner = await page.evaluateHandle(inspect('verify_owner', null));
    handles.add(verifyOwner);
  };
  const release = async handle => {
    await handle.dispose();
    handles.delete(handle);
  };
  const capture = async (step, data = null, previous = null) => {
    const code = `(held, previous) => ${inspect(step, data, '{held, previous}')}`;
    const handle = previous ? await previous.evaluateHandle((prior, code) => eval(code)(null, prior), code)
      : await page.evaluateHandle(`(${code})(null, null)`);
    handles.add(handle);
    const sample = await handle.evaluate(ticket => ticket && ({proof: ticket.proof, geometry: ticket.geometry}));
    if (sample) return {handle, ...sample, code};
    await release(handle);
    return null;
  };
  const stopClick = async (ticket, {options = {clickCount: 1}, changes = true} = {}) => {
    if (!ticket) throw Error('Processes Stop control unavailable');
    const point = await ticket.handle.evaluate((held, code) => eval(code)(held, null).proof.point, ticket.code);
    if (Date.now() >= task.deadline) throw Error('Processes Stop deadline elapsed');
    effect ||= changes;
    await page.mouse.click(point.x, point.y, options);
  };
  const click = async (before, confirm, options, changes = true) => {
    const fresh = await confirm();
    if (!before?.point || JSON.stringify(fresh) !== JSON.stringify(before)) throw Error('Control changed before click');
    effect ||= changes;
    await page.mouse.click(fresh.point.x, fresh.point.y, options);
  };
  const wait = (step, label) => poll(page, task.deadline, step, {label});
  const succeeded = output => receipt(task, {actionKey: task.key, status: 'SUCCEEDED',
    effectPossible: effect, output: {document_id, workflow_id, action, ...output}});
  const notApplied = message => receipt(task, {actionKey: task.key, status: 'NOT_APPLIED',
    code: 'PROCESSES_PANEL_PRECONDITION', message});
  let menuOpened = false;
  let menuSource;
  const openMenu = async ({after = false, verifyOnly = false} = {}) => {
    const args = {after, verifyOnly};
    if (verifyOnly) {
      const stable = await wait(async () => {
        const first = await read('open_menu', args);
        const second = await read('open_menu', args);
        return first?.point && second?.point && JSON.stringify(first) === JSON.stringify(second) ? second : null;
      }, 'stable Processes context menu point');
      if (Date.now() >= task.deadline) throw Error('Processes context menu deadline elapsed');
      menuOpened = true;
      await page.mouse.click(stable.point.x, stable.point.y, {button: 'right'});
      return wait(() => read('menu', stable), 'Processes context menu');
    }
    if (stopping) menuSource = await capture('open_menu', args);
    const before = stopping ? menuSource?.proof : await read('open_menu', args);
    if (!before?.point) throw Error('Processes context menu unavailable');
    menuOpened = true;
    if (stopping) await stopClick(menuSource, {options: {button: 'right', clickCount: 1}, changes: false});
    else await click(before, () => read('open_menu', args), {button: 'right'}, false);
    return wait(() => read('menu', before), 'Processes context menu');
  };
  const dismiss = async () => {
    if (await read('menu_dismissed')) return;
    if (!await read('dismiss_menu')) throw Error('Processes context menu changed');
    await page.keyboard.press('Escape');
    await wait(() => read('menu_dismissed'), 'context menu dismissal');
  };
  try {
    const {via, answer, show_completed} = task.parameters;
    if (action === 'inspect') return succeeded(await read());
    if (action === 'scroll') {
      const before = await read('scroll');
      const x = Math.min(before.right_max_x, task.parameters.scroll_x);
      const shouldScroll = before.right_x !== x;
      if (shouldScroll) {
        effect = true;
        if (!await read('scroll', before)) return notApplied('The scroll position changed before the request was applied.');
      }
      settlingScroll = true;
      const position = {tid: before.tid, left_x: before.left_x, right_x: x};
      let settledAt = null;
      return succeeded(await wait(async () => {
        const current = await read('scroll_settled', position);
        const now = Date.now();
        if (now >= task.deadline) return null;
        if (!shouldScroll) return current;
        if (!current) {
          settledAt = null;
          return null;
        }
        // ExtJS can receive the browser's scroll event after the position has already changed.
        settledAt ??= now;
        return now - settledAt >= 80 ? current : null;
      }, 'normal Processes horizontal scroll'));
    }
    if (action === 'error' || action === 'show_node') {
      if (action === 'error') {
        const source = await read('error_source');
        if (source) return succeeded({...await read(), command: source});
      }
      if (via === 'menu') await openMenu();
      const before = await read('diagnostic_open');
      await click(before, () => read('diagnostic_open'));
      if (action === 'show_node') {
        const command = await wait(() => read('node_result'), 'the selected scenario node or the unavailable-node notification');
        await read('clear_navigation');
        return succeeded({...await read(), command});
      }
      let diagnostic = await wait(() => read('diagnostic'), 'the selected process error');
      const {details, copy_details} = task.parameters;
      if ((details || copy_details) && !diagnostic.expanded) {
        const toggle = state => state && ({point: state.details, id: state.id, target: state.target, message: state.message});
        await click(toggle(diagnostic), async () => toggle(await read('diagnostic')));
        diagnostic = await wait(async () => {
          const state = await read('diagnostic');
          return state?.expanded && state.id === diagnostic.id && state.copy_text ? state : null;
        }, 'technical error details');
      }
      const clipboardStatus = copy_details ? await read('copy_diagnostic', diagnostic) ?? 'unavailable' : null;
      const close = state => state && ({point: state.ok, id: state.id, target: state.target, message: state.message});
      await click(close(diagnostic), async () => close(await read('diagnostic')));
      await wait(() => read('diagnostic_closed'), 'error dialog dismissal');
      const {target, message, expanded, copy_text, detail_time_text} = diagnostic;
      return succeeded({...await read(), command: {outcome: 'error_read', target, message, expanded, copy_text,
        detail_time_text, dialog_closed: true, clipboard_written: clipboardStatus === 'verified',
        ...(clipboardStatus && {clipboard_status: clipboardStatus})}});
    }
    if (action === 'menu' || action === 'set_history') {
      let state = await openMenu();
      if (action === 'set_history' && state.show_completed !== show_completed) {
        await holdVerifyOwner();
        const before = await read('command');
        await click(before, () => read('command'));
        await wait(() => read('menu_dismissed'), 'history menu dismissal');
        menuOpened = false;
        state = await openMenu({verifyOnly: true});
        if (state.show_completed !== show_completed) throw Error('History filter unchanged');
      }
      await dismiss();
      return succeeded({...await read(), command: state});
    }
    if (['cancel_all', 'clear', 'delete'].includes(action) || action === 'cancel' && via === 'menu') {
      const mass = action === 'cancel_all' || action === 'clear';
      const viaMenu = mass ? via !== 'header' : via === 'menu';
      const removes = ['clear', 'delete'].includes(action) && answer !== 'no';
      const history = viaMenu || removes ? await openMenu() : null;
      if (removes && history?.show_completed !== true) throw Error('Show completed history before deleting');
      if (!viaMenu && history) await dismiss();
      if (removes) await holdVerifyOwner();
      const step = stopping ? await capture('command', {viaMenu}, menuSource?.handle) : null;
      const before = stopping ? step?.proof : await read('command', {viaMenu});
      if (stopping) await stopClick(step);
      else await click(before, () => read('command', {viaMenu}));
      let question = null;
      if (action === 'cancel_all') {
        let previousDialog;
        const dialog = await wait(async () => {
          const first = await capture('confirm', before, previousDialog?.handle ?? step.handle);
          if (!first) return null;
          if (previousDialog) await release(previousDialog.handle);
          previousDialog = first;
          const second = await capture('confirm', before, first.handle);
          if (!second) return null;
          previousDialog = second;
          await release(first.handle);
          return JSON.stringify(first.proof) === JSON.stringify(second.proof)
            && JSON.stringify(first.geometry) === JSON.stringify(second.geometry) ? second : null;
        }, 'stable Processes confirmation');
        question = dialog.proof.question;
        await stopClick(dialog);
        if (dialog.proof.changed) {
          await wait(() => read('menu_dismissed'), 'dismissal of the changed process request');
          return notApplied('The eligible process groups changed. The confirmation was declined.');
        }
      } else if (mass) {
        const dialog = await wait(() => read('confirm', before), 'exact Processes confirmation');
        question = dialog.question;
        if (dialog.changed) {
          await click(dialog, () => read('confirm', before));
          await wait(() => read('menu_dismissed'), 'dismissal of the changed process request');
          return notApplied('The eligible process groups changed. The confirmation was declined.');
        }
        const fresh = await read('confirm', before);
        if (dialog.point && fresh?.changed && fresh.box === dialog.box) {
          await click(fresh, () => read('confirm', {...before, reject: true}));
          await wait(() => read('menu_dismissed'), 'dismissal of the changed process request');
          return notApplied('The eligible process groups changed. The confirmation was declined.');
        }
        await click(fresh, () => read('confirm', before));
      }
      let output = await wait(() => read('result', before), 'outcomes for the exact process targets');
      if (removes) {
        menuOpened = false;
        const after = await openMenu({after: true, verifyOnly: true});
        await dismiss();
        if (after.show_completed !== true) throw Error('History was hidden, deletion could not be verified');
        output = await wait(() => read('result', before), 'outcomes for the removed process targets');
      }
      return succeeded({...output, command: {...output.command, targets: before.eligible.slice(0, 6),
        target_count: before.eligible.length, ...(mass ? {answer, question} : {})}});
    }
    if (task.parameters.target) {
      const before = action === 'cancel' ? null : await read('row');
      const confirmed = async () => {
        const state = await read('row_result');
        return state.verified ? state.output : null;
      };
      if (before?.verified) return succeeded(await confirmed() ?? await wait(confirmed, 'process row'));
      if (action === 'cancel') await stopClick(await capture('row'));
      else await click(before, () => read('row'));
      return succeeded(await wait(confirmed, 'process row'));
    }
    const before = await read('placement');
    const wanted = {show: 'visible', pin: 'MF;ConsoleForm', hide: null, close: null, unpin: null}[action];
    const matches = tid => wanted === 'visible' ? Boolean(tid) : tid === wanted;
    if (!['unpin', 'close'].includes(action) && matches(before.tid)) return succeeded(await read());
    await click(before, () => read('placement'));
    return succeeded(await wait(async () => {
      const current = await read();
      const sameCompanion = !before.companionTid || current.panel.companion_tid === before.companionTid;
      const focusReturned = action !== 'close' || !before.companionTid?.endsWith('PublishedPackagesAddForm')
        || current.panel.package_field_focused;
      return matches(current.panel.tid) && sameCompanion && focusReturned
        && (wanted !== null || !current.panel.menu_open) && (!wanted || current.tree) ? current : null;
    }, 'Processes panel placement'));
  } catch (error) {
    if (action === 'show_node') {
      try { await read('clear_navigation'); } catch { /* The original page is unavailable. */ }
    }
    let cleanup = !menuOpened;
    if (menuOpened) {
      try {
        await dismiss();
        cleanup = true;
      } catch {
        // Leave an unverified overlay alone.
      }
    }
    if (!effect && cleanup && !settlingScroll) {
      const reason = String(error?.message ?? '');
      if (reason.includes('Processes panel is not open')) {
        return notApplied('The Processes panel is not open. Call action "show" first.');
      }
      if (reason.includes('Show completed history before deleting')) {
        return notApplied('Completed process history is hidden. Call action "set_history" with show_completed: true first.');
      }
      return notApplied('The prepared Studio session or the requested Processes control could not be verified.');
    }
    return receipt(task, {actionKey: task.key, status: 'AMBIGUOUS', effectPossible: effect, cleanupComplete: false,
      code: 'PROCESSES_PANEL_UNCONFIRMED',
      message: 'The Processes panel did not confirm the requested result. Inspect the original operation.'});
  } finally {
    for (const handle of handles) {
      try { await handle.dispose(); } catch { /* The browser context may already be gone. */ }
    }
  }
}
