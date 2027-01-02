export async function packagePropertiesSession(ui, task, operate) {
  const { writable, operationId } = task;
  const prep = globalThis.__loginomDockPreparationV1;
  const entries = prep?.packagePropertiesReceipts ?? new Map();
  const existing = entries.get(operationId);
  let entry = existing;
  let context = existing?.context;
  const finish = (status, details = {}) => ({ status, ...details });
  const refuse = (code) => {
    throw Error(code);
  };
  const active = () => context.controller.Node?.data?.node;
  const guard = (routes = entry.routes) => {
    const { app, prepare, owner, main, conn, pkg, card, tab, controller } = context;
    const path = pkg.PackageFileName
      ? '/' + pkg.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '')
      : null;
    if (
      Date.now() >= task.deadline ||
      location.origin !== task.origin ||
      location.pathname !== task.pathname ||
      globalThis.__loginomDockPreparationV1 !== prep ||
      prep.document !== document ||
      prep.stepActivation ||
      prep.receipts.get(task.sourceOperation) !== prepare ||
      prepare.stepSession !== owner ||
      prep.connectionGuard?.get(task.sessionId)?.pending ||
      [...prep.receipts.values()].some((r) => r.restore?.pending || r.restore?.replaced) ||
      app.Version !== task.build ||
      main.FMapTree.FServerConnection !== conn ||
      conn.Connected !== true ||
      main.FReconnecting === true ||
      conn.Session !== owner.nativeSession ||
      conn.FRemoteSession !== owner.remote ||
      conn.FSession !== owner.local ||
      conn.UserName !== task.account ||
      path !== task.packagePath ||
      main.Items.Workspace.getActiveTab() !== card ||
      card.Controller !== controller ||
      card.tab.el.dom !== tab ||
      !ui.visible(tab) ||
      !tab.classList.contains('x-tab-active') ||
      !routes.has(active())
    ) {
      refuse('PACKAGE_PROPERTIES_WORKSPACE_CHANGED');
    }
    if (writable && pkg.ReadOnly !== false) {
      refuse('PACKAGE_PROPERTIES_READ_ONLY');
    }
  };
  const wait = async (check, label, ms = 3800) => {
    const limit = Math.min(Date.now() + ms, task.deadline - 150);
    do {
      guard();
      const result = await check();
      if (result !== null && result !== undefined && result !== false) return result;
      await new Promise((resolve) => setTimeout(resolve, 35));
    } while (Date.now() < limit);
    refuse(label);
  };
  const readStoreRows = (store, { maxItems = 200 } = {}) => {
    const result = ui.readCompleteStoreRows(store, { maxItems });
    if (
      result.reason !== 'store_not_loaded' ||
      store.isLoaded?.() !== false ||
      store.loadCount !== 0 ||
      store.isLoading?.() !== false
    ) {
      return result;
    }
    const collection = store.getData?.();
    const items = collection?.items;
    const count = store.getCount?.();
    const total = store.getTotalCount?.();
    if (
      !Array.isArray(items) ||
      items.length !== count ||
      !(total >= 0 && total <= count) ||
      count > maxItems
    ) {
      return result;
    }
    const source = collection.getSource?.();
    if (source) {
      if (!Array.isArray(source.items) || source.items.length !== count) return result;
      const remaining = new Set(source.items);
      if (!items.every((record) => remaining.delete(record)) || remaining.size) return result;
    } else if (store.isFiltered?.() === true) {
      return result;
    }
    return { complete: true, reason: null, items: [...items] };
  };
  const isOnscreen = (el) => !el.closest('.x-hidden-offsets');
  const visible = (el) => ui.visible(el) && isOnscreen(el);
  const isMsgbox = (el) =>
    /^msgbox(?:-\d+)?$/.test(el.getAttribute('data-tid') ?? '') ||
    ui.all('[data-tid]', el).some(
      (child) => isOnscreen(child) && /^msgbox(?:-\d+)?;/.test(child.getAttribute('data-tid') ?? ''),
    );
  const matching = (name, root) => {
    const floating = /^(?:msgbox|mn)(?:;|$)/.test(name);
    return ui.one(
      ui.all('[data-tid]', root).filter((el) => {
        if (!isOnscreen(el)) return false;
        const tid = el.getAttribute('data-tid');
        if (floating) return tid?.replace(/^(msgbox|mn)-\d+(?=;|$)/, '$1') === name;
        return tid === name || tid?.endsWith(';' + name);
      }),
      name,
    );
  };
  const popup = (name) => {
    entry.expectedDialogs.add(name);
    const el = name === 'msgbox'
      ? ui.one(ui.classifyOverlays({ prep }).dialogs.filter(isOnscreen).filter(isMsgbox), name)
      : matching(name);
    if (el) entry.dialogs.add(el);
    return el;
  };
  const ready = (modal = null) => {
    const overlay = ui.classifyOverlays({ prep, expectedModal: modal });
    const owns = (root) =>
      [...entry.dialogs].some((el) => el === root || el.contains(root) || root.contains(el));
    const view = context.controller.FController?.FView?.el?.dom;
    const masked = overlay.blockingMasks.some((el) => {
      const backdrop =
        el.matches('.x-mask:not(.x-mask-msg):not(.bg-mask-message)') && !ui.text(el);
      const dimmed =
        modal &&
        !modal.contains(el) &&
        (view?.contains(el) || owns(el)) &&
        el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)');
      return !backdrop && !dimmed;
    });
    return (
      !masked &&
      (modal ? overlay.foreignDialogs.filter(isOnscreen).every(owns) : !overlay.dialogs.some(isOnscreen)) &&
      !overlay.menus.length
    );
  };
  const unavailable = (el, cmp = ui.native(el)) =>
    !el ||
    !visible(el) ||
    el.disabled === true ||
    cmp?.isDisabled?.() === true ||
    cmp?.disabled === true ||
    Boolean(
      el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'),
    );
  const click = (el, { modal = null, effect = false } = {}) => {
    guard();
    if (unavailable(el) || !ready(modal)) refuse('PACKAGE_PROPERTIES_CONTROL_UNAVAILABLE');
    if (effect) entry.effect = true;
    el.click();
  };
  const navigate = async (node) => {
    guard();
    if (active() === node) return;
    const navigationReady = () => ready() && ![...entry.dialogs].some(visible);
    await wait(navigationReady, 'PACKAGE_PROPERTIES_NAVIGATION_BLOCKED');
    const record = await wait(() => {
      const current = context.controller.FMapStore?.GetNodeByRef(node);
      return current?.data?.node === node && navigationReady() ? current : null;
    }, 'PACKAGE_PROPERTIES_NAVIGATION_UNAVAILABLE');
    entry.routes.add(node);
    await context.controller.DoShowNode(record);
    await wait(() => active() === node, 'PACKAGE_PROPERTIES_NAVIGATION_UNCONFIRMED');
  };
  const canvas = () =>
    context.controller.FController instanceof context.app.ModelForm &&
    context.controller.FController.FDiagram?.FmxGraph?.container ===
      matching(context.prefix + ';ModelForm;cmpDiagram') &&
    Boolean(matching(context.prefix + ';ModelForm;cmpDiagram'));
  const close = async (dialog, button = 'btnCancel') => {
    if (!visible(dialog)) return;
    click(typeof button === 'string' ? matching(button, dialog) : button, { modal: dialog });
    await wait(() => !visible(dialog), 'PACKAGE_PROPERTIES_DIALOG_OPEN');
  };
  const restore = async () => {
    guard();
    const windows = ui.classifyOverlays({ prep }).dialogs.filter(isOnscreen).filter(
      (dialog) =>
        entry.dialogs.has(dialog) ||
        (entry.expectedDialogs.has('msgbox') && isMsgbox(dialog)) ||
        entry.expectedDialogs.has(dialog.getAttribute('data-tid')?.split(';').at(-1)),
    );
    const dialogs = new Set([...entry.dialogs].filter((d) => visible(d) && !windows.includes(d)));
    for (const dialog of windows) {
      dialogs.add(dialog);
      entry.dialogs.add(dialog);
    }
    const closingOrder = [...dialogs].reverse();
    closingOrder.sort((left, right) => Number(isMsgbox(right)) - Number(isMsgbox(left)));
    for (const dialog of closingOrder) {
      if (!visible(dialog)) continue;
      const button = await wait(() => {
        if (!visible(dialog)) return true;
        const dismiss =
          ['msgbox;tlb;cancel', 'msgbox;tlb;no', 'btnCancel', 'msgbox;tlb;ok']
            .map((name) => matching(name, dialog))
            .find((el) => el && !unavailable(el)) ?? ui.one(ui.all('.x-tool-close', dialog));
        return dismiss && ready(dialog) ? dismiss : null;
      }, 'PACKAGE_PROPERTIES_DIALOG_OPEN');
      if (button !== true) await close(dialog, button);
    }
    await wait(() => ready(), 'PACKAGE_PROPERTIES_NAVIGATION_BLOCKED');
    await navigate(entry.returnTo);
    return await wait(() => ready() && canvas(), 'PACKAGE_PROPERTIES_SCENARIO_NOT_READY');
  };

  try {
    if (task.verifyOnly) {
      if (!entry || !context) {
        return finish('AMBIGUOUS', {
          code: 'PACKAGE_PROPERTIES_CHECKPOINT_UNAVAILABLE',
          effectPossible: writable,
          cleanupComplete: false,
        });
      }
      guard();
      if (
        entry.result &&
        active() === entry.returnTo &&
        canvas() &&
        ready() &&
        ![...entry.dialogs].some(visible)
      ) {
        return entry.result;
      }
      if (!entry.effect && (await restore())) {
        return finish('NOT_APPLIED', { code: 'PACKAGE_PROPERTIES_NOT_APPLIED' });
      }
      return finish('AMBIGUOUS', {
        code: 'PACKAGE_PROPERTIES_UNCONFIRMED',
        effectPossible: entry.effect,
        cleanupComplete: false,
      });
    }
    if (entry) refuse('PACKAGE_PROPERTIES_CHECKPOINT_UNAVAILABLE');
    context = ui.requireSession({ writable: false });
    entry = {
      context,
      routes: new Set([context.workflow]),
      returnTo: context.workflow,
      dialogs: new Set(),
      expectedDialogs: new Set(),
      effect: false,
    };
    if (writable && context.pkg.ReadOnly === true) {
      if (!canvas() || !ready()) return finish('NOT_APPLIED', { code: 'PACKAGE_PROPERTIES_WORKSPACE_BUSY' });
      return finish('NOT_APPLIED', { code: 'PACKAGE_PROPERTIES_READ_ONLY' });
    }
    if (!canvas() || !ready()) {
      return finish('NOT_APPLIED', { code: 'PACKAGE_PROPERTIES_WORKSPACE_BUSY' });
    }
    prep.packagePropertiesReceipts = entries;
    if (entries.size >= 128) entries.delete(entries.keys().next().value);
    entries.set(operationId, entry);
    const output = await operate({
      ui,
      task,
      context,
      entry,
      guard,
      wait,
      matching,
      popup,
      visible,
      ready,
      click,
      navigate,
      close,
      canvas,
      refuse,
      unavailable,
      readStoreRows,
    });
    if (!(await restore())) refuse('PACKAGE_PROPERTIES_SCENARIO_NOT_READY');
    entry.result = finish('SUCCEEDED', {
      output: {
        document_id: task.parameters.document_id,
        workflow_id: task.parameters.workflow_id,
        action: task.parameters.action,
        package_saved: false,
        ...output,
      },
      effectPossible: output.applied === true,
    });
    return entry.result;
  } catch (error) {
    let clean = !entry;
    try {
      if (entry && context) clean = await restore();
    } catch {}
    const effectPossible = entry?.effect === true;
    const code = /^PACKAGE_PROPERTIES_[A-Z_]+$/.test(error?.message ?? '')
      ? error.message
      : 'PACKAGE_PROPERTIES_UNCONFIRMED';
    const result = finish(!effectPossible && clean ? 'NOT_APPLIED' : 'AMBIGUOUS', {
      code,
      effectPossible,
      cleanupComplete: clean,
    });
    if (entry && clean && !effectPossible) entry.result = result;
    return result;
  }
}

