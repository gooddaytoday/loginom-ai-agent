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
  const cleanups = [];
  const refuse = code => { throw Error(code); };
  try {
    const source = ui.requireSession({writable: false, allowNested: true});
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
    const find = (name, root = document) => ui.one(ui.all('[data-tid]', root)
      .filter(el => tid(el) === name || tid(el).endsWith(';' + name)), name);
    const toolbar = name => ui.one(ui.exact('MF;cntMain;tlbMainToolbar;' + name), name);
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
    const clear = (modal = null, menu = null) => {
      const overlays = ui.classifyOverlays({prep, expectedModal: modal});
      const allowedMasks = menuMasks(menu);
      return overlays.foreignDialogs.every(readableErrorToast)
        && overlays.blockingMasks.every(mask => allowedMasks.includes(mask))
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
      await wait(() => !ui.visible(modal), 'COLLABORATION_DIALOG_OPEN');
    };
    const readMenu = async (button, name, read) => {
      if (disabled(toolbar(button))) return read(null);
      const root = () => ui.one(ui.exact('MF;' + name));
      ui.need(!root(), 'COLLABORATION_MENU_ALREADY_OPEN');
      const masks = new Set();
      const rememberMasks = menu => menuMasks(menu).forEach(mask => masks.add(mask));
      const closed = () => !root() && !Array.from(masks).some(ui.visible);
      const dismiss = async () => {
        const menu = root();
        if (menu) {
          guard();
          ui.need(clear(null, menu), 'COLLABORATION_MENU_BLOCKED');
          rememberMasks(menu);
          const target = menu.contains(document.activeElement) ? document.activeElement : menu;
          target.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true,
          }));
        }
        if (!closed()) await wait(closed, 'COLLABORATION_MENU_OPEN');
      };
      cleanups.push(dismiss);
      click(toolbar(button));
      try {
        const menu = await wait(root, 'COLLABORATION_MENU_UNAVAILABLE');
        ui.need(clear(null, menu), 'COLLABORATION_MENU_BLOCKED');
        rememberMasks(menu);
        return await read(menu);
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
        return view === find(prefix + ';' + formName) && clear() && view;
      }, 'COLLABORATION_FORM_UNAVAILABLE');
      return read(form);
    };
    const observeTab = async (button, formName, read) => {
      const form = target => target?.Controller?.FController?.FView?.el?.dom;
      extraTab = target => {
        const name = form(target)?.getAttribute('data-tid');
        return name === formName || name?.endsWith(';' + formName);
      };
      cleanups.push(async () => {
        guard();
        if (workspace.getActiveTab() !== card) click(tab);
        await wait(() => workspace.getActiveTab() === card, 'COLLABORATION_TAB_CHANGED');
        await show(active);
      });
      click(button);
      return read(await wait(() => {
        const currentCard = workspace.getActiveTab();
        return extraTab(currentCard) && ui.visible(form(currentCard)) && clear() && form(currentCard);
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
        try { await cleanup(); } catch { cleanupComplete = false; }
      }
      try {
        ui.requireSession({writable: false, allowNested: true});
        ui.need(current() === active && clear(), 'COLLABORATION_CLEANUP_UNCONFIRMED');
      } catch {
        cleanupComplete = false;
      }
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
  const code = error?.message;
  return {
    status: effectPossible || !cleanupComplete ? 'AMBIGUOUS' : 'NOT_APPLIED',
    code: /^[A-Z][A-Z_]+$/.test(code ?? '') ? code : 'COLLABORATION_UNCONFIRMED',
    effectPossible,
    cleanupComplete,
  };
}
