export function processesPanelSurface(ui, task, readTree, redactor, commands, diagnostics, step, data, ticket) {
  const {need, one, all, exact, inside, native, text, hitPoint, classifyOverlays, visible} = ui;
  const prep = globalThis.__loginomDockPreparationV1;
  const prepared = prep?.receipts?.get(task.sourceOperation);
  const owner = prepared?.stepSession;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;

  // The console belongs to the login session. The active card can be Files or Start.
  need(Date.now() < task.deadline && prep?.document === document && prep.id === task.documentId
    && location.origin === task.origin && location.pathname === task.pathname && app?.Version === task.build
    && prepared?.phase === 'verified' && prepared.workflowId === task.workflowRef.workflow_id
    && JSON.parse(prepared.request ?? '{}').session === task.sessionId
    && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
    && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
    && conn?.Connected === true && conn.Session && main.FReconnecting !== true
    && conn.UserName === task.account && owner?.account === task.account
    && owner.connection === conn && owner.nativeSession === conn.Session
    && owner.remote === conn.FRemoteSession && owner.local === conn.FSession, 'Studio session unavailable');
  const panel = one([...exact('ConsoleForm'), ...exact('MF;ConsoleForm')]
    .filter(el => !el.classList.contains('x-hidden-offsets')), 'visible Processes panel');
  const computedPointerEvents = el => typeof globalThis.getComputedStyle === 'function'
    ? globalThis.getComputedStyle(el)?.pointerEvents : undefined;
  const blockingMasksOf = overlay => overlay.blockingMasks.filter(el => {
    // Studio masks disabled column headers, including the empty recent packages list on Start.
    if (!el.matches('.x-mask:not(.x-mask-msg):not(.bg-mask-message)') || text(el)
      || !el.parentElement?.matches('.x-column-header') || panel?.contains(el)) return true;
    return (computedPointerEvents(el) || el.style?.pointerEvents) !== 'none';
  });
  const sessionRefs = [document, prep, prepared, owner, app, main, conn, conn.Session, conn.FRemoteSession, conn.FSession];
  const panelRefs = [panel, native(panel)];
  const sameRefs = (left, right) => left.length === right.length && left.every((ref, index) => ref === right[index]);
  if (step === 'verify_owner') return {sessionRefs, panelRefs};
  if (ticket?.verifyOwner) {
    const original = ticket.verifyOwner;
    need(sameRefs(original.sessionRefs, sessionRefs)
      && (!panel || sameRefs(original.panelRefs, panelRefs)), 'Processes owner changed');
  }
  const tid = panel?.getAttribute('data-tid') ?? null;
  const menu = one(exact('mnContextMenu'));
  const toggle = () => one(exact('MF;cntMain;tlbMainToolbar;btnProgress'));
  const toastComponent = el => {
    if (!/^toast(?:-\d+)?$/.test(el.getAttribute('data-tid') ?? '')) return null;
    const component = native(el);
    return component?.$className === 'Ext.window.Toast' ? component : null;
  };
  const toastPart = (el, suffix) => {
    const rootTid = el.getAttribute('data-tid');
    const parts = exact(rootTid + ';' + suffix, el);
    // Studio can keep the unnumbered prefix inside a numbered toast.
    if (rootTid !== 'toast') parts.push(...exact('toast;' + suffix, el));
    return one(parts, 'toast;' + suffix);
  };
  const boxPart = (box, suffix, prefix = 'msgbox') => {
    if (!box) return null;
    const family = new RegExp('^' + prefix + '(?:-\\d+)?;');
    return one(all('[data-tid]', box).filter(el => {
      const tid = el.getAttribute('data-tid');
      const match = family.exec(tid);
      return match && tid.slice(match[0].length) === suffix;
    }), prefix + ';' + suffix);
  };
  const isErrorToast = el => {
    if (!el.matches('.bg-notify-msg-color-error')
      || el.matches('.x-message-box,.bg-dialog,[aria-modal="true"],[role="alertdialog"]')) return false;
    const component = toastComponent(el);
    return Boolean(component) && (component.modal === false || component.modal === undefined)
      && text(toastPart(el, 'p.h;p.t')) === 'Ошибка';
  };
  const dialogs = classifyOverlays({prep}).dialogs;
  const companions = dialogs.filter(el => /(?:^|;)(?:PublishedPackagesAddForm|WizrdMCF)$/.test(el.getAttribute('data-tid') ?? ''));
  const allowedDialog = companions.length === 1 ? companions[0] : null;
  const companionTid = allowedDialog?.getAttribute('data-tid') ?? null;
  const packageField = companionTid?.endsWith('PublishedPackagesAddForm') ? one([
    ...exact('PublishedPackagesAddForm;cbxPackage', allowedDialog),
    ...exact(companionTid + ';cbxPackage', allowedDialog),
  ].filter((el, index, list) => list.indexOf(el) === index)) : null;
  const packageFieldFocused = Boolean(packageField?.contains(document.activeElement));
  if (step === 'placement') {
    const {action} = task.parameters;
    const controls = {show: 'toggle', hide: 'toggle', close: 'btnClose', pin: 'btnUnpin', unpin: 'btnPin'};
    const expected = controls[action];
    const point = expected === 'toggle' ? hitPoint(toggle()) : hitPoint(inside(panel, tid + ';' + expected));
    const blockers = classifyOverlays({prep, expectedModal: allowedDialog, ownedWizard: allowedDialog});
    const blocked = blockers.foreignDialogs.some(el => action !== 'show' || !isErrorToast(el))
      || blockingMasksOf(blockers).length
      || blockers.menus.some(element => element !== menu || !['hide', 'close'].includes(action));
    return {tid, companionTid, point: blocked ? null : point};
  }
  const sanitize = redactor().text;
  const lineEnd = char => char === undefined || char === '\r' || char === '\n';
  const whitespace = /\s/;
  const windowsPathAt = (value, index) => value.startsWith('\\\\', index)
    || (/[A-Za-z]/.test(value[index] ?? '') && value[index + 1] === ':' && /[/\\]/.test(value[index + 2] ?? ''));
  const pathAt = (value, index) => windowsPathAt(value, index) || value.startsWith('file://', index)
    || (value[index] === '/' && value[index + 1] !== undefined && /[^\s/]/.test(value[index + 1]));
  const boundary = (value, index) => index === 0 || /[\s"'(=]/.test(value[index - 1]);
  const reasonAt = (value, index) => value[index] === ':'
    && (lineEnd(value[index + 1]) || /[ \t]/.test(value[index + 1]));
  const quotedPathEnd = (value, start, quote) => {
    let candidate = -1;
    let separated = false;
    let index = start;
    for (; !lineEnd(value[index]); index++) {
      const char = value[index];
      if (candidate !== -1 && (char === "'" || char === '"') && boundary(value, index) && pathAt(value, index + 1)) {
        return {end: candidate, closed: true};
      }
      if (char !== quote) continue;
      let next = index + 1;
      if (quote === '"') return {end: index, closed: true};
      while (/[.,;!?)}\]]/.test(value[next] ?? '')) next++;
      const gap = whitespace.test(value[next]);
      if (lineEnd(value[next])) return {end: index, closed: true};
      const reason = reasonAt(value, next);
      let reliable = reason || (gap && next > index + 1);
      if (gap && !reliable) {
        while (!lineEnd(value[next]) && whitespace.test(value[next])) next++;
        reliable = value[next] === '(';
      }
      // An apostrophe in the reason can precede a letter or a space.
      if (separated && !reliable) continue;
      candidate = gap || reason ? index : -1;
      separated = reliable;
    }
    // Whitespace alone can follow an apostrophe in a truncated filename.
    return separated ? {end: candidate, closed: true} : {end: index, closed: false};
  };
  const redactPaths = value => {
    const parts = [];
    let retained = 0;
    for (let index = 0; index < value.length;) {
      const char = value[index];
      if ((char === '"' || char === "'") && pathAt(value, index + 1)) {
        const {end, closed} = quotedPathEnd(value, index + 1, char);
        parts.push(value.slice(retained, index + 1), '[redacted-path]');
        index = closed ? end + 1 : end;
        retained = end;
      } else if (boundary(value, index) && pathAt(value, index)) {
        const windows = windowsPathAt(value, index);
        // A colon followed by whitespace can belong to an unquoted POSIX name.
        let end = index + 1;
        while (!lineEnd(value[end]) && !(windows && (value[end] === '"' || reasonAt(value, end)))) end++;
        const path = value.slice(index, end);
        parts.push(value.slice(retained, index), '[redacted-path]');
        retained = index + path.trimEnd().length;
        index = end;
      } else {
        index++;
      }
    }
    parts.push(value.slice(retained));
    return parts.join('');
  };
  const clean = (value, limit) => redactPaths(sanitize(value, true))
    .slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
  const tree = panel && readTree(ui, panel, tid + ';ProgressForm;', clean);
  const {action, target, side = 'left'} = task.parameters;
  const entry = target && tree?.rows.get(target.process_id);
  const same = entry && Object.keys(entry.row.target).every(key => target[key] === entry.row.target[key]);
  const allRows = tree ? [...tree.rows.values()] : [];
  const terminal = row => ['completed', 'cancelled', 'failed', 'parent_cancelled', 'parent_failed'].includes(row.state);
  const closedBranch = id => allRows
    .filter(({row}) => row.target.process_id === id || row.target.process_id.startsWith(id + '.'))
    .every(({row}) => terminal(row) && !row.loading && (row.loaded === true || row.leaf));
  const bindControl = (proof, element, targets, anchors = []) => {
    if (!ticket || ticket.verifyOwner) return proof;
    if (!proof.point) return null;
    const {held, previous} = ticket;
    const views = tree.grids.map(native);
    const store = views[0].getStore();
    const root = store.getRoot?.() ?? store.getRootNode?.();
    const ownerRefs = [...sessionRefs, ...panelRefs, ...tree.grids, ...views, store, root, root.data];
    const rootId = id => id.split('.')[0];
    const targetIds = new Set(targets.map(value => value.process_id));
    const entries = task.parameters.action === 'cancel_all'
      ? allRows.filter(({row}) => targetIds.has(rootId(row.target.process_id)))
      : targets.map(value => tree.rows.get(value.process_id));
    const targetRefs = entries.flatMap(({record, row}) => {
      const run = tree.rows.get(rootId(row.target.process_id)).record;
      return [record, record.data, record.data.ModelNode, record.parentNode, run, run.data];
    });
    const {x, y} = proof.point;
    const rect = element.getBoundingClientRect();
    const geometry = [rect.x, rect.y, rect.width, rect.height, innerWidth, innerHeight];
    const hit = document.elementFromPoint(x, y);
    need(geometry.every(Number.isFinite) && rect.width > 0 && rect.height > 0
      && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight && element.contains(hit), 'Processes control is covered or clipped');
    const controlRefs = [element, element.parentElement, hit, ...anchors, ...[element, ...anchors].map(native)];
    // Row tables can repaint independently of a menu, header or confirmation button.
    if (step === 'row' || step === 'open_menu') {
      controlRefs.push(...entries.flatMap(({locked, normal}) => [locked, normal]));
    }
    const bindings = JSON.stringify(entries.map(({row}) => row.target));
    for (const prior of [previous, held]) {
      if (!prior) continue;
      need(sameRefs(prior.ownerRefs, ownerRefs), 'Processes owner changed');
      // Opening the question may repaint the UI. An affirmative answer still
      // needs the same native process tree, independently of that repaint.
      const sameDialog = step === 'confirm' && Boolean(prior.proof.question);
      if (prior === held || sameDialog || step !== 'confirm' || (task.parameters.answer === 'yes' && !proof.changed)) {
        need(prior.bindings === bindings && sameRefs(prior.targetRefs, targetRefs), 'Processes targets changed');
      }
      if (sameDialog) need(sameRefs(prior.controlRefs, controlRefs), 'Processes control changed');
    }
    if (held) need(sameRefs(held.controlRefs, controlRefs)
      && sameRefs(held.geometry, geometry) && JSON.stringify(held.proof) === JSON.stringify(proof), 'Processes control changed');
    return {proof, ownerRefs, targetRefs, controlRefs, geometry, bindings};
  };
  const output = () => {
    const index = entry ? allRows.indexOf(entry) : 0;
    const pageSize = 6;
    const offset = task.parameters.offset ?? Math.floor(Math.max(index, 0) / pageSize) * pageSize;
    return {panel: {visible: Boolean(panel), tid, docked: tid === 'MF;ConsoleForm',
    focused: Boolean(panel?.contains(document.activeElement)), menu_open: Boolean(menu),
    tree_ready: Boolean(tree), companion_tid: companionTid,
    package_field_focused: packageFieldFocused,
    processes_tab_visible: Boolean(inside(panel, tid + ';tabProgressConfig') || inside(panel, tid + ';tabProgress')),
    error_tab_visible: Boolean(inside(panel, tid + ';tabErrorConfig')),
    toolbar_visible: Boolean(toggle()), focus_tid: visible(document.activeElement)
      ? clean(document.activeElement.getAttribute('data-tid') ?? '', 240) : null,
    active_tab_tid: clean(main.Items?.Workspace?.getActiveTab?.()?.tab?.el?.dom?.getAttribute('data-tid') ?? '', 160),
    login_form: Boolean(one(exact('LoginForm'))), locked: Boolean(one(exact('LockForm')))},
    tree: tree && {store_count: tree.count, loaded_count: tree.rows.size, root_record_id: tree.rootId, columns: tree.columns, scroll: tree.scroll,
      offset, next_offset: offset + pageSize < tree.rows.size ? offset + pageSize : null,
      branch_loading: allRows.some(({row}) => row.loading || (!row.leaf && row.loaded !== true)),
      rows: allRows.slice(offset, offset + pageSize).map(entry => entry.row)}};
  };
  const scope = {panel, tid, tree, entry, same, menu, allRows, clean, output, prep, main,
    terminal, closedBranch, toastComponent, toastPart, boxPart, isErrorToast, bindControl, blockingMasksOf};
  if (['open_menu', 'scroll', 'command', 'diagnostic_open', 'row'].includes(step) && !data?.verifyOnly && !panel) {
    need(false, 'Processes panel is not open');
  }
  if (step === 'scroll') {
    const overlay = classifyOverlays({prep});
    need(tree && !blockingMasksOf(overlay).length && !overlay.menus.length && overlay.foreignDialogs.every(isErrorToast)
      && Number.isFinite(tree.scroll.right_x)
      && Number.isFinite(tree.scroll.left_x) && Number.isFinite(tree.scroll.right_max_x)
      && typeof tree.scroller?.scrollTo === 'function', 'Processes horizontal scroll unavailable');
    const proof = {tid, grids: tree.grids.map(grid => grid.id), ...tree.scroll};
    if (!data) return proof;
    if (JSON.stringify(data) !== JSON.stringify(proof)) return false;
    tree.scroller.scrollTo(Math.min(task.parameters.scroll_x, proof.right_max_x), null, false);
    return true;
  }
  if (step === 'scroll_settled') {
    if (!tree || tid !== data.tid || tree.scroll.left_x !== data.left_x || tree.scroll.right_x !== data.right_x) return null;
    const container = all('.x-grid-item-container', tree.right)[0]
      ?? allRows.find(({normal}) => normal)?.normal?.parentElement;
    // ExtJS disables pointer events on the row container until scrollend.
    if (tree.scroller?.isScrolling === true || (container && (container.style?.pointerEvents === 'none'
      || computedPointerEvents(container) === 'none'))) return null;
  }
  if (step === 'snapshot' || step === 'scroll_settled') {
    return {...output(), diagnostics: diagnostics(ui, task, scope, 'diagnostics')};
  }
  if (['diagnostic', 'diagnostic_open', 'diagnostic_closed', 'copy_diagnostic', 'error_source', 'node_result', 'clear_navigation'].includes(step)) {
    return diagnostics(ui, task, scope, step, data);
  }
  if (step !== 'row' && step !== 'row_result') {
    return commands(ui, task, scope, step, data);
  }
  const cancelResult = step === 'row_result' && action === 'cancel';
  need(same && !entry.row.deleted && (cancelResult || entry.row.rendered), 'Target process is unavailable or changed');
  const overlay = classifyOverlays({prep});
  const allowsErrorToast = ['select', 'expand', 'collapse'].includes(action);
  need(!blockingMasksOf(overlay).length && !overlay.menus.length
    && overlay.foreignDialogs.every(el => allowsErrorToast && isErrorToast(el)), 'Another Studio dialog or menu is open');
  if (cancelResult) {
    const verified = entry.row.state === 'cancelled' && closedBranch(target.process_id);
    return {verified, output: verified ? output() : null};
  }
  if (action === 'cancel') {
    const canCancel = entry.row.can_cancel && target.start_time && target.run_start_time
      && ['running', 'not_responding'].includes(entry.row.state);
    const proof = {tid, target: entry.row.target, point: canCancel ? hitPoint(entry.stop) : null,
      grids: tree.grids.map(grid => grid.id)};
    const column = inside(panel, tid + ';ProgressForm;colActionStop');
    return bindControl(proof, entry.stop, [entry.row.target], column ? [column] : []);
  }
  const descendants = allRows.filter(({row}) => row.target.process_id.startsWith(target.process_id + '.'));
  const expectedExpansion = action === 'expand';
  const rowEl = action === 'select' ? null : one(all('tr.x-grid-row', entry.locked), 'process tree row') ?? entry.locked;
  const verified = action === 'select'
    ? entry.row.selected && (side === 'right' ? entry.row.focused_right : entry.row.focused_left)
    : entry.row.expanded === expectedExpansion
      && rowEl.classList.contains('x-grid-tree-node-expanded') === expectedExpansion
      && (expectedExpansion
        ? entry.row.loaded === true && !entry.row.loading && (!descendants.length
          || descendants.some(({row}) => row.parent_id === target.process_id && row.rendered))
        : descendants.every(({row}) => !row.rendered_left && !row.rendered_right));
  if (step === 'row_result') return {verified, output: verified ? output() : null};
  const element = action !== 'select' ? entry.expander : side === 'left' ? entry.number
    : entry.safeRightCells.find(cell => hitPoint(cell));
  return {tid, target: entry.row.target, verified, point: hitPoint(element),
    grids: tree.grids.map(grid => grid.id)};
}