export async function packagePropertiesInStudio(api) {
  const {
    ui,
    task,
    context,
    entry,
    guard,
    wait,
    matching,
    popup,
    visible,
    ready,
    click,
    navigate,
    close,
    canvas,
    refuse,
    unavailable,
    readStoreRows,
  } = api;
  const { pkg, prep, prefix } = context;
  const input = task.parameters;
  const action = input.action;

  const appView = () => context.controller.FController?.FView?.el?.dom;
  const control = (root, name) => ui.native(matching(name, root));
  const field = (root, name) => {
    const cmp = control(root, name);
    if (!cmp) refuse('PACKAGE_PROPERTIES_FIELD_UNAVAILABLE');
    return cmp;
  };
  const message = (root) =>
    ui.text(matching('msgbox;cnt;cnt;cmp', root) ?? matching('msgbox;cnt;cnt', root) ?? root);
  const textDisabled = (cmp) =>
    unavailable(cmp.el?.dom, cmp) ||
    cmp.readOnly === true ||
    cmp.inputEl?.dom?.readOnly === true;
  // ExtJS non-editable ComboBoxes set inputEl.readOnly=true while remaining selectable.
  const comboDisabled = (cmp) =>
    unavailable(cmp.el?.dom, cmp) || cmp.readOnly === true;
  const checkboxDisabled = (cmp) =>
    unavailable(cmp.el?.dom, cmp) ||
    cmp.readOnly === true ||
    cmp.inputEl?.dom?.disabled === true;
  const form = async () =>
    await wait(() => {
      const root = matching(prefix + ';PackagesListForm');
      return root && root === appView() && ready() ? root : null;
    }, 'PACKAGE_PROPERTIES_LIST_UNAVAILABLE');
  const dialog = async () =>
    await wait(() => {
      const root = popup('PackageForm');
      return root && ready(root) ? root : null;
    }, 'PACKAGE_PROPERTIES_DIALOG_UNAVAILABLE');
  const rows = async (root) =>
    await wait(() => {
      const cmp = control(root, 'grdPackagesList');
      const result = readStoreRows(cmp?.getStore?.());
      return result.complete ? { cmp, records: result.items } : null;
    }, 'PACKAGE_PROPERTIES_STORE_INCOMPLETE');
  const selectPackage = async (root) => {
    const table = await rows(root);
    const owned = table.records.filter(
      (row) => row.data.PackageNode === pkg || row.data.Data === pkg,
    );
    const candidates = owned.length
      ? owned
      : table.records.filter((row) => row.data.Name === pkg.DisplayName);
    if (candidates.length !== 1) refuse('PACKAGE_PROPERTIES_TARGET_NOT_UNIQUE');
    const record = candidates[0];
    const selection = table.cmp.getSelectionModel?.() ?? table.cmp.getView?.()?.getSelectionModel?.();
    if (selection?.getSelection?.().length === 1 && selection.getSelection()[0] === record) return;
    const rowEl = (table.cmp.getView?.() ?? table.cmp).getNode?.(record);
    const suffix = record.data.Name;
    const target =
      (rowEl &&
        (matching('colName_' + suffix, rowEl) ??
          ui.one(
            ui
              .all('[data-tid]', rowEl)
              .filter((el) => el.getAttribute('data-tid').split(';').at(-1).startsWith('colName_')),
          ))) ??
      matching('colName_' + suffix, root);
    if (!target) refuse('PACKAGE_PROPERTIES_ROW_UNAVAILABLE');
    click(target);
    const selected = selection?.getSelection?.();
    if (selected?.length !== 1 || selected[0] !== record) {
      refuse('PACKAGE_PROPERTIES_SELECTION_UNVERIFIED');
    }
  };
  const openProperties = async (root) => {
    await selectPackage(root);
    const edit = await wait(() => {
      const el = matching('btnEdit', root);
      return el && !unavailable(el) && ready() ? el : null;
    }, 'PACKAGE_PROPERTIES_CONTROL_UNAVAILABLE');
    click(edit);
    return await dialog();
  };
  const localeDisplay = (cmp, value) => {
    const store = readStoreRows(cmp.getStore?.(), { maxItems: 1000 });
    if (store.complete) {
      const hit = store.items.find(
        (record) => String(record.data?.Name ?? record.get?.(cmp.valueField) ?? '') === value,
      );
      if (hit) {
        const display = hit.data?.DisplayText ?? hit.data?.text ?? hit.get?.(cmp.displayField);
        if (display !== undefined && display !== null) return String(display);
      }
    }
    return typeof cmp.getRawValue === 'function' ? String(cmp.getRawValue() ?? '') : '';
  };
  const parseDeactivationCode = (raw) =>
    [0, 1, 2].find((code) => raw === code || raw === String(code));
  const readSnapshot = (modal) => {
    const name = field(modal, 'edtName');
    const version = field(modal, 'edtVersion');
    const locale = field(modal, 'cbxLocale');
    const deactivate = field(modal, 'cbxDeactivateUpstreamOnCompletion');
    const binary = field(modal, 'chbBinaryCmpUniqValues');
    const baseStorage = field(modal, 'chbUseBasePackageFileStorage');
    const markdown = field(modal, 'chbMarkdownEnabled');
    const localeCode = locale.getValue() == null ? null : String(locale.getValue());
    const deactivateValue = parseDeactivationCode(deactivate.getValue());
    if (deactivateValue === undefined) {
      refuse('PACKAGE_PROPERTIES_VALUE_UNSUPPORTED');
    }
    return {
      read_only: pkg.ReadOnly === true,
      apply_disabled: unavailable(matching('btnApply', modal)),
      properties: {
        name: String(name.getValue() ?? ''),
        version: String(version.getValue() ?? ''),
        locale: localeCode,
        locale_display: localeCode === null ? null : localeDisplay(locale, localeCode),
        deactivate_upstream_on_completion: deactivateValue,
        binary_cmp_uniq_values: binary.getValue() === true,
        use_base_package_file_storage: baseStorage.getValue() === true,
        markdown_enabled: markdown.getValue() === true,
      },
      disabled: {
        name: textDisabled(name),
        version: textDisabled(version),
        locale: comboDisabled(locale),
        deactivate_upstream_on_completion: comboDisabled(deactivate),
        binary_cmp_uniq_values: checkboxDisabled(binary),
        use_base_package_file_storage: checkboxDisabled(baseStorage),
        markdown_enabled: checkboxDisabled(markdown),
      },
    };
  };
  const propsEqual = (left, right) => {
    const keys = [
      'name',
      'version',
      'locale',
      'deactivate_upstream_on_completion',
      'binary_cmp_uniq_values',
      'use_base_package_file_storage',
      'markdown_enabled',
    ];
    return keys.every((key) => left[key] === right[key]);
  };
  const editText = (modal, tid, value) => {
    const cmp = field(modal, tid);
    if (textDisabled(cmp)) refuse('PACKAGE_PROPERTIES_FIELD_READONLY');
    guard();
    cmp.setValue(value);
    cmp.fireEvent?.('blur', cmp);
    cmp.validate?.();
    const invalidClass =
      cmp.el?.dom?.classList?.contains('x-form-invalid-field') ||
      cmp.inputEl?.dom?.classList?.contains('x-form-invalid-field');
    if (cmp.isValid?.() === false || invalidClass) refuse('PACKAGE_PROPERTIES_FIELD_INVALID');
    if (String(cmp.getValue() ?? '') !== value) refuse('PACKAGE_PROPERTIES_FIELD_UNVERIFIED');
  };
  const chooseLocale = (modal, target) => {
    const cmp = field(modal, 'cbxLocale');
    if (comboDisabled(cmp)) refuse('PACKAGE_PROPERTIES_FIELD_READONLY');
    const store = readStoreRows(cmp.getStore?.(), { maxItems: 1000 });
    const matches = store.items.filter((record) => {
      const data = record.data ?? {};
      const values = [
        data.Name,
        data.DisplayText,
        data.text,
        data[cmp.valueField],
        data[cmp.displayField],
      ];
      return values.some((item) => item !== undefined && item !== null && String(item) === target);
    });
    if (!store.complete || matches.length !== 1) refuse('PACKAGE_PROPERTIES_CHOICE_UNAVAILABLE');
    guard();
    const record = matches[0];
    const expected = String(record.data?.Name ?? record.get?.(cmp.valueField) ?? '');
    if (typeof cmp.select === 'function') {
      cmp.select(record);
      cmp.fireEvent?.('select', cmp, record);
    } else {
      cmp.setValue(expected);
    }
    if (String(cmp.getValue() ?? '') !== expected) refuse('PACKAGE_PROPERTIES_CHOICE_UNVERIFIED');
  };
  const chooseDeactivation = (modal, code) => {
    const cmp = field(modal, 'cbxDeactivateUpstreamOnCompletion');
    if (comboDisabled(cmp)) refuse('PACKAGE_PROPERTIES_FIELD_READONLY');
    const store = readStoreRows(cmp.getStore?.(), { maxItems: 20 });
    const matches = store.items.filter(
      (record) => parseDeactivationCode(record.data?.Value ?? record.get?.(cmp.valueField)) === code,
    );
    if (!store.complete || matches.length !== 1) refuse('PACKAGE_PROPERTIES_CHOICE_UNAVAILABLE');
    guard();
    const record = matches[0];
    if (typeof cmp.select === 'function') {
      cmp.select(record);
      cmp.fireEvent?.('select', cmp, record);
    } else {
      cmp.setValue(code);
    }
    if (parseDeactivationCode(cmp.getValue()) !== code) refuse('PACKAGE_PROPERTIES_CHOICE_UNVERIFIED');
  };
  const toggleCheckbox = (modal, tid, target) => {
    const cmp = field(modal, tid);
    if (checkboxDisabled(cmp)) refuse('PACKAGE_PROPERTIES_FIELD_READONLY');
    if ((cmp.getValue() === true) === target) return;
    if (!ready(modal)) refuse('PACKAGE_PROPERTIES_CONTROL_UNAVAILABLE');
    guard();
    const displayEl = matching(tid + ';DisplayEl', modal);
    const inputEl = matching(tid + ';InputEl', modal) ?? cmp.inputEl?.dom;
    const clickTarget =
      displayEl && !unavailable(displayEl) ? displayEl : inputEl && !unavailable(inputEl) ? inputEl : null;
    if (clickTarget) click(clickTarget, { modal });
    if ((cmp.getValue() === true) !== target) {
      if (!ready(modal)) refuse('PACKAGE_PROPERTIES_CONTROL_UNAVAILABLE');
      if (typeof cmp.setValue === 'function') cmp.setValue(target);
    }
    if ((cmp.getValue() === true) !== target) refuse('PACKAGE_PROPERTIES_FIELD_UNVERIFIED');
  };
  const reopenAndRead = async (root) => {
    const reopenedModal = await openProperties(root);
    const snapshot = readSnapshot(reopenedModal);
    await close(reopenedModal, 'btnCancel');
    return snapshot;
  };

  await navigate(pkg.ParentNode);
  const root = await form();
  const modal = await openProperties(root);
  const before = readSnapshot(modal);

  if (action === 'read') {
    await close(modal, 'btnCancel');
    return {
      ...before,
      applied: false,
      cancelled: false,
      confirmation_prompted: false,
      confirmation_text: null,
    };
  }

  // E216/E8002: chbMarkdownEnabled may stay enabled on read-only packages while btnApply is disabled.
  if (before.read_only || before.apply_disabled) {
    await close(modal, 'btnCancel');
    refuse('PACKAGE_PROPERTIES_READ_ONLY');
  }

  if (input.name !== undefined) editText(modal, 'edtName', input.name);
  if (input.version !== undefined) editText(modal, 'edtVersion', input.version);
  if (input.locale !== undefined) chooseLocale(modal, input.locale);
  if (input.deactivate_upstream_on_completion !== undefined) {
    chooseDeactivation(modal, input.deactivate_upstream_on_completion);
  }
  if (input.binary_cmp_uniq_values !== undefined) {
    toggleCheckbox(modal, 'chbBinaryCmpUniqValues', input.binary_cmp_uniq_values);
  }
  if (input.use_base_package_file_storage !== undefined) {
    toggleCheckbox(modal, 'chbUseBasePackageFileStorage', input.use_base_package_file_storage);
  }
  if (input.markdown_enabled !== undefined) {
    toggleCheckbox(modal, 'chbMarkdownEnabled', input.markdown_enabled);
  }

  const expected = readSnapshot(modal);
  if (input.apply === false) {
    await close(modal, 'btnCancel');
    const reopened = await reopenAndRead(root);
    if (!propsEqual(reopened.properties, before.properties)) {
      refuse('PACKAGE_PROPERTIES_CANCEL_UNVERIFIED');
    }
    return {
      ...reopened,
      applied: false,
      cancelled: true,
      confirmation_prompted: false,
      confirmation_text: null,
      draft_validated: true,
    };
  }

  entry.expectedDialogs.add('msgbox');
  const applyButton = await wait(() => {
    const el = matching('btnApply', modal);
    return el && !unavailable(el) && ready(modal) ? el : null;
  }, 'PACKAGE_PROPERTIES_CONTROL_UNAVAILABLE');
  click(applyButton, { modal, effect: true });

  const outcome = await wait(() => {
    const msg = popup('msgbox');
    if (msg && visible(msg)) {
      if (!ready(msg)) return null;
      const confirmBtn = matching('msgbox;tlb;yes', msg) ?? matching('msgbox;tlb;ok', msg);
      const cancelBtn = matching('msgbox;tlb;cancel', msg) ?? matching('msgbox;tlb;no', msg);
      const readyButtons =
        Boolean(confirmBtn || cancelBtn) &&
        (!confirmBtn || !unavailable(confirmBtn)) &&
        (!cancelBtn || !unavailable(cancelBtn));
      return readyButtons ? { msg, confirmBtn, cancelBtn } : null;
    }
    if (!visible(modal) && ready()) return { closed: true };
    return null;
  }, 'PACKAGE_PROPERTIES_APPLY_UNCONFIRMED');

  let confirmationPrompted = false;
  let confirmationText = null;
  if (outcome.msg) {
    const { msg, confirmBtn, cancelBtn } = outcome;
    const text = message(msg);
    if (confirmBtn && cancelBtn) {
      const isLocaleConfirmation =
        input.locale !== undefined &&
        expected.properties.locale !== before.properties.locale &&
        text.trim().length > 0 &&
        /локал|locale/i.test(text);
      if (!isLocaleConfirmation) {
        click(cancelBtn, { modal: msg });
        await wait(() => !visible(msg) && visible(modal), 'PACKAGE_PROPERTIES_DIALOG_OPEN');
        await close(modal, 'btnCancel');
        const reopened = await reopenAndRead(root);
        if (propsEqual(reopened.properties, before.properties)) {
          entry.effect = false;
        }
        refuse('PACKAGE_PROPERTIES_UNEXPECTED_CONFIRMATION');
      }
      confirmationPrompted = true;
      confirmationText = text;
      if (input.confirm_locale_change === false) {
        click(cancelBtn, { modal: msg });
        await wait(() => !visible(msg) && visible(modal), 'PACKAGE_PROPERTIES_DIALOG_OPEN');
        await close(modal, 'btnCancel');
        const reopened = await reopenAndRead(root);
        if (!propsEqual(reopened.properties, before.properties)) {
          refuse('PACKAGE_PROPERTIES_CANCEL_UNVERIFIED');
        }
        entry.effect = false;
        return {
          ...reopened,
          applied: false,
          cancelled: true,
          confirmation_prompted: true,
          confirmation_text: confirmationText,
          draft_validated: true,
        };
      }
      click(confirmBtn, { modal: msg, effect: true });
      await wait(() => !visible(msg) && !visible(modal) && ready(), 'PACKAGE_PROPERTIES_APPLY_UNCONFIRMED');
    } else {
      if (confirmBtn && !unavailable(confirmBtn)) {
        click(confirmBtn, { modal: msg });
        await wait(() => !visible(msg), 'PACKAGE_PROPERTIES_DIALOG_OPEN');
      }
      await close(modal, 'btnCancel');
      const reopened = await reopenAndRead(root);
      if (propsEqual(reopened.properties, before.properties)) {
        entry.effect = false;
      }
      refuse('PACKAGE_PROPERTIES_APPLY_REJECTED');
    }
  }

  const persisted = await reopenAndRead(root);
  if (!propsEqual(persisted.properties, expected.properties)) {
    refuse('PACKAGE_PROPERTIES_UNVERIFIED');
  }

  const result = {
    ...persisted,
    applied: true,
    cancelled: false,
    confirmation_prompted: confirmationPrompted,
    confirmation_text: confirmationText,
  };
  if (
    input.name !== undefined &&
    input.name !== before.properties.name &&
    task.workflowRef?.navigation_path?.length >= 3
  ) {
    await navigate(context.workflow);
    await wait(canvas, 'PACKAGE_PROPERTIES_SCENARIO_NOT_READY');
    const source = task.workflowRef;
    const expectedPath = source.navigation_path;
    const breadcrumbs = await wait(() => {
      const path = ui
        .all('[data-tid]')
        .filter((el) => el.getAttribute('data-tid').startsWith(prefix + ';cnrNaviMode;b.s_'))
        .map((el) => ({ tid: el.getAttribute('data-tid'), label: ui.text(el) }));
      if (path.length !== expectedPath.length) return null;
      if (path[0].tid !== expectedPath[0].tid || path[0].label !== expectedPath[0].label) return null;
      if (path[1].tid !== expectedPath[1].tid || path[1].label !== expectedPath[1].label) return null;
      if (path[2].label !== persisted.properties.name) return null;
      if (!path.slice(3).every((crumb, idx) => crumb.label === expectedPath[idx + 3].label)) {
        return null;
      }
      return path;
    }, 'PACKAGE_PROPERTIES_BREADCRUMBS_UNVERIFIED');
    for (const receipt of prep.receipts.values()) {
      if (receipt.workflowId === source.workflow_id) receipt.crumbs = breadcrumbs;
    }
    result.workflow_ref = { ...source, navigation_path: breadcrumbs };
  }
  return result;
}
