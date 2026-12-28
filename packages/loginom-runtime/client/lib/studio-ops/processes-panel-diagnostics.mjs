export function processesDiagnostics(ui, task, scope, step, data) {
  const {need, one, all, exact, inside, native, text, hitPoint, classifyOverlays, isInfoToast} = ui;
  const {tree, entry, same, menu, allRows, clean, prep, main, toastComponent, toastPart, isErrorToast} = scope;
  const {action, target, via} = task.parameters;
  const toastWindows = all('.x-window[data-tid],[data-tid="toast"]').filter(toastComponent);
  const toastMessage = el => toastPart(el, 'cnt;cnt;MessagesView') ?? toastPart(el, 'cnt;cnt;cmp');
  const toasts = toastWindows.slice(0, 4).map(el => ({
    title: clean(text(toastPart(el, 'p.h;p.t')), 80),
    label: clean(text(one(all('.bg-notify-msg-text', el))), 160),
    message: clean(text(toastMessage(el)), 400),
    can_navigate: Boolean(toastPart(el, 'cnt;cnt;cnt;b')),
  }));
  const detail = (el, tid) => inside(el, tid);
  const overlay = classifyOverlays({prep});
  const dialogs = overlay.dialogs.filter(el => !isErrorToast(el));
  const box = dialogs.length === 1 && dialogs[0];
  const title = text(detail(box, 'msgbox;p.h;p.t'));
  const boxMessage = detail(box, 'msgbox;cnt;cnt;MessagesView')
    ?? detail(box, 'msgbox;cnt;cnt;cmp') ?? detail(box, 'msgbox;cnt;cmp');
  const errorBox = box && native(box)?.$className === 'Ext.window.MessageBox' && title === 'Ошибка' ? box : null;
  const ready = (allowedBox = null, allowedMenu = null) => {
    const blockers = classifyOverlays({prep, expectedModal: allowedBox});
    return blockers.foreignDialogs.every(isErrorToast)
      && blockers.menus.every(el => el === allowedMenu) && blockers.blockingMasks.length === 0;
  };
  if (step === 'diagnostics') {
    return {toasts, error_dialog: errorBox ? {message: clean(text(boxMessage), 400),
      details_expanded: detail(errorBox, 'DetailPanel;btnDetais')?.classList.contains('x-btn-pressed') === true} : null};
  }
  if (step === 'clear_navigation') {
    if (prep.processesPanelNavigation?.operation === task.operationId) delete prep.processesPanelNavigation;
    return true;
  }
  if (step === 'node_result') {
    const saved = prep.processesPanelNavigation;
    if (saved?.operation !== task.operationId || !ready() || menu) return null;
    const card = main.Items?.Workspace?.getActiveTab?.();
    const tab = card?.tab?.el?.dom;
    const tabs = all('.x-tab-active[data-tid]');
    const diagram = card?.Controller?.FController?.FDiagram;
    const selection = diagram?.FmxGraph?.getSelectionCells?.();
    const nodes = diagram?.FNodes?.FCollection;
    const matches = Array.isArray(nodes) && nodes.length <= 1000 ? nodes.filter(node =>
      node.data === saved.modelNode || globalThis.bg?.ObjectEqualsCached?.(node.data, saved.modelNode) === true) : [];
    if (matches.length === 1 && Array.isArray(selection) && selection.length === 1
      && selection[0] === matches[0].FCell && typeof matches[0].FGuid === 'string' && matches[0].FGuid
      && tab && tabs.includes(tab) && one(exact(tab.getAttribute('data-tid'))) === tab) {
      return {outcome: 'node_selected', target, node_id: clean(matches[0].FGuid, 160),
        tab_tid: clean(tab.getAttribute('data-tid'), 160)};
    }
    const unavailable = toastWindows.some(el => isInfoToast(el) && !saved.toasts.includes(el)
      && text(toastPart(el, 'p.h;p.t')) === 'Информация'
      && text(toastMessage(el) ?? toastPart(el, 'cnt'))
        === 'Указанный узел не найден. Переход невозможен.');
    if (unavailable && card === saved.card && JSON.stringify(selection?.map(cell => cell.id) ?? []) === saved.selection) {
      return {outcome: 'node_unavailable', target};
    }
    return null;
  }
  if (step === 'diagnostic_closed') return !errorBox && ready() && !menu;
  if (step === 'copy_diagnostic') need(tree && same, 'The process error target changed');
  if (!tree || !same) return null;
  if (step === 'error_source') {
    if (entry.row.state !== 'parent_failed') return null;
    const prefix = target.process_id.split('.')[0];
    const sources = allRows.filter(({row}) => row.state === 'failed' && row.error_details
      && row.target.run_record_id === target.run_record_id && row.target.process_id.split('.')[0] === prefix);
    return {outcome: sources.length ? 'inherited_error' : 'error_source_unavailable', target,
      sources: sources.slice(0, 10).map(({row}) => ({target: row.target, error_details: row.error_details})),
      source_count: sources.length, clipboard_written: false,
      ...(task.parameters.copy_details && {clipboard_status: 'not_applicable'})};
  }
  if (step === 'diagnostic' || step === 'copy_diagnostic') {
    if (!errorBox || menu || !ready(errorBox)) return null;
    const d = entry.record.data;
    const message = text(boxMessage);
    const expected = [d.ExceptionInfo?.Message, d.ErrorDetails]
      .filter(value => typeof value === 'string' && value.trim()).map(value => value.replace(/\s+/g, ' ').trim());
    if (!message || !expected.some(value => message === value)) return null;
    const button = detail(errorBox, 'DetailPanel;btnDetais');
    const expanded = button?.classList.contains('x-btn-pressed') === true;
    const detailText = detail(errorBox, 'DetailPanel;cmpDetailText');
    const raw = detailText?.innerText ?? detailText?.textContent ?? '';
    const copyText = expanded ? clean(raw, 1800) : '';
    if (step === 'copy_diagnostic') {
      if (entry.row.state !== 'failed') return 'not_applicable';
      need(task.parameters.copy_details && errorBox.id === data.id && clean(message, 600) === data.message
        && detailText?.classList.contains('bg-errdetail-text') && copyText && copyText === data.copy_text,
      'The technical error details changed');
      return copyDetails(copyText);
    }
    return {id: errorBox.id, message: clean(message, 600), expanded, copy_text: copyText,
      detail_time_text: copyText.split(/\r?\n/, 1)[0] || null,
      details: hitPoint(button), ok: hitPoint(detail(errorBox, 'msgbox;tlb;ok')), target: entry.row.target};
  }
  if (step === 'diagnostic_open') {
    need(entry.row.rendered && ready(null, via === 'menu' ? menu : null), 'Processes row is blocked');
    if (via === 'menu') need(menu && entry.row.selected, 'The Processes menu target changed');
    const modelNode = entry.record.data.ModelNode;
    const item = name => inside(menu, 'mnContextMenu;mni' + name);
    const linkClass = 'bg-progress-grid-cell-process';
    const navigable = Boolean(modelNode && (via === 'menu' || entry.caption.classList.contains(linkClass)
      || entry.nodeText?.closest('.' + linkClass)));
    const errorLink = entry.error?.classList.contains('bg-progress-grid-cell-errordetail')
      || Boolean(entry.error && one(all('.bg-progress-grid-cell-errordetail', entry.error)));
    const control = action === 'show_node' && navigable
      ? (via === 'menu' ? item('ShowNodeToProcess') : entry.nodeText)
      : action === 'error' && (via === 'menu' ? entry.row.state === 'cancelled' || Boolean(entry.row.error_details) : errorLink)
        ? (via === 'menu' ? item('ShowErrorDetails') : entry.error)
        : null;
    if (action === 'show_node' && control) {
      const card = main.Items?.Workspace?.getActiveTab?.();
      const selection = card?.Controller?.FController?.FDiagram?.FmxGraph?.getSelectionCells?.();
      const previous = prep.processesPanelNavigation;
      if (previous?.operation === task.operationId) {
        need(previous.modelNode === modelNode && previous.record === entry.record && previous.card === card,
          'Process navigation target changed');
      } else {
        prep.processesPanelNavigation = {operation: task.operationId, modelNode, record: entry.record,
        card, toasts: toastWindows, selection: JSON.stringify(selection?.map(cell => cell.id) ?? [])};
      }
    }
    return {target: entry.row.target, grids: tree.grids.map(grid => grid.id), point: hitPoint(control)};
  }
  return null;

  async function copyDetails(value) {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard?.writeText) return 'unavailable';
    try {
      await clipboard.writeText(value);
    } catch {
      return 'unavailable';
    }
    // Read back only after a successful write and only with existing read permission.
    try {
      const permission = await navigator.permissions?.query({name: 'clipboard-read'});
      if (permission?.state === 'granted' && await clipboard.readText() === value) return 'verified';
    } catch {
      // The write completed, but its contents could not be verified.
    }
    return 'unverified';
  }
}
