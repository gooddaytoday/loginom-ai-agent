export function bindOracle(task, runtime, bindDialog, bindList, bindTest, bindEditors, guid, sensitive, sqliteValue, spec) {
  const ui = runtime(task);
  const { prefix, card } = ui.requireSession();
  const dialogTask = task.parameters.action === 'update'
    ? { ...task, parameters: { ...task.parameters, finish: 'apply' } } : task;
  const dialog = bindDialog(dialogTask, runtime, bindList, task, guid, sensitive, [], sqliteValue);
  const base = prefix + ';ConnectionsViewWizard';
  const wizard = prefix + ';WizardModelConnectionForm';
  const provider = wizard + ';OracleUniDACDBConnectionWizard';
  const icon = 'bg-vendor-icon-oracleunidacdbconnection';
  const exact = (name, root = document) => ui.inside(root, name);
  const locator = (element, cmp = ui.native(element)) => {
    if (!ui.visible(element) || element.disabled || element.readOnly || cmp?.disabled || cmp?.readOnly
      || element.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) return null;
    const tid = element.getAttribute('data-tid');
    return element.id ? '#' + CSS.escape(element.id) + ':visible'
      : tid && exact(tid) === element ? '[data-tid=' + JSON.stringify(tid) + ']:visible' : null;
  };
  const vendor = base + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>Oracle;TreeText';
  const modalOwner = () => [card.el?.dom, card.Controller.FController?.FView?.el?.dom];
  const test = bindTest(ui, dialog, locator, wizard, modalOwner);
  let beforeCreate, testedWizard, updateStore, updateLayout, updateVisibility, originalTitle;
  const listLayout = view => {
    const grouper = view.ListView.isGrouping === false ? null : view.Store.getGrouper?.();
    const sorters = view.Store.getSorters?.();
    const active = sorters?.items ?? [sorters?.first?.()].filter(Boolean);
    const key = item => [item?.getProperty?.(), item?.getDirection?.()];
    return { group: key(grouper), sort: active.map(key) };
  };
  const canVerifyUpdate = store => {
    const filters = store?.getFilters?.()?.items;
    const source = store && globalThis.bg.ext.GetStoreSource(store);
    // The shared restoration does not account for address-driven changes to filter membership.
    return Array.isArray(filters) && filters.every(filter => filter.getDisabled?.() === true)
      && source?.getCount?.() === store.getCount?.();
  };
  const cards = async () => {
    const inventory = await dialog('inventory');
    if (!inventory) return null;
    const view = card.Controller.FController, store = view.Store;
    const source = globalThis.bg.ext.GetStoreSource(store);
    const rows = source?.getRange?.();
    if (!Array.isArray(rows) || rows.length !== inventory.total_count) return null;
    const data = await Promise.all(rows.map(async ({ data }) => ({
      connection_id: guid(data.Data) ?? guid(await (data.Data?.get_Guid?.() ?? data.Data?.Guid)),
      oracle: data.IconCls === icon, status: spec.statuses[data.ConnectionStatus], blank: data.ConnectionPath === '',
    })));
    if (view !== card.Controller.FController || view.Store !== store || source !== globalThis.bg.ext.GetStoreSource(store)
      || data.some(entry => !entry.connection_id || !entry.status)
      || new Set(data.map(entry => entry.connection_id)).size !== data.length
      || !rows.every((row, i) => row === source.getRange()[i])) return null;
    if (task.parameters.action === 'update') {
      const index = data.findIndex(entry => entry.connection_id === guid(task.parameters.connection_id));
      originalTitle = rows[index]?.data.Title;
    }
    return data;
  };

  return async (command, value) => {
    if (command.startsWith('oracleTest')) return test(command, value);
    if (!command.startsWith('oracle')) return dialog(command, value);
    if (command === 'oracleCards') return value === 'before' ? beforeCreate : cards();
    if (command === 'oracleUpdateExposure') {
      if (!await dialog('listQuiet')) return false;
      const view = card.Controller.FController;
      if (!canVerifyUpdate(view.Store) || typeof originalTitle !== 'string') return false;
      updateStore = view.Store;
      updateLayout = listLayout(view);
      updateVisibility = value;
      return true;
    }
    if (command === 'oracleVerifyLayout') {
      if (!updateLayout) return true;
      return await dialog('verifyView')
        && JSON.stringify(listLayout(card.Controller.FController)) === JSON.stringify(updateLayout);
    }
    if (command === 'oracleVendor') {
      if (!await dialog('listQuiet')) return null;
      const catalog = await dialog('catalog');
      if (!catalog?.some(item => item.provider_name === 'Oracle' && item.icon_cls === icon)) return null;
      const leaf = exact(vendor);
      if (!leaf) return null;
      beforeCreate ??= await cards();
      return beforeCreate && locator(leaf);
    }
    if (command === 'oracleConfig') {
      if (!await dialog('selectedCard')) return null;
      const status = await dialog('targetStatus');
      return status && (status === 'on') === value && dialog('button', 'btnConfigConnection');
    }
    if (command === 'oracleListTest') {
      if (!await dialog('selectedCard') || await dialog('targetStatus') === 'on') return null;
      return dialog('button', 'btnTestConnection');
    }
    if (command === 'oracleListConnect') {
      if (!await dialog('selectedCard') || await dialog('targetStatus') !== value) return null;
      return dialog('button', 'btnConnect');
    }
    if (!await dialog('ownedWizard')) return null;
    const root = exact(wizard);
    const panel = exact(provider, root);
    if (!ui.native(panel)) return null;
    const overlays = ui.classifyOverlays({ ownedWizard: root, expectedModal: root });
    const ending = suffix => ui.one(ui.all('[data-tid]', suffix.startsWith('ped') ? panel : root)
      .filter(el => el.getAttribute('data-tid').endsWith(';' + suffix)));
    if (command === 'oracleTnsInput' || command === 'oracleTnsChoices') {
      const path = ui.native(ending('pedDatabasePath;ValueControl'));
      const picker = path?.isExpanded && path.getPicker?.();
      const pickerRoot = picker?.el?.dom;
      if (!ui.visible(pickerRoot) || overlays.foreignDialogs.length || overlays.blockingMasks.length
        || overlays.menus.some(menu => menu !== pickerRoot && !pickerRoot.contains(menu))) return null;
      if (command === 'oracleTnsInput') return locator(path.inputEl?.dom, path);
      const store = ui.readCompleteStoreRows(picker.getStore?.());
      return store.complete ? { count: store.items.length } : null;
    }
    if (overlays.hasBlockingOverlay) return null;
    if (command === 'oracleApplyExposure') {
      if (!canVerifyUpdate(updateStore)) return false;
      const canMove = field => (updateVisibility.hiddenCount > 0 && updateLayout.group[0] === field)
        || (updateVisibility.hidden && updateVisibility.count > 1 && updateLayout.sort.some(([key]) => key === field));
      const blankTitle = value.labelMode === 'manual' && value.title === '';
      // The list can store a blank title which reopens as Oracle in the wizard.
      if (blankTitle && originalTitle === 'Oracle' && canMove('Title')) return false;
      const reopenedTitle = blankTitle ? 'Oracle' : value.title;
      return !value.pathChanged || !canMove('ConnectionPath') || (value.titleEdited && reopenedTitle !== originalTitle);
    }
    if (command === 'oracleConfirmExposure') {
      // Oracle has already verified the full applied draft, including Studio's title normalization.
      return await dialog('rememberFields') && dialog('appliedFields');
    }
    if (command === 'oraclePinTestWizard') {
      testedWizard = { root, panel, controller: card.Controller.FController };
      return true;
    }
    if (command === 'oracleSnapshot' && !await dialog('snapshot')) return null;
    if (command === 'oracleDirectAddressHint') {
      const path = ui.native(ending('pedDatabasePath;ValueControl'));
      const hint = path?.getEmptyText?.() ?? path?.emptyText ?? path?.inputEl?.dom?.getAttribute('placeholder');
      const formats = ['host[:port]/ServiceName', 'host:port:SID'];
      return typeof hint === 'string' && formats.every(format => hint.includes(format)) ? formats : null;
    }
    if (command === 'oracleTnsPicker') return locator(ending('pedDatabasePath;ValueControl;trg_picker'));
    if (command === 'oracleButton') {
      if (value === 'test') return locator(ending('btnTestConnection'));
      if (value === 'execute') return locator(ending('btnExecute'));
      const done = ending('btnDone');
      if (value === 'done') {
        if (!canVerifyUpdate(updateStore)) return null;
        if (task.parameters.test_oci_before_apply && (testedWizard?.root !== root || testedWizard.panel !== panel
          || testedWizard.controller !== card.Controller.FController)) return null;
        return ui.text(done) === 'Готово' && locator(done);
      }
      const warning = ending('pedDatabasePath')?.getAttribute('data-errorqtip')
        ?? ending('btnError')?.getAttribute('data-qtip');
      return canVerifyUpdate(updateStore) && ui.text(done) === 'Всё равно продолжить'
        && warning?.includes('Не указана строка подключения') && locator(done);
    }
    return bindEditors(ui, root, panel, locator, spec)(command, value);
  };
}

