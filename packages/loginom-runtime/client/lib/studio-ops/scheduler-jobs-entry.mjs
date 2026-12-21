export async function schedulerEntry(ui, {stage, task, prep, prepared, card, app, sourceForm, messageBoxTid, dismissOk, schedulerOverlays}) {
  const {need, all, one, native, visible, hitPoint, text} = ui;
  const {entry_source: source, command, node_guid, node_name} = task.parameters;
  const tab = card.tab.el.dom;
  const guid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
  const point = el => {
    const target = hitPoint(el);
    need(target, 'The scheduler entry control is obscured');
    return target;
  };
  if (stage === 'begin') {
    need(!schedulerOverlays().hasBlockingOverlay, 'Studio is busy before scheduler entry');
    prep.schedulerJobs = {operationId: task.operationId, sourceTab: tab, sourceCard: card, sourceForm};
    return true;
  }
  const state = prep.schedulerJobs;
  need(state?.operationId === task.operationId, 'The scheduler entry lost its owner');
  const modal = one(ui.exact('MF;ModalWindow_JobEditor'), 'scheduler editor');
  const overlays = schedulerOverlays(modal, modal);
  const toastMessages = () => overlays.infoToasts.flatMap(toast => {
    const rootTid = toast.getAttribute('data-tid');
    if (rootTid === null) {
      return all('[data-tid]', toast).filter(el => /^toast(?:-\d+)?;cnt;cnt;cmp$/.test(el.getAttribute('data-tid')));
    }
    if (!/^toast(?:-\d+)?$/.test(rootTid)) return [];
    return ui.exact(rootTid + ';cnt;cnt;cmp', toast);
  });
  if (stage === 'outcome') {
    need(state.entryClicked, 'The add-task command was not invoked');
    if (overlays.menus.length) return null;
    if (modal) {
      need(!overlays.foreignDialogs.length, 'Another dialog appeared over the scheduler editor');
      return overlays.blockingMasks.length ? null : {opened: true};
    }
    const draftText = /^Перед добавлением задачи необходимо сохранить пакет/;
    const permissionText = /отсутствуют права на пакетное выполнение/i;
    if (overlays.dialogs.length) {
      const box = one(overlays.dialogs, 'scheduler add refusal');
      const dialogTid = messageBoxTid(box);
      need(dialogTid, 'Unknown dialog after scheduler entry');
      const draft = task.packagePath == null && source === 'package_tree' &&
        (box.classList.contains('x-message-box-warning') || all('.x-message-box-warning', box).length > 0);
      const message = dismissOk(box, dialogTid, null, value => draft ? draftText.test(value) :
        permissionText.test(value));
      state.entryRefusal = {box};
      return {draft, message};
    }
    if (overlays.blockingMasks.length) return null;
    if (task.packagePath == null && source === 'canvas_node' &&
        toastMessages().some(el => state.toasts.get(el) !== text(el) && draftText.test(text(el))))
      return {draft: true, message: 'Studio requires the draft package to be saved before adding a task.'};
    // E8026 gives no user-visible result from the Navigator command.
    if (source === 'package_tree' && task.packagePath && Date.now() >= state.entryClicked + 1000 &&
        !overlays.infoToasts.some(el => !state.infoToasts.includes(el)))
      return {draft: false, message: 'The Navigator command did not open a task editor.'};
    return null;
  }

  if (stage === 'scheduler' || stage === 'source') {
    const target = stage === 'source' ? state.sourceTab : state.schedulerTab;
    if (stage === 'scheduler' && (modal || overlays.hasBlockingOverlay)) return null;
    need(!modal && !overlays.hasBlockingOverlay, 'Studio is busy before switching tabs');
    if (tab === target) return {};
    return {point: point(target ?? ui.control(document.body, 'MF;cntMain;tlbMainToolbar;btnScheduler'))};
  }
  if (stage === 'target' && tab === state.schedulerTab && tab !== state.sourceTab) return null;
  const checkingEditor = stage === 'check_node';
  need(tab === state.sourceTab || checkingEditor && modal && state.modal === modal && tab === state.schedulerTab,
    'The contextual scheduler source tab changed');
  const menu = one(overlays.menus, 'scheduler entry menu');
  const expectedDialogs = checkingEditor ? modal && state.modal === modal && !overlays.foreignDialogs.length :
    !overlays.dialogs.length;
  need(expectedDialogs && !overlays.blockingMasks.length &&
    (stage === 'menu' || !menu), 'Studio is busy before opening the add-task menu');
  if (stage === 'menu' && !menu) return null;

  const pkg = prepared.packageNode;
  const bySuffix = (root, suffix) => one(all('[data-tid]', root).filter(el =>
    el.getAttribute('data-tid').endsWith(';' + suffix)), suffix);
  const sourceCard = checkingEditor ? state.sourceCard : card;
  const model = sourceCard?.Controller?.FController;
  const rowOf = (grid, record) => {
    const view = grid?.getView?.() ?? grid;
    const row = view?.getNode?.(record);
    return visible(row) && view.getRecord(row) === record ? row : null;
  };
  let target;
  let record;
  let grid;
  let graph;
  let canvasNode;
  let canvasPoint;
  let nodeName;
  let itemTid = 'mn;btnAddSchedulerJob';
  if (source === 'storage') {
    need(task.packagePath && model?.constructor?.name === 'FileStorageForm', 'Open the prepared package folder in Files');
    const directory = task.packagePath.slice(0, task.packagePath.lastIndexOf('/') + 1);
    const file = task.packagePath.slice(directory.length);
    need(model.FFileSenderManager?.CurrentDirectory === directory, 'The Files folder differs from the prepared package folder');
    const root = model.FView?.el?.dom;
    need(root, 'The Files view is unavailable');
    grid = native(bySuffix(root, 'FileStorageForm;pnlFileStorage;tbl'));
    target = bySuffix(root, 'FileStorageForm;colName_' + file);
    const view = grid?.getView?.() ?? grid;
    record = view?.getRecord?.(target?.closest('.x-grid-item'));
    need(record?.data?.FilePath === task.packagePath && record.data.FileName === file &&
      rowOf(grid, record)?.contains(target), 'The visible file row differs from the prepared package');
  }
  if (source === 'packages_list') {
    const root = model?.FView?.el?.dom ?? card.el?.dom;
    need(root, 'Open the Packages list');
    grid = native(bySuffix(root, 'PackagesListForm;grdPackagesList'));
    const {complete, items} = ui.readCompleteStoreRows(grid?.getStore?.());
    need(complete, 'The open packages list is incomplete');
    const path = task.packagePath ?? '';
    record = one(items.filter(({data}) => data.Path === path &&
      (data.PackageNode === pkg || (path !== '' && !data.PackageNode))), 'prepared package row');
    target = rowOf(grid, record);
  }
  if (source === 'package_tree') {
    const tree = one(all('[data-tid]').filter(el => el.getAttribute('data-tid').endsWith(';MapTreeForm;tree')), 'Navigator tree');
    if (!tree && stage === 'target') {
      if (!state.navigatorOpened) {
        const toggle = ui.control(document.body, 'MF;cntMain;tlbMainToolbar;btnNavigator');
        point(toggle);
        state.navigatorOpened = true;
        toggle.click();
      }
      return null;
    }
    need(tree, 'The Navigator tree is unavailable');
    grid = native(tree);
    const view = grid?.getView?.() ?? grid;
    const candidates = all('[data-tid]', tree).filter(el => /(?:^|;)MapTreeForm;colNavigation_Сервер>Пакеты>.+;TreeText$/
      .test(el.getAttribute('data-tid')));
    const matches = [];
    for (const el of candidates) {
      const row = el.closest('.x-grid-item');
      const entry = view?.getRecord?.(row);
      let node = entry?.data?.node;
      const sourceNode = node;
      for (let depth = 0; node && node !== pkg && depth < 32; depth++) node = node.ParentNode;
      if (node !== pkg || rowOf(grid, entry) !== row) continue;
      if (node_guid) {
        const modelNode = await sourceNode?.ModelNode;
        const nodeGuid = (await modelNode?.GlobalNodeID) ?? sourceNode?.FModelNode?.GlobalNodeID ??
          (await sourceNode?.Guid) ?? sourceNode?.FGuid;
        if (guid(nodeGuid) !== guid(node_guid)) continue;
      } else if (sourceNode !== pkg) continue;
      matches.push(el);
    }
    target = one(matches, 'prepared Navigator target');
    record = target && view.getRecord(target.closest('.x-grid-item'));
    if (node_guid) {
      if (command === 'create') {
        const sourceNode = record?.data?.node;
        const modelNode = await sourceNode?.ModelNode;
        nodeName = (await modelNode?.Name) ?? (await sourceNode?.FModelNode?.Name) ?? (await sourceNode?.Name);
      }
      itemTid = 'mn;btnAddSchedulerJobByNode';
    }
  }
  if (source === 'canvas_node') {
    if (checkingEditor) {
      need(sourceCard?.tab?.el?.dom === prepared.tab && model instanceof app.ModelForm,
        'The contextual scheduler source card changed');
      const workflow = prepared.nodeTargetWorkflowNode ?? prepared.stepWorkflowNode;
      let active = sourceCard.Controller.Node?.data?.node;
      for (let depth = 0; active && active !== workflow && depth < 32; depth++) active = active.ParentNode;
      need(workflow && active === workflow, 'The contextual scheduler source workflow changed');
    } else {
      ui.requireSession({writable: false, allowNested: true});
    }
    const diagram = model instanceof app.ModelForm && model.FDiagram;
    graph = diagram?.FmxGraph;
    const canvas = graph?.container;
    const nodes = diagram?.FNodes?.FCollection;
    need(Array.isArray(nodes) && (checkingEditor ||
      visible(canvas) && canvas.getAttribute('data-tid').endsWith(';ModelForm;cmpDiagram')), 'The prepared canvas is unavailable');
    const node = one(nodes.filter(node => guid(node.FGuid) === guid(node_guid)), 'prepared canvas node');
    canvasNode = node;
    if (command === 'create') nodeName = await node?.data?.Name;
    if (checkingEditor) {
      need(node, 'The prepared canvas node is unavailable');
      return typeof nodeName === 'string' && nodeName === node_name ? {} : {nodeNameMismatch: true};
    }
    if (stage === 'target' && graph?.getSelectionCells?.()?.length) graph.clearSelection();
    const shape = node && graph.view?.getState?.(node.FCell)?.shape?.node;
    need(visible(shape) && canvas.contains(shape), 'The exact canvas node is not rendered');
    target = shape.matches('rect') ? shape : one(all('rect', shape), 'canvas node body');
    const form = model?.FView?.el?.dom ?? card.el?.dom?.querySelector?.('[data-tid$=";ModelForm"]');
    canvasPoint = () => {
      need(visible(target) && canvas.contains(shape), 'The scheduler entry control is obscured');
      const rect = target.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      need(hit &&
        !hit.closest('.x-mask,.x-mask-msg,.x-window,.bg-dialog,.x-message-box,.x-menu,[role="dialog"],[role="alertdialog"],[role="menu"]'),
      'The scheduler entry control is obscured');
      if (hit === form) return null;
      need(canvas.contains(hit), 'The scheduler entry control is obscured');
      const shapeTid = shape.getAttribute('data-tid');
      const hitTid = hit.closest('[data-tid]')?.getAttribute('data-tid');
      if (shape.contains(hit) || shapeTid &&
          (hitTid === shapeTid + ';NodesControls' || hitTid === shapeTid + ';Vertex')) return {x, y};
      const svg = hit.closest('svg');
      need(svg && canvas.contains(svg) && !hitTid?.includes(';Graph;'), 'The scheduler entry control is obscured');
      const canvasRect = canvas.getBoundingClientRect();
      const hitCell = graph.getCellAt?.(
        x - canvasRect.x + (canvas.scrollLeft ?? 0), y - canvasRect.y + (canvas.scrollTop ?? 0),
      );
      need(hitCell && (hitCell === node.FCell || hitCell.parent === node.FCell), 'The scheduler entry control is obscured');
      return {x, y};
    };
    itemTid = 'mn;mniAddSchedulerJobByNode';
  }

  const viewBacked = source === 'package_tree' || source === 'storage';
  const store = grid?.getStore?.() ?? (viewBacked ? grid?.ownerGrid?.getStore?.() : null);
  need(visible(target) && (!grid || store?.isLoading?.() === false), 'The contextual scheduler target is unavailable');
  if (command === 'create' && node_guid && (typeof nodeName !== 'string' || nodeName !== node_name))
    return {nodeNameMismatch: true};
  if (checkingEditor) return {};
  const selection = grid?.getSelectionModel?.() ??
    (viewBacked ? grid?.ownerGrid?.getSelectionModel?.() : null);
  if (stage === 'target') {
    if (grid) {
      need(selection && record, 'Cannot select the contextual scheduler target');
      selection.select(record, false);
    }
    const pt = canvasPoint ? canvasPoint() : point(target);
    if (!pt) return null;
    state.target = target;
    state.record = record;
    if (source === 'canvas_node') {
      state.node = canvasNode;
      state.cell = canvasNode.FCell;
    }
    return {point: pt};
  }
  const cells = graph?.getSelectionCells?.() ?? [];
  const selectionMatches = source === 'canvas_node' ?
    state.node === canvasNode && state.cell === canvasNode.FCell &&
      (!cells.length || cells.length === 1 && cells[0] === canvasNode.FCell) :
    state.target === target && state.record === record &&
      selection?.getSelection?.().length === 1 && selection.getSelection()[0] === record;
  need(selectionMatches, 'The contextual selection changed before opening the scheduler editor');
  state.contextEditor = true;
  const item = ui.inside(menu, itemTid);
  if (!item && source === 'packages_list' && task.packagePath == null) return {missingDraft: true};
  need(item, 'Add task is unavailable in this contextual menu');
  point(ui.control(menu, itemTid));
  state.opening = true;
  state.infoToasts = overlays.infoToasts;
  state.toasts = new Map(toastMessages().map(el => [el, text(el)]));
  state.entryClicked = Date.now();
  item.click();
  return {invoked: true};
}
