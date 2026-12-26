export function soapWizard(rt, {task, step, arg}, graph, inspectorPanel, inspectorRecords) {
  const q = task.parameters;
  const session = rt.requireSession({writable:task.writable, allowNested:true});
  const {app, active, workflow, model, prefix, prep} = session;
  const fail = failure => ({failure});
  const base = prefix + ';WizrdMCF';
  const wizard = rt.one(rt.exact(base));
  if (active === workflow) {
    return wizard ? null : graph(rt, {task, step}, session, inspectorPanel, inspectorRecords);
  }
  // The wizard DOM and active node can settle in either order.
  if (!wizard && active instanceof app.WizardTreeNode) return null;
  const owner = active?.ParentNode;
  rt.need(wizard && model?.FView?.el?.dom === wizard && active instanceof app.WizardTreeNode
    && owner?.ParentNode === workflow && owner.FGuid === q.node_id
    && owner.FModelNode && owner.FModelNode === model.FModelNode, 'SOAP wizard owner');
  const tid = el => el.getAttribute('data-tid');
  const at = (scope, suffix) => rt.one(rt.all('[data-tid]', scope).filter(el => tid(el).endsWith(';' + suffix)), suffix);
  const own = name => rt.inside(wizard, base + ';' + name);
  const pages = task.pages.map(name => [name, own(name)]).filter(([, el]) => el);
  if (!pages.length) return null;
  const [page, area] = rt.one(pages, 'active SOAP page');
  if (arg?.page && page !== arg.page) return fail('SOAP_PAGE_CHANGED');
  const matchesPage = expected => page === expected;
  const [method, request, response, faults, headers, additional, done] = task.pages.slice(2);
  const soapPages = [method, request, response, faults, headers];
  const soapView = [...wizard.querySelectorAll('[data-tid]')].some(el => soapPages.some(name => tid(el) === base + ';' + name))
    || page === additional && Boolean(at(area, 'pedDumpRequest;ValueControl') && at(area, 'pedUseResponseStub;ValueControl'));
  const owned = prep.soapRequestWizard;
  if (!soapView && !(owned?.nodeId === q.node_id && (!owned.root || owned.root === wizard))) {
    return fail('SOAP_WIZARD_TYPE_UNAVAILABLE');
  }
  prep.soapRequestWizard = {nodeId:q.node_id, root:wizard};
  const xml = [request, response, faults].includes(page);
  const qtip = name => own(name)?.getAttribute('data-qtip')?.trim() ?? '';
  const diagnostic = qtip('btnError');
  const warning = /\b3004\b/.test(diagnostic) ? 'SOAP_XML_3004'
    : qtip('btnNext') === 'Всё равно далее' ? 'SOAP_CONTINUE_ANYWAY'
    : diagnostic ? 'SOAP_WIZARD_WARNING' : null;
  const warningKind = /не выбрано ни одного узла.*импорт.*ответ|ответ сервиса не настроен/i.test(diagnostic)
    ? 'response_fields_required'
    : /подключени.{0,30}не\s*активно|не\s*активно.{0,30}подключени/i.test(diagnostic) ? 'connection_inactive'
    : /переход запрещен|переход запрещён/i.test(diagnostic) ? 'transition_forbidden'
    : /метод не выбран/i.test(diagnostic) ? 'method_required' : null;
  const overlays = rt.classifyOverlays({prep, ownedWizard:wizard});
  if (overlays.dialogs.some(dialog => /\b3004\b/.test(rt.text(dialog)) && /libxml2|schema|схем/i.test(rt.text(dialog)))) {
    return fail('SOAP_XML_3004');
  }
  const result = (state = {}) => ({page, warning, state:warningKind ? {...state, warning_kind:warningKind} : state});
  const modal = rt.one(overlays.dialogs, 'SOAP modal');
  // Verify the close prompt with the same mask exceptions as the wizard page.
  const closeNo = modal && rt.inside(modal, 'msgbox;tlb;no');
  const closeYes = modal && rt.inside(modal, 'msgbox;tlb;yes');
  const closeMessage = modal && (rt.inside(modal, 'msgbox;cnt;cnt') ?? rt.inside(modal, 'msgbox;cnt;cnt;cmp'));
  const closeConfirm = ['cancel', 'keep_editing'].includes(q.action)
    && rt.text(closeNo) === 'Нет' && rt.text(closeYes) === 'Да' && rt.hitPoint(closeYes)
    && !rt.inside(modal, 'msgbox;tlb;cancel')
    && rt.text(closeMessage ?? modal).includes('Вы действительно хотите закрыть мастер настройки?');
  const linkConfirm = modal && (
    q.action === 'clear_links' && /Удалить все связи\s*\?/.test(rt.text(modal))
    || q.action === 'auto_link' && /автоматическ.{0,50}(связ|сопостав)/i.test(rt.text(modal))
  );
  const stubDialog = q.action === 'settings' && modal && tid(modal) === 'OpenDialogForm'
    && rt.native(modal)?.$className === 'bg.filedialog.view.OpenDialogForm';
  const allowedModal = closeConfirm || linkConfirm || stubDialog ? modal : null;
  const blockers = allowedModal ? rt.classifyOverlays({prep, ownedWizard:wizard, expectedModal:allowedModal}) : overlays;
  const disabledControlMask = mask => {
    const parent = mask.parentElement;
    if (!parent || rt.native(parent)?.disabled !== true || rt.text(mask)
      || !mask.matches('.x-mask:not(.x-mask-msg):not(.bg-mask-message)')) return false;
    const control = tid(parent);
    // The input-port delete column can remain masked after the wizard advances.
    if (wizard.contains(parent) && control === base + ';TuneDataSourceInputPortWizard;colTargetDelete') return true;
    return area.contains(parent) && (
      /;(colDelete|colTargetDelete)$/.test(control ?? '')
      || page === method && control === base + ';RequestMethodWizard;trpServices'
    );
  };
  const blockingMask = mask => !(mask === wizard && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
    && !disabledControlMask(mask);
  if (blockers.foreignDialogs.length || blockers.menus.length || blockers.blockingMasks.some(blockingMask)) {
    // Surface the condition without forwarding potentially sensitive server or header details.
    return step === 'read' && blockers.foreignDialogs.length ? fail('SOAP_DIALOG_OPEN') : null;
  }
  if (allowedModal) {
    if (closeConfirm && step === 'read') return {...result(), close_confirmation:true};
    if (closeConfirm && step === 'close_confirm') return rt.hitPoint(q.action === 'cancel' ? closeYes : closeNo);
    if (linkConfirm && step === 'links_confirm') {
      const yes = rt.inside(modal, 'msgbox;tlb;yes');
      return rt.text(yes) === 'Да' ? rt.hitPoint(yes) : null;
    }
    if (!stubDialog) return null;
    if (step === 'stub_dialog') return true;
    if (step === 'stub_open') return rt.hitPoint(rt.inside(modal, 'OpenDialogForm;btnOpen'));
    if (step !== 'stub_file') return null;
  }

  const fieldComponent = element => {
    for (let el = element; el && (wizard.contains(el) || modal?.contains(el)); el = el.parentElement) {
      const cmp = rt.native(el);
      if (typeof cmp?.getValue === 'function') return cmp;
    }
    return null;
  };
  const disabled = (element, cmp) => element.disabled || cmp?.isDisabled?.() || cmp?.disabled
    || element.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]');
  const enabled = element => element && !disabled(element, fieldComponent(element));
  const inputValue = element => fieldComponent(element)?.getValue?.() ?? element?.value ?? null;
  const scalar = value => ['string', 'number', 'boolean'].includes(typeof value) ? value : null;
  const choose = (element, value, commit, variable = false) => {
    if (!enabled(element)) return null;
    const cmp = fieldComponent(element);
    if (!cmp) return null;
    const store = cmp.getStore?.();
    const records = store?.getRange?.() ?? [];
    let selected = value;
    let record;
    if (store && value !== null) {
      record = rt.one(records.filter(candidate =>
        candidate.get(cmp.valueField) === value || candidate.get(cmp.displayField) === value), 'SOAP combo choice');
      if (!record && cmp.forceSelection === true) {
        return fail(element === at(area, 'pedTimeZone;ValueControl') && !records.length
          ? 'SOAP_TIME_ZONE_EMPTY' : 'SOAP_VALUE_UNAVAILABLE');
      }
      if (!record && variable) return fail('SOAP_VARIABLE_UNAVAILABLE');
      selected = record ? record.get(cmp.valueField) : value;
    }
    const before = cmp.getValue();
    const same = Object.is(before, selected)
      || (before === null && selected === -1 && tid(element).endsWith(';pedTimeout;ValueControl'));
    if (same && (!commit || typeof selected !== 'string')) return {same:true};
    if (commit) {
      if (typeof cmp.focus === 'function') cmp.focus();
      else element.focus?.();
      if (record && typeof cmp.select === 'function') cmp.select(record, true);
      else {
        rt.need(typeof cmp.setValue === 'function', 'SOAP field write');
        cmp.setValue(selected);
      }
    }
    return {same};
  };
  if (step === 'stub_file') return choose(at(modal, 'edtFileName'), arg.value, arg.commit);
  if (step === 'stub_verified') {
    const actual = inputValue(at(area, 'pedResponseStub;ValueControl'));
    return typeof actual === 'string' && actual.replace(/^\/+/, '') === arg.value.replace(/^\/+/, '');
  }
  if (step === 'stub_picker') return page === additional && rt.hitPoint(at(area, 'pedResponseStub;ValueControl;trg_picker'));

  const dumpSafe = () => {
    const find = suffix => rt.one([...wizard.querySelectorAll('[data-tid]')].filter(el =>
      tid(el).includes(';AdditionalParamsWizard;') && tid(el).endsWith(';' + suffix)), suffix);
    const enabled = inputValue(find('pedDumpRequest;ValueControl'));
    const folder = inputValue(find('pedDumpRequestFolder;ValueControl'));
    return enabled === false || enabled === true && typeof folder === 'string' && /[^/\\.\s]/.test(folder);
  };
  if (step === 'navigate') {
    if (q.action === 'next' && warning === 'SOAP_XML_3004') return fail(warning);
    if (q.action === 'next' && page === additional && !dumpSafe()) return fail('SOAP_DUMP_FOLDER_REQUIRED');
    if (q.action === 'next' && warning && q.allow_warning !== true) return fail(warning);
    return rt.hitPoint(own(q.action === 'next' ? 'btnNext' : 'btnPrev'));
  }
  if (step === 'done') {
    if (warning === 'SOAP_XML_3004') return fail(warning);
    if (page !== done) return fail('SOAP_PAGE_UNAVAILABLE');
    if (!dumpSafe()) return fail('SOAP_DUMP_FOLDER_REQUIRED');
    return rt.hitPoint(own('btnDone'));
  }
  if (step === 'close') return rt.hitPoint(own('btnClose'));

  const tree = matchesPage(method) ? at(area, 'trpServices') : xml ? at(area, 'trpXmlTree') : null;
  const treeCells = (kind = '') => tree ? rt.all('[data-tid]', tree).flatMap(el => {
    const match = /(?:^|;)(colText|colInfo|colChecker|colTreeNode|colRequestLink)_(.+?)(;TreeText|;TreeCheckbox|;TreeExpander)?$/
      .exec(tid(el));
    if (!match || kind && match[1] !== kind) return [];
    return [{el, target:match[2], kind:match[1], part:match[3] ?? ''}];
  }) : [];
  const marked = (el, cls) => el.classList.contains(cls) || rt.all('.' + cls, el).length > 0;
  const checkbox = ({el}) => el.getAttribute('aria-checked') === 'true'
    || marked(el, 'x-tree-checkbox-checked') || marked(el, 'x-grid-checkcolumn-checked');
  const isExpanded = ({el}) => el.closest('[aria-expanded="true"],.x-grid-tree-node-expanded') != null;
  const matching = (kind, part) => rt.one(treeCells(kind)
    .filter(cell => cell.target === q.target && cell.part === part), 'SOAP tree path');
  const connection = matchesPage(method) && at(area, 'edtConnection');
  if (step === 'target' || step === 'target_verified') {
    if (q.action === 'connect') {
      if (!connection) return fail('SOAP_PAGE_UNAVAILABLE');
      const connect = at(area, 'btnConnect');
      return step === 'target' ? rt.hitPoint(connect) : Boolean(rt.text(connection) || inputValue(connection))
        && (connect ? Boolean(disabled(connect, rt.native(connect))) : treeCells().length > 0);
    }
    const target = q.action === 'expand' ? matching(matchesPage(method) ? 'colText' : 'colTreeNode', ';TreeExpander')
      : q.action === 'operation' && matchesPage(method) ? matching('colChecker', '')
      : q.action === 'check' && [response, faults].includes(page) ? matching('colTreeNode', ';TreeCheckbox') : null;
    if (!target) return fail('SOAP_TREE_TARGET');
    if (step === 'target') return rt.hitPoint(target.el);
    return q.action === 'expand' ? isExpanded(target) : checkbox(target) === (q.checked ?? true);
  }

  const linkValue = cell => marked(cell.el, 'bg-cell-null-value') ? null : rt.text(cell.el).trim() || null;
  const links = () => treeCells('colRequestLink').filter(cell => !cell.part);
  if (step === 'links_button') return page === request && rt.hitPoint(at(area, q.action === 'auto_link' ? 'btnAutoLink' : 'btnLinksDel'));
  if (step === 'links_snapshot') {
    if (page !== request) return fail('SOAP_PAGE_UNAVAILABLE');
    const treePanel = rt.native(tree);
    if (q.action === 'auto_link') {
      const busy = [rt.native(wizard), rt.native(area), treePanel].some(component => {
        if (!component) return false;
        const key = Object.getOwnPropertySymbols(component).find(symbol => symbol.description === 'LockQueue');
        const queue = component[key];
        return queue?.IsEmpty === false || Boolean(queue?.FLast);
      });
      if (busy || !rt.hitPoint(at(area, 'btnAutoLink'))) return null;
    }
    const store = treePanel?.getStore?.();
    const root = store?.getRoot?.() ?? treePanel?.getRootNode?.();
    const column = treePanel?.getColumnManager?.().getColumns().find(item => (item.getItemId?.() === 'colRequestLink'
      || item.el?.dom?.getAttribute('data-tid')?.endsWith(';colRequestLink')) && item.dataIndex);
    if (!root || !column || store.isLoading?.()) return null;
    const links = [];
    root.cascadeBy(record => {
      const value = record.get(column.dataIndex);
      if (value != null && value !== '') links.push([record.getId?.(), scalar(value)]);
    });
    return {linked:links.length, signature:JSON.stringify(links)};
  }
  if (step.startsWith('link_')) {
    if (page !== request) return fail('SOAP_PAGE_UNAVAILABLE');
    const cell = matching('colRequestLink', '');
    if (!cell) return fail('SOAP_TREE_TARGET');
    if (step === 'link_verified') return linkValue(cell) === q.column;
    if (step === 'link_cell') return rt.hitPoint(cell.el, {double:true});
    const editor = at(area, 'trpXmlTree;tree;celleditor;cbx');
    const cmp = fieldComponent(editor);
    if (q.column !== null) return choose(editor, q.column, arg.commit);
    if (!cmp || !enabled(editor)) return null;
    if (arg.commit) {
      cmp.focus();
      cmp.setValue(null);
      cmp.setRawValue('');
    }
    return true;
  }

  const propEditor = (scope, suffix, value) => {
    const variable = value !== null && typeof value === 'object';
    const literal = at(scope, suffix ? suffix + 'ValueControl' : 'ValueContainer;ValueControl');
    const variableField = at(scope, suffix + 'VariableControl');
    const target = variable ? variableField : literal;
    if (!enabled(target)) {
      const toggle = at(scope, suffix + 'SwitchButton');
      const point = rt.hitPoint(toggle);
      return point ? {switch:point} : null;
    }
    return choose(target, variable ? value.variable : value, arg.commit, variable);
  };
  const renderedHeaders = () => {
    const gridEl = at(area, 'grdCustomHeaders');
    const grid = rt.native(gridEl);
    const store = grid?.getStore?.();
    const rows = rt.readCompleteStoreRows(store);
    if (!rows.complete) return null;
    const column = kind => grid.getColumnManager?.().getColumns().find(item =>
      item.getItemId?.() === kind || item.el?.dom?.getAttribute('data-tid')?.endsWith(';' + kind));
    const view = grid.getView();
    const nameColumn = column('colName');
    const valueColumn = column('colHeaderValue');
    rt.need(nameColumn && valueColumn, 'SOAP header columns');
    const cell = (record, column) => {
      const rendered = view.getCell(record, column);
      return rendered?.dom ?? rendered;
    };
    return rows.items.map(record => {
      const nameCell = cell(record, nameColumn);
      const valueCell = cell(record, valueColumn);
      const name = (nameColumn.dataIndex ? record.get(nameColumn.dataIndex) : null)
        ?? (nameCell ? inputValue(at(nameCell, 'ValueContainer;ValueControl')) : null);
      return {name, nameCell, valueCell};
    });
  };
  if (step.startsWith('header_')) {
    if (page !== headers) return fail('SOAP_PAGE_UNAVAILABLE');
    const rows = renderedHeaders();
    if (!rows) return null;
    const row = rt.one(rows.filter(item => item.name === arg.header), 'SOAP header row');
    if (step === 'header_add') {
      if (rows.some(item => item.name === q.header)) return fail('SOAP_HEADER_DUPLICATE');
      return rt.hitPoint(at(area, 'btnAddHeader'));
    }
    if (step === 'header_delete') {
      const cell = row && at(area, 'colDelete_' + row.name);
      const icon = cell && rt.one(rt.all('img.x-action-col-icon.bg-icon-delete', cell));
      return rt.hitPoint(icon ?? cell);
    }
    if (step === 'header_name') {
      if (rows.some(item => item.name === arg.value)) {
        return arg.commit || row ? fail('SOAP_HEADER_DUPLICATE') : {same:true};
      }
      if (!row?.nameCell) return null;
      const name = at(row.nameCell, 'ValueContainer;ValueControl');
      return choose(name, arg.value, arg.commit);
    }
    if (!row?.valueCell) return null;
    const editor = rt.one(rt.all('[data-tid]', row.valueCell).filter(el => /;StringPropEdit(?:-1)?$/.test(tid(el))),
      'SOAP header value editor');
    return editor && propEditor(editor, '', arg.value);
  }

  const commonFields = {
    simple:'rbSimple', complex:'rbComplex', id_field:'cbxField',
    composite_names:'pedCompositeColumnNames;ValueControl',
    composite_labels:'pedCompositeColumnDisplayNames;ValueControl',
    label_separator:'pedCompositeDisplayNameSeparator;ValueControl',
    repeat_unique:'pedRepeatUniqueValues;ValueControl', strict_validation:'pedStrictValidation;ValueControl',
    time_zone:'pedTimeZone;ValueControl', error_descriptions:'pedProduceErrorDescs;ValueControl',
    raw_output:'pedProduceRawOutput;ValueControl', dump:'pedDumpRequest;ValueControl',
    dump_folder:'pedDumpRequestFolder;ValueControl', use_stub:'pedUseResponseStub;ValueControl',
    response_stub:'pedResponseStub;ValueControl',
  };
  const descriptionFields = {
    automatic_title:'cbxNodeTitleMode', display_name:'edtDisplayName', log_rows:'cbxLogRowCount',
    markdown:'MarkdownEditor;txtEdit',
  };
  const filterFields = {text_filter:'txtTreeFilterField', description_filter:'txtDescFilterField'};
  const values = fields => Object.fromEntries(Object.entries(fields)
    .map(([field, suffix]) => [field, scalar(inputValue(at(area, suffix)))]));
  if (step === 'field') {
    const {field, value} = arg;
    if (page === request && q.action === 'request_time_zone') return propEditor(area, 'pedSpecifyTimeZone;', value);
    if ([response, faults].includes(page) && q.action === 'filter') return choose(at(area, filterFields[field]), value, arg.commit);
    if (page === done && q.action === 'description') return choose(at(area, descriptionFields[field]), value, arg.commit);
    if (page !== additional || q.action !== 'settings') return fail('SOAP_PAGE_UNAVAILABLE');
    if (field === 'timeout') return propEditor(area, 'pedTimeout;', value);
    const element = at(area, commonFields[field]);
    if (field === 'label_separator') {
      const cmp = fieldComponent(element);
      const label = {'.':'Точка', '|':'Вертикальная черта', ' ':'Пробел', '-':'Дефис', '_':'Подчёркивание'}[value];
      const choices = cmp?.getStore?.()?.getRange?.() ?? [];
      const record = rt.one(choices.filter(row => {
        const display = String(row.get(cmp.displayField));
        return display === label || display.startsWith(label + ' ') || display.endsWith('(' + value + ')');
      }), 'SOAP label separator');
      return record ? choose(element, record.get(cmp.valueField), arg.commit) : fail('SOAP_VALUE_UNAVAILABLE');
    }
    return choose(element, value, arg.commit);
  }

  if (step !== 'read') return null;
  if (page === method || xml) {
    const cells = treeCells();
    const info = new Map(cells.filter(cell => cell.kind === 'colInfo' && !cell.part)
      .map(cell => [cell.target, rt.text(cell.el).slice(0, 200)]));
    const actionable = cells.filter(({kind, part}) => kind === 'colChecker' || kind === 'colRequestLink'
      || part === ';TreeCheckbox' || part === ';TreeExpander');
    let budget = 10000;
    const entries = [];
    for (const cell of actionable) {
      const entry = {
        target:cell.target, kind:cell.part.slice(1) || cell.kind,
        ...(cell.kind === 'colRequestLink' ? {column:linkValue(cell)}
          : cell.part === ';TreeExpander' ? {expanded:isExpanded(cell)} : {checked:checkbox(cell)}),
        ...(info.has(cell.target) ? {info:info.get(cell.target)} : {}),
      };
      budget -= JSON.stringify(entry).length;
      if (budget < 0) break;
      entries.push(entry);
    }
    const state = {rendered_only:true, entries, entries_truncated:actionable.length > entries.length};
    if (page === method) state.connection_available = Boolean(connection);
    if (page === request) Object.assign(state, values({
      request_time_zone:'pedSpecifyTimeZone;ValueControl', request_time_zone_variable:'pedSpecifyTimeZone;VariableControl',
    }));
    if ([response, faults].includes(page)) state.filters = values(filterFields);
    return result(state);
  }
  if (page === headers) {
    const rows = renderedHeaders();
    if (!rows) return null;
    rt.need(rows.every(row => typeof row.name === 'string'), 'SOAP header names');
    return result({headers:rows.map(row => ({name:row.name, value:'[REDACTED]'}))});
  }
  if (page === additional) return result({...values(commonFields),
    timeout:scalar(inputValue(at(area, 'pedTimeout;ValueControl'))) ?? -1,
    timeout_variable:scalar(inputValue(at(area, 'pedTimeout;VariableControl'))),
  });
  return result(page === done ? values(descriptionFields) : {});
}
