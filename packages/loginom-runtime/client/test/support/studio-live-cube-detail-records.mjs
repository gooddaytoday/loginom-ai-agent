import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { browserDownloadScript } from '../../lib/browser-downloads.mjs';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createJavascriptCodeNodeSupport } from '../../lib/javascript-code-node.mjs';
import { makePackageCleanupCode } from '../../lib/package-cleanup.mjs';
import { createRedactor } from '../../lib/redact.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { makeWorkspacePrepareCode } from '../../lib/workspace.mjs';
import { safeStudioLogin } from '../../../../../scripts/studio-capabilities/studio-safe-login.mjs';

// Run via scripts/studio-capabilities/run-cli-attempt.sh in an isolated Studio QA profile.
async function smoke({ page, state, execute }) {
  const targetBuild = '7.4.2', loginomUrl = page.url(), targetOrigin = new URL(loginomUrl).origin;
  const redactor = createRedactor();
  const artifacts = resolve(process.env.ATTEMPT_DIR, 'artifacts');
  await mkdir(artifacts, { recursive: true, mode: 0o700 });
  const metadata = { sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref, artifacts,
    workspacePreparation: { operation_id: 'prepare', state } };
  const runtime = createActionRuntime({
    studioWorkspace: { metadata, loginomUrl }, targetBuild, targetOrigin, redactor, execute, allowCandidate: true,
    onRecord: async event => event, pinned: { actions: new Map(), selectors: new Map() },
    ...createJavascriptCodeNodeSupport({ targetBuild, targetOrigin, redactor }),
  });
  const seed = await runtime.runNodeApply({
    operation_id: 'detail-source', contract_revision: '1.0.0', document_id: state.document_id,
    workflow_ref: state.workflow_ref,
    target: { kind: 'new', type: 'programming.javascript', position: { x: 240, y: 160 } },
    mode: 'script', inputs: [], mappings: [], finish: 'execute',
    read: { ports: [0], sample_rows: 4, require_exact_numbers: false },
    budgets: { configure_ms: 180000, execute_ms: 60000, total_ms: 300000 },
    parameters: { schema_mode: 'code', input_state: 'unconnected', source_text: `
import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([
  {Name:"Region",DataType:DataType.String},{Name:"Shop",DataType:DataType.String},
  {Name:"Amount",DataType:DataType.Integer}
]);
for (const [region,shop,amount] of [["North","A",12],["North","A",12],["North","B",0],["South","B",null]]) {
  OutputTable.Append();
  OutputTable.Set("Region",region);
  OutputTable.Set("Shop",shop);
  OutputTable.Set("Amount",amount);
}` },
  });
  assert.equal(seed.status, 'SUCCEEDED', seed.error?.code);
  const identity = { document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
    node_id: seed.output.node.node_id, output_port: 'Output_Data-0' };
  const passed = [];
  const call = async (id, tool, args) => {
    const result = await runtime.runStudioOp(findStudioOp(tool), { ...identity, operation_id: id, ...args });
    assert.equal(result.status, 'SUCCEEDED', id + ' ' + (result.error?.message ?? ''));
    if (tool.startsWith('dock_visualizer_cube_')) assert.equal(result.output.package_saved, false, id);
    passed.push(id);
    return result.output;
  };
  const layout = (id, args) => call(id, 'dock_visualizer_cube_layout', args);
  const detail = (id, args) => call(id, 'dock_visualizer_cube_detail_records', args);
  await layout('detail-create-cube', { action: 'read', create_if_missing: true });
  await call('detail-add-fact', 'dock_visualizer_chart_cube', { kind: 'cube', dimension: 'Region', fact: 'Amount' });
  await layout('detail-place-axes', { action: 'configure', rows: ['Region'], columns: ['Shop'] });
  const { matrix } = await layout('detail-read-pivot', { action: 'read', max_rows: 15, max_cols: 15 });

  function address(rowName, colName) {
    const row = matrix.rows.find(row => row.parts.some(part => part.caption === rowName));
    const col = matrix.columns.find(col => col.parts.some(part => part.caption === colName));
    assert.ok(row && col, 'Confirmed pivot address');
    return { row_index: row.row_index, col_index: col.col_index };
  }

  const northA = address('North', 'A');
  const table = await detail('detail-table', { action: 'read', mode: 'table', cell: northA, return_to_scenario: false });
  assert.equal(table.rows_total, 2);
  assert.equal(table.returned_to_scenario, false);
  assert.equal((await detail('detail-empty', { action: 'read', cell: address('South', 'A'),
    return_to_scenario: false })).rows_total, 0);
  const nullable = await detail('detail-null', { action: 'read', cell: address('South', 'B'), return_to_scenario: false });
  assert.equal(nullable.rows_total, 1);
  assert.equal(nullable.rows[0][nullable.columns.findIndex(column => column.name === 'Amount')], null);
  const open = { cell: northA, return_to_scenario: false };
  await detail('detail-options', { ...open, action: 'configure', show_record_number: true, show_nulls: true });
  await detail('detail-sort', { ...open, action: 'sort', keys: [{ column: 'Region', direction: 'desc' },
    { column: 'Amount', direction: 'asc' }] });
  await detail('detail-search', { ...open, action: 'search', query: 'North', scope: 'in_column', column: 'Region' });
  await detail('detail-format', { ...open, action: 'format', order: ['Amount', 'Region', 'Shop'] });
  for (const mode of ['table', 'form']) {
    for (const format of ['xlsx', 'html']) {
      const file = await detail('detail-' + mode + '-' + format, { ...open, action: 'export', mode, format, file_name: mode });
      assert.equal(file.export.signature_verified, true);
      assert.equal(file.export.temp_cleaned, true);
    }
  }
  for (const display_mode of ['name', 'both', 'label']) {
    const form = await detail('detail-form-' + display_mode, { ...open, action: 'configure', mode: 'form', display_mode });
    assert.equal(form.display_mode, display_mode);
  }
  assert.equal((await detail('detail-last', { ...open, action: 'navigate', step: 'last' })).record_index, 2);
  assert.equal((await detail('detail-first', { ...open, action: 'navigate', step: 'first' })).record_index, 1);
  assert.equal((await detail('detail-goto', { ...open, action: 'navigate', step: 'goto', record_index: 2 })).record_index, 2);
  const closed = await detail('detail-close', { action: 'configure', enabled: false });
  assert.equal(closed.enabled, false);
  assert.equal(closed.returned_to_scenario, true);
  return passed;
}

