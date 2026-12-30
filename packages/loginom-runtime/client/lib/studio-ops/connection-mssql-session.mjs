export function bindMsSql(task, runtime, bindWizard, bindList, guid, safeText, safeAddress, spec) {
  const ui = runtime(task), ext = globalThis.bg.ext;
  const original = ui.requireSession();
  const { card, prefix, workflow, pkg, prep } = original;
  const module = workflow.ParentNode, connections = module?.FConnectionsNode;
  ui.need(connections && module.ParentNode === pkg && module.FWorkflowNode === workflow &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const listArgs = { ...task, parameters: { ...task.parameters, provider_name: 'MS SQL' } };
  const list = bindList(listArgs, runtime, guid, () => true, { label: 'Title', group: 'Group', path: 'ConnectionPath' });
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm';
  const F = W + ';MsSQLUniDACDBConnectionWizard';
  const vendorTid = C + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>MS_SQL;TreeText';
  const id = async model => guid(await model?.Guid) ?? guid(await model?.FConnectionNode?.Guid);
  const exact = (tid, root = document) => ui.inside(root, tid);
  const control = (el, cmp = ui.native(el)) => {
    if (!ui.visible(el) || el.disabled || el.readOnly || cmp?.disabled || cmp?.readOnly ||
      el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) return null;
    const tid = el.getAttribute('data-tid');
    return el.id ? '#' + CSS.escape(el.id) + ':visible' : tid && exact(tid) === el
      ? '[data-tid=' + JSON.stringify(tid) + ']:visible' : null;
  };
  const wizard = bindWizard(ui, task, spec, W, F, exact, control, safeText, value => safeAddress(value, safeText));
  const statuses = ['untested', 'on', 'off', 'error'];
  const packageFile = pkg.PackageFileName;
  let target, submission, dragBaseline;

  const dispatch = async (command, value) => {
    const controller = card.Controller, node = controller?.Node?.data?.node, view = controller?.FController;
    const parent = node?.ParentNode;
    const where = node === workflow ? 'scenario' : node === module ? 'module' : node === connections ? 'list' : 'wizard';
    if (where === 'wizard') {
      ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
        globalThis.bg.app === original.app && original.app.Version === task.build &&
        globalThis.__loginomDockPreparationV1 === prep && prep.document === document && prep.id === task.documentId &&
        prep.receipts.get(task.sourceOperation) === original.prepare && !prep.stepActivation &&
        !prep.connectionGuard?.get(task.sessionId)?.pending &&
        ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
        original.main.Items.Workspace.getActiveTab() === card && ui.visible(original.tab) &&
        card.tab?.el?.dom === original.tab && original.tab.classList.contains('x-tab-active') &&
        original.pkg.ReadOnly === false && pkg.PackageFileName === packageFile &&
        original.main.FMapTree.FServerConnection === original.conn && original.main.FReconnecting !== true &&
        original.conn.Connected === true && original.conn.UserName === task.account &&
        original.conn.Session === original.owner.nativeSession && original.conn.FRemoteSession === original.owner.remote &&
        original.conn.FSession === original.owner.local, 'The original Studio session is unavailable');
    } else await list('at', where);
    const wizardId = where === 'wizard' && parent?.ParentNode === connections &&
      view?.FModelNode === parent.FConnectionNode && await id(parent);
    const ownedDrag = submission?.type === 'drag' && wizardId && dragBaseline && !dragBaseline.has(wizardId);
    const root = wizardId && (wizardId === target || ownedDrag) && exact(W);
    const pane = root && exact(F, root);
    const sameView = () => controller === card.Controller && controller.Node?.data?.node === node && controller.FController === view;
    if (!sameView() || where === 'wizard' && !pane) return null;
    if (command === 'at') return where === value;

    const overlays = ui.classifyOverlays({ ownedWizard: root, expectedModal: root || null });
    const quiet = !overlays.hasBlockingOverlay && !globalThis.Ext?.Ajax?.isLoading?.();
    if (command === 'quietMsSql') return quiet;
    if (command === 'wizardId' && pane && quiet && ownedDrag) {
      target = wizardId;
      return wizardId;
    }
    if (command === 'armMsSql' && quiet) {
      const type = value?.type ?? value;
      if (type === 'config' && (where !== 'list' || !await list('selectedCard') || !sameView() ||
        (await dispatch('mssqlCard'))?.active !== value.active)) return null;
      if (type === 'drag') {
        if (where !== 'list' || !await list('prepareCreate') || !sameView()) return null;
        const source = ext.GetStoreSource(view.Store), rows = source.getRange();
        const ids = await Promise.all(rows.map(({ data }) => id(data.Data)));
        if (!sameView() || source !== ext.GetStoreSource(view.Store) || rows.length !== source.getCount() ||
          !source.getRange().every((record, index) => record === rows[index]) || ids.some(id => !id) ||
          new Set(ids).size !== rows.length || ui.classifyOverlays().hasBlockingOverlay) return null;
        dragBaseline = new Set(ids);
      }
      submission = { type, normal: globalThis.Ext?.Msg?.cfg,
        error: ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox?.cfg };
      return true;
    }
    const errorBox = ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
    if (['testResult', 'modalControl'].includes(command) || root) {
      return wizard(command, value, { root, pane, quiet, submission, errorBox, prep, backdrop: view?.FView?.el?.dom });
    }
    if (where === 'list' && quiet && ['msSqlProvider', 'dragPoints'].includes(command)) {
      if (!await list('provider', 'MS SQL') || !sameView()) return null;
      const vendor = exact(vendorTid, view.FView.el.dom);
      if (command === 'msSqlProvider') return control(vendor);
      const drop = exact(C + ';cntTile;ListView', view.FView.el.dom);
      const from = ui.hitPoint(vendor), to = ui.hitPoint(drop);
      return from && to && { from, to };
    }
    if (where === 'list' && ['mssqlCard', 'bindMsSql', 'boundButton', 'appliedRow'].includes(command)) {
      if (!quiet || !await list('inventory') || !sameView()) return null;
      const source = ext.GetStoreSource(view.Store), rows = source.getRange();
      const wanted = command === 'bindMsSql' ? value : target;
      const ids = await Promise.all(rows.map(({ data }) => id(data.Data)));
      if (!sameView() || source !== ext.GetStoreSource(view.Store) || rows.length !== source.getCount() ||
        !source.getRange().every((record, index) => record === rows[index]) || ui.classifyOverlays().hasBlockingOverlay) return null;
      const record = rows[ids.indexOf(wanted)];
      if (!record || record.data.IconCls !== spec.icon) throw Error('MSSQL_PROVIDER_MISMATCH');
      if (command === 'bindMsSql') { target = wanted; return true; }
      const code = record.data.ConnectionStatus;
      if (command === 'mssqlCard') return {
        connection_id: wanted, status: statuses[code], active: code === 1,
        address_matches: record.data.ConnectionPath === task.parameters.expected_address,
      };
      if (command === 'appliedRow') {
        const [path, title, mode] = value;
        return record.data.ConnectionPath === path && record.data.Title === title &&
          record.data.GeneratedTitle === (mode === 'auto') && code !== 1;
      }
      if (['btnTestConnection', 'btnConnect'].includes(value) &&
        (code === 1 || record.data.ConnectionPath !== task.parameters.expected_address)) return null;
      const selection = ext.GetSelectedGridRecords(view.ListView);
      if (selection?.length !== 1 || selection[0] !== record) return null;
      return control(exact(C + ';tbrActions;' + value, view.FView.el.dom));
    }
    return list(command, value);
  };
  return dispatch;
}
