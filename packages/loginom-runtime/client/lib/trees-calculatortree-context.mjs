import {readPreparedNodeContext, validatePreparedNodeContext} from './node-context.mjs';

export function makeTreeCalculatorContextCode(binding) {
  validatePreparedNodeContext(binding);
  return `async page=>{
    const readNode=${readPreparedNodeContext.toString()}, binding=${JSON.stringify(binding)};
    const before=await readNode(page,binding);
    if(!before.verified || before.surface!=='wizard' || before.input_port || before.output_port)
      return {verified:false,reason:'tree_calculator_owner'};
    const inventory=await page.evaluate(${readTreeCalculatorBrowser.toString()},binding.workflow_ref.prefix);
    const after=await readNode(page,binding);
    return JSON.stringify(before)===JSON.stringify(after)?{...inventory,node_context:after}:
      {verified:false,reason:'tree_calculator_owner_changed'};
  }`;
}

// Read the complete cached native grid. A displayed name alone cannot prove
// uniqueness because the expression list can contain equal names in different paths.
export function readTreeCalculatorBrowser(prefix) {
  const fail = reason => ({verified: false, reason});
  const base = prefix + ';WizrdMCF;CalcTreeWizard';
  const exact = tid => [...document.querySelectorAll('[data-tid=' + JSON.stringify(tid) + ']')];
  const roots = exact(base);
  const grids = exact(base + ';grdExpressions');
  const grid = grids.length === 1 && globalThis.Ext?.getCmp?.(grids[0].id);
  if (roots.length !== 1 || !roots[0].checkVisibility({checkVisibilityCSS: true})
    || !grid || grid.el?.dom !== grids[0] || !roots[0].contains(grids[0])) return fail('tree_calculator_grid');
  const store = grid.getStore?.();
  const data = store?.getData?.();
  const records = data?.items;
  if (store?.$className !== 'Ext.data.Store' || store.isBufferedStore || store.isLoading?.() !== false
    || data?.getSource?.() || !Array.isArray(records) || records.length > 128 || records.length !== store.getCount?.()
    || store.getTotalCount?.() > records.length) return fail('tree_calculator_store');
  const selection = grid.getSelectionModel?.()?.getSelection?.();
  if (Array.isArray(selection) && selection.length === 0 && records.length === 0)
    return {verified: true, selected: null, expressions: []};
  if (!Array.isArray(selection) || selection.length !== 1 || !records.includes(selection[0]))
    return fail('tree_calculator_selection');
  const editors = exact(base + ';cmpExpression');
  const wrappers = editors.length === 1 && roots[0].contains(editors[0]) ? [...editors[0].querySelectorAll('.CodeMirror')] : [];
  const cm = wrappers[0]?.CodeMirror;
  const doc = cm?.getDoc?.();
  const count = doc?.lineCount?.();
  if (wrappers.length !== 1 || cm?.getWrapperElement?.() !== wrappers[0] || !Number.isInteger(count)
    || count < 1 || count > 128 || doc.firstLine?.() !== 0 || doc.lastLine?.() !== count - 1)
    return fail('tree_calculator_code_document');
  const lines = Array.from({length: count}, (_, index) => doc.getLine(index));
  if (lines.some(line => typeof line !== 'string' || /[\r\n\0]/.test(line)))
    return fail('tree_calculator_code_lines');

  const types = {1: 'boolean', 2: 'datetime', 3: 'real', 4: 'integer', 5: 'string', 6: 'variant'};
  const expressions = [];
  const ids = new Set();
  for (const record of records) {
    const d = record?.data;
    const id = String(record?.internalId ?? '');
    const code = record === selection[0] ? lines.join('\n') : d?.Expression;
    if (record?.isModel !== true || !id || ids.has(id) || !d || !types[d.DataType]
      || typeof d.Name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(d.Name)
      || typeof d.DisplayName !== 'string' || d.DisplayName.length > 256 || typeof d.Description !== 'string'
      || d.Description.length > 2048 || ['Intermediate', 'Replaced', 'Cached'].some(key => typeof d[key] !== 'boolean')
      || typeof code !== 'string' || code.length > 2048 || /[\r\0]/.test(code)) return fail('tree_calculator_record');
    const rows = [...grids[0].querySelectorAll('[data-recordid]')].filter(row => row.getAttribute('data-recordid') === id);
    const nameCells = rows.flatMap(row => [...row.querySelectorAll('[data-tid^=' + JSON.stringify(base + ';colExpressionName_') + ']')])
      .filter(cell => cell.checkVisibility({checkVisibilityCSS: true}) && cell.textContent.trim() === d.Name);
    ids.add(id);
    expressions.push({id, name: d.Name, label: d.DisplayName, type: types[d.DataType], description: d.Description,
      replace: d.Replaced, intermediate: d.Intermediate, cached: d.Cached, code,
      row_tid: nameCells.length === 1 ? nameCells[0].getAttribute('data-tid') : null});
  }
  return {verified: true, selected: String(selection[0].internalId), expressions};
}
