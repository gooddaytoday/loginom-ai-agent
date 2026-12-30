export function bindFirebird(task, runtime, guid, spec) {
  const ui = runtime(task), ext = globalThis.bg.ext;
  const session = ui.requireSession();
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = session;
  const packageFile = pkg.PackageFileName;
  const module = workflow.ParentNode, connections = module?.FConnectionsNode;
  ui.need(connections && module.ParentNode === pkg && module.FWorkflowNode === workflow &&
    session.model?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm';
  const F = W + ';IBUniDACDBConnectionWizard', R = F + ';pedDatabasePath;InterbasePathForm', P = 'DBLoginPromptForm';
  const errorBox = () => ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const pathFields = {
    local: 'rbLocal', remote: 'rbRemote', server: 'txtPathServer', database: 'txtPathTable', protocol: 'cbxPathProtocol',
  };
  const exact = (tid, root = document) => ui.inside(root, tid);
  const tid = el => el?.getAttribute('data-tid');
  const native = ui.native;
  const shown = el => ui.visible(el) && !el.closest('.x-hidden-offsets,.x-hidden-display,[aria-hidden="true"]');
  const blocking = overlays => [overlays.foreignDialogs, overlays.menus, overlays.blockingMasks]
    .some(elements => elements.some(shown));
  const enabled = el => shown(el) && !el.disabled && !native(el)?.disabled &&
    !el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]');
  const selector = (el, caption) => {
    if (!enabled(el) || (caption && ui.text(el) !== caption)) return null;
    return el.id ? '#' + CSS.escape(el.id) : tid(el) && exact(tid(el)) === el ? '[data-tid=' + JSON.stringify(tid(el)) + ']' : null;
  };
  const id = async model => guid(await model?.Guid) ?? guid(await model?.FConnectionNode?.Guid);
  const complete = store => {
    const result = ui.readCompleteStoreRows(store);
    if (result.complete) return result.items;
    // Local Studio stores are filled with add() without a load cycle.
    if (result.reason !== 'store_not_loaded' || store.isLoaded !== undefined || store.complete !== undefined ||
        store.loadCount !== undefined || store.isFiltered?.()) return null;
    const rows = store.getRange?.();
    return Array.isArray(rows) && rows.length === store.getCount?.() && rows.length <= 200 &&
      !(store.getTotalCount?.() > rows.length) ? rows : null;
  };
  const requireOriginalSession = () => ui.need(Date.now() < task.deadline && location.origin === task.origin &&
    location.pathname === task.pathname && globalThis.bg.app === app && app.Version === task.build &&
    globalThis.__loginomDockPreparationV1 === prep && prep.document === document &&
    prep.receipts.get(task.sourceOperation) === prepare && !prep.stepActivation &&
    !prep.connectionGuard?.get(task.sessionId)?.pending &&
    ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
    main.Items.Workspace.getActiveTab() === card && card.tab?.el?.dom === tab &&
    ui.visible(tab) && tab.classList.contains('x-tab-active') && pkg.ReadOnly === false &&
    pkg.PackageFileName === packageFile && main.FReconnecting !== true &&
    main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
    conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
  'The original Studio session is unavailable');
  let target, configurationRecord, submission;

  return async (command, value) => {
    requireOriginalSession();
    const controller = card.Controller, node = controller?.Node?.data?.node, view = controller?.FController;
    const wizardNode = node?.ParentNode, root = view?.FView?.el?.dom;
    const place = node === workflow ? 'scenario' : node === module ? 'module'
      : node === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list'
      : wizardNode?.ParentNode === connections && view?.FModelNode === wizardNode.FConnectionNode &&
        await id(wizardNode) === target ? 'wizard' : null;
    if (!place || card.Controller !== controller || controller.FController !== view || controller.Node?.data?.node !== node) return null;
    requireOriginalSession();
    const wizard = place === 'wizard' && exact(W), form = wizard && exact(F, wizard);
    const overlays = ui.classifyOverlays();
    const dialog = ui.one(overlays.dialogs.filter(shown), 'Studio dialog');
    const quiet = !blocking(overlays);
    const maskSelector = '.bg-mask-message:not(.x-mask):not(.x-mask-msg)';
    const listMask = place === 'list' && root?.closest(maskSelector);
    const tabMask = card.el?.dom?.matches(maskSelector) && card.el.dom;
    const modal = dialog && ui.classifyOverlays({ ownedWizard: wizard || listMask || tabMask, expectedModal: dialog });
    const box = modal && !modal.foreignDialogs.some(shown) && !modal.menus.some(shown) &&
      modal.blockingMasks.every(mask => !shown(mask) || mask === listMask || mask === tabMask) && native(dialog);
    const message = ui.text(box?.msg?.el?.dom ?? dialog);
    const normal = box && box === globalThis.Ext.Msg && submission && box.cfg !== submission.normal;
    const msg = (suffix, caption) => {
      const el = ui.one(ui.all('[data-tid]', dialog).filter(el => new RegExp('^msgbox(?:-\\d+)?;tlb;' + suffix + '$').test(tid(el))));
      return selector(el, caption);
    };
    const warn = normal && submission.name === 'configure' && place === 'list' &&
      message.includes('Настройка узла приведет к его деактивации');
    const closeConfirm = normal && submission.name === 'close' && form &&
      (ui.findCloseConfirmDialog({ prep, ownedWizard: wizard })?.dialog === dialog ||
        (message.includes('Вы действительно хотите закрыть мастер настройки?') && msg('no', 'Нет')));

    const path = box && form && submission?.name === 'pathOpen' && dialog === exact(R) &&
      box.$className === 'bg.wizards.connection.view.InterbasePathForm';
    const test = box && form && submission?.name === 'test';
    const promptPath = test && dialog === exact(P) && native(exact(P + ';edtDatabasePath', dialog));
    const prompt = promptPath?.readOnly === true && box.$className === 'bg.app.view.DBLoginPromptForm' &&
      promptPath.getValue?.() === submission.address && native(exact(P + ';edtDatabaseTag', dialog))?.readOnly === true &&
      native(exact(P + ';edtPassword', dialog))?.inputEl?.dom?.type === 'password';
    const result = test && (box === errorBox() && box.cfg !== submission.error ||
      normal && [box.getTitle?.() ?? box.title, message].some(text => typeof text === 'string' && text.includes('Тестирование соединения')));
    const editor = name => {
      if (path && pathFields[name]) return exact(R + ';' + pathFields[name], dialog);
      return quiet && form && spec.fields[name] && exact(F + ';' + spec.fields[name], form);
    };
    const editableControl = el => Boolean(enabled(el) && native(el)?.readOnly !== true);
    const editable = el => editableControl(el) && native(el)?.inputEl?.dom?.readOnly !== true;
    const field = name => {
      if (name === 'password') return null;
      const el = editor(name), cmp = native(el);
      if (typeof cmp?.getValue !== 'function') return null;
      const raw = cmp.getValue();
      const choice = ['label_mode', 'character_set', 'protocol'].includes(name);
      const value = name === 'label_mode' && ['true', 'false'].includes(String(raw)) ? (String(raw) === 'true' ? 'auto' : 'custom')
        : name === 'protocol' && raw !== null ? spec.protocols[raw] : raw;
      return { value, choice, editable: choice ? editableControl(el) : editable(el) };
    };
    if (command === 'view') return place;
    if (command === 'quiet') return quiet;
    if (command === 'target' && place === 'list' && quiet) { target = value; return true; }
    if (command === 'arm' && quiet) {
      const { name, address } = value;
      if (name === 'test' && (field('connection_string')?.value !== address || field('login_prompt')?.value !== true ||
          field('login_prompt')?.editable || !native(editor('password')) || editable(editor('password')))) return false;
      if (name === 'configure') {
        const selected = ext.GetSelectedGridRecords(view.ListView);
        if (selected?.length !== 1 || selected[0] !== configurationRecord ||
            (configurationRecord.data.ConnectionStatus === 1 && !task.parameters.allow_deactivate)) return false;
      }
      submission = { name, normal: globalThis.Ext.Msg?.cfg, error: errorBox()?.cfg, address,
        record: name === 'configure' ? configurationRecord : null };
      return true;
    }
    if (command === 'testResult') {
      if (prompt) return 'prompt';
      if (!result) return null;
      const details = ui.one(ui.all('[data-tid$=";MessagesView"]', dialog));
      const text = message + ' ' + ui.text(details);
      if (/не указана строка подключения|empty connection string/i.test(text)) return 'empty_connection_string';
      if (/подключение прервано|connection cancelled/i.test(text)) return 'login_required';
      if (/недоступн.{0,30}баз|баз.{0,30}недоступн|unable to open database|no such file|file not found|файл не найден/i.test(text)) {
        return 'database_unavailable';
      }
      if (/connection refused|отказано в соединении/i.test(text)) return 'connection_refused';
      if (/timed? out|timeout|время ожидания|тайм-аут/i.test(text)) return 'timeout';
      if (/тестирование соединения прошло успешно/i.test(text)) return 'unexpected_success';
      return 'other';
    }
    if (command === 'field') return field(value);
    if (command === 'path' && path) {
      const local = field('local'), remote = field('remote'), database = field('database')?.value;
      if (typeof database !== 'string' || typeof local?.value !== 'boolean' || remote?.value !== !local.value) return null;
      if (local.value) return { mode: 'local', database };
      return { mode: 'remote', server: field('server')?.value, protocol: field('protocol')?.value, database };
    }
    if (command === 'snapshot' && form && quiet) {
      const settings = {};
      for (const [name, type] of Object.entries(spec.types)) {
        const value = field(name)?.value;
        if (typeof value !== type || (name === 'character_set' && value === '') ||
            (name === 'busy_timeout' && (!Number.isInteger(value) || value < 0 || value > 2073600))) return null;
        settings[name] = value;
      }
      if (!native(editor('password'))) return null;
      settings.editable = Object.fromEntries(spec.locks.map(name => [name, editable(editor(name))]));
      return settings;
    }
    if (command === 'control') {
      if (closeConfirm && value === 'closeYes') return msg('yes', 'Да');
      if (warn && value === 'deactivateNo') return msg('cancel', 'Нет');
      if (warn && value === 'deactivateYes' && task.parameters.allow_deactivate) {
        const selected = ext.GetSelectedGridRecords(view.ListView);
        if (selected?.length === 1 && selected[0] === submission.record && submission.record.data.ConnectionStatus === 1) {
          return msg('yes', 'Да');
        }
        return null;
      }
      if (prompt && value === 'promptCancel') return selector(exact(P + ';btnCancel', dialog), 'Отмена');
      if (result && value === 'testOK') return msg('ok');
      if (quiet && form && value === 'test') return selector(exact(F + ';btnTestConnection', form));
      if (path && value === 'pathApply') return selector(exact(R + ';btnApply', dialog));
      if (path && value === 'pathCancel') return selector(exact(R + ';btnCancel', dialog), 'Отмена');
      if (quiet && form && value === 'close') return selector(exact(W + ';btnClose', wizard));
      if (quiet && form && value === 'done') return selector(exact(W + ';btnDone', wizard));
      if (quiet && form && value === 'pathOpen') return selector(exact(F + ';pedDatabasePath;ValueControl;trg_picker', form));
      if (Array.isArray(value)) {
        const [kind, name, choice] = value, el = editor(name), cmp = native(el);
        if (!field(name)?.editable) return null;
        if (kind === 'input') {
          const input = cmp.inputEl?.dom;
          return input?.type !== 'password' ? selector(input) : null;
        }
        if (kind === 'display') {
          return selector(exact(tid(el) + ';DisplayEl', el)) ?? selector(cmp.inputEl?.dom) ?? selector(el);
        }
        if (kind === 'picker') return selector(exact(tid(el) + ';trg_picker', el));
        if (kind === 'option') {
          const picker = cmp.isExpanded && cmp.getPicker?.()?.el?.dom;
          if (!ui.visible(picker)) return null;
          const rows = complete(cmp.getStore?.());
          const item = rows && ui.one(rows.filter(record => String(record.get(cmp.valueField)) === String(choice)));
          if (!item) return null;
          const caption = String(item.get(cmp.displayField)).trim();
          return selector(ui.one(ui.all('.x-boundlist-item', picker).filter(el => ui.text(el) === caption)));
        }
      }
      if (quiet && (place === 'scenario' || place === 'list')) {
        const tree = exact('MF;MapTreeForm;tree');
        if (value === 'crumb') return selector(ui.one(ui.all('[data-tid^=' + JSON.stringify(prefix + ';cnrNaviMode;b.s_') + ']')
          .filter(el => native(el)?._node?.data?.node === module)));
        if (value === 'navigator') return !tree && selector(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
        if (value === 'navigatorRow' && tree) {
          const cmp = native(tree), render = cmp?.getView?.() ?? cmp;
          return selector(ui.one(ui.all('[data-tid$=";TreeText"]', tree).filter(el =>
            render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
        }
      }
      if (quiet && place === 'module' && root && (value === 'connections' || value === 'scenario')) {
        const caption = value === 'connections' ? 'Подключения' : task.workflowRef.navigation_path.at(-1).label;
        return selector(ui.one(ui.all('[data-tid*=";ListView;headercontainer;title_"]', root).filter(el => ui.text(el) === caption)));
      }
    }

    if (place !== 'list' || !quiet || !ui.visible(root)) return null;
    if (command === 'control' && ['vendor', 'vendorExpand', 'vendorsToggle'].includes(value)) {
      const branch = C + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных';
      if (value === 'vendorExpand') return selector(exact(branch + ';TreeExpander', root));
      if (value === 'vendorsToggle') return selector(exact(C + ';tbrActions;btnShowVendors', root));
      const el = exact(branch + '>Firebird;TreeText', root);
      const tree = view.Items?.pnlConnectionsTree ?? view.FCustomItems?.pnlConnectionsTree ??
        native(exact(C + ';pnlConnectionsTree', root));
      const render = tree?.getView?.() ?? tree;
      const record = el && render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'));
      const icon = record?.data?.iconCls ?? record?.data?.IconCls;
      return icon === 'bg-vendor-icon-fbunidacdbconnection' && selector(el, 'Firebird');
    }
    const source = ext.GetStoreSource?.(view.Store) ?? view.Store;
    if (view.Store?.isLoading?.() || view.Store?.getRemoteFilter?.() || view.Store?.isBufferedStore) return null;
    const records = complete(source);
    if (!records) return null;
    const rows = await Promise.all(records.map(async ({ data }) => ({
      connection_id: await id(data.Data), label: data.Title, path: data.ConnectionPath ?? '',
      firebird: data.IconCls === 'bg-vendor-icon-fbunidacdbconnection' && data.Group === 'Firebird',
      generated: data.GeneratedTitle === true, status: spec.statuses[data.ConnectionStatus],
    })));
    requireOriginalSession();
    const after = complete(source);
    if (card.Controller !== controller || controller.FController !== view || controller.Node?.data?.node !== node ||
        (ext.GetStoreSource?.(view.Store) ?? view.Store) !== source || after?.length !== records.length ||
        !records.every((record, i) => after[i] === record) || rows.some(row => !row.connection_id || !row.status || typeof row.label !== 'string' || typeof row.path !== 'string') ||
        new Set(rows.map(row => row.connection_id)).size !== rows.length || blocking(ui.classifyOverlays())) return null;
    if (command === 'rows') return rows;
    const index = rows.findIndex(row => row.connection_id === target && row.firebird);
    if (index < 0) return null;
    const row = rows[index], record = records[index], list = view.ListView, render = list.getView?.() ?? list;
    const selection = ext.GetSelectedGridRecords(list);
    const selected = selection?.length === 1 && selection[0] === record;
    if (command === 'row') return row;
    if (command === 'selected') return selected;
    if (command !== 'control') return null;
    const el = render.getNode(record);
    if (value === 'row') return el && root.contains(el) && render.getRecord(el) === record && selector(el);
    if (value === 'groupExpand' && !ui.visible(el)) return selector(exact(C + ';cntTile;ListView;tbl;GroupHeader;Firebird', root));
    if (value === 'configure' && selected && (row.status !== 'on' || task.parameters.allow_deactivate)) {
      configurationRecord = record;
      return selector(exact(C + ';tbrActions;btnConfigConnection', root));
    }
    return null;
  };
}
