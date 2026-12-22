export async function runCollaboration(page, task, runtime, _poll, _evaluate, makeReceipt, context, browser) {
  const input = JSON.stringify(task);
  const result = await page.evaluate(`(${context})((${runtime})(${input}), ${input}, ${browser})`);
  const receipt = makeReceipt(task, {actionKey: task.actionKey, ...result});
  if (result.status === 'SUCCEEDED' && result.output.package_saved === true) {
    receipt.output.package_saved = true;
  }
  return receipt;
}

export async function collaborationContext(ui, task, perform) {
  let effectPossible = false;
  let cleanupComplete = true;
  let output;
  let error;
  let cleanupError;
  const cleanups = [];
  const refuse = code => { throw Error(code); };
  const requireSession = () => ui.requireSession({writable: false, allowNested: true});
  try {
    let source;
    try {
      source = requireSession();
    } catch (failure) {
      if (task.parameters.command === 'save_all') refuse('COLLABORATION_SESSION_CHANGED');
      throw failure;
    }
    const {app, prep, prepare, owner, pkg, main, conn, card, controller, active, tab, prefix, path} = source;
    const workspace = main.Items.Workspace;
    const session = conn.Session;
    const records = (prep.collaborationSessionReceipts ??= new Map());
    const input = task.parameters;
    const current = () => controller.Node?.data?.node;
    const sourceFile = pkg.PackageFileName;
    let route = active;
    let extraTab = null;
    const guard = () => {
      const currentCard = workspace.getActiveTab();
      ui.need(Date.now() < task.deadline && prep.document === document
        && globalThis.__loginomDockPreparationV1 === prep && prep.receipts.get(task.sourceOperation) === prepare
        && globalThis.bg?.app === app && app.Application.FInstance.FMainForm === main
        && main.FMapTree.FServerConnection === conn && conn.Connected === true && !main.FReconnecting
        && conn.UserName === owner.account && conn.Session === session
        && conn.FRemoteSession === owner.remote && conn.FSession === owner.local
        && pkg.PackageFileName === sourceFile && !prep.stepActivation
        && ui.visible(tab) && (extraTab?.(currentCard)
          || (currentCard === card && (current() === active || current() === route))),
      'COLLABORATION_SESSION_CHANGED');
    };
    const tid = el => el.getAttribute('data-tid');
    const find = (name, root = document, {exact = false} = {}) => {
      const matches = exact ? ui.exact(name, root)
        : ui.all('[data-tid]', root).filter(el => tid(el) === name || tid(el).endsWith(';' + name));
      ui.need(matches.length <= 1, 'COLLABORATION_CONTROL_AMBIGUOUS');
      return matches[0] ?? null;
    };
    const toolbar = name => find('MF;cntMain;tlbMainToolbar;' + name, document, {exact: true});
    const disabled = el => !ui.visible(el) || el.disabled === true
      || ui.native(el)?.isDisabled?.() === true || ui.native(el)?.disabled === true
      || Boolean(el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'));
    const controls = (names, lookup) => Object.fromEntries(names.map(name => {
      const el = lookup(name);
      return [name, {visible: Boolean(el), disabled: disabled(el)}];
    }));
    const menuMasks = menu => {
      if (!menu) return [];
      const component = ui.native(menu);
      const manager = component?.zIndexManager ?? globalThis.Ext?.WindowManager;
      const activeWindow = manager?.getActive?.() ?? manager?.front;
      const backdrop = component && activeWindow === component ? manager.mask?.dom : null;
      return ui.all('.x-mask:not(.x-mask-msg):not(.bg-mask-message)').filter(mask =>
        !ui.text(mask) && (menu.contains(mask) || mask === backdrop));
    };
    const readableErrorToast = el => {
      if (input.command !== 'inspect_state' || !/^toast(?:-\d+)?$/.test(tid(el) ?? '')
        || !el.matches('.bg-notify-msg-color-error')
        || el.matches('.x-message-box,.bg-dialog,[aria-modal="true"]')) return false;
      const component = ui.native(el);
      return component?.$className === 'Ext.window.Toast' && component.modal !== true;
    };
    const localMask = mask => {
      if (workspace.getActiveTab() === card && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')) {
        const name = tid(mask);
        if (name === prefix || ['ModelForm', 'PackagesListForm', 'ReferencesListForm']
          .some(form => name === prefix + ';' + form)) return true;
      }
      const parent = mask.parentElement;
      return parent && parent !== document.body && tid(parent) !== 'MF'
        && mask.matches('.x-mask:not(.x-mask-msg):not(.bg-mask-message)')
        && !ui.text(mask) && disabled(parent);
    };
    const clear = (modal = null, menu = null) => {
      const overlays = ui.classifyOverlays({prep, expectedModal: modal});
      const allowedMasks = menuMasks(menu);
      return overlays.foreignDialogs.every(readableErrorToast)
        && overlays.blockingMasks.every(mask => allowedMasks.includes(mask) || localMask(mask))
        && overlays.menus.every(el => el === menu || el.contains(menu) || menu?.contains(el));
    };
    const wait = async (probe, code, ms = 2600) => {
      const limit = Math.min(Date.now() + ms, task.deadline);
      do {
        guard();
        const value = await probe();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 35));
      } while (Date.now() < limit);
      refuse(code);
    };
    const click = (el, {modal = null, menu = null, effect = false} = {}) => {
      guard();
      ui.need(!disabled(el) && clear(modal, menu), 'COLLABORATION_CONTROL_UNAVAILABLE');
      if (effect) effectPossible = true;
      el.click();
    };
    const close = async (modal, menu = null) => {
      if (!ui.visible(modal)) return;
      click(find('btnCancel', modal), {modal, menu});
      await wait(() => !ui.visible(modal) && clear(null, menu), 'COLLABORATION_DIALOG_OPEN');
    };
    const readMenu = async (button, name, read, {closesMenu = false, expectedModal = () => null} = {}) => {
      if (disabled(toolbar(button))) return read(null);
      const root = () => find('MF;' + name, document, {exact: true});
      ui.need(!root(), 'COLLABORATION_MENU_ALREADY_OPEN');
      const masks = new Set();
      const rememberMasks = menu => menuMasks(menu).forEach(mask => masks.add(mask));
      const closed = () => {
        if (root()) return false;
        const modalMasks = menuMasks(expectedModal());
        return !Array.from(masks).some(mask => ui.visible(mask) && !modalMasks.includes(mask));
      };
      const dismiss = async () => {
        const menu = root();
        if (menu) {
          guard();
          ui.need(clear(expectedModal(), menu), 'COLLABORATION_MENU_BLOCKED');
          rememberMasks(menu);
          const component = ui.native(menu);
          if (typeof component?.hide === 'function') component.hide();
          else click(toolbar(button), {modal: expectedModal(), menu});
        }
        if (!closed()) await wait(closed, 'COLLABORATION_MENU_OPEN');
      };
      cleanups.push(dismiss);
      click(toolbar(button));
      try {
        const menu = await wait(root, 'COLLABORATION_MENU_UNAVAILABLE');
        ui.need(clear(null, menu), 'COLLABORATION_MENU_BLOCKED');
        rememberMasks(menu);
        const result = await read(menu);
        if (closesMenu && !closed()) await wait(closed, 'COLLABORATION_MENU_OPEN');
        return result;
      } finally {
        await dismiss();
      }
    };
    const show = async node => {
      guard();
      if (current() === node) return;
      const record = controller.FMapStore?.GetNodeByRef?.(node);
      ui.need(node && record?.data?.node === node && clear(), 'COLLABORATION_NAVIGATION_BLOCKED');
      await controller.DoShowNode(record);
      await wait(() => current() === node, 'COLLABORATION_NAVIGATION_UNCONFIRMED');
    };
    const onNode = async (node, formName, read) => {
      route = node;
      cleanups.push(() => show(active));
      await show(node);
      const form = await wait(() => {
        const view = controller.FController?.FView?.el?.dom;
        return ui.visible(view) && tid(view) === prefix + ';' + formName && clear() && view;
      }, 'COLLABORATION_FORM_UNAVAILABLE');
      return read(form);
    };
    const observeTab = async (button, formName, read) => {
      const form = target => target?.Controller?.FController?.FView?.el?.dom;
      const matchesForm = view => {
        const name = view && tid(view);
        return name === formName || name?.endsWith(';' + formName);
      };
      const tabsBefore = new Set(workspace.items?.items ?? []);
      let openedTab;
      extraTab = target => {
        if (!target || target === card) return false;
        if (!openedTab && (!tabsBefore.has(target) || matchesForm(form(target)))) openedTab = target;
        return target === openedTab;
      };
      cleanups.push(async () => {
        guard();
        const newTab = openedTab && !tabsBefore.has(openedTab) ? openedTab : null;
        if (newTab || workspace.getActiveTab() !== card) {
          await wait(() => clear(), 'COLLABORATION_CLEANUP_UNCONFIRMED');
          const shouldClose = newTab && matchesForm(form(newTab));
          if (shouldClose) workspace.remove(newTab);
          if (workspace.getActiveTab() !== card) workspace.setActiveTab(card);
          await wait(() => workspace.getActiveTab() === card
            && (!shouldClose || !workspace.items?.items?.includes(newTab)), 'COLLABORATION_TAB_CHANGED');
        }
        extraTab = null;
        await show(active);
      });
      click(button);
      return read(await wait(() => {
        const view = form(workspace.getActiveTab());
        return matchesForm(view) && ui.visible(view) && clear() && view;
      }, 'COLLABORATION_FORM_UNAVAILABLE'));
    };
    const stat = async (storage, file) => {
      guard();
      const exists = await storage.FileExists(file);
      ui.need(typeof exists === 'boolean', 'COLLABORATION_FILE_UNVERIFIED');
      if (!exists) return null;
      const info = await storage.GetFileInfo(file);
      ui.need(info != null, 'COLLABORATION_FILE_UNVERIFIED');
      try {
        const size_bytes = await info.Size;
        const time = (await info.Time)?.getTime();
        ui.need(Number.isSafeInteger(size_bytes) && size_bytes >= 0 && Number.isFinite(time),
          'COLLABORATION_FILE_UNVERIFIED');
        return {size_bytes, modified_at: new Date(time).toISOString()};
      } finally {
        await globalThis.ReleaseObject?.(info, true);
      }
    };

    const finish = async () => {
      for (const cleanup of cleanups.reverse()) {
        try { await cleanup(); } catch (failure) { cleanupError ??= failure; }
      }
      try {
        await wait(() => workspace.getActiveTab() === card && current() === active && clear(),
          'COLLABORATION_CLEANUP_UNCONFIRMED', 2500);
        requireSession();
      } catch (failure) {
        cleanupError ??= failure;
      }
      cleanupComplete = !cleanupError;
    };
    if (task.verifyOnly) {
      const record = records.get(task.operationId);
      ui.need(clear(), 'COLLABORATION_CLEANUP_UNCONFIRMED');
      if (task.verifyCleanupOnly && record?.status !== 'SUCCEEDED') {
        return {status: 'NOT_APPLIED', code: 'COLLABORATION_NO_EFFECT'};
      }
      effectPossible = record?.effectPossible ?? true;
      ui.need(record?.status === 'SUCCEEDED' && record.source === prepare && record.active === active
        && record.parameters === JSON.stringify(input) && (!record.verify || await record.verify({guard, clear, stat})),
      'COLLABORATION_PROOF_UNAVAILABLE');
      return {status: 'SUCCEEDED', output: record.output, effectPossible};
    }

    ui.need(clear(), 'COLLABORATION_BLOCKED');
    let verify;
    try {
      output = await perform({
        ui, task, input, active, pkg, path, main, session, find, toolbar, disabled, controls, stat,
        clear, wait, guard, click, close, readMenu, onNode, observeTab, cleanups, refuse,
        verifyWith: proof => { verify = proof; },
      });
    } catch (failure) {
      error = failure;
    } finally {
      await finish();
    }
    if (!error && cleanupComplete) {
      output = {command: input.command, document_id: task.documentId, workflow_id: task.workflowRef.workflow_id, ...output};
      records.set(task.operationId, {status: 'SUCCEEDED', source: prepare, active, parameters: JSON.stringify(input),
        output, effectPossible, verify});
      return {status: 'SUCCEEDED', output, effectPossible};
    }
  } catch (failure) {
    error = failure;
  }
  const code = [error, cleanupError].map(failure => failure?.message)
    .find(message => /^[A-Z][A-Z_]+$/.test(message ?? ''));
  const snapshotRefusedBeforeMenus = task.parameters.command === 'inspect_state'
    && error?.message === 'COLLABORATION_SESSION_CHANGED' && cleanups.length === 0;
  return {
    status: effectPossible || (!cleanupComplete && !snapshotRefusedBeforeMenus) ? 'AMBIGUOUS' : 'NOT_APPLIED',
    code: code ?? (cleanupComplete ? 'COLLABORATION_UNCONFIRMED' : 'COLLABORATION_CLEANUP_UNCONFIRMED'),
    effectPossible,
    cleanupComplete,
  };
}
