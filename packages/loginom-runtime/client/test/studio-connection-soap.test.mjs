import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionRuntime } from '../lib/executor.mjs';
import { createRedactor } from '../lib/redact.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'soap', document_id: 'doc-1', workflow_id: 'wf-1', action: 'create' };
const soap = () => findStudioOp('dock_connection_soap');

test('Dock admits a SOAP connection with an HTTPS WSDL and journals only its scope', () => {
  const { workspaceContext } = createStudioFixture();
  assert.ok(soap(), 'dock_connection_soap is registered');
  const settings = { wsdl_source: 'https://example.invalid/service.wsdl' };
  const prepared = soap().prepare({ ...request, settings }, workspaceContext);
  assert.deepEqual(prepared.browserTask.parameters.settings, settings);
  assert.deepEqual(prepared.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', action: 'create' });
});

test('reads the inherited WSDL authentication and returns to the scenario', async () => {
  const f = soapFixture();
  const outcome = await f.run('read');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.settings.wsdl_source, 'https://example.invalid/service.wsdl?wsdl');
  assert.equal(outcome.output.settings.timeout_ms, 60_000);
  assert.equal(outcome.output.effective_client_auth_mode, 'basic');
  assert.equal(outcome.output.client_auth, undefined);
  assert.equal(outcome.output.package_saved, false);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.equal(f.secretReads, 0);
});

test('uses the connection ID when the automatic label collides after redaction', async () => {
  const plainWsdl = 'https://example.invalid/service.wsdl';
  const wsdl = plainWsdl + '?singleWsdl';
  const plainLabel = 'SOAP: ' + plainWsdl;
  const f = soapFixture({
    existingSettings: { wsdl_source: wsdl, title: 'SOAP: ' + wsdl, label_mode: true },
    otherSettings: { wsdl_source: plainWsdl, title: plainLabel, label_mode: true, timeout_ms: 30_000 },
  });
  const read = await f.run('read');
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(read.output.connection_id, f.row.data.Data.Guid);
  assert.equal(read.output.label_redacted, true);
  assert.equal(Object.hasOwn(read.output, 'label'), false);
  assert.equal(Object.hasOwn(read.output.settings, 'title'), false);

  const update = await f.run('update', {
    connection_id: read.output.connection_id, settings: { timeout_ms: 5000 },
  });
  assert.equal(update.status, 'SUCCEEDED', JSON.stringify(update));
  assert.equal(update.output.settings.timeout_ms, 5000);
  const other = await f.run('read', { label: plainLabel });
  assert.equal(other.status, 'SUCCEEDED', JSON.stringify(other));
  assert.notEqual(other.output.connection_id, read.output.connection_id);
  assert.equal(other.output.label, plainLabel);
  assert.equal(other.output.settings.title, plainLabel);
  assert.equal(other.output.settings.timeout_ms, 30_000);
  assert.deepEqual(f.saves, []);
});

const wsdl = 'http://example.invalid:9/service.wsdl?a=1&b=2';
const autoLabel = 'SOAP: ' + wsdl;
const deletePrompt = 'Действительно удалить подключение ' + autoLabel + '?';

test('deletes a SOAP card by GUID when Studio formats the redacted auto-label in the prompt', async () => {
  const f = soapFixture({
    existingSettings: { wsdl_source: wsdl, title: autoLabel, label_mode: true },
    deleteMessage: { cfg: 'Действительно удалить подключение SOAP: http://<wbr>example.invalid:9/<wbr>service.wsdl?a=1&amp;b=2?',
      text: deletePrompt },
  });
  const connection_id = f.row.data.Data.Guid;
  const inventory = await f.manage('list');
  assert.equal(inventory.status, 'SUCCEEDED', inventory.error?.code);
  assert.partialDeepStrictEqual(inventory.output.connections[0], { connection_id, provider: 'soap', label_redacted: true });

  const result = await f.manage('delete', { connection_id, confirm_delete: true });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.partialDeepStrictEqual(result.output, { connection_id, deleted: true, package_saved: false });
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.saves, []);
});

test('refuses SOAP deletion when the rendered prompt names a different card', async () => {
  const f = soapFixture({
    existingSettings: { wsdl_source: wsdl, title: autoLabel, label_mode: true },
    deleteMessage: { cfg: deletePrompt, text: 'Действительно удалить подключение Other SOAP?' },
  });
  const connection_id = f.row.data.Data.Guid;
  const result = await f.manage('delete', { connection_id, confirm_delete: true });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error?.code, 'CONNECTION_DELETE_UNAVAILABLE');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);

  const inventory = await f.manage('list');
  assert.equal(inventory.status, 'SUCCEEDED', inventory.error?.code);
  assert.equal(inventory.output.connections[0].connection_id, connection_id);
  assert.deepEqual(f.saves, []);
});

