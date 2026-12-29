export async function webServicesInStudio(ui, task, poll, formAction, navigate, normalizePublishedName) {
  const request = task.parameters;
  const {command, navigation} = request;
  const writable = ['add', 'edit', 'cancel_form', 'update_publication', 'finish', 'cancel_finish'].includes(command);
  const {need, native, one, all, exact, visible, text} = ui;
  const cleanups = [];
  let effectPossible = false;
  let outcome;
  let receipts;
  let cleaningUp = false;
  const fail = (code, message = code) => { throw Object.assign(Error(message), {code}); };

  try {
    const source = ui.requireSession({writable});
    const {prep, prepare, main, conn, owner, pkg, card, active, controller, tab} = source;
    receipts = prep.webServicesReceipts ??= new Map();
    const workspace = main.Items.Workspace;
    const beforeTabs = new Set(workspace.items?.items ?? []);
    const activeCard = () => workspace.getActiveTab();
    const activeView = () => activeCard()?.Controller?.FController?.FView?.el?.dom;
    const tid = el => el?.getAttribute('data-tid') ?? '';
    const named = (el, name) => tid(el) === name || tid(el).endsWith(';' + name);
    const find = (name, root = document) => one(all('[data-tid]', root).filter(el => named(el, name)), name);
    const pathOf = value => typeof value === 'string' && value
      ? '/' + value.replaceAll(String.fromCharCode(92), '/').replace(/^\/+/, '') : null;
    const guard = () => {
      need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
        globalThis.__loginomDockPreparationV1 === prep && prep.document === document &&
        prep.receipts.get(task.sourceOperation) === prepare && visible(tab) && !prep.stepActivation &&
        !prep.connectionGuard?.get(task.sessionId)?.pending && main.FReconnecting !== true &&
        main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === owner.account &&
        conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local &&
        pathOf(pkg.PackageFileName) === task.packagePath && (!writable || pkg.ReadOnly === false),
      'Original Studio session unavailable');
    };
    const seen = (modal, ownedWizard) => ui.classifyOverlays({prep, expectedModal: modal, ownedWizard});
    const clear = ({modal, behind = modal, formParent, menu} = {}) => {
      const overlays = seen(modal, behind === modal ? null : behind);
      return overlays.blockingMasks.every(el => el === formParent &&
        el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')) && overlays.menus.every(el => el === menu) &&
        overlays.foreignDialogs.every(el => el === behind);
    };
    const disabled = el => !visible(el) || native(el)?.isDisabled?.() === true;
    const wait = (probe, label) => poll({waitForTimeout: ms => new Promise(resolve => setTimeout(resolve, ms))},
      Math.min(task.deadline - (cleaningUp ? 0 : 1500), Date.now() + 5000), async () => {
        guard();
        return probe();
      }, {label});
    const point = (el, allowance) => {
      guard();
      need(!disabled(el) && clear(allowance), 'Studio control unavailable or obscured');
      const position = ui.hitPoint(el);
      need(position, 'Studio control is obscured');
      return position;
    };
    const click = (el, allowance, commits = false) => {
      point(el, allowance);
      if (commits) effectPossible = true;
      el.click();
    };
    const buttons = (names, lookup) => Object.fromEntries(names.map(name => {
      const element = lookup(name);
      return [name, {visible: visible(element), disabled: !visible(element) ||
        native(element)?.isDisabled?.() === true || native(element)?.disabled === true ||
        !!element.closest('.x-btn-disabled,.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"]')}];
    }));
    const toolbar = one(exact('MF;cntMain;tlbMainToolbar;btnWebService'));
    if (task.verifyOnly) {
      return (clear() && receipts.get(task.operationId)) ||
        {status: 'AMBIGUOUS', effectPossible: true, cleanupComplete: false, code: 'WEB_SERVICES_UNCONFIRMED'};
    }
    const available = !!toolbar && native(toolbar)?.isDisabled?.() !== true && native(toolbar)?.disabled !== true;
    if (!available) {
      if (command !== 'list') fail('WEB_SERVICES_UNAVAILABLE');
      outcome = {status: 'SUCCEEDED', output: {web_services_available: false}};
      return outcome;
    }
    need(clear() && !find('PublishedPackagesAddForm;cbxPackage'), 'Studio is busy before registry entry');
    const opened = new Map();
    const rememberTab = name => {
      if (activeCard() !== card && !beforeTabs.has(activeCard())) opened.set(activeCard(), name);
    };
    const show = async target => {
      if (controller.Node?.data?.node === target) return;
      const record = controller.FMapStore?.GetNodeByRef?.(target);
      need(activeCard() === card && record?.data?.node === target && clear(), 'Studio route unavailable');
      await controller.DoShowNode(record);
      await wait(() => controller.Node?.data?.node === target && clear(), 'Studio route');
    };
    cleanups.push(async () => {
      guard();
      need(!seen().dialogs.length, 'A Studio dialog remains open');
      await wait(() => clear(), 'unblocked workflow');
      if (activeCard() !== card) workspace.setActiveTab(card);
      await wait(() => activeCard() === card, 'original Studio tab');
      await show(active);
      // Closing the registry first can reactivate Packages while it is about to close.
      for (const [created, name] of [...opened].reverse()) {
        const view = created.Controller?.FController?.FView?.el?.dom;
        if (named(view, name) && workspace.items?.items?.includes(created)) {
          need(!seen().dialogs.length, 'A Studio dialog remains open');
          if (typeof created.Controller?.Close === 'function') await created.Controller.Close();
          else await created.close();
          await wait(() => {
            need(!seen().dialogs.length, 'A Studio dialog remains open');
            return !workspace.items.items.includes(created);
          }, 'owned Studio tab closure');
        }
      }
      need(activeCard() === card && !seen().dialogs.length, 'Studio tab cleanup unconfirmed');
      ui.requireSession({writable});
    });

    const listForm = 'PublishedPackagesListForm';
    const registry = () => {
      const root = activeView();
      if (!visible(root) || !named(root, listForm)) return null;
      const view = native(find('trpPublishedPackagesList;tree', root));
      const grid = native(find('trpPublishedPackagesList', root)) ?? view?.ownerGrid;
      const store = view?.getStore?.() ?? grid?.getStore?.();
      const roots = store?.getRoot?.()?.childNodes;
      const selection = view?.getSelectionModel?.() ?? grid?.getSelectionModel?.();
      if (store?.isLoading?.() !== false || !Array.isArray(roots) || !selection) return null;
      need(roots.every(record => record.data?.leaf === false && Array.isArray(record.childNodes)),
        'Invalid publication tree roots');
      return {root, grid, view, roots, selection};
    };
    const read = () => wait(() => clear() && registry(), 'loaded publication tree');
    const initial = async () => {
      await wait(() => registry() || (clear() && !disabled(toolbar) && toolbar), 'Web Services toolbar');
      if (!registry()) click(toolbar);
      const state = await read();
      rememberTab(listForm);
      return state;
    };
    const string = value => value == null ? null : String(value);
    const publication = record => {
      const row = record.data;
      const children = record.childNodes.filter(child => child.data?.leaf === true).map(({data: node}) => ({
        global_node_id: string(node.GlobalNodeID), name: string(node.Name), file_name: string(node.FileName),
        label: string(node.Label || node.FileName), comment: string(node.Comment),
      }));
      return {
        name: string(row.Name), file_name: pathOf(row.FileName), file_age: row.FileAge?.toISOString?.() ?? string(row.FileAge),
        namespace: string(row.Namespace), version: string(row.Version), comment: string(row.Comment),
        publish_mcp_server: row.PublishMcpServer === true, auto_refresh: row.AutoRefresh === true,
        is_file_access: row.IsFileAccess === true, icon_cls: string(row.iconCls),
        expanded: record.isExpanded?.() === true, child_count: children.length, children,
      };
    };
    const matches = (roots, file) => roots.filter(record => pathOf(record.data.FileName) === file);
    const stem = request.file_name?.split('/').at(-1).slice(0, -4);
    const expectedName = stem && normalizePublishedName(stem);
    let expectedNamespace = request.namespace;
    const target = ({roots}, access = false, namespace = expectedNamespace) => {
      const matchesPath = matches(roots, request.file_name);
      if (matchesPath.length !== 1) fail('PUBLICATION_TARGET_NOT_UNIQUE');
      const [record] = matchesPath;
      const row = record.data;
      if ((stem !== expectedName && row.Name !== expectedName) ||
          (request.name !== undefined && request.name !== row.Name &&
            !(request.name === stem && row.Name === expectedName)) ||
          (namespace !== undefined && row.Namespace !== namespace))
        fail('PUBLICATION_IDENTITY_MISMATCH');
      if (access && row.IsFileAccess !== true) fail('PUBLICATION_FILE_NO_ACCESS');
      return record;
    };
    const selected = (state, record) => {
      const pick = state.selection.getSelection();
      return pick.length === 1 && pick[0] === record && record.data.leaf === false &&
        state.roots.every(other => other === record || other.data.checked !== true);
    };
    const select = (state, record) => {
      guard();
      need(clear(), 'Publication selection blocked');
      state.selection.select(record);
      need(selected(state, record), 'Select exactly one publication root');
    };
    const withMenu = async (cell, use) => {
      const {x, y} = point(cell);
      cell.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y}));
      const menu = await wait(() => one(exact('mn')), 'publication context menu');
      const component = native(menu);
      need(component?.$className === 'Ext.menu.Menu', 'Unexpected context menu');
      const dismiss = () => {
        guard();
        if (visible(menu) && native(menu) === component) component.hide?.();
        need(!visible(menu), 'Owned menu did not close');
      };
      cleanups.push(dismiss);
      need(clear({menu}), 'Unexpected context menu overlay');
      try {
        return await use(menu);
      } finally {
        dismiss();
      }
    };
    const message = (buttons, matchesText) => {
      const box = one(seen().dialogs.filter(el => el.matches('.x-message-box')), 'publication message');
      if (!box) return null;
      const elements = all('[data-tid]', box);
      const messageEl = elements.find(el => /^msgbox(?:-\d+)?;cnt;cnt;MessagesView$/.test(tid(el))) ??
        elements.find(el => /^msgbox(?:-\d+)?;cnt;cnt;cmp$/.test(tid(el))) ??
        elements.find(el => /^msgbox(?:-\d+)?;cnt;cnt$/.test(tid(el)));
      const value = text(messageEl ?? box);
      need(matchesText(value), 'Unrecognized publication message');
      const controls = Object.fromEntries(buttons.map(name => [name,
        one(elements.filter(el => new RegExp('^msgbox(?:-\\d+)?;tlb;' + name + '$').test(tid(el))), name)]));
      need(Object.values(controls).every(Boolean), 'Unexpected publication dialogue buttons');
      return {box, ...controls, value};
    };
    const entry = async filename => {
      const navigator = () => one(exact('MF;MapTreeForm'), 'Navigator');
      const toggle = () => one(exact('MF;cntMain;tlbMainToolbar;btnNavigator'), 'Navigator toggle');
      const existing = navigator();
      if (!existing) click(toggle());
      const panel = existing ?? await wait(navigator, 'Navigator');
      const allowance = {modal: panel};
      const closeNavigator = async () => {
        if (!visible(panel)) return;
        click(toggle(), allowance);
        await wait(() => !visible(panel), 'Navigator closure');
      };
      if (!existing) cleanups.push(closeNavigator);
      const link = await wait(() => clear(allowance) &&
        one(exact('MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeText', panel), 'Packages link'), 'Packages link');
      click(link, allowance);
      const root = await wait(() => {
        const view = activeView();
        return visible(view) && named(view, 'PackagesListForm') && view;
      }, 'Packages workspace tab');
      rememberTab('PackagesListForm');
      if (!existing) await closeNavigator();
      const {grid, items} = await wait(() => {
        if (!clear() || activeView() !== root) return null;
        const grid = native(find('grdPackagesList', root));
        const {complete, items} = ui.readCompleteStoreRows(grid?.getStore?.());
        return complete && {grid, items};
      }, 'loaded Packages list');
      const record = one(items.filter(({data}) => pathOf(data.Path) === filename &&
        (filename || data.PackageNode === pkg || data.Data === pkg)), 'package row');
      need(record, 'Package not found in Packages');
      const selection = grid.getSelectionModel();
      selection.select(record);
      const pick = selection.getSelection();
      need(pick.length === 1 && pick[0] === record && clear(), 'Package row selection unconfirmed');
      return {root, row: grid.getView().getNode(record)};
    };

    let state = await initial();
    const button = name => find(listForm + ';' + name, state.root);
    const snapshot = current => current.roots.map(publication);
    const baseline = snapshot(state);
    const fingerprint = values => JSON.stringify(values.map(({expanded, ...value}) => value)
      .sort((a, b) => String(a.file_name).localeCompare(String(b.file_name))));
    const same = (current, exceptFile) => {
      const neighbours = rows => rows.filter(row => row.file_name !== exceptFile);
      return fingerprint(neighbours(snapshot(current))) === fingerprint(neighbours(baseline));
    };
    const settled = (probe, label, dismissWarning) => {
      let previous;
      return wait(() => {
        const current = !dismissWarning?.() && clear() && registry();
        if (!current || !probe(current)) {
          previous = undefined;
          return null;
        }
        const signature = fingerprint(snapshot(current));
        if (previous === signature) return current;
        previous = signature;
        return null;
      }, label);
    };
    const refresh = () => {
      const beforeRefresh = fingerprint(snapshot(state));
      click(button('btnRefresh'));
      // shortcut: allow 500 ms for an unmasked reply, use a request completion signal if needed for slower replies.
      const unchangedUntil = Date.now() + 500;
      return settled(current => Date.now() >= unchangedUntil ||
        fingerprint(snapshot(current)) !== beforeRefresh, 'refreshed publication tree');
    };
    const output = {web_services_available: true};
    const formContext = () => ({
      ui, request, wait, clear, find, named, native, visible, point, click, fail, cleanups, button,
      message, pathOf, read, registry, entry, withMenu, target, select, publication, matches, same, state,
      normalizePublishedName, returnToRegistry: initial, resetEffect: () => { effectPossible = false; },
    });

    if (expectedNamespace !== undefined && stem !== expectedName) {
      const candidates = matches(state.roots, request.file_name);
      const row = candidates.length === 1 ? candidates[0].data : null;
      if (row && row.Namespace !== expectedNamespace) {
        const base = 'http://schemas.loginom.ru/integration/';
        const original = base + stem;
        const normalized = base + expectedName;
        const stored = row.Namespace;
        const version = '/' + row.Version;
        const mode = expectedNamespace === original && stored === normalized ? 'package' :
          row.Version && expectedNamespace === original + version && stored === normalized + version
            ? 'package_version' : null;
        if (!mode) fail('PUBLICATION_IDENTITY_MISMATCH');
        if (writable) {
          if (!['update_publication', 'finish', 'cancel_finish'].includes(command))
            fail('PUBLICATION_IDENTITY_MISMATCH');
          const editTarget = current => target(current, true, stored);
          select(state, editTarget(state));
          const edit = button('btnEdit');
          if (disabled(edit) || !clear() || !ui.hitPoint(edit)) fail('PUBLICATION_IDENTITY_MISMATCH');
          // A custom address can look generated. Confirm the mode before changing a publication.
          const {form} = await formAction({
            ...formContext(),
            request: {command: 'cancel_form', form: 'edit', file_name: request.file_name},
            target: editTarget,
          });
          if (form.namespace_mode !== mode || form.namespace !== stored && form.namespace !== expectedNamespace)
            fail('PUBLICATION_IDENTITY_MISMATCH');
          state = await read();
        }
        expectedNamespace = stored;
      }
    }

    if (command === 'refresh') {
      state = await refresh();
    } else if (command === 'expand' || command === 'collapse') {
      const record = target(state);
      const expand = command === 'expand';
      need(clear(), 'Publication tree blocked');
      if (record.childNodes.length > 0) {
        record[command]();
        state = await wait(() => {
          const current = clear() && registry();
          return current && target(current).isExpanded() === expand && current;
        }, 'publication expansion');
      }
      output.publication = publication(target(state));
    } else if (command === 'add' || command === 'edit' || command === 'cancel_form') {
      Object.assign(output, await formAction(formContext()));
      const mcp = request.publish_mcp_server;
      if (output.publication && mcp !== undefined) {
        state = await read();
        state = await refresh();
        const applied = output.publication;
        const exactTarget = current => target(current, true, applied.namespace);
        const record = exactTarget(state);
        if (!visible(state.view.getNode(record))) {
          state.grid?.ensureVisible?.(record, {animate: false, select: false, focus: false});
        }
        const verified = await wait(() => {
          const current = clear() && registry();
          if (!current) return null;
          const exactRecord = exactTarget(current);
          const row = current.view.getNode(exactRecord);
          const cell = visible(row) && one(all('[data-tid]', row).filter(el =>
            /(?:^|;)colMcp_Root>\d+$/.test(tid(el))), 'publication MCP cell');
          const mark = cell && text(cell);
          return cell && exactRecord.data.PublishMcpServer === mcp && mark === (mcp ? '●' : '') &&
            {current, exactRecord, mark};
        }, 'MCP mark for the exact publication');
        state = verified.current;
        const refreshed = publication(verified.exactRecord);
        if (!same(state, request.file_name) || refreshed.version !== applied.version ||
            refreshed.auto_refresh !== applied.auto_refresh) fail('PUBLICATION_REGISTRY_CHANGED');
        const stable = fingerprint(snapshot(state));
        const reopened = await formAction({
          ...formContext(),
          request: {command: 'cancel_form', form: 'edit', file_name: request.file_name},
          target: exactTarget,
          expectedMcp: mcp,
          same: current => fingerprint(snapshot(current)) === stable,
        });
        Object.assign(output, {publication: refreshed, mcp_cell: verified.mark, reopened_form: reopened.form});
      }
    } else if (command === 'update_publication' || command === 'finish' || command === 'cancel_finish' ||
        command === 'navigate' || request.file_name) {
      const record = target(state, command !== 'list');
      select(state, record);
      const cell = item => {
        const row = state.view.getNode(item);
        return visible(row) ? one(all('[data-tid]', row).filter(el => /(?:^|;)colLabel_Root>/.test(tid(el))), 'path cell') : null;
      };
      if (command === 'list') {
        output.menu = await withMenu(cell(record), menu =>
          buttons(['btnEdit', 'btnUpdatePublication', 'btnFinish'], name => ui.inside(menu, 'mn;' + name)));
      } else if (command === 'update_publication') {
        const beforeUpdate = fingerprint([publication(record)]);
        click(button('btnUpdatePublication'), undefined, true);
        // shortcut: allow 500 ms for an unmasked reply, use a request completion signal if needed for slower replies.
        const unchangedUntil = Date.now() + 500;
        let emptyWarningAcknowledged = false;
        const dismissEmptyWarning = () => {
          if (emptyWarningAcknowledged) return false;
          const dialog = message(['ok'], value => /^Пакет не содержит ни одного опубликованного узла[.!]?$/i.test(value));
          if (!dialog) return false;
          click(dialog.ok, {modal: dialog.box, behind: state.root});
          emptyWarningAcknowledged = true;
          return true;
        };
        state = await settled(current => {
          const rows = matches(current.roots, request.file_name);
          if (rows.length !== 1) return false;
          const updated = publication(rows[0]);
          if (emptyWarningAcknowledged) return updated.child_count === 0;
          return Date.now() >= unchangedUntil || fingerprint([updated]) !== beforeUpdate;
        }, 'updated publication tree', dismissEmptyWarning);
        output.publication = publication(target(state, true));
      } else if (command === 'finish' || command === 'cancel_finish') {
        click(button('btnFinish'));
        const name = record.data.Name;
        const quotedName = value => ['«', '"', '“', "'"].some((quote, index) =>
          value.includes(quote + name + ['»', '"', '”', "'"][index]));
        const dialog = await wait(() => message(['yes', 'no'], value => {
          const question = /заверш\S*\s+публикац/i.test(value);
          return name && question && (quotedName(value) || value.endsWith(' ' + name + '?'));
        }), 'finish publication confirmation');
        const allowance = {modal: dialog.box, behind: state.root};
        cleanups.push(() => { if (visible(dialog.box)) click(dialog.no, allowance); });
        const current = registry();
        need(current && target(current, true) === record && selected(current, record), 'Target changed before confirmation');
        const confirm = command === 'finish' && request.confirm === true;
        click(confirm ? dialog.yes : dialog.no, allowance, confirm);
        state = await settled(loaded => !visible(dialog.box) &&
          matches(loaded.roots, request.file_name).length === (confirm ? 0 : 1), 'publication after confirmation');
        const expected = confirm ? baseline.filter(row => row.file_name !== request.file_name) : baseline;
        need(fingerprint(snapshot(state)) === fingerprint(expected), 'Unexpected change to the publication registry');
        output.removed = confirm;
        output.cancelled = !confirm;
        output.remaining_match_count = confirm ? 0 : 1;
      } else {
        const root = publication(record);
        const destination = await navigate({navigation, ui, request, entry, withMenu, find, clear, click, wait, native, point,
          visible, registry, selected, matches, root, record, cell, named, activeView, activeCard, rememberTab, pathOf, fail});
        output.destination = destination;
      }
    }
    state = registry() ?? state;
    const publications = snapshot(state);
    Object.assign(output, {
      publications, publication_count: publications.length, empty: publications.length === 0,
      buttons: buttons(['btnAdd', 'btnRefresh', 'btnEdit', 'btnUpdatePublication', 'btnFinish'], button),
      selection: state.selection.getSelection().filter(record => state.roots.includes(record))
        .map(record => pathOf(record.data.FileName)).filter(Boolean),
    });
    if (output.empty) output.warning = 'Studio may leave publication controls enabled after the last removal. A target is still required.';
    outcome = {status: 'SUCCEEDED', output, effectPossible};
  } catch (error) {
    outcome = {status: effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible,
      code: error.code ?? 'WEB_SERVICES_STATE_UNCONFIRMED', message: error.message};
  } finally {
    cleaningUp = true;
    let cleanupComplete = true;
    for (const cleanup of cleanups.reverse()) {
      try { await cleanup(); } catch { cleanupComplete = false; }
    }
    if (!cleanupComplete) outcome = {...outcome, status: 'AMBIGUOUS', cleanupComplete: false,
      code: outcome.code ?? 'WEB_SERVICES_CLEANUP_UNCONFIRMED'};
    if (outcome && outcome.cleanupComplete !== false) {
      receipts?.clear();
      receipts?.set(task.operationId, outcome);
    }
  }
  return outcome;
}
