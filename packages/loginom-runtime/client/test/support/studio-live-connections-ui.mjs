import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createActionRuntime } from '../../lib/executor.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { runLive } from './studio-live.mjs';

// Run under run-cli-attempt.sh with the standard isolated studio-live environment.
export async function smokeConnectionsUi() {
  return runLive(async ({ page, state, execute }) => {
    const metadata = { sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref,
      workspacePreparation: { operation_id: 'prepare', state } };
    const runtime = createActionRuntime({ studioWorkspace: { metadata, loginomUrl: page.url() },
      pinned: { actions: new Map(), selectors: new Map() }, execute });
    const passed = [];
    const step = async (id, action, args = {}, expected = {}, tool = 'dock_connection_ui') => {
      const result = await runtime.runStudioOp(findStudioOp(tool), { ...args, action, operation_id: id,
        document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id });
      assert.equal(result.status, 'SUCCEEDED', id + ' ' + (result.error?.code ?? ''));
      assert.equal(result.cleanup_complete, true, id);
      assert.partialDeepStrictEqual(result.output, expected, id);
      if (tool === 'dock_connection_ui') assert.equal(result.output.package_saved, false, id);
      passed.push(id);
      return result.output;
    };
    const catalog = await step('catalog', 'inspect_workbench', {}, { total_count: 0 });
    assert.ok(catalog.catalog.some(leaf => leaf.provider_name === 'SQLite'));
    const primary = await step('create-primary', 'create_blank', { provider_name: 'SQLite', label: 'StudioAlpha' },
      { provider_name: 'SQLite', label: 'StudioAlpha', active: false, status: 'untested' });
    const backup = await step('create-backup', 'create_blank', { provider_name: 'SQLite', label: 'StudioBeta' },
      { provider_name: 'SQLite', label: 'StudioBeta', active: false, status: 'untested' });
    const properties = await step('inspect-properties', 'inspect_properties', { connection_id: primary.connection_id });
    assert.ok(properties.properties.length > 0);
    const sorted = await step('table-sort', 'configure_view', {
      view_mode: 'table', tree_visible: false, sort: { field: 'label', direction: 'desc' },
    }, { view_mode: 'table', tree_visible: false, sort: { field: 'label', direction: 'desc' } });
    assert.deepEqual(sorted.visible_connections.map(row => row.connection_id), [backup.connection_id, primary.connection_id]);
    await step('reenter-after-view', 'inspect_workbench', {},
      { view_mode: 'table', tree_visible: false, sort: { field: 'label', direction: 'desc' } });
    await step('collapse-by-group', 'configure_view', { group_by: 'group', collapsed_groups: [backup.group] },
      { group_by: 'group', visible_count: 0 });
    await step('reenter-after-grouping', 'inspect_workbench', {}, { group_by: 'group' });
    const found = await step('search-collapsed', 'search', { scope: 'label', query: 'StudioBeta' },
      { matched: true, hidden_in_collapsed_group: true });
    if (found.selected_connection_id !== undefined) assert.equal(found.selected_connection_id, backup.connection_id);
    await step('expand-and-reset', 'configure_view', { expand_all_groups: true, sort: 'reset', tree_visible: true },
      { sort: null, visible_count: 2 });
    await step('apply-filter', 'filter', { field: 'label', enabled: true, value: 'StudioAlpha' },
      { total_count: 2, visible_count: 1, hidden_count: 1 });
    await step('clear-filter', 'filter', { clear_all: true }, { total_count: 2, visible_count: 2, hidden_count: 0 });
    const cleared = await step('reenter-after-clear', 'inspect_workbench', {},
      { total_count: 2, visible_count: 2, hidden_count: 0 });
    assert.ok(cleared.filters.every(filter => !filter.enabled && !filter.active));
    const initial = await step('inspect-scenario', 'inspect_scenario_connections', {}, { references: [], derived_nodes: [] });
    assert.deepEqual(new Set(initial.palette.map(row => row.connection_id)), new Set([primary.connection_id, backup.connection_id]));
    const derived = await step('add-derived', 'add_derived', { connection_id: backup.connection_id },
      { source_connection_id: backup.connection_id });
    assert.ok(derived.ports.includes('Output_Connection-0')
      && (derived.ports.includes('Input_Var-0') || derived.ports.includes('Input_ControlVar')));
    const reference = await step('add-reference', 'add_reference', { connection_id: primary.connection_id },
      { port: 'Output_Connection-0' }, 'dock_connection_card');
    await step('repair-reference', 'repair_reference',
      { node_id: reference.node_id, target_connection_id: backup.connection_id },
      { node_id: reference.node_id, target_connection_id: backup.connection_id, consumers_preserved: true });
    const final = await step('verify-scenario', 'inspect_scenario_connections');
    assert.ok(final.derived_nodes.some(node => node.node_id === derived.node_id));
    assert.deepEqual(final.references.map(row => [row.node_id, row.source_connection_id, row.broken]),
      [[reference.node_id, backup.connection_id, false]]);
    return passed;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await smokeConnectionsUi()));