test('omits credentials in existing WSDL sources, titles and test diagnostics', async () => {
  const wsdl = 'https://example.invalid/primary?X-Goog-Signature=fixture-google-signature' +
    '&X-Goog-Credential=fixture-google-credential';
  const reserve = 'https://fixture-url-user:fixture-url-password@example.invalid/reserve' +
    "?X-Amz-Signature=fixture-aws-signature&sas=fixture-sas-prefix'fixture-sas-suffix#fixture-fragment-value";
  const label = 'SOAP: ' + wsdl;
  const f = soapFixture({ existingSettings: {
    wsdl_source: wsdl, reserve_source: reserve, reserve_enabled: true, title: label, label_mode: true,
  } });
  const read = await f.run('read');
  const tested = await f.run('test', { source: 'reserve' });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(tested.status, 'SUCCEEDED', JSON.stringify(tested));
  assert.doesNotMatch(JSON.stringify({ read, tested, journal: f.journal }),
    /fixture-(?:google-|aws-|sas-|url-|fragment-)/);
  assert.equal(read.output.settings.wsdl_source, 'https://example.invalid/primary');
  assert.equal(read.output.label_redacted, true);
  assert.equal(Object.hasOwn(read.output, 'label'), false);
  assert.equal(Object.hasOwn(read.output.settings, 'title'), false);
  assert.equal(Object.hasOwn(tested.output.tested_settings, 'title'), false);
  assert.equal(tested.output.tested_settings.reserve_source, 'https://example.invalid/reserve');
  assert.equal(tested.output.diagnostic, 'HTTP 500');
  assert.equal(f.stored().wsdl_source, wsdl);
  assert.equal(f.stored().reserve_source, reserve);
  assert.deepEqual(f.saves, []);
});

test('confirms the empty WSDL warning once when creating with explicit consent', async () => {
  const f = soapFixture({ empty: true });
  const result = await f.run('create', { accept_empty: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.wsdl_source, '');
  assert.deepEqual(f.doneClicks, ['Готово', 'Всё равно продолжить']);
  assert.deepEqual(f.saves, []);
});

test('refuses an empty WSDL without explicit consent before clicking Done', async () => {
  const creation = soapFixture({ empty: true });
  await assert.rejects(creation.run('create', { accept_empty: false }), { code: 'SOAP_INVALID_ARGUMENTS' });
  assert.equal(creation.dispatches(), 0);

  const f = soapFixture({ existingSettings: { wsdl_source: '' } });
  const result = await f.run('update', { settings: { comment: 'Trial only' } });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error?.code, 'SOAP_EMPTY_SOURCE');
  assert.deepEqual(f.doneClicks, []);
});

test('does not confirm a warning for a nonempty WSDL even with accept_empty', async () => {
  const f = soapFixture({ empty: true, warnOnDone: true });
  const result = await f.run('create', {
    accept_empty: true, settings: { wsdl_source: 'https://example.invalid/service.wsdl' },
  });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error?.code, 'SOAP_UNCONFIRMED');
  assert.deepEqual(f.doneClicks, ['Готово']);
});

