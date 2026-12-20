import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { runInNewContext } from 'node:vm';
import { safeStudioLogin } from '../../../../../scripts/studio-capabilities/studio-safe-login.mjs';
import { BUNDLED_CATALOG_RELEASES, pinActionCatalog } from '../../lib/action-catalog.mjs';
import { journalCopy } from '../../lib/execution-journal.mjs';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createCandidateNodeSupport } from '../../lib/node-support.mjs';
import { createNodeTargetBrowserAdapter } from '../../lib/node-target-browser.mjs';
import { makePackageCleanupCode } from '../../lib/package-cleanup.mjs';
import { createTextRedactor } from '../../lib/redact.mjs';
import { createStorageBinding } from '../../lib/storage-policy.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { makeWorkspacePrepareCode } from '../../lib/workspace.mjs';
import { runLive } from './studio-live.mjs';

// Run via run-cli-attempt.sh with the standard studio-live environment.
// --mock-url expects a private HTTP(S) echo endpoint returning {"url": "<observed URL>"}.
// For mTLS, set STUDIO_REST_QA_CERT_PATH and STUDIO_REST_QA_KEY_PATH to the QA fixture files in Studio Storage.
// --save-reopen uses a separate session and one new file under STUDIO_QA_DIRECTORY.
const fixtureURL = 'https://example.invalid';
const compatibility = { loginom_build: '7.4.2', profile_id: 'loginom-7.4.2-linux-chromium-ru',
  platform: 'linux', browser: 'chromium' };
const target = connection_id => ({ connection_id });
const typed = (names, type = 'string') => names.map(name => ({ name, type }));
const listScope = { scope: 'list' };
const success = 'Тестирование соединения прошло успешно';

function createHarness({ page, state, execute }, {
  operationId = 'prepare', pinned, nodeSupport = false, allowCandidate = nodeSupport, getStorageBinding,
} = {}) {
  const loginomUrl = page.url();
  const targetOrigin = new URL(loginomUrl).origin, targetBuild = compatibility.loginom_build;
  const metadata = { sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref,
    workspacePreparation: { operation_id: operationId, state } };
  const runtime = createActionRuntime({
    studioWorkspace: { metadata, loginomUrl }, execute, targetOrigin, targetBuild, allowCandidate, getStorageBinding,
    pinned: pinned ?? { actions: new Map(), selectors: new Map() },
    ...(nodeSupport && { ...createCandidateNodeSupport({ targetOrigin, targetBuild }),
      getPreparationReceipt: () => state, onRecord: async record => journalCopy(record),
      getNodeContractPins: () => ({ ...pinned.pins, skillRevision: 'live', loginomProfile: pinned.compatibility }) }),
  });
  const passed = [];
  async function step(id, tool, action, args, expected, code) {
    console.log('CASE', id);
    const result = await runtime.runStudioOp(findStudioOp(tool), {
      ...args, action, operation_id: id, document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
    });
    assert.equal(result.status, code ? 'NOT_APPLIED' : 'SUCCEEDED', result.error?.code);
    assert.equal(result.error?.code, code, id);
    assert.equal(result.cleanup_complete, true, id);
    if (!code) assert.partialDeepStrictEqual(result.output, { ...expected, package_saved: false }, id);
    passed.push(id);
    return result.output;
  }
  const tool = name => (id, ...args) => step(id, name, ...args);
  const rest = tool('dock_connection_rest');
  const wizardTest = (id, card, base_url, test_passed, test_message) =>
    rest(id, 'test', { ...card, settings: { base_url } }, { test_passed, test_message, tested_settings: { base_url } });
  return { runtime, passed, rest, wizardTest, manage: tool('dock_connection_manage') };
}

