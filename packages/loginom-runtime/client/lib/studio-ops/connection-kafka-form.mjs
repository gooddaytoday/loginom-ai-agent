export function kafkaSubmissionError(draft, enteredPassword, command) {
  if (draft.blockedProperties) return 'KAFKA_PROPERTY_BLOCKED';
  if ((draft.protocol === 'SASL_PLAINTEXT' || draft.protocol === 'SASL_SSL') &&
      (!draft.username?.trim() || !enteredPassword?.trim() || draft.password !== enteredPassword ||
       /^\*+$/.test(enteredPassword) || enteredPassword.includes(String.fromCharCode(27)))) {
    return 'KAFKA_SASL_INCOMPLETE';
  }
  if (command !== 'apply' && !draft.brokers?.trim()) return 'KAFKA_BROKERS_REQUIRED';
  return null;
}

export function bindKafkaForm(ui, spec, select, allowedProperty) {
  const names = {
    brokers: 'edtServer;ValueControl', label_mode: 'cbxConnectionTitleMode',
    title: 'fldLabel', comment: 'fldDescription',
    protocol: 'AuthForm;pedSecurityProtocol;ValueControl', mechanism: 'AuthForm;pedSaslMechanism;ValueControl',
    username: 'AuthForm;pedUsername;ValueControl', password: 'AuthForm;pedPassword;ValueControl',
    cert_path: 'AuthForm;pedSSLCert;ValueControl', key_path: 'AuthForm;pedSSLKey;ValueControl',
    key_password: 'AuthForm;pedSSLKeyPassword;ValueControl',
  };
  const enums = { protocol: spec.protocols, mechanism: spec.mechanisms };
  return (root, tid, wizard, blocks) => {
    const find = name => ui.inside(root, tid + ';' + name);
    const field = name => ui.native(find(names[name]));
    const input = name => field(name)?.inputEl?.dom;
    const secretInput = name => input(name)?.matches('input[type="password"]') ? input(name) : null;
    const read = name => {
      if (spec.secretFields.includes(name)) return undefined;
      const raw = field(name)?.getValue?.();
      if (name === 'label_mode') return raw === true ? 'auto' : raw === false ? 'manual' : undefined;
      return enums[name] ? enums[name][raw] : raw === null ? '' : raw;
    };
    const grid = ui.native(find('ParametersList;grdParams'));
    const store = grid?.getStore?.();
    const inspected = ui.readCompleteStoreRows(store);
    let records = inspected.complete ? inspected.items : null;
    if (inspected.reason === 'store_count_or_limit') {
      const data = store.getData?.();
      const rows = data?.items;
      const source = data?.getSource?.();
      const full = source?.items;
      const total = store.getTotalCount?.();
      const proxy = store.getProxy?.();
      // A local deletion can leave the last loaded total ahead of the complete current collection.
      if (Number.isSafeInteger(total) && Array.isArray(rows) && total > rows.length &&
          !store.isBufferedStore && store.isLoading?.() !== true && store.getRemoteFilter?.() !== true &&
          rows.length === store.getCount?.() && rows.length <= 200) {
        const sourceMatchesRows = Array.isArray(full) && full.length === rows.length &&
          new Set(full).size === rows.length && full.every(record => rows.includes(record));
        if (proxy?.$className === 'bg.ext.CollectionProxy') {
          const range = store.getRange?.();
          if (store.$className === 'Ext.data.Store' && proxy.enablePaging === false &&
              store.isLoaded?.() === true && store.complete === true && store.loadCount >= 1 &&
              Array.isArray(range) && range.length === rows.length && rows.every((record, i) => range[i] === record) &&
              (source == null ? store.isFiltered?.() === false : sourceMatchesRows)) {
            records = rows.slice();
          }
        } else if (proxy?.$className === 'Ext.data.proxy.Memory' && proxy.enablePaging !== true &&
            (full === undefined ? store.isFiltered?.() !== true : sourceMatchesRows)) {
          records = rows.slice();
        }
      }
    }
    // ParametersList is a bounded local store even when ExtJS has no load receipt.
    if (inspected.reason === 'store_not_loaded') {
      const range = store?.getRange?.();
      if (store?.isLoaded === undefined && store?.loadCount === undefined && store?.complete === undefined &&
          Array.isArray(range) && range.length === store?.getCount?.() && range.length <= 200 &&
          !(store.getTotalCount?.() > range.length) && !store.isFiltered?.()) {
        records = range;
      }
    }
    const params = records?.map(record => [record.get('Name'), record.get('Value')]);
    const gridView = grid?.getView?.();
    const selected = () => grid?.getSelectionModel?.()?.getSelection?.();
    const selectedIndexes = indices => {
      const current = selected();
      return current?.length === indices.length && indices.every(index => current.includes(records?.[index]));
    };
    const rowNode = index => {
      const row = records?.[index];
      const element = row && gridView?.getNode?.(row);
      return element && gridView.getRecord?.(element) === row ? element : null;
    };
    const gridControl = ([command, index, column]) => {
      if (command === 'gridAdd') return select(find('ParametersList;btnAdd'));
      if (command === 'gridDelete' || command === 'gridCell') {
        const row = rowNode(index);
        const name = command === 'gridDelete' ? 'colDelete' : column === 0 ? 'colName' : 'colValue';
        const cellTid = new RegExp(';' + name + '_\\d+$');
        return row && select(ui.one(ui.all('[data-tid]', row).filter(el =>
          cellTid.test(el.getAttribute('data-tid') ?? ''))), undefined, row);
      }
      if (command === 'gridRow') return select(rowNode(index));
      if (command === 'gridDeleteSelected' && selectedIndexes(index)) return select(find('ParametersList;btnDelete'));
      if (command === 'gridMove' && selectedIndexes([index])) {
        return select(find('ParametersList;' + (column === 'up' ? 'btnMoveUp' : 'btnMoveDown')));
      }
      if (command === 'gridClear') return select(find('ParametersList;btnDeleteAll'));
      return null;
    };
    const control = ([command, name, value]) => {
      if (command === 'input') {
        return select(spec.secretFields.includes(name) ? secretInput(name) : input(name), field(name));
      }
      if (command === 'picker') return select(find(names[name] + ';trg_picker'), field(name));
      if (command === 'resetTitle') return select(find('fldLabel;trg_trgReturnDefaultConnectionTitle'));
      if (command === 'test') return select(find('btnTestConnection'));
      if (command === 'option') {
        const cmp = field(name), picker = cmp?.isExpanded && cmp.getPicker?.();
        const view = picker?.el?.dom;
        const wire = name === 'label_mode' ? value === 'auto' : enums[name]?.indexOf(value);
        if (!ui.visible(view)) return null;
        const overlay = ui.classifyOverlays({ ownedWizard: wizard });
        if (overlay.blockingMasks.some(blocks) ||
            overlay.foreignDialogs.some(el => el !== view) ||
            overlay.menus.some(el => el !== view && !view.contains(el))) return null;
        const row = ui.one((cmp.getStore?.()?.getRange?.() ?? []).filter(record => record.get(cmp.valueField) === wire));
        const el = row && (picker.getNode?.(row) ??
          ui.one(ui.all('.x-boundlist-item', view).filter(item => ui.text(item) === String(row.get(cmp.displayField)))));
        return el && view.contains(el) && select(el);
      }
      return gridControl([command, name, value]);
    };
    function snapshot() {
      if (!params || !params.every(pair => pair.every(value => typeof value === 'string'))) return null;
      const values = Object.fromEntries(Object.keys(names).filter(name => !spec.secretFields.includes(name))
        .map(name => [name, read(name)]));
      if (Object.values(values).some(value => typeof value !== 'string')) return null;
      return { values, params, blockedProperties: params.some(([name, value]) => !allowedProperty(name, value)) };
    }
    function submitError(guard, enteredPassword, command) {
      const state = snapshot();
      if (!state) return 'KAFKA_FORM_UNAVAILABLE';
      const { protocol, username, brokers } = state.values;
      return guard({ protocol, username, brokers, password: secretInput('password')?.value,
        blockedProperties: state.blockedProperties }, enteredPassword, command);
    }
    return { control, read, params, records, selectedIndexes, snapshot, submitError, secretInput };
  };
}

