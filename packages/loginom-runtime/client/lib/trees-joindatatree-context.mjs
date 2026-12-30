import {readPreparedNodeContext, validatePreparedNodeContext} from './node-context.mjs';

export function makeTreeJoinWizardContextCode(binding) {
  validatePreparedNodeContext(binding);
  return `async page=>{
    const b=${JSON.stringify(binding)}, readNode=${readPreparedNodeContext.toString()};
    const before=await readNode(page,b);
    if(!before.verified||before.surface!=='wizard'||before.input_port||before.output_port)
      return {verified:false,reason:'tree_join_wizard_owner'};
    const value=await page.evaluate(${readTreeJoinWizardBrowser.toString()},b.workflow_ref.prefix);
    const after=await readNode(page,b);
    return JSON.stringify(before)===JSON.stringify(after)?{...value,node_context:after}:{verified:false,reason:'tree_join_wizard_changed'};
  }`;
}

// Use native records bound to the rendered main tree. The test ID of a row
// locates its control but is not a technical path or proof of its selection.
function readTreeJoinWizardBrowser(prefix) {
  const need = (condition, reason) => { if (!condition) throw Error(reason); };
  const exact = (tid, root = document) => [...root.querySelectorAll('[data-tid=' + JSON.stringify(tid) + ']')];
  const visible = element => element.checkVisibility({checkVisibilityCSS: true});
  const tidOf = element => element.getAttribute('data-tid');
  const pointer = name => name.replaceAll('~', '~0').replaceAll('/', '~1');
  const base = prefix + ';WizrdMCF;JoinTreeWizard';
  try {
    const roots = exact(base).filter(visible);
    need(roots.length === 1, 'tree_join_card');
    const card = roots[0];
    const nativeControl = (key, method) => {
      const matches = [base + ';' + key, base + ';' + key + ';ValueControl'].flatMap(tid => exact(tid, card))
        .filter(visible).flatMap(element => {
          const control = globalThis.Ext?.getCmp(element.id);
          return control?.el?.dom === element && typeof control[method] === 'function' ? [{element, control}] : [];
        });
      need(matches.length === 1, 'tree_join_control_' + key);
      return matches[0];
    };

    const mode = nativeControl('cbxOperationType', 'getRawValue').control.getRawValue();
    const skip = nativeControl('edtSkipJoinedRootNode', 'getValue');
    const skip_root = skip.control.getValue();
    need(typeof skip_root === 'boolean', 'tree_join_skip_root_state');
    const candidates = [...skip.element.querySelectorAll('[data-tid]')].filter(element =>
      visible(element) && tidOf(element).startsWith(base + ';edtSkipJoinedRootNode;')
      && /;(?:DisplayEl|InputEl)$/.test(tidOf(element)));
    const checkbox = candidates.find(element => tidOf(element).endsWith(';DisplayEl')) ?? candidates[0];

    const markers = [...card.querySelectorAll('[data-tid^=' + JSON.stringify(base + ';colMainTreeNode_') + '][data-tid$=";TreeText"]')]
      .filter(visible);
    need(markers.length > 0 && markers.length <= 256, 'tree_join_main_tree_rows');
    const views = new Set(markers.map(marker => marker.closest('.x-grid-view')));
    need(views.size === 1, 'tree_join_main_tree_view');
    const viewElement = [...views][0];
    const view = viewElement && globalThis.Ext?.getCmp(viewElement.id);
    const store = view?.getStore?.(), root = store?.getRoot?.();
    need(view?.el?.dom === viewElement && card.contains(viewElement) && root && store.isLoading() === false,
      'tree_join_main_tree_store');

    const rows = markers.map(marker => {
      const row = marker.closest('[data-recordid]');
      const record = row && view.getRecord(row);
      need(record?.isModel === true && view.getNode(record) === row && viewElement.contains(row)
        && row.getAttribute('data-recordid') === String(record.internalId), 'tree_join_rendered_record');
      const path = [];
      let current = record;
      while (current !== root) {
        const name = current?.data?.Name;
        need(typeof name === 'string' && name.length > 0 && path.length <= 16, 'tree_join_record_path');
        path.unshift(pointer(name));
        const parent = current.parentNode;
        need(parent?.childNodes?.includes(current), 'tree_join_record_parent');
        current = parent;
      }
      const rendered = suffix => {
        const matches = exact(tidOf(marker).replace(/;TreeText$/, ';' + suffix), row).filter(visible);
        need(matches.length < 2, 'tree_join_row_control');
        return matches[0] && tidOf(matches[0]);
      };
      return {
        path: '/' + path.join('/'), record_id: String(record.internalId),
        ...(typeof record.data.checked === 'boolean' ? {checked: record.data.checked} : {}),
        expanded: record.isExpanded?.() === true,
        checkbox_tid: rendered('TreeCheckbox'), expander_tid: rendered('TreeExpander'),
      };
    });
    need(new Set(rows.map(row => row.path)).size === rows.length && new Set(rows.map(row => row.record_id)).size === rows.length,
      'tree_join_duplicate_main_tree_rows');
    return {verified: true, mode: mode === 'контейнер' ? 'container' : 'unsupported', skip_root,
      skip_tid: checkbox && tidOf(checkbox), rows};
  } catch (error) {
    return {verified: false, reason: error.message};
  }
}