async function draftMatrix(context, mockURL) {
  const harness = createHarness(context);
  const { rest, manage, passed, wizardTest } = harness;
  const create = async (id, args, expected = {}) =>
    target((await rest(id, 'create', args, { active: false, ...expected })).connection_id);
  const patch = (id, card, settings, expected = settings) =>
    rest(id, 'update', { ...card, settings }, { settings: expected });
  const read = (id, card, expected) => rest(id, 'read', card, expected);
  const listTest = (id, card, test_passed, test_message) =>
    rest(id, 'test', { ...card, ...listScope }, { test_passed, test_message, status: test_passed ? 'off' : 'error' });

  const empty = await create('REST-08', { accept_empty: true }, { settings: { base_url: '' } });
  await listTest('REST-249', empty, false, 'Не указан URL сервиса');
  const draftURL = 'example.invalid/x';
  const draft = await create('REST-09-159', { accept_invalid_url: true, settings: { base_url: draftURL } },
    { settings: { base_url: draftURL } });
  await wizardTest('REST-250-no-scheme', draft, draftURL, false, 'Неверный формат URL сервиса');
  await wizardTest('REST-250-no-host', draft, 'http://', false, 'Неверный формат URL сервиса');
  await rest('REST-272', 'update', { ...draft, accept_invalid_url: true, settings: { base_url: 'http://' } },
    { settings: { base_url: 'http://' } });
  await listTest('REST-251', draft, false, 'Неверный формат URL сервиса');

  const base_url = fixtureURL + '/b';
  const originalSettings = { base_url, label_mode: 'custom', title: 'Keeper', method: 'PUT',
    request_content_type: 'application/vnd.lab+json', response_content_type: 'application/json',
    timeout_ms: 2147483647, comment: 'Original comment', url_parameters: typed(['b', 'a', 'q']) };
  const original = await create('REST-198', { settings: originalSettings, auth: { mode: 'basic', username: 'qa-user' } },
    { settings: originalSettings, auth: { auth_mode: 'basic', username_set: true } });
  const copy = target((await manage('REST-20', 'clone', original, { label: 'Keeper-1', active: false })).connection_id);
  const { title, ...copiedSettings } = originalSettings;
  await read('REST-20-read', copy, { settings: copiedSettings, auth: { auth_mode: 'basic', username_set: true } });
  await patch('REST-185', copy, { method: 'PATCH' });
  await read('REST-185-original', original, { settings: originalSettings });
  await manage('REST-17', 'rename', { ...copy, new_label: 'REST QA copy' }, { label: 'REST QA copy' });
  for (const access_modifier of ['internal', 'protected', 'public', 'private'])
    await manage('REST-22-' + access_modifier, 'set_access', { ...copy, access_modifier }, { access_modifier });

  // Cancellation never submits Done. Check the list title too, since Studio can update a cached title before verification.
  await rest('REST-173-288-cancel', 'cancel', { ...original, settings: {
    base_url: 'http://', label_mode: 'auto', comment: '', url_parameters: typed(['trial']),
  }, auth: { mode: 'oauth' } }, { label: title, settings: originalSettings, auth: { auth_mode: 'basic', username_set: true } });
  await read('REST-288-reopen', original, { label: title, settings: originalSettings });
  await patch('REST-172', original, { comment: '' });
  await patch('REST-48-46', original, { timeout_ms: 0 });
  await patch('REST-194', original, { request_content_type: 'text/plain', response_content_type: '*/*' });
  await patch('REST-38-39-get', original, { method: 'GET' });
  await patch('REST-38-39-post', original, { method: 'POST' }, { method: 'POST', request_content_type: 'text/plain' });

  const template = await create('REST-167-auto', { settings: { base_url } }, { label: 'REST: ' + base_url });
  await patch('REST-167', template, { label_mode: 'custom' }, { label_mode: 'custom', title: 'REST: ' + base_url });
  await manage('REST-168', 'reset_label', template, { label_redacted: true, generated_title: true });
  const autoCopy = target((await manage('REST-183', 'clone', template, {
    label_redacted: true, generated_title: true,
  })).connection_id);
  await read('REST-183-reopen', autoCopy, { label: 'REST: ' + base_url, settings: { base_url, label_mode: 'auto' } });
  await patch('REST-184', autoCopy, { base_url: fixtureURL + '/copy' });
  await read('REST-184-original', template, { settings: { base_url } });
  await manage('REST-171', 'rename', { ...copy, new_label: title }, { label: title });
  await rest('REST-171-ambiguous', 'read', { label: title }, {}, 'CONNECTION_LABEL_AMBIGUOUS');
  await manage('REST-193', 'delete', { ...copy, confirm_delete: true }, { deleted: true });
  const inventory = await manage('REST-193-list', 'list', {}, {});
  assert.ok(inventory.connections.some(row => row.connection_id === original.connection_id));
  assert.ok(inventory.connections.every(row => row.connection_id !== copy.connection_id));

  const suffix = '/:id:tag/:id/:7bad/:_ok/:ab-c/:имя?:key=:v2&k=:id#frag';
  const names = ['id', 'tag', '_ok', 'ab', 'key', 'v2'];
  let rows = typed(names);
  const types = ['integer', 'boolean', 'datetime', 'real', 'variant', 'string'];
  await patch('REST-70-71', template, { base_url: fixtureURL + suffix, url_param_mode: 'replace',
    extract_url_params: true, url_parameters: rows, refresh_example: true },
  { url_param_mode: 'replace', url_parameters: rows });
  let observed = await read('REST-71-example', template, { settings: { url_parameters: rows } });
  assert.match(observed.example_url, /\/value1value2\/value1\/:7bad\/value3\/value4-c\//);
  rows = names.map((name, index) => ({ name, type: types[index] }));
  await patch('REST-55', template, { url_parameters: rows });
  const missing = fixtureURL + '/:id/:other?q=:id';
  observed = await rest('REST-73-215-216', 'update', { ...template, settings: {
    base_url: missing, refresh_example: true,
  } }, { settings: { base_url: missing, url_parameters: rows } });
  assert.ok(observed.example_url.includes('/:other?'));
  rows = [{ name: 'id', type: 'integer' }, { name: 'other', type: 'string' }];
  observed = await rest('REST-74-217', 'update', { ...template, settings: {
    extract_url_params: true, refresh_example: true,
  } }, { settings: { url_parameters: rows } });
  assert.ok(observed.example_url.endsWith('/value1/value2?q=value1'));
  await patch('REST-75', template, { url_param_mode: 'segments' }, { url_param_mode: 'segments', url_parameters: rows });
  await patch('REST-219', template, { url_param_mode: 'replace' }, { url_param_mode: 'replace', url_parameters: rows });
  await rest('REST-160-161', 'update', { ...template, accept_empty: true, settings: { base_url: '' } },
    { settings: { base_url: '', url_parameters: rows }, example_url: '://' });
  await patch('REST-69', template, { base_url, extract_url_params: true }, { base_url, url_parameters: [] });
  await patch('REST-212', template, { url_param_mode: 'query', url_parameters: typed(['b', 'a', 'q']) });
  const abq = typed(['a', 'b', 'q']), baq = typed(['b', 'a', 'q']);
  await patch('REST-154-card', template, { url_parameters: abq });
  const fixed = await rest('REST-274-card', 'update', { ...template, settings: { url_parameters: baq, refresh_example: true } },
    { settings: { url_parameters: baq } });
  assert.match(fixed.example_url, /\?b=[^&]+&a=[^&]+&q=/);
  const renamed = typed(['1имя', '$last', 'q']);
  observed = await rest('REST-53-56-60', 'update', { ...template, settings: {
    base_url: base_url + '?fixed=1#frag', refresh_example: true, url_parameters: [
      { name: '1имя', rename_from: 'a' }, { name: '$last', rename_from: 'b' }, { name: 'q' },
    ],
  } }, { settings: { url_parameters: renamed } });
  assert.match(observed.example_url, /\?fixed=1&1%D0%B8%D0%BC%D1%8F=[^&]+&\$last=.*#frag$/i);
  await patch('REST-60-down', template, { url_parameters: typed(['$last', 'q', '1имя']) });

  const syntheticPassword = 'LOGINOM_REST_SECRET_QA_FIXTURE';
  assert.equal(process.env[syntheticPassword], undefined);
  process.env[syntheticPassword] = randomUUID().repeat(8).slice(0, 256);
  try {
    await rest('REST-220', 'update', { ...original, auth: {
      mode: 'basic', username: 'u'.repeat(257), password_ref: { env: syntheticPassword },
    } }, { auth: { auth_mode: 'basic', username_set: true, secret_applied: true } });
  } finally {
    delete process.env[syntheticPassword];
  }
  await rest('REST-86-none', 'update', { ...original, auth: { mode: 'none' } }, { auth: { auth_mode: 'none' } });
  await rest('REST-86-retained', 'update', { ...original, auth: { mode: 'basic' } },
    { auth: { auth_mode: 'basic', username_set: true } });
  for (const mode of ['basic', 'user_password']) {
    await rest('REST-222-' + mode, 'update', { ...original, auth: { mode, username: '', clear_password: true } },
      { auth: { auth_mode: mode, username_set: false } });
  }
  await rest('REST-223', 'update', { ...original, auth: { mode: 'oauth', clear_token: true } },
    { auth: { auth_mode: 'oauth' } });
  await rest('REST-226', 'update', { ...original, auth: { mode: 'client_cert_files', cert_path: '', key_path: '' } },
    { auth: { auth_mode: 'client_cert_files', client_cert_configured: false } });
  await wizardTest('REST-252-unreachable', original, base_url, false, 'Не удалось установить соединение');
  await manage('REST-256', 'deactivate_all', { confirm_deactivate_all: true }, { deactivated_count: 0, active_after: 0 });
  await rest('REST-116', 'connect', { ...template, ...listScope }, { status: 'on', active: true });
  await rest('REST-116-active-test', 'test', { ...template, ...listScope }, {}, 'REST_EDIT_UNAVAILABLE');
  await rest('REST-129', 'connect', original, { status: 'on', active: true });
  await manage('REST-119', 'deactivate_all', { confirm_deactivate_all: true }, { deactivated_count: 2, active_after: 0 });
  await rest('REST-260-connect', 'connect', template, { active: true });
  await rest('REST-260', 'update', { ...template, allow_deactivate: true }, { status: 'untested', active: false });
  await rest('REST-261-connect', 'connect', template, { active: true });
  await rest('REST-261', 'read', template, {}, 'REST_ACTIVE_DEACTIVATE_REQUIRED');
  await rest('REST-261-disconnect', 'disconnect', template, { status: 'off', active: false });

  if (mockURL) await mockMatrix(context, harness, mockURL);
  return passed;
}

async function loadPinned() {
  const release = JSON.parse(await readFile(new URL('../../../../product/loginom-release.json', import.meta.url), 'utf8'));
  return pinActionCatalog(null, { manifestUri: release.actionManifestUri, manifestSha256: release.actionManifestSha256,
    allowCandidate: true, releases: BUNDLED_CATALOG_RELEASES });
}

function parseMockURL(value) {
  const url = URL.parse(value ?? '');
  const host = url?.hostname;
  const privateIPv4 = isIP(host ?? '') === 4 && /^(127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host);
  if (!url || !['http:', 'https:'].includes(url.protocol) || (!privateIPv4 && host !== '[::1]') ||
      url.username || url.password || url.search || url.hash)
    throw Error('Use an HTTP(S) echo endpoint at a loopback or private IP literal');
  return url.href;
}

async function mockMatrix(context, harness, mockURL) {
  const { rest, manage, passed, wizardTest } = harness;
  const { page, state, execute } = context;
  const pinned = await loadPinned();
  const { runtime } = createHarness(context, { pinned, nodeSupport: true });
  const base = { document_id: state.document_id, workflow_ref: state.workflow_ref, contract_revision: '1.0.0',
    inputs: [], mappings: [], finish: 'execute', budgets: { configure_ms: 120_000, execute_ms: 30_000, total_ms: 180_000 } };
  const id = 'REST-mock';
  const label = 'REST QA echo';
  const { STUDIO_REST_QA_CERT_PATH: cert_path, STUDIO_REST_QA_KEY_PATH: key_path,
    STUDIO_REST_QA_STOPPED_URL: stoppedURL } = process.env;
  assert.ok(!cert_path && !key_path || (cert_path && key_path && new URL(mockURL).protocol === 'https:'),
    'Supply both Studio Storage paths for an HTTPS client certificate fixture');
  const auth = cert_path ? { mode: 'client_cert_files', cert_path, key_path } : undefined;
  const create = async (id, settings) => target((await rest(id, 'create', { settings: {
    base_url: mockURL, timeout_ms: 3000, ...settings,
  }, ...(auth && { auth }) }, { active: false })).connection_id);
  const a = await create(id + '-A', { label_mode: 'custom', title: label });
  const b = await create(id + '-B', { label_mode: 'custom', title: label + ' B' });
  await wizardTest('REST-252-mock', a, mockURL, true, success);
  await rest('REST-115-253', 'test', { ...a, ...listScope },
    { test_passed: true, test_message: success, status: 'off', active: false });
  if (stoppedURL) {
    const stopped = await create('REST-253-stopped-seed', { base_url: parseMockURL(stoppedURL) });
    await rest('REST-253-stopped', 'test', { ...stopped, ...listScope },
      { test_passed: true, test_message: success, status: 'off', active: false });
  }
  const rolledBack = await rest('REST-254', 'test', { ...a, settings: { base_url: '' } },
    { test_passed: false, test_message: 'Не указан URL сервиса', settings: { base_url: mockURL } });
  assert.notEqual(rolledBack.status, 'off');
  const connections = (await manage('REST-115-observe-B', 'list', {}, {})).connections;
  assert.equal(connections.find(row => row.connection_id === b.connection_id)?.status, 'untested');

  const source = await runtime.runNodeApply({ ...base, operation_id: 'rest-echo-input',
    target: { kind: 'new', type: 'programming.javascript', label: 'REST QA input', position: { x: 110, y: 120 } },
    mode: 'script', parameters: { schema_mode: 'code', input_state: 'unconnected', source_text: [
      'import { OutputTable, DataType } from "builtIn/Data";',
      'OutputTable.AssignColumns(["a","b","q"].map(Name => ({Name,DataType:DataType.String})));',
      'OutputTable.Append();',
      'OutputTable.Set("a", "one");',
      'OutputTable.Set("b", "two");',
      'OutputTable.Set("q", "A B&+");',
    ].join('\n') }, read: { ports: [0], sample_rows: 1, require_exact_numbers: false } });
  assert.equal(source.status, 'SUCCEEDED', source.error?.code);
  assert.equal(source.output.package_saved, false);

  const read = { ports: [0, 1], sample_rows: 1, require_exact_numbers: true };
  const type = 'integration.rest_request';
  const binding = (name, field = name) => ({ name, field });
  const bindings = names => names.map(name => binding(name));
  const scalar = cell => cell?.decimal ?? cell?.value;
  async function get(id, ref, query_parameters, inputSource) {
    console.log('CASE', id);
    const result = await runtime.runNodeApply({ ...base, operation_id: id, mode: 'request', read,
      inputs: inputSource ? [{ source: inputSource, output: 0, input: 0 }] : [],
      target: ref ? { kind: 'existing', type, ref } : { kind: 'new', type, label: id },
      parameters: query_parameters ? { connection: { name: label }, query_parameters } : {},
    });
    if (result.status !== 'SUCCEEDED') {
      const { code, message } = result.error ?? {};
      const diagnostic = createTextRedactor().text([code, message].filter(Boolean).join('\n'), true);
      assert.equal(result.status, 'SUCCEEDED', diagnostic || undefined);
    }
    assert.equal(result.output.package_saved, false);
    assert.equal(result.output.cleanup_complete, true);
    const [body, transport] = result.output.output.ports;
    const value = field => scalar(transport.sample[0][transport.schema.findIndex(column => column.name === field)]);
    assert.equal(Number(value('ErrorCode')), 0);
    assert.equal(Number(value('HttpStatusCode')), 200);
    const echo = JSON.parse(scalar(body.sample[0][1]));
    assert.equal(typeof echo.url, 'string', 'Echo server must return its observed URL');
    passed.push(id);
    return { ref: result.output.node, url: new URL(echo.url, mockURL) };
  }

  const fixed = new URL(mockURL);
  fixed.search = '?b=two&a=one&q=A%20B%26%2B';
  await rest('REST-140-url', 'update', { ...a, settings: { base_url: fixed.href } }, { settings: { base_url: fixed.href } });
  const direct = await get('REST-140', null, []);
  assert.deepEqual([...direct.url.searchParams], [['b', 'two'], ['a', 'one'], ['q', 'A B&+']]);

  const abq = ['a', 'b', 'q'], baq = ['b', 'a', 'q'];
  const setOrder = (id, names, extra = {}) => rest(id, 'update', {
    ...a, settings: { url_parameters: typed(names), ...extra }, allow_deactivate: true,
  }, { settings: { url_parameters: typed(names) } });
  await setOrder('REST-147-seed', abq, { base_url: mockURL });
  const query = await get('REST-147-before', null, bindings(abq), source.output.node);
  const graphReader = createNodeTargetBrowserAdapter({
    execute, origin: new URL(page.url()).origin, build: compatibility.loginom_build, pinned,
  });
  const graph = await graphReader.observe({ document_id: base.document_id, workflow_ref: base.workflow_ref },
    Date.now() + 15_000);
  const tableInput = graph.links.filter(link => link.target === query.ref.node_id && link.input === 0);
  assert.equal(tableInput.length, 1, 'Expected one table link at REST input 0');
  assert.equal(tableInput[0].output, 0, 'Expected REST input 0 to use encoder output 0');
  const encoder = graph.nodes.find(node => node.ref.node_id === tableInput[0].source);
  assert.ok(encoder?.type === 'programming.javascript' && encoder.ref.node_id !== source.output.node.node_id,
    'Expected the generated JavaScript encoder at REST input 0');
  await setOrder('REST-147-down', baq);
  const reordered = await get('REST-147-after', query.ref);
  assert.equal(reordered.url.search, query.url.search);
  assert.deepEqual([...reordered.url.searchParams.keys()], abq);

  const crossed = [binding('b', 'a'), binding('a', 'b'), binding('q')];
  const cross = await get('REST-153', query.ref, crossed, encoder.ref);
  assert.equal(cross.url.searchParams.get('q'), 'A B&+');
  assert.equal(cross.url.searchParams.get('a'), 'two');
  assert.equal(cross.url.searchParams.get('b'), 'one');
  await setOrder('REST-154', abq);
  const up = await get('REST-154-bindings', query.ref);
  await setOrder('REST-274', baq, { refresh_example: true });
  const down = await get('REST-274-bindings', query.ref);
  assert.equal(up.url.search, cross.url.search);
  assert.equal(down.url.search, cross.url.search);

  const restored = await get('REST-269', query.ref, bindings(baq), encoder.ref);
  assert.equal(restored.url.searchParams.get('a'), 'one');
  assert.equal(restored.url.searchParams.get('b'), 'two');
  assert.equal(restored.url.searchParams.get('q'), 'A B&+');

  const path = mockURL.replace(/\/$/, '');
  const template = path + '/:first/:second';
  const params = ['first', 'second'];
  await setOrder('REST-264-replace', params, { base_url: template, url_param_mode: 'replace', extract_url_params: true });
  const replaced = await get('REST-149-before', query.ref, [binding('first', 'a'), binding('second', 'b')], encoder.ref);
  await setOrder('REST-149-down', ['second', 'first']);
  const replacedAgain = await get('REST-149-after', query.ref);
  assert.equal(replaced.url.pathname, new URL(path + '/one/two').pathname);
  assert.equal(replacedAgain.url.pathname, replaced.url.pathname);
  await setOrder('REST-150-clear', [], { base_url: mockURL, extract_url_params: true });
  await setOrder('REST-150-query', baq, { url_param_mode: 'query' });
  const remapped = await get('REST-264-266', query.ref, bindings(baq), encoder.ref);
  assert.equal(remapped.url.search, restored.url.search);
}

class StudioConfigError extends Error {}

async function saveReopen() {
  const { STUDIO_CONFIG, LOGINOM_DOCK_TEST_BROWSER, STUDIO_QA_DIRECTORY } = process.env;
  assert.ok(process.env.ATTEMPT_DIR && STUDIO_CONFIG && LOGINOM_DOCK_TEST_BROWSER && STUDIO_QA_DIRECTORY && !process.env.DEBUG,
    'Use a separate persistence attempt with a private Studio directory');
  const config = await readFile(STUDIO_CONFIG, 'utf8').catch(() => {
    throw new StudioConfigError('Studio QA config file could not be read');
  });
  let credentials;
  try {
    credentials = JSON.parse(config);
  } catch {
    throw new StudioConfigError('Studio QA config file is not valid JSON');
  }
  const directory = STUDIO_QA_DIRECTORY.replace(/\/$/, '');
  assert.ok(directory.startsWith('/' + credentials.username + '/') &&
    directory.split('/').slice(1).every(part => part && part !== '.' && part !== '..' && !/[\\\p{Cc}]/u.test(part)));
  const packagePath = directory + '/rest-wizard-' + randomUUID() + '.lgp';
  const url = new URL(credentials.url);
  url.searchParams.set('testable', 'true');
  const [{ chromium }, pinned] = await Promise.all([import('playwright-core'), loadPinned()]);
  const browser = await chromium.launch({ executablePath: LOGINOM_DOCK_TEST_BROWSER, args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1700, height: 1100 } });
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await safeStudioLogin(page, credentials);
    const execute = code => runInNewContext(code)(page);
    const prepare = async (operationId, open) => {
      const prepared = await execute(makeWorkspacePrepareCode({ loginomUrl: url.href, compatibility,
        sessionId: 'live', operationId, ...(open ? { intent: 'open_package', packagePath } : {}) }));
      assert.equal(prepared.status, 'READY', prepared.error?.code);
      assert.equal(prepared.package_ref.path, open ? packagePath : null);
      return prepared;
    };
    const storageCheck = remove => page.evaluate(async ({ path, directory, remove }) => {
      const map = globalThis.bg.app.Application.FInstance.FMainForm.FMapTree;
      if (map.PackageNodes.Count !== 0) throw Error('Expected an isolated empty session');
      const storage = await map.FServerConnection.Session.get_FileStorage();
      if (!await storage.DirectoryExists(directory)) throw Error('Missing isolated QA directory');
      if (remove && await storage.FileExists(path)) await storage.DeleteFile(path);
      return storage.FileExists(path);
    }, { path: packagePath, directory, remove });

    assert.equal(await storageCheck(false), false);
    let state, attemptedSave = false, closed = false;
    try {
      state = await prepare('prepare', false);
      const storageBinding = createStorageBinding({
        sessionId: 'live', origin: url.origin, build: compatibility.loginom_build,
        documentId: state.document_id, account: state.loginom_account,
        directories: { packages: directory, inputs: directory, exports: directory },
      });
      const harness = createHarness({ page, state, execute }, {
        pinned, allowCandidate: true, getStorageBinding: () => storageBinding,
      });
      const settings = { base_url: 'http://', url_param_mode: 'segments', timeout_ms: 0,
        url_parameters: [{ name: '1имя', type: 'integer' }] };
      const card = await harness.rest('persistence-seed', 'create', { accept_invalid_url: true, settings }, { settings });
      attemptedSave = true;
      const saved = await harness.runtime.run('package.save_as', { path: packagePath, conflict_policy: 'fail' },
        { operationId: 'rest-persistence-save' });
      assert.equal(saved.status, 'SUCCEEDED', saved.error?.code);
      assert.equal(saved.output.reopened, true);
      assert.equal(saved.output.package_ref.path, packagePath);
      state = await prepare('rest-persistence-reopened', true);
      const reopened = createHarness({ page, state, execute }, { operationId: 'rest-persistence-reopened' });
      await reopened.rest('persistence-read', 'read', target(card.connection_id), { settings });
      return { passed: [...harness.passed, 'save+reopen', ...reopened.passed] };
    } finally {
      if (state) {
        const receipt = await execute(makePackageCleanupCode({ sessionId: 'live', documentId: state.document_id,
          loginomUrl: url.href, loginomBuild: compatibility.loginom_build, account: state.loginom_account,
          tabTid: state.workflow_ref.tab_tid, packagePath: state.package_ref.path,
          ...(state.package_ref.path ? { cliDiscard: 'require_clean' }
            : { unsavedDraft: true, cliDiscard: 'unsaved_mutations' }) }));
        closed = receipt.package_closed && receipt.logged_out;
        assert.ok(closed, 'REST persistence package cleanup failed');
      }
      if (attemptedSave && closed) {
        await safeStudioLogin(page, credentials);
        assert.equal(await storageCheck(true), false, 'REST persistence file cleanup failed');
        await page.locator('[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]').click();
        await page.locator('[data-tid="MF;AppMenuForm;btnLogOut"]').click();
        await page.locator('[data-tid="LoginForm;Login;edtUsername"]').waitFor();
      }
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--save-reopen') console.log(JSON.stringify(await saveReopen()));
    else {
      assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--mock-url'),
        'Use --mock-url <echo URL> or --save-reopen');
      const mockURL = args.length ? parseMockURL(args[1]) : null;
      console.log(JSON.stringify(await runLive(context => draftMatrix(context, mockURL))));
    }
  } catch (error) {
    let diagnostic = 'Unexpected error';
    if (error instanceof StudioConfigError) diagnostic = error.message;
    if (error instanceof assert.AssertionError) {
      diagnostic = error.generatedMessage ? 'AssertionError' : 'AssertionError ' + createTextRedactor().text(error.message, true);
    }
    console.error('Studio REST wizard matrix failed', diagnostic);
    process.exitCode = 1;
  }
}
