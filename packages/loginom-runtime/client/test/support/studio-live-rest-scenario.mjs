import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { journalCopy } from '../../lib/execution-journal.mjs';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createCandidateNodeSupport } from '../../lib/node-support.mjs';
import { createNodeTargetBrowserAdapter } from '../../lib/node-target-browser.mjs';
import { makePackageCleanupCode } from '../../lib/package-cleanup.mjs';
import { createStorageBinding } from '../../lib/storage-policy.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { makeWorkspacePrepareCode } from '../../lib/workspace.mjs';
import { safeStudioLogin } from '../../../../../scripts/studio-capabilities/studio-safe-login.mjs';
import { runLive } from './studio-live.mjs';

const compatibility = { loginom_build: '7.4.2', profile_id: 'loginom-7.4.2-linux-chromium-ru', platform: 'linux', browser: 'chromium' };
const scenarioTool = 'dock_connection_rest_scenario', restTool = 'dock_connection_rest', cardTool = 'dock_connection_card';
const baseURL = 'https://example.invalid/items';
const variableURL = 'https://example.invalid/variable/:id';
const saveReopenCodes = new Map([
  ['setup', 'SAVE_REOPEN_SETUP_FAILED'],
  ['save', 'SAVE_REOPEN_SAVE_FAILED'],
  ['open', 'SAVE_REOPEN_OPEN_FAILED'],
  ['inventory', 'SAVE_REOPEN_INVENTORY_FAILED'],
  ['derived', 'SAVE_REOPEN_DERIVED_FAILED'],
  ['cleanup', 'SAVE_REOPEN_CLEANUP_FAILED'],
]);

class SaveReopenError extends Error {
  constructor(stage) {
    super(saveReopenCodes.get(stage));
    this.stage = stage;
  }
}

function diagnostic(error) {
  const code = error?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'UNEXPECTED_ERROR';
}

export function formatRestScenarioError(error, stage) {
  if (error instanceof StudioConfigError) return 'STUDIO_CONFIG_ERROR';
  if (error instanceof SaveReopenError) stage = error.stage;
  if (stage !== undefined) return saveReopenCodes.get(stage) ?? 'SAVE_REOPEN_SETUP_FAILED';
  if (error instanceof assert.AssertionError) {
    if (error.generatedMessage) return 'AssertionError';
    // Node appends comparison output after the explicit assertion message.
    const code = error.message.match(/^(?:[a-z][a-z0-9-]* )?((?:REST|NODE|LINK|LOGINOM)_[A-Z0-9_]{1,56})(?:\r?\n|$)/)?.[1];
    return code ?? 'AssertionError';
  }
  return diagnostic(error);
}

export function verifyRestVariableLink(connected, graph, expected) {
  assert.equal(connected.status, 'SUCCEEDED', diagnostic(connected.error));
  const links = (graph.variable_links ?? []).filter(link => Object.entries(expected).every(([key, value]) => link[key] === value));
  assert.equal(links.length, 1, 'Expected one native link between the requested variable ports');
}

export async function saveRestScenarioCopy(runtime, packagePath, exists) {
  assert.equal(await exists(), false, 'Disposable QA destination already exists');
  const save = await runtime.run('package.save_as', { path: packagePath, conflict_policy: 'fail' },
    { operationId: 'rest-copy-save-reopen' });
  // An equality assertion would append a comparison diff to the error code.
  assert.ok(save.status === 'SUCCEEDED', diagnostic(save.error));
  assert.equal(save.output.reopened, true);
  assert.equal(save.output.package_ref.path, packagePath);
  assert.equal(save.output.package_ref.active_identity, packagePath);
}

async function pins(directory) {
  const [{ actions }, { selectors }] = await Promise.all(['actions', 'selectors'].map(name =>
    readFile(new URL('../../../executor/catalog/' + name + '.json', import.meta.url), 'utf8').then(JSON.parse)));
  const selected = actions.filter(action => action.action_key === 'link.create' || (directory && action.action_key === 'package.save_as'));
  if (directory) selected.find(action => action.action_key === 'package.save_as').effect.allowed_roots = [directory];
  return { actions: new Map(selected.map(action => [action.action_key, action])), selectors: new Map(selectors.map(row => [row.symbol, row])) };
}

