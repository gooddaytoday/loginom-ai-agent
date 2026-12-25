import test, {mock} from 'node:test';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createActionRuntime, makeCapabilityCode, makeNativeOutputDownloadCode, parseCapabilityResult,
  readNodeTargetLinkValidation, redactStudioForLog, withBrowserReceipt,
} from '../lib/executor.mjs';
import {
  makeWorkspacePrepareCode, makeWorkspaceStepCode, packageReadOnlyAdvice, parseWorkspacePreparation,
  prepareWorkspaceSession, requirePreparedWorkspace, workspaceObserveTool,
} from '../lib/workspace.mjs';
import {createActionCatalogFixture} from './support/action-catalog-fixture.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {closeManagedResources} from '../../src/managed-resources-close.mjs';

const title = 'Files navigation after Save preserves the CLI dirty-package guard';
const target = {profile_id: 'test', loginom_build: '7.4.2', platform: 'macos', browser: 'chromium'};
const packagePath = '/test-user/packages/result.lgp';
const tabTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
const filesTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
const sourceOperation = 'prepare';
const sessionId = 'own-session';
const documentId = 'own-doc';
const account = 'analyst';
const origin = 'http://loginom.invalid';
const reply = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});

if (!process.execArgv.includes('--experimental-test-module-mocks')) {
  test(title, async () => {
    const env = {...process.env};
    delete env.NODE_TEST_CONTEXT;
    try {
      await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--test',
        fileURLToPath(import.meta.url)], {env, timeout: 30000});
    } catch (error) {
      assert.fail(String(error.stdout) + String(error.stderr));
    }
  });
} else {
  let catalog;
  let studio;
  let cliDiscard;
  let modified = false;
  let dirtyReads = 0;
  let saves = 0;
  const closeCalls = [];
  class FixtureTransport {}
  class FixtureClient {
    constructor(identity) { this.browser = identity.name === 'loginom-dock-browser'; }
    async connect() {}
    async close() {}
    async listTools() {
      return {tools: [{name: this.browser ? 'browser_run_code_unsafe' : 'read', inputSchema: {type: 'object'}}]};
    }
    async callTool({arguments: args}) {
      if (!this.browser) return {content: [{type: 'text', text: catalog.files.get(args.uris[0])}]};
      const {code} = args;
      if (code.includes('async function prepareWorkspace')) return reply({
        ...studio.workspaceContext.studioWorkspace.metadata.workspacePreparation.state,
        workflow_ref: {...studio.workspaceContext.studioWorkspace.metadata.workflowRef, navigation_path: []},
        target, authenticated: true, target_verified: true, created_draft: false, ownership_verified: false,
        effect_possible: true, operation_id: sourceOperation, session_id: sessionId,
        package_ref: {path: packagePath, persisted: true, read_only: false},
      });
      if (code.includes('async function observeGeometry')) return reply({version: 1, source: 'prepare_same_browser_page', observed: {document_id: documentId}});
      if (code.includes('function readSavedPackageState')) return reply({
        version: 1, session_id: sessionId, document_id: documentId, account, package_path: packagePath,
        modified: false, observation: 'after_confirmed_save', read_only: false, persisted_content_verified: false,
      });
      if (code.includes('async function closeOwnedPackage')) {
        cliDiscard = JSON.parse(code.match(/\)\(page,(\{[^\n]+\}),\d+\)/)[1]).cliDiscard;
        studio.page.locator = selector => ({click: () => { closeCalls.push(selector); }});
        studio.page.evaluate = (fn, arg) => runInNewContext('(' + fn + ')(arg)',
          Object.assign(studio.globals, {arg, Map}));
      }
      return reply(await Function('page', 'return (' + code + ')(page)')(studio.page));
    }
  }
  mock.module('@modelcontextprotocol/sdk/client/index.js', {namedExports: {Client: FixtureClient}});
  mock.module('@modelcontextprotocol/sdk/client/stdio.js', {namedExports: {StdioClientTransport: FixtureTransport, getDefaultEnvironment: () => ({})}});
  mock.module('@modelcontextprotocol/sdk/client/streamableHttp.js', {namedExports: {StreamableHTTPClientTransport: FixtureTransport}});
  const darwinPrepare = options => makeWorkspacePrepareCode({...options, platform: 'darwin'});
  mock.module(new URL('../lib/workspace.mjs', import.meta.url).href, {namedExports: {
    makeWorkspacePrepareCode: darwinPrepare, makeWorkspaceStepCode, packageReadOnlyAdvice, parseWorkspacePreparation,
    prepareWorkspaceSession, requirePreparedWorkspace, workspaceObserveTool,
  }});
  mock.module(new URL('../lib/executor.mjs', import.meta.url).href, {namedExports: {
    makeCapabilityCode, makeNativeOutputDownloadCode, parseCapabilityResult, readNodeTargetLinkValidation,
    redactStudioForLog, withBrowserReceipt, createActionRuntime: options => ({
      ...createActionRuntime(options),
      async run(key, {path}, {operationId}) {
        assert.equal(key, 'package.save_checkpoint');
        assert.equal(path, packagePath);
        saves++;
        modified = false;
        return {status: 'SUCCEEDED', action_key: key, operation_id: operationId, output: {package_ref: {path}}};
      },
    }),
  }});
  const {createBridge} = await import('../lib/bridge.mjs');

  test(title, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'storage-browse-shutdown-'));
    t.after(() => rm(directory, {recursive: true, force: true}));
    catalog = await createActionCatalogFixture(target);
    const resources = await createBundledSkillFixture(t);
    studio = createStudioFixture({origin, account, packagePath, tabTid, sourceOperation, sessionId, documentId});
    const {main, pkg: packageNode, tab, addElement, document, makeStore} = studio;
    const map = main.FMapTree;
    document.contains = element => document.body.contains(element);
    map.HasRunningNodes = () => false;
    map.PackageNodes = {Count: 1, Items: () => packageNode};
    packageNode.Package = {};
    packageNode.HasRunningNodes = () => false;
    map.FServerConnection.Session.IsPackageModified = async () => { dirtyReads++; return modified; };
    map.ClosePackage = () => { closeCalls.push('close'); throw Error('Dirty package must stay open'); };

    const prefix = 'MF;TF-2';
    const formTid = prefix + ';FileStorageForm';
    const filesTab = addElement(document.body, 'div', {tid: filesTid});
    const root = addElement(document.body, 'div', {tid: formTid});
    root.style.display = 'none';
    class FileStorageForm {}
    class FileSenderManager {}
    const form = Object.assign(new FileStorageForm(), {
      FView: {el: {dom: root}}, FFileSenderManager: Object.assign(new FileSenderManager(), {CurrentDirectory: '/'}),
    });
    const files = {tab: {el: {dom: filesTab}}, Controller: {FController: form}};
    const bar = addElement(root, 'div', {tid: prefix + ';NavigationBar;NavigationPanel'});
    const crumb = addElement(bar, 'div', {tid: prefix + ';cnrNaviMode;b.s_Сервер>Файлы', ext: {}});
    addElement(crumb, 'span', {text: 'Файлы', className: 'x-btn-inner-default-toolbar-small'});
    const store = Object.assign(makeStore([]), {$className: 'bg.filedialog.FileStore', getSorters: () => ({getRange: () => []})});
    addElement(root, 'div', {tid: formTid + ';pnlFileStorage;tbl', ext: {
      getStore: () => store, getSelectionModel: () => ({getSelection: () => []}),
      getNavigationModel: () => ({getPosition: () => null}), getNodes: () => [], getRecord: () => null,
    }});
    const toolbar = addElement(document.body, 'div', {tid: 'MF;cntMain;tlbMainToolbar'});
    const button = addElement(toolbar, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnFilestorage', ext: {}});
    filesTab.remove();
    let opens = 0;
    button.click = () => {
      opens++;
      document.body.appendChild(filesTab);
      filesTab.classList.add('x-tab-active');
      tab.classList.remove('x-tab-active');
      root.style.display = '';
      main.Items.Workspace.getActiveTab = () => files;
    };

    const session = {
      directory, browserCli: '/test/browser', browserRoot: '/test', browserConfig: '/test/config',
      metadata: {client: 'test', sessionId, clientRevision: 'a'.repeat(64)}, async save() {},
      artifactStore: {list: () => [], async releaseUploads() {}},
    };
    const bridge = await createBridge({
      resources: resources.resources, actionManifestUri: catalog.manifestUri, actionManifestSha256: catalog.manifestSha256,
      mode: 'executor-replay', resultProfile: 'user-v1', apiKey: 'test-only', endpoint: 'https://dock.invalid/mcp',
      stateDir: directory, loginomUrl: origin + '/app/', replayBootstrap: false, closeSavedPackageOnShutdown: true,
      storageDirectories: {inputs: '/test-user/inputs', packages: '/test-user/packages', exports: '/test-user/exports'},
    }, session);
    const client = new Client({name: 'storage-browse-cleanup', version: '1'});
    try {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await bridge.server.connect(b);
      await client.connect(a);
      const call = (name, args) => client.callTool({name, arguments: args});
      const prepared = await call('dock_prepare', {intent: 'open_package', operation_id: sourceOperation, package_path: packagePath});
      assert.equal(session.metadata.workspaceReady, true, JSON.stringify(prepared));
      const saved = await call('dock_action_run', {operation_id: 'save', action_key: 'package.save_checkpoint', parameters: {path: packagePath}});
      assert.equal(JSON.parse(saved.content[0].text).status, 'SUCCEEDED', JSON.stringify(saved));
      const opened = await call('dock_storage_browse', {operation_id: 'browse', command: 'open', tab_tid: tabTid, directory: '/'});
      assert.equal(opened.structuredContent?.status, 'SUCCEEDED', JSON.stringify(opened));
      assert.equal(opened.structuredContent.effect_possible, true);
      assert.equal(opens, 1);
      modified = true;
      await assert.rejects(closeManagedResources({bridge, client}, []), /LOGINOM_RUNTIME_CLEANUP_FAILED/);
      const {package_cleanup: cleanup} = await bridge.close();
      assert.equal(cliDiscard, 'require_clean');
      assert.equal(cleanup.status, 'BLOCKED', JSON.stringify(cleanup));
      assert.equal(cleanup.reason, 'UNSAVED_CHANGES');
      assert.equal(cleanup.save_operation_id, 'save');
      assert.ok(dirtyReads > 0);
      assert.deepEqual(closeCalls, []);
      assert.equal(saves, 1);
    } finally {
      await client.close();
      await bridge.close();
    }
  });
}
