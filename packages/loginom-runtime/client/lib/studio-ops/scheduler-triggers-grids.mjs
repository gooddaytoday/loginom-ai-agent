export function triggersGrids(stage, ctx) {
  const {ui, input, task, modal, element, field, click, point, rows, picker, set, bySuffix, enabled} = ctx;
  const variables = input?.grid === 'variables';
  const id = variables ? 'grdVariables' : 'grdStartAfterJobs';
  const grid = field(id);
  const store = grid.getStore();
  const view = grid.getView();
  const model = grid.getSelectionModel?.();
  const keys = variables ? ['Name', '$id', 'Index', 'DestDisplayName', 'Value', 'DestDataType', 'DataType']
    : ['$id', 'Index', 'JobGuid', 'JobGuid2', 'Statuses', 'StatusesArray'];
  const records = () => store.getRange();
  const row = record => {
    const node = view.getNode(record);
    ui.need(node && view.getRecord(node) === record, 'Scheduler row is not rendered');
    return node;
  };
  const cell = (record, name) => ui.one([...row(record).querySelectorAll('[data-tid]')].filter(el =>
    el.getAttribute('data-tid').split(';').some(part => part === name || part.startsWith(name + '_'))), name);
  const address = target => {
    const matches = records().filter((record, position) => {
      if (typeof target !== 'number') return variables && record.data.Name === target;
      const {Index} = record.data;
      return (typeof Index === 'number' ? Index : (store.indexOf?.(record) ?? position)) === target;
    });
    const record = ui.one(matches, 'scheduler row address');
    ui.need(record, 'Scheduler row address is missing or hidden');
    return record;
  };
  const combos = {
    predecessor: ['grdStartAfterJobs;tbl;celleditor;cbx', 'Guid', 'colAfterJobCaption'],
    statuses: ['grdStartAfterJobs;tbl;celleditor-1;tagfield', 'Value', 'colAfterJobStatuses'],
  };
  if (stage === 'read') {
    const data = rows(store, keys);
    if (!data) return null;
    const normalizeGuid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
    const currentGuid = normalizeGuid(task.parameters.jobs[0]?.guid);
    const entries = data.map((record, index) => {
      const current = records()[index];
      const node = view.getNode(current);
      const errorKey = variables ? 'Name' : 'JobGuid';
      ui.need(node && view.getRecord(node) === current, 'Scheduler validation cell is not rendered');
      const marker = [...node.querySelectorAll('[id],[class],[data-errorqtip],[data-qtip]')].find(el =>
        new RegExp('bg-cell-err-tool-tip-\\d+-' + errorKey).test(el.id + ' ' + el.className));
      const errorTip = marker && [marker, ...marker.querySelectorAll('[data-errorqtip],[data-qtip],[title]')];
      const invalidCell = node.querySelector('.bg-grid-cell-invalid');
      const validation = errorTip?.map?.(el => el.getAttribute('data-errorqtip') ?? el.getAttribute('data-qtip') ??
        el.getAttribute('title') ?? ui.text(el)).find(Boolean);
      const indexed = {...record, Index: typeof record.Index === 'number' ? record.Index : index};
      if (variables) return {...indexed, invalid: Boolean(marker || invalidCell),
        validation: validation || null};
      const predecessor = normalizeGuid(record.JobGuid);
      const missing = !predecessor || predecessor === '00000000-0000-0000-0000-000000000000';
      const invalid = Boolean(marker || invalidCell) || missing;
      return {...indexed, invalid, validation: !invalid ? null
        : /Задача (не выбрана|удалена)/.exec(validation || ui.text(invalidCell))?.[0] ??
          (missing ? 'Задача не выбрана' : 'Задача удалена'),
      self_reference: !missing && predecessor === currentGuid};
    });
    if (!variables) return {entries};
    return {entries, dest_variables_available: enabled(field('btnSelectDestVariables')),
      openid_variables_visible: Boolean(element('btnViewOpenIDVariables')?.getClientRects().length)};
  }
  if (stage === 'add') return click(element('btnAddStartAfterJobTrigger'));
  if (stage === 'cell_edit') {
    const record = address(input.target);
    const [editorTid, , column] = combos[input.kind];
    const target = cell(record, column);
    ui.need(target, 'The scheduler cell is missing');
    const editor = element(editorTid);
    if (ui.visible(editor)) {
      const editorRect = editor.getBoundingClientRect();
      const cellRect = target.getBoundingClientRect();
      const overlaps = editorRect.x < cellRect.x + cellRect.width && cellRect.x < editorRect.x + editorRect.width &&
        editorRect.y < cellRect.y + cellRect.height && cellRect.y < editorRect.y + editorRect.height;
      if (target.contains(editor) || overlaps) return {alreadyOpen: true};
    }
    target.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
    return {point: ui.hitPoint(target, {double: true})};
  }
  if (stage === 'combo_open') {
    const [tid, key] = combos[input.kind];
    const cmp = ui.native(element(tid));
    if (!cmp) return null;
    ui.need(cmp.valueField === key, 'Unexpected scheduler cell value field');
    if (!click(element(tid + ';trg_picker'))) return null;
    if (input.kind === 'statuses' && input.desired)
      cmp.setValue(cmp.getValue().filter(code => input.desired.includes(code)));
    return true;
  }
  if (stage === 'combo_pick') {
    const [tid, key] = combos[input.kind];
    return picker(field(tid), input.kind === 'statuses' ? 'tagfield;boundlist' : 'cbx;boundlist',
      key, input.value, input.kind === 'statuses');
  }
  if (stage === 'predecessors') {
    const cmp = field(combos.predecessor[0]);
    const picker = cmp.getPicker?.();
    if (!ui.visible(picker?.el?.dom)) return null;
    const list = rows(picker.getStore?.(), ['Guid', 'DisplayText']);
    if (!list) return null;
    return {items: list, current_task_available: list.some(item => item.DisplayText === 'Текущая задача')};
  }
  if (stage === 'cell_finish') {
    const [tid] = combos[input.kind];
    if (ui.visible(element(tid))) field(tid).collapse?.();
    const editing = grid.findPlugin?.('cellediting') ?? grid.editingPlugin;
    if (editing?.editing) editing.completeEdit?.();
    if (!ui.visible(element(tid))) return {done: true};
    const header = bySuffix(modal, 'ModalWindow_JobEditor;p.h;p.t');
    const hit = point(header);
    return hit && {point: hit};
  }
  if (stage === 'cell_closed') return !ui.visible(element(combos[input.kind][0]));
  if (stage === 'select') {
    const targets = input.targets.map(address);
    ui.need(new Set(targets).size === targets.length, 'Duplicate scheduler selection');
    model.deselectAll();
    model.select(targets.length === 1 ? targets[0] : targets, false);
    const selected = model.getSelection();
    ui.need(selected.length === targets.length && targets.every(item => selected.includes(item)),
      'The selected rows differ from the requested address');
    return true;
  }
  if (stage === 'move') {
    const record = address(input.target);
    ui.need(model.getSelection().length === 1 && model.getSelection()[0] === record,
      'Scheduler move selection changed');
    const name = variables ? 'btnMoveVariable' : 'btnMoveStartAfterJobItem';
    return click(element(name + (input.direction === 'move_up' ? 'Up' : 'Down')));
  }
  if (stage === 'remove_hover' || stage === 'remove_click') {
    const record = address(input.target);
    const box = cell(record, variables ? 'colDeleteVariable' : 'colDeleteAfterJobTrigger');
    if (stage === 'remove_hover') return point(box);
    const icon = ui.one(ui.all('.bg-icon-delete.bg-hidable-gridicon', box), 'row deletion icon');
    return icon ? click(icon) : null;
  }
  if (stage === 'filter') {
    if (input.value === null) {
      return field('edtVariableFilter').getValue() ? click(element('edtVariableFilter;trg_ClearFilterTrigger')) : true;
    }
    return set(field('edtVariableFilter'), input.value);
  }
  if (stage === 'filter_check') {
    const materialized = records();
    return {visible: materialized.map(record => record.data.Name),
      hidden_selection: model.getSelection().filter(record => !materialized.includes(record)).map(record => record.data.Name)};
  }
  throw Error('Unknown scheduler grid step');
}
