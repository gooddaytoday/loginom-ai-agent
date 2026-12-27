export function triggersVariables(stage, ctx) {
  const {ui, input, state, nested, element, field, enabled, click, rows, readLocalStore, picker, bySuffix, windowButton} = ctx;
  const {need, native, one, all, hitPoint} = ui;
  const windows = {select_dest: 'DestVariablesSelector', add: 'JobNewVariableEditor',
    edit: 'JobVariableModifyEditor', edit_multi: 'JobMultiVariableEditor'};
  const suffixByType = {1: 'cbx', 2: 'datetimefield', 3: 'num', 4: 'Int64Field', 5: 'txt'};
  const integer = /^[+-]?\d+$/;
  if (stage === 'match') {
    need(!nested, 'The variable editor is still open');
    return {matches: input.rows.every(row => matchesVariableValue(row, input.requested, input.requestedType))};
  }
  const grid = field('grdVariables');
  const records = () => grid.getStore().getRange();
  if (stage === 'open') {
    need(!nested, 'Another variable editor is already open');
    const button = element({select_dest: 'btnSelectDestVariables', add: 'btnAddVariable',
      edit: 'btnEditVariable', edit_multi: 'btnEditVariable'}[input]);
    if (input === 'select_dest' && !enabled(native(button))) return {unavailable: true};
    if (!hitPoint(button)) return null;
    state.variableCommand = input;
    state.nestedTid = 'MF;ModalWindow_' + windows[input];
    state.nestedEditor = null;
    state.requestedNames = false;
    button.click();
    return true;
  }
  if (stage === 'closed') {
    if (nested) return null;
    state.destRefresh?.dispose();
    state.destRefresh = null;
    state.nestedTid = null;
    state.nestedEditor = null;
    return true;
  }
  if (!nested) return null;
  need(native(nested)?.$className === 'bg.ext.view.ModalWindow' &&
    (!state.nestedEditor || state.nestedEditor === nested), 'The nested variable editor changed');
  const apply = windowButton(nested, state.nestedTid, 'Apply');
  const cancel = windowButton(nested, state.nestedTid, 'Cancel');
  if (stage === 'ready') {
    if (!hitPoint(cancel)) return null;
    state.nestedEditor = nested;
    return true;
  }
  need(state.nestedEditor === nested, 'The nested editor has not been verified');
  if (stage === 'cancel') {
    state.destRefresh?.dispose();
    state.destRefresh = null;
    return click(cancel);
  }

  if (state.variableCommand === 'select_dest') {
    const selector = one([...nested.querySelectorAll('[data-tid]')].map(native).filter(cmp =>
      cmp?.$className === 'bg.app.scheduler.view.DestVariablesSelector'), 'destination selector');
    const destGrid = selector?.getView && selector?.getStore ? selector : one(
      [...nested.querySelectorAll('[data-tid]')].map(native).filter(cmp => cmp?.getView && cmp?.getStore), 'destination grid');
    const store = destGrid?.getStore();
    const ready = store && !store.isLoading?.();
    if (stage === 'refreshed') {
      const before = state.destRefresh;
      need(before, 'Destination refresh was not started');
      if (before.failed) {
        before.dispose();
        state.destRefresh = null;
        throw Error('Destination variables refresh failed');
      }
      const masked = all('.x-mask, .x-mask-msg', nested).some(mask => mask.matches('.x-mask-msg') || ui.text(mask));
      // Warming an already empty selector may emit no store event.
      const now = Date.now();
      const stayedEmpty = before.beforeCount === 0 && store?.getCount?.() === 0;
      const complete = ready && !masked && (before.done || store.loadCount > before.loadCount ||
        stayedEmpty && now - before.startedAt >= 600);
      if (!complete && !(input?.deadline != null && now >= input.deadline)) return null;
      before.dispose();
      state.destRefresh = null;
      if (!complete) throw Error('Destination variables refresh timed out');
      return true;
    }
    if (!ready) return null;
    if (stage === 'refresh') {
      const button = bySuffix(nested, 'btnRefresh');
      if (!hitPoint(button)) return null;
      let subscribed = typeof store.on === 'function' && typeof store.un === 'function';
      const dispose = () => {
        if (!subscribed) return;
        subscribed = false;
        for (const [event, listener] of Object.entries(listeners)) store.un(event, listener);
      };
      const refresh = {loadCount: store.loadCount, beforeCount: store.getCount?.(), startedAt: Date.now(),
        done: false, failed: false, dispose};
      const complete = () => { refresh.done = true; };
      const listeners = {
        datachanged: complete,
        refresh: complete,
        load: (_store, _records, successful) => {
          if (successful === false) {
            refresh.failed = true;
            dispose();
            return;
          }
          complete();
        },
      };
      state.destRefresh = refresh;
      if (subscribed) for (const [event, listener] of Object.entries(listeners)) store.on(event, listener);
      button.click();
      return true;
    }
    const items = rows(store, ['Index', 'Name', 'DisplayName', 'DataType', 'Value', 'Selected']);
    if (!items) return null;
    if (stage === 'candidates') return {items};
    if (stage === 'dest_bulk') {
      return click(bySuffix(nested, {select_all: 'btnSelectAll', deselect_all: 'btnDeselectAll',
        invert: 'btnInvertSelected'}[input]));
    }
    if (stage === 'dest_name' || stage === 'dest_name_confirm') {
      const record = one(store.getRange().filter(entry => entry.data.Name === input.name), 'destination variable');
      need(record, 'Destination variable is missing');
      if (record.data.Selected === input.selected) return {done: true};
      if (stage === 'dest_name_confirm') return null;
      const view = destGrid.getView();
      const node = view.getNode(record);
      need(node && view.getRecord(node) === record, 'Destination variable is not rendered');
      const cell = one(all('[data-tid]', node).filter(el => /;colSelect(?:_.*)?$/.test(el.getAttribute('data-tid'))),
        'destination checkbox cell');
      const checkbox = cell?.querySelector('.x-grid-checkcolumn') ?? cell;
      checkbox?.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
      const point = hitPoint(checkbox);
      return point ? {point} : null;
    }
    if (stage === 'dest_apply') {
      const chosen = items.filter(item => item.Selected);
      need(JSON.stringify(chosen.map(item => item.Name)) === JSON.stringify(input), 'Destination selection changed');
      if (!chosen.length) {
        need(!enabled(native(apply)), 'Empty destination selection unexpectedly allows Apply');
        return {empty: true};
      }
      return click(apply);
    }
    throw Error('Unknown destination selector step');
  }

  const name = native(bySuffix(nested, 'edtName'));
  const nullField = native(bySuffix(nested, 'cbxNullValue'));
  const widget = /;pgcValue;(txt|cbx|datetimefield|num|Int64Field)$/;
  const valueField = () => {
    const el = one(all('[data-tid]', nested).filter(el => widget.test(el.getAttribute('data-tid'))),
      'variable value field');
    return {el, cmp: native(el)};
  };
  const typeList = () => one(all('[data-tid]').filter(el =>
    /;pgcValue;(?:txt|cbx|datetimefield|num|Int64Field);boundlist$/.test(el.getAttribute('data-tid'))),
    'pgcValue boundlist');
  need(name && nullField, 'The variable editor fields are unavailable');
  if (state.variableCommand === 'edit_multi')
    need(!enabled(name) && name.getValue() === null, 'Multi-edit would change a variable name');
  if (stage === 'set_name') {
    need(enabled(name) && !name.readOnly, 'The variable name field is disabled');
    const invalid = nameError(input.name, input.originalNames);
    if (invalid) return {invalid};
    name.setValue(input.name);
    name.inputEl?.dom?.blur();
    return true;
  }
  if (stage === 'name_open') {
    if (ui.visible(name.getPicker?.()?.el?.dom)) return true;
    return click(bySuffix(nested, 'edtName;trg_picker'));
  }
  if (stage === 'name_pick') {
    const list = name.getPicker?.();
    if (!ui.visible(list?.el?.dom)) return null;
    const store = list.getStore?.();
    const complete = readLocalStore(store, {maxItems: 200});
    if (store?.isLoading?.()) return null;
    need(complete.complete, 'The variable name list is incomplete');
    if (state.requestedNames && complete.items.some(item => item.data.Value === '\0')) return null;
    if (!complete.items.some(item => item.data.Value?.Name === input) && !state.requestedNames) {
      const fetch = one(complete.items.filter(item => item.data.Value === '\0'), 'load variable names item');
      if (fetch) {
        if (!click(list.getNode?.(fetch))) return null;
        state.requestedNames = true;
        return {loading: true};
      }
    }
    return picker(name, 'edtName;boundlist', 'Name', input);
  }
  if (stage === 'null') {
    if (nullField.getValue() === input) return true;
    if (!click(bySuffix(nested, 'cbxNullValue;DisplayEl'))) return null;
    need(nullField.getValue() === input, 'The variable NULL setting did not take effect');
    return true;
  }
  if (stage === 'type_open') {
    const trigger = one(all('[data-tid]', nested).filter(el =>
      /;pgcValue;(?:txt|cbx|datetimefield|num|Int64Field);trg_SetDataTypeTrigger$/.test(el.getAttribute('data-tid'))),
      'variable type trigger');
    if (!trigger) return null;
    if (!enabled(native(trigger) ?? trigger) || trigger.closest('.bg-trigger-disabled')) {
      if (input?.locked) {
        const {el, cmp} = valueField();
        if (el?.getAttribute('data-tid').endsWith(';pgcValue;' + suffixByType[input.valueType]) && enabled(cmp))
          return {already: true};
        if (enabled(cmp)) return {invalid: 'The requested variable type is incompatible with the destination type.'};
      }
      need(false, 'The variable type trigger is disabled');
    }
    const point = hitPoint(trigger);
    return point ? {point} : null;
  }
  if (stage === 'type_pick') {
    const list = native(typeList());
    if (!list) return null;
    const complete = readLocalStore(list.getStore?.(), {maxItems: 10, allowLocalFilter: true});
    need(complete.complete, 'The variable type list is incomplete');
    const record = one(complete.items.filter(item => item.data.Value === input), 'variable type');
    need(record, 'Requested variable type is absent');
    const point = hitPoint(list.getNode?.(record));
    return point ? {point} : null;
  }
  if (stage === 'type_ready') {
    if (typeList()) return null;
    const {el, cmp} = valueField();
    return el?.getAttribute('data-tid').endsWith(';pgcValue;' + suffixByType[input]) && enabled(cmp) ? true : null;
  }
  if (stage === 'value') {
    const {el, cmp} = valueField();
    need(enabled(cmp) && !cmp.readOnly, 'The variable value field is disabled');
    const suffix = el.getAttribute('data-tid').match(widget)[1];
    const value = parseVariableValue(suffix, input);
    const type = {cbx: 'boolean', datetimefield: 'datetime', num: 'numeric', Int64Field: 'integer', txt: 'string'}[suffix];
    if (value === undefined) return {invalid: 'Invalid ' + type + ' variable value'};
    if (suffix === 'datetimefield' || suffix === 'num' || suffix === 'Int64Field') {
      cmp.focus?.();
      cmp.inputEl?.dom?.focus?.();
    }
    cmp.setValue(value);
    cmp.inputEl?.dom?.blur?.();
    if (cmp.isValid?.() === false || cmp.getActiveError?.() || cmp.getErrors?.().length)
      return {invalid: 'Studio rejected the ' + type + ' variable value'};
    return true;
  }
  if (stage === 'apply') {
    if (state.variableCommand !== 'edit_multi') {
      name.inputEl?.dom?.blur();
      const current = name.getValue();
      const text = typeof current === 'object' && current ? current.Name : current;
      const invalid = nameError(text, input.originalNames);
      if (invalid) return {invalid};
      if (name.isValid?.() !== true || name.getActiveError?.())
        return {invalid: 'Studio rejected the variable name as an invalid identifier.'};
    }
    return click(apply);
  }
  throw Error('Unknown variable editor step');

  function nameError(text, originalNames) {
    if (typeof text !== 'string' || !text.trim()) return 'A variable name is required.';
    if (/\s/.test(text)) return 'A variable name cannot contain whitespace.';
    if (records().some(({data}) => !originalNames.includes(data.Name) && data.Name.toLowerCase() === text.toLowerCase()))
      return 'That variable name already exists (case-insensitive).';
    return null;
  }

  function parseVariableValue(suffix, input) {
    switch (suffix) {
      case 'cbx':
        if (typeof input === 'boolean') return input;
        if (input === 'true' || input === 'false') return input === 'true';
        return undefined;
      case 'datetimefield':
        return parseDateTime(input);
      case 'num': {
        const text = typeof input === 'string' ? input.trim() : '';
        const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
        const number = typeof input === 'number' ? input : decimal.test(text) ? Number(text) : NaN;
        return Number.isFinite(number) ? number : undefined;
      }
      case 'Int64Field': {
        if (typeof input === 'number' && Number.isInteger(input)) return input;
        const text = typeof input === 'string' ? input.trim() : '';
        return integer.test(text) ? text : undefined;
      }
      case 'txt':
        return ['string', 'number', 'boolean'].includes(typeof input) ? String(input) : undefined;
      default:
        return undefined;
    }
  }

  function parseDateTime(input) {
    if (input instanceof Date) return input.getMilliseconds() === 0 ? input : undefined;
    if (typeof input !== 'string') return undefined;
    const text = input.trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.0+)?)?(Z|[+-](\d{2}):(\d{2}))?$/.exec(text);
    if (!match) return undefined;
    const [, y, m, d, h, min, s = '0', zone, offsetHours = '0', offsetMinutes = '0'] = match;
    const [year, month, day, hour, minute, second] = [y, m, d, h, min, s].map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59 ||
        Number(offsetHours) > 23 || Number(offsetMinutes) > 59) return undefined;

    // Validate the calendar fields independently of the timezone offset.
    const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day ||
        check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second)
      return undefined;
    if (!zone) return new Date(year, month - 1, day, hour, minute, second);
    return new Date(y + '-' + m + '-' + d + 'T' + h + ':' + min + ':' + s.padStart(2, '0') + zone);
  }

  function matchesVariableValue({DataType, Value}, requested, requestedType) {
    const suffix = suffixByType[DataType];
    let expected = parseVariableValue(suffix, requested);
    if (requestedType === 3 && DataType === 4) {
      // Studio can store a whole Float as Integer. Preserve exact integer text when supplied.
      const number = parseVariableValue('num', requested);
      if (!Number.isInteger(number)) return false;
      expected ??= number;
    }
    const actual = parseVariableValue(suffix, Value);
    if (expected === undefined || actual === undefined) return false;
    switch (DataType) {
      case 1:
        return actual === expected;
      case 2:
        return actual.getTime() === expected.getTime();
      case 3:
        return String(Value) === String(expected);
      case 4: {
        const actualText = String(Value);
        const expectedText = String(expected);
        return actualText === expectedText ||
          integer.test(actualText) && integer.test(expectedText) && BigInt(actualText) === BigInt(expectedText);
      }
      case 5:
        return Value === expected;
      default:
        return false;
    }
  }
}