function harness({ page, state, execute, getStorageBinding }, pinned, operation_id = 'prepare') {
  const loginomUrl = page.url(), targetOrigin = new URL(loginomUrl).origin, targetBuild = compatibility.loginom_build;
  const metadata = { sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref,
    workspacePreparation: { operation_id, state } };
  const runtime = createActionRuntime({ targetOrigin, targetBuild, execute, pinned, allowCandidate: true,
    onRecord: async record => journalCopy(record), getStorageBinding,
    studioWorkspace: { metadata, loginomUrl }, ...createCandidateNodeSupport({ targetOrigin, targetBuild }) });
  const graphRequest = { document_id: state.document_id, workflow_ref: state.workflow_ref };
  const graphAdapter = createNodeTargetBrowserAdapter({ execute, origin: targetOrigin, build: targetBuild, pinned });
  const passed = [];
  const step = async (id, tool, action, args = {}, expected = {}, code) => {
    console.log('CASE', id);
    const result = await runtime.runStudioOp(findStudioOp(tool), { operation_id: id, document_id: state.document_id,
      workflow_id: state.workflow_ref.workflow_id, action, ...args });
    const detail = id + ' ' + diagnostic(result.error);
    assert.equal(result.status, code ? 'NOT_APPLIED' : 'SUCCEEDED', detail);
    assert.equal(result.error?.code, code, detail);
    assert.equal(result.cleanup_complete, true, id);
    assert.partialDeepStrictEqual(result.output, code || tool === cardTool ? expected : { package_saved: false, ...expected }, id);
    passed.push(id);
    return result.output;
  };
  const api = (id, action, args, expected, code) => step(id, scenarioTool, action, args, expected, code);
  const rest = (id, action, args, expected) => step(id, restTool, action, args, expected);
  const card = (id, action, args, expected) => step(id, cardTool, action, args, expected);
  async function consumer(id, x) {
    const result = await runtime.runNodeTarget({ ...graphRequest, target: { kind: 'new', type: 'integration.rest_request',
      position: { x, y: 440 } }, inputs: [] }, { operationId: id });
    assert.equal(result.status, 'SUCCEEDED', id + ' ' + diagnostic(result.error));
    passed.push(id);
    return result.output.node.ref.node_id;
  }
  async function attachVariables(nodeId) {
    const inventory = () => graphAdapter.observe(graphRequest, Date.now() + 30_000);
    const { nodes } = await inventory();
    const sources = nodes.filter(node => node.type === 'variables.user');
    assert.equal(sources.length, 1, 'Expected one user variable source');
    const [source] = sources;
    const changed = await runtime.runNodeApply({ ...graphRequest, operation_id: 'rest-seed-variables', contract_revision: '1.0.0',
      target: { kind: 'existing', type: 'variables.user', ref: source.ref }, mode: 'values', finish: 'done', inputs: [], mappings: [],
      parameters: { variables: [{ name: 'RestUrl', type: 'string', value: variableURL },
        { name: 'RestTimeout', type: 'integer', value: 42 }, { name: 'RestText', type: 'string', value: 'Studio sample' }] },
      read: { ports: [], sample_rows: 0, require_exact_numbers: false },
      budgets: { configure_ms: 60_000, execute_ms: 20_000, total_ms: 90_000 } });
    assert.equal(changed.status, 'SUCCEEDED', diagnostic(changed.error));
    const current = (await inventory()).nodes;
    const target = current.find(node => node.ref.node_id === nodeId);
    const output = current.find(node => node.ref.node_id === source.ref.node_id)?.variable_outputs
      ?.find(port => port.kind === 'variables' && port.native_index === 4);
    const input = target?.variable_inputs?.find(port => port.kind === 'variables' && port.native_index === 0);
    assert.ok(target?.other_ports.includes('Input_Var-0') && input?.port_guid && output?.port_guid,
      'Derived control variable endpoint is unavailable');
    const workflow_ref = { tab_tid: state.workflow_ref.tab_tid, prefix: state.workflow_ref.prefix };
    const byLabel = node => ({ kind: 'node', node_label: node.label, workflow_ref });
    const connected = await runtime.run('link.create', { source_node: byLabel(source), target_node: byLabel(target),
      source_port: { kind: 'var', index: output.native_index }, target_port: { kind: 'var', index: 0 } },
    { operationId: 'rest-attach-variables' });
    verifyRestVariableLink(connected, await inventory(), {
      source: source.ref.node_id, target: nodeId, source_port_guid: output.port_guid,
      target_port_guid: input.port_guid, kind: 'variables',
    });
    passed.push('rest-attach-variables');
  }
  return { runtime, api, rest, card, consumer, attachVariables, passed };
}