export async function editKafkaProperties(gesture, read, until, properties, caPath) {
  async function editPair(change) {
    await until('gridBefore');
    const count = await until('gridCount');
    if (change.action === 'clear') {
      if (!count) return;
      if (await read('gridClear')) await gesture('gridClear', undefined, { arm: 'gridClear' });
      else {
        await gesture('gridRow', [0], { button: 'right', arm: 'gridMenu' });
        await gesture('gridMenuClear', undefined, { arm: 'gridClear' });
      }
      await gesture('gridClearYes');
      await until('gridCheck', change);
      return;
    }
    if (change.action === 'delete_selected' || change.action === 'delete' && change.via && change.via !== 'cell') {
      const indices = change.indices ?? [change.index];
      if (indices.some(index => index >= count)) throw Error('KAFKA_PROPERTY_INDEX');
      await gesture('gridRow', [indices[0]]);
      if (change.selection === 'shift') {
        await gesture('gridRow', [indices.at(-1)], { modifiers: ['Shift'] });
      } else {
        for (const index of indices.slice(1)) await gesture('gridRow', [index], { modifiers: ['ControlOrMeta'] });
      }
      if (change.via === 'menu') {
        await gesture('gridRow', [indices[0]], { button: 'right', arm: 'gridMenu' });
        await gesture('gridMenuDelete', indices);
      } else await gesture('gridDeleteSelected', [indices]);
      await until('gridCheck', change);
      return;
    }
    const index = change.action === 'add' ? count : change.index;
    if ((change.action !== 'add' && index >= count) || (change.action === 'add' && count >= 200) ||
        (change.action === 'move' && (change.direction === 'up' ? index === 0 : index === count - 1))) {
      throw Error('KAFKA_PROPERTY_INDEX');
    }
    if (change.action === 'add') {
      await gesture('gridAdd');
      await until('gridCheck', change);
    }
    if (change.action === 'add' || change.action === 'edit') {
      for (const [column, text] of [change.name, change.value].entries()) {
        await gesture('gridCell', [index, column], { method: 'dblclick' });
        await gesture('gridEditor', undefined, { method: 'fill', fill: text, key: change.discard ? 'Escape' : 'Enter' });
      }
    }
    if (change.action === 'delete') await gesture('gridDelete', [index]);
    if (change.action === 'move') {
      await gesture('gridRow', [index]);
      await gesture('gridMove', [index, change.direction]);
    }
    await until('gridCheck', { ...change, written: true });
  }

  for (const change of properties) await editPair(change);
  if (caPath !== undefined) {
    const { index } = await until('findCA');
    await editPair({ action: index === null ? 'add' : 'edit', index, name: 'ssl.ca.location', value: caPath });
  }
}