export function bindOracleEditors(ui, root, panel, locator, spec) {
  const ending = suffix => ui.one(ui.all('[data-tid]', suffix.startsWith('ped') ? panel : root)
    .filter(el => el.getAttribute('data-tid').endsWith(';' + suffix)));
  return (command, value) => {
    const field = name => {
      const component = ui.native(ending(spec.controls[name]));
      if (!component) return null;
      if (typeof component.getValue !== 'function') return null;
      const value = component.getValue();
      const raw = value === null && spec.privateFields.includes(name) ? '' : value;
      const input = component.inputEl?.dom;
      const isBoolean = typeof raw === 'boolean' && name !== 'label_mode';
      const target = isBoolean ? ending(spec.controls[name] + ';DisplayEl') ?? input : input;
      const editable = name === 'label_mode' ? Boolean(locator(ending('cbxConnectionTitleMode;trg_picker'))) : Boolean(locator(target, component) && !input?.disabled);
      return { value: name === 'label_mode' && typeof raw === 'boolean' ? raw ? 'auto' : 'manual' : raw,
        editable, selector: editable ? locator(target, component) : null };
    };
    if (command === 'oracleField') {
      const state = field(value);
      return state && { value: state.value, editable: state.editable };
    }
    if (command === 'oracleToggle' || command === 'oracleInput') return field(value)?.selector;
    if (command === 'oracleSnapshot') {
      const entries = Object.keys(spec.controls).map(name => [name, field(name)]);
      for (const [name, state] of entries) {
        const expected = spec.privateFields.includes(name) || name === 'label_mode' ? 'string'
          : name.endsWith('_timeout') ? 'number' : 'boolean';
        if (!state || !(expected === 'number' ? (state.value === null
          || Number.isInteger(state.value) && state.value >= 0 && state.value <= 2073600) : typeof state.value === expected)) return null;
      }
      const password = ui.native(ending('pedPassword;ValueControl'));
      if (!password?.inputEl?.dom) return null;
      return {
        values: Object.fromEntries(entries.map(([name, state]) => [name, state.value])),
        editable: Object.fromEntries(entries.map(([name, state]) => [name, state.editable])),
        password_masked: password.inputEl.dom.type === 'password',
        password_editable: Boolean(locator(password.inputEl.dom, password)),
        tns_picker: Boolean(locator(ending('pedDatabasePath;ValueControl;trg_picker'))),
      };
    }
    return null;
  };
}