async function setup(context, pinned) {
  const { api, rest, card, consumer, ...other } = harness(context, pinned);
  const a = await rest('rest-a', 'create', { settings: { base_url: baseURL, label_mode: 'custom', title: 'REST scenario A' } });
  const b = await card('rest-b', 'create_rest', { label: 'REST scenario B', base_url: baseURL + '/b', authentication: 'none' });
  const r = await card('reference-a', 'add_reference', { connection_id: a.connection_id });
  const derived = await api('derive-a', 'add_derived', { connection_id: a.connection_id }, { has_control_variables_port: true });
  const first = await consumer('first-request', 280), second = await consumer('second-request', 600);
  await api('first-link', 'link_consumer', { source_node_id: r.node_id, target_node_id: first }, { source_node_id: r.node_id });
  await api('second-link', 'link_consumer', { source_node_id: r.node_id, target_node_id: second }, { source_node_id: r.node_id });
  const graph = await api('inspect-two-consumers', 'inspect_scenario');
  assert.equal(graph.references.find(node => node.node_id === r.node_id).consumers.length, 2);
  return { ...other, api, rest, a: a.connection_id, b: b.connection_id, r: r.node_id, d: derived.node_id, first, second };
}

export async function smokeRestScenario() {
  const pinned = await pins();
  return runLive(async context => {
    const { page } = context;
    const origin = new URL(page.url()).origin;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const { api, rest, a, b, d, r, first, second, attachVariables, passed } = await setup(context, pinned);
    const node_id = d, ref = { node_id: r };
    await api('read-derived', 'read_derived', { node_id }, { settings: { base_url: baseURL } });
    await api('edit-derived', 'update_derived', { node_id, settings: { method: 'POST', timeout_ms: 42 } },
      { settings: { method: 'POST', timeout_ms: 42 } });
    await api('cancel-derived', 'cancel_derived', { node_id, settings: { timeout_ms: 99 } }, { settings: { timeout_ms: 42 } });
    await api('restore-derived', 'restore_derived', { node_id }, { settings: { method: 'GET' } });
    await rest('edit-base', 'update', { connection_id: a, settings: { timeout_ms: 150 } });
    await api('update-derived-from-base', 'update_derived_from_base', { node_id }, { settings: { timeout_ms: 150 } });
    await attachVariables(d);
    const variable = name => ({ mode: 'variable', variable: name });
    const bindings = { base_url: variable('RestUrl'), timeout_ms: variable('RestTimeout'),
      username: variable('RestText'), password: variable('RestText') };
    await api('variable-derived', 'update_derived', { node_id, auth: { mode: 'basic' }, variable_bindings: bindings },
      { variable_bindings: bindings, auth: { auth_mode: 'basic' } });
    await api('discard-direct', 'cancel_derived', { node_id, variable_bindings: { timeout_ms: { mode: 'direct' } } },
      { variable_bindings: { timeout_ms: bindings.timeout_ms } });
    await api('replace-with-derived', 'replace_consumer_link', { source_node_id: d, target_node_id: first }, { source_node_id: d });
    await api('unlink-derived', 'unlink_consumer', { target_node_id: first }, { source_node_id: null });
    await api('retarget-reference', 'retarget_reference', { ...ref, connection_id: b }, { connection_id: b });
    await api('clear-reference', 'retarget_reference', { ...ref, clear_source: true }, { connection_id: null });
    await api('restore-reference', 'retarget_reference', { ...ref, connection_id: b }, { connection_id: b });
    const restored = await api('inspect-restored-reference', 'inspect_scenario');
    if (restored.consumers.find(consumer => consumer.node_id === second).status === 'free')
      await api('link-restored-reference', 'link_consumer', { source_node_id: r, target_node_id: second });
    const removed = await api('force-delete-in-use', 'force_delete', { connection_id: b, confirm_force_delete: true });
    assert.deepEqual(removed.orphaned_references.map(node => node.node_id), [r]);
    await api('retarget-orphan', 'retarget_reference', { ...ref, connection_id: a }, { connection_id: a });
    const c = await rest('rest-c', 'create', { settings: { base_url: baseURL + '/c' } });
    const final = await api('bulk-force-delete', 'force_delete',
      { connection_ids: [a, c.connection_id], confirm_force_delete: true, cleanup_orphans: true });
    assert.deepEqual(final.removed_orphans, [r]);
    assert.deepEqual(final.orphaned_derived_nodes.map(node => node.node_id), [d]);
    assert.ok(final.affected_consumers.some(node => node.node_id === second && node.status === 'free'));
    await api('derived-base-missing', 'read_derived', { node_id }, {}, 'REST_DERIVED_BASE_MISSING');
    return passed;
  });
}

