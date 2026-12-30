export async function inspectClickHouseVisibility(page, task, runtime, poll, _evaluate, bind, receipt, guid) {
  const { action, document_id, workflow_id, connection_id } = task.parameters;
  let handle, visibility, cleanupComplete = false;
  const read = command => handle.evaluate((dispatch, command) => dispatch(command), command);
  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${guid})`);
    visibility = await poll(page, Math.min(task.deadline - 5000, Date.now() + 15000), () => read('inspect'));
  } catch {
    // Surface and driver errors can contain private palette labels.
  } finally {
    if (handle) {
      try {
        await poll(page, Math.min(task.deadline, Date.now() + 5000), () => read('restore'));
        cleanupComplete = true;
      } catch {
        cleanupComplete = false;
      }
      await handle.dispose().catch(() => {});
    }
  }
  const success = visibility && cleanupComplete;
  return receipt(task, { actionKey: 'connection.clickhouse',
    status: success ? 'SUCCEEDED' : cleanupComplete ? 'NOT_APPLIED' : 'AMBIGUOUS', cleanupComplete,
    output: success ? { action, document_id, workflow_id, connection_id: guid(connection_id), visibility } : {},
    code: success ? null : 'CLICKHOUSE_VISIBILITY_UNCONFIRMED' });
}

export function bindClickHouseVisibility(task, runtime, guid) {
  const ui = runtime(task);
  const checkSession = () => ui.requireSession({ writable: false });
  const { model, prefix } = checkSession();
  const { pnlConnections: tree, pnlConnectionsContainer: section, pnlVendorsAccordeon: accordion } = model.Items ?? {};
  const rootEl = model.FView?.el?.dom, canvas = model.FDiagram?.FmxGraph?.container;
  const form = prefix + ';ModelForm';
  const available = () => checkSession().model === model && rootEl?.contains(canvas) &&
    ui.one(ui.exact(form + ';cmpDiagram', rootEl)) === canvas && !ui.classifyOverlays().hasBlockingOverlay;
  ui.need(tree && section && accordion && available(), 'Prepared scenario palette unavailable');

  const wasCollapsed = Boolean(section.collapsed), accordionWasCollapsed = Boolean(accordion.collapsed);
  const activeSection = section.ownerCt?.getLayout?.()?.getActiveItem?.() ??
    [model.Items.pnlVendorsContainer, model.Items.pnlDerivedVendorsContainer, section].find(pane => pane?.collapsed === false);
  const scroll = tree.getView?.()?.getScrollable?.(), position = scroll?.getPosition?.();
  const expanded = new Set();
  const target = guid(task.parameters.connection_id);
  const palette = () => ui.visible(tree.el?.dom) && rootEl.contains(tree.el.dom) &&
    !section.collapsed && !accordion.collapsed;
  const provider = 'bg-vendor-icon-clickhousedbconnection';

  return async command => {
    if (!available()) return null;
    if (command === 'restore') {
      for (const row of [...expanded].reverse()) if (row.isExpanded()) row.collapse(false);
      if (activeSection?.collapsed) activeSection.expand(false);
      if (wasCollapsed && !section.collapsed) section.collapse(null, false);
      if (accordionWasCollapsed && !accordion.collapsed) accordion.collapse(null, false);
      if (position) scroll.scrollTo(position.x, position.y, false);
      return Boolean(section.collapsed) === wasCollapsed && Boolean(accordion.collapsed) === accordionWasCollapsed &&
        (!activeSection || !activeSection.collapsed) && [...expanded].every(row => !row.isExpanded());
    }
    if (accordion.collapsed) accordion.expand(false);
    if (section.collapsed) section.expand(false);
    if (!palette()) return null;

    const store = tree.getStore?.(), root = store?.getRoot?.();
    const localStore = store?.getProxy?.()?.type === 'memory';
    if (!Array.isArray(root?.childNodes) || store.isLoading?.() || (!localStore && root.isLoaded?.() === false)) return null;
    const rootRecords = [...root.childNodes];
    const queue = rootRecords.map(record => ({ record,
      current: [record.data?.text, record.data?.Title, record.data?.DisplayName].includes('Текущий модуль') }));
    const branches = [[root, rootRecords]];
    const leaves = [];
    for (const item of queue) {
      ui.need(queue.length <= 400, 'Scenario palette capacity exceeded');
      const { record, current } = item;
      if (record.isLoading?.()) return null;
      if (record.isLeaf?.() ?? record.data?.leaf === true) {
        leaves.push(item);
        continue;
      }
      if (record.isExpanded?.() === false) {
        expanded.add(record);
        record.expand(false);
        return null;
      }
      if (!Array.isArray(record.childNodes) || (!localStore && record.isLoaded?.() === false)) return null;
      const children = [...record.childNodes];
      branches.push([record, children]);
      queue.push(...children.map(child => ({ record: child, current })));
    }
    const ids = await Promise.all(leaves.map(async ({ record, current }) => {
      const data = record.data, node = data.modelNode ?? data.node ?? data.Data;
      const id = guid(await node?.Guid) ?? guid(await node?.FConnectionNode?.Guid) ??
        [data.guid, data.Guid, data.FGuid, data.connectionGuid, data.ConnectionGuid, data.id].map(guid).find(Boolean);
      ui.need(id, 'Scenario palette identity unavailable');
      const icon = data.IconCls ?? data.iconCls ?? await node?.IconCls;
      ui.need(id !== target || !icon || icon === provider, 'Expected a ClickHouse palette entry');
      return { id, current };
    }));
    if (!available() || !palette() || tree.getStore() !== store || store.getRoot() !== root ||
        queue.some(({ record }) => record.isLoading?.()) || branches.some(([record, children]) =>
          record.childNodes?.length !== children.length || children.some((child, i) => child !== record.childNodes[i]))) return null;
    return { current_module: ids.some(row => row.current && row.id === target),
      other_module: ids.some(row => !row.current && row.id === target) };
  };
}
