import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';
import {canvasBool, canvasEnum, canvasRuntimeOp} from './canvas-runtime-browser.mjs';

const modes = ['panel', 'list', 'toggle_group', 'set_show_completed', 'delete_process', 'clear_terminated',
  'cancel_all', 'show_node', 'read_error_details'];
const rowModes = ['toggle_group', 'delete_process', 'show_node', 'read_error_details'];
const processId = {type: 'string', maxLength: 128, pattern: '^[1-9][0-9]*(?:[.][1-9][0-9]*)*$'};
const string = {type: 'string'};
const nullable = schema => ({oneOf: [schema, {const: null}]});
const processRow = studioObjectSchema({
  process_id: processId, parent_id: nullable(processId), name: string, status: nullable({type: 'integer'}),
  percent: nullable({type: 'number'}), percent_completed: nullable({type: 'number'}), infinite: canvasBool,
  start_time_iso: nullable(string), finish_time_iso: nullable(string), has_actual_finish_time: canvasBool,
  can_cancel: canvasBool, can_delete: canvasBool, error_message: string, expanded: canvasBool, visible_in_tree: canvasBool,
  owned_by_current_document: canvasBool, node_id: nullable(STUDIO_ID_SCHEMA),
});
const required = {
  panel: ['action'], list: [], toggle_group: ['process_id', 'expanded'], set_show_completed: ['show_completed'],
  delete_process: ['process_id'], clear_terminated: ['confirm'], cancel_all: ['confirm', 'allowed_process_ids'],
  show_node: ['process_id'], read_error_details: ['process_id'],
};

export const canvasRuntimeProcessesOp = canvasRuntimeOp('processes', modes, {
  action: canvasEnum('inspect', 'open', 'close', 'pin', 'unpin'), process_id: processId, expanded: canvasBool, show_completed: canvasBool,
  confirm: canvasEnum('yes', 'no'), allowed_process_ids: {type: 'array', minItems: 1, maxItems: 2000, uniqueItems: true, items: processId},
}, processes, {
  description: 'Inspect the Studio Process panel, manage its history or cancel only explicitly allowed processes proven to belong to the prepared scenario.',
  writable: p => p.mode === 'cancel_all',
  validate(p) {
    const expected = required[p.mode];
    if (!expected || expected.some(key => p[key] === undefined)
      || Object.keys(p).some(key => !['operation_id', 'document_id', 'workflow_id', 'mode', ...expected].includes(key))) {
      throw Error('Supply only the process parameters required by the mode');
    }
  },
  output: {
    open: canvasBool, pinned: canvasBool, show_completed: canvasBool, rows: {type: 'array', items: processRow},
    process_id: processId, node_id: STUDIO_ID_SCHEMA, process: processRow, confirmed: canvasBool,
    affected_process_ids: {type: 'array', items: STUDIO_ID_SCHEMA}, message: {type: 'string'}, stack: {type: 'string'},
  },
  helpers: [cancelPlan, rowModes],
});

function cancelPlan(tree, owners, allowed) {
  if (!tree) return null;
  const ids = new Set(allowed);
  const cancellable = tree.rows.filter(row => row.data?.CanCancelProcess === true);
  const numbers = cancellable.map(row => String(row.data.id));
  if (new Set(numbers).size !== numbers.length || numbers.some(id => !/^[1-9][0-9]*(?:[.][1-9][0-9]*)*$/.test(id))) return null;
  const groups = tree.groups.filter(row => row.data?.CanCancelProcess === true);
  if (!groups.length) return cancellable.length ? null : [];
  const checked = new Set();
  for (const group of groups) {
    const d = group.data;
    if (d.HasParentProcess !== false || d.ModelNode || d.loaded !== true || !ids.has(String(d.id))) return null;
    const queue = [...group.childNodes];
    let running = false;
    checked.add(group);
    for (const row of queue) {
      if (checked.has(row)) return null;
      checked.add(row);
      const data = row.data;
      if (data?.ModelNode) {
        const owner = owners(data.ModelNode);
        if (!owner) return null;
        if (data.CanCancelProcess === true && owner.FRunning === true) running = true;
      } else if (data?.loaded !== true || !row.childNodes.length) {
        return null;
      }
      queue.push(...row.childNodes);
    }
    if (!running) return null;
  }
  return cancellable.every(row => checked.has(row) && ids.has(String(row.data.id))) ? cancellable : null;
}

