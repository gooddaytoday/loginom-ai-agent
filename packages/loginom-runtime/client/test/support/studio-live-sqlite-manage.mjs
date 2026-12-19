import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createActionRuntime } from '../../lib/executor.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { runLive } from './studio-live.mjs';

// Run via run-cli-attempt.sh on an isolated Studio 7.4.2 account with STUDIO_CONFIG
// and STUDIO_QA_DIRECTORY set. runLive asserts Save and Save As are both zero.
export async function sqliteManageMatrix({ page, state, execute }) {
  const identity = { document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id };
  const metadata = { sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref,
    workspacePreparation: { operation_id: 'prepare', state } };
  const runtime = createActionRuntime({ studioWorkspace: { metadata, loginomUrl: page.url() },
    pinned: { actions: new Map(), selectors: new Map() }, execute });
  const passed = [];
  const step = async (id, tool, action, args, expected) => {
    const result = await runtime.runStudioOp(findStudioOp(tool), { ...identity, operation_id: id, action, ...args });
    assert.equal(result.status, 'SUCCEEDED', id + ' ' + (result.error?.code ?? ''));
    assert.equal(result.cleanup_complete, true, id);
    assert.partialDeepStrictEqual(result.output, expected, id);
    passed.push(id);
    return result.output;
  };
  const card = (id, action, args, expected) => step(id, 'dock_connection_card', action, args, expected);
  const manage = (id, action, args, expected) => step(id, 'dock_connection_sqlite_manage', action, args,
    { package_saved: false, ...expected });
  const directory = process.env.STUDIO_QA_DIRECTORY;
  assert.ok(directory?.startsWith('/') && !directory.split('/').includes('..'), 'Personal Studio QA directory required');
  const file = 'sqlite-manage-' + randomUUID() + '.db';
  const database = directory.replace(/\/$/, '') + '/' + file;
  const storage = await page.evaluateHandle(() => globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session.get_FileStorage());
  let fileOwned = false;
  try {
    assert.equal(await storage.evaluate((fs, path) => fs.FileExists(path), database), false);
    const fileCard = await card('create-file-card', 'create', { mode: 'memory', database: 'FileSetup', label: 'SQLite Manage File' }, { active: false });
    fileOwned = true;
    const target = { connection_id: fileCard.connection_id };
    const settings = { mode: 'file', database, create_if_missing: true };
    await card('create-fixture-file', 'test_sqlite', { ...target, settings }, { test_passed: true });
    await card('apply-fixture-file', 'update_sqlite', { ...target, settings: { ...settings, create_if_missing: false } },
      { settings: { mode: 'file', database } });
    const path = await manage('find-file-by-path', 'list_cards', { query: file.toUpperCase(), scope: 'path' }, {});
    assert.equal(path.connections.length, 1);
    assert.equal(path.connections[0].connection_id, fileCard.connection_id);
    assert.equal(path.connections[0].mode_hint, 'file');
    assert.equal(path.connections[0].database, null);
    assert.equal(path.connections[0].database_redacted, true);
    assert.equal(path.connections[0].database_basename, file);

    const original = await card('create-original', 'create', { mode: 'memory', database: 'SQLiteManageShared', label: 'SQLite Manage Shared' }, { active: false });
    const copy = await step('clone-original', 'dock_connection_manage', 'clone', { connection_id: original.connection_id },
      { source_connection_id: original.connection_id, active: false });
    for (const [id, record] of [['original', original], ['copy', copy]]) {
      await card('activate-' + id, 'set_active', { connection_id: record.connection_id, active: true }, { active: true });
    }
    const byLabel = await manage('find-copy-by-label', 'list_cards', { query: 'sqlite manage shared', scope: 'label' }, {});
    assert.deepEqual(new Set(byLabel.connections.map(c => c.connection_id)), new Set([original.connection_id, copy.connection_id]));
    assert.ok(byLabel.connections.every(c => c.active && c.database === 'SQLiteManageShared'));

    const form = state.workflow_ref.prefix + ';ModelForm';
    const canvas = page.locator('[data-tid=' + JSON.stringify(form + ';cmpDiagram') + ']');
    const nativeGraph = () => page.evaluate(() => {
      const diagram = globalThis.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
      const shape = cell => diagram.FmxGraph.view.getState(cell)?.shape?.node;
      return {
        nodes: diagram.FNodes.FCollection.map(n => ({ id: n.FGuid, icon: n.FIconCls,
          ports: n.FPorts.flatMap(group => group.FCollection).map(port => shape(port.FCell)?.getAttribute('data-tid')).filter(Boolean) })),
        data: diagram.FLinks.FCollection.map(link => ({ id: link.FGuid, tid: shape(link.FCell)?.getAttribute('data-tid') }))
          .filter(link => /\|Output_Data-\d+\|.*\|Input_Data-\d+$/.test(link.tid)).sort((a, b) => a.id.localeCompare(b.id)),
      };
    });
    const palette = page.locator('[data-tid=' + JSON.stringify(form + ';pnlVendors;tree') + ']');
    if (!await palette.isVisible())
      await page.locator('[data-tid=' + JSON.stringify(form + ';pnlVendorsContainer;p.h;p.t') + ']').click();
    const add = async (group, icon, x) => {
      const root = form + ';colVendors_Компоненты>' + group;
      const item = page.locator('[data-tid=' + JSON.stringify(root + '>База_данных;TreeText') + ']');
      const groupRow = page.locator('[data-tid=' + JSON.stringify(root + ';TreeText') + ']');
      await groupRow.scrollIntoViewIfNeeded({ timeout: 5000 });
      if (!await item.isVisible()) await groupRow.dblclick();
      await item.scrollIntoViewIfNeeded({ timeout: 5000 });
      const paletteIcon = await item.boundingBox({ timeout: 5000 });
      const bounds = await canvas.boundingBox();
      assert.ok(paletteIcon && bounds, 'Expected visible palette item and canvas');
      await page.mouse.move(paletteIcon.x + paletteIcon.width / 2, paletteIcon.y + paletteIcon.height / 2);
      await page.mouse.down();
      try { await page.mouse.move(bounds.x + x, bounds.y + 170, { steps: 16 }); }
      finally { await page.mouse.up(); }
      await page.waitForFunction(icon => {
        const view = globalThis.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
        return view.FDiagram.FNodes.FCollection.some(n => n.FIconCls === 'bg-vendor-icon-' + icon);
      }, icon, { timeout: 5000 });
      const { nodes } = await nativeGraph();
      const matches = nodes.filter(n => n.icon === 'bg-vendor-icon-' + icon);
      assert.equal(matches.length, 1, 'Expected one seeded ' + group + ' node');
      return matches[0];
    };
    const importer = await add('Импорт', 'dbimport', 340);
    const exporter = await add('Экспорт', 'dbexport', 690);
    const port = (node, suffix) => {
      const tid = node.ports.find(tid => tid.endsWith(';' + suffix));
      assert.ok(tid, 'Expected native ' + suffix + ' port');
      return canvas.locator('[data-tid=' + JSON.stringify(tid) + ']');
    };
    const fromPort = port(importer, 'Output_Data-0');
    const toPort = port(exporter, 'Input_Data-1');
    await fromPort.waitFor({ state: 'visible', timeout: 5000 });
    await toPort.waitFor({ state: 'visible', timeout: 5000 });
    const from = await fromPort.boundingBox();
    const targetPort = await toPort.elementHandle({ timeout: 5000 });
    const center = box => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    const markerReady = element => {
      const diagram = globalThis.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
      const graph = diagram.FmxGraph;
      const handler = graph.connectionHandler;
      const state = handler.marker?.validState;
      return state && handler.error == null && graph.view.getState(state.cell)?.shape?.node === element;
    };
    try {
      const to = await targetPort.boundingBox();
      assert.ok(from && to, 'Expected visible data ports');
      const start = center(from);
      const end = center(to);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      try {
        await page.mouse.move(end.x, end.y, { steps: 16 });
        if (!await targetPort.evaluate(markerReady)) {
          const current = await targetPort.boundingBox();
          assert.ok(current, 'Expected visible target during drag');
          const point = center(current);
          await page.mouse.move(point.x, point.y);
        }
        await page.waitForFunction(markerReady, targetPort, { timeout: 5000 });
      } catch (error) {
        await page.mouse.move(start.x, start.y);
        throw error;
      } finally { await page.mouse.up(); }
    } finally { await targetPort.dispose(); }
    await page.waitForFunction(({ from, to }) => {
      const diagram = globalThis.bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
      const links = diagram.FLinks.FCollection;
      return links.length === 1 && links[0].FSourcePort.parent.FGuid === from && links[0].FTargetPort.parent.FGuid === to;
    }, { from: importer.id, to: exporter.id }, { timeout: 5000 });
    const { data } = await nativeGraph();
    assert.equal(data.length, 1, 'Expected one independent table-data link');

    const originalSelector = { connection_id: original.connection_id };
    const copySelector = { connection_id: copy.connection_id };
    const linked = await manage('link-import', 'link_reference', { ...originalSelector, target_node_id: importer.id }, {});
    await manage('link-export', 'link_reference', { source_node_id: linked.source_node_id, target_node_id: exporter.id }, {});
    const inspect = await manage('inspect-properties', 'inspect_references', { include_properties: true }, {});
    const ref = inspect.references.find(r => r.node_id === linked.source_node_id);
    assert.equal(ref.connection_id, original.connection_id);
    assert.equal(ref.consumers.length, 2);
    assert.equal(ref.consumers.find(c => c.node_id === exporter.id).other_input_links_count, 1);
    assert.equal(typeof inspect.properties.find(p => p.node_id === linked.source_node_id).binary_unique_string_comparison, 'boolean');
    assert.ok(inspect.properties.find(p => p.node_id === importer.id).values.length);
    await manage('cancel-delete', 'force_delete', { ...originalSelector, confirm_action: 'cancel' }, { deleted: false, cancelled: true });
    const removed = await manage('delete-keep-orphan', 'force_delete', { ...originalSelector, confirm_force_delete: true },
      { deleted: true, orphaned_references: [linked.source_node_id] });
    assert.ok(removed.remaining_active_sqlite_ids.includes(copy.connection_id));
    const broken = await manage('inspect-orphan', 'inspect_references', {}, {});
    const orphan = broken.references.find(r => r.node_id === linked.source_node_id);
    assert.equal(orphan.orphaned, true);
    assert.equal(orphan.consumers.length, 2);
    const fixed = await manage('replace-import', 'replace_reference', { ...copySelector, target_node_id: importer.id }, {});
    assert.equal(fixed.previous_link_tid, orphan.consumers.find(c => c.node_id === importer.id).link_tid);
    assert.deepEqual((await nativeGraph()).data, data);
    await manage('replace-export', 'replace_reference', { replacement_node_id: fixed.source_node_id,
      target_node_id: exporter.id, remove_old_reference: true }, { removed_references: [linked.source_node_id] });
    await manage('delete-clean-orphans', 'force_delete', { ...copySelector, confirm_force_delete: true, cleanup_orphans: true },
      { deleted: true, removed_references: [fixed.source_node_id] });
    const final = await manage('inspect-cleanup', 'inspect_references', {}, { references: [] });
    assert.deepEqual(new Set(final.unconnected_consumers.map(c => c.node_id)), new Set([importer.id, exporter.id]));
    assert.deepEqual((await nativeGraph()).data, data);
    return passed;
  } finally {
    try {
      if (fileOwned) assert.equal(await storage.evaluate(async (fs, path) => {
        if (await fs.FileExists(path)) await fs.DeleteFile(path);
        return fs.FileExists(path);
      }, database), false, 'Temporary SQLite file cleanup failed');
    } finally { await storage.dispose(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runLive(sqliteManageMatrix))); }
  catch (error) {
    console.error('Studio SQLite management matrix failed', error.name);
    process.exitCode = 1;
  }
}