test('creates from an absolute FileStorage path with the automatic title committed before Done', async () => {
  const f = soapFixture({ empty: true, retainFilePicker: false });
  const result = await f.run('create', { settings: { wsdl_source: '/test-user/example.wsdl' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.wsdl_source, '/test-user/example.wsdl');
  assert.equal(result.output.settings.title, 'SOAP: /test-user/example.wsdl');
  assert.equal(result.output.label, 'SOAP: /test-user/example.wsdl');
  assert.equal(result.output.status, 'untested');
  assert.equal(f.stored().wsdl_source, '/test-user/example.wsdl');
  assert.deepEqual(f.doneClicks, ['Готово']);
  assert.deepEqual(f.saves, []);
});

test('updates an automatic SOAP label after selecting a local WSDL in a lingering file dialog', async () => {
  const previousWsdl = 'https://example.invalid/previous.wsdl';
  const f = soapFixture({
    existingSettings: { wsdl_source: previousWsdl, title: 'SOAP: ' + previousWsdl, label_mode: true },
  });
  const connection_id = f.row.data.Data.Guid;
  const wsdl_source = '/test-user/updated.wsdl';
  const title = 'SOAP: ' + wsdl_source;
  const result = await f.run('update', { connection_id, settings: { wsdl_source } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.connection_id, connection_id);
  assert.partialDeepStrictEqual(result.output.settings, { wsdl_source, label_mode: 'auto', title });
  assert.equal(result.output.label, title);
  assert.deepEqual(f.doneClicks, ['Готово']);
  assert.deepEqual(f.saves, []);
});

for (const action of ['cancel', 'test']) {
  test(`${action} discards a local WSDL trial after committing the source field`, async () => {
    const previousWsdl = 'https://example.invalid/previous.wsdl';
    const title = 'SOAP: ' + previousWsdl;
    const f = soapFixture({ existingSettings: { wsdl_source: previousWsdl, title, label_mode: true } });
    const before = structuredClone(f.stored());
    const wsdl_source = '/test-user/trial.wsdl';
    const result = await f.run(action, {
      settings: { wsdl_source }, ...(action === 'test' ? { scope: 'wizard' } : {}),
    });

    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    if (action === 'test') {
      assert.equal(result.output.test_passed, true);
      assert.partialDeepStrictEqual(result.output.tested_settings, { wsdl_source, title: 'SOAP: ' + wsdl_source });
    }
    assert.deepEqual(f.testedSources, action === 'test' ? [wsdl_source] : []);
    assert.partialDeepStrictEqual(result.output.settings, { wsdl_source: previousWsdl, label_mode: 'auto', title });
    assert.deepEqual(f.stored(), before);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(f.doneClicks, []);
    assert.deepEqual(f.saves, []);
  });
}

test('creates with a custom title even when it equals the current automatic title', async () => {
  for (const title of ['My SOAP service', 'SOAP-сервис']) {
    const f = soapFixture({ empty: true });
    const result = await f.run('create', { settings: { wsdl_source: '/test-user/example.wsdl', title } });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.settings.label_mode, 'custom');
    assert.equal(result.output.settings.title, title);
    assert.equal(result.output.label, title);
    assert.deepEqual(f.doneClicks, ['Готово']);
    assert.deepEqual(f.saves, []);
  }
});

test('commits local reserve WSDL and XSLT selections before applying the wizard', async () => {
  const f = soapFixture();
  const settings = { reserve_enabled: true, reserve_source: '/test-user/reserve.wsdl',
    xslt_enabled: true, xslt_source: '/test-user/transform.xslt' };
  const result = await f.run('update', { settings });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output.settings, settings);
  assert.deepEqual(f.doneClicks, ['Готово']);
  assert.deepEqual(f.saves, []);
});

test('keeps WSDL Basic distinct from the separate OAuth client and redacts both secrets', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dock-soap-fixture-'));
  const previous = process.env.LOGINOM_SOAP_SECRETS_DIR;
  const previousEnv = process.env.LOGINOM_SOAP_SECRET_FIXTURE;
  process.env.LOGINOM_SOAP_SECRETS_DIR = dir;
  const basic = 'fixture-value-file', oauth = 'fixture-value-env';
  process.env.LOGINOM_SOAP_SECRET_FIXTURE = oauth;
  t.after(() => {
    if (previous === undefined) delete process.env.LOGINOM_SOAP_SECRETS_DIR;
    else process.env.LOGINOM_SOAP_SECRETS_DIR = previous;
    if (previousEnv === undefined) delete process.env.LOGINOM_SOAP_SECRET_FIXTURE;
    else process.env.LOGINOM_SOAP_SECRET_FIXTURE = previousEnv;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'sample.txt'), basic + '\r\n');
  writeFileSync(join(dir, 'large.txt'), 'a'.repeat(4097));
  writeFileSync(join(dir, 'malformed.txt'), Buffer.from([0xc3, 0x28]));
  if (process.platform !== 'win32') symlinkSync(join(dir, 'sample.txt'), join(dir, 'link.txt'));
  const f = soapFixture({ stackedAuth: true });
  for (const file of ['../sample.txt', 'large.txt', 'malformed.txt', ...(process.platform !== 'win32' ? ['link.txt'] : [])]) {
    await assert.rejects(() => f.run('update', { wsdl_auth: { mode: 'basic', password_ref: { file } } }),
      { code: 'SOAP_SECRET_REF_UNAVAILABLE' });
  }
  assert.equal(f.dispatches(), 0);
  const result = await f.run('update', {
    settings: { client_uses_wsdl_auth: false, comment: 'line 1\nline 2' },
    wsdl_auth: { mode: 'basic', username: 'test-user', password_ref: { file: 'sample.txt' } },
    client_auth: { mode: 'oauth', token_ref: { env: 'LOGINOM_SOAP_SECRET_FIXTURE' } },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.effective_client_auth_mode, 'oauth');
  assert.equal(result.output.wsdl_auth.mode, 'basic');
  assert.equal(result.output.wsdl_auth.secret_applied, true);
  assert.equal(result.output.client_auth.secret_applied, true);
  assert.equal(f.stored().wsdl_auth.mode, 2);
  assert.equal(f.stored().wsdl_auth.password, basic);
  assert.equal(f.stored().client_auth.token, oauth);
  assert.equal(f.secretReads, 0);
  assert.doesNotMatch(JSON.stringify({ result, journal: f.journal }), /fixture-value-(file|env)|sample\.txt/);
  assert.deepEqual(f.saves, []);
});

test('rejects direct credentials, traversal and the unavailable certificate store', () => {
  const { workspaceContext } = createStudioFixture();
  for (const patch of [
    { wsdl_auth: { mode: 'oauth', token: 'direct' } },
    { wsdl_auth: { mode: 'oauth', token_ref: { env: 'OPENAI_API_KEY' } } },
    { wsdl_auth: { mode: 'oauth', token_ref: { env: 'LOGINOM_SOAP_SECRET_FIXTURE', file: 'one.txt' } } },
    { settings: { wsdl_source: 'https://test-user@example.invalid/' } },
    { settings: { wsdl_source: 'https://example.invalid/?access_token=direct' } },
    { settings: { wsdl_source: '/test-user/../other.wsdl' } },
    { settings: { timeout_ms: '5000' } },
    { settings: { timeout_ms: 1.5 } },
  ]) assert.throws(() => soap().prepare({ ...request, accept_empty: true, ...patch }, workspaceContext));
  assert.throws(() => soap().prepare({
    ...request, accept_empty: true, wsdl_auth: { mode: 'client_cert_store' },
  }, workspaceContext), { code: 'SOAP_CERT_STORE_UNSUPPORTED' });
});

test('resets custom title on hover and preserves the timeout and certificate-file semantics', async () => {
  const f = soapFixture();
  const result = await f.run('update', {
    refresh_title: true,
    settings: { timeout_ms: null, skip_cert_verify: true },
    wsdl_auth: {
      mode: 'client_cert_files', cert_path: '/test-user/client.pem', key_path: '/test-user/key.pem',
    },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.label, 'SOAP-сервис');
  assert.equal(result.output.settings.label_mode, 'custom');
  assert.equal(result.output.settings.timeout_ms, null);
  assert.equal(result.output.settings.skip_cert_verify, true);
  assert.equal(result.output.wsdl_auth.client_cert_configured, true);
  assert.equal(result.output.effective_client_auth_mode, 'client_cert_files');
  const zero = await f.run('update', { settings: { timeout_ms: 0 } });
  assert.equal(zero.status, 'SUCCEEDED', JSON.stringify(zero));
  assert.equal(zero.output.settings.timeout_ms, 0);
  assert.deepEqual(f.saves, []);
});

for (const confirmDeactivation of [true, false]) {
  test(`tracks the effect of deactivation ${confirmDeactivation ? 'with' : 'without'} confirmation`, async () => {
    const f = soapFixture({ active: true, confirmDeactivation });
    const refused = await f.run('update', { settings: { timeout_ms: 5000 } });
    assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
    assert.equal(refused.error.code, 'SOAP_DEACTIVATION_REQUIRED');
    assert.equal(refused.effect_possible, false);
    assert.equal(f.row.data.ConnectionStatus, 1);
    const cancelled = await f.run('cancel', { allow_deactivate: true, settings: { timeout_ms: 5000 } });
    assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
    assert.equal(cancelled.effect_possible, true);
    assert.equal(cancelled.output.status, 'off');
    assert.equal(cancelled.output.settings.timeout_ms, 60_000);
    assert.equal(f.stored().timeout_ms, 60_000);
    assert.deepEqual(f.saves, []);
  });
}

test('reports an ambiguous edit when Studio deactivates silently before the patch is refused', async () => {
  const f = soapFixture({ active: true, confirmDeactivation: false });
  const outcome = await f.run('update', { allow_deactivate: true, client_auth: { mode: 'none' } });
  assert.equal(outcome.status, 'AMBIGUOUS', JSON.stringify(outcome));
  assert.equal(outcome.error.code, 'SOAP_CLIENT_AUTH_INHERITED');
  assert.equal(outcome.effect_possible, true);
  assert.equal(outcome.cleanup_complete, true);
  assert.equal(f.row.data.ConnectionStatus, 2);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.deepEqual(f.saves, []);
});

test('checks the reserve draft and handles a masked native error without persisting the trial', async () => {
  const f = soapFixture();
  const result = await f.run('test', { source: 'reserve', settings: {
    reserve_enabled: true, reserve_source: 'https://example.invalid/error.wsdl',
  } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_passed, false);
  assert.equal(result.output.diagnostic, 'HTTP 500');
  assert.equal(result.output.tested_settings.reserve_enabled, true);
  assert.equal(result.output.settings.reserve_enabled, false);
  assert.equal(f.stored().reserve_source, '');
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.deepEqual(f.saves, []);
});

test('tests the configured card, connects and disconnects without saving', async () => {
  const f = soapFixture();
  const tested = await f.run('test', { scope: 'list' });
  assert.equal(tested.status, 'SUCCEEDED', JSON.stringify(tested));
  assert.equal(tested.output.test_passed, true);
  assert.equal(tested.output.status, 'off');
  const connected = await f.run('connect', { scope: 'wizard' });
  assert.equal(connected.status, 'SUCCEEDED', JSON.stringify(connected));
  assert.equal(connected.output.active, true);
  const disconnected = await f.run('disconnect');
  assert.equal(disconnected.status, 'SUCCEEDED', JSON.stringify(disconnected));
  assert.equal(disconnected.output.status, 'off');
  assert.deepEqual(f.saves, []);
});

function soapFixture({
  active = false, empty = false, stackedAuth = false, existingSettings = {}, otherSettings,
  confirmDeactivation = true, deleteMessage, warnOnDone = false, retainFilePicker = true,
} = {}) {
  const f = createStudioFixture();
  const { controller, workflow, pkg, document, globals, components, WindowManager } = f;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module A' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  const listTid = prefix + ';ConnectionsViewWizard';
  const wizardTid = prefix + ';WizardModelConnectionForm';
  const inner = wizardTid + ';ConnectionWizard;';
  const connections = {};
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: connections };
  workflow.ParentNode = module;

  const handlers = new Map(), inputs = new Map(), hovers = new Map(), journal = [];
  const add = (root, tid, options = {}) => f.addElement(root, 'div', { tid, ...options });
  const control = (root, tid, text, click, ext = {}) => {
    const el = add(root, tid, { text, ext });
    handlers.set(el, click);
    return el;
  };
  const cmp = el => components.get(el.id);
  const view = dom => ({ FView: { el: { dom } } });
  const moduleRoot = add(document.body, 'module');
  const listRoot = add(document.body, listTid);
  for (const root of [document.body, moduleRoot]) {
    const query = root.querySelectorAll.bind(root);
    root.querySelectorAll = css => {
      const match = /^\[data-tid([\^*])="([^"]*)"\]$/.exec(css);
      if (!match) return query(css);
      const method = match[1] === '^' ? 'startsWith' : 'includes';
      return query('[data-tid]').filter(el => el.getAttribute('data-tid')[method](match[2]));
    };
  }
  class ConnectionsViewWizard {}
  function makeRow(guid, settings, isActive) {
    const stored = {
      wsdl_source: 'https://example.invalid/service.wsdl?wsdl', reserve_enabled: false, reserve_source: '',
      xslt_enabled: false, xslt_source: '', label_mode: false, title: 'SOAP Demo', comment: '',
      timeout_ms: 60_000, skip_cert_verify: false, client_uses_wsdl_auth: true,
      wsdl_auth: { mode: 2, username: 'test-user', password: 'stored-fixture' },
      client_auth: { mode: 3, token: 'stale-fixture' },
      ...settings,
    };
    const record = {
      stored,
      data: {
        Data: { Guid: guid, ParentNode: connections, FConnectionNode: {}, Visibility: 0 },
        Title: stored.title, Group: 'SOAP-сервис', IconCls: 'bg-vendor-icon-wsdlclientconnection',
        ConnectionStatus: isActive ? 1 : 0, ConnectionPath: '', Deletable: true, GeneratedTitle: stored.label_mode,
      },
    };
    record.el = control(listRoot, listTid + ';tile;' + guid, stored.title, () => { selected = record; });
    return record;
  }
  const row = makeRow('e0000000-0000-4000-8000-000000000001', existingSettings, active);
  const rows = empty ? [] : [row];
  if (otherSettings) rows.push(makeRow('e0000000-0000-4000-8000-000000000002', otherSettings, false));
  const list = Object.assign(new ConnectionsViewWizard(), view(listRoot), {
    Store: { ...f.makeStore(rows), getRange: () => rows, getTotalCount: () => rows.length,
      getData: () => f.makeStore(rows).getData() },
    ListView: { getNode: record => record.el, getRecord: el => rows.find(record => record.el === el) },
  });
  const scenario = controller.FController;
  scenario.FDiagram = { FNodes: { FCollection: [] } };
  let selected, tick = Date.now(), opId = 0, draft, wizard, pendingTitle, pendingFileClose, dispatches = 0;
  let titleReadyAt = 0, filePicker, pendingSource, focused;
  f.secretReads = 0;
  f.saves = [];
  f.doneClicks = [];
  f.testedSources = [];
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  globals.URL = URL;
  globals.Ext.Msg = { cfg: {} };
  const errors = {};
  globals.bg.ext = {
    GetStoreSource: store => store,
    GetSelectedGridRecords: () => selected ? [selected] : [],
    errormessage: { ErrorMsg: { FInstance: errors } },
  };

  function move(node, model) {
    controller.Node.data.node = node;
    controller.FController = model;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  }
  const toList = () => move(connections, list);
  for (const name of ['btnSave', 'btnSaveAs']) {
    control(document.body, 'MF;cntMain;tlbMainToolbar;' + name, name, () => f.saves.push(name));
  }
  const crumb = control(document.body, prefix + ';cnrNaviMode;b.s_Demo', 'Module A', () => move(module, view(moduleRoot)));
  cmp(crumb)._node = { data: { node: module } };
  control(moduleRoot, prefix + ';ListView;headercontainer;title_Подключения', 'Подключения', toList);
  control(moduleRoot, prefix + ';ListView;headercontainer;title_Scenario', 'Scenario', () => move(workflow, scenario));
  control(listRoot, listTid + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Веб-сервисы>SOAP-сервис;TreeText',
    'SOAP-сервис', () => {
      assert.equal(rows.length, 0);
      rows.push(row);
      Object.assign(row.data, { Title: 'SOAP-сервис', GeneratedTitle: true });
      Object.assign(row.stored, { title: 'SOAP-сервис', label_mode: true, wsdl_source: '', wsdl_auth: { mode: 0 } });
    });

  function dialog(tid, className) {
    const el = add(document.body, tid, { className: 'x-window', ext: { $className: className, modal: true } });
    WindowManager.front = cmp(el);
    return el;
  }
  function dismiss(el, front = null) {
    el.remove();
    WindowManager.front = front && cmp(front);
  }
  function message(text, buttons, failed = false, title = 'Подтвердить') {
    const tid = failed ? 'msgbox-1' : 'msgbox';
    const el = dialog(tid, 'Ext.window.MessageBox');
    const box = cmp(el);
    box.cfg = { title: failed ? 'Loginom 7.4.2' : title };
    box.msg = { el: { dom: add(el, tid + ';cnt;cnt;cmp', { text }) } };
    if (failed && wizard?.isConnected) wizard.setAttribute('class', 'bg-mask-message');
    if (failed) errors.FMessageBox = box;
    else globals.Ext.Msg = box;
    for (const [id, label, action] of buttons) {
      control(el, tid + ';tlb;' + id, label, () => {
        dismiss(el);
        wizard?.setAttribute('class', '');
        action?.();
      });
    }
    return box;
  }

  function field(root, tid, model, name, { choices, checkbox, secret, disabled, changed } = {}) {
    const el = add(root, tid, { ext: { getValue() {
      if (secret) { f.secretReads++; throw Error('Secret value accessed'); }
      return model[name];
    } } });
    const native = cmp(el);
    if (disabled) Object.defineProperty(native, 'disabled', { get: disabled });
    const input = add(el, tid + ';input');
    const set = value => { model[name] = value; changed?.(); };
    native.inputEl = { dom: input };
    inputs.set(input, value => set(name === 'timeout_ms' ? value === '' ? null : Number(value) : value));
    if (checkbox) control(el, tid + ';DisplayEl', '', () => set(!model[name]));
    if (choices) {
      const records = choices.map(value => ({ get: () => value }));
      Object.assign(native, { valueField: 'id', getStore: () => f.makeStore(records) });
      control(el, tid + ';trg_picker', '', () => {
        const picker = add(document.body, tid + ';boundlist');
        const items = records.map((record, index) => control(picker, tid + ';item-' + index, String(record.get()), () => {
          set(record.get());
          native.isExpanded = false;
          picker.remove();
        }));
        Object.assign(native, { isExpanded: true, getPicker: () => ({
          el: { dom: picker }, getNode: record => items[records.indexOf(record)],
        }) });
      });
    }
    return el;
  }

  function openAuth(name) {
    const base = wizardTid + ';AuthModalWindow';
    const lower = stackedAuth && name === 'client_auth' ? dialog(base, 'bg.connections.webservice.view.AuthModalWindow') : null;
    if (lower) control(lower, base + ';btnCancel', 'Отмена', () => dismiss(lower));
    const tid = base + (name === 'client_auth' ? '-1' : '');
    const el = dialog(tid, 'bg.connections.webservice.view.AuthModalWindow');
    const auth = { ...draft[name] };
    const editor = (id, name, options) => field(el, tid + ';AuthenticationForm;' + id + ';ValueControl', auth, name, options);
    editor('pedAuthMode', 'mode', { choices: [0, 1, 2, 3, 4, 5] });
    editor('pedUserName', 'username');
    for (const [id, name] of [['pedPassword', 'password'], ['pedToken', 'token'], ['pedSSLKeyPassword', 'key_password']]) {
      editor(id, name, { secret: true });
    }
    editor('pedSSLCert', 'cert_path');
    editor('pedSSLKey', 'key_path');
    control(el, tid + ';btnOK', 'OK', () => { draft[name] = auth; dismiss(el, lower); });
    control(el, tid + ';btnCancel', 'Отмена', () => dismiss(el, lower));
  }

  function openWizard(row) {
    draft = structuredClone(row.stored);
    wizard = f.addWizard(wizardTid);
    move({ ParentNode: row.data.Data }, { ...view(wizard), FModelNode: row.data.Data.FConnectionNode });
    const ed = (tid, name, options) => field(wizard, inner + tid, draft, name, options);
    ed('cbxConnectionTitleMode', 'label_mode', { choices: [true, false] });
    const label = ed('fldLabel', 'title');
    const reset = control(label, inner + 'fldLabel;trg_trgReturnDefaultConnectionTitle', '', () => {
      pendingTitle = () => { draft.title = 'SOAP-сервис'; };
    });
    reset.style.display = 'none';
    hovers.set(cmp(label).inputEl.dom, () => { reset.style.display = ''; });
    ed('fldDescription', 'comment');
    const primary = ed('pedWSDLSource;ValueControl', 'wsdl_source', { changed() {
      if (draft.label_mode) pendingTitle = () => { draft.title = 'SOAP: ' + draft.wsdl_source; };
    } });
    ed('pedReserveWSDLSourceOn;ValueControl', 'reserve_enabled', { checkbox: true });
    const reserve = ed('pedReserveWSDLSource;ValueControl', 'reserve_source', { disabled: () => !draft.reserve_enabled });
    ed('pedXSLTOn;ValueControl', 'xslt_enabled', { checkbox: true });
    const xslt = ed('pedXSLT;ValueControl', 'xslt_source', { disabled: () => !draft.xslt_enabled });
    for (const [source, name] of [[primary, 'wsdl_source'], [reserve, 'reserve_source'], [xslt, 'xslt_source']]) {
      control(source, source.getAttribute('data-tid') + ';trg_picker', '', () => {
        filePicker?.remove();
        const el = filePicker = dialog('OpenDialogForm', 'bg.filedialog.view.OpenDialogForm');
        let visible = true;
        cmp(el).isVisible = () => visible;
        const file = { path: '', mode: 0 };
        field(el, 'OpenDialogForm;cbbPathKind', file, 'mode', { choices: [0, 1], disabled: () => true });
        field(el, 'OpenDialogForm;edtFileName', file, 'path');
        field(el, 'OpenDialogForm;edtAdjustedFileName', file, 'path');
        control(el, 'OpenDialogForm;btnCancel', 'Отмена', () => dismiss(el));
        control(el, 'OpenDialogForm;btnOpen', 'Открыть', () => {
          draft[name] = file.path;
          pendingSource = {
            input: cmp(source).inputEl.dom,
            commit() {
              pendingSource = undefined;
              if (name !== 'wsdl_source' || !draft.label_mode) return;
              titleReadyAt = tick + 1200;
              pendingTitle = () => { draft.title = 'SOAP: ' + draft.wsdl_source; };
            },
          };
          if (retainFilePicker) visible = false;
          const closeAt = tick + 200;
          pendingFileClose = () => {
            if (tick < closeAt) return;
            if (retainFilePicker) WindowManager.front = null;
            else dismiss(el);
            pendingFileClose = undefined;
          };
        });
      });
    }
    ed('pedTimeOut;ValueControl', 'timeout_ms');
    ed('pedIgnoreCertificateErrors;ValueControl', 'skip_cert_verify', { checkbox: true });
    ed('pedClientUsesWSDLAuth;ValueControl', 'client_uses_wsdl_auth', { checkbox: true });
    control(wizard, inner + 'txtWSDLAuth;trg_triggerWSDLAuthSettings', '', () => openAuth('wsdl_auth'));
    const client = control(wizard, inner + 'txtAuth;trg_triggerAuthSettings', '', () => openAuth('client_auth'));
    Object.defineProperty(cmp(client), 'disabled', { get: () => draft.client_uses_wsdl_auth });
    const close = () => {
      pendingSource = pendingTitle = undefined;
      titleReadyAt = 0;
      wizard.remove();
      toList();
    };
    const done = control(wizard, wizardTid + ';btnDone', 'Готово', () => {
      f.doneClicks.push(done.textContent);
      if (pendingSource) {
        pendingSource.commit();
        return;
      }
      if ((draft.wsdl_source === '' || warnOnDone) && done.textContent === 'Готово') {
        done.textContent = 'Всё равно продолжить';
        return;
      }
      row.stored = structuredClone(draft);
      row.data.Title = row.stored.title;
      row.data.GeneratedTitle = row.stored.label_mode;
      close();
    });
    control(wizard, wizardTid + ';btnClose', 'Закрыть', () => {
      message('Вы действительно хотите закрыть мастер настройки?', [['yes', 'Да', close]]);
    });
    control(wizard, inner + 'btnSourceTest', 'Тестировать', () => {
      f.testedSources.push(draft.wsdl_source);
      message('Тестирование соединения прошло успешно', [['ok', 'OK']], false, 'Loginom 7.4.2');
    });
    control(wizard, inner + 'btnReserveTest', 'Тестировать', () => message(
      'HTTP 500 ' + draft.reserve_source, [['ok', 'OK']], true,
    ));
    control(wizard, wizardTid + ';btnExecute', 'Подключить', () => { row.data.ConnectionStatus = 1; close(); });
  }

  control(listRoot, listTid + ';tbrActions;btnConfigConnection', 'Настроить', () => {
    const row = selected;
    if (row.data.ConnectionStatus !== 1) return openWizard(row);
    const deactivate = () => { row.data.ConnectionStatus = 2; openWizard(row); };
    if (!confirmDeactivation) return deactivate();
    message('Настройка узла приведет к его деактивации.', [
      ['yes', 'Да', deactivate],
      ['no', 'Да, больше не спрашивать', () => assert.fail('Changed the confirmation preference')],
      ['cancel', 'Нет'],
    ]);
  });
  control(listRoot, listTid + ';tbrActions;btnTestConnection', 'Тестировать', () => {
    selected.data.ConnectionStatus = 2;
    message('Тестирование соединения прошло успешно', [['ok', 'OK']], false, 'Loginom 7.4.2');
  });
  control(listRoot, listTid + ';tbrActions;btnConnect', 'Подключить', () => {
    selected.data.ConnectionStatus = selected.data.ConnectionStatus === 1 ? 2 : 1;
  });
  const remove = control(listRoot, listTid + ';tbrActions;btnDeleteConnection', 'Удалить', () => {
    const target = selected;
    const box = message(deleteMessage.text, [['no', 'Нет'], ['yes', 'Удалить', () => {
      rows.splice(rows.indexOf(target), 1);
      target.el.remove();
      selected = undefined;
    }]], false, 'Удаление подключения');
    box.cfg.msg = deleteMessage.cfg;
  });
  list.FCustomItems = { btnDeleteConnection: cmp(remove) };
  move(workflow, scenario);

  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { async evaluate(fn, args) { return structuredClone(await fn(dispatch, args)); }, async dispose() {} };
    },
    async waitForTimeout(ms) {
      tick += ms;
      pendingFileClose?.();
      if (tick >= titleReadyAt) {
        pendingTitle?.();
        pendingTitle = undefined;
        titleReadyAt = 0;
      }
    },
    locator(selector) {
      selector = selector.replace(/:visible$/, '');
      const el = selector.startsWith('#')
        ? [...components.values()].find(cmp => cmp.id === selector.slice(1))?.el.dom
        : document.querySelectorAll(selector)[0];
      assert.ok(el?.checkVisibility(), selector);
      const click = async options => { if (!options.trial) await handlers.get(el)(); };
      return {
        click, dblclick: click, fill: async value => inputs.get(el)(value),
        async focus() {
          assert.equal(WindowManager.front, null, 'The file dialog is still active');
          focused = el;
        },
        async press(key) {
          if (key !== 'Tab') return;
          if (pendingSource?.input === el && focused === el) pendingSource.commit();
          if (el.getAttribute('data-tid') === inner + 'fldLabel;input') draft.label_mode = false;
        },
        async hover() { hovers.get(el)?.(); },
      };
    },
  };
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, redactor: createRedactor(), onRecord: record => journal.push(record),
    execute: code => { dispatches++; return runInNewContext(code, { Date: globals.Date })(page); },
  });
  return Object.assign(f, {
    row, journal, stored: () => row.stored, dispatches: () => dispatches,
    manage(action, args = {}) {
      return runtime.runStudioOp(findStudioOp('dock_connection_manage'), {
        ...request, operation_id: 'manage-soap-' + ++opId, action, ...args,
      });
    },
    run(action, args = {}) {
      return runtime.runStudioOp(soap(), {
        ...request, operation_id: 'soap-' + ++opId, action,
        ...(action !== 'create' && !Object.hasOwn(args, 'label') ? { connection_id: row.data.Data.Guid } : {}),
        ...args,
      });
    },
  });
}