async function processes(ui, p, api, plan, rowModes) {
  const panel = () => ui.main.FConsolePanel;
  const panelDom = () => panel()?.el?.dom;
  const current = () => ({
    open: ui.visible(panelDom()) && !panel()?.collapsed,
    pinned: Boolean(ui.tid('ConsoleForm;btnPin', panelDom())) && !ui.tid('ConsoleForm;btnUnpin', panelDom()),
  });
  const syncWindow = () => {
    const root = panelDom();
    if (ui.visible(root)) ui.allowWindow(root);
  };
  syncWindow();
  ui.need(ui.idle(), 'Process panel blocked');
  const getTree = async () => ui.poll(() => {
    syncWindow();
    return ui.idle() && api.readProgress();
  });
  const ensureOpen = async () => {
    if (!current().open) ui.click(ui.tid('MainForm;btnProgress') ?? ui.tid('btnProgress'));
    await ui.poll(() => { syncWindow(); return current().open && ui.idle(); });
  };
  const closePanel = async () => {
    ui.click(ui.tid('ConsoleForm;btnClose', panelDom()));
    await ui.poll(() => !current().open && ui.idle());
  };
  if (p.mode === 'panel') {
    const state = current();
    if (p.action === 'inspect') return state;
    if (p.action === 'open') await ensureOpen();
    if (p.action === 'close' && state.open) await closePanel();
    if (p.action === 'pin' || p.action === 'unpin') {
      await ensureOpen();
      const pinned = p.action === 'pin';
      if (current().pinned !== pinned) {
        const button = ui.tid('ConsoleForm;' + (pinned ? 'btnUnpin' : 'btnPin'), panelDom());
        if (!ui.usable(button)) {
          if (!state.open) {
            await closePanel();
            ui.restored();
          }
          return api.refuse('PROCESS_COMMAND_UNAVAILABLE');
        }
        ui.click(button);
      }
      await ui.poll(() => {
        syncWindow();
        const state = current();
        if (!ui.idle()) return false;
        if (pinned) return state.open && state.pinned;
        const {btnPin, btnUnpin} = panel()?.Controller?.Items ?? {};
        return !state.pinned && (!btnPin
          || (btnPin.hidden === true || btnPin.isVisible?.() === false) && btnUnpin?.hidden !== true);
      });
    }
    return current();
  }

  const owner = proxy => {
    const matches = ui.diagram.FNodes.FCollection.filter(node => ui.sameCached(node.data, proxy));
    return matches.length === 1 ? matches[0] : null;
  };
  const id = row => String(row.data.id);
  const nonterminal = row => ![3, 4, 5, 6, 7].includes(row.data.Status);
  const commandName = {
    cancel_all: 'mniCancelAllProcesses', clear_terminated: 'mniClearTerminatedProcesses',
    delete_process: 'mniDelete', show_node: 'mniShowNodeToProcess', read_error_details: 'mniShowErrorDetails',
    set_show_completed: 'mniShowCompletedProcesses',
  };
  const foreign = 'FOREIGN_OR_UNEXPECTED_ACTIVE_PROCESS';
  const cancelPlan = () => plan(api.readProgress(), owner, p.allowed_process_ids);
  let cancellation;
  if (p.mode === 'cancel_all') {
    cancellation = cancelPlan();
    if (!cancellation) return api.refuse(foreign);
    if (!cancellation.length) {
      const {progress} = api.readProgress();
      const menu = progress.Items?.mnContextMenu ?? progress.FContextMenu;
      const item = menu?.getComponent?.(commandName.cancel_all);
      return api.refuse('NO_CANCELLABLE_PROCESS', typeof item?.disabled === 'boolean' ? {menu_enabled: !item.disabled} : {});
    }
  }

  // Check row eligibility before opening the panel or selecting a row whenever the tree is already available.
  const panelBefore = current();
  let tree = api.readProgress();
  const rowMode = rowModes.includes(p.mode);
  const identify = () => ui.one(tree.rows.filter(row => id(row) === p.process_id), 'process identity');
  const targetOf = row => p.mode === 'show_node' && row?.data.ModelNode ? owner(row.data.ModelNode) : null;
  const eligible = (row, target) => row
    && (!['toggle_group', 'delete_process'].includes(p.mode) || tree.groups.includes(row))
    && (p.mode !== 'delete_process' || row.data.CanDeleteProcess === true)
    && (p.mode !== 'show_node' || target)
    && (p.mode !== 'read_error_details' || row.data.Status === 5);
  const rendered = row => typeof tree.store.indexOf === 'function' ? tree.store.indexOf(row) >= 0
    : ui.visible(tree.grid.getView().getNode(row));
  const ancestors = row => {
    const list = [];
    for (let parent = row?.parentNode; parent && parent !== tree.root; parent = parent.parentNode) list.push(parent);
    return list;
  };
  const rootGroup = row => ancestors(row).at(-1) ?? row;
  const hiddenReason = p.mode === 'toggle_group' ? 'PROCESS_GROUP_FILTERED_OUT' : 'PROCESS_ROW_NOT_VISIBLE';
  const collapsedToRestore = [];
  const refuseRow = async reason => {
    for (const ancestor of collapsedToRestore) {
      if (ancestor.isExpanded() === false) continue;
      ui.mutate(() => ancestor.collapse());
      await ui.poll(() => ancestor.isExpanded() === false && !ancestor.isExpandingOrCollapsing && ui.idle());
    }
    if (!panelBefore.open) await closePanel();
    ui.restored();
    return api.refuse(reason);
  };
  if (rowMode && tree) {
    const row = identify();
    if (!eligible(row, targetOf(row))) return api.refuse('PROCESS_COMMAND_UNAVAILABLE');
    if ((panelBefore.open || typeof tree.store.indexOf === 'function') && !rendered(rootGroup(row))) {
      return api.refuse(hiddenReason);
    }
  }
  const terminated = root => root.groups.filter(row => row.data.CanDeleteProcess === true);
  if (p.mode === 'clear_terminated' && tree && !terminated(tree).length) return api.refuse('NO_TERMINATED_PROCESS');
  await ensureOpen();
  tree = await getTree();
  const record = rowMode ? identify() : null;
  const navigationTarget = targetOf(record);
  if (rowMode) {
    if (!eligible(record, navigationTarget)) return refuseRow('PROCESS_COMMAND_UNAVAILABLE');
    if (!rendered(rootGroup(record))) return refuseRow(hiddenReason);
  }
  const owned = row => row.data.ModelNode ? Boolean(owner(row.data.ModelNode))
    : row.data.loaded === true && row.childNodes.length > 0 && row.childNodes.every(owned);
  const showCompleted = ({progress} = tree) => {
    const menu = progress.Items?.mnContextMenu ?? progress.FContextMenu;
    const item = menu?.getComponent?.('mniShowCompletedProcesses');
    return item?.checked ?? progress.FShowCompletedProcesses;
  };
  const iso = value => {
    if (value == null || value === 0 || value === '') return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  };
  const describe = row => {
    const {data} = row;
    const node = data.ModelNode && owner(data.ModelNode);
    const finish = iso(data.FinishTime);
    return {
      process_id: id(row), parent_id: row.parentNode && row.parentNode !== tree.root ? id(row.parentNode) : null,
      name: api.diagnostic(data.Name ?? data.text), status: Number.isInteger(data.Status) ? data.Status : null,
      percent: Number.isFinite(data.Percent) ? data.Percent : null,
      percent_completed: Number.isFinite(data.PercentCompleted) ? data.PercentCompleted : null, infinite: data.Infinite === true,
      start_time_iso: iso(data.StartTime), finish_time_iso: finish,
      has_actual_finish_time: Boolean(finish && Date.parse(finish) > 0),
      can_cancel: data.CanCancelProcess === true, can_delete: data.CanDeleteProcess === true,
      error_message: api.diagnostic(data.ErrorDetails || data.ErrorMessage), expanded: row.isExpanded?.() === true,
      visible_in_tree: rendered(row), owned_by_current_document: owned(row),
      node_id: node?.FGuid ?? null,
    };
  };
  const list = () => ({...current(), show_completed: showCompleted(), rows: tree.rows.map(describe)});
  if (p.mode === 'list') return list();
  if (p.mode === 'toggle_group') {
    const children = [...record.childNodes];
    if (record.isExpanded() !== p.expanded) ui.mutate(() => p.expanded ? record.expand() : record.collapse());
    await ui.poll(() => {
      const observed = api.readProgress();
      return observed?.rows.includes(record) && record.isExpanded() === p.expanded
        && (!p.expanded || record.data.loaded === true)
        && children.every(child => observed.rows.includes(child))
        && record.childNodes.every(child => rendered(child) === p.expanded);
    });
    tree = await getTree();
    return {process: describe(record), process_id: p.process_id};
  }

  const before = [...tree.groups];
  const finished = terminated(tree);
  const samePlan = () => {
    const latest = cancelPlan();
    return latest && latest.length === cancellation.length && latest.every(row => cancellation.includes(row));
  };
  if (cancellation) ui.need(samePlan(), foreign);
  if (rowMode && !rendered(record)) {
    if (typeof tree.grid.ensureVisible === 'function') {
      const parents = ancestors(record);
      collapsedToRestore.push(...parents.filter(parent => parent.isExpanded?.() === false));
      ui.mutate(() => tree.grid.ensureVisible(record, {select: false, focus: false}));
      await ui.poll(() => ui.idle() && !(tree.store.updating > 0) && !record.isExpandingOrCollapsing
        && !parents.some(parent => parent.isExpandingOrCollapsing));
    }
    if (!rendered(record)) return refuseRow(hiddenReason);
  }
  const previousSelection = tree.grid.getSelection();
  const menu = await ui.rowMenu(tree.grid, record);
  const command = ui.tid('mnContextMenu;' + commandName[p.mode], menu);
  if (!ui.usable(command)) {
    await ui.closeMenu(menu);
    const selection = tree.grid.getSelection();
    if (selection.length !== previousSelection.length || !previousSelection.every(row => selection.includes(row))) {
      const selectionModel = tree.grid.getSelectionModel();
      ui.mutate(() => {
        if (previousSelection.length) selectionModel.select(previousSelection);
        else selectionModel.deselectAll();
      });
      await ui.poll(() => {
        const observed = tree.grid.getSelection();
        return observed.length === previousSelection.length && previousSelection.every(row => observed.includes(row));
      });
    }
    return refuseRow('PROCESS_COMMAND_UNAVAILABLE');
  }
  if (p.mode === 'set_show_completed') {
    const check = ui.native(command);
    if (check?.checked !== p.show_completed) ui.click(command, {menu});
    await ui.closeMenu(menu);
    tree = await getTree();
    const active = rows => rows.filter(nonterminal).map(id).sort().join(' ');
    ui.need(check?.checked === p.show_completed && active(tree.groups) === active(before)
      && finished.every(row => rendered(row) === p.show_completed)
      && terminated(tree).every(row => rendered(row) === p.show_completed), 'Process history visibility unconfirmed');
    return {...list(), show_completed: check.checked};
  }
  if (cancellation) ui.need(samePlan(), foreign);
  if (p.mode === 'delete_process') ui.need(record?.data.CanDeleteProcess === true && tree.groups.includes(record),
    'Process is no longer deletable');
  ui.click(command, {menu});
  if (p.mode === 'cancel_all' || p.mode === 'clear_terminated') {
    const text = p.mode === 'cancel_all' ? /отмен|прерва|останов/iu : /очист|удал/iu;
    const modal = await ui.poll(() => {
      const dialog = ui.message(text);
      if (dialog && ui.idle({modal: dialog, allowFormLockMask: true})) return dialog;
      return null;
    });
    const stillOwned = !cancellation || samePlan();
    ui.click(ui.tid('msgbox;tlb;' + (stillOwned ? p.confirm : 'no'), modal), {modal, allowFormLockMask: true});
    await ui.poll(() => !ui.visible(modal) && ui.idle());
    ui.need(stillOwned, foreign);
    await ui.poll(async () => {
      const observed = api.readProgress();
      if (!observed) return false;
      if (cancellation) {
        if (p.confirm === 'no') {
          return cancellation.every(row => observed.rows.includes(row) && row.data.CanCancelProcess === true);
        }
        const liveFor = row => observed.rows.find(item => item === row || id(item) === id(row));
        const liveRows = cancellation.map(liveFor);
        if (liveRows.some(row => row && ![4, 6].includes(row.data.Status))) return false;
        if (liveRows.every(Boolean)) return true;

        // Studio removes canceled groups from the store when completed processes are hidden.
        if (showCompleted(observed) !== false) return false;
        const models = cancellation.map(row => row.data.ModelNode).filter(Boolean);
        if (!models.every(model => owner(model)?.FRunning === false)) return false;
        for (const row of observed.rows.filter(nonterminal)) {
          if (cancellation.some(item => id(item) === id(row))) return false;
          const model = row.data.ModelNode;
          if (!model) continue;
          try {
            for (const previous of models) {
              if (await ui.sameProxy(previous, model)) return false;
            }
          } catch {
            return false;
          }
        }
        return true;
      }
      return p.confirm === 'yes' ? finished.every(row => !observed.groups.includes(row))
        : before.every(row => observed.groups.includes(row));
    });
    return {confirmed: p.confirm === 'yes', affected_process_ids: (cancellation ?? finished).map(id)};
  }
  if (p.mode === 'delete_process') {
    await ui.poll(() => {
      const observed = api.readProgress();
      return observed && !observed.groups.includes(record) && terminated(observed).length === finished.length - 1
        && before.every(row => row === record || observed.groups.includes(row));
    });
    return {process_id: id(record), affected_process_ids: [id(record)]};
  }
  if (p.mode === 'show_node') {
    await ui.poll(() => ui.idle() && ui.diagram.GetSelectedNodes().includes(navigationTarget));
    return {process_id: id(record), node_id: navigationTarget.FGuid};
  }
  const content = await ui.poll(() => ui.tid('msgbox;cnt;cnt;MessagesView'));
  const detail = content.closest('.x-message-box,.bg-dialog,[role="dialog"],[role="alertdialog"]');
  ui.need(detail, 'Process diagnostics dialog unavailable');
  const diagnostic = ui.native(content)?.Controller;
  const result = {
    process_id: id(record), process: describe(record),
    message: api.diagnostic(diagnostic?.Message ?? content.textContent),
    stack: api.diagnostic(diagnostic?.StackTrace ?? content.textContent),
  };
  ui.click(ui.tid('msgbox;tlb;ok', detail) ?? detail.querySelector('.x-tool-close'), {modal: detail, allowFormLockMask: true});
  await ui.poll(() => !ui.visible(detail) && ui.idle());
  return result;
}