class StudioConfigError extends Error {}

// Separate opt-in case. Save only a newly named package in an isolated personal QA directory.
export async function restScenarioSaveReopen() {
  const { ATTEMPT_DIR, STUDIO_CONFIG, LOGINOM_DOCK_TEST_BROWSER, STUDIO_QA_DIRECTORY } = process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && LOGINOM_DOCK_TEST_BROWSER && STUDIO_QA_DIRECTORY && !process.env.DEBUG,
    'Use an isolated live attempt with a personal QA directory');
  const config = await readFile(STUDIO_CONFIG, 'utf8').catch(() => {
    throw new StudioConfigError('Studio QA config file could not be read');
  });
  let credentials;
  try {
    credentials = JSON.parse(config);
  } catch {
    throw new StudioConfigError('Studio QA config file is not valid JSON');
  }
  if (typeof credentials?.url !== 'string' || !credentials.url.trim() ||
      typeof credentials?.username !== 'string' || !credentials.username.trim() ||
      typeof credentials?.password !== 'string') {
    throw new StudioConfigError('Studio QA config requires a URL, username and password');
  }
  let url;
  try {
    url = new URL(credentials.url);
  } catch {
    throw new StudioConfigError('Studio QA config URL is invalid');
  }
  const directory = STUDIO_QA_DIRECTORY.replace(/\/$/, '');
  assert.ok(directory.startsWith('/' + credentials.username + '/') &&
    directory.split('/').slice(1).every(part => part && part !== '.' && part !== '..' && !/[\\\p{Cc}]/u.test(part)));
  const packagePath = directory + '/rest-scenario-' + randomUUID() + '.lgp';
  const [pinned, { chromium }] = await Promise.all([pins(directory), import('playwright-core')]);
  url.searchParams.set('testable', 'true');
  const browser = await chromium.launch({ executablePath: LOGINOM_DOCK_TEST_BROWSER, args: ['--no-proxy-server'] });
  let page, state, stage = 'setup', attemptedSave = false, closed = false;
  const execute = code => runInNewContext(code)(page);
  const prepare = async (operationId, open) => {
    const result = await execute(makeWorkspacePrepareCode({ loginomUrl: url.href, compatibility, sessionId: 'live', operationId,
      ...(open ? { intent: 'open_package', packagePath } : {}) }));
    assert.equal(result.status, 'READY', diagnostic(result.error));
    assert.equal(result.package_ref.path, open ? packagePath : null);
    return result;
  };
  const storage = (remove, draftOpen = false) => page.evaluate(async ({ packagePath, directory, remove, draftOpen }) => {
    const map = globalThis.bg.app.Application.FInstance.FMainForm.FMapTree;
    if (map.PackageNodes.Count !== (draftOpen ? 1 : 0)) throw Error('Expected an isolated Studio session');
    const store = await map.FServerConnection.Session.get_FileStorage();
    if (!await store.DirectoryExists(directory)) throw Error('QA directory unavailable');
    if (remove && await store.FileExists(packagePath)) await store.DeleteFile(packagePath);
    return store.FileExists(packagePath);
  }, { packagePath, directory, remove, draftOpen });
  const logout = async () => {
    await page.locator('[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]').click();
    await page.locator('[data-tid="MF;AppMenuForm;btnLogOut"]').click();
    await page.locator('[data-tid="LoginForm;Login;edtUsername"]').waitFor();
  };
  try {
    page = await browser.newPage({ viewport: { width: 1700, height: 1100 } });
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await safeStudioLogin(page, credentials);
    await page.route('**/*', route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
    assert.equal(await storage(false), false);
    state = await prepare('prepare', false);
    const storageBinding = createStorageBinding({
      sessionId: 'live', origin: url.origin, build: compatibility.loginom_build,
      documentId: state.document_id, account: state.loginom_account,
      directories: { packages: directory, inputs: directory, exports: directory },
    });
    const draft = await setup({ page, state, execute, getStorageBinding: () => storageBinding }, pinned);
    const retained = await draft.api('inspect-before-save', 'inspect_scenario');
    const expected = await draft.api('edit-before-save', 'update_derived', { node_id: draft.d, settings: { timeout_ms: 73 } },
      { settings: { timeout_ms: 73 } });
    stage = 'save';
    await saveRestScenarioCopy(draft.runtime, packagePath, async () => {
      const exists = await storage(false, true);
      attemptedSave = exists === false;
      return exists;
    });
    stage = 'open';
    state = await prepare('rest-copy-open', true);
    const reopened = harness({ page, state, execute }, pinned, 'rest-copy-open');
    stage = 'inventory';
    const actual = await reopened.api('inspect-after-save', 'inspect_scenario');
    assert.deepEqual(actual.connections, retained.connections);
    for (const [key, id] of [['references', draft.r], ['derived_nodes', draft.d]]) {
      const before = retained[key].find(node => node.node_id === id);
      const after = actual[key].find(node => node.node_id === id);
      assert.ok(before && after && after.orphaned === before.orphaned && after.output_port === before.output_port &&
        after.has_control_variables_port === before.has_control_variables_port, key + ' ports changed after reopen');
    }
    assert.deepEqual(actual.consumers.map(({ node_id, source_node_id }) => [node_id, source_node_id]),
      retained.consumers.map(({ node_id, source_node_id }) => [node_id, source_node_id]));
    stage = 'derived';
    await reopened.api('derived-after-save', 'read_derived', { node_id: draft.d },
      { settings: expected.settings, variable_bindings: expected.variable_bindings });
    return [...draft.passed, 'save+reopen', ...reopened.passed];
  } catch {
    throw new SaveReopenError(stage);
  } finally {
    try {
      let fileDeleted = false;
      if (attemptedSave && state && !state.package_ref.path) {
        const inventory = await page.evaluate(() => {
          const map = globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree;
          const connected = map?.FServerConnection?.Connected === true;
          const count = map?.PackageNodes?.Count ?? -1;
          const raw = count === 1 ? map.PackageNodes.Items(0)?.PackageFileName : null;
          const path = typeof raw === 'string' && raw ? '/' + raw.replaceAll('\\', '/').replace(/^\/+/, '') : null;
          return { connected, count, path };
        });
        if (!inventory.connected || inventory.count === 0) {
          if (!inventory.connected) await safeStudioLogin(page, credentials);
          assert.equal(await storage(true, false), false, 'Disposable QA file cleanup failed');
          await logout();
          closed = true;
          fileDeleted = true;
        } else if (inventory.count === 1 && inventory.path === packagePath) {
          state = await prepare('rest-copy-cleanup-open', true);
        } else if (inventory.count !== 1 || inventory.path !== null) {
          throw new Error('Unexpected Studio package inventory during disposable REST scenario cleanup');
        }
      }
      if (state && !fileDeleted) {
        const receipt = await execute(makePackageCleanupCode({ sessionId: 'live', documentId: state.document_id,
          loginomUrl: url.href, loginomBuild: compatibility.loginom_build, account: state.loginom_account,
          tabTid: state.workflow_ref.tab_tid, packagePath: state.package_ref.path,
          ...(state.package_ref.path ? { cliDiscard: 'require_clean' } : { unsavedDraft: true, cliDiscard: 'unsaved_mutations' }) }));
        closed = receipt.package_closed && receipt.logged_out;
        assert.ok(closed, 'Disposable REST scenario cleanup failed');
      }
      if (attemptedSave && closed && !fileDeleted) {
        await safeStudioLogin(page, credentials);
        assert.equal(await storage(true), false, 'Disposable QA file cleanup failed');
        await logout();
      }
    } catch {
      throw new SaveReopenError('cleanup');
    } finally {
      await browser.close().catch(() => { throw new SaveReopenError('cleanup'); });
    }
  }
}

if (import.meta.main) {
  const persist = process.env.STUDIO_REST_SCENARIO_SAVE_REOPEN === '1';
  if (!process.env.ATTEMPT_DIR || !process.env.STUDIO_CONFIG || !process.env.LOGINOM_DOCK_TEST_BROWSER ||
    (persist && !process.env.STUDIO_QA_DIRECTORY)) {
    console.error('Studio REST scenario needs the isolated live attempt environment');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(await (persist ? restScenarioSaveReopen() : smokeRestScenario()))); }
    catch (error) {
      console.error('Studio REST scenario failed', formatRestScenarioError(error, persist ? 'setup' : undefined));
      process.exitCode = 1;
    }
  }
}
