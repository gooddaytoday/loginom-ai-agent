import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {mock} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {runInNewContext} from 'node:vm';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import * as executor from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const title = 'File operations after Save preserve the CLI dirty-package guard';
const origin = 'http://loginom.invalid';
const inputs = '/test-user/inputs';
const packages = '/test-user/packages';
const packagePath = packages + '/result.lgp';
const file = inputs + '/sample.csv';
const destination = inputs + '/archive';
const tabTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
const sourceOperation = 'prepare';
const sessionId = 'own-session';
const documentId = 'own-doc';
const account = 'analyst';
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
  // The file-operation tests exercise the gestures. Feed their settled
  // receipt contract into the real bridge journal and package cleanup here.
  mock.module(new URL('../lib/executor.mjs', import.meta.url).href, {exports: {
    ...executor,
    createActionRuntime: options => ({
      ...executor.createActionRuntime(options),
      async run(key, {path}, {operationId}) {
        assert.equal(key, 'package.save_checkpoint');
        assert.equal(path, packagePath);
        return {status: 'SUCCEEDED', action_key: key, operation_id: operationId, output: {package_ref: {path}}};
      },
      async runStudioOp(op, {operation_id}) {
        const outcome = {
          status: 'SUCCEEDED', operation_id, action_key: op.action.action_key, action_revision: op.action.revision,
          phase: 'verified', effect_possible: true, cleanup_complete: true, error: null, trace: [], output: {},
        };
        await options.onRecord({
          operation_id, action_key: op.action.action_key, action_revision: op.action.revision,
          phase: 'studio_op_completed', outcome,
        });
        return outcome;
      },
    }),
  }});
  const {createBridge} = await import('../lib/bridge.mjs');
  const catalogs = JSON.parse(await readFile(new URL('../../../product/loginom-catalogs.json', import.meta.url), 'utf8'));
  const release = Object.entries(catalogs).find(([key]) => key.startsWith(process.platform + '-'))[1];

  for (const [tool, parameters] of [
    ['dock_storage_create_directory', {path: destination}],
    ['dock_storage_copy_to', {path: file, directory: destination}],
    ['dock_storage_rename_file', {path: file, new_name: 'renamed.csv'}],
    ['dock_storage_move_file', {path: file, directory: destination}],
    ['dock_storage_delete_files', {paths: [file]}],
    ['dock_storage_download_zip', {paths: [file]}],
  ]) {
    test(`${title} (${tool})`, async t => {
      const op = findStudioOp(tool);
      assert.ok(op);
      assert.equal(op.mutates_package, false);

      const directory = await mkdtemp(join(tmpdir(), 'storage-files-shutdown-'));
      t.after(() => rm(directory, {recursive: true, force: true}));
      const {resources} = await createBundledSkillFixture(t);
      const studio = createStudioFixture({origin, account, packagePath, tabTid, sourceOperation, sessionId, documentId});
      const prepared = studio.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
      const map = studio.main.FMapTree;
      const closeCalls = [];
      let cliDiscard;
      let dirtyReads = 0;
      let modified = false;
      studio.document.contains = element => studio.document.body.contains(element);
      map.HasRunningNodes = () => false;
      map.PackageNodes = {Count: 1, Items: () => studio.pkg};
      studio.pkg.Package = {};
      studio.pkg.HasRunningNodes = () => false;
      map.FServerConnection.Session.IsPackageModified = async () => { dirtyReads++; return modified; };
      map.ClosePackage = () => { closeCalls.push('close'); throw Error('Dirty package must stay open'); };

      const browser = new Server({name: 'studio-fixture', version: '1'}, {capabilities: {tools: {}}});
      browser.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [{name: 'browser_run_code_unsafe', inputSchema: {type: 'object'}}],
      }));
      browser.setRequestHandler(CallToolRequestSchema, async ({params}) => {
        const {code} = params.arguments;
        if (code.includes('async function prepareWorkspace')) {
          const options = JSON.parse(code.slice(code.lastIndexOf('(page, ') + 7, -1));
          return reply({
            ...prepared, workflow_ref: {...prepared.workflow_ref, navigation_path: []},
            target: {profile_id: options.profileId, loginom_build: options.expectedBuild, platform: options.platform, browser: 'chromium'},
            authenticated: true, target_verified: true, created_draft: false, ownership_verified: false,
            effect_possible: true, operation_id: sourceOperation, session_id: sessionId,
            package_ref: {path: packagePath, persisted: true, read_only: false},
          });
        }
        if (code.includes('async function observeGeometry')) {
          return reply({version: 1, source: 'prepare_same_browser_page', observed: {document_id: documentId}});
        }
        if (code.includes('function readSavedPackageState')) return reply({
          version: 1, session_id: sessionId, document_id: documentId, account, package_path: packagePath,
          modified: false, observation: 'after_confirmed_save', read_only: false, persisted_content_verified: false,
        });
        if (code.includes('async function closeOwnedPackage')) {
          cliDiscard = JSON.parse(code.match(/\)\(page,(\{[^\n]+\}),\d+\)/)[1]).cliDiscard;
          studio.page.locator = selector => ({click: () => { closeCalls.push(selector); }});
          studio.page.evaluate = (fn, arg) => runInNewContext('(' + fn + ')(arg)', {...studio.globals, arg, Map});
        }
        return reply(await runInNewContext(code)(studio.page));
      });

      const client = new Client({name: 'storage-files-cleanup', version: '1'});
      const [browserTransport, browserServerTransport] = InMemoryTransport.createLinkedPair();
      const metadata = {client: 'test', sessionId, clientRevision: 'a'.repeat(64)};
      const session = {directory, metadata, async save() {},
        artifactStore: await createArtifactStore({directory: join(directory, 'input')})};
      let bridge;
      try {
        await browser.connect(browserServerTransport);
        bridge = await createBridge({
          resources, actionManifestUri: release.actionManifestUri, actionManifestSha256: release.actionManifestSha256,
          mode: 'executor-replay', resultProfile: 'user-v1', bundledCatalog: true,
          stateDir: directory, loginomUrl: origin + '/app/', closeSavedPackageOnShutdown: true,
          storageDirectories: {inputs, packages, exports: '/test-user/exports'},
        }, session, {browserTransport});
        const [agentTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
        await Promise.all([bridge.server.connect(bridgeTransport), client.connect(agentTransport)]);
        const call = (name, args) => client.callTool({name, arguments: args});
        const ready = await call('dock_prepare', {intent: 'open_package', operation_id: sourceOperation, package_path: packagePath});
        assert.equal(metadata.workspaceReady, true, JSON.stringify(ready));
        const saved = await call('dock_action_run', {operation_id: 'save', action_key: 'package.save_checkpoint', parameters: {path: packagePath}});
        assert.equal(JSON.parse(saved.content[0].text).status, 'SUCCEEDED', JSON.stringify(saved));
        const result = await call(tool, {operation_id: 'files', ...parameters});
        assert.equal(result.structuredContent?.status, 'SUCCEEDED', JSON.stringify(result));
        assert.equal(result.structuredContent.action_key, op.action.action_key);
        assert.equal(result.structuredContent.effect_possible, true);

        modified = true;
        const {package_cleanup: cleanup} = await bridge.close();
        assert.equal(cliDiscard, 'require_clean');
        assert.equal(cleanup.status, 'BLOCKED', JSON.stringify(cleanup));
        assert.equal(cleanup.reason, 'UNSAVED_CHANGES');
        assert.equal(cleanup.save_operation_id, 'save');
        assert.ok(dirtyReads > 0);
        assert.deepEqual(closeCalls, []);
      } finally {
        await client.close();
        await bridge?.close();
        await browser.close();
      }
    });
  }
}
