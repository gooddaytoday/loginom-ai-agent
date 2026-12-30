export function processesCommands(ui, task, scope, step, data) {
  const {need, one, all, exact, inside, text, native, hitPoint, classifyOverlays} = ui;
  const {panel, tid, tree, entry, same, menu, allRows, clean, output, prep, terminal, closedBranch,
    boxPart, isErrorToast, bindControl, blockingMasksOf} = scope;
  const {action, target, side = 'left', via, answer, show_completed} = task.parameters;
  const item = name => inside(menu, 'mnContextMenu;mni' + name);
  const items = ['Cancel', 'CancelAllProcesses', 'Delete', 'ClearTerminatedProcesses',
    'ShowNodeToProcess', 'ShowErrorDetails', 'ShowCompletedProcesses'];
  const checked = () => {
    const filter = item('ShowCompletedProcesses');
    const on = filter?.classList.contains('x-menu-item-checked');
    const off = filter?.classList.contains('x-menu-item-unchecked');
    return on !== off ? on === true : null;
  };
  const enabled = el => Boolean(el && !el.disabled && native(el)?.disabled !== true
    && !el.closest('.x-menu-item-disabled,.x-item-disabled,[aria-disabled="true"]'));
  const allowsErrorToast = action === 'set_history' || action === 'menu'
    || (action === 'error' || action === 'show_node') && via === 'menu';
  const dialogsAllowed = ({foreignDialogs}) => foreignDialogs.every(el => allowsErrorToast && isErrorToast(el));
  const ready = (expectedMenu = null, expectedModal = null) => {
    const overlays = classifyOverlays({prep, expectedModal});
    return dialogsAllowed(overlays)
      && !blockingMasksOf(overlays).length
      && overlays.menus.every(el => el === expectedMenu);
  };
  const binding = value => value.row.target;
  const sameTarget = (current, value) => current && Object.keys(value).every(key => binding(current)[key] === value[key]);
  const active = row => ['running', 'not_responding'].includes(row.state);
  const roots = allRows.filter(({row}) => row.parent_id === null && !row.deleted);
  const cancellable = ({row}) => row.can_cancel && active(row) && row.target.start_time;
  const deletable = ({row}) => row.can_delete && terminal(row) && row.target.start_time;
  const stopping = action === 'cancel_all';
  const bulk = stopping || action === 'clear';
  const eligible = () => roots.filter(candidate => candidate.row.visible_in_model !== false && (stopping
    ? active(candidate.row) && candidate.row.target.start_time
    : deletable(candidate) && closedBranch(candidate.row.target.process_id))).map(binding);
  const point = el => ({tid, grids: tree?.grids.map(grid => grid.id), point: hitPoint(el)});

  if (step === 'menu_dismissed') return ready() && !menu;
  if (step === 'dismiss_menu') return Boolean(menu && ready(menu));
  if (step === 'result') {
    if (!tree || !ready() || menu || tree.rootId !== data.rootId || tid !== data.tid) return null;
    const current = value => tree.rows.get(value.process_id);
    const removed = value => !current(value) || sameTarget(current(value), value) && current(value).row.deleted;
    const stillThere = value => sameTarget(current(value), value) && !current(value).row.deleted;
    const verified = bulk && answer === 'no' ? data.eligible.every(value => stillThere(value)
      && (!stopping || current(value).row.state !== 'cancelled'))
      : stopping ? data.eligible.every(value => stillThere(value) && terminal(current(value).row)
        && closedBranch(value.process_id))
        : action === 'clear' || action === 'delete' ? data.eligible.every(removed)
          && data.survivors.every(stillThere)
          : data.eligible.every(value => stillThere(value) && current(value).row.state === 'cancelled'
            && closedBranch(value.process_id));
    if (!verified) return null;
    return {...output(), command: {outcomes: data.eligible.slice(0, 6).map(value => ({
      target: value, state: removed(value) ? 'removed' : current(value).row.state,
    }))}};

  }
  if (step === 'open_menu') {
    if (!tree && !data?.verifyOnly) return null;
    const overlays = classifyOverlays({prep});
    need(!menu && !overlays.menus.length && dialogsAllowed(overlays), 'A foreign overlay is open');
    const masks = blockingMasksOf(overlays);
    if (data?.verifyOnly && (!tree || masks.length)) return null;
    need(!masks.length, 'A foreign overlay is open');
    need(!target || data?.after === true || (same && entry.row.rendered), 'The process target changed');
    const candidate = same && entry.row.rendered ? entry : allRows.find(({row}) => row.rendered && !row.deleted);
    const grid = side === 'right' ? tree.right : tree.left;
    const cell = side === 'right' ? candidate?.safeRightCells.find(element => hitPoint(element)) : candidate?.number;
    // A blank menu is only opened over the empty grid, never over an unbound row.
    if (data?.verifyOnly && !candidate && tree.count !== 0) return null;
    need(candidate || tree.count === 0, 'No rendered process row is available for the context menu');
    const control = candidate ? cell : grid;
    const proof = {...point(control), selected: candidate ? binding(candidate) : null,
      ...(data?.verifyOnly && {count: tree.count})};
    return bindControl(proof, control, stopping ? eligible() : same ? [binding(entry)] : []);
  }
  if (!tree) return null;
  if (step === 'menu') {
    if (!menu || !ready(menu)) return null;
    const selected = data?.selected;
    const selectedEntry = selected && tree.rows.get(selected.process_id);
    if (selected ? !sameTarget(selectedEntry, selected) || !selectedEntry.row.selected
      : allRows.some(({row}) => row.selected_left || row.selected_right)) return null;
    const controls = items.map(name => ({name, enabled: enabled(item(name)), label: clean(text(item(name)), 100)}));
    return {selected, show_completed: checked(), controls};
  }

  if (step === 'confirm') {
    const question = stopping ? 'Отменить выполнение всех процессов?' : 'Очистить описания завершенных процессов?';
    const overlays = classifyOverlays({prep});
    if (overlays.dialogs.length !== 1 || menu) return null;
    const box = overlays.dialogs[0];
    const title = text(boxPart(box, 'p.h;p.t'));
    const body = ['cnt;cnt;cmp', 'cnt;cmp', 'cnt;cnt', 'cnt']
      .map(suffix => boxPart(box, suffix)).find(Boolean);
    if (native(box)?.$className !== 'Ext.window.MessageBox' || title !== 'Loginom 7.4.2'
      || text(body) !== question || !ready(null, box)) return null;
    const candidates = eligible();
    // A newly started run must never be picked up by a previously opened bulk question.
    const changed = answer === 'yes' && (data.rootId !== tree.rootId || data.tid !== tid || stopping && !roots.some(cancellable)
      || JSON.stringify(candidates) !== JSON.stringify(data.eligible));
    const safeAnswer = data.reject || changed ? 'no' : answer;
    const response = boxPart(box, 'tlb;' + safeAnswer);
    if (text(response) !== (safeAnswer === 'yes' ? 'Да' : 'Нет')) return null;
    const proof = {...point(response), box: box.id, question, changed};
    return bindControl(proof, response, candidates, [box, body]);
  }

  if (step === 'command') {
    const useMenu = action === 'set_history' || data?.viaMenu === true;
    need(ready(useMenu ? menu : null), 'A foreign overlay is open');
    if (useMenu) need(menu && checked() !== null, 'Processes context menu not verified');
    if (target) need(same && entry.row.rendered && (useMenu ? entry.row.selected : true), 'The process target changed');
    if (action === 'set_history') {
      return {...point(item('ShowCompletedProcesses')), already: checked() === show_completed};
    }
    if (bulk && stopping) need(roots.some(cancellable), 'No active cancellable process root');
    if (bulk && !stopping) {
      // The clear command acts on all completed groups, including off-screen groups.
      need(roots.every(({row}) => !row.can_delete || !terminal(row) || closedBranch(row.target.process_id)),
        'Completed process descendants are not loaded');
      if (useMenu) need(checked() === true, 'Completed process history is hidden');
    }
    const candidate = bulk ? eligible() : action === 'delete' && entry.row.parent_id === null
      && deletable(entry) && closedBranch(target.process_id) ? [binding(entry)]
      : action === 'cancel' && cancellable(entry) && target.run_start_time ? [binding(entry)] : [];
    need(candidate.length > 0, 'There is no eligible process group or target');
    const survivors = roots.filter(root => !candidate.some(value => value.process_id === root.row.target.process_id))
      .filter(root => root.row.rendered && (useMenu && checked() === true || !terminal(root.row))).map(binding);
    let button, col;
    if (bulk && via === 'header') {
      col = one(exact(tid + ';ProgressForm;colAction' + (stopping ? 'Stop' : 'Delete'), panel));
      const css = stopping ? '.bg-icon-stop_all-before' : '.bg-icon-delete_all-before';
      button = col?.matches(css) ? col : col && one(all(css, col));
    } else if (bulk) {
      button = item(stopping ? 'CancelAllProcesses' : 'ClearTerminatedProcesses');
    } else if (!useMenu) {
      button = action === 'delete' ? entry.remove : entry.stop;
    } else {
      button = item(action === 'delete' ? 'Delete' : 'Cancel');
    }
    const proof = {...point(button), rootId: tree.rootId, eligible: candidate, survivors};
    return bindControl(proof, button, candidate, useMenu ? [menu] : col ? [col] : []);
  }
  return null;
}