async function runLive() {
  const { ATTEMPT_DIR, STUDIO_CONFIG, LOGINOM_DOCK_TEST_BROWSER } = process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && !process.env.DEBUG, 'Use an isolated attempt without debug logs');
  const credentials = JSON.parse(await readFile(STUDIO_CONFIG, 'utf8'));
  const loginomUrl = new URL(credentials.url);
  loginomUrl.searchParams.set('testable', 'true');
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: LOGINOM_DOCK_TEST_BROWSER, args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1700, height: 1100 }, acceptDownloads: true });
    await page.addInitScript({ content: browserDownloadScript(loginomUrl.href) });
    await page.goto(loginomUrl.href, { waitUntil: 'domcontentloaded' });
    await safeStudioLogin(page, credentials);
    const execute = code => runInNewContext(code)(page);
    const sessionId = 'live', operationId = 'prepare';
    const compatibility = { loginom_build: '7.4.2', profile_id: 'loginom-7.4.2-linux-chromium-ru', platform: 'linux', browser: 'chromium' };
    const state = await execute(makeWorkspacePrepareCode({ sessionId, operationId, loginomUrl: loginomUrl.href, compatibility }));
    assert.equal(state.status, 'READY');
    assert.ok(state.created_draft && state.ownership_verified && state.package_ref.read_only === false);
    try {
      const observer = await page.evaluateHandle(() => {
        const { Session: session } = globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
        const methods = ['SavePackage', 'SavePackageAs'];
        const originals = methods.map(name => session[name]);
        if (originals.some(method => typeof method !== 'function')) throw Error('Save observation unavailable');
        const counts = [0, 0];
        methods.forEach((name, index) => {
          session[name] = () => { counts[index]++; throw Error('Unexpected package write'); };
        });
        return () => {
          methods.forEach((name, index) => { session[name] = originals[index]; });
          return counts;
        };
      });
      let passed;
      try {
        passed = await smoke({ page, state, execute });
        assert.equal(await page.locator('[data-tid$=";WizardModelConnectionForm"]:visible,.x-window:visible').count(), 0);
      } finally {
        const counts = await observer.evaluate(stop => stop());
        await observer.dispose();
        assert.deepEqual(counts, [0, 0]);
      }
      return { passed, save: 0, save_as: 0 };
    } finally {
      const closed = await execute(makePackageCleanupCode({ sessionId, documentId: state.document_id,
        loginomUrl: loginomUrl.href, loginomBuild: compatibility.loginom_build, account: state.loginom_account,
        tabTid: state.workflow_ref.tab_tid, packagePath: null, unsavedDraft: true, cliDiscard: 'unsaved_mutations' }));
      assert.ok(closed.package_closed && closed.logged_out, 'Draft cleanup failed');
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  runLive().then(report => console.log(JSON.stringify(report))).catch(error => {
    console.error('Studio Cube record detailing smoke failed', error.name, error.message);
    process.exitCode = 1;
  });
}
